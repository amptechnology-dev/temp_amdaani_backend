import expressAsyncHandler from 'express-async-handler';
import * as invoiceService from '../services/invoice.service.js';
import { ApiResponse, ApiError } from '../utils/responseHandler.js';
import pick from '../utils/pick.js';
import { updateUsage } from '../services/usage.service.js';
import * as transactionService from '../services/transaction.service.js';
import { deleteTransaction, cancelAllTransactionsForInvoice } from '../services/transaction.service.js';
import ExcelJS from 'exceljs';
import * as purchaseService from '../services/purchase.service.js';
import mongoose from 'mongoose';
import { Role } from '../models/role.model.js';
import { roles } from '../config/roles.js';
import { Invoice } from '../models/invoice.model.js';
import { Purchase } from '../models/purchase.model.js';
import { parseTimestampRange } from '../utils/dateRange.js';
import { buildVoiceDraft, buildImageDraft, editVoiceDraft } from '../services/voiceInvoice.service.js';
import { resolveVoiceNavigation } from '../services/voiceNavigation.service.js';
import { getCurrentSubscription } from '../services/subscription.services.js';
import { getAiCreditSummary, MAX_AUDIO_SECONDS } from '../services/aiCredit.service.js';
import { assertVoiceOwner } from '../services/voiceAuth.service.js';
import { assertOwn } from '../utils/assertOwn.js';
import { Transaction } from '../models/transaction.model.js';

export const createInvoice = expressAsyncHandler(async (req, res) => {
  req.body.store = req.user.store;

  req.body.userId = req.user.id;

  //console.log('Request to create invoice with data:', JSON.stringify(req.body));

  const invoice = await invoiceService.createInvoice(req.body);

  if (req.subscription) {
    await updateUsage(req.subscription._id, {
      $inc: {
        invoicesUsed: 1,
      },
    });
  }

  return new ApiResponse(201, invoice, 'Invoice created successfully').send(res);
});

export const updateInvoice = expressAsyncHandler(async (req, res) => {
  await assertOwn(Invoice, req.params.id, req.user.store);
  delete req.body.store;
  const invoice = await invoiceService.updateInvoice(req.params.id, req.body, req.user);
  if (!invoice) {
    throw new ApiError(404, 'Invoice not found!', [{ source: 'params', field: 'id', message: 'Invoice not found' }]);
  }
  return new ApiResponse(200, invoice, 'Invoice updated successfully').send(res);
});
export const getInvoiceById = expressAsyncHandler(async (req, res) => {
  await assertOwn(Invoice, req.params.id, req.user.store);
  const invoice = await invoiceService.getInvoiceById(req.params.id);
  if (!invoice) {
    throw new ApiError(404, 'Invoice not found!', [{ source: 'params', field: 'id', message: 'Invoice not found' }]);
  }
  return new ApiResponse(200, invoice, 'Invoice fetched successfully').send(res);
});

export const getInvoices = expressAsyncHandler(async (req, res) => {
  const filters = pick(req.query, ['status']);
  const options = pick(req.query, ['page', 'limit', 'sortBy', 'order']);
  const { range } = req.query;

  filters.store = new mongoose.Types.ObjectId(req.user.store);

  const staffRole = await Role.findOne({
    name: roles.STAFF,
  }).lean();

  const isStaff = req.user?.role?.name === 'staff';

  console.log('IS STAFF:', isStaff);

  if (isStaff) {
    filters.userId = new mongoose.Types.ObjectId(req.user._id);
    console.log('STAFF FILTER APPLIED:', filters.userId);
  }

  const now = new Date();
  let startDate;
  let endDate;

  if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  }

  if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  }

  if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59);
  }

  if (startDate && endDate) {
    filters.createdAt = {
      $gte: startDate,
      $lte: endDate,
    };
  }

  const invoices = await invoiceService.queryInvoices(filters, options);

  console.log('USER:', req.user);
  console.log('IS STAFF FILTER APPLIED:', filters.userId);

  return new ApiResponse(200, invoices, 'Invoices fetched successfully').send(res);
});

export const getLastInvoice = expressAsyncHandler(async (req, res) => {
  const invoice = await invoiceService.getLastInvoice(req.user.store);
  return new ApiResponse(200, invoice, 'Last invoice fetched successfully').send(res);
});

