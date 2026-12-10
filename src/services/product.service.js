import { Product } from '../models/product.model.js';
import { Store } from '../models/store.model.js';
import { Invoice } from '../models/invoice.model.js';
// import { ApiError } from '../utils/responseHandler.js';
import { handleDuplicateKeyError } from '../utils/dbErrorHandler.js';
import { StockTransactionType } from '../config/constants.js';
import { StockTransaction } from '../models/stockTransaction.model.js';
import { User } from '../models/user.model.js';
import mongoose from 'mongoose';
import { queryInvoices } from '../services/invoice.service.js';
//import { Invoice } from "../models/invoice.model.js"
import { ApiError } from '../utils/responseHandler.js';
import { ProductBatch } from '../models/productBatch.model.js';
import {
  assertBarcodesFree,
  assertValidDates,
  upsertOpeningBatch,
  adjustBatchQuantity,
  addStockToNewBatch,
  isBatchTrackingOn,
  batchNoRequired,
  assertBatchNoFormat,
} from './batch.service.js';

export const createProduct = async (data, session = null) => {
  try {
    const {
      openingStock = 0,
      value = 0,
      barcode,
      batchNo,
      mfgDate,
      expiryDate,
      barcodeGenerated,
      ...productData
    } = data;

    const store = await Store.findById(productData.store).session(session);
    if (!store) throw new Error('Store not found');

    const currentFY = store.currentFinancialYear;
    if (!currentFY) throw new Error('Current financial year not found');

    const barcodeOn = !!store.settings?.batchTracking;
    const batchOn = barcodeOn || !!store.settings?.batchNumberTracking;
    const code = String(barcode || '').trim();
    const qty = Number(openingStock) || 0;

    // ✅ Manual batch no (type / generate). Fallback: generated barcode
    const finalBatchNo = String(batchNo || '').trim() || (barcodeOn && barcodeGenerated && code ? code : '');

    if (batchOn) {
      assertValidDates(mfgDate, expiryDate, productData.name);
      // opening stock dile batch no lagbei (product save er AGE check)
      if (qty > 0 && !finalBatchNo) throw batchNoRequired(productData.name);
      assertBatchNoFormat(finalBatchNo, productData.name);
    }
    if (barcodeOn && code) {
      await assertBarcodesFree(store._id, [code], null, session);
      productData.barcodes = [code];
    }

    productData.financialYearStocks = [{ financialYear: currentFY, stock: qty, value: Number(value) || 0 }];
    productData.currentStock = qty;

    const product = new Product(productData);
    const saveData = await product.save(session ? { session } : undefined);

    const safeTotalAmount = Number((Number(value) || 0 * Math.abs(qty)).toFixed(2));

    const stockTransaction = new StockTransaction({
      product: saveData._id,
      store: product.store,
      date: product.createdAt,
      transactionType: StockTransactionType.OPENINGSTOCK,
      quantity: qty,
      direction: 'IN',
      rate: Number(value) || 0,
      totalAmount: safeTotalAmount,
    });
    await stockTransaction.save({ session });

    // ✅ Batch no thaklei batch save hobe (opening stock 0 holeo, qty 0 batch)
    if (batchOn && finalBatchNo) {
      await upsertOpeningBatch(
        {
          store: store._id,
          product: saveData._id,
          batchNo: finalBatchNo,
          mfgDate,
          expiryDate,
          quantityDelta: qty,
          rate: qty > 0 ? (Number(value) || 0) / qty : 0,
        },
        session
      );
    }

    return saveData;
  } catch (error) {
    handleDuplicateKeyError(error, Product);
    throw error;
  }
};

export const queryProduct = async (filters = {}, options = {}) => {
  const { page = 1, limit = 20, sortBy = 'createdAt', order = 'desc' } = options;
  const sort = { [sortBy]: order === 'desc' ? -1 : 1 };

  const aggregate = Product.aggregate([
    { $match: filters },
    {
      $lookup: {
        from: 'categories',
        localField: 'category',
        foreignField: '_id',
        as: 'category',
        pipeline: [{ $project: { name: 1 } }],
      },
    },
    { $unwind: { path: '$category', preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: 'invoices',
        let: { productId: '$_id' },
        pipeline: [
          { $unwind: '$items' },
          {
            $match: {
              $expr: {
                $and: [{ $eq: ['$items.product', '$$productId'] }, { $eq: ['$status', 'active'] }],
              },
            },
          },
          {
            $group: {
              _id: '$$productId',
              totalQuantity: { $sum: '$items.quantity' },
            },
          },
        ],
        as: 'invoiceStats',
      },
    },
    {
      $addFields: {
        sellCount: {
          $ifNull: [{ $arrayElemAt: ['$invoiceStats.totalQuantity', 0] }, 0],
        },
      },
    },
    // FIX: use $project with explicit 0 only for invoiceStats
    // all other fields are preserved with $$ROOT trick
    {
      $project: {
        invoiceStats: 0,
      },
    },
  ]);

  const paginationOptions = {
    page,
    limit,
    sort,
    lean: true,
    leanWithId: false,
  };

  return Product.aggregatePaginate(aggregate, paginationOptions);
};

export const getProductById = async (id) => {
  const product = await Product.findById(id).lean();
  if (!product) return null;

  const store = await Store.findById(product.store).select('currentFinancialYear').lean();
  const currentFY = store?.currentFinancialYear;

  const financialYearStock = product.financialYearStocks?.find((fy) => fy.financialYear === currentFY) || {
    financialYear: currentFY,
    stock: 0,
    value: 0,
  };
  delete product.financialYearStocks;

  // ✅ NEW: opening batch details for the edit form
  const openingBatch = await ProductBatch.findOne({ store: product.store, product: product._id, isOpening: true })
    .select('batchNo mfgDate expiryDate quantity')
    .lean();

  return { ...product, financialYearStock, openingBatch };
};

