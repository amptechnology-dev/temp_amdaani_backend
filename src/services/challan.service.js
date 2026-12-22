import mongoose from 'mongoose';
import { Challan } from '../models/challan.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Order } from '../models/order.model.js';
import { nextSequence } from '../models/docCounter.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { handleDuplicateKeyError } from '../utils/dbErrorHandler.js';
import { LoadingSheet } from '../models/loadingSheet.model.js';

const round3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;
const escapeRx = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const nextChallanNumber = async (store, session = null) => {
  const seq = await nextSequence(store, 'challan', session);
  return `DC-${seq}`;
};

// Product id থাকলে সেটাই key, না থাকলে name
const lineKey = (l) =>
  l?.product
    ? String(l.product)
    : `name:${String(l?.name || '')
        .trim()
        .toLowerCase()}`;

// Invoice line থেকে FIFO-তে batch ভাগ (আগের challan-এর qty skip করে)
const splitBatches = (lines, alreadyQty, qty) => {
  let skip = Number(alreadyQty || 0);
  let need = Number(qty || 0);
  const merged = new Map();

  for (const l of lines) {
    let avail = Number(l.quantity || 0);
    if (skip > 0) {
      const s = Math.min(skip, avail);
      skip = round3(skip - s);
      avail = round3(avail - s);
    }
    if (avail <= 0 || need <= 0) continue;

    const take = Math.min(avail, need);
    need = round3(need - take);

    const no = String(l.batchNo || '').trim();
    if (!no) continue;
    merged.set(no, round3((merged.get(no) || 0) + take));
  }
  return [...merged.entries()].map(([batchNo, quantity]) => ({ batchNo, quantity }));
};

// Invoice item group + আগে কত qty challan হয়ে গেছে
const buildInvoicePending = async (invoice, session = null) => {
  const groups = new Map();

  for (const l of invoice.items || []) {
    const key = lineKey(l);
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        product: l.product || null,
        name: l.name,
        unit: l.unit,
        hsn: l.hsn,
        lines: [],
        invoicedQty: 0,
        challanedQty: 0,
      };
      groups.set(key, g);
    }
    g.lines.push(l);
    g.invoicedQty = round3(g.invoicedQty + Number(l.quantity || 0));
  }

  const q = Challan.find({ invoice: invoice._id, status: 'active' }).sort({ createdAt: -1 });
  if (session) q.session(session);
  const challans = await q.lean();

  for (const c of challans) {
    for (const it of c.items || []) {
      const g = groups.get(lineKey(it));
      if (g) g.challanedQty = round3(g.challanedQty + Number(it.quantity || 0));
    }
  }

  const items = [...groups.values()].map((g) => ({
    ...g,
    pendingQty: round3(Math.max(0, g.invoicedQty - g.challanedQty)),
  }));

  return { items, challans };
};

/**
 * Invoice-এর challan info: pending qty + আগের challan list
 */
export const getInvoiceChallanInfo = async (invoiceId, store) => {
  if (!mongoose.Types.ObjectId.isValid(invoiceId)) {
    throw new ApiError(400, 'Invalid invoice id!');
  }

  const invoice = await Invoice.findOne({ _id: invoiceId, store })
    .select(
      'invoiceNumber invoiceDate status customer customerName customerMobile customerAddress customerGstNumber items'
    )
    .lean();

  if (!invoice) throw new ApiError(404, 'Invoice not found!');

  const linkedOrder = await Order.findOne({ invoice: invoice._id, store }).select('orderNumber status').lean();

  const { items, challans } = await buildInvoicePending(invoice);

  return {
    invoice: {
      _id: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate,
      status: invoice.status,
      customerName: invoice.customerName,
      customerMobile: invoice.customerMobile,
      customerAddress: invoice.customerAddress,
      customerGstNumber: invoice.customerGstNumber,
    },
    linkedOrder,
    items: items.map(({ lines, ...rest }) => rest),
    challans,
  };
};

