import expressAsyncHandler from 'express-async-handler';
import { Store } from '../models/store.model.js';
import { ApiError } from '../utils/responseHandler.js';

export const requireBatchTracking = expressAsyncHandler(async (req, res, next) => {
  const store = await Store.findById(req.user.store).select('settings.batchTracking').lean();
  if (!store?.settings?.batchTracking) {
    throw new ApiError(403, 'Batch & expiry tracking is not enabled', [
      { source: 'settings', field: 'batchTracking', message: 'BATCH_TRACKING_DISABLED' },
    ]);
  }
  next();
});