export const getProductWiseInvoices = expressAsyncHandler(async (req, res) => {
  const filters = pick(req.query, ['startDate', 'endDate']);
  const { range } = req.query;

  const now = new Date();
  let startDate;
  let endDate;

  if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  }

  if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  }

  if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59);
  }

  if (startDate && endDate) {
    filters.startDate = startDate;
    filters.endDate = endDate;
  }

  const invoice = await invoiceService.getProductWiseInvoices({
    ...filters,
    store: req.user.store,
  });

  return new ApiResponse(200, invoice, 'Product wise invoices fetched successfully').send(res);
});
export const getGstSalesReport = expressAsyncHandler(async (req, res) => {
  const { range, startDate: startRaw, endDate: endRaw } = req.query;

  const now = new Date();
  let startDate;
  let endDate;

  if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  } else if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  } else if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59);
  } else if (startRaw && endRaw) {
    // ✅ Parse "YYYY-MM-DD" string into proper Date objects
    // Split manually to avoid UTC midnight shift (new Date("2025-04-01") = UTC = wrong in IST)
    const [sy, sm, sd] = startRaw.split('-').map(Number);
    const [ey, em, ed] = endRaw.split('-').map(Number);

    startDate = new Date(sy, sm - 1, sd, 0, 0, 0); // local midnight start
    endDate = new Date(ey, em - 1, ed, 23, 59, 59, 999); // local end of day
  }

  if (!startDate || !endDate) {
    return new ApiResponse(400, null, 'Please provide startDate & endDate or a valid range').send(res);
  }

  console.log('GST Sales Report →', { startDate, endDate, range: range || 'custom' });

  const report = await invoiceService.getGstSalesReport({
    startDate,
    endDate,
    store: req.user.store,
  });

  return new ApiResponse(200, report, 'GST sales report fetched successfully').send(res);
});

export const exportGstSalesReportExcel = expressAsyncHandler(async (req, res) => {
  const { range, startDate: startRaw, endDate: endRaw } = req.query;

  const now = new Date();
  let startDate;
  let endDate;

  if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  } else if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  } else if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59);
  } else if (startRaw && endRaw) {
    // ✅ Parse "YYYY-MM-DD" manually — avoids UTC midnight shift in IST (+5:30)
    const [sy, sm, sd] = startRaw.split('-').map(Number);
    const [ey, em, ed] = endRaw.split('-').map(Number);

    startDate = new Date(sy, sm - 1, sd, 0, 0, 0, 0); // local midnight
    endDate = new Date(ey, em - 1, ed, 23, 59, 59, 999); // local end of day
  }

  if (!startDate || !endDate) {
    return new ApiResponse(400, null, 'Please provide startDate & endDate or a valid range').send(res);
  }

  console.log('GST Purchase Report →', {
    startDate,
    endDate,
    range: range || 'custom',
  });

  const report = await invoiceService.getGstSalesReport({
    startDate,
    endDate,
    store: req.user.store,
  });

  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('GST Sales Report');

  // Header
  worksheet.columns = [
    { header: 'Invoice Date', key: 'invoiceDate', width: 15 },
    { header: 'Invoice No', key: 'invoiceNumber', width: 15 },
    { header: 'Customer Name', key: 'customerName', width: 25 },
    { header: 'Customer GST', key: 'customerGst', width: 20 },
    { header: 'Item', key: 'item', width: 25 },
    { header: 'HSN', key: 'hsn', width: 15 },
    { header: 'Unit', key: 'unit', width: 10 },
    { header: 'Quantity', key: 'quantity', width: 10 },
    { header: 'Taxable Value', key: 'taxableValue', width: 15 },
    { header: 'CGST %', key: 'cgstPercent', width: 10 },
    { header: 'CGST Amount', key: 'cgstAmount', width: 15 },
    { header: 'SGST %', key: 'sgstPercent', width: 10 },
    { header: 'SGST Amount', key: 'sgstAmount', width: 15 },
    { header: 'IGST %', key: 'igstPercent', width: 10 },
    { header: 'IGST Amount', key: 'igstAmount', width: 15 },
    { header: 'Invoice Amount', key: 'invoiceAmount', width: 15 },
  ];

  // Add Rows
  report.forEach((item) => {
    worksheet.addRow(item);
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  res.setHeader('Content-Disposition', 'attachment; filename=gst-sales-report.xlsx');

  await workbook.xlsx.write(res);
  res.end();
});