export const createChallanFromInvoice = async (invoiceId, data, user) => {
  if (!mongoose.Types.ObjectId.isValid(invoiceId)) {
    throw new ApiError(400, 'Invalid invoice id!');
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const invoice = await Invoice.findOne({ _id: invoiceId, store: user.store }).session(session).lean();
    if (!invoice) throw new ApiError(404, 'Invoice not found!');
    if (invoice.status === 'cancelled') {
      throw new ApiError(400, 'Cannot create challan for a cancelled invoice.');
    }

    // Order থেকে বানানো invoice হলে delivery Orders page থেকে হবে
    const linkedOrder = await Order.findOne({ invoice: invoice._id, store: user.store })
      .select('orderNumber')
      .session(session)
      .lean();
    if (linkedOrder) {
      throw new ApiError(
        400,
        `This invoice belongs to order #${linkedOrder.orderNumber}. Deliver it from the Orders page, the challan will be created automatically.`
      );
    }

    const { items: groups } = await buildInvoicePending(invoice, session);

    const reqMap = new Map((data.items || []).map((i) => [String(i.key), round3(i.quantity)]));
    const useAll = !(data.items || []).length;

    const items = [];
    for (const g of groups) {
      const qty = useAll ? g.pendingQty : reqMap.get(g.key) || 0;
      if (!(qty > 0)) continue;

      if (qty > g.pendingQty + 1e-9) {
        throw new ApiError(400, `${g.name}: only ${g.pendingQty} pending for challan`);
      }

      items.push({
        product: g.product || undefined,
        name: g.name,
        unit: g.unit,
        hsn: g.hsn,
        quantity: qty,
        batches: splitBatches(g.lines, g.challanedQty, qty),
      });
    }

    if (!items.length) {
      throw new ApiError(400, 'Nothing pending to deliver for this invoice.');
    }

    const now = new Date();
    const challanDate = data.challanDate ? new Date(data.challanDate) : now;
    const deliveryAddress = data.deliveryAddress || invoice.customerAddress || undefined;
    const totalQty = round3(items.reduce((s, i) => s + i.quantity, 0));
    const sheetId = new mongoose.Types.ObjectId();

    const challanNumber = String(data.challanNo || '').trim() || (await nextChallanNumber(invoice.store, session));

    const [challan] = await Challan.create(
      [
        {
          store: invoice.store,
          userId: user._id,
          challanNumber,
          challanDate,
          source: 'invoice',

          invoice: invoice._id,
          invoiceNumber: invoice.invoiceNumber,
          loadingSheet: sheetId,

          customer: invoice.customer || undefined,
          customerName: invoice.customerName,
          customerMobile: invoice.customerMobile,
          customerAddress: invoice.customerAddress,
          customerGstNumber: invoice.customerGstNumber,

          deliveredBy: data.deliveredBy,
          deliveredByPhone: data.deliveredByPhone,
          lorryNumber: data.lorryNumber || undefined,
          deliveryAddress,
          remarks: data.remarks || undefined,

          items,
          totalQty,
        },
      ],
      { session }
    );

    // ---- Invoice-এর loading sheet (order-এর মতোই) ----
    const sheetNumber = `LS-${await nextSequence(invoice.store, 'loadingSheet', session)}`;

    await LoadingSheet.create(
      [
        {
          _id: sheetId,
          store: invoice.store,
          userId: user._id,
          source: 'invoice',
          sheetNumber,
          deliveredAt: now,
          deliveredBy: data.deliveredBy,
          deliveredByPhone: data.deliveredByPhone,
          lorryNumber: data.lorryNumber || undefined,
          challanDate,
          deliveryAddress,
          orders: [
            {
              invoice: invoice._id,
              invoiceNumber: invoice.invoiceNumber,
              customerName: invoice.customerName,
              customerMobile: invoice.customerMobile,
              challan: challan._id,
              challanNumber,
              items,
            },
          ],
          totalOrders: 1,
          totalQty,
        },
      ],
      { session }
    );

    await session.commitTransaction();
    return { ...challan.toObject(), sheetNumber };
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction();
    throw handleDuplicateKeyError(error) || error;
  } finally {
    await session.endSession();
  }
};

export const getChallanById = async (id, store) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new ApiError(400, 'Invalid challan id!');
  const challan = await Challan.findOne({ _id: id, store }).lean();
  if (!challan) throw new ApiError(404, 'Challan not found!');
  return challan;
};