export const updateProductById = async (id, data, session = null) => {
  const { openingStock, value, barcode, batchNo, mfgDate, expiryDate, barcodeGenerated, ...updateData } = data;

  const product = await Product.findById(id).session(session);
  if (!product) return null;

  const store = await Store.findById(product.store).session(session);
  if (!store) throw new Error('Store not found');

  const currentFY = store.currentFinancialYear;
  if (!currentFY) throw new Error('Current financial year not found');

  const barcodeOn = !!store.settings?.batchTracking;
  const batchOn = barcodeOn || !!store.settings?.batchNumberTracking;

  const fyIndex = product.financialYearStocks.findIndex((fy) => fy.financialYear === currentFY);
  const previousOpeningStock = fyIndex > -1 ? Number(product.financialYearStocks[fyIndex].stock) || 0 : 0;
  const previousValue = fyIndex > -1 ? Number(product.financialYearStocks[fyIndex].value) || 0 : 0;

  const isStockUpdate = openingStock !== undefined || value !== undefined;
  const newOpeningStock = openingStock !== undefined ? Number(openingStock) || 0 : previousOpeningStock;
  const newValue = value !== undefined ? Number(value) || 0 : previousValue;
  const diff = isStockUpdate ? newOpeningStock - previousOpeningStock : 0;

  if (isStockUpdate && newOpeningStock === 0 && newValue !== 0) {
    throw new Error('Opening stock quantity cannot be 0 while opening stock value is greater than 0');
  }

  let newBarcodeAsBatch = false;

  try {
    // primary barcode বদল (শুধু Barcode mode)
    const code = String(barcode || '').trim();
    if (barcodeOn && code && product.barcodes?.[0] !== code) {
      await assertBarcodesFree(store._id, [code], product._id, session);
      product.barcodes = [code, ...(product.barcodes || []).slice(1).filter((b) => b !== code)];
      newBarcodeAsBatch = Boolean(barcodeGenerated);
    }

    // ✅ Manual batch no (type / generate). Fallback: generated barcode
    const typedBatchNo = String(batchNo || '').trim();
    const finalBatchNo = typedBatchNo || (newBarcodeAsBatch ? code : '');
    if (batchOn) assertBatchNoFormat(finalBatchNo, product.name);

    // Opening stock barano hocche, kintu opening batch nei ar batch no-o deya nei → error (save er AGE)
    if (batchOn && diff > 0 && !finalBatchNo) {
      const hasOpening = await ProductBatch.exists({
        store: store._id,
        product: product._id,
        isOpening: true,
      }).session(session);
      if (!hasOpening) throw batchNoRequired(product.name);
    }

    if (isStockUpdate) {
      product.currentStock = (Number(product.currentStock) || 0) + diff;
      if (fyIndex > -1) {
        product.financialYearStocks[fyIndex].stock = newOpeningStock;
        product.financialYearStocks[fyIndex].value = newValue;
      } else {
        product.financialYearStocks.push({ financialYear: currentFY, stock: newOpeningStock, value: newValue });
      }
    }

    Object.assign(product, updateData);
    const saved = await product.save({ session });

    if (isStockUpdate) {
      await StockTransaction.deleteMany(
        { product: saved._id, transactionType: StockTransactionType.OPENINGSTOCK },
        { session }
      );
      const safeTotalAmount = Number((newValue * Math.abs(newOpeningStock)).toFixed(2));
      const stockTransaction = new StockTransaction({
        product: saved._id,
        store: product.store,
        date: product.createdAt,
        transactionType: StockTransactionType.OPENINGSTOCK,
        quantity: newOpeningStock,
        direction: 'IN',
        rate: newValue,
        totalAmount: safeTotalAmount,
      });
      await stockTransaction.save({ session });
    }

    // Opening batch sync। Opening stock না থাকলে upsertOpeningBatch নিজেই কিছু বানায় না
    if (batchOn && (diff !== 0 || finalBatchNo || mfgDate !== undefined || expiryDate !== undefined)) {
      assertValidDates(mfgDate, expiryDate, saved.name);
      await upsertOpeningBatch(
        {
          store: store._id,
          product: saved._id,
          batchNo: finalBatchNo || undefined,
          mfgDate,
          expiryDate,
          quantityDelta: diff,
          rate: newOpeningStock ? newValue / newOpeningStock : 0,
        },
        session
      );
    }

    return saved;
  } catch (error) {
    handleDuplicateKeyError(error, Product);
    throw error;
  }
};

export const deleteProductById = async (id) => {
  return Product.findByIdAndDelete(id);
};

export const findOrCreateProduct = async (store, data, session = null) => {
  // ✅ If product ID already provided, just use it — never update it
  if (data._id) return data._id;

  // ✅ If product exists by name, return its ID — never update it
  const existingProduct = await Product.exists({ name: data.name, store }).session(session);
  if (existingProduct) return existingProduct._id;

  // ✅ No product found — return null instead of creating one
  // The invoice item already has all the data it needs (name, price, gstRate etc.)
  return null;
};

