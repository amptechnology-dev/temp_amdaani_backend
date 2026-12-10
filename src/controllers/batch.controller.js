import expressAsyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import * as batchService from '../services/batch.service.js';
import { ApiResponse, ApiError } from '../utils/responseHandler.js';
import { parseTimestampRange } from '../utils/dateRange.js';

export const scanBarcode = expressAsyncHandler(async (req, res) => {
  const data = await batchService.resolveScan(req.user.store, req.query.code);
  return new ApiResponse(200, data, data.found ? 'Product found' : 'Barcode not found').send(res);
});

export const generateBarcode = expressAsyncHandler(async (req, res) => {
  const barcode = await batchService.generateUniqueBarcode(req.user.store);
  return new ApiResponse(200, { barcode }, 'Barcode generated').send(res);
});

export const generateBatchNo = expressAsyncHandler(async (req, res) => {
  const { productId } = req.query;
  const pid = productId && mongoose.isValidObjectId(productId) ? productId : null;
  const batchNo = await batchService.generateBatchNo(req.user.store, pid);
  return new ApiResponse(200, { batchNo }, 'Batch number generated').send(res);
});

export const getProductBatches = expressAsyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.productId)) throw new ApiError(400, 'Invalid product id.');
  const batches = await batchService.getBatchesForProduct(req.user.store, req.params.productId, {
    onlyAvailable: req.query.all !== 'true',
    include: req.query.include,
  });
  return new ApiResponse(200, batches, 'Batches fetched successfully').send(res);
});

export const getSuggestedBatch = expressAsyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.productId)) throw new ApiError(400, 'Invalid product id.');
  const batch = await batchService.getSuggestedBatchForPurchase(req.user.store, req.params.productId);
  return new ApiResponse(200, batch, 'Suggested batch fetched successfully').send(res);
});

export const bootstrapBatches = expressAsyncHandler(async (req, res) => {
  const data = await batchService.bootstrapBatches(req.user.store);
  return new ApiResponse(200, data, 'Existing stock moved to opening batches').send(res);
});

export const getExpiryReport = expressAsyncHandler(async (req, res) => {
  const { status = 'expiring', search = '' } = req.query;
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const { startDate, endDate } = parseTimestampRange(req.query);

  const report = await batchService.getExpiryReport({
    store: req.user.store,
    status: ['expired', 'expiring', 'all'].includes(status) ? status : 'expiring',
    days,
    search,
    startDate,
    endDate,
  });
  return new ApiResponse(200, report, 'Expiry report fetched successfully').send(res);
});

export const getBatchStockReport = expressAsyncHandler(async (req, res) => {
  const { search = '' } = req.query;
  const stock = ['instock', 'zero', 'all'].includes(req.query.stock) ? req.query.stock : 'instock';
  const expiry = ['all', 'expired', 'expiring', 'valid', 'none'].includes(req.query.expiry) ? req.query.expiry : 'all';
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);

  const report = await batchService.getBatchStockReport({
    store: req.user.store,
    search,
    stock,
    expiry,
    days,
  });
  return new ApiResponse(200, report, 'Batch wise stock report fetched successfully').send(res);
});