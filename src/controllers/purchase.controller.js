import expressAsyncHandler from 'express-async-handler';
import * as purchaseService from '../services/purchase.service.js';
import { ApiResponse, ApiError } from '../utils/responseHandler.js';
import { deleteTransaction, cancelAllTransactionsForInvoice } from '../services/transaction.service.js';
import pick from '../utils/pick.js';
// import { updateUsage } from '../services/usage.service.js';
// import * as transactionService from '../services/transaction.service.js';
import * as invoiceService from '../services/invoice.service.js';
import {
  deleteVendorPayment,
  getVendorPaymentsByStore,
  getVendorPaymentsByPurchase,
  updateVendorPaymentStatus,
  getVendorPaymentsByPurchaseID,
} from '../services/vendorPayment.service.js';
import mongoose from 'mongoose';
import { Purchase } from '../models/purchase.model.js';
import { parseTimestampRange } from '../utils/dateRange.js';
import { buildPurchaseVoiceDraft, buildPurchaseImageDraft } from '../services/voicePurchase.service.js';
import { assertVoiceOwner } from '../services/voiceAuth.service.js';
import { MAX_AUDIO_SECONDS } from '../services/aiCredit.service.js';
import { assertOwn } from '../utils/assertOwn.js';
import { VendorPayment } from '../models/vendorPayment.model.js';

export const createPurchase = expressAsyncHandler(async (req, res) => {
  req.body.store = req.user.store;
  req.body.userId = req.user.id;
  const purchase = await purchaseService.createPurchase(req.body);
  return new ApiResponse(201, purchase, 'Purchase created successfully').send(res);
});
export const updatePurchase = expressAsyncHandler(async (req, res) => {
  req.body.store = req.user.store;
  req.body.userId = req.user.id;
  const purchase = await purchaseService.updatePurchase(req.params.id, req.body);
  if (!purchase) {
    throw new ApiError(404, 'Purchase not found!', [{ source: 'params', field: 'id', message: 'Purchase not found' }]);
  }
  return new ApiResponse(200, purchase, 'Purchase updated successfully').send(res);
});
export const getPurchaseById = expressAsyncHandler(async (req, res) => {
  const purchase = await purchaseService.getPurchaseById(req.params.id, req.user.store);
  if (!purchase) {
    throw new ApiError(404, 'Purchase not found!', [{ source: 'params', field: 'id', message: 'Purchase not found' }]);
  }
  return new ApiResponse(200, purchase, 'Purchase fetched successfully').send(res);
});
export const getPurchases = expressAsyncHandler(async (req, res) => {
  const filters = pick(req.query, ['status']);
  const options = pick(req.query, ['page', 'limit', 'sortBy', 'order']);
  filters.store = req.user.store;
  const purchases = await purchaseService.queryPurchases(filters, options);
  return new ApiResponse(200, purchases, 'Purchases fetched successfully').send(res);
});

export const addPayment = expressAsyncHandler(async (req, res) => {
  await assertOwn(Purchase, req.params.purchaseId, req.user.store);
  const { purchaseId } = req.params;
  const purchase = await purchaseService.addPaymentToPurchase(purchaseId, {
    amount: Number(req.body.amount),
    paymentMethod: req.body.paymentMethod,
    note: req.body.note,
    userId: req.user._id,
  });
  return new ApiResponse(200, purchase, 'Payment added successfully').send(res);
});

export const removePaymentFromPurchase = expressAsyncHandler(async (req, res) => {
  await assertOwn(VendorPayment, req.params.paymentId, req.user.store);
  const { paymentId } = req.params;
  const payment = await deleteVendorPayment(paymentId);
  if (!payment) {
    throw new ApiError(404, 'Payment not found!', [
      { source: 'params', field: 'paymentId', message: 'Payment not found' },
    ]);
  }
  // Calculate and update due and status in purchase
  const amountPaid = payment.purchase.amountPaid - payment.amount;
  const amountDue = payment.purchase.amountDue + payment.amount;

  const updatedPurchase = await purchaseService.modifyDueAmount(payment.purchase, amountPaid, amountDue);
  return new ApiResponse(200, updatedPurchase, 'Payment removed successfully').send(res);
});

export const reversePurchasePayment = expressAsyncHandler(async (req, res) => {
  const { paymentId } = req.params;
  const reason = String(req.body?.reason || '').trim();

  if (reason.length < 3) {
    throw new ApiError(400, 'Reason is required (minimum 3 characters).', [
      { source: 'body', field: 'reason', message: 'Reason is required (minimum 3 characters)' },
    ]);
  }

  if (reason.length > 200) {
    throw new ApiError(400, 'Reason cannot exceed 200 characters.', [
      { source: 'body', field: 'reason', message: 'Reason cannot exceed 200 characters' },
    ]);
  }

  const result = await purchaseService.reversePaymentOnPurchase(paymentId, {
    store: req.user.store,
    reason,
    user: req.user,
  });

  return new ApiResponse(200, result, 'Payment reversed successfully').send(res);
});

