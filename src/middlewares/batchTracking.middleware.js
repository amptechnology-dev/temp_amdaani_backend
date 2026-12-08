import expressAsyncHandler from 'express-async-handler';
import { getBatchMode } from '../services/batch.service.js';
import { ApiError } from '../utils/responseHandler.js';

// Barcode mode অথবা Batch Number mode, যেকোনো একটা ON থাকলেই চলবে
export const requireBatchTracking = expressAsyncHandler(async (req, res, next) => {
  const mode = await getBatchMode(req.user.store);
  if (!mode.batch) {
    throw new ApiError(403, 'Batch tracking is not enabled', [
      { source: 'settings', field: 'batchTracking', message: 'BATCH_TRACKING_DISABLED' },
    ]);
  }
  req.batchMode = mode;
  next();
});

// শুধু Barcode mode ON থাকলে
export const requireBarcodeTracking = expressAsyncHandler(async (req, res, next) => {
  const mode = req.batchMode || (await getBatchMode(req.user.store));
  if (!mode.barcode) {
    throw new ApiError(403, 'Barcode tracking is not enabled', [
      { source: 'settings', field: 'batchTracking', message: 'BARCODE_TRACKING_DISABLED' },
    ]);
  }
  next();
});