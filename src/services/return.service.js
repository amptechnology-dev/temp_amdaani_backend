import mongoose from 'mongoose';
import { BillReturn } from '../models/billReturn.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Purchase } from '../models/purchase.model.js';
import { Product } from '../models/product.model.js';
import { ProductBatch } from '../models/productBatch.model.js';
import { StockTransaction } from '../models/stockTransaction.model.js';
import { StockTransactionType } from '../config/constants.js';
import { adjustProductStock } from './product.service.js';
import { isBatchTrackingOn, DEFAULT_BATCH_NO } from './batch.service.js';
import { Store } from '../models/store.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { stockQtyOf, perStockUnit } from '../utils/units.js';

const CONFIG = {
  sale: { Model: Invoice, numberField: 'invoiceNumber', partyField: 'customerName', prefix: 'SR' },
  purchase: { Model: Purchase, numberField: 'invoiceNumber', partyField: 'vendorName', prefix: 'PR' },
};

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ACTIVE = { status: { $ne: 'cancelled' } };

export const assertNoReturns = async (refId, session = null) => {
  if (await BillReturn.exists({ refId, ...ACTIVE }).session(session)) {
    throw new ApiError(400, 'This bill has a return. Cancel the return first.');
  }
};

// GST adjust er last date: supply er FY er porer 30 November
const isGstExpired = (billDate) => {
  const d = new Date(billDate);
  const fyEndYear = d.getMonth() >= 3 ? d.getFullYear() + 1 : d.getFullYear();
  return new Date() > new Date(fyEndYear, 10, 30, 23, 59, 59);
};

const loadBill = async ({ store, type, refId }, session = null) => {
  const { Model } = CONFIG[type];
  const bill = await Model.findOne({ _id: refId, store }).session(session).lean();
  if (!bill) throw new ApiError(404, 'Bill not found');
  if (bill.status === 'cancelled') throw new ApiError(400, 'Bill is cancelled');

  const previous = await BillReturn.find({ store, refId, ...ACTIVE })
    .session(session)
    .lean();
  const returned = new Map();
  previous.forEach((r) =>
    r.items.forEach((i) => {
      const key = String(i.itemId);
      returned.set(key, (returned.get(key) || 0) + i.quantity);
    })
  );

  const itemsTotal = bill.items.reduce((s, i) => s + Number(i.total || 0), 0);
  const factor = itemsTotal > 0 ? Math.max(itemsTotal - Number(bill.discountTotal || 0), 0) / itemsTotal : 0;

  const lines = bill.items.map((item) => ({
    item,
    itemId: String(item._id),
    name: item.name,
    soldQty: item.quantity,
    returnable: Math.max(Number((item.quantity - (returned.get(String(item._id)) || 0)).toFixed(6)), 0),
    unitValue: (Number(item.total || 0) / item.quantity) * factor,
    gstRate: bill.type === 'non-gst' ? 0 : Number(item.gstRate || 0),
  }));

  return { bill, lines };
};

export const searchBills = async ({ store, type, q = '' }) => {
  const { Model, numberField, partyField } = CONFIG[type];
  const filter = { store, status: { $ne: 'cancelled' } };
  if (q.trim()) {
    const regex = new RegExp(escapeRegex(q.trim()), 'i');
    filter.$or = [{ [numberField]: regex }, { [partyField]: regex }];
  }
  const bills = await Model.find(filter)
    .select(`${numberField} ${partyField} grandTotal`)
    .sort({ createdAt: -1 })
    .limit(10)
    .lean();

  return bills.map((b) => ({
    _id: b._id,
    number: b[numberField],
    party: b[partyField] || 'Cash',
    grandTotal: b.grandTotal,
  }));
};

export const getBill = async (params) => {
  const { bill, lines } = await loadBill(params);
  return {
    _id: bill._id,
    amountDue: bill.amountDue || 0,
    gstExpired: isGstExpired(bill.invoiceDate || bill.date || bill.createdAt),
    lines: lines.map(({ item, ...line }) => line),
  };
};

export const listReturns = ({ store, type }) =>
  BillReturn.find({ store, type }).sort({ createdAt: -1 }).limit(100).lean();

