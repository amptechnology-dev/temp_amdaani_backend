import expressAsyncHandler from 'express-async-handler';
import * as service from '../services/return.service.js';
import { ApiResponse, ApiError } from '../utils/responseHandler.js';

const getType = (req, value) => {
  if (!['sale', 'purchase'].includes(value)) throw new ApiError(400, 'Invalid return type');
  if (value === 'purchase' && req.user?.role?.name === 'staff') throw new ApiError(403, 'Not allowed');
  return value;
};

export const list = expressAsyncHandler(async (req, res) => {
  const data = await service.listReturns({ store: req.user.store, type: getType(req, req.query.type) });
  return new ApiResponse(200, data, 'Returns fetched').send(res);
});

export const searchBills = expressAsyncHandler(async (req, res) => {
  const type = getType(req, req.query.type);
  const data = await service.searchBills({ store: req.user.store, type, q: String(req.query.q || '') });
  return new ApiResponse(200, data, 'Bills fetched').send(res);
});

export const getBill = expressAsyncHandler(async (req, res) => {
  const type = getType(req, req.query.type);
  const data = await service.getBill({ store: req.user.store, type, refId: req.params.id });
  return new ApiResponse(200, data, 'Bill fetched').send(res);
});

export const create = expressAsyncHandler(async (req, res) => {
  getType(req, req.body.type);
  const data = await service.createReturn({ ...req.body, store: req.user.store, userId: req.user.id });
  return new ApiResponse(201, data, 'Return created').send(res);
});

export const cancel = expressAsyncHandler(async (req, res) => {
  if (req.user?.role?.name === 'staff') throw new ApiError(403, 'Not allowed');
  await service.cancelReturn({ id: req.params.id, store: req.user.store, userId: req.user.id });
  return new ApiResponse(200, null, 'Return cancelled').send(res);
});

export const refunds = expressAsyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;
  const data = await service.listRefunds({ store: req.user.store, type: getType(req, req.query.type), startDate, endDate });
  return new ApiResponse(200, data, 'Refunds fetched').send(res);
});