export const getAllProductsWithSales = async (storeId, startDate, endDate, search = '') => {
  const start = startDate instanceof Date ? startDate : null;
  const end = endDate instanceof Date ? endDate : null;

  if (end) {
    end.setHours(23, 59, 59, 999);
  }

  return Product.aggregate([
    {
      $match: {
        store: new mongoose.Types.ObjectId(storeId),
        name: { $regex: search, $options: 'i' },
      },
    },

    {
      $lookup: {
        from: 'invoices',
        let: { productId: '$_id' },

        pipeline: [
          { $unwind: '$items' },

          {
            $match: {
              $expr: {
                $eq: ['$items.product', '$$productId'],
              },
            },
          },

          {
            $match: {
              store: new mongoose.Types.ObjectId(storeId),
              status: 'active',
              ...(start && end
                ? { invoiceDate: { $gte: start, $lte: end } }
                : start
                  ? { invoiceDate: { $gte: start } }
                  : end
                    ? { invoiceDate: { $lte: end } }
                    : {}),
            },
          },

          {
            $group: {
              _id: null,
              totalQuantity: { $sum: '$items.quantity' },
              totalRevenue: {
                $sum: {
                  $multiply: ['$items.quantity', '$items.sellingPrice'],
                },
              },
            },
          },
        ],

        as: 'salesData',
      },
    },

    {
      $project: {
        name: 1,
        sku: 1,
        hsn: 1,
        unit: 1,
        sellingPrice: 1,
        totalSold: {
          $ifNull: [{ $arrayElemAt: ['$salesData.totalQuantity', 0] }, 0],
        },
        totalRevenue: {
          $ifNull: [{ $arrayElemAt: ['$salesData.totalRevenue', 0] }, 0],
        },
      },
    },

    {
      $match: {
        totalSold: { $gt: 0 },
      },
    },

    {
      $sort: {
        totalRevenue: -1,
      },
    },
  ]);
};

const adjustProductStockForSale = async (data, session = null) => {
  const {
    productId,
    date = new Date(),
    transactionType = StockTransactionType.SALE,

    quantity,
    rate = 0,

    saleId = null,
    purchaseId = null,

    remarks = '',
  } = data;

  // ==========================
  // FIND PRODUCT
  // ==========================
  const product = await Product.findById(productId).session(session);

  if (!product) {
    throw new ApiError(404, `Product not found: ${productId}`);
  }

  // ==========================
  // SAFE NUMERIC PARSING
  // ==========================
  const safeRate = Number(rate ?? 0);
  const safeQuantity = Number(quantity ?? 0);
  const safeTotalAmount = Number((safeRate * Math.abs(safeQuantity)).toFixed(2));

  if (isNaN(safeQuantity) || isNaN(safeRate) || isNaN(safeTotalAmount)) {
    throw new Error(`Invalid numeric values for product ${productId}`);
  }

  // ==========================
  // ATOMIC STOCK UPDATE
  // negative quantity = OUT (sale e stock kome)
  // ==========================
  const mustCheckStock = safeQuantity < 0 && (await isStockManagementOn(product.store, session));

  const filter = { _id: product._id };
  if (mustCheckStock) {
    filter.currentStock = { $gte: Math.abs(safeQuantity) };
  }

  const updatedProduct = await Product.findOneAndUpdate(
    filter,
    { $inc: { currentStock: safeQuantity } },
    { new: true, session }
  );

  if (!updatedProduct) {
    throw new ApiError(400, 'Insufficient stock', [
      {
        source: 'body',
        field: 'items',
        message: `Insufficient stock for ${product.name}. Available: ${Number(product.currentStock || 0)}, Required: ${Math.abs(safeQuantity)}, Available: ${Math.max(Number(product.currentStock || 0), 0)}, Available: ${Math.max(Number(product.currentStock || 0), 0)}`,
      },
    ]);
  }

  // ==========================
  // CREATE STOCK TRANSACTION
  // ==========================
  const stockTransaction = new StockTransaction({
    product: productId,
    store: product.store,
    date,
    transactionType,
    quantity: Math.abs(safeQuantity),
    direction: safeQuantity >= 0 ? 'IN' : 'OUT',
    rate: safeRate,
    totalAmount: safeTotalAmount,
    saleId,
    purchaseId,
    remarks,
  });

  return stockTransaction.save({ session });
};

export { adjustProductStockForSale };

export const reverseStockAfterPurchaseDelete = async (purchase, session = null) => {
  const { items = [], date, _id: purchaseId } = purchase;

  if (!items.length) return;

  // ✅ Delete old stock transactions tied to this purchase
  await StockTransaction.deleteMany({ purchaseId }, { session });

  // ✅ Reverse each item by applying negative quantity
  for (const item of items) {
    await adjustProductStock(
      {
        productId: item.product,
        date: date || new Date(),
        transactionType: StockTransactionType.PURCHASE_REVERSE,
        quantity: -item.quantity, // negative to subtract stock
        rate: item.rate,
        batchId: item.batch,
        purchaseId,
        purchasePrice: item.rate,
        remarks: `Purchase reversed for ${item.quantity} units`,
        salePrice: item.sellingPrice,
        sellingDiscount: item.sellingDiscount,
      },
      session
    );
  }
};