const moveStock = async ({ store, type, bill, line, quantity, isDamaged }, session) => {
  const { item } = line;
  if (!item.product) return [];

  const product = await Product.findOne({ _id: item.product, store }).select('type name').session(session);
  if (!product || product.type === 'service') return [];

  const isSale = type === 'sale';
  const stockQty = Number(((quantity * stockQtyOf(item)) / item.quantity).toFixed(6));

  if (isSale) {
    const deducted = await StockTransaction.exists({
      saleId: bill._id,
      transactionType: StockTransactionType.SALE,
    }).session(session);
    if (!deducted) return [];
  }

  const batchOn = await isBatchTrackingOn(store, session);
  let batchId = batchOn && isSale ? item.batch : null;

  if (batchOn && !isSale) {
    const q = { store, product: product._id };
    const batchNo = String(item.batchNo || '').trim() || DEFAULT_BATCH_NO;
    const batch =
      (await ProductBatch.findOne({ ...q, batchNo }).session(session)) ||
      (await ProductBatch.findOne({ ...q, isOpening: true }).session(session));
    if (!batch || batch.quantity < stockQty) {
      throw new ApiError(400, `${product.name}: not enough stock in batch ${batchNo}`);
    }
    batchId = batch._id;
  }

  const move = async (transactionType, qty, remarks) => {
    const txn = await adjustProductStock(
      {
        productId: product._id,
        rate: perStockUnit(item, isSale ? item.sellingPrice : item.rate),
        batchId,
        adjustBatch: Boolean(batchId),
        transactionType,
        quantity: qty,
        remarks,
        ...(isSale ? { saleId: bill._id } : { purchaseId: bill._id }),
      },
      session
    );
    return { txnId: txn._id, product: product._id, batch: batchId || undefined, delta: qty };
  };

  if (!isSale) return [await move(StockTransactionType.PURCHASE_RETURN, -stockQty, 'Purchase return')];

  const moves = [await move(StockTransactionType.SALE_RETURN, stockQty, 'Sale return')];
  if (isDamaged) moves.push(await move(StockTransactionType.DAMAGE, -stockQty, 'Damaged return'));
  return moves;
};

const buildReturn = async ({ store, userId, type, refId, items, reason, refundMethod }, session) => {
  const { Model, numberField, partyField, prefix } = CONFIG[type];
  const { bill, lines } = await loadBill({ store, type, refId }, session);

  const picked = new Map(items.map((i) => [i.itemId, i]));
  if (picked.size !== items.length) throw new ApiError(400, 'Duplicate items in return');

  const returnItems = [];
  const stockMoves = [];
  const billDate = bill.invoiceDate || bill.date || bill.createdAt;
  const customer =
    type === 'sale' && bill.customer
      ? await mongoose.model('Customer').findById(bill.customer).select('state').session(session).lean()
      : null;

  for (const [itemId, { quantity, isDamaged }] of picked) {
    const line = lines.find((l) => l.itemId === itemId);
    if (!line) throw new ApiError(400, 'Item does not belong to this bill');
    if (quantity > line.returnable + 0.000001) {
      throw new ApiError(400, `${line.name}: only ${line.returnable} can be returned`);
    }

    const total = round2(line.unitValue * quantity);
    const taxableValue = round2(total / (1 + line.gstRate / 100));

    returnItems.push({
      itemId,
      product: line.item.product,
      name: line.name,
      hsn: line.item.hsn,
      unit: line.item.unit,
      quantity,
      stockQty: Number(((quantity * stockQtyOf(line.item)) / line.item.quantity).toFixed(6)),
      gstRate: line.gstRate,
      taxableValue,
      gstAmount: round2(total - taxableValue),
      total,
      isDamaged: type === 'sale' && Boolean(isDamaged),
    });

    stockMoves.push(...(await moveStock({ store, type, bill, line, quantity, isDamaged }, session)));
  }

  const remaining = round2(bill.grandTotal - (bill.returnedAmount || 0));
  const isFullReturn = lines.every((l) => l.returnable - (picked.get(l.itemId)?.quantity || 0) < 0.000001);
  let totalAmount = round2(returnItems.reduce((s, i) => s + i.total, 0));
  if (isFullReturn && Math.abs(remaining - totalAmount) < 1) totalAmount = remaining;
  totalAmount = Math.min(totalAmount, remaining);

  const dueAdjusted = round2(Math.min(totalAmount, bill.amountDue || 0));
  const refundAmount = round2(totalAmount - dueAdjusted);
  if (refundAmount > 0 && !refundMethod) throw new ApiError(400, 'Please select a refund method');

  const amountDue = round2((bill.amountDue || 0) - dueAdjusted);
  const refundedAmount = round2((bill.refundedAmount || 0) + refundAmount);
  const netPaid = round2((bill.amountPaid || 0) - refundedAmount);

  await Model.updateOne(
    { _id: bill._id, store },
    {
      $set: {
        amountDue,
        refundedAmount,
        returnedAmount: round2((bill.returnedAmount || 0) + totalAmount),
        paymentStatus: amountDue <= 0 ? 'paid' : netPaid <= 0 ? 'unpaid' : 'partial',
      },
    },
    { session }
  );

  const count = await BillReturn.countDocuments({ store, type }).session(session);

  const [doc] = await BillReturn.create(
    [
      {
        store,
        userId,
        type,
        returnNumber: `${prefix}-${count + 1}`,
        refId: bill._id,
        refNumber: bill[numberField],
        partyName: bill[partyField] || 'Cash',
        isIgst: bill.isIgst,
        items: returnItems,
        totalAmount,
        gstTotal: round2(returnItems.reduce((s, i) => s + i.gstAmount, 0)),
        dueAdjusted,
        refundAmount,
        refundMethod: refundAmount > 0 ? refundMethod : undefined,
        reason,
        refDate: billDate,
        partyGst: type === 'sale' ? bill.customerGstNumber : bill.vendorGstNumber,
        partyState: type === 'sale' ? customer?.state : bill.vendorState,
        gstAdjustable: !isGstExpired(billDate),
        stockTracked: true,
        stockMoves,
      },
    ],
    { session }
  );

  return doc;
};