// export const deletePurchase = expressAsyncHandler(async (req, res) => {
//   req.body.store = req.user.store;
//   const purchase = await purchaseService.deletePurchase(req.params.id, req.user.store);
//   if (!purchase) {
//     throw new ApiError(404, 'Purchase not found!', [
//       { source: 'params', field: 'id', message: 'Purchase not found' },
//     ]);
//   }
//   return new ApiResponse(200, purchase, 'Purchase deleted successfully').send(res);
// });

export const getAllVendorPaymentsByStore = expressAsyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;

  let parsedStartDate = null;
  let parsedEndDate = null;

  // Validate only if date exists
  if (startDate && endDate) {
    parsedStartDate = new Date(startDate);

    parsedEndDate = new Date(endDate);

    if (isNaN(parsedStartDate.getTime()) || isNaN(parsedEndDate.getTime())) {
      throw new ApiError(400, 'Invalid date range!');
    }
  }

  const transactions = await getVendorPaymentsByStore(req.user.store, parsedStartDate, parsedEndDate);

  return new ApiResponse(200, transactions, 'Payments fetched successfully').send(res);
});

export const getTransactionsByPurchase = expressAsyncHandler(async (req, res) => {
  const { purchaseId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(purchaseId)) {
    throw new ApiError(400, 'Invalid purchase id.');
  }

  const purchase = await Purchase.findOne({ _id: purchaseId, store: req.user.store }).select('_id transactions').lean();

  if (!purchase) {
    throw new ApiError(404, 'Purchase not found!', [
      { source: 'params', field: 'purchaseId', message: 'Purchase not found' },
    ]);
  }

  const payments = await getVendorPaymentsByPurchase(purchaseId, purchase.transactions);
  return new ApiResponse(200, payments, 'Purchase payments fetched successfully').send(res);
});

export const getLastPurchase = expressAsyncHandler(async (req, res) => {
  const purchase = await purchaseService.getLastPurchase(req.user.store);
  return new ApiResponse(200, purchase, 'Last purchase fetched successfully').send(res);
});
export const getProductWiseInvoices = expressAsyncHandler(async (req, res) => {
  const filters = pick(req.query, ['startDate', 'endDate']);
  const invoice = await invoiceService.getProductWiseInvoices({ ...filters, store: req.user.store });
  return new ApiResponse(200, invoice, 'Product wise invoices fetched successfully').send(res);
});
export const changeInvoiceStatus = expressAsyncHandler(async (req, res) => {
  const { id } = req.params;
  const status = req.body.status;
  const invoice = await invoiceService.changeInvoiceStatus(id, status);
  if (!invoice) {
    throw new ApiError(404, 'Invoice not found!', [{ source: 'params', field: 'id', message: 'Invoice not found' }]);
  }
  if (status === 'cancelled') {
    await cancelAllTransactionsForInvoice(invoice._id);
  }
  return new ApiResponse(200, invoice, 'Invoice status changed successfully').send(res);
});

export const changePurchaseStatus = expressAsyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  const current = await assertOwn(Purchase, id, req.user.store);
  if (current.status === 'cancelled') throw new ApiError(400, 'Purchase is already cancelled');

  const purchase = await purchaseService.changePurchaseInvoiceStatus(id, status);
  if (status === 'cancelled') {
    try {
      await purchaseService.cancelAfterPurchaseStock(id);
    } catch (error) {
      await Purchase.updateOne({ _id: id }, { status: 'active' });
      throw error;
    }
  }
  return new ApiResponse(200, purchase, 'Invoice status changed successfully').send(res);
});