export const queryChallans = async ({ store, page = 1, limit = 20, search = '', source = null, userId = null }) => {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(100, Math.max(1, Number(limit) || 20));

  const match = { store: new mongoose.Types.ObjectId(String(store)) };
  if (source) match.source = source;
  if (userId) match.userId = new mongoose.Types.ObjectId(String(userId));

  const q = String(search || '')
    .trim()
    .slice(0, 50);
  if (q) {
    const rx = new RegExp(escapeRx(q), 'i');
    match.$or = [
      { challanNumber: rx },
      { invoiceNumber: rx },
      { orderNumber: rx },
      { customerName: rx },
      { customerMobile: rx },
      { lorryNumber: rx },
    ];
  }

  const [docs, totalDocs] = await Promise.all([
    Challan.find(match)
      .sort({ createdAt: -1 })
      .skip((p - 1) * l)
      .limit(l)
      .lean(),
    Challan.countDocuments(match),
  ]);

  return { docs, totalDocs, page: p, limit: l, totalPages: Math.max(1, Math.ceil(totalDocs / l)) };
};

export const getLoadingSheetReport = async ({
  store,
  startDate = null,
  endDate = null,
  search = '',
  userId = null,
  todayStart = null,
  monthStart = null,
  yearStart = null,
}) => {
  const now = new Date();
  const dToday = todayStart || new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dMonth = monthStart || new Date(now.getFullYear(), now.getMonth(), 1);
  const dYear =
    yearStart || new Date(now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1, 3, 1); // FY: 1 April

  const match = { store: new mongoose.Types.ObjectId(String(store)) };
  if (userId) match.userId = new mongoose.Types.ObjectId(String(userId));

  // performance: dorkar-er cheye purono sheet tulbo na
  const lowerBound = startDate ? new Date(Math.min(startDate.getTime(), dYear.getTime())) : null;
  if (lowerBound) match.deliveredAt = { $gte: lowerBound };

  const q = String(search || '').trim().slice(0, 50);

  const since = (d) => ({ $gte: ['$deliveredAt', d] });
  const inRange =
    startDate || endDate
      ? {
          $and: [
            ...(startDate ? [{ $gte: ['$deliveredAt', startDate] }] : []),
            ...(endDate ? [{ $lte: ['$deliveredAt', endDate] }] : []),
          ],
        }
      : true;

  const rows = await LoadingSheet.aggregate([
    { $match: match },
    { $unwind: '$orders' },
    { $unwind: '$orders.items' },
    ...(q ? [{ $match: { 'orders.items.name': new RegExp(escapeRx(q), 'i') } }] : []),
    {
      $addFields: {
        qty: { $ifNull: ['$orders.items.quantity', 0] },
        key: {
          $ifNull: [
            { $toString: '$orders.items.product' },
            { $concat: ['name:', { $toLower: { $ifNull: ['$orders.items.name', ''] } }] },
          ],
        },
      },
    },
    {
      $group: {
        _id: '$key',
        product: { $first: '$orders.items.product' },
        name: { $first: '$orders.items.name' },
        unit: { $first: '$orders.items.unit' },
        hsn: { $first: '$orders.items.hsn' },
        rangeQty: { $sum: { $cond: [inRange, '$qty', 0] } },
        todayQty: { $sum: { $cond: [since(dToday), '$qty', 0] } },
        monthQty: { $sum: { $cond: [since(dMonth), '$qty', 0] } },
        yearQty: { $sum: { $cond: [since(dYear), '$qty', 0] } },
        sheets: { $addToSet: { $cond: [inRange, '$_id', '$$REMOVE'] } },
        lastLoadedAt: { $max: '$deliveredAt' },
      },
    },
    {
      $project: {
        _id: 0,
        key: '$_id',
        product: 1,
        name: 1,
        unit: 1,
        hsn: 1,
        rangeQty: 1,
        todayQty: 1,
        monthQty: 1,
        yearQty: 1,
        lastLoadedAt: 1,
        loadings: { $size: '$sheets' },
      },
    },
    // range-e kichu load na hole product ta report-e dekhabo na
    ...(startDate || endDate ? [{ $match: { rangeQty: { $gt: 0 } } }] : []),
    { $sort: { name: 1 } },
  ]);

  const data = rows.map((r) => ({
    ...r,
    rangeQty: round3(r.rangeQty),
    todayQty: round3(r.todayQty),
    monthQty: round3(r.monthQty),
    yearQty: round3(r.yearQty),
  }));

  const summary = data.reduce(
    (a, r) => ({
      products: a.products + 1,
      rangeQty: round3(a.rangeQty + r.rangeQty),
      todayQty: round3(a.todayQty + r.todayQty),
      monthQty: round3(a.monthQty + r.monthQty),
      yearQty: round3(a.yearQty + r.yearQty),
    }),
    { products: 0, rangeQty: 0, todayQty: 0, monthQty: 0, yearQty: 0 }
  );

  return { rows: data, summary };
};
