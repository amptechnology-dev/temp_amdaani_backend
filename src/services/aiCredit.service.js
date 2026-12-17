import mongoose from 'mongoose';
import { AiWallet, AiLedger } from '../models/aiWallet.model.js';
import { ApiError } from '../utils/responseHandler.js';

const MICRO = 1_000_000;
const DAY = 24 * 60 * 60 * 1000;
const env = (key, fallback) => (Number(process.env[key]) > 0 ? Number(process.env[key]) : fallback);

const INPUT_USD = env('AI_INPUT_USD_PER_1M', 0.3);
const OUTPUT_USD = env('AI_OUTPUT_USD_PER_1M', 2.5);
const USD_INR = env('AI_USD_INR', 90);
const MARKUP = env('AI_MARKUP', 1);
const HOLD = Math.round(env('AI_HOLD_RUPEES', 2) * MICRO);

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

// Gemini call er age: taka ba free request atomically block kora
const reserve = async (store, subscription) => {
  await ensureWallet(store);

  // balance > 0 holei ekta request cholbe; parallel request e beshi overdraft hobe na
  const paid = await AiWallet.findOneAndUpdate(
    { store, balanceMicro: { $gt: 0 } },
    { $inc: { balanceMicro: -HOLD } },
    { new: true }
  );
  if (paid) return { source: 'credit' };

  const free = freeConfig(subscription);
  if (free.limit && free.days) {
    await AiWallet.updateOne({ store, freeStartedAt: null }, { $set: { freeStartedAt: new Date() } });

    const used = await AiWallet.findOneAndUpdate(
      {
        store,
        freeUsed: { $lt: free.limit },
        freeStartedAt: { $gt: new Date(Date.now() - free.days * DAY) },
      },
      { $inc: { freeUsed: 1 } },
      { new: true }
    );
    if (used) return { source: 'free' };
  }

  throw new ApiError(402, 'AI credit sesh. Voice/Image billing use korte recharge ba plan upgrade korun.');
};

// Gemini call er pore: actual token onujayi hisab
const settle = async ({ store, user, feature, subscription, source, usage }) => {
  // Gemini theke response-i asheni: kichu katbe na
  if (!usage?.meta) {
    const undo = source === 'credit' ? { balanceMicro: HOLD } : { freeUsed: -1 };
    await AiWallet.updateOne({ store }, { $inc: undo });
    return null;
  }

  const inputTokens = usage.meta.promptTokenCount || 0;
  const outputTokens = (usage.meta.candidatesTokenCount || 0) + (usage.meta.thoughtsTokenCount || 0);

  // tokens x (USD per 1M) x INR = micro-rupee
  const apiCostMicro = Math.ceil((inputTokens * INPUT_USD + outputTokens * OUTPUT_USD) * USD_INR);
  const charged = source === 'credit' ? Math.ceil(apiCostMicro * MARKUP) : 0;

  const wallet =
    source === 'credit'
      ? await AiWallet.findOneAndUpdate({ store }, { $inc: { balanceMicro: HOLD - charged } }, { new: true })
      : await AiWallet.findOne({ store });

  await AiLedger.create({
    store,
    user,
    feature,
    source,
    type: 'debit',
    amountMicro: charged,
    apiCostMicro,
    inputTokens,
    outputTokens,
    aiModel: usage.model,
  });

  return {
    source,
    charged: charged / MICRO,
    balance: Math.max(0, wallet.balanceMicro) / MICRO,
    freeLeft: freeLeft(wallet, freeConfig(subscription)),
  };
};

export const runWithAiCredit = async ({ storeId, userId, subscription, feature, call }) => {
  const { source } = await reserve(storeId, subscription);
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

  const billing = await settle({ store: storeId, user: userId, feature, subscription, source, usage });
  if (failure) throw failure;

  return { result, billing };
};

export const grantAiCredit = async ({ storeId, rupees, ref }) => {
  const amountMicro = Math.round(Number(rupees || 0) * MICRO);
  if (!(amountMicro > 0)) return;

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await AiLedger.create([{ store: storeId, type: 'credit', source: 'plan', amountMicro, ref }], { session });
      await AiWallet.updateOne({ store: storeId }, { $inc: { balanceMicro: amountMicro } }, { upsert: true, session });
    });
  } catch (err) {
    if (err?.code !== 11000) throw err; // ei payment er credit age-i deya hoyeche
  } finally {
    await session.endSession();
  }
};

export const getAiCreditSummary = async (storeId, subscription) => {
  const wallet = await ensureWallet(storeId);
  const history = await AiLedger.find({ store: storeId }).sort({ createdAt: -1 }).limit(20).lean();

  return {
    balance: Math.max(0, wallet.balanceMicro) / MICRO,
    freeLeft: freeLeft(wallet, freeConfig(subscription)),
    history: history.map((h) => ({
      type: h.type,
      source: h.source,
      feature: h.feature,
      amount: h.amountMicro / MICRO,
      date: h.createdAt,
    })),
  };
};