export const getPurchasesReport = expressAsyncHandler(async (req, res) => {
  const filters = pick(req.query, [
    'status',
    'startDate',
    'endDate',
    'invoiceSearch',
    'staffName',
    'paymentMethod',
    'paymentStatus',
  ]);

  const { range } = req.query;

  filters.store = req.user.store;

  const now = new Date();

  let startDate;
  let endDate;

  if (req.query.startDate && req.query.endDate) {
    const rawStart = req.query.startDate;
    const rawEnd = req.query.endDate;

    startDate = new Date(/^\d+$/.test(rawStart) ? Number(rawStart) : rawStart);
    endDate = new Date(/^\d+$/.test(rawEnd) ? Number(rawEnd) : rawEnd);

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid date format.',
      });
    }
  } else if (range === 'today') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  } else if (range === 'yesterday') {
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    startDate = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 0, 0, 0, 0);
    endDate = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 23, 59, 59, 999);
  } else if (range === 'thisWeek') {
    const day = now.getDay();
    const diffToMonday = day === 0 ? 6 : day - 1;
    const monday = new Date(now);
    monday.setDate(now.getDate() - diffToMonday);
    startDate = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 0, 0, 0, 0);
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  } else if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  } else if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
  } else if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
  }

  if (startDate && endDate) {
    filters.startDate = startDate;
    filters.endDate = endDate;
  }

  const purchases = await purchaseService.queryPurchasesReport(filters);

  return new ApiResponse(200, purchases, 'Purchase report fetched successfully').send(res);
});

export const getPurchaseSearchSuggestions = expressAsyncHandler(async (req, res) => {
  const { q } = req.query;

  const suggestions = await purchaseService.getSearchSuggestions({
    store: req.user.store,
    q: (q || '').trim(),
  });

  return new ApiResponse(200, suggestions, 'Suggestions fetched successfully').send(res);
});
export const getVendorWisePurchaseReport = expressAsyncHandler(async (req, res) => {
  const filters = pick(req.query, ['startDate', 'endDate']);

  const { range } = req.query;

  console.log('reage ', req.query);

  filters.store = req.user.store;

  const now = new Date();

  let startDate;
  let endDate;

  // ✅ First priority: custom date range (accepts timestamp OR ISO string)
  if (req.query.startDate && req.query.endDate) {
    const rawStart = req.query.startDate;
    const rawEnd = req.query.endDate;

    startDate = new Date(/^\d+$/.test(rawStart) ? Number(rawStart) : rawStart);
    endDate = new Date(/^\d+$/.test(rawEnd) ? Number(rawEnd) : rawEnd);

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid date format.',
      });
    }
  }

  // ✅ this month
  else if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  }

  // ✅ previous month
  else if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
  }

  // ✅ current year
  else if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
  }

  // ✅ apply date filter
  if (startDate && endDate) {
    filters.startDate = startDate;
    filters.endDate = endDate;
  }

  console.log('start date', startDate);
  console.log('endDate', endDate);

  const result = await purchaseService.getVendorWisePurchaseReport(filters);

  return new ApiResponse(200, result, 'Vendor wise purchase report fetched successfully').send(res);
});

export const getDuePaidVendors = expressAsyncHandler(async (req, res) => {
  const { page, limit, search } = req.query;
  const { startDate, endDate } = parseTimestampRange(req.query);
  const isStaff = req.user?.role?.name === 'staff';

  const data = await purchaseService.getDuePaidVendors({
    store: req.user.store,
    page,
    limit,
    search,
    startDate,
    endDate,
    userId: isStaff ? req.user._id : null,
  });

  return new ApiResponse(200, data, 'Due paid vendors fetched successfully').send(res);
});

export const getDuePaidVendorDetails = expressAsyncHandler(async (req, res) => {
  const isStaff = req.user?.role?.name === 'staff';

  const data = await purchaseService.getDuePaidVendorDetails({
    store: req.user.store,
    vendorId: req.params.vendorId,
    userId: isStaff ? req.user._id : null,
  });

  return new ApiResponse(200, data, 'Due paid details fetched successfully').send(res);
});

export const getCancelledPurchaseReport = expressAsyncHandler(async (req, res) => {
  const { startDate, endDate } = parseTimestampRange(req.query);

  const report = await purchaseService.getCancelledPurchaseReport({
    store: req.user.store,
    startDate,
    endDate,
  });

  return new ApiResponse(200, report, 'Cancelled purchase report fetched successfully').send(res);
});

export const parseVoicePurchase = expressAsyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new ApiError(400, 'Audio file is required (field name: audio)');

  if (process.env.VOICE_AUTH_FOR_BILLING === 'true') {
    await assertVoiceOwner({
      userId: req.user.id,
      file: req.file,
      maxSeconds: MAX_AUDIO_SECONDS,
      purpose: 'voice billing',
    });
  }

  const draft = await buildPurchaseVoiceDraft(req.user.store, req.user.id, req.file, req.subscription);
  return new ApiResponse(200, draft, 'Draft ready').send(res);
});

export const parseImagePurchase = expressAsyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new ApiError(400, 'Image file is required (field name: image)');

  const draft = await buildPurchaseImageDraft(req.user.store, req.user.id, req.file, req.subscription);
  return new ApiResponse(200, draft, 'Draft ready').send(res);
});
