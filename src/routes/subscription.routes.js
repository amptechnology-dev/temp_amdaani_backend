import { Router } from 'express';
import * as subscriptionController from '../controllers/subscription.controller.js';
import { authenticate, authorizeRoles } from '../middlewares/auth.middleware.js';

const router = Router();

router.route('/verify-payment').post(subscriptionController.verifyPayment);
router.route('/payment-result').get(subscriptionController.paymentResultPage);
router.use(authenticate);
router.route('/ai-plan').get(subscriptionController.getAiPlan);
router.route('/get-free').post(subscriptionController.createOrRenewFreePlan);
router.route('/initiate-payment').post(subscriptionController.initiatePayment);
router.route('/get-active-subscriptions').get(subscriptionController.getActiveSubscription);
router.route('/get-last-subscription').get(subscriptionController.getLastSubscription);
router.route('/get-payments').get(subscriptionController.getPayments);
router.route('/get-upcoming-subscriptions').get(subscriptionController.getUpcomingSubscriptions);
router.route('/subscription-history').get(subscriptionController.getSubscriptionHistory);

// super-admin only
router
  .route('/user-subscription/:userId')
  .get(authorizeRoles('super-admin'), subscriptionController.getUserSubscriptionDetails);
router
  .route('/admin/store-subscriptions')
  .get(authorizeRoles('super-admin'), subscriptionController.getAdminStoreSubscriptions);
router
  .route('/admin/:subscriptionId/features')
  .patch(authorizeRoles('super-admin'), subscriptionController.updateSubscriptionFeaturesByAdmin);
router
  .route('/admin/plans/:planId/apply-features')
  .patch(authorizeRoles('super-admin'), subscriptionController.applyPlanFeaturesToSubscribers);
router.route('/admin/payment-report').get(authorizeRoles('super-admin'), subscriptionController.getAdminPaymentReport);

export default router;