export const adjustProductStock = async (data, session = null) => {
  const {
    productId,
    date = new Date(),
    transactionType,

    quantity,
    rate = 0,

    batchId = null,
    purchaseId = null,
    saleId = null,

    purchasePrice,

    purchaseDiscount,
    purchaseDiscountType,
    purchaseDiscountPercentage,
    mrp,

    remarks = '',

    hsn,
    isPurchaseTaxInclusive,
    gstRate,

    // true dile stock minus check skip hobe (special case er jonno)
    skipStockCheck = false,
  } = data;

  const qty = Number(quantity);
  if (!Number.isFinite(qty)) {
    throw new ApiError(400, 'Invalid quantity');
  }

  // ==========================
  // FIND PRODUCT
  // ==========================
  const product = await Product.findById(productId).session(session);

  if (!product) {
    throw new ApiError(404, 'Product not found');
  }

  // ==========================
  // PURCHASE-SIDE PRODUCT INFO ONLY
  // Sale-side fields kokhono touch kora hobe na.
  // ==========================
  const setFields = {};

  if (purchasePrice !== undefined) setFields.costPrice = purchasePrice;
  if (mrp !== undefined) setFields.mrp = mrp;
  if (purchaseDiscount !== undefined) setFields.purchaseDiscount = purchaseDiscount;
  if (purchaseDiscountType !== undefined) setFields.purchaseDiscountType = purchaseDiscountType;
  if (purchaseDiscountPercentage !== undefined) setFields.purchaseDiscountPercentage = purchaseDiscountPercentage;
  if (hsn) setFields.hsn = hsn;
  if (isPurchaseTaxInclusive !== undefined) setFields.isPurchaseTaxInclusive = isPurchaseTaxInclusive;
  if (gstRate !== undefined) setFields.purchaseGstRate = gstRate;

  // ==========================
  // ATOMIC STOCK UPDATE
  // OUT + stockManagement ON hole currentStock >= required condition thakbe
  // ==========================
  const mustCheckStock = qty < 0 && !skipStockCheck && (await isStockManagementOn(product.store, session));

  const filter = { _id: product._id };
  if (mustCheckStock) {
    filter.currentStock = { $gte: Math.abs(qty) };
  }

  const update = { $inc: { currentStock: qty } };
  if (Object.keys(setFields).length) {
    update.$set = setFields;
  }

  const updatedProduct = await Product.findOneAndUpdate(filter, update, {
    new: true,
    session,
    runValidators: true,
  });

  if (!updatedProduct) {
    throw new ApiError(400, 'Insufficient stock', [
      {
        source: 'body',
        field: 'quantity',
        message: `Insufficient stock for ${product.name}. Available: ${Number(product.currentStock || 0)}, Required: ${Math.abs(qty)}`,
      },
    ]);
  }

  // ✅ Batch tracking ON হলে batch-wise stock adjust
  let finalBatchId = batchId;
  if (data.adjustBatch && (await isBatchTrackingOn(product.store, session))) {
    try {
      if (qty > 0 && data.newBatch) {
        // Add Stock → নতুন batch
        const nb = await addStockToNewBatch(
          {
            store: product.store,
            product: productId,
            batchNo: data.batchNo,
            barcode: data.barcode,
            barcodeGenerated: data.barcodeGenerated,
            mfgDate: data.mfgDate,
            expiryDate: data.expiryDate,
            quantity: qty,
            rate: Number(rate) || Number(product.costPrice) || 0,
          },
          session
        );
        finalBatchId = nb._id;
      } else if (batchId) {
        // আগের batch-এ add বা reduce
        await adjustBatchQuantity({ store: product.store, product: productId, batchId, delta: qty }, session);
      } else {
        throw new ApiError(400, 'Batch required', [
          { source: 'body', field: 'batchId', message: 'Please select a batch for this stock adjustment' },
        ]);
      }
    } catch (err) {
      // session ছাড়া চললে product stock আগেই বদলে গেছে → ফেরত দাও
      if (!session) {
        await Product.updateOne({ _id: product._id }, { $inc: { currentStock: -qty } });
      }
      throw err;
    }
  }

  // ==========================
  // CREATE STOCK TRANSACTION
  // ==========================
  const stockTransaction = new StockTransaction({
    product: productId,
    store: product.store,
    batch: finalBatchId,
    date,
    transactionType: transactionType || 'MANUAL',
    quantity: Math.abs(qty),
    direction: qty >= 0 ? 'IN' : 'OUT',
    rate,
    purchaseId,
    saleId,
    totalAmount: rate * Math.abs(qty),
    remarks,
  });

  return await stockTransaction.save({ session });
};

export const forRemoveadjustProductStock = async (data, session = null) => {
  const {
    productId,
    date = new Date(),
    transactionType,

    quantity,
    rate = 0,

    batchId = null,
    purchaseId = null,
    saleId = null,

    purchasePrice,

    purchaseDiscount,
    purchaseDiscountType,
    purchaseDiscountPercentage,

    remarks = '',

    hsn,
    isPurchaseTaxInclusive,
    gstRate,
  } = data;

  // ==========================
  // FIND PRODUCT
  // ==========================
  const product = await Product.findById(productId).session(session);

  if (!product) {
    throw new Error('Product not found');
  }

  // ==========================
  // UPDATE CURRENT STOCK
  // ==========================
  if (quantity < 0 && product.currentStock <= 0) {
    return null;
  }

  product.currentStock += quantity;

  // ==========================
  // UPDATE PURCHASE-SIDE PRODUCT INFO ONLY
  // ==========================
  if (purchasePrice !== undefined) {
    product.costPrice = purchasePrice;
  }

  if (purchaseDiscount !== undefined) {
    product.purchaseDiscount = purchaseDiscount;
  }

  if (purchaseDiscountType !== undefined) {
    product.purchaseDiscountType = purchaseDiscountType;
  }

  if (purchaseDiscountPercentage !== undefined) {
    product.purchaseDiscountPercentage = purchaseDiscountPercentage;
  }

  if (hsn) {
    product.hsn = hsn;
  }

  if (isPurchaseTaxInclusive !== undefined) {
    product.isPurchaseTaxInclusive = isPurchaseTaxInclusive;
  }

  if (gstRate !== undefined) {
    product.purchaseGstRate = gstRate;
  }

  // ==========================
  // SAVE PRODUCT
  // ==========================
  await product.save({ session });

  // ==========================
  // CREATE STOCK TRANSACTION
  // ==========================
  const stockTransaction = new StockTransaction({
    product: productId,
    store: product.store,
    batch: batchId,
    date,
    transactionType: transactionType || 'MANUAL',
    quantity: Math.abs(quantity),
    direction: quantity >= 0 ? 'IN' : 'OUT',
    rate,
    purchaseId,
    saleId,
    totalAmount: rate * Math.abs(quantity),
    remarks,
  });

  return await stockTransaction.save({ session });
};

