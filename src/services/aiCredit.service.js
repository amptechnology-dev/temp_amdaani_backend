import mongoose from 'mongoose';
import { AiWallet, AiLedger } from '../models/aiWallet.model.js';
import { Plan } from '../models/plan.model.js';
import { ApiError } from '../utils/responseHandler.js';

const MICRO = 1_000_000;
const DAY = 24 * 60 * 60 * 1000;
const num = (key, fallback) => (Number(process.env[key]) > 0 ? Number(process.env[key]) : fallback);

// Only used to record our real cost in the ledger
const INPUT_USD = num('AI_INPUT_USD_PER_1M', 0.3);
const OUTPUT_USD = num('AI_OUTPUT_USD_PER_1M', 2.5);
const USD_INR = num('AI_USD_INR', 90);

export const MAX_AUDIO_SECONDS = num('AI_MAX_AUDIO_SECONDS', 180);

const toMicro = (rupees) => Math.round(Number(rupees || 0) * MICRO);

// ───────────────────────── Rate card (AI plan) ─────────────────────────
export const getAiRates = async () => {
  const plan = await Plan.findOne({ planType: 'ai', isActive: true }).sort({ _id: -1 }).lean();
  const ai = plan?.ai || {};

  return {
    plan,
    audioUnit: ['request', 'second', 'minute'].includes(ai.audioUnit) ? ai.audioUnit : 'minute',
    audioRate: Number(ai.audioRate) || 0,
    imageRate: Number(ai.imageRate) || 0,
    presetAmounts: ai.presetAmounts || [],
    minAmount: Number(ai.minAmount) || 0,
    maxAmount: Number(ai.maxAmount) || 0,
  };
};

const audioCostMicro = (r, seconds) => {
  const s = Math.max(1, Math.ceil(seconds));
  const rupees =
    r.audioUnit === 'request' ? r.audioRate : r.audioUnit === 'second' ? r.audioRate * s : (r.audioRate * s) / 60;
  return Math.ceil(rupees * MICRO);
};

// How many audios / images the current balance can still pay for
export const getLimits = (balanceMicro, r) => {
  const bal = Math.max(0, balanceMicro);
  const imageCost = toMicro(r.imageRate);
  const out = { images: imageCost > 0 ? Math.floor(bal / imageCost) : 0 };

  if (r.audioUnit === 'request') {
    const c = toMicro(r.audioRate);
    out.audioRequests = c > 0 ? Math.floor(bal / c) : 0;
  } else {
    const perSecond = (r.audioUnit === 'second' ? r.audioRate : r.audioRate / 60) * MICRO;
    out.audioSeconds = perSecond > 0 ? Math.floor(bal / perSecond) : 0;
    out.audioMinutes = Math.round((out.audioSeconds / 60) * 10) / 10;
  }
  return out;
};

// Used by the app: preset packs + custom amount preview
export const getAiPlanInfo = async (amount) => {
  const r = await getAiRates();
  if (!r.plan) throw new ApiError(404, 'AI plan is not configured');

  const info = {
    planId: r.plan._id,
    name: r.plan.name,
    audioUnit: r.audioUnit,
    audioRate: r.audioRate,
    imageRate: r.imageRate,
    minAmount: r.minAmount,
    maxAmount: r.maxAmount,
    presets: r.presetAmounts.map((a) => ({ amount: a, ...getLimits(a * MICRO, r) })),
  };

  const n = Number(amount);
  if (n > 0) info.preview = { amount: n, ...getLimits(n * MICRO, r) };
  return info;
};