export const getGstPurchaseReport = expressAsyncHandler(async (req, res) => {
  const { range, startDate: startRaw, endDate: endRaw } = req.query;

  const now = new Date();
  let startDate;
  let endDate;

  if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  } else if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  } else if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59);
  } else if (startRaw && endRaw) {
    // ✅ Parse "YYYY-MM-DD" manually — avoids UTC midnight shift in IST (+5:30)
    const [sy, sm, sd] = startRaw.split('-').map(Number);
    const [ey, em, ed] = endRaw.split('-').map(Number);

    startDate = new Date(sy, sm - 1, sd, 0, 0, 0, 0); // local midnight
    endDate = new Date(ey, em - 1, ed, 23, 59, 59, 999); // local end of day
  }

  if (!startDate || !endDate) {
    return new ApiResponse(400, null, 'Please provide startDate & endDate or a valid range').send(res);
  }

  console.log('GST Purchase Report →', {
    startDate,
    endDate,
    range: range || 'custom',
  });

  const report = await invoiceService.getGstPurchaseReport({
    startDate,
    endDate,
    store: req.user.store,
  });

  return new ApiResponse(200, report, 'GST purchase report fetched successfully').send(res);
});

export const exportGstPurchaseReportExcel = expressAsyncHandler(async (req, res) => {
  const { range, startDate: startRaw, endDate: endRaw } = req.query;

  const now = new Date();
  let startDate;
  let endDate;

  if (range === 'thisMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  } else if (range === 'previousMonth') {
    startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
  } else if (range === 'year') {
    startDate = new Date(now.getFullYear(), 0, 1);
    endDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59);
  } else if (startRaw && endRaw) {
    // ✅ Parse "YYYY-MM-DD" string into proper Date objects
    // Split manually to avoid UTC midnight shift (new Date("2025-04-01") = UTC = wrong in IST)
    const [sy, sm, sd] = startRaw.split('-').map(Number);
    const [ey, em, ed] = endRaw.split('-').map(Number);

    startDate = new Date(sy, sm - 1, sd, 0, 0, 0); // local midnight start
    endDate = new Date(ey, em - 1, ed, 23, 59, 59, 999); // local end of day
  }

  if (!startDate || !endDate) {
    return new ApiResponse(400, null, 'Please provide startDate & endDate or a valid range').send(res);
  }

  console.log('GST Purchase Report →', {
    startDate,
    endDate,
    range: range || 'custom',
  });

  const report = await invoiceService.getGstPurchaseReport({
    startDate,
    endDate,
    store: req.user.store,
  });

  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('GST Purchase Report');

  // Header columns
  worksheet.columns = [
    { header: 'Invoice Date', key: 'invoiceDate', width: 15 },
    { header: 'Invoice No', key: 'invoiceNumber', width: 15 },
    { header: 'Supplier Name', key: 'supplierName', width: 25 },
    { header: 'Supplier GST', key: 'supplierGst', width: 20 },
    { header: 'Item', key: 'item', width: 25 },
    { header: 'HSN', key: 'hsn', width: 15 },
    { header: 'Unit', key: 'unit', width: 10 },
    { header: 'Quantity', key: 'quantity', width: 10 },
    { header: 'Taxable Value', key: 'taxableValue', width: 15 },
    { header: 'CGST %', key: 'cgstPercent', width: 10 },
    { header: 'CGST Amount', key: 'cgstAmount', width: 15 },
    { header: 'SGST %', key: 'sgstPercent', width: 10 },
    { header: 'SGST Amount', key: 'sgstAmount', width: 15 },
    { header: 'IGST %', key: 'igstPercent', width: 10 },
    { header: 'IGST Amount', key: 'igstAmount', width: 15 },
    { header: 'Invoice Amount', key: 'invoiceAmount', width: 15 },
  ];

  // Style header
  worksheet.getRow(1).font = { bold: true };

  // Add rows
  report.forEach((item) => {
    worksheet.addRow(item);
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  res.setHeader('Content-Disposition', 'attachment; filename=gst-purchase-report.xlsx');

  await workbook.xlsx.write(res);
  res.end();
});

const parseQueryDate = (raw) => {
  if (raw === undefined || raw === null) return null;

  // duplicate query param hole array ashe, prothom ta nao
  let value = Array.isArray(raw) ? raw[0] : raw;
  value = String(value).trim();

  if (!value || value === 'null' || value === 'undefined') return null;

  try {
    value = decodeURIComponent(value);
  } catch {
    /* already decoded */
  }

  // URL-e "+" space hoye jay (jemon +05:30), seta thik kora
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    value = value.replace(' ', '+');
  }

  const d = new Date(/^\d+$/.test(value) ? Number(value) : value);
  return isNaN(d.getTime()) ? undefined : d;
};

