import mongoose from 'mongoose';
import { Plan } from '../models/plan.model.js';
import { Subscription, Payment } from '../models/subscription.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { buildPayuFormData, validatePayuResponse, fetchPayuVerify } from '../utils/payu.js';
import { getStoreById } from './store.services.js';
import config from '../config/config.js';
import { resetUsage } from '../services/usage.service.js';
import { Referral } from '../models/referral.model.js';
import { ReferralSettings } from '../models/referralSettings.model.js';
import { WalletTransaction } from '../models/wallettransaction.js';
import { UserTracking } from '../models/userTracking.model.js';
import { User } from '../models/user.model.js';
import { Store } from '../models/store.model.js';
import { grantAiCredit, resolveAiAmount } from './aiCredit.service.js';
import crypto from 'crypto';
import logger from '../config/logger.js';
import { bootstrapBatches } from './batch.service.js';
import { computeGst } from '../utils/gst.js';

export const syncStorePlanSettings = async (storeId) => {
  try {
    const sub = await Subscription.findOne({
      store: storeId,
      status: 'active',
      endDate: { $gte: new Date() },
    })
      .sort({ price: -1, createdAt: -1 })
      .populate('plan');

    if (!sub || sub.settingsSyncedAt) return;

    const has = (key) => Boolean(sub.enabledFeatures?.[key] ?? sub.plan?.enabledFeatures?.[key]);

    const store = await Store.findById(storeId).select('settings').lean();

    let barcode = has('batchTracking');
    let batchNumber = has('batchNumberTracking');

    // duto ek sathe ON thake na: plan-e duto thakle user-er ager pochondo rakho
    if (barcode && batchNumber) {
      batchNumber = !!store?.settings?.batchNumberTracking;
      barcode = !batchNumber;
    }

    await Store.updateOne(
      { _id: storeId },
      {
        $set: {
          'settings.purchaseOrderManagement': has('purchaseManagement'),
          'settings.stockManagement': has('stockManagement'),
          'settings.batchTracking': barcode,
          'settings.batchNumberTracking': batchNumber,
        },
      }
    );

    // ager stock opening batch-e niye jao
    if (barcode || batchNumber) await bootstrapBatches(storeId);

    await Subscription.updateOne({ _id: sub._id }, { $set: { settingsSyncedAt: new Date() } });
  } catch (err) {
    logger.error({ storeId: String(storeId), msg: err.message }, 'plan settings sync failed');
  }
};

export const getActivePlans = async () => {
  return Plan.find({ isActive: true });
};

export const createSubscription = async (data) => {
  const { planId, storeId } = data;
  const plan = await Plan.findById(planId);
  if (!plan) throw new ApiError(404, 'Plan not found');

  // First, check for existing active subscription
  const activeSubscription = await getCurrentSubscription(storeId);

  if (activeSubscription && activeSubscription.price > 0) {
    // If there's an active paid subscription, use createUpcomingSubscription
    return createUpcomingSubscription({
      planId,
      storeId,
    });
  }

  // Only cancel active subscription if we're not creating an upcoming one
  await Subscription.findOneAndUpdate({ store: storeId, status: 'active' }, { $set: { status: 'canceled' } });

  // Create new active subscription
  const startDate = new Date();
  const endDate = new Date(startDate);
  endDate.setDate(startDate.getDate() + plan.durationDays);

  return Subscription.create({
    store: storeId,
    plan: planId,
    planName: plan.name,
    price: plan.price,
    durationDays: plan.durationDays,
    baseUsageLimits: plan.usageLimits,
    enabledFeatures: plan.enabledFeatures,
    startDate,
    endDate,
    status: 'active',
  });
};