// Validates the amount a user wants to pay before starting the payment
export const resolveAiAmount = (plan, raw) => {
  const amount = Number(raw);
  const ai = plan.ai || {};

  if (!Number.isInteger(amount) || amount <= 0) {
    throw new ApiError(400, 'Please enter a valid amount');
  }
  if ((ai.presetAmounts || []).includes(amount)) return amount;

  const min = Number(ai.minAmount) || 0;
  const max = Number(ai.maxAmount) || 0;
  if (min > 0 && max >= min && amount >= min && amount <= max) return amount;

  throw new ApiError(400, min > 0 ? `Amount must be between ₹${min} and ₹${max}` : 'This amount is not allowed');
};

// ───────────────────────── Wallet ─────────────────────────
const ensureWallet = (store) =>
  AiWallet.findOneAndUpdate({ store }, { $setOnInsert: { store } }, { upsert: true, new: true });

const freeConfig = (subscription) => {
  if (!subscription || subscription.price !== 0) return { limit: 0, days: 0 };
  return {
    limit: subscription.plan?.ai?.freeRequestLimit || 0,
    days: subscription.plan?.ai?.freeDays || 0,
  };
};

const freeLeft = (wallet, { limit, days }) => {
  if (!limit || !days) return 0;
  if (wallet.freeStartedAt && Date.now() - wallet.freeStartedAt.getTime() >= days * DAY) return 0;
  return Math.max(0, limit - wallet.freeUsed);
};

// Atomically uses one free-trial request
const takeFree = async (store, subscription) => {
  const free = freeConfig(subscription);
  if (!free.limit || !free.days) return null;

  await AiWallet.updateOne({ store, freeStartedAt: null }, { $set: { freeStartedAt: new Date() } });

  return AiWallet.findOneAndUpdate(
    {
      store,
      freeUsed: { $lt: free.limit },
      freeStartedAt: { $gt: new Date(Date.now() - free.days * DAY) },
    },
    { $inc: { freeUsed: 1 } },
    { new: true }
  );
};

/**
 * Deducts the fixed rate from the wallet BEFORE calling Gemini.
 * If Gemini returns nothing, the amount is refunded.
 * seconds: audio length, voice only
 */
export const runWithAiCredit = async ({ storeId, userId, subscription, feature, seconds = 0, call }) => {
  const wallet = await ensureWallet(storeId);
  const rates = await getAiRates();
  const cost = feature === 'voice' ? audioCostMicro(rates, seconds) : toMicro(rates.imageRate);

  let source = null;
  let after = wallet;

  if (cost > 0) {
    const paid = await AiWallet.findOneAndUpdate(
      { store: storeId, balanceMicro: { $gte: cost } },
      { $inc: { balanceMicro: -cost } },
      { new: true }
    );
    if (paid) {
      source = 'credit';
      after = paid;
    }
  }

  if (!source) {
    const freeDoc = await takeFree(storeId, subscription);
    if (freeDoc) {
      source = 'free';
      after = freeDoc;
    }
  }

  if (!source) {
    const need = (cost / MICRO).toFixed(2);
    const have = (Math.max(0, wallet.balanceMicro) / MICRO).toFixed(2);
    throw new ApiError(
      402,
      cost > 0
        ? `Not enough AI credit. This ${feature === 'voice' ? 'audio' : 'image'} needs ₹${need}, but your balance is ₹${have}.`
        : 'AI pricing is not set up. Please contact support.'
    );
  }

  let usage = null;
  let result;
  let failure;

  try {
    result = await call((meta, model) => {
      usage = { meta, model };
    });
  } catch (err) {
    failure = err;
  }

  let billing = null;

  if (!usage?.meta) {
    // Gemini returned nothing: refund the amount / free request
    await AiWallet.updateOne(
      { store: storeId },
      source === 'credit' ? { $inc: { balanceMicro: cost } } : { $inc: { freeUsed: -1 } }
    );
  } else {
    const inputTokens = usage.meta.promptTokenCount || 0;
    const outputTokens = (usage.meta.candidatesTokenCount || 0) + (usage.meta.thoughtsTokenCount || 0);
    const apiCostMicro = Math.ceil((inputTokens * INPUT_USD + outputTokens * OUTPUT_USD) * USD_INR);

    await AiLedger.create({
      store: storeId,
      user: userId,
      type: 'debit',
      source,
      feature,
      amountMicro: source === 'credit' ? cost : 0,
      apiCostMicro, // our real cost, useful for checking margin
      inputTokens,
      outputTokens,
      seconds: feature === 'voice' ? Math.ceil(seconds) : undefined,
      aiModel: usage.model,
    });

    billing = {
      source,
      charged: source === 'credit' ? cost / MICRO : 0,
      balance: Math.max(0, after.balanceMicro) / MICRO,
      freeLeft: freeLeft(after, freeConfig(subscription)),
      limits: getLimits(after.balanceMicro, rates),
    };
  }

  if (failure) throw failure;
  return { result, billing };
};

