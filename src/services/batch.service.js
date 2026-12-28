import mongoose from 'mongoose';
import { ProductBatch } from '../models/productBatch.model.js';
import { Product } from '../models/product.model.js';
import { Purchase } from '../models/purchase.model.js';
import { Store } from '../models/store.model.js';
import { ApiError } from '../utils/responseHandler.js';

const DAY = 86400000;
export const DEFAULT_BATCH_NO = 'DEFAULT';

const clean = (v) => String(v ?? '').trim();
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const BATCH_NO_RX = /[A-Za-z0-9]/;
export const assertBatchNoFormat = (batchNo, label = 'Item') => {
  if (batchNo && !BATCH_NO_RX.test(batchNo)) {
    throw new ApiError(400, 'Invalid batch number', [
      {
        source: 'body',
        field: 'batchNo',
        message: `${label}: batch number must contain at least one letter (A-Z) or digit (0-9)`,
      },
    ]);
  }
};

export const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};
// expiry date is valid THROUGH that day; expired from the next day
export const isExpired = (d) => !!d && new Date(d) < startOfToday();

// batch = Barcode mode অথবা Batch Number mode ON; barcode = শুধু Barcode mode ON
export const getBatchMode = async (storeId, session = null) => {
  const s = await Store.findById(storeId)
    .select('settings.batchTracking settings.batchNumberTracking')
    .session(session)
    .lean();
  const barcode = !!s?.settings?.batchTracking;
  const batchNumber = !!s?.settings?.batchNumberTracking;
  return { barcode, batchNumber, batch: barcode || batchNumber };
};

export const isBatchTrackingOn = async (storeId, session = null) => (await getBatchMode(storeId, session)).batch;

export const assertValidDates = (mfgDate, expiryDate, label = 'Item') => {
  if (mfgDate && expiryDate && new Date(mfgDate) > new Date(expiryDate)) {
    throw new ApiError(400, 'Invalid dates', [
      { source: 'body', field: 'expiryDate', message: `${label}: expiry date cannot be before manufacture date` },
    ]);
  }
};

// per-unit purchase cost without GST (for stock value only)
const netRate = (it) => {
  const r = Number(it.rate || 0);
  const g = Number(it.gstRate || 0);
  return it.isPurchaseTaxInclusive && g > 0 ? r / (1 + g / 100) : r;
};

/* ───────────────────────── BARCODE ───────────────────────── */

const ean13CheckDigit = (d12) => {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
};

// "200" prefix = in-store / internal use range of EAN-13 (never clashes with real products)
export const generateUniqueBarcode = async (storeId) => {
  for (let i = 0; i < 10; i++) {
    const body = '200' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
    const code = body + ean13CheckDigit(body);
    if (!(await Product.exists({ store: storeId, barcodes: code }))) return code;
  }
  throw new ApiError(500, 'Could not generate a unique barcode, please try again');
};

export const assertBarcodesFree = async (storeId, codes, excludeProductId = null, session = null) => {
  for (const code of codes) {
    const q = { store: storeId, barcodes: code };
    if (excludeProductId) q._id = { $ne: excludeProductId };
    const clash = await Product.findOne(q).select('name').session(session).lean();
    if (clash) {
      throw new ApiError(409, 'Barcode already in use', [
        { source: 'body', field: 'barcode', message: `Barcode ${code} is already assigned to "${clash.name}"` },
      ]);
    }
  }
};

