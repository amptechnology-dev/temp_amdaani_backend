import expressAsyncHandler from 'express-async-handler';
import * as service from '../services/proforma.service.js';
import { ApiResponse } from '../utils/responseHandler.js';
import { updateUsage } from '../services/usage.service.js';
import { roles } from '../config/roles.js';

const send = (res, code, data, message) => new ApiResponse(code, data, message).send(res);

export const create = expressAsyncHandler(async (req, res) => {
  const data = await service.createProforma(req.body, req.user.store, req.user._id);
  return send(res, 201, data, 'Proforma Invoice created');
});

export const fromQuotation = expressAsyncHandler(async (req, res) => {
  const data = await service.createFromQuotation(req.params.id, req.user.store, req.user._id);
  return send(res, 201, data, 'Proforma Invoice created');
});

export const list = expressAsyncHandler(async (req, res) => {
  const filter = { store: req.user.store };
  if (req.user?.role?.name === roles.STAFF) filter.userId = req.user._id;
  return send(res, 200, await service.queryProformas(filter), 'Fetched');
});

export const nextNumber = expressAsyncHandler(async (req, res) =>
  send(res, 200, { number: await service.getNextNumber(req.user.store) }, 'Fetched')
);

export const getById = expressAsyncHandler(async (req, res) =>
  send(res, 200, await service.getProformaById(req.params.id, req.user.store), 'Fetched')
);

export const update = expressAsyncHandler(async (req, res) =>
  send(res, 200, await service.updateProforma(req.params.id, req.body, req.user.store), 'Updated')
);

export const createInvoice = expressAsyncHandler(async (req, res) => {
  const invoice = await service.createInvoiceFromProforma(req.params.id, req.body, req.user.store, req.user._id);
  if (req.subscription) await updateUsage(req.subscription._id, { $inc: { invoicesUsed: 1 } });
  return send(res, 201, invoice, 'Invoice created successfully');
});