export const grantAiCredit = async ({ storeId, rupees, ref }) => {
  const amountMicro = toMicro(rupees);
  if (!(amountMicro > 0)) return;

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await AiLedger.create([{ store: storeId, type: 'credit', source: 'plan', amountMicro, ref }], { session });
      await AiWallet.updateOne({ store: storeId }, { $inc: { balanceMicro: amountMicro } }, { upsert: true, session });
    });
  } catch (err) {
    if (err?.code !== 11000) throw err; // credit for this payment was already granted
  } finally {
    await session.endSession();
  }
};

export const getAiCreditSummary = async (storeId, subscription) => {
  const wallet = await ensureWallet(storeId);
  const rates = await getAiRates();

  return {
    balance: Math.max(0, wallet.balanceMicro) / MICRO,
    freeLeft: freeLeft(wallet, freeConfig(subscription)),
    limits: getLimits(wallet.balanceMicro, rates),
    rates: { audioUnit: rates.audioUnit, audioRate: rates.audioRate, imageRate: rates.imageRate },
  };
};

// ───────────────────────── Super admin: usage report ─────────────────────────
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const pageOf = (page, limit) => ({
  p: Math.max(1, Number(page) || 1),
  l: Math.min(100, Math.max(1, Number(limit) || 20)),
});

