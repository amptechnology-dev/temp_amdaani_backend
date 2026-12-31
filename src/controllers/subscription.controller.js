import expressAsyncHandler from 'express-async-handler';
import * as subscriptionService from '../services/subscription.services.js';
import { getUsage, resetUsage } from '../services/usage.service.js';
import { ApiResponse } from '../utils/responseHandler.js';
import { getAiPlanInfo } from '../services/aiCredit.service.js';
// import pick from '../utils/pick.js';
import config from '../config/config.js';
import logger from '../config/logger.js';
import { diagnosePayuHash } from '../utils/payu.js';

export const getActivePlans = expressAsyncHandler(async (req, res) => {
  const plans = await subscriptionService.getActivePlans();
  return new ApiResponse(200, plans, 'Plans fetched successfully!').send(res);
});
export const createOrRenewFreePlan = expressAsyncHandler(async (req, res) => {
  const subscription = await subscriptionService.createOrRenewFreePlan(req.user.store);
  if (subscription.renewed) await resetUsage(subscription.subscription._id);
  return new ApiResponse(200, subscription, 'Subscription created successfully!').send(res);
});
export const initiatePayment = expressAsyncHandler(async (req, res) => {
  const payment = await subscriptionService.initiatePayment(
    req.body.planId,
    req.user.store,
    req.body.amount,
    req.body.platform // 'web' ba 'app'
  );
  return new ApiResponse(200, payment, 'Payment initiated successfully!').send(res);
});
export const getAiPlan = expressAsyncHandler(async (req, res) => {
  const data = await getAiPlanInfo(req.query.amount);
  return new ApiResponse(200, data, 'AI plan fetched successfully!').send(res);
});
export const verifyPayment = expressAsyncHandler(async (req, res) => {
  const { txnid = '' } = req.body;
  let status = 'failure';
  let platform = 'web';
  let amount = req.body.amount || '';

  try {
    const result = await subscriptionService.verifyAndCreateSubscription(req.body);
    status = result.status; // 'success' | 'failure' | 'pending'
    platform = result.payment.platform;
    amount = result.payment.amount;
  } catch (err) {
    logger.error(
      {
        err: { message: err.message, statusCode: err.statusCode },
        diag: diagnosePayuHash(req.body),
      },
      `verifyPayment failed txnid=${txnid}`
    );
  }

  const qs = new URLSearchParams({ txnid, amount: String(amount), status }).toString();

  let target;
  if (platform === 'app') {
    target = `${config.appBaseUrl}/api/subscription/payment-result?${qs}`;
  } else {
    // Web: existing Next.js page-gulo
    const page = status === 'failure' ? 'payment-failure' : 'payment-success';
    target = `${config.frontendUrl}/dashboard/pricing/${page}?${qs}`;
  }

  return res.redirect(303, target);
});
export const paymentResultPage = (req, res) => {
  const txnid = String(req.query.txnid || '');
  const amount = String(req.query.amount || '');
  const status = req.query.status === 'success' ? 'success' : 'failure';

  const qs = new URLSearchParams({ txnid, amount, status }).toString();
  const deepLink = `billing://payment-${status}?${qs}`.replace(/&/g, '&amp;');

  res.status(200).send(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0;url=${deepLink}" />
    <title>Payment ${status}</title>
  </head>
  <body style="font-family:sans-serif;text-align:center;padding-top:60px">
    <p>Payment ${status === 'success' ? 'successful' : 'failed'}. Redirecting to app...</p>
    <p><a href="${deepLink}">Open app</a></p>
  </body>
</html>`);
};
export const getActiveSubscription = expressAsyncHandler(async (req, res) => {
  await subscriptionService.syncStorePlanSettings(req.user.store);
  const subscription = await subscriptionService.getCurrentSubscription(req.user.store);
  if (!subscription) return new ApiResponse(200, null, 'No active subscription found for this store!').send(res);

  const usage = await getUsage(subscription._id);
  return new ApiResponse(200, { subscription, usage }, 'Subscription fetched successfully!').send(res);
});
export const getPayments = expressAsyncHandler(async (req, res) => {
  const payments = await subscriptionService.getPayments(req.user.store);
  return new ApiResponse(200, payments, 'Payments fetched successfully!').send(res);
});
export const getLastSubscription = expressAsyncHandler(async (req, res) => {
  const subscription = await subscriptionService.getLastSubscription(req.user.store);
  return new ApiResponse(200, subscription, 'Subscription fetched successfully!').send(res);
});
export const getUpcomingSubscriptions = expressAsyncHandler(async (req, res) => {
  const subscriptions = await subscriptionService.getUpcomingSubscriptions(req.user.store);
  return new ApiResponse(200, subscriptions, 'Subscriptions fetched successfully!').send(res);
});
export const getSubscriptionHistory = expressAsyncHandler(async (req, res) => {
  const data = await subscriptionService.getSubscriptionHistory(req.user.store);

  return new ApiResponse(200, data, 'Subscription history fetched successfully!').send(res);
});

export const getUserSubscriptionDetails = expressAsyncHandler(async (req, res) => {
  const { userId } = req.params;

  const data = await subscriptionService.getUserSubscriptionDetails(userId);

  return new ApiResponse(200, data, 'User subscription details fetched successfully!').send(res);
});

export const getAdminStoreSubscriptions = expressAsyncHandler(async (req, res) => {
  const data = await subscriptionService.getAdminStoreSubscriptions({
    search: req.query.search,
    page: req.query.page,
    limit: req.query.limit,
  });
  return new ApiResponse(200, data, 'Store subscriptions fetched successfully!').send(res);
});

export const updateSubscriptionFeaturesByAdmin = expressAsyncHandler(async (req, res) => {
  const data = await subscriptionService.updateSubscriptionFeaturesByAdmin(
    req.params.subscriptionId,
    req.body.enabledFeatures
  );
  return new ApiResponse(200, data, 'Subscription features updated successfully!').send(res);
});

export const applyPlanFeaturesToSubscribers = expressAsyncHandler(async (req, res) => {
  const data = await subscriptionService.applyPlanFeaturesToSubscribers(
    req.params.planId,
    req.body.enabledFeatures
  );
  return new ApiResponse(200, data, 'Plan features applied to subscribers successfully!').send(res);
});

export const getAdminPaymentReport = expressAsyncHandler(async (req, res) => {
  const data = await subscriptionService.getAdminPaymentReport({
    from: req.query.from,
    to: req.query.to,
    search: req.query.search,
  });
  return new ApiResponse(200, data, 'Payment report fetched successfully!').send(res);
});