export const getProfitLossReport = expressAsyncHandler(async (req, res) => {
  const { range, startDate: startRaw, endDate: endRaw, productId } = req.query;

  const now = new Date();
  let startDate;
  let endDate;

  const parsedStart = parseQueryDate(startRaw);
  const parsedEnd = parseQueryDate(endRaw);

  if (parsedStart === undefined || parsedEnd === undefined) {
    throw new ApiError(
      400,
      `Invalid date format. Received startDate=${JSON.stringify(startRaw)}, endDate=${JSON.stringify(endRaw)}`
    );
  }

  if (parsedStart && parsedEnd) {
    startDate = parsedStart;
    endDate = parsedEnd;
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

  if (productId && !mongoose.Types.ObjectId.isValid(productId)) {
    throw new ApiError(400, 'Invalid product id.');
  }

  const report = await invoiceService.getProfitLossReport({
    startDate,
    endDate,
    productId,
    store: req.user.store,
  });

  return new ApiResponse(200, report, 'Profit loss report fetched successfully').send(res);
});

export async function getStockBalance(filters) {
  const { store, itemName, asOnDate, startDate, endDate } = filters;

  // Fix 1: For asOnDate, set time to end-of-day to include all transactions on that date.
  // For date range, startDate begins at 00:00:00 and endDate ends at 23:59:59.
  let dateFilter;
  if (asOnDate) {
    const endOfDay = new Date(asOnDate);
    endOfDay.setHours(23, 59, 59, 999);
    // No lower bound — asOnDate means "all stock up to and including this date"
    dateFilter = { $lte: endOfDay };
  } else {
    const start = new Date(startDate);
    start.setHours(0, 0, 0, 0);
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);
    dateFilter = { $gte: start, $lte: end };
  }

  const baseMatch = {
    store: new mongoose.Types.ObjectId(store), // Fix 2: ensure ObjectId comparison
    date: dateFilter,
  };

  const pipeline = [
    { $match: baseMatch },

    // Join product to get item name
    {
      $lookup: {
        from: 'products',
        localField: 'product',
        foreignField: '_id',
        as: 'productInfo',
      },
    },
    { $unwind: '$productInfo' },

    // Optional item name filter
    ...(itemName ? [{ $match: { 'productInfo.name': { $regex: itemName, $options: 'i' } } }] : []),

    {
      $group: {
        _id: '$product',
        itemDescription: { $first: '$productInfo.name' },

        // Fix 3: Use abs(quantity) to guard against any negatively-stored OUT quantities
        totalIn: {
          $sum: {
            $cond: [
              { $eq: ['$direction', 'IN'] },
              { $abs: '$quantity' }, // always treat as positive
              0,
            ],
          },
        },
        totalOut: {
          $sum: {
            $cond: [
              { $eq: ['$direction', 'OUT'] },
              { $abs: '$quantity' }, // always treat as positive
              0,
            ],
          },
        },

        // Weighted average cost from IN transactions only
        totalInValue: {
          $sum: {
            $cond: [
              { $eq: ['$direction', 'IN'] },
              {
                $multiply: [{ $abs: '$quantity' }, { $ifNull: ['$rate', 0] }],
              },
              0,
            ],
          },
        },
      },
    },

    {
      $project: {
        _id: 0,
        itemDescription: 1,
        totalIn: 1,
        totalOut: 1,
        // Fix 4: closing balance = IN - OUT (both are now positive sums)
        quantity: { $subtract: ['$totalIn', '$totalOut'] },
        avgRate: {
          $cond: [{ $gt: ['$totalIn', 0] }, { $divide: ['$totalInValue', '$totalIn'] }, 0],
        },
      },
    },

    {
      $addFields: {
        itemValue: {
          $round: [{ $multiply: ['$quantity', '$avgRate'] }, 2],
        },
      },
    },

    // Fix 5: allow negative balance to show (for audit trail), or keep $ne: 0 if preferred
    { $match: { quantity: { $ne: 0 } } },
    { $sort: { itemDescription: 1 } },
  ];

  const result = await StockTransaction.aggregate(pipeline);

  return result.map(({ itemDescription, quantity, itemValue, totalIn, totalOut }) => ({
    itemDescription,
    quantity,
    itemValue,
    totalIn,
    totalOut,
  }));
}