export const getStockTransactionsByProduct = async (productId, filters = {}, options = {}) => {
  const { page = 1, limit = 20, sortBy = 'createdAt', order = 'desc' } = options;

  const sort = {
    [sortBy]: order === 'desc' ? -1 : 1,
  };

  const { startDate, endDate } = filters;

  const query = {
    store: filters.store,
    product: new mongoose.Types.ObjectId(productId),
  };

  // date filter only if exists
  if (startDate || endDate) {
    query.date = {};

    if (startDate) {
      const start = new Date(startDate);
      start.setHours(0, 0, 0, 0);
      query.date.$gte = start;
    }

    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      query.date.$lte = end;
    }
  }

  console.log(query);

  const aggregate = StockTransaction.aggregate([
    {
      $match: query,
    },
  ]);

  const paginationOptions = {
    page,
    limit,
    sort,
    lean: true,
    leanWithId: false,
  };

  return StockTransaction.aggregatePaginate(aggregate, paginationOptions);
};

export const updateStockAfterPurchase = async (purchase, session = null) => {
  const { items = [], date } = purchase;
  if (!items.length) return;

  for (const item of items) {
    await adjustProductStock(
      {
        productId: item.product,
        date: date || new Date(),
        transactionType: StockTransactionType.PURCHASE,
        quantity: item.quantity,
        rate: item.rate,
        mrp: item.mrp,
        batchId: item.batch,
        purchaseId: purchase._id,
        purchasePrice: item.rate,
        remarks: `Purchase added for ${item.quantity} units`,
        purchaseDiscount: item.purchaseDiscount,
        purchaseDiscountType: item.purchaseDiscountType,
        purchaseDiscountPercentage: item.purchaseDiscountPercentage,
        isPurchaseTaxInclusive: item.isPurchaseTaxInclusive,
        hsn: item.hsn,
        gstRate: item.gstRate, // purchase GST, product e purchaseGstRate hishebe jabe
      },
      session
    );
  }
};

export const onlyupdateStockAfterPurchase = async (purchase, session = null) => {
  const { items = [], date } = purchase;
  if (!items.length) return;

  console.log('-items-->', JSON.stringify(items));

  for (const item of items) {
    await adjustProductStock(
      {
        productId: item.product,
        date: date || new Date(),
        transactionType: StockTransactionType.PURCHASE,
        quantity: item.quantity,
        rate: item.rate,
        batchId: item.batch,
        purchaseId: purchase._id,
        purchasePrice: item.rate,
        remarks: `Purchase added for ${item.quantity} units`,
        salePrice: item.sellingPrice,
        sellingDiscount: item.sellingDiscount,
      },
      session
    );
  }
};

export const reverseStockAfterSale = async (sale, session = null) => {
  const { items = [], date, _id: saleId } = sale;
  if (!items.length) return;

  console.log('reverse sale => ', items);

  // ✅ Delete old stock transactions tied to this sale
  await StockTransaction.deleteMany(
    {
      saleId,
      transactionType: StockTransactionType.SALE, // only delete SALE txns, not prior reversals
    },
    { session }
  );

  // ✅ Reverse each item by applying negative quantity
  for (const item of items) {
    await adjustProductStockForSale(
      {
        productId: item.product,
        date: date || new Date(),
        transactionType: StockTransactionType.SALE_REVERSE,
        quantity: item.previousQuantity ?? item.quantity, // 👈 negative to add stock back
        rate: item.rate ?? item.salePrice ?? 0,
        saleId,
        remarks: `Sale reversed for ${item.previousQuantity ?? item.quantity} units`,
      },
      session
    );
  }
};

// export const updateStockAfterSale = async (sale, session = null) => {
//   const { items = [], store } = sale;
//   if (!items.length) return;

//   // ✅ Skip stock update entirely if store has stock management disabled
//   const storeSettings = sale.settings || {};
//   if (!storeSettings.stockManagement) return;

//   for (const item of items) {
//     // ✅ Skip items with no linked product (inline-only items)
//     if (!item.product) continue;

//     await adjustProductStock(
//       {
//         productId: item.product,
//         date: sale.invoiceDate || new Date(),
//         transactionType: StockTransactionType.SALE,
//         quantity: -item.quantity,
//         // ✅ Do NOT pass rate/salePrice/sellingPrice — prevents price update on Product table
//         saleId: sale._id,
//         remarks: `Sale deducted for ${item.quantity} units`,
//       },
//       session
//     );
//   }
// };