// productId na thakle (notun product, ekhono save hoy ni) → store-wide unique check
export const generateBatchNo = async (storeId, productId = null, session = null) => {
  const d = new Date();
  const stamp =
    String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  for (let i = 0; i < 10; i++) {
    const no = `B${stamp}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const q = { store: storeId, batchNo: no };
    if (productId) q.product = productId;
    const taken = await ProductBatch.exists(q).session(session);
    if (!taken) return no;
  }
  throw new ApiError(500, 'Could not generate batch number, please try again');
};

// same product-e same batch no already thakle error
export const assertBatchNoFree = async (storeId, productId, batchNo, excludeId = null, session = null) => {
  const q = { store: storeId, product: productId, batchNo };
  if (excludeId) q._id = { $ne: excludeId };
  if (await ProductBatch.exists(q).session(session)) {
    throw new ApiError(409, 'Batch number already exists', [
      { source: 'body', field: 'batchNo', message: `Batch number ${batchNo} already exists for this product` },
    ]);
  }
};

// purchases look up their stock by batch number, so a rename must reach them too
const renameBatchInPurchases = ({ store, product, from, to }, session = null) =>
  Purchase.updateMany(
    { store, items: { $elemMatch: { product, batchNo: from } } },
    { $set: { 'items.$[line].batchNo': to } },
    { arrayFilters: [{ 'line.product': oid(product), 'line.batchNo': from }], session }
  );

export const renameBatchesForPurchaseEdit = async (purchase, newItems, session = null) => {
  if (!(await isBatchTrackingOn(purchase.store, session))) return;

  const renamed = new Map();

  for (const item of newItems || []) {
    const from = clean(item.renameFromBatchNo);
    const to = clean(item.batchNo);
    if (!item.product || !from || !to || from === to) continue;

    const key = `${item.product}|${from}`;
    if (renamed.get(key) === to) continue;
    if (renamed.has(key)) {
      throw new ApiError(400, `${item.name}: batch ${from} cannot be renamed to two different numbers`);
    }
    assertBatchNoFormat(to, item.name);

    const batch = await ProductBatch.findOne({
      store: purchase.store,
      product: item.product,
      batchNo: from,
    }).session(session);
    if (!batch) throw new ApiError(404, `${item.name}: batch ${from} not found`);

    await assertBatchNoFree(purchase.store, item.product, to, batch._id, session);
    await ProductBatch.updateOne({ _id: batch._id }, { $set: { batchNo: to } }, { session });
    await renameBatchInPurchases({ store: purchase.store, product: item.product, from, to }, session);

    // keep the already loaded purchase in step, so its stock is reversed from the renamed batch
    (purchase.items || []).forEach((old) => {
      if (String(old.product) === String(item.product) && clean(old.batchNo) === from) old.batchNo = to;
    });
    renamed.set(key, to);
  }
};

export const batchNoRequired = (label = 'Item') =>
  new ApiError(400, 'Batch number is required', [
    { source: 'body', field: 'batchNo', message: `${label}: please enter or generate a batch number` },
  ]);

/* ───────────────────────── BATCH QUERIES ───────────────────────── */

const fefoSort = (a, b) => {
  const ae = a.expiryDate ? +new Date(a.expiryDate) : Infinity;
  const be = b.expiryDate ? +new Date(b.expiryDate) : Infinity;
  if (ae !== be) return ae - be; // earliest expiry first, no-expiry last
  return +new Date(a.createdAt) - +new Date(b.createdAt);
};

export const getBatchesForProduct = async (storeId, productId, { onlyAvailable = true, include = null } = {}) => {
  const q = { store: storeId, product: productId };
  if (onlyAvailable) {
    q.$or = [{ quantity: { $gt: 0 } }];
    if (include && mongoose.isValidObjectId(include)) q.$or.push({ _id: include });
  }
  const today = startOfToday();
  const batches = await ProductBatch.find(q).lean();
  return batches
    .map((b) => ({
      ...b,
      isExpired: !!b.expiryDate && new Date(b.expiryDate) < today,
      daysLeft: b.expiryDate ? Math.floor((new Date(b.expiryDate) - today) / DAY) : null,
    }))
    .sort(fefoSort);
};

export const getSuggestedBatchForPurchase = async (storeId, productId) => {
  const batches = await getBatchesForProduct(storeId, productId, { onlyAvailable: false });
  if (!batches.length) return null;

  const live = batches.filter((b) => !b.isExpired);
  if (!live.length) return null; // সব expired → blank থাকুক, নতুন batch দিতে হবে

  const withStock = live.find((b) => b.quantity > 0); // batches আগেই FEFO sorted
  if (withStock) return withStock;

  return [...live].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))[0];
};

export const resolveScan = async (storeId, code) => {
  const c = clean(code);
  if (!c) throw new ApiError(400, 'Barcode is required');

  const product = await Product.findOne({ store: storeId, barcodes: c, status: { $ne: 'cancelled' } }).lean();
  if (!product) return { found: false, code: c };

  const all = await getBatchesForProduct(storeId, product._id, { onlyAvailable: false });
  const batches = all.filter((b) => !b.isExpired && b.quantity > 0);
  const exact = batches.find((b) => b.batchNo === c);

  return {
    found: true,
    product,
    batches,
    suggestedBatch: exact || batches[0] || null,
    noUsableBatch: all.length > 0 && batches.length === 0,
  };
};

/* ───────────────────────── PURCHASE ───────────────────────── */

const purchaseRates = (it) => {
  const price = Number(it.rate || 0);
  const g = Number(it.gstRate || 0);
  const incl = Boolean(it.isPurchaseTaxInclusive);
  const ex = incl && g > 0 ? price / (1 + g / 100) : price;
  const withGst = incl ? price : price * (1 + g / 100);
  return {
    purchasePrice: round2(price),
    isPurchaseTaxInclusive: incl,
    purchaseRate: round2(ex),
    purchaseRateInclGst: round2(withGst),
  };
};

export const applyBatchesForPurchase = async (purchase, session = null) => {
  const mode = await getBatchMode(purchase.store, session);
  if (!mode.batch) return;

  const services = await Product.find({
    _id: { $in: (purchase.items || []).map((i) => i.product).filter(Boolean) },
    type: 'service',
  })
    .select('_id')
    .session(session)
    .lean();
  const serviceIds = new Set(services.map((p) => String(p._id)));

  let batchNoAssigned = false;

  for (const item of purchase.items || []) {
    const qty = Number(item.quantity || 0);
    if (!item.product || qty <= 0 || serviceIds.has(String(item.product))) continue;

    const barcode = mode.barcode ? clean(item.barcode) : '';
    const mfgDate = item.mfgDate || null;
    const expiryDate = item.expiryDate || null;
    assertValidDates(mfgDate, expiryDate, item.name);

    let batchNo = clean(item.batchNo);
    if (!batchNo) batchNo = await generateBatchNo(purchase.store, item.product, session);
    assertBatchNoFormat(batchNo, item.name);

    if (clean(item.batchNo) !== batchNo) {
      item.batchNo = batchNo;
      batchNoAssigned = true;
    }

    if (barcode) {
      await assertBarcodesFree(purchase.store, [barcode], item.product, session);
      await Product.updateOne(
        { _id: item.product, store: purchase.store },
        { $addToSet: { barcodes: barcode } },
        { session }
      );
    }

    const rates = { ...purchaseRates(item), purchaseGstRate: Number(item.gstRate || 0) };

    // purchase screen theke deoa sale details (blank = product-er value)
    const sale = {};
    if (item.saleSellingPrice != null) sale.sellingPrice = Number(item.saleSellingPrice);
    if (item.saleGstRate != null) sale.gstRate = Number(item.saleGstRate);
    if (item.saleIsTaxInclusive != null) sale.isTaxInclusive = Boolean(item.saleIsTaxInclusive);
    if (item.saleDiscountValue != null) {
      const v = Number(item.saleDiscountValue);
      const isPct = item.saleDiscountType === 'percentage';
      sale.discountType = isPct ? 'percentage' : 'amount';
      sale.discountPercentage = isPct ? v : 0;
      sale.discountPrice = isPct ? round2((Number(item.saleSellingPrice || 0) * v) / 100) : v;
    }

    const existing = await ProductBatch.findOne({ store: purchase.store, product: item.product, batchNo }).session(
      session
    );

    if (!existing) {
      await ProductBatch.create(
        [
          {
            store: purchase.store,
            product: item.product,
            batchNo,
            mfgDate,
            expiryDate,
            quantity: qty,
            ...rates,
            ...sale,
            mrp: Number(item.mrp || 0),
          },
        ],
        { session }
      );
      continue;
    }

    if (existing.quantity > 0 && expiryDate && existing.expiryDate && ymd(existing.expiryDate) !== ymd(expiryDate)) {
      throw new ApiError(400, 'Batch expiry mismatch', [
        {
          source: 'body',
          field: 'items',
          message: `${item.name}: batch ${batchNo} already exists with expiry ${ymd(existing.expiryDate)}. Use a different batch or the same expiry.`,
        },
      ]);
    }

    const $set = { ...rates, ...sale };
    if (item.mrp) $set.mrp = Number(item.mrp);
    if (existing.quantity <= 0) {
      $set.expiryDate = expiryDate;
      $set.mfgDate = mfgDate;
    } else {
      if (expiryDate && !existing.expiryDate) $set.expiryDate = expiryDate;
      if (mfgDate && !existing.mfgDate) $set.mfgDate = mfgDate;
    }
    await ProductBatch.updateOne({ _id: existing._id }, { $set, $inc: { quantity: qty } }, { session });
  }

  if (batchNoAssigned && typeof purchase.save === 'function') {
    purchase.markModified('items');
    await purchase.save({ session });
  }
};

// strict=true (edit): stop if part of the batch is already sold.  strict=false (cancel): clamp.
export const reverseBatchesForPurchase = async (purchase, session = null, { strict = true } = {}) => {
  if (!(await isBatchTrackingOn(purchase.store, session))) return;

  for (const item of purchase.items || []) {
    const qty = Number(item.quantity || 0);
    if (!item.product || qty <= 0) continue;
    const batchNo = clean(item.batchNo) || DEFAULT_BATCH_NO;

    const batch = await ProductBatch.findOne({
      store: purchase.store,
      product: item.product,
      batchNo,
    }).session(session);

    if (!batch) {
      // purchase predates batch tracking → its stock sits in the OPENING batch
      await ProductBatch.updateOne(
        { store: purchase.store, product: item.product, isOpening: true, quantity: { $gte: qty } },
        { $inc: { quantity: -qty } },
        { session }
      );
      continue;
    }

    if (strict && batch.quantity < qty) {
      throw new ApiError(409, 'Batch already used', [
        {
          source: 'body',
          field: 'items',
          message: `${item.name}: batch ${batchNo} has only ${batch.quantity} left (purchased ${qty}). Part of this stock is already sold/adjusted.`,
        },
      ]);
    }
    const take = Math.min(qty, Math.max(batch.quantity, 0));
    if (take > 0) await ProductBatch.updateOne({ _id: batch._id }, { $inc: { quantity: -take } }, { session });
  }
};

/* ───────────────────────── SALE ───────────────────────── */

export const allocateBatchesForSale = async (invoice, session = null) => {
  if (!(await isBatchTrackingOn(invoice.store, session))) return;

  const store = await Store.findById(invoice.store).select('settings.stockManagement').session(session).lean();
  const stockOn = !!store?.settings?.stockManagement;

  for (const item of invoice.items || []) {
    const qty = Number(item.quantity || 0);
    if (!item.batch || qty <= 0) continue;

    const batch = await ProductBatch.findOne({ _id: item.batch, store: invoice.store }).session(session);
    if (!batch) throw new ApiError(404, `Batch not found for ${item.name}`);
    if (item.product && String(batch.product) !== String(item.product)) {
      throw new ApiError(400, `Batch ${batch.batchNo} does not belong to ${item.name}`);
    }
    if (isExpired(batch.expiryDate)) {
      throw new ApiError(400, 'Expired batch', [
        {
          source: 'body',
          field: 'items',
          message: `${item.name}: batch ${batch.batchNo} expired on ${ymd(batch.expiryDate)}`,
        },
      ]);
    }

    const filter = { _id: batch._id };
    if (stockOn) filter.quantity = { $gte: qty }; // stock off hole aatkabe na

    const updated = await ProductBatch.findOneAndUpdate(filter, { $inc: { quantity: -qty } }, { new: true, session });
    if (!updated) {
      throw new ApiError(400, 'Insufficient batch stock', [
        {
          source: 'body',
          field: 'items',
          message: `${item.name}: batch ${batch.batchNo} has only ${Math.max(batch.quantity, 0)}, required ${qty}`,
        },
      ]);
    }
  }
};

export const restoreBatchesForSale = async (invoice, session = null) => {
  if (!(await isBatchTrackingOn(invoice.store, session))) return;
  for (const item of invoice.items || []) {
    const qty = Number(item.quantity || 0);
    if (!item.batch || qty <= 0) continue;
    await ProductBatch.updateOne({ _id: item.batch, store: invoice.store }, { $inc: { quantity: qty } }, { session });
  }
};

/* ───────────────────────── PRODUCT FORM / MANUAL ADJUST ───────────────────────── */

export const upsertOpeningBatch = async (
  { store, product, batchNo, mfgDate, expiryDate, quantityDelta = 0, rate = 0 },
  session = null
) => {
  const no = clean(batchNo);
  assertBatchNoFormat(no);
  const existing = await ProductBatch.findOne({ store, product, isOpening: true }).session(session);

  if (!existing) {
    if (!no) return null; // batch no nei → kichu banabo na (auto generate NA)

    const prod = await Product.findById(product).select('currentStock').session(session).lean();
    const agg = await ProductBatch.aggregate([
      { $match: { store: oid(store), product: oid(product) } },
      { $group: { _id: null, qty: { $sum: '$quantity' } } },
    ]).session(session);
    const unbatched = Math.max(Number(prod?.currentStock || 0) - Number(agg[0]?.qty || 0), 0);
    const qty = Math.max(unbatched, Number(quantityDelta) > 0 ? Number(quantityDelta) : 0);

    await assertBatchNoFree(store, product, no, null, session);

    const [b] = await ProductBatch.create(
      [
        {
          store,
          product,
          batchNo: no,
          mfgDate: mfgDate || null,
          expiryDate: expiryDate || null,
          quantity: qty,
          purchaseRate: round2(rate),
          isOpening: true,
        },
      ],
      { session }
    );
    return b;
  }

  const $set = {};
  if (no && no !== existing.batchNo) {
    await assertBatchNoFree(store, product, no, existing._id, session);
    $set.batchNo = no;
  }
  if (mfgDate !== undefined) $set.mfgDate = mfgDate || null;
  if (expiryDate !== undefined) $set.expiryDate = expiryDate || null;
  if (rate) $set.purchaseRate = round2(rate);

  const update = {};
  if (Object.keys($set).length) update.$set = $set;
  if (quantityDelta) update.$inc = { quantity: quantityDelta };
  if (!Object.keys(update).length) return existing;

  const filter = { _id: existing._id };
  if (quantityDelta < 0) filter.quantity = { $gte: Math.abs(quantityDelta) };
  const updated = await ProductBatch.findOneAndUpdate(filter, update, { new: true, session });
  if (!updated) throw new ApiError(400, 'Cannot reduce opening stock below the quantity already sold from this batch');
  return updated;
};

// Manual stock adjust (damage / expired / correction) against a specific batch
export const adjustBatchQuantity = async ({ store, product, batchId, delta }, session = null) => {
  if (!mongoose.isValidObjectId(batchId) || !delta) return;
  const filter = { _id: batchId, store, product };
  if (delta < 0) filter.quantity = { $gte: Math.abs(delta) };
  const updated = await ProductBatch.findOneAndUpdate(filter, { $inc: { quantity: delta } }, { new: true, session });
  if (!updated) throw new ApiError(400, 'Batch not found or insufficient batch stock for this adjustment');
};

// Stock adjust-এর সময় নতুন batch: batch no user dibe (manual / generate). Fallback: generated barcode
export const addStockToNewBatch = async (
  { store, product, batchNo: typedBatchNo, barcode, barcodeGenerated, mfgDate, expiryDate, quantity, rate = 0 },
  session = null
) => {
  const mode = await getBatchMode(store, session);
  const code = mode.barcode ? clean(barcode) : '';
  const mfg = mfgDate || null;
  const exp = expiryDate || null;

  assertValidDates(mfg, exp, 'Item');
  if (exp && isExpired(exp)) {
    throw new ApiError(400, 'Expiry date is already in the past', [
      { source: 'body', field: 'expiryDate', message: 'Cannot add stock with an expiry date in the past' },
    ]);
  }

  let batchNo = clean(typedBatchNo);
  if (!batchNo) batchNo = await generateBatchNo(store, product, session);
  assertBatchNoFormat(batchNo);

  const exists = await ProductBatch.exists({ store, product, batchNo }).session(session);
  if (exists) {
    throw new ApiError(409, 'This batch already exists', [
      { source: 'body', field: 'batchNo', message: 'This batch already exists, please select it from the list' },
    ]);
  }

  if (code) {
    await assertBarcodesFree(store, [code], product, session);
    await Product.updateOne({ _id: product, store }, { $addToSet: { barcodes: code } }, { session });
  }

  const [batch] = await ProductBatch.create(
    [
      {
        store,
        product,
        batchNo,
        mfgDate: mfg,
        expiryDate: exp,
        quantity: Number(quantity),
        purchaseRate: round2(rate),
      },
    ],
    { session }
  );
  return batch;
};

// Product er current stock er sathe batch quantity sync kore. Batch na thakle default batch banay.
export const reconcileProductBatch = async (product, session = null, defaults = {}) => {
  if (!product || product.type === 'service') return;

  const store = product.store;
  const batches = await ProductBatch.find({ store, product: product._id }).session(session);
  const target = Math.max(Number(product.currentStock) || 0, 0);

  const createBatch = async (quantity) => {
    const batchNo = clean(defaults.batchNo) || (await generateBatchNo(store, product._id, session));
    assertBatchNoFormat(batchNo, product.name);
    await ProductBatch.create(
      [
        {
          store,
          product: product._id,
          batchNo,
          mfgDate: defaults.mfgDate || null,
          expiryDate: defaults.expiryDate || null,
          quantity,
          purchaseRate: round2(defaults.purchaseRate ?? product.costPrice ?? 0),
          isOpening: true,
        },
      ],
      { session }
    );
  };

  if (!batches.length) return createBatch(target);

  let diff = round3b(target - batches.reduce((s, b) => s + Number(b.quantity || 0), 0));

  if (diff > 0) {
    const live = batches.filter((b) => !isExpired(b.expiryDate));
    const receiver = live.find((b) => b.isOpening) || live.sort(fefoSort)[live.length - 1];
    if (!receiver) return createBatch(diff);
    await ProductBatch.updateOne({ _id: receiver._id }, { $inc: { quantity: diff } }, { session });
    return;
  }

  let extra = -diff;
  for (const b of batches.sort(fefoSort)) {
    if (extra <= 0) break;
    const take = Math.min(extra, Math.max(Number(b.quantity) || 0, 0));
    if (!take) continue;
    await ProductBatch.updateOne({ _id: b._id }, { $inc: { quantity: -take } }, { session });
    extra = round3b(extra - take);
  }
};

// Setting ON korar somoy call hobe
export const bootstrapBatches = async (storeId) => {
  const products = await Product.find({ store: storeId, type: { $ne: 'service' } });
  for (const product of products) {
    await reconcileProductBatch(product);
  }
  return { synced: products.length };
};

// Voice/image bill: batch select kora thake na, tai FEFO te auto assign. Stock na thakle block.
export const assignFefoBatches = async ({ storeId, items }, session = null) => {
  const used = new Map();
  const result = [];

  const shortage = (name, available, required) =>
    new ApiError(400, 'Insufficient batch stock', [
      {
        source: 'body',
        field: 'items',
        message: `${name}: available valid batch stock is ${available}, required ${required}. Bill cannot be created.`,
      },
    ]);

  for (const item of items) {
    const qty = Number(item.quantity || 0);

    if (item.batch) {
      used.set(String(item.batch), (used.get(String(item.batch)) || 0) + qty);
      result.push(item);
      continue;
    }

    if (!item.product) throw shortage(item.name, 0, qty);

    const product = await Product.findOne({ _id: item.product, store: storeId }).session(session);
    if (!product) throw new ApiError(404, `Product not found: ${item.name}`);
    if (product.type === 'service') {
      result.push(item);
      continue;
    }

    await reconcileProductBatch(product, session);

    const batches = (
      await ProductBatch.find({ store: storeId, product: product._id, quantity: { $gt: 0 } })
        .session(session)
        .lean()
    )
      .filter((b) => !isExpired(b.expiryDate))
      .sort(fefoSort);

    let left = qty;
    const parts = [];
    for (const b of batches) {
      const id = String(b._id);
      const free = round3b(b.quantity - (used.get(id) || 0));
      if (free <= 0) continue;

      const take = Math.min(free, left);
      used.set(id, (used.get(id) || 0) + take);
      parts.push({ batch: b, take });
      left = round3b(left - take);
      if (left <= 0) break;
    }

    if (left > 0) throw shortage(item.name, round3b(qty - left), qty);

    let allotted = 0;
    parts.forEach(({ batch, take }, i) => {
      const total =
        i === parts.length - 1
          ? round2(Number(item.total || 0) - allotted)
          : round2((Number(item.total || 0) * take) / qty);
      allotted += total;

      result.push({
        ...item,
        quantity: take,
        total,
        batch: batch._id,
        batchNo: batch.batchNo,
        mfgDate: batch.mfgDate,
        expiryDate: batch.expiryDate,
      });
    });
  }

  return result;
};

/* ───────────────────────── EXPIRY REPORT ───────────────────────── */

export const getExpiryReport = async ({ store, status = 'expiring', days = 30, search = '', startDate, endDate }) => {
  const today = startOfToday();
  const upper = new Date(today.getTime() + (days + 1) * DAY);

  const match = { store: oid(store), quantity: { $gt: 0 }, expiryDate: { $ne: null } };
  if (startDate && endDate) match.expiryDate = { $gte: new Date(startDate), $lte: new Date(endDate) };
  else if (status === 'expired') match.expiryDate = { $lt: today };
  else if (status === 'expiring') match.expiryDate = { $gte: today, $lt: upper };

  const q = clean(search).slice(0, 50);
  const rx = q ? new RegExp(escapeRegex(q), 'i') : null;

  const rows = await ProductBatch.aggregate([
    { $match: match },
    {
      $lookup: {
        from: 'products',
        localField: 'product',
        foreignField: '_id',
        as: 'p',
        pipeline: [{ $project: { name: 1, unit: 1, hsn: 1, barcodes: 1 } }],
      },
    },
    { $unwind: '$p' },
    ...(rx ? [{ $match: { $or: [{ 'p.name': rx }, { batchNo: rx }, { 'p.barcodes': rx }] } }] : []),
    { $addFields: { daysLeft: { $floor: { $divide: [{ $subtract: ['$expiryDate', today] }, DAY] } } } },
    { $sort: { expiryDate: 1, 'p.name': 1 } },
    {
      $project: {
        batchNo: 1,
        mfgDate: 1,
        expiryDate: 1,
        quantity: 1,
        purchaseRate: 1,
        daysLeft: 1,
        productId: '$p._id',
        productName: '$p.name',
        unit: '$p.unit',
        hsn: '$p.hsn',
        barcode: { $arrayElemAt: ['$p.barcodes', 0] },
      },
    },
  ]);

  const data = rows.map((r) => ({
    ...r,
    severity: r.daysLeft < 0 ? 'expired' : r.daysLeft <= 7 ? 'critical' : r.daysLeft <= days ? 'warning' : 'ok',
    stockValue: round2(r.quantity * (r.purchaseRate || 0)),
  }));

  const sum = (arr, k) => round2(arr.reduce((s, r) => s + Number(r[k] || 0), 0));
  const expired = data.filter((r) => r.severity === 'expired');
  const soon = data.filter((r) => r.severity === 'critical' || r.severity === 'warning');

  return {
    summary: {
      totalBatches: data.length,
      totalValue: sum(data, 'stockValue'),
      expired: { batches: expired.length, qty: sum(expired, 'quantity'), value: sum(expired, 'stockValue') },
      expiring: { batches: soon.length, qty: sum(soon, 'quantity'), value: sum(soon, 'stockValue') },
      critical: data.filter((r) => r.severity === 'critical').length,
    },
    rows: data,
  };
};

/* ───────────────────────── BATCH WISE STOCK REPORT ───────────────────────── */

const severityOf = (daysLeft) => {
  if (daysLeft === null || daysLeft === undefined) return 'none';
  if (daysLeft < 0) return 'expired';
  if (daysLeft <= 7) return 'critical';
  if (daysLeft <= 30) return 'warning';
  return 'ok';
};

export const getBatchStockReport = async ({ store, search = '', stock = 'instock', expiry = 'all', days = 30 }) => {
  const today = startOfToday();
  const upper = new Date(today.getTime() + (days + 1) * DAY);

  const match = { store: oid(store) };

  if (stock === 'instock') match.quantity = { $gt: 0 };
  else if (stock === 'zero') match.quantity = { $lte: 0 };

  if (expiry === 'expired') match.expiryDate = { $lt: today };
  else if (expiry === 'expiring') match.expiryDate = { $gte: today, $lt: upper };
  else if (expiry === 'valid') match.$or = [{ expiryDate: null }, { expiryDate: { $gte: today } }];
  else if (expiry === 'none') match.expiryDate = null;

  const q = clean(search).slice(0, 50);
  const rx = q ? new RegExp(escapeRegex(q), 'i') : null;

  const rows = await ProductBatch.aggregate([
    { $match: match },
    {
      $lookup: {
        from: 'products',
        localField: 'product',
        foreignField: '_id',
        as: 'p',
        pipeline: [{ $project: { name: 1, unit: 1, hsn: 1, barcodes: 1, currentStock: 1, status: 1 } }],
      },
    },
    { $unwind: '$p' },
    { $match: { 'p.status': { $ne: 'cancelled' } } },
    ...(rx ? [{ $match: { $or: [{ 'p.name': rx }, { 'p.barcodes': rx }, { batchNo: rx }] } }] : []),
    {
      $project: {
        mfgDate: 1,
        expiryDate: 1,
        quantity: 1,
        purchaseRate: 1,
        createdAt: 1,
        isOpening: 1,
        batchNo: 1,
        productId: '$p._id',
        productName: '$p.name',
        unit: '$p.unit',
        hsn: '$p.hsn',
        barcode: { $arrayElemAt: ['$p.barcodes', 0] },
        productStock: '$p.currentStock',
      },
    },
  ]);

  // ── product-wise grouping ──
  const map = new Map();
  for (const r of rows) {
    const key = String(r.productId);
    if (!map.has(key)) {
      map.set(key, {
        productId: r.productId,
        productName: r.productName,
        unit: r.unit,
        hsn: r.hsn,
        barcode: r.barcode || null,
        productStock: Number(r.productStock || 0),
        totalQty: 0,
        totalValue: 0,
        batches: [],
      });
    }
    const g = map.get(key);
    const daysLeft = r.expiryDate ? Math.floor((new Date(r.expiryDate) - today) / DAY) : null;
    const stockValue = round2(Number(r.quantity || 0) * Number(r.purchaseRate || 0));

    g.batches.push({
      _id: r._id,
      batchNo: r.batchNo,
      mfgDate: r.mfgDate,
      expiryDate: r.expiryDate,
      createdAt: r.createdAt,
      isOpening: !!r.isOpening,
      quantity: Number(r.quantity || 0),
      purchaseRate: Number(r.purchaseRate || 0),
      stockValue,
      daysLeft,
      severity: severityOf(daysLeft),
    });
    g.totalQty = round2(g.totalQty + Number(r.quantity || 0));
    g.totalValue = round2(g.totalValue + stockValue);
  }

  // ── কোনো batch-এ নেই এমন stock (product stock − সব batch-এর যোগফল) ──
  const ids = [...map.values()].map((g) => g.productId);
  if (ids.length) {
    const allBatchQty = await ProductBatch.aggregate([
      { $match: { store: oid(store), product: { $in: ids } } },
      { $group: { _id: '$product', qty: { $sum: '$quantity' } } },
    ]);
    const qtyMap = new Map(allBatchQty.map((x) => [String(x._id), x.qty]));
    for (const g of map.values()) {
      g.unbatchedQty = round2(Math.max(g.productStock - Number(qtyMap.get(String(g.productId)) || 0), 0));
    }
  }

  const products = [...map.values()]
    .map((g) => ({
      ...g,
      batches: g.batches.sort((a, b) => {
        const ae = a.expiryDate ? +new Date(a.expiryDate) : Infinity;
        const be = b.expiryDate ? +new Date(b.expiryDate) : Infinity;
        if (ae !== be) return ae - be; // FEFO
        return +new Date(a.createdAt) - +new Date(b.createdAt);
      }),
    }))
    .sort((a, b) => String(a.productName).localeCompare(String(b.productName)));

  const all = products.flatMap((p) => p.batches);
  const sum = (arr, k) => round2(arr.reduce((s, r) => s + Number(r[k] || 0), 0));
  const expired = all.filter((b) => b.severity === 'expired');
  const soon = all.filter((b) => b.severity === 'critical' || b.severity === 'warning');

  return {
    summary: {
      totalProducts: products.length,
      totalBatches: all.length,
      totalQty: sum(all, 'quantity'),
      totalValue: sum(all, 'stockValue'),
      expired: { batches: expired.length, qty: sum(expired, 'quantity'), value: sum(expired, 'stockValue') },
      expiring: { batches: soon.length, qty: sum(soon, 'quantity'), value: sum(soon, 'stockValue') },
    },
    products,
  };
};

const round3b = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

// Product form theke asha batch row gulo validate + rate hishab
export const normalizeFormBatches = (rows = [], { gstRate = 0, purchaseGstRate, label = 'Item' } = {}) => {
  const seen = new Set();

  return rows.map((r) => {
    const batchNo = clean(r.batchNo);
    assertBatchNoFormat(batchNo, label);
    assertValidDates(r.mfgDate, r.expiryDate, label);

    if (batchNo) {
      const k = batchNo.toLowerCase();
      if (seen.has(k)) {
        throw new ApiError(400, 'Duplicate batch number', [
          { source: 'body', field: 'batches', message: `${label}: batch number ${batchNo} is entered more than once` },
        ]);
      }
      seen.add(k);
    }

    const quantity = Number(r.quantity) || 0;
    if (quantity < 0) {
      throw new ApiError(400, 'Invalid batch quantity', [
        { source: 'body', field: 'batches', message: `${label}: batch quantity cannot be negative` },
      ]);
    }

    const sg = Number(r.gstRate ?? gstRate ?? 0);
    const pg = Number(r.purchaseGstRate ?? purchaseGstRate ?? sg);
    const price = Number(r.purchasePrice) || 0;
    const incl = Boolean(r.isPurchaseTaxInclusive);
    const ex = incl && pg > 0 ? price / (1 + pg / 100) : price;
    const withGst = incl ? price : ex * (1 + pg / 100);
    const sp =
      r.sellingPrice === '' || r.sellingPrice === null || r.sellingPrice === undefined ? null : Number(r.sellingPrice);

    return {
      _id: r._id && mongoose.isValidObjectId(r._id) ? String(r._id) : null,
      batchNo,
      mfgDate: r.mfgDate || null,
      expiryDate: r.expiryDate || null,
      quantity,
      purchasePrice: round2(price),
      isPurchaseTaxInclusive: incl,
      purchaseRate: round2(ex),
      purchaseRateInclGst: round2(withGst),
      purchaseGstRate: pg,
      sellingPrice: Number.isFinite(sp) ? sp : null,
      isTaxInclusive: Boolean(r.isTaxInclusive),
      gstRate: sg,
      discountType: r.discountType === 'percentage' ? 'percentage' : 'amount',
      discountPrice: Number(r.discountPrice) || 0,
      discountPercentage: Number(r.discountPercentage) || 0,
      mrp: Number(r.mrp) || 0,
    };
  });
};

// Product form-er batch row gulo DB-te sync kore.
// - _id thakle: oi batch update (opening batch hole qty-o, purchase theke toiri hole qty change hobe na)
// - _id na thakle: notun OPENING batch
// Return: opening stock-e koto qty / value badlo
export const syncFormBatches = async ({ store, product, rows }, session = null) => {
  const existing = await ProductBatch.find({ store, product }).session(session);
  const byId = new Map(existing.map((b) => [String(b._id), b]));

  let qtyDelta = 0;
  let valueDelta = 0;

  for (const r of rows) {
    const { _id, batchNo: typedNo, quantity, ...fields } = r;
    const cur = _id ? byId.get(_id) : null;
    if (_id && !cur) throw new ApiError(404, 'Batch not found');

    if (cur) {
      const $set = { ...fields };
      if (typedNo && typedNo !== cur.batchNo) {
        await assertBatchNoFree(store, product, typedNo, cur._id, session);
        $set.batchNo = typedNo;
        await renameBatchInPurchases({ store, product, from: cur.batchNo, to: typedNo }, session);
      }

      const oldQty = Number(cur.quantity || 0);
      const delta = cur.isOpening ? round3b(quantity - oldQty) : 0;

      const filter = { _id: cur._id };
      if (delta < 0) filter.quantity = { $gte: Math.abs(delta) };
      const update = { $set };
      if (delta) update.$inc = { quantity: delta };

      const updated = await ProductBatch.findOneAndUpdate(filter, update, { new: true, session });
      if (!updated) {
        throw new ApiError(400, 'Cannot reduce batch quantity below what is already sold', [
          { source: 'body', field: 'batches', message: `Batch ${cur.batchNo}: quantity cannot be reduced` },
        ]);
      }

      if (cur.isOpening) {
        qtyDelta += delta;
        valueDelta += quantity * fields.purchaseRate - oldQty * Number(cur.purchaseRate || 0);
      }
      continue;
    }

    const batchNo = typedNo || (await generateBatchNo(store, product, session));
    await assertBatchNoFree(store, product, batchNo, null, session);
    await ProductBatch.create([{ ...fields, store, product, batchNo, quantity, isOpening: true }], { session });
    qtyDelta += quantity;
    valueDelta += quantity * fields.purchaseRate;
  }

  return { qtyDelta: round3b(qtyDelta), valueDelta: round2(valueDelta) };
};
