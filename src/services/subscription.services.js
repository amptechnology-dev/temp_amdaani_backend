import mongoose from 'mongoose';
import { Plan } from '../models/plan.model.js';
import { Subscription, Payment } from '../models/subscription.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { buildPayuFormData } from '../utils/payu.js';
import { getStoreById } from './store.services.js';
import config from '../config/config.js';
import { resetUsage } from '../services/usage.service.js';
import { Referral } from '../models/referral.model.js';
import { ReferralSettings } from '../models/referralSettings.model.js';
import { WalletTransaction } from '../models/wallettransaction.js';
import { UserTracking } from '../models/userTracking.model.js';
import { User } from '../models/user.model.js';
import { grantAiCredit, resolveAiAmount } from './aiCredit.service.js';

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
    },
    { upsert: true, new: true }
  );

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
export const initiatePayment = async (planId, storeId, requestedAmount) => {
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

  // Referral discount and referral wallet apply to regular plans only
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

  const txnid = 'txn_' + Date.now();
  const baseUrl = config.appBaseUrl;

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
    udf3: isAi ? 'ai' : isTopup ? 'topup' : referral ? 'referral' : 'normal',
    udf4: walletUsed.toString(),
  });

  await Payment.create({
    store: storeId,
    amount: amountWithGst,
    walletUsed,
    currency: 'INR',
    method: 'PayU',
    transactionId: txnid,
    status: 'pending',
    kind: isAi ? 'ai' : isTopup ? 'topup' : 'plan',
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

export const verifyAndCreateSubscription = async (paymentResponse) => {
  const paymentDoc = await Payment.findOne({ transactionId: paymentResponse.txnid });
  if (!paymentDoc) throw new ApiError(400, 'Payment not found with transaction ID.');

  // same callback dubar ashle notun subscription hobe na
  if (paymentDoc.status === 'success') return (await Subscription.findById(paymentDoc.subscription)) || paymentDoc;

  if (paymentResponse.status !== 'success') {
    paymentDoc.status = 'failed';
    paymentDoc.notes = paymentResponse.error_Message;
    await paymentDoc.save();
    return null;
  }

  if (paymentDoc.kind === 'ai') {
    await grantAiCredit({
      storeId: paymentDoc.store,
      rupees: paymentDoc.aiCredit,
      ref: `payu:${paymentResponse.txnid}`,
    });

    paymentDoc.status = 'success';
    paymentDoc.paidAt = new Date();
    paymentDoc.method = `PayU - ${paymentResponse.mode}`;
    await paymentDoc.save();

    return (await getCurrentSubscription(paymentDoc.store)) || paymentDoc;
  }

  const planId = paymentResponse.udf1;
  const storeId = new mongoose.Types.ObjectId(paymentResponse.udf2);
  let subscription;

  if (paymentResponse.udf3 === 'topup') {
    const active = await getCurrentSubscription(storeId);
    if (!active || active.price === 0) throw new ApiError(400, 'Cannot topup without active paid subscription');
    subscription = await applyTopUp(active._id, planId);
  } else {
    subscription = await createSubscription({ planId, storeId });
    await resetUsage(subscription._id);

    const walletUsed = Number(paymentDoc.walletUsed || 0);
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

  // AI credit wallet e joma
  const plan = await Plan.findById(planId);
  await grantAiCredit({ storeId, rupees: plan?.ai?.credit, ref: `payu:${paymentResponse.txnid}` });

  paymentDoc.subscription = subscription._id;
  paymentDoc.status = 'success';
  paymentDoc.paidAt = new Date();
  paymentDoc.method = `PayU - ${paymentResponse.mode}`;
  await paymentDoc.save();

  await UserTracking.findOneAndUpdate(
    { storeId: subscription.store },
    { $set: { planPurchased: true, planPurchasedAt: new Date(), currentStage: 'plan_purchased' } }
  );

  return subscription;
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

async function applyTopUp(subscriptionId, topUpPlanId) {
  const subscription = await Subscription.findById(subscriptionId);
  const topUpPlan = await Plan.findById(topUpPlanId);

  if (topUpPlan.planType !== 'topup') {
    throw new Error('Selected plan is not a top-up');
  }

  subscription.topUps.push({
    plan: topUpPlanId,
    appliedAt: new Date(),
    // expiresAt: subscription.endDate, //NOTE: Topup expires at subscription end date so no need to set expiresAt
    usageLimits: topUpPlan.usageLimits,
  });

  return subscription.save();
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
