import { Router } from 'express';
import expressAsyncHandler from 'express-async-handler';
import { authenticate } from '../middlewares/auth.middleware.js';
import { Device } from '../models/device.model.js';
import { sendPushNotification } from '../services/push.service.js';
import { ApiError, ApiResponse } from '../utils/responseHandler.js';
import { authorizeRoles } from '../middlewares/auth.middleware.js';
import { sendExpiryNotifications } from '../services/expiryNotification.service.js';

const router = Router();
router.use(authenticate);

router.post(
  '/',
  expressAsyncHandler(async (req, res) => {
    const { fid } = req.body;
    if (typeof fid !== 'string' || !fid) throw new ApiError(400, 'fid is required');

    await Device.findOneAndUpdate({ fid }, { store: req.user.store, user: req.user._id }, { upsert: true, new: true });
    return new ApiResponse(200, null, 'Device registered').send(res);
  })
);

router.post(
  '/test',
  expressAsyncHandler(async (req, res) => {
    const data = await sendPushNotification(req.user.store, 'Test', 'Push notification is working');
    return new ApiResponse(200, data, 'Test notification sent').send(res);
  })
);

router.delete(
  '/:fid',
  expressAsyncHandler(async (req, res) => {
    await Device.deleteOne({ fid: req.params.fid, user: req.user._id });
    return new ApiResponse(200, null, 'Device removed').send(res);
  })
);

router.post(
  '/run-expiry',
  authorizeRoles('super-admin'),
  expressAsyncHandler(async (req, res) => {
    const data = await sendExpiryNotifications();
    return new ApiResponse(200, data, 'Expiry check done').send(res);
  })
);

export default router;
