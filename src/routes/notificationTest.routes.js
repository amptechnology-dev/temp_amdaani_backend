import { Router } from 'express';
import expressAsyncHandler from 'express-async-handler';
import { authenticate, authorizeRoles } from '../middlewares/auth.middleware.js';
import { Subscription } from '../models/subscription.model.js';
import { NotificationSetting } from '../models/notificationSetting.model.js';
import { NotificationLog } from '../models/notificationLog.model.js';
import { sendPushNotification } from '../services/push.service.js';
import { buildMessage, getPlanConfig, sendExpiryNotifications } from '../services/expiryNotification.service.js';
import { ApiError, ApiResponse } from '../utils/responseHandler.js';

const DAY = 24 * 60 * 60 * 1000;
const IST = 5.5 * 60 * 60 * 1000;
const istDay = (date) => Math.floor((new Date(date).getTime() + IST) / DAY);

const router = Router();
router.use(authenticate, authorizeRoles('super-admin'));
router.use((req, res, next) => {
  if (process.env.ALLOW_NOTIFICATION_TEST !== 'true') {
    return next(new ApiError(403, 'Notification testing is disabled'));
  }
  next();
});

const findSub = async (id) => {
  const sub = await Subscription.findById(id);
  if (!sub || !['active', 'expired'].includes(sub.status)) throw new ApiError(404, 'Subscription not found');
  return sub;
};

router.patch(
  '/:id/days',
  expressAsyncHandler(async (req, res) => {
    const days = Number(req.body.days);
    if (!Number.isInteger(days) || days < -365 || days > 3650) throw new ApiError(400, 'Invalid days');

    const sub = await findSub(req.params.id);
    // last millisecond of the target day in IST
    sub.endDate = new Date((istDay(Date.now()) + days + 1) * DAY - IST - 1);
    if (days >= 0) sub.status = 'active';
    await sub.save();
    await NotificationLog.deleteMany({ subscription: sub._id }); // allow testing again

    return new ApiResponse(200, { endDate: sub.endDate }, 'Days updated').send(res);
  })
);

router.post(
  '/:id/send',
  expressAsyncHandler(async (req, res) => {
    const sub = await findSub(req.params.id);
    const setting =
      (await NotificationSetting.findOne({ type: 'subscription_expiry' })) ||
      new NotificationSetting({ type: 'subscription_expiry' });

    await sub.populate('plan', 'reminder');
    const config = getPlanConfig(sub.plan, setting) || setting;
    const days = istDay(sub.endDate) - istDay(Date.now());
    const data = await sendPushNotification(sub.store, config.title, buildMessage(config, sub.planName, days));

    return new ApiResponse(200, data, 'Notification sent').send(res);
  })
);

router.post(
  '/run',
  expressAsyncHandler(async (req, res) => {
    const data = await sendExpiryNotifications({ force: true });
    return new ApiResponse(200, data, 'Auto check done').send(res);
  })
);

export default router;