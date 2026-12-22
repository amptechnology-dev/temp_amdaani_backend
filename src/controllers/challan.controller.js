import expressAsyncHandler from 'express-async-handler';
import * as challanService from '../services/challan.service.js';
import { ApiResponse } from '../utils/responseHandler.js';
import { roles } from '../config/roles.js';

export const getInvoiceChallanInfo = expressAsyncHandler(async (req, res) => {
  const data = await challanService.getInvoiceChallanInfo(req.params.invoiceId, req.user.store);
  return new ApiResponse(200, data, 'Challan info fetched successfully').send(res);
});

export const createChallanFromInvoice = expressAsyncHandler(async (req, res) => {
  const challan = await challanService.createChallanFromInvoice(req.params.invoiceId, req.body, req.user);
  return new ApiResponse(201, challan, 'Challan created successfully').send(res);
});

export const getChallanById = expressAsyncHandler(async (req, res) => {
  const challan = await challanService.getChallanById(req.params.id, req.user.store);
  return new ApiResponse(200, challan, 'Challan fetched successfully').send(res);
});

export const getChallans = expressAsyncHandler(async (req, res) => {
  const isStaff = req.user?.role?.name === roles.STAFF;
  const data = await challanService.queryChallans({
    store: req.user.store,
    page: req.query.page,
    limit: req.query.limit,
    search: req.query.search,
    source: ['invoice', 'order'].includes(req.query.source) ? req.query.source : null,
    userId: isStaff ? req.user._id : null,
  });
  return new ApiResponse(200, data, 'Challans fetched successfully').send(res);
});

const toDate = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(/^\d+$/.test(String(v)) ? Number(v) : v);
  return Number.isNaN(d.getTime()) ? null : d;
};

export const getLoadingSheetReport = expressAsyncHandler(async (req, res) => {
  const isStaff = req.user?.role?.name === roles.STAFF;
  const data = await challanService.getLoadingSheetReport({
    store: req.user.store,
    startDate: toDate(req.query.startDate),
    endDate: toDate(req.query.endDate),
    search: req.query.search,
    todayStart: toDate(req.query.todayStart),
    monthStart: toDate(req.query.monthStart),
    yearStart: toDate(req.query.yearStart),
    userId: isStaff ? req.user._id : null,
  });
  return new ApiResponse(200, data, 'Loading sheet report fetched successfully').send(res);
});