export const createupdateStockAfterSale = async (sale, session = null) => {
  const { items = [], store } = sale;
  if (!items.length) return;

  const stockEnabled = sale.storeSettings?.stockManagement ?? true;
  if (!stockEnabled) return;

  console.log('update stock sale ===> ', JSON.stringify(items));

  for (const item of items) {
    // item.product may be a populated Mongoose document, extract _id safely
    const productId = item.product?._id ?? item.product;
    if (!productId) continue;

    const quantity = Number(item.quantity ?? item.qty ?? 0);
    if (!quantity) continue;

    await adjustProductStockForSale(
      {
        productId,
        date: sale.invoiceDate || new Date(),
        transactionType: StockTransactionType.SALE,
        quantity: -quantity, // 👈 negative = OUT (opposite of purchase)
        rate: item.sellingPrice ?? item.rate ?? item.price ?? 0,
        saleId: sale._id,
        purchasePrice: item.costPrice ?? item.purchasePrice,
        salePrice: item.sellingPrice ?? item.rate,
        sellingDiscount: item.sellingDiscount,
        purchaseDiscount: item.purchaseDiscount,
        isTaxInclusive: item.isTaxInclusive,
        isPurchaseTaxInclusive: item.isPurchaseTaxInclusive,
        hsn: item.hsn,
        gstRate: item.gstRate,
        remarks: `Sale deducted for ${quantity} units`,
      },
      session
    );
  }
};

export const updateStockAfterSale = async (sale, session = null) => {
  const { items = [], store } = sale;
  if (!items.length) return;

  const stockEnabled = sale.storeSettings?.stockManagement ?? true;
  if (!stockEnabled) return;

  console.log('update stock sale ===> ', JSON.stringify(items));

  for (const item of items) {
    // item.product may be a populated Mongoose document, extract _id safely
    const productId = item.product?._id ?? item.product;
    if (!productId) continue;

    const quantity = Number(item.quantity ?? item.qty ?? 0);
    if (!quantity) continue;

    console.log('--->', quantity);

    console.log('productId', productId);

    await adjustProductStockForSale(
      {
        productId,
        date: sale.invoiceDate || new Date(),
        transactionType: StockTransactionType.SALE_REVERSE,
        quantity: -quantity, // 👈 negative = OUT (opposite of purchase)
        rate: item.sellingPrice ?? item.rate ?? item.price ?? 0,
        saleId: sale._id,
        purchasePrice: item.costPrice ?? item.purchasePrice,
        salePrice: item.sellingPrice ?? item.rate,
        sellingDiscount: item.sellingDiscount,
        purchaseDiscount: item.purchaseDiscount,
        isTaxInclusive: item.isTaxInclusive,
        isPurchaseTaxInclusive: item.isPurchaseTaxInclusive,
        hsn: item.hsn,
        gstRate: item.gstRate,
        remarks: `Sale deducted for ${quantity} units`,
      },
      session
    );
  }
};

export const carryForwardStockToNextFinancialYear = async (storeId) => {
  const store = await Store.findById(storeId);

  if (!store) {
    throw new ApiError(404, 'Store not found');
  }

  const currentFY = store.currentFinancialYear;

  if (!currentFY) {
    throw new ApiError(400, 'Current financial year not found');
  }

  // Generate next FY
  const [startYear, endYear] = currentFY.split('-').map(Number);

  const nextFY = `${startYear + 1}-${endYear + 1}`;

  // Get all products
  const products = await Product.find({
    store: storeId,
  });

  for (const product of products) {
    const alreadyExists = product.financialYearStocks.some((item) => item.financialYear === nextFY);

    // Skip if already exists
    if (alreadyExists) continue;

    // Add next FY opening stock
    product.financialYearStocks.push({
      financialYear: nextFY,
      stock: product.currentStock,
      value: product.costPrice && product.currentStock ? Number(product.costPrice) * Number(product.currentStock) : 0,
    });

    await product.save();
  }

  // Update store current FY
  store.currentFinancialYear = nextFY;

  await store.save();

  return {
    message: 'Stock carried forward successfully',
    currentFY,
    nextFY,
  };
};

export const getSaleSearchSuggestions = async ({ store, q }) => {
  const storeId = new mongoose.Types.ObjectId(String(store));

  // ✅ No query yet (e.g. input just focused) — show recent customers as defaults
  if (!q || q.trim().length < 2) {
    const recentCustomers = await Invoice.aggregate([
      {
        $match: {
          store: storeId,
          status: { $ne: 'cancelled' },
          customerName: { $nin: [null, ''] },
        },
      },
      { $sort: { invoiceDate: -1 } },
      { $limit: 100 }, // scan recent invoices only
      {
        $group: {
          _id: '$customerName',
          lastDate: { $first: '$invoiceDate' }, // first hit per group = most recent, since already sorted desc
        },
      },
      { $sort: { lastDate: -1 } },
      { $limit: 4 },
    ]);

    return recentCustomers.filter((d) => d._id).map((d) => ({ type: 'customer', label: d._id, value: d._id }));
  }

  const regex = new RegExp(escapeRegex(q), 'i');

  const [result] = await Invoice.aggregate([
    {
      $match: {
        store: storeId,
        status: { $ne: 'cancelled' },
        $or: [{ invoiceNumber: regex }, { customerName: regex }, { customerMobile: regex }],
      },
    },
    { $sort: { invoiceDate: -1 } },
    { $limit: 300 },
    {
      $facet: {
        invoiceNumbers: [{ $match: { invoiceNumber: regex } }, { $group: { _id: '$invoiceNumber' } }, { $limit: 5 }],
        customerNames: [{ $match: { customerName: regex } }, { $group: { _id: '$customerName' } }, { $limit: 5 }],
        customerMobiles: [{ $match: { customerMobile: regex } }, { $group: { _id: '$customerMobile' } }, { $limit: 5 }],
      },
    },
  ]);

  const { invoiceNumbers = [], customerNames = [], customerMobiles = [] } = result || {};

  return [
    ...invoiceNumbers.filter((d) => d._id).map((d) => ({ type: 'invoice', label: d._id, value: d._id })),
    ...customerNames.filter((d) => d._id).map((d) => ({ type: 'customer', label: d._id, value: d._id })),
    ...customerMobiles.filter((d) => d._id).map((d) => ({ type: 'mobile', label: d._id, value: d._id })),
  ];
};
export const getProductSuggestions = async (storeId, search = '') => {
  const query = {
    store: new mongoose.Types.ObjectId(storeId),
    status: 'active',
  };

  // If no search query, return latest 4 products
  if (!search || !search.trim()) {
    return Product.find(query).select('_id name sku currentStock sellingPrice').sort({ createdAt: -1 }).limit(4).lean();
  }

  // Search products by name
  return Product.find({
    ...query,
    name: {
      $regex: search.trim(),
      $options: 'i',
    },
  })
    .select('_id name sku currentStock sellingPrice')
    .sort({ name: 1 })
    .limit(10)
    .lean();
};