export const createOrRenewFreePlan = async (storeId) => {
  const freePlan = await Plan.findOne({ price: 0, isActive: true, planType: { $nin: ['topup', 'ai'] } });
  if (!freePlan) {
    throw new ApiError(404, 'Free plan not found');
  }

  const today = new Date();
  let subscription = await Subscription.findOne({
    store: storeId,
    plan: freePlan._id,
  });
  if (subscription) {
    if (subscription.status === 'active' && subscription.endDate >= today) return { subscription, renewed: false };
  }
  // Renew: update existing subscription
  const startDate = new Date();
  const endDate = new Date(startDate);
  endDate.setDate(startDate.getDate() + freePlan.durationDays);

  const newSubscription = await Subscription.findOneAndUpdate(
    { store: storeId, plan: freePlan._id },
    {
      planName: freePlan.name,
      price: freePlan.price,
      durationDays: freePlan.durationDays,
      baseUsageLimits: freePlan.usageLimits,
      enabledFeatures: freePlan.enabledFeatures,
      startDate,
      endDate,
      status: 'active',
      settingsSyncedAt: null,
    },
    { upsert: true, new: true }
  );
  await syncStorePlanSettings(storeId);
  return { subscription: newSubscription, renewed: true };
};

/**
 * Initiate payment
 * @param {ObjectId} planId - Plan ID
 * @param {ObjectId} storeId - Store ID
 * @param {string} type - Payment type: 'subscription' or 'topup'
 * @returns {Promise<{ txnid: string, paymentUrl: string, formData: Object }>} Payment details
 * @throws {Error} If plan or store not found
 */