export const getItemStockReport = expressAsyncHandler(async (req, res) => {
  const {
    itemName,
    transactionType,
    minStock,
    maxStock,
    financialYear, // e.g. "2026-27"
  } = req.query;

  const report = await invoiceService.getStockBalance({
    store: req.user.store,
    itemName,
    transactionType,
    minStock,
    maxStock,
    financialYear,
  });

  return new ApiResponse(200, report, 'Item stock report fetched successfully').send(res);
});

export const addPayment = expressAsyncHandler(async (req, res) => {
  await assertOwn(Invoice, req.params.invoiceId, req.user.store);
  const { invoiceId } = req.params;
  const invoice = await invoiceService.addPaymentToInvoice(invoiceId, {
    amount: Number(req.body.amount),
    paymentMethod: req.body.paymentMethod,
    note: req.body.note,
    userId: req.user._id,
  });
  return new ApiResponse(200, invoice, 'Payment added successfully').send(res);
});

export const changeInvoiceStatus = expressAsyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  const current = await assertOwn(Invoice, id, req.user.store);
  if (current.status === 'cancelled') throw new ApiError(400, 'Invoice is already cancelled');

  const invoice = await invoiceService.changeInvoiceStatus(id, status);
  if (status === 'cancelled') {
    try {
      await invoiceService.cancelAfterSaleStock(id);
    } catch (error) {
      await Invoice.updateOne({ _id: id }, { status: 'active' });
      throw error;
    }
    await cancelAllTransactionsForInvoice(invoice._id);
  }
  return new ApiResponse(200, invoice, 'Invoice status changed successfully').send(res);
});
export const getTransactionsByStore = expressAsyncHandler(async (req, res) => {
  const startDate = new Date(req.query.startDate);
  const endDate = new Date(req.query.endDate || new Date());

  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
    throw new ApiError(400, 'Invalid date range!');
  }
  const transactions = await transactionService.getTransactionsByStore(req.user.store, startDate, endDate);
  return new ApiResponse(200, transactions, 'Transactions fetched successfully').send(res);
});
export const removePaymentFromInvoice = expressAsyncHandler(async (req, res) => {
  await assertOwn(Transaction, req.params.paymentId, req.user.store);
  const { paymentId } = req.params;
  const payment = await deleteTransaction(paymentId);
  if (!payment) {
    throw new ApiError(404, 'Payment not found!', [
      { source: 'params', field: 'paymentId', message: 'Payment not found' },
    ]);
  }
  // Calculate and update due and status in invoice
  const amountPaid = payment.invoice.amountPaid - payment.amount;
  const amountDue = payment.invoice.amountDue + payment.amount;

  const updatedInvoice = await invoiceService.modifyDueAmount(payment.invoice, amountPaid, amountDue);
  return new ApiResponse(200, updatedInvoice, 'Payment removed successfully').send(res);
});

export const reversePayment = expressAsyncHandler(async (req, res) => {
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

  const result = await invoiceService.reversePaymentOnInvoice(paymentId, {
    store: req.user.store,
    reason,
    user: req.user,
  });

  return new ApiResponse(200, result, 'Payment reversed successfully').send(res);
});

export const getCustomerReport = expressAsyncHandler(async (req, res) => {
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

  const report = await invoiceService.getCustomerReport(filters);

  return new ApiResponse(200, report, 'Customer report fetched successfully').send(res);
});

export const getDueCollectionReport = expressAsyncHandler(async (req, res) => {
  const { range, startDate: startRaw, endDate: endRaw, userId: queryUserId, paymentMethod } = req.query;

  const now = new Date();
  let startDate;
  let endDate;

  if (range === 'today') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  } else if (range === 'yesterday') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
  } else if (range === 'thisWeek') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay(), 0, 0, 0, 0);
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
  } else if (startRaw && endRaw) {
    startDate = new Date(/^\d+$/.test(startRaw) ? Number(startRaw) : startRaw);
    endDate = new Date(/^\d+$/.test(endRaw) ? Number(endRaw) : endRaw);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      throw new ApiError(400, 'Invalid date format.');
    }
  }

  const isStaff = req.user?.role?.name === 'staff';

  // STAFF hole always nijer userId, OWNER hole query theke (optional)
  const userId = isStaff ? req.user._id : queryUserId;

  const report = await invoiceService.getDueCollectionReport({
    store: req.user.store,
    startDate,
    endDate,
    userId,
    paymentMethod,
  });

  return new ApiResponse(200, report, 'Due collection report fetched successfully').send(res);
});