const escapeRegex = (str = '') => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const querySalesReport = async (store, filters = {}, options = {}) => {
  const {
    startDate,
    endDate,
    status = '',
    invoiceSearch = '',
    salesmanName = '',
    paymentMethod = '',
    paymentStatus = '',
  } = filters;

  const matchStage = {};

  // ── Sale status ────────────────────────────────────────────────────────
  // All (no filter)  → active + cancelled together
  // Active            → All minus Cancelled  (anything not literally 'cancelled')
  // Cancelled         → only status === 'cancelled'
  if (status === 'cancelled') {
    matchStage.status = 'cancelled';
  } else if (status === 'active') {
    matchStage.status = { $ne: 'cancelled' };
  }
  // else (All / no status param): no filter added at all — every invoice included

  if (store) {
    matchStage.store = new mongoose.Types.ObjectId(String(store));
  }

  if (startDate && endDate) {
    matchStage.invoiceDate = { $gte: startDate, $lte: endDate };
  }

  const VALID_PAYMENT_METHODS = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];
  if (paymentMethod && VALID_PAYMENT_METHODS.includes(paymentMethod)) {
    matchStage.paymentMethod = paymentMethod;
  }

  if (paymentStatus) {
    matchStage.paymentStatus = paymentStatus;
  }

  if (invoiceSearch) {
    const regex = new RegExp(escapeRegex(invoiceSearch), 'i');
    matchStage.$or = [{ invoiceNumber: regex }, { customerName: regex }, { customerMobile: regex }];
  }

  if (salesmanName) {
    const matchedUsers = await User.find({
      store: matchStage.store,
      name: { $regex: escapeRegex(salesmanName), $options: 'i' },
    })
      .select('_id')
      .lean();

    if (matchedUsers.length === 0) return [];
    matchStage.userId = { $in: matchedUsers.map((u) => u._id) };
  }

  const result = await Invoice.aggregate([
    { $match: matchStage },

    // ── MAIN CALCULATION ──────────────────────────────────────────────────
    // ✅ FIX: mirrors the exact same per-item, GST-aware logic used in
    // queryInvoices (discountTotal / taxableValue / gstTotal), so Sale Report
    // numbers always match the Invoice list. Previously this aggregation did
    // nothing but $match + $sort, so taxableValue never existed on the
    // document and always came through as 0 to the frontend.
    {
      $addFields: {
        discountTotal: {
          $round: [
            {
              $sum: {
                $map: {
                  input: '$items',
                  as: 'it',
                  in: {
                    $let: {
                      vars: {
                        qty: { $ifNull: ['$$it.quantity', 0] },
                        disc: { $ifNull: ['$$it.discount', 0] },
                        gstRate: { $ifNull: ['$$it.gstRate', 0] },
                        isIncl: { $ifNull: ['$$it.isTaxInclusive', false] },
                      },
                      in: {
                        $let: {
                          vars: {
                            totalDisc: { $multiply: ['$$disc', '$$qty'] },
                            divisor: {
                              $add: [1, { $divide: ['$$gstRate', 100] }],
                            },
                          },
                          in: {
                            $cond: [
                              // inclusive AND gstRate > 0 → back-calc
                              {
                                $and: [{ $eq: ['$$isIncl', true] }, { $gt: ['$$gstRate', 0] }],
                              },
                              { $divide: ['$$totalDisc', '$$divisor'] },
                              // all other cases → raw
                              '$$totalDisc',
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            2,
          ],
        },

        taxableValue: {
          $round: [
            {
              $sum: {
                $map: {
                  input: '$items',
                  as: 'it',
                  in: {
                    $let: {
                      vars: {
                        qty: { $ifNull: ['$$it.quantity', 0] },
                        price: { $ifNull: ['$$it.sellingPrice', 0] },
                        disc: { $ifNull: ['$$it.discount', 0] },
                        gstRate: { $ifNull: ['$$it.gstRate', 0] },
                        isIncl: { $ifNull: ['$$it.isTaxInclusive', false] },
                      },
                      in: {
                        $let: {
                          vars: {
                            baseAmt: { $multiply: ['$$price', '$$qty'] },
                            totalDisc: { $multiply: ['$$disc', '$$qty'] },
                            divisor: {
                              $add: [1, { $divide: ['$$gstRate', 100] }],
                            },
                          },
                          in: {
                            $cond: [
                              // gstRate = 0 → taxableValue = 0
                              { $eq: ['$$gstRate', 0] },
                              0,
                              {
                                $max: [
                                  0,
                                  {
                                    $cond: [
                                      '$$isIncl',
                                      // inclusive: strip GST from net amount
                                      {
                                        $divide: [{ $subtract: ['$$baseAmt', '$$totalDisc'] }, '$$divisor'],
                                      },
                                      // exclusive: plain subtraction
                                      { $subtract: ['$$baseAmt', '$$totalDisc'] },
                                    ],
                                  },
                                ],
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            2,
          ],
        },

        gstTotal: {
          $round: [
            {
              $sum: {
                $map: {
                  input: '$items',
                  as: 'it',
                  in: {
                    $let: {
                      vars: {
                        qty: { $ifNull: ['$$it.quantity', 0] },
                        price: { $ifNull: ['$$it.sellingPrice', 0] },
                        disc: { $ifNull: ['$$it.discount', 0] },
                        gstRate: { $ifNull: ['$$it.gstRate', 0] },
                        isIncl: { $ifNull: ['$$it.isTaxInclusive', false] },
                      },
                      in: {
                        $cond: [
                          // gstRate = 0 → no GST
                          { $eq: ['$$gstRate', 0] },
                          0,
                          {
                            $let: {
                              vars: {
                                baseAmt: { $multiply: ['$$price', '$$qty'] },
                                totalDisc: { $multiply: ['$$disc', '$$qty'] },
                                divisor: {
                                  $add: [1, { $divide: ['$$gstRate', 100] }],
                                },
                              },
                              in: {
                                $let: {
                                  vars: {
                                    itemTaxable: {
                                      $max: [
                                        0,
                                        {
                                          $cond: [
                                            '$$isIncl',
                                            {
                                              $divide: [{ $subtract: ['$$baseAmt', '$$totalDisc'] }, '$$divisor'],
                                            },
                                            { $subtract: ['$$baseAmt', '$$totalDisc'] },
                                          ],
                                        },
                                      ],
                                    },
                                  },
                                  in: {
                                    $multiply: ['$$itemTaxable', { $divide: ['$$gstRate', 100] }],
                                  },
                                },
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
            2,
          ],
        },
      },
    },

    // ── CGST / SGST / IGST + totalAmount ─────────────────────────────────
    {
      $addFields: {
        cgstTotal: {
          $round: [
            {
              $cond: [{ $eq: ['$isIgst', true] }, 0, { $divide: ['$gstTotal', 2] }],
            },
            2,
          ],
        },
        sgstTotal: {
          $round: [
            {
              $cond: [{ $eq: ['$isIgst', true] }, 0, { $divide: ['$gstTotal', 2] }],
            },
            2,
          ],
        },
        igstTotal: {
          $round: [
            {
              $cond: [{ $eq: ['$isIgst', true] }, '$gstTotal', 0],
            },
            2,
          ],
        },

        // totalAmount = taxableValue + gstTotal
        totalAmount: {
          $round: [{ $add: ['$taxableValue', '$gstTotal'] }, 2],
        },
      },
    },

    // Hide raw items from response (Sale Report is a summary list)
    {
      $project: { items: 0 },
    },

    { $sort: { invoiceDate: -1 } },
  ]);

  return result;
};

/**
 * Stock management ON thakle, requested quantity gulo available stock er moddhe ache kina check kore.
 * Same product multiple line e thakle quantity jog kore check kore.
 *
 * @param {Object} params
 * @param {ObjectId|string} params.storeId
 * @param {Array} params.items            - [{ product, name, quantity }]
 * @param {Object} params.session         - mongoose session
 * @param {Map}    [params.alreadyReserved] - edit er somoy purono quantity (productId -> qty) ferot dewar jonno
 */

const isStockManagementOn = async (storeId, session = null) => {
  const store = await Store.findById(storeId).select('settings.stockManagement').session(session).lean();
  return !!store?.settings?.stockManagement;
};

/**
 * Stock management ON thakle, requested quantity gulo available stock er moddhe ache kina check kore.
 * Same product multiple line e thakle quantity jog kore check kore.
 *
 * @param {Object} params
 * @param {ObjectId|string} params.storeId
 * @param {Array} params.items            - [{ product, name, quantity }]
 * @param {Object} params.session         - mongoose session
 * @param {Map}    [params.alreadyReserved] - edit er somoy purono quantity (productId -> qty) ferot dewar jonno
 */
export const assertSufficientStock = async ({ storeId, items, session, alreadyReserved = new Map() }) => {
  if (!(await isStockManagementOn(storeId, session))) return; // stock management OFF -> kono check nai

  // Same product multiple line e thakle quantity merge koro
  const requiredMap = new Map();
  for (const item of items) {
    if (!item.product) continue;
    const pid = String(item.product);
    requiredMap.set(pid, (requiredMap.get(pid) || 0) + Number(item.quantity || 0));
  }

  if (!requiredMap.size) return;

  const products = await Product.find({
    _id: { $in: Array.from(requiredMap.keys()) },
    store: storeId,
  })
    .select('name currentStock')
    .session(session);

  const errors = [];

  for (const product of products) {
    const pid = String(product._id);
    const required = requiredMap.get(pid) || 0;
    const available = Number(product.currentStock || 0) + (alreadyReserved.get(pid) || 0);

    if (available - required < 0) {
      errors.push({
        source: 'body',
        field: 'items',
        message: `Insufficient stock for ${product.name}. Available: ${Math.max(available, 0)}, Required: ${required}`,
      });
    }
  }

  if (errors.length) {
    throw new ApiError(400, 'Insufficient stock', errors);
  }
};