export const initiatePayment = async (planId, storeId, requestedAmount, platform = 'web') => {
  const [plan, store] = await Promise.all([Plan.findById(planId), getStoreById(storeId)]);
  if (!plan || !store) throw new ApiError(404, 'Plan or store not found');

  const isTopup = plan.planType === 'topup';
  const isAi = plan.planType === 'ai';

  if (isTopup) {
    const active = await getCurrentSubscription(storeId);
    if (!active || active.price === 0) {
      throw new ApiError(400, 'A top-up requires an active paid plan');
    }
  }

  let aiAmount = 0;
  if (isAi) {
    const active = await getCurrentSubscription(storeId);
    if (!active) throw new ApiError(400, 'You need an active plan to buy AI credit');
    if (!(plan.ai?.audioRate > 0 && plan.ai?.imageRate > 0)) throw new ApiError(400, 'AI rates are not configured');
    aiAmount = resolveAiAmount(plan, requestedAmount);
  }

  let discount = 0;
  let referral = null;
  let walletUsed = 0;
  let currentWallet = 0;

  if (!isTopup && !isAi) {
    referral = await Referral.findOne({ referredStore: storeId, rewardStatus: 'pending' });

    if (referral) {
      const settings = await ReferralSettings.findOne({ isActive: true });
      if (settings) {
        const expiryDate = new Date(referral.createdAt.getTime() + settings.validityDays * 24 * 60 * 60 * 1000);
        if (new Date() <= expiryDate) discount = settings.receiverAmount || 0;
        else referral = null;
      }
    }

    const walletBalance = await WalletTransaction.aggregate([
      { $match: { store: store._id } },
      {
        $group: {
          _id: '$store',
          balance: {
            $sum: {
              $cond: [
                { $eq: ['$type', 'credit'] },
                { $cond: [{ $eq: ['$isExpiry', false] }, '$amount', 0] },
                { $multiply: ['$amount', -1] },
              ],
            },
          },
        },
      },
    ]);
    currentWallet = walletBalance?.[0]?.balance || 0;
  }

  const basePrice = isAi ? aiAmount : Number(plan.price || 0);
  const priceAfterDiscount = Math.max(0, basePrice - discount);
  if (currentWallet > 0) walletUsed = Math.min(currentWallet, priceAfterDiscount);

  const payableAmount = priceAfterDiscount - walletUsed;
  const gstAmount = payableAmount * 0.18;
  const amountWithGst = parseFloat((payableAmount + gstAmount).toFixed(2));

  const txnid = `txn_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const baseUrl = config.appBaseUrl;
  const kind = isAi ? 'ai' : isTopup ? 'topup' : 'plan';

  const formData = buildPayuFormData({
    txnid,
    amount: amountWithGst,
    productinfo: isAi ? `${plan.name} - ${aiAmount}` : plan.name,
    firstname: store.name,
    email: store.email || `noemail-${txnid}@amptechnology.in`,
    phone: store.contactNo,
    surl: `${baseUrl}/api/subscription/verify-payment`,
    furl: `${baseUrl}/api/subscription/verify-payment`,
    udf1: plan._id?.toString() || '',
    udf2: store._id?.toString() || '',
    udf3: kind,
  });

  await Payment.create({
    store: storeId,
    plan: plan._id, // NEW: body theke na niye DB theke nibo
    platform: platform === 'app' ? 'app' : 'web', // NEW: redirect kothay jabe
    amount: amountWithGst,
    walletUsed,
    currency: 'INR',
    method: 'PayU',
    transactionId: txnid,
    status: 'pending',
    kind,
    aiCredit: aiAmount,
  });

  const paymentUrl = config.payu.testMode ? 'https://test.payu.in/_payment' : 'https://secure.payu.in/_payment';

  return {
    txnid,
    paymentUrl,
    formData,
    debug: { basePrice, discount, walletUsed, payableAmount, gstAmount, amountWithGst, walletBalance: currentWallet },
  };
};

const toResult = (payment) => ({
  status: payment.status === 'success' ? 'success' : payment.status === 'processing' ? 'pending' : 'failure',
  payment,
});

export const verifyAndCreateSubscription = async (body) => {
  const { txnid } = body;
  if (typeof txnid !== 'string' || !txnid) throw new ApiError(400, 'txnid missing');

  // 1. Authenticity check: callback hash valid hole ok, na hole PayU server theke confirm
  let paymentResponse = body;
  if (!validatePayuResponse(body)) {
    let verified;
    try {
      verified = await fetchPayuVerify(txnid);
    } catch (e) {
      logger.error({ txnid, msg: e.message }, 'verify: PayU verify_payment call failed');
      throw new ApiError(400, 'Invalid PayU signature');
    }

    if (!verified?.ok) {
      logger.warn({ txnid, verified: verified?.raw }, 'verify: PayU has no such transaction');
      throw new ApiError(400, 'Invalid PayU signature');
    }

    logger.info(
      { txnid, status: verified.status, unmapped: verified.unmappedstatus, amount: verified.amount },
      'verify: callback hash mismatch, using PayU verify_payment'
    );

    // body-r status/amount/mode trust korbo na, PayU-r answer use korbo
    paymentResponse = {
      ...body,
      status: verified.status,
      amount: verified.amount,
      mode: verified.mode || body.mode,
      error_Message: verified.error_Message || body.error_Message,
    };
  }

  const paymentDoc = await Payment.findOne({ transactionId: txnid });
  if (!paymentDoc) throw new ApiError(400, 'Payment not found with transaction ID.');

  // 2. Atomic claim: duibar callback ashle shudhu ekta process korbe
  const claimed = await Payment.findOneAndUpdate(
    { transactionId: txnid, status: 'pending' },
    { $set: { status: 'processing' } },
    { new: true }
  );
  if (!claimed) return toResult(await Payment.findOne({ transactionId: txnid }));

  try {
    // 3. Gateway failure
    if (paymentResponse.status !== 'success') {
      claimed.status = 'failed';
      claimed.notes = paymentResponse.error_Message || paymentResponse.error || 'Payment failed';
      await claimed.save();
      logger.warn({ txnid, notes: claimed.notes }, 'verify: gateway reported failure');
      return toResult(claimed);
    }

    // 4. Amount mismatch
    if (Math.abs(Number(paymentResponse.amount) - Number(claimed.amount)) > 0.01) {
      claimed.status = 'failed';
      claimed.notes = `Amount mismatch: got ${paymentResponse.amount}, expected ${claimed.amount}`;
      await claimed.save();
      logger.warn({ txnid, notes: claimed.notes }, 'verify: amount mismatch');
      return toResult(claimed);
    }

    const storeId = claimed.store;
    const planId = claimed.plan; // body (udf1) theke na, DB theke

    // 5. AI credit purchase
    if (claimed.kind === 'ai') {
      await grantAiCredit({ storeId, rupees: claimed.aiCredit, ref: `payu:${txnid}` });
      claimed.status = 'success';
      claimed.paidAt = new Date();
      claimed.method = `PayU - ${paymentResponse.mode}`;
      await claimed.save();
      return toResult(claimed);
    }

    let subscription;

    if (claimed.kind === 'topup') {
      const active = await getCurrentSubscription(storeId);
      if (!active || active.price === 0) throw new ApiError(400, 'Cannot topup without active paid subscription');
      subscription = await applyTopUp(active._id, planId);
    } else {
      subscription = await createSubscription({ planId, storeId });
      await resetUsage(subscription._id);

      const walletUsed = Number(claimed.walletUsed || 0);
      if (walletUsed > 0) {
        await WalletTransaction.create({ store: storeId, amount: walletUsed, type: 'debit', source: 'plan' });

        let remaining = walletUsed;
        const credits = await WalletTransaction.find({ store: storeId, type: 'credit', isExpiry: false }).sort({
          createdAt: 1,
        });

        for (const credit of credits) {
          if (remaining <= 0) break;
          if (credit.amount <= remaining) {
            remaining -= credit.amount;
            credit.amount = 0;
            credit.isExpiry = true;
          } else {
            credit.amount -= remaining;
            remaining = 0;
          }
          await credit.save();
        }
      }

      const referral = await Referral.findOne({ referredStore: storeId, rewardStatus: 'pending' });
      const settings = referral && (await ReferralSettings.findOne({ isActive: true }));

      if (referral && settings) {
        const expiryDate = new Date(referral.createdAt.getTime() + settings.validityDays * 24 * 60 * 60 * 1000);

        if (new Date() <= expiryDate) {
          await WalletTransaction.create({
            store: referral.referrerStore,
            amount: settings.senderAmount,
            type: 'credit',
            source: 'referral',
            referralId: referral._id,
          });
          referral.senderReward = settings.senderAmount;
          referral.receiverReward = settings.receiverAmount;
          referral.planId = planId;
          referral.rewardStatus = 'completed';
          referral.rewardAppliedAt = new Date();
        } else {
          referral.rewardStatus = 'expired';
        }
        await referral.save();
      }
    }

    // 6. Plan-er sathe AI credit
    const plan = await Plan.findById(planId);
    await grantAiCredit({ storeId, rupees: plan?.ai?.credit, ref: `payu:${txnid}` });

    claimed.subscription = subscription._id;
    claimed.status = 'success';
    claimed.paidAt = new Date();
    claimed.method = `PayU - ${paymentResponse.mode}`;
    await claimed.save();

    await syncStorePlanSettings(storeId);

    await UserTracking.findOneAndUpdate(
      { storeId: subscription.store },
      { $set: { planPurchased: true, planPurchasedAt: new Date(), currentStage: 'plan_purchased' } }
    );

    logger.info({ txnid, storeId: String(storeId) }, 'verify: payment success');
    return toResult(claimed);
  } catch (err) {
    logger.error({ txnid, msg: err.message }, 'verify: processing_error');
    // PayU te taka kete gele 'failed' na kore 'pending' e rakhlam, retry-r jonno
    await Payment.updateOne(
      { transactionId: txnid, status: 'processing' },
      { $set: { status: 'pending', notes: `processing_error: ${err.message}` } }
    );
    throw err;
  }
};

export const getCurrentSubscription = async (storeId) => {
  const subscription = await Subscription.findOne({
    store: storeId,
    status: 'active',
    endDate: { $gte: new Date() },
  }).populate('plan');
  return subscription;
};

export const updateSubscription = async (subscriptionId, data) => {
  return Subscription.findByIdAndUpdate(subscriptionId, data, { new: true });
};

export const getPayments = async (storeId) => {
  return Payment.find({ store: storeId }).populate('subscription').lean();
};

const FEATURE_SETTING = {
  stockManagement: 'stockManagement',
  purchaseManagement: 'purchaseOrderManagement',
  batchTracking: 'batchTracking',
  batchNumberTracking: 'batchNumberTracking',
};

// top-up theke NOTUN pawa feature-er setting ON koro, baki setting-e haat dibe na
const enableTopUpSettings = async (storeId, keys) => {
  try {
    const store = await Store.findById(storeId).select('settings').lean();
    const $set = {};

    for (const key of keys) {
      if (FEATURE_SETTING[key]) $set[`settings.${FEATURE_SETTING[key]}`] = true;
    }

    // barcode ar batch number ek sathe ON thake na
    const batchAlreadyOn = store?.settings?.batchTracking || store?.settings?.batchNumberTracking;
    if (batchAlreadyOn) {
      delete $set['settings.batchTracking'];
      delete $set['settings.batchNumberTracking'];
    } else if ($set['settings.batchTracking']) {
      delete $set['settings.batchNumberTracking'];
    }

    if (!Object.keys($set).length) return;
    await Store.updateOne({ _id: storeId }, { $set });

    if ($set['settings.batchTracking'] || $set['settings.batchNumberTracking']) {
      await bootstrapBatches(storeId);
    }
  } catch (err) {
    logger.error({ storeId: String(storeId), msg: err.message }, 'top-up settings update failed');
  }
};

async function applyTopUp(subscriptionId, topUpPlanId) {
  const subscription = await Subscription.findById(subscriptionId).populate('plan');
  const topUpPlan = await Plan.findById(topUpPlanId).lean();

  if (topUpPlan?.planType !== 'topup') {
    throw new Error('Selected plan is not a top-up');
  }

  const features = topUpPlan.enabledFeatures || {};
  const gained = [];

  for (const [key, on] of Object.entries(features)) {
    if (!on) continue;
    const had = subscription.enabledFeatures?.[key] ?? subscription.plan?.enabledFeatures?.[key];
    if (!had) gained.push(key);
    subscription.set(`enabledFeatures.${key}`, true);
  }

  subscription.topUps.push({
    plan: topUpPlanId,
    appliedAt: new Date(),
    expiresAt: subscription.endDate,
    usageLimits: { invoices: topUpPlan.usageLimits?.invoices || 0 },
    enabledFeatures: features,
    aiCredit: topUpPlan.ai?.credit || 0,
  });

  const saved = await subscription.save();
  await enableTopUpSettings(saved.store, gained);
  return saved;
}

export const getLastSubscription = async (storeId) => {
  const subscription = await Subscription.findOne({
    store: storeId,
    status: { $in: ['expired', 'canceled'] },
  })
    .sort({ endDate: -1 })
    .limit(1)
    .populate('plan');
  return subscription;
};

const createUpcomingSubscription = async (data) => {
  const { planId, storeId } = data;
  const plan = await Plan.findById(planId);
  if (!plan) throw new ApiError(404, 'Plan not found');

  // Fetch current active subscription
  const activeSubscription = await getCurrentSubscription(storeId);
  if (!activeSubscription) {
    throw new ApiError(400, 'Cannot create upcoming subscription without an active subscription');
  }

  let startDate = new Date(activeSubscription.endDate);
  startDate.setDate(startDate.getDate() + 1); // Move to next day
  startDate.setHours(0, 0, 0, 0); // Set to start of day
  let endDate = new Date(startDate);
  endDate.setDate(startDate.getDate() + plan.durationDays);
  const lastUpcomingSubscription = await getUpcomingSubscriptions(storeId);
  if (lastUpcomingSubscription.length > 0) {
    startDate = new Date(lastUpcomingSubscription[lastUpcomingSubscription.length - 1].endDate);
    startDate.setDate(startDate.getDate() + 1); // Move to next day
    startDate.setHours(0, 0, 0, 0); // Set to start of day
    endDate = new Date(startDate);
    endDate.setDate(startDate.getDate() + plan.durationDays);
  }

  return Subscription.create({
    store: storeId,
    plan: planId,
    planName: plan.name,
    price: plan.price,
    durationDays: plan.durationDays,
    baseUsageLimits: plan.usageLimits,
    enabledFeatures: plan.enabledFeatures,
    startDate,
    endDate,
    status: 'upcoming',
  });
};

export const getUpcomingSubscriptions = async (storeId) => {
  const subscription = await Subscription.find({
    store: storeId,
    status: 'upcoming',
  }).populate('plan');
  return subscription;
};

export const getSubscriptionHistory = async (storeId) => {
  const subscriptions = await Subscription.find({
    store: storeId,
  })
    .populate('plan', 'name price durationDays usageLimits')
    .sort({
      createdAt: -1,
    });

  const payments = await Payment.find({
    store: storeId,
    status: 'success',
  }).sort({
    createdAt: -1,
  });

  // current active plan
  const currentPlan =
    subscriptions.find((sub) => sub.status === 'active' && new Date(sub.endDate) >= new Date()) || null;

  // expired/cancelled plans
  const previousPlans = subscriptions.filter((sub) => sub.status === 'expired' || sub.status === 'canceled');

  // upcoming plans
  const upcomingPlans = subscriptions.filter((sub) => sub.status === 'upcoming');

  return {
    currentPlan,

    previousPlans,

    upcomingPlans,

    allPlans: subscriptions,

    payments,
  };
};

export const getUserSubscriptionDetails = async (userId) => {
  const user = await User.findById(userId).populate('store').populate('role');

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const storeId = user.store?._id;

  if (!storeId) {
    throw new ApiError(404, 'Store not found for this user');
  }

  // -------------------------
  // Current Subscription
  // -------------------------
  const currentPlan = await Subscription.findOne({
    store: storeId,
    status: 'active',
  })
    .populate('plan')
    .sort({
      createdAt: -1,
    });

  // -------------------------
  // Previous Subscription
  // -------------------------
  const previousPlan = await Subscription.findOne({
    store: storeId,
    status: {
      $in: ['expired', 'canceled'],
    },
  })
    .populate('plan')
    .sort({
      endDate: -1,
    });

  // -------------------------
  // Upcoming Subscription
  // -------------------------
  const upcomingPlans = await Subscription.find({
    store: storeId,
    status: 'upcoming',
  })
    .populate('plan')
    .sort({
      startDate: 1,
    });

  // -------------------------
  // All Payments
  // -------------------------
  const payments = await Payment.find({
    store: storeId,
  })
    .populate({
      path: 'subscription',
      populate: {
        path: 'plan',
      },
    })
    .sort({
      createdAt: -1,
    });

  // -------------------------
  // Full Subscription History
  // -------------------------
  const allSubscriptions = await Subscription.find({
    store: storeId,
  })
    .populate('plan')
    .sort({
      createdAt: -1,
    });

  return {
    user,
    store: user.store,

    currentPlan,

    previousPlan,

    upcomingPlans,

    subscriptions: allSubscriptions,

    payments,
  };
};

export const storeHasFeature = async (storeId, featureKey) => {
  const sub = await getCurrentSubscription(storeId);
  if (!sub) return false;
  return Boolean(sub.enabledFeatures?.[featureKey] ?? sub.plan?.enabledFeatures?.[featureKey] ?? false);
};

// ======================================================================
// SUPER ADMIN: store-wise subscription + feature management
// ======================================================================
const ADMIN_FEATURE_KEYS = [
  'manageStaff',
  'stockManagement',
  'orders',
  'reports',
  'purchaseManagement',
  'batchTracking',
  'batchNumberTracking',
];

const escapeRegexAdmin = (str = '') => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// subscription e value thakle seta, na thakle plan er value
const resolveFeatures = (sub) =>
  Object.fromEntries(
    ADMIN_FEATURE_KEYS.map((key) => [key, Boolean(sub.enabledFeatures?.[key] ?? sub.plan?.enabledFeatures?.[key])])
  );

const serializeAdminSub = (sub) => ({
  _id: sub._id,
  planName: sub.planName || sub.plan?.name || 'Unknown plan',
  planType: sub.plan?.planType || 'regular',
  price: sub.price,
  durationDays: sub.durationDays,
  status: sub.status,
  startDate: sub.startDate,
  endDate: sub.endDate,
  invoiceLimit: sub.baseUsageLimits?.unlimited ? 'Unlimited' : sub.baseUsageLimits?.invoices || 0,
  topUpCount: sub.topUps?.length || 0,
  features: resolveFeatures(sub),
});

export const getAdminStoreSubscriptions = async ({ search = '', page = 1, limit = 20 } = {}) => {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(100, Math.max(1, Number(limit) || 20));
  const now = new Date();

  const filter = {
    $or: [{ status: 'active', endDate: { $gte: now } }, { status: 'upcoming' }],
  };

  const q = String(search || '').trim().slice(0, 50);
  if (q) {
    const regex = new RegExp(escapeRegexAdmin(q), 'i');
    const stores = await Store.find({ $or: [{ name: regex }, { contactNo: regex }, { email: regex }] })
      .select('_id')
      .lean();
    filter.store = { $in: stores.map((s) => s._id) };
  }

  const subs = await Subscription.find(filter)
    .populate('store', 'name type contactNo email isActive userId address')
    .populate('plan', 'name planType price enabledFeatures')
    .sort({ price: -1, createdAt: -1 })
    .lean();

  // store wise group
  const byStore = new Map();
  for (const sub of subs) {
    if (!sub.store?._id) continue; // store delete hoye gele skip
    const key = String(sub.store._id);

    if (!byStore.has(key)) byStore.set(key, { store: sub.store, current: null, upcoming: [] });
    const row = byStore.get(key);

    if (sub.status === 'active') {
      // price desc sort kora, tai prothom active ta-i current (syncStorePlanSettings er moto)
      if (!row.current) row.current = serializeAdminSub(sub);
    } else {
      row.upcoming.push(serializeAdminSub(sub));
    }
  }

  const rows = Array.from(byStore.values()).map((row) => ({
    ...row,
    upcoming: row.upcoming.sort((a, b) => new Date(a.startDate) - new Date(b.startDate)),
  }));

  rows.sort((a, b) => String(a.store.name || '').localeCompare(String(b.store.name || '')));

  const totalDocs = rows.length;
  return {
    docs: rows.slice((p - 1) * l, p * l),
    totalDocs,
    page: p,
    limit: l,
    totalPages: Math.max(1, Math.ceil(totalDocs / l)),
  };
};

export const updateSubscriptionFeaturesByAdmin = async (subscriptionId, features = {}) => {
  if (!mongoose.Types.ObjectId.isValid(subscriptionId)) {
    throw new ApiError(400, 'Invalid subscription id');
  }
  if (!features || typeof features !== 'object' || Array.isArray(features)) {
    throw new ApiError(400, 'enabledFeatures is required');
  }

  const subscription = await Subscription.findById(subscriptionId).populate('plan');
  if (!subscription) throw new ApiError(404, 'Subscription not found');

  if (!['active', 'upcoming'].includes(subscription.status)) {
    throw new ApiError(400, 'Only active or upcoming subscriptions can be changed');
  }
  if (subscription.status === 'active' && new Date(subscription.endDate) < new Date()) {
    throw new ApiError(400, 'This subscription has already expired');
  }

  // sudhu valid key + boolean value
  const changes = {};
  for (const key of ADMIN_FEATURE_KEYS) {
    if (typeof features[key] === 'boolean') changes[key] = features[key];
  }
  if (!Object.keys(changes).length) throw new ApiError(400, 'No valid feature change found');

  const before = resolveFeatures(subscription);
  const after = { ...before, ...changes };

  if (after.batchTracking && after.batchNumberTracking) {
    throw new ApiError(400, 'Barcode tracking and batch number tracking cannot be ON together');
  }

  const gained = [];
  for (const [key, value] of Object.entries(changes)) {
    subscription.set(`enabledFeatures.${key}`, value);
    if (value && !before[key]) gained.push(key);
  }
  await subscription.save();

  // active hole store settings o ON hobe. upcoming hole plan active howar somoy sync hobe
  if (subscription.status === 'active' && gained.length) {
    await enableTopUpSettings(subscription.store, gained);
  }

  logger.info(
    { subscriptionId: String(subscriptionId), storeId: String(subscription.store), changes },
    'admin: subscription features updated'
  );

  return serializeAdminSub(subscription.toObject());
};

// ======================================================================
// SUPER ADMIN: plan-er feature change existing subscriber-der e apply
// ======================================================================
export const applyPlanFeaturesToSubscribers = async (planId, features = {}) => {
  if (!mongoose.Types.ObjectId.isValid(planId)) throw new ApiError(400, 'Invalid plan id');
  if (!features || typeof features !== 'object' || Array.isArray(features)) {
    throw new ApiError(400, 'enabledFeatures is required');
  }

  const plan = await Plan.findById(planId).lean();
  if (!plan) throw new ApiError(404, 'Plan not found');

  // sudhu valid key + boolean
  const changes = {};
  for (const key of ADMIN_FEATURE_KEYS) {
    if (typeof features[key] === 'boolean') changes[key] = features[key];
  }
  if (!Object.keys(changes).length) throw new ApiError(400, 'No valid feature change found');

  if (changes.batchTracking && changes.batchNumberTracking) {
    throw new ApiError(400, 'Barcode tracking and batch number tracking cannot be ON together');
  }

  // ekta ON hole onnota OFF
  if (changes.batchTracking === true && changes.batchNumberTracking === undefined) {
    changes.batchNumberTracking = false;
  }
  if (changes.batchNumberTracking === true && changes.batchTracking === undefined) {
    changes.batchTracking = false;
  }

  const subs = await Subscription.find({
    plan: planId,
    $or: [{ status: 'active', endDate: { $gte: new Date() } }, { status: 'upcoming' }],
  });

  let updated = 0;
  let settingsEnabled = 0;
  const failed = [];

  for (const sub of subs) {
    try {
      const gained = [];

      for (const [key, value] of Object.entries(changes)) {
        // sub-e age theke explicit true thakle notun kore pawa noy
        if (value && sub.enabledFeatures?.[key] !== true) gained.push(key);
        sub.set(`enabledFeatures.${key}`, value);
      }
      await sub.save();
      updated += 1;

      // active hole store settings o ON hobe. upcoming hole active howar somoy sync hobe
      if (sub.status === 'active' && gained.length) {
        await enableTopUpSettings(sub.store, gained);
        settingsEnabled += 1;
      }
    } catch (err) {
      logger.error({ subscriptionId: String(sub._id), msg: err.message }, 'admin: apply plan features failed');
      failed.push(String(sub._id));
    }
  }

  logger.info(
    { planId: String(planId), changes, matched: subs.length, updated, failed: failed.length },
    'admin: plan features applied to subscribers'
  );

  return { matched: subs.length, updated, settingsEnabled, failed };
};

// ======================================================================
// SUPER ADMIN: GST payment report
// ======================================================================
const toIstDate = (value, time) => {
  if (!value) return null;
  const date = new Date(`${value}T${time}+05:30`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime())) {
    throw new ApiError(400, 'Invalid date. Use YYYY-MM-DD');
  }
  return date;
};

const KIND_LABEL = { topup: ' (Top-up)', ai: ' (AI Credit)' };

export const getAdminPaymentReport = async ({ from, to, search = '' } = {}) => {
  const filter = { status: 'success' };

  const range = {};
  const start = toIstDate(from, '00:00:00.000');
  const end = toIstDate(to, '23:59:59.999');
  if (start) range.$gte = start;
  if (end) range.$lte = end;

  // old payments may not have paidAt, so fall back to createdAt
  if (start || end) filter.$or = [{ paidAt: range }, { paidAt: null, createdAt: range }];

  const q = String(search || '').trim().slice(0, 50);
  if (q) {
    const regex = new RegExp(escapeRegexAdmin(q), 'i');
    const stores = await Store.find({ $or: [{ name: regex }, { contactNo: regex }, { gstNumber: regex }] })
      .select('_id')
      .lean();
    filter.store = { $in: stores.map((s) => s._id) };
  }

  const payments = await Payment.find(filter)
    .populate('store', 'name contactNo gstNumber address')
    .populate('plan', 'name')
    .populate('subscription', 'planName')
    .lean();

  const rows = payments
    .map((payment) => {
      const { store } = payment;
      const address = store?.address || {};
      const planName = payment.plan?.name || payment.subscription?.planName || 'Unknown plan';

      return {
        _id: payment._id,
        date: payment.paidAt || payment.createdAt,
        transactionId: payment.transactionId,
        storeName: store?.name || 'Deleted store',
        address: [address.street, address.city, address.state, address.postalCode].filter(Boolean).join(', '),
        contactNo: store?.contactNo || '',
        gstin: store?.gstNumber || '',
        planName: `${planName}${KIND_LABEL[payment.kind] || ''}`,
        ...computeGst(payment.amount, store),
      };
    })
    .sort((a, b) => new Date(b.date) - new Date(a.date));

  return { rows };
};
