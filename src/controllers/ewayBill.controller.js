import expressAsyncHandler from 'express-async-handler';
import { ApiResponse } from '../utils/responseHandler.js';
import * as ewayBillService from '../services/ewayBill.service.js';

export const getEwayPrefill = expressAsyncHandler(async (req, res) => {
  const data = await ewayBillService.getEwayPrefill(req.params.id, req.user.store);
  return new ApiResponse(200, data, 'E-way bill details fetched successfully').send(res);
});

export const generateEwayBill = expressAsyncHandler(async (req, res) => {
  const data = await ewayBillService.generateEwayBill(req.params.id, req.user.store, req.body, req.user);
  return new ApiResponse(201, data, 'E-way bill generated successfully').send(res);
});

export const saveManualEwayBill = expressAsyncHandler(async (req, res) => {
  const data = await ewayBillService.saveManualEwayBill(req.params.id, req.user.store, req.body, req.user);
  return new ApiResponse(201, data, 'E-way bill saved successfully').send(res);
});

export const updateEwayVehicle = expressAsyncHandler(async (req, res) => {
  const data = await ewayBillService.updateEwayVehicle(req.params.id, req.user.store, req.body, req.user);
  return new ApiResponse(200, data, 'Vehicle updated successfully').send(res);
});

export const cancelEwayBill = expressAsyncHandler(async (req, res) => {
  const data = await ewayBillService.cancelEwayBill(req.params.id, req.user.store, req.body, req.user);
  return new ApiResponse(200, data, 'E-way bill cancelled successfully').send(res);
});

export const saveEwayCredentials = expressAsyncHandler(async (req, res) => {
  const data = await ewayBillService.saveEwayCredentials(req.user.store, req.body);
  return new ApiResponse(200, data, 'E-way bill credentials saved successfully').send(res);
});