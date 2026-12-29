import { Product } from '../models/product.model.js';
import { ProductBatch } from '../models/productBatch.model.js';
import { Purchase } from '../models/purchase.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Order } from '../models/order.model.js';
import { Quotation } from '../models/quotation.model.js';
import { Store } from '../models/store.model.js';
import { StockTransaction } from '../models/stockTransaction.model.js';
import { StockTransactionType } from '../config/constants.js';
import { ApiError } from '../utils/responseHandler.js';

const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isProductUsed = async (store, productId, purchaseId, session) => {
  const checks = [
    () => Invoice.exists({ store, 'items.product': productId }),
    () => Order.exists({ store, 'items.product': productId }),
    () => Quotation.exists({ store, 'items.product': productId }),
    () => Purchase.exists({ store, _id: { $ne: purchaseId }, 'items.product': productId }),
    () =>
      StockTransaction.exists({
        product: productId,
        purchaseId: { $ne: purchaseId },
        $nor: [{ transactionType: StockTransactionType.OPENINGSTOCK, quantity: 0 }],
      }),
  ];
  // Sequential: a transaction session cannot run parallel operations
  for (const check of checks) {
    if (await check().session(session)) return true;
  }
  return false;
};

const masterFields = (item, category) => {
  const fields = { name: String(item.name).trim(), hsn: item.hsn || '', unit: item.unit || 'Piece' };
  if (category) fields.category = category;
  if (item.saleSellingPrice != null) fields.sellingPrice = Number(item.saleSellingPrice);
  if (item.saleGstRate != null) fields.gstRate = Number(item.saleGstRate);
  if (item.saleIsTaxInclusive != null) fields.isTaxInclusive = Boolean(item.saleIsTaxInclusive);
  if (item.saleDiscountValue != null) {
    const v = Number(item.saleDiscountValue);
    const isPct = item.saleDiscountType === 'percentage';
    const price = Number(item.saleSellingPrice || 0);
    fields.discountType = isPct ? 'percentage' : 'amount';
    fields.discountPercentage = isPct ? v : 0;
    fields.discountPrice = isPct ? Number(((price * v) / 100).toFixed(2)) : v;
  }
  if (item.mrp) fields.mrp = Number(item.mrp);
  return fields;
};

export const resolvePurchaseProducts = async ({ store, userId, items, purchaseId = null }, session) => {
  const storeDoc = await Store.findById(store).select('currentFinancialYear').session(session).lean();
  const keptIds = new Set(
    items
      .map((i) => i.product)
      .filter(Boolean)
      .map(String)
  );
  const replacedIds = [];
  const resolved = [];

  for (const raw of items) {
    const { replacedProductId, category, itemType, ...item } = raw;
    if (replacedProductId && String(item.product) !== replacedProductId) replacedIds.push(replacedProductId);

    if (!item.product) {
      const name = String(item.name || '').trim();
      const found = await Product.findOne({ store, name: new RegExp(`^${escapeRegex(name)}$`, 'i') })
        .select('_id')
        .session(session);

      if (found) {
        item.product = found._id;
      } else if (
        replacedProductId &&
        !keptIds.has(replacedProductId) &&
        !(await isProductUsed(store, replacedProductId, purchaseId, session))
      ) {
        await Product.updateOne({ _id: replacedProductId, store }, { $set: masterFields(item, category) }, { session });
        item.product = replacedProductId;
      } else {
        const [created] = await Product.create(
          [
            {
              ...masterFields(item, category),
              store,
              userId,
              type: itemType === 'service' ? 'service' : 'product',
              costPrice: Number(item.rate || 0),
              purchaseGstRate: Number(item.gstRate || 0),
              isPurchaseTaxInclusive: Boolean(item.isPurchaseTaxInclusive),
              currentStock: 0,
              financialYearStocks: [{ financialYear: storeDoc.currentFinancialYear, stock: 0, value: 0 }],
            },
          ],
          { session }
        );
        item.product = created._id;
      }
      keptIds.add(String(item.product));
    }
    resolved.push(item);
  }

  return { items: resolved, replacedIds };
};

export const cleanupReplacedProducts = async ({ store, purchaseId, replacedIds, items }, session) => {
  const kept = new Set(items.map((i) => String(i.product)));

  for (const productId of new Set(replacedIds)) {
    if (!kept.has(productId) && !(await isProductUsed(store, productId, purchaseId, session))) {
      await ProductBatch.deleteMany({ store, product: productId }, { session });
      await StockTransaction.deleteMany({ product: productId }, { session });
      await Product.deleteOne({ _id: productId, store }, { session });
      continue;
    }

    // Product stays: remove only batches left empty and referenced nowhere
    const empty = await ProductBatch.find({ store, product: productId, quantity: 0, isOpening: false }).session(
      session
    );
    for (const batch of empty) {
      const sold = await Invoice.exists({ store, 'items.batch': batch._id }).session(session);
      const bought = await Purchase.exists({
        store,
        items: { $elemMatch: { product: productId, batchNo: batch.batchNo } },
      }).session(session);
      if (!sold && !bought) await ProductBatch.deleteOne({ _id: batch._id }, { session });
    }
  }
};

export const takeStockSnapshot = async (purchase, session) => {
  const ids = purchase.items.map((i) => i.product).filter(Boolean);
  const products = await Product.find({ _id: { $in: ids } })
    .select('currentStock')
    .session(session)
    .lean();
  const batches = await ProductBatch.find({ store: purchase.store, product: { $in: ids } })
    .select('quantity')
    .session(session)
    .lean();

  return {
    products: new Map(products.map((p) => [String(p._id), Number(p.currentStock || 0)])),
    batches: new Map(batches.map((b) => [String(b._id), Number(b.quantity || 0)])),
  };
};

const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const expiryValue = (b) => (b.expiryDate ? +new Date(b.expiryDate) : Infinity);

export const assertNothingOversold = async (store, snapshot, session) => {
  const storeDoc = await Store.findById(store).select('settings.stockManagement').session(session).lean();
  if (!storeDoc?.settings?.stockManagement) return;

  // Block only when the total product stock cannot cover the removed quantity
  const products = await Product.find({
    _id: { $in: [...snapshot.products.keys()] },
    type: { $ne: 'service' },
    currentStock: { $lt: 0 },
  }).session(session);

  for (const p of products) {
    const floor = Math.min(snapshot.products.get(String(p._id)), 0);
    if (p.currentStock >= floor) continue;
    const message = `${p.name}: not enough stock, ${round3(floor - p.currentStock)} unit(s) are already sold`;
    throw new ApiError(409, message, [{ source: 'body', field: 'items', message }]);
  }

  // Stock is enough: cover a short batch from the other batches of the same product
  const batches = await ProductBatch.find({
    _id: { $in: [...snapshot.batches.keys()] },
    quantity: { $lt: 0 },
  }).session(session);

  for (const batch of batches) {
    const floor = Math.min(snapshot.batches.get(String(batch._id)), 0);
    let short = round3(floor - batch.quantity);
    if (short <= 0) continue;

    await ProductBatch.updateOne({ _id: batch._id }, { $set: { quantity: floor } }, { session });

    const others = await ProductBatch.find({
      store,
      product: batch.product,
      _id: { $ne: batch._id },
      quantity: { $gt: 0 },
    }).session(session);
    others.sort((a, b) => expiryValue(a) - expiryValue(b));

    for (const other of others) {
      if (short <= 0) break;
      const take = Math.min(short, other.quantity);
      await ProductBatch.updateOne({ _id: other._id }, { $inc: { quantity: -take } }, { session });
      short = round3(short - take);
    }
  }
};