// Store-wise usage: what users were charged vs our actual Google cost
export const getAiUsageReport = async ({ startDate, endDate, search, page, limit }) => {
  const { p, l } = pageOf(page, limit);
  const q = String(search || '').trim().slice(0, 50);

  const match = { type: 'debit' };
  if (startDate && endDate) match.createdAt = { $gte: startDate, $lte: endDate };

  const [result] = await AiLedger.aggregate([
    { $match: match },
    {
      $group: {
        _id: '$store',
        voiceCount: { $sum: { $cond: [{ $eq: ['$feature', 'voice'] }, 1, 0] } },
        imageCount: { $sum: { $cond: [{ $eq: ['$feature', 'image'] }, 1, 0] } },
        freeCount: { $sum: { $cond: [{ $eq: ['$source', 'free'] }, 1, 0] } },
        audioSeconds: { $sum: { $ifNull: ['$seconds', 0] } },
        inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
        outputTokens: { $sum: { $ifNull: ['$outputTokens', 0] } },
        chargedMicro: { $sum: '$amountMicro' },
        costMicro: { $sum: '$apiCostMicro' },
        lastUsedAt: { $max: '$createdAt' },
      },
    },
    {
      $lookup: {
        from: 'stores',
        localField: '_id',
        foreignField: '_id',
        as: 'store',
        pipeline: [{ $project: { name: 1, contactNo: 1 } }],
      },
    },
    { $unwind: { path: '$store', preserveNullAndEmptyArrays: true } },
    ...(q ? [{ $match: { 'store.name': { $regex: escapeRegex(q), $options: 'i' } } }] : []),
    {
      $lookup: {
        from: 'aiwallets',
        localField: '_id',
        foreignField: 'store',
        as: 'wallet',
        pipeline: [{ $project: { balanceMicro: 1 } }],
      },
    },
    { $addFields: { balanceMicro: { $ifNull: [{ $arrayElemAt: ['$wallet.balanceMicro', 0] }, 0] } } },
    { $project: { wallet: 0 } },
    { $sort: { costMicro: -1 } },
    {
      $facet: {
        docs: [{ $skip: (p - 1) * l }, { $limit: l }],
        totals: [
          {
            $group: {
              _id: null,
              stores: { $sum: 1 },
              voiceCount: { $sum: '$voiceCount' },
              imageCount: { $sum: '$imageCount' },
              freeCount: { $sum: '$freeCount' },
              audioSeconds: { $sum: '$audioSeconds' },
              inputTokens: { $sum: '$inputTokens' },
              outputTokens: { $sum: '$outputTokens' },
              chargedMicro: { $sum: '$chargedMicro' },
              costMicro: { $sum: '$costMicro' },
            },
          },
        ],
      },
    },
  ]);

  const t = result?.totals?.[0] || {};
  const total = t.stores || 0;

  return {
    summary: {
      stores: total,
      voiceCount: t.voiceCount || 0,
      imageCount: t.imageCount || 0,
      freeCount: t.freeCount || 0,
      audioSeconds: t.audioSeconds || 0,
      inputTokens: t.inputTokens || 0,
      outputTokens: t.outputTokens || 0,
      charged: (t.chargedMicro || 0) / MICRO,
      cost: (t.costMicro || 0) / MICRO,
      profit: ((t.chargedMicro || 0) - (t.costMicro || 0)) / MICRO,
    },
    docs: (result?.docs || []).map((d) => ({
      storeId: d._id,
      storeName: d.store?.name || 'Unknown store',
      contactNo: d.store?.contactNo || '',
      voiceCount: d.voiceCount,
      imageCount: d.imageCount,
      freeCount: d.freeCount,
      audioSeconds: d.audioSeconds,
      inputTokens: d.inputTokens,
      outputTokens: d.outputTokens,
      charged: d.chargedMicro / MICRO,
      cost: d.costMicro / MICRO,
      profit: (d.chargedMicro - d.costMicro) / MICRO,
      balance: Math.max(0, d.balanceMicro) / MICRO,
      lastUsedAt: d.lastUsedAt,
    })),
    page: p,
    limit: l,
    totalPages: Math.max(1, Math.ceil(total / l)),
  };
};

// One store: every AI request with its tokens, charge and actual cost
export const getAiUsageByStore = async ({ storeId, startDate, endDate, page, limit }) => {
  if (!mongoose.Types.ObjectId.isValid(storeId)) throw new ApiError(400, 'Invalid store id');

  const { p, l } = pageOf(page, limit);
  const match = { store: new mongoose.Types.ObjectId(String(storeId)), type: 'debit' };
  if (startDate && endDate) match.createdAt = { $gte: startDate, $lte: endDate };

  const [rows, total] = await Promise.all([
    AiLedger.find(match)
      .sort({ createdAt: -1 })
      .skip((p - 1) * l)
      .limit(l)
      .populate({ path: 'user', select: 'name phone' })
      .lean(),
    AiLedger.countDocuments(match),
  ]);

  return {
    rows: rows.map((r) => ({
      id: r._id,
      date: r.createdAt,
      feature: r.feature,
      source: r.source,
      userName: r.user?.name || '-',
      seconds: r.seconds || 0,
      inputTokens: r.inputTokens || 0,
      outputTokens: r.outputTokens || 0,
      model: r.aiModel || '-',
      charged: (r.amountMicro || 0) / MICRO,
      cost: (r.apiCostMicro || 0) / MICRO,
      profit: ((r.amountMicro || 0) - (r.apiCostMicro || 0)) / MICRO,
    })),
    total,
    page: p,
    totalPages: Math.max(1, Math.ceil(total / l)),
  };
};