export const createReturn = async (data) => {
  for (let attempt = 1; ; attempt++) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(
        async () => {
          result = await buildReturn(data, session);
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
      );
      return result;
    } catch (error) {
      // eki sathe 2 ta return e same number hole abar try
      if (error.code !== 11000 || attempt >= 3) throw error;
    } finally {
      await session.endSession();
    }
  }
};

export const cancelReturn = async ({ id, store, userId }) => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const doc = await BillReturn.findOneAndUpdate(
        { _id: id, store, ...ACTIVE },
        { $set: { status: 'cancelled', cancelledBy: userId, cancelledAt: new Date() } },
        { new: true, session }
      );
      if (!doc) throw new ApiError(400, 'Return not found or already cancelled');
      if (!doc.stockTracked) throw new ApiError(400, 'This old test return cannot be cancelled');

      const net = new Map();
      for (const m of doc.stockMoves) {
        const key = `${m.product}|${m.batch || ''}`;
        const row = net.get(key) || { product: m.product, batch: m.batch, qty: 0 };
        row.qty -= m.delta;
        net.set(key, row);
      }

      const storeDoc = await Store.findById(store).select('settings.stockManagement').session(session).lean();

      for (const { product, batch, qty } of net.values()) {
        if (!qty) continue;
        const filter = { _id: product, store };
        if (qty < 0 && storeDoc?.settings?.stockManagement) filter.currentStock = { $gte: -qty };
        const p = await Product.updateOne(filter, { $inc: { currentStock: qty } }, { session });
        if (!p.matchedCount) throw new ApiError(400, 'Returned stock is already sold, cannot cancel');

        if (batch) {
          const batchFilter = { _id: batch, store };
          if (qty < 0) batchFilter.quantity = { $gte: -qty };
          const b = await ProductBatch.updateOne(batchFilter, { $inc: { quantity: qty } }, { session });
          if (!b.matchedCount) throw new ApiError(400, 'Not enough batch stock to cancel');
        }
      }

      await StockTransaction.deleteMany({ _id: { $in: doc.stockMoves.map((m) => m.txnId) } }, { session });

      const { Model } = CONFIG[doc.type];
      const bill = await Model.findOne({ _id: doc.refId, store }).session(session).lean();
      const amountDue = round2((bill.amountDue || 0) + doc.dueAdjusted);
      const refundedAmount = Math.max(round2((bill.refundedAmount || 0) - doc.refundAmount), 0);
      const netPaid = round2((bill.amountPaid || 0) - refundedAmount);

      await Model.updateOne(
        { _id: bill._id },
        {
          $set: {
            amountDue,
            refundedAmount,
            returnedAmount: Math.max(round2((bill.returnedAmount || 0) - doc.totalAmount), 0),
            paymentStatus: amountDue < 0.5 ? 'paid' : netPaid <= 0 ? 'unpaid' : 'partial',
          },
        },
        { session }
      );
    });
  } finally {
    await session.endSession();
  }
};