export const getDueReceivedCustomers = expressAsyncHandler(async (req, res) => {
  const { page, limit, search } = req.query;
  const { startDate, endDate } = parseTimestampRange(req.query);
  const isStaff = req.user?.role?.name === 'staff';

  const data = await invoiceService.getDueReceivedCustomers({
    store: req.user.store,
    page,
    limit,
    search,
    startDate,
    endDate,
    userId: isStaff ? req.user._id : null,
  });

  return new ApiResponse(200, data, 'Due received customers fetched successfully').send(res);
});

export const getDueReceivedCustomerDetails = expressAsyncHandler(async (req, res) => {
  const isStaff = req.user?.role?.name === 'staff';

  const data = await invoiceService.getDueReceivedCustomerDetails({
    store: req.user.store,
    customerId: req.params.customerId,
    userId: isStaff ? req.user._id : null,
  });

  return new ApiResponse(200, data, 'Due received details fetched successfully').send(res);
});

export const getTransactionsByInvoice = expressAsyncHandler(async (req, res) => {
  const { invoiceId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(invoiceId)) {
    throw new ApiError(400, 'Invalid invoice id.');
  }

  const invoice = await Invoice.findOne({ _id: invoiceId, store: req.user.store }).select('_id transactions').lean();

  if (!invoice) {
    throw new ApiError(404, 'Invoice not found!', [
      { source: 'params', field: 'invoiceId', message: 'Invoice not found' },
    ]);
  }

  const transactions = await transactionService.getTransactionsByInvoice(invoiceId, invoice.transactions);
  return new ApiResponse(200, transactions, 'Invoice transactions fetched successfully').send(res);
});

export const getCancelledSalesReport = expressAsyncHandler(async (req, res) => {
  const { startDate, endDate } = parseTimestampRange(req.query);
  const isStaff = req.user?.role?.name === 'staff';

  const report = await invoiceService.getCancelledSalesReport({
    store: req.user.store,
    startDate,
    endDate,
    userId: isStaff ? req.user._id : null, // staff shudhu nijer invoice dekhbe
  });

  return new ApiResponse(200, report, 'Cancelled sales report fetched successfully').send(res);
});

export const parseVoiceInvoice = expressAsyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new ApiError(400, 'Audio file is required (field name: audio)');

  if (process.env.VOICE_AUTH_FOR_BILLING === 'true') {
    await assertVoiceOwner({
      userId: req.user.id,
      file: req.file,
      maxSeconds: MAX_AUDIO_SECONDS,
      purpose: 'voice billing',
    });
  }

  const draft = await buildVoiceDraft(req.user.store, req.user.id, req.file, req.subscription);
  return new ApiResponse(200, draft, 'Draft ready').send(res);
});

export const parseImageInvoice = expressAsyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new ApiError(400, 'Image file is required (field name: image)');

  const draft = await buildImageDraft(req.user.store, req.user.id, req.file, req.subscription);
  return new ApiResponse(200, draft, 'Draft ready').send(res);
});

export const editVoiceInvoice = expressAsyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new ApiError(400, 'Audio file is required (field name: audio)');
  if (!req.body?.draft) throw new ApiError(400, 'Draft is required (field name: draft)');

  if (process.env.VOICE_AUTH_FOR_BILLING === 'true') {
    await assertVoiceOwner({
      userId: req.user.id,
      file: req.file,
      maxSeconds: MAX_AUDIO_SECONDS,
      purpose: 'voice billing',
    });
  }

  const draft = await editVoiceDraft(req.user.store, req.user.id, req.file, req.subscription, req.body.draft);
  return new ApiResponse(200, draft, 'Draft updated').send(res);
});

export const getAiCredit = expressAsyncHandler(async (req, res) => {
  const subscription = await getCurrentSubscription(req.user.store);
  const data = await getAiCreditSummary(req.user.store, subscription);
  return new ApiResponse(200, data, 'AI credit fetched successfully').send(res);
});

export const voiceNavigate = expressAsyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new ApiError(400, 'Audio file is required (field name: audio)');

  // only the registered voice of this user may continue
  await assertVoiceOwner({ userId: req.user.id, file: req.file });

  const result = await resolveVoiceNavigation({ file: req.file });
  return new ApiResponse(200, result, result.found ? 'Navigation ready' : 'Please clarify').send(res);
});
