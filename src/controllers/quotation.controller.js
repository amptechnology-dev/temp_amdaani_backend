import expressAsyncHandler from 'express-async-handler';
import * as service from '../services/quotation.service.js';
import { ApiResponse } from '../utils/responseHandler.js';
import { updateUsage } from '../services/usage.service.js';
import { roles } from '../config/roles.js';

const send = (res, code, data, message) => new ApiResponse(code, data, message).send(res);

export const createQuotation = expressAsyncHandler(async (req, res) => {
  const data = await service.createQuotation(req.body, req.user.store, req.user._id);
  return send(res, 201, data, 'Quotation created successfully');
});

export const getQuotations = expressAsyncHandler(async (req, res) => {
  const filter = { store: req.user.store };
  if (req.user?.role?.name === roles.STAFF) filter.userId = req.user._id;
  const data = await service.queryQuotations(filter, req.query.limit);
  return send(res, 200, data, 'Quotations fetched successfully');
});

export const getQuotationById = expressAsyncHandler(async (req, res) => {
  const data = await service.getQuotationById(req.params.id, req.user.store);
  return send(res, 200, data, 'Quotation fetched successfully');
});

export const updateQuotation = expressAsyncHandler(async (req, res) => {
  const data = await service.updateQuotation(req.params.id, req.body, req.user.store);
  return send(res, 200, data, 'Quotation updated successfully');
});

export const approveQuotation = expressAsyncHandler(async (req, res) => {
  const data = await service.approveQuotation(req.params.id, req.user);
  return send(res, 200, data, 'Quotation approved');
});

export const createInvoiceFromQuotation = expressAsyncHandler(async (req, res) => {
  const invoice = await service.createInvoiceFromQuotation(req.params.id, req.body, req.user.store, req.user._id);
  if (req.subscription) await updateUsage(req.subscription._id, { $inc: { invoicesUsed: 1 } });
  return send(res, 201, invoice, 'Invoice created successfully');
});

export const createProforma = expressAsyncHandler(async (req, res) => {
  const data = await service.createProforma(req.params.id, req.user.store, req.user._id);
  return send(res, 200, data, 'Proforma Invoice created');
});

export const createInvoiceFromProforma = expressAsyncHandler(async (req, res) => {
  const invoice = await service.createInvoiceFromProforma(req.params.id, req.body, req.user.store, req.user._id);
  if (req.subscription) await updateUsage(req.subscription._id, { $inc: { invoicesUsed: 1 } });
  return send(res, 201, invoice, 'Invoice created successfully');
});