// Sales / Purchase report: bill row theke return minus
export const netOfReturns = async (rows) => {
  if (!rows.length) return rows;
  const returns = await BillReturn.find({ refId: { $in: rows.map((r) => r._id) }, ...ACTIVE }).lean();

  const map = new Map();
  for (const r of returns) {
    const s = map.get(String(r.refId)) || { total: 0, qty: 0, gst: 0, taxable: 0, gstItems: 0 };
    s.total += r.totalAmount;
    for (const i of r.items) {
      s.qty += i.quantity;
      if (i.gstRate > 0) {
        s.gst += i.gstAmount;
        s.taxable += i.taxableValue;
        s.gstItems += i.total;
      }
    }
    map.set(String(r.refId), s);
  }

  return rows.map((row) => {
    const s = map.get(String(row._id));
    if (!s) return row;
    const out = { ...row, returnAmount: round2(s.total) };
    const minus = (key, value) => {
      if (typeof out[key] === 'number') out[key] = Math.max(round2(out[key] - value), 0);
    };
    minus('grandTotal', s.total);
    minus('netAmount', s.total);
    minus('subTotal', 'netAmount' in row ? s.total - s.gst : s.total);
    minus('totalAmount', s.gstItems);
    minus('taxableValue', s.taxable);
    minus('gstTotal', s.gst);
    minus('totalItemsQty', s.qty);
    minus('amountPaid', row.refundedAmount || 0);
    if (row.isIgst) minus('igstTotal', s.gst);
    else {
      minus('cgstTotal', s.gst / 2);
      minus('sgstTotal', s.gst / 2);
    }
    return out;
  });
};

// GST report: return er date e minus row
export const getReturnGstRows = async ({ store, type, startDate, endDate }) => {
  const q = { store, type, gstAdjustable: { $ne: false }, ...ACTIVE };
  if (startDate || endDate) {
    q.createdAt = {};
    if (startDate) q.createdAt.$gte = new Date(startDate);
    if (endDate) q.createdAt.$lte = new Date(new Date(endDate).setHours(23, 59, 59, 999));
  }

  const docs = await BillReturn.find(q).lean();

  return docs.flatMap((d) =>
    d.items
      .filter((i) => type === 'sale' || i.gstRate > 0)
      .map((i) => {
        const half = d.isIgst ? 0 : round2(i.gstAmount / 2);
        const party =
          type === 'sale'
            ? { customerName: d.partyName, customerGst: d.partyGst || '-', customerState: d.partyState }
            : {
                supplierName: d.partyName,
                supplierGst: d.partyGst || '-',
                supplierPan: '-',
                supplierState: d.partyState || '-',
                totalGstAmount: -i.gstAmount,
              };
        return {
          ...party,
          invoiceDate: d.createdAt,
          invoiceNumber: d.returnNumber,
          item: i.name,
          hsn: i.hsn || '-',
          unit: i.unit || '-',
          quantity: -i.quantity,
          gstRate: i.gstRate,
          isIgst: Boolean(d.isIgst),
          taxableValue: -i.taxableValue,
          cgstPercent: d.isIgst ? 0 : i.gstRate / 2,
          sgstPercent: d.isIgst ? 0 : i.gstRate / 2,
          igstPercent: d.isIgst ? i.gstRate : 0,
          cgstAmount: -half,
          sgstAmount: -half,
          igstAmount: d.isIgst ? -i.gstAmount : 0,
          invoiceAmount: -d.totalAmount,
        };
      })
  );
};

export const deductReturnedItems = async (invoices) => {
  const returns = await BillReturn.find({ refId: { $in: invoices.map((i) => i._id) }, ...ACTIVE }).lean();
  const map = new Map();
  for (const r of returns) {
    for (const i of r.items) {
      const s = map.get(String(i.itemId)) || { qty: 0, damaged: 0 };
      s.qty += i.quantity;
      if (i.isDamaged) s.damaged += i.quantity;
      map.set(String(i.itemId), s);
    }
  }

  for (const inv of invoices) {
    for (const item of inv.items || []) {
      const s = map.get(String(item._id));
      if (!s) continue;
      const left = Math.max(item.quantity - s.qty, 0);
      const ratio = item.quantity ? stockQtyOf(item) / item.quantity : 1;
      item.total = item.quantity ? (item.total * left) / item.quantity : 0;
      item.quantity = left;
      item.stockQty = left * ratio;
      item.damagedQty = s.damaged * ratio;
    }
  }
};

export const listRefunds = ({ store, type, startDate, endDate }) => {
  const q = { store, type, refundAmount: { $gt: 0 }, ...ACTIVE };
  if (startDate && endDate) {
    q.createdAt = {
      $gte: new Date(`${startDate}T00:00:00+05:30`),
      $lte: new Date(`${endDate}T23:59:59.999+05:30`),
    };
  }
  return BillReturn.find(q).sort({ createdAt: -1 }).lean();
};
