import mongoose from 'mongoose';
import { Purchase } from '../models/purchase.model.js';
import { findOrCreateVendor } from '../services/vendor.service.js';
import { handleDuplicateKeyError } from '../utils/dbErrorHandler.js';
import { updateStockAfterPurchase } from '../services/product.service.js';
import {
  createVendorPayment,
  getVendorPaymentsByPurchase,
  updateVendorPayment,
  cancelAllPaymentsForPurchase,
  splitPurchasePayments,
  assertPurchaseEditable,
} from './vendorPayment.service.js';
import { VendorPayment } from '../models/vendorPayment.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { StockTransaction } from '../models/stockTransaction.model.js';
import { adjustProductStock, forRemoveadjustProductStock } from '../services/product.service.js';
import { StockTransactionType } from '../config/constants.js';
import { User } from '../models/user.model.js';
import { applyBatchesForPurchase, reverseBatchesForPurchase } from './batch.service.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const createPurchase = async (data) => {
  if (!data.items.length) {
    throw new ApiError(400, 'Invalid purchase items!', {
      source: 'body',
      field: 'items',
      message: 'Purchase must have at least one item',
    });
  }

  console.log('data--> form frontend', JSON.stringify(data));

  // ✅ Resolve vendor BEFORE starting transaction (avoids write conflict)
  const vendorId = await findOrCreateVendor(data.store, {
    _id: data.vendor,
    name: data.vendorName,
    mobile: data.vendorMobile,
    address: data.vendorAddress,
    city: data.vendorCity,
    state: data.vendorState,
    country: data.vendorCountry,
    postalCode: data.vendorPostalCode,
    gstNumber: data.vendorGstNumber,
    panNumber: data.vendorPanNumber,
  }); // no session here

  console.log('=> resolved vendorId:', vendorId);

  if (!vendorId) {
    throw new ApiError(400, 'Could not resolve vendor', {
      source: 'body',
      field: 'vendor',
      message: 'Vendor could not be found or created',
    });
  }

  // ✅ Retry wrapper for TransientTransactionError
  const MAX_RETRIES = 3;
  let attempt = 0;

  while (attempt < MAX_RETRIES) {
    const session = await mongoose.startSession();
    try {
      session.startTransaction({
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      });

      const purchasePayload = {
        ...data,
        vendor: vendorId,
        // ✅ remap item fields to match schema exactly
        items: data.items.map((item) => ({
          ...item,
          rate: Number(item.rate ?? item.costPrice ?? 0),
          costPrice: Number(item.costPrice ?? item.rate ?? 0),
          isPurchaseTaxInclusive: Boolean(item.isPurchaseTaxInclusive ?? false),
          isTaxInclusive: Boolean(item.isTaxInclusive ?? false),
          purchaseDiscount: Number(item.purchaseDiscount ?? 0),
          baseRate: Number(item.baseRate ?? 0),
          taxableValue: Number(item.taxableValue ?? 0),
          gstAmount: Number(item.gstAmount ?? 0),
        })),
      };

      const purchase = new Purchase(purchasePayload);
      await purchase.save({ session });

      await updateStockAfterPurchase(purchase, session);
      await applyBatchesForPurchase(purchase, session);
      console.log('parches--->', JSON.stringify(purchase));
      await createVendorPayment(
        {
          store: purchase.store,
          userId: purchase.userId,
          purchase: purchase._id,
          amount: purchase.amountPaid,
          paymentMethod: purchase.paymentMethod,
          note: purchase.paymentNote,
          isInitial: true,
        },
        session
      );

      await session.commitTransaction();
      return purchase;
    } catch (error) {
      await session.abortTransaction();

      // ✅ Retry only on transient transaction errors
      const isTransient = error?.errorLabels?.includes('TransientTransactionError') || error?.code === 112;

      if (isTransient && attempt < MAX_RETRIES - 1) {
        attempt++;
        console.warn(`⚠️ TransientTransactionError, retrying... attempt ${attempt}`);
        await session.endSession();
        await new Promise((res) => setTimeout(res, 50 * attempt)); // backoff
        continue;
      }

      await session.endSession();
      console.error('❌ createPurchase error:', error.message);
      handleDuplicateKeyError(error, Purchase);
      throw error;
    } finally {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      session.endSession().catch(() => {});
    }
  }
};

const getItemStockReport = async () => {
  try {
  } catch (error) {}
};

export const updatePurchase = async (purchaseId, data) => {
  console.log('data-->', JSON.stringify(data));
  if (data.items && !data.items.length) {
    throw new ApiError(400, 'Invalid purchase items!', {
      source: 'body',
      field: 'items',
      message: 'Purchase must have at least one item',
    });
  }

  // ✅ Resolve vendor BEFORE starting transaction (avoids write conflict)
  const vendorId = await findOrCreateVendor(data.store, {
    _id: data.vendor,
    name: data.vendorName,
    mobile: data.vendorMobile,
    address: data.vendorAddress,
    city: data.vendorCity,
    state: data.vendorState,
    country: data.vendorCountry,
    postalCode: data.vendorPostalCode,
    gstNumber: data.vendorGstNumber,
    panNumber: data.vendorPanNumber,
  }); // no session here

  console.log('=> resolved vendorId:', vendorId);

  console.log('=> updatePurchase payload:', JSON.stringify(data));

  if (!vendorId) {
    throw new ApiError(400, 'Could not resolve vendor', {
      source: 'body',
      field: 'vendor',
      message: 'Vendor could not be found or created',
    });
  }

  // ✅ Retry wrapper for TransientTransactionError
  const MAX_RETRIES = 3;
  let attempt = 0;

  while (attempt < MAX_RETRIES) {
    const session = await mongoose.startSession();
    try {
      session.startTransaction({
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      });

      // ✅ Fetch existing purchase inside transaction for snapshot consistency
      const existingPurchase = await Purchase.findOne({
        _id: purchaseId,
        store: data.store,
      }).session(session);

      if (!existingPurchase) {
        throw new ApiError(404, 'Purchase not found!', [
          { source: 'params', field: 'id', message: 'Purchase not found' },
        ]);
      }

      await assertPurchaseEditable(existingPurchase._id, session);

      await reverseBatchesForPurchase(existingPurchase, session);

      const purchasePayload = {
        ...data,
        vendor: vendorId,
      };

      console.log('=> existingPurchase:', JSON.stringify(existingPurchase));

      // Comment out old logic because of bug fixing
      await reverseStockAfterPurchase(data, session);
      // await reverseStockAfterPurchase(existingPurchase, session);

      Object.assign(existingPurchase, purchasePayload);
      await existingPurchase.save({ session });
      await updateStockAfterPurchase(data, session);

      await applyBatchesForPurchase(existingPurchase, session);

      // Object.assign(existingPurchase, purchasePayload);
      // await existingPurchase.save({ session });
      // await updateStockAfterPurchase(
      //   existingPurchase,
      //   session
      // );

      // ✅ Handle partial payment update

      await updateVendorPayment(
        {
          store: existingPurchase.store,
          userId: data.userId,
          purchase: existingPurchase._id,
          amount: existingPurchase.amountPaid,
          paymentMethod: existingPurchase.paymentMethod,
          note: existingPurchase.paymentNote,
        },
        session
      );

      await session.commitTransaction();
      return existingPurchase;
    } catch (error) {
      await session.abortTransaction();

      // ✅ Retry only on transient transaction errors
      const isTransient = error?.errorLabels?.includes('TransientTransactionError') || error?.code === 112;

      if (isTransient && attempt < MAX_RETRIES - 1) {
        attempt++;
        console.warn(`⚠️ TransientTransactionError, retrying... attempt ${attempt}`);
        await session.endSession();
        await new Promise((res) => setTimeout(res, 50 * attempt)); // backoff
        continue;
      }

      await session.endSession();
      console.error('❌ updatePurchase error:', error.message);
      handleDuplicateKeyError(error, Purchase);
      throw error;
    } finally {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      session.endSession().catch(() => {});
    }
  }
};

export const reverseStockAfterPurchase = async (purchase, session = null) => {
  const { items = [], date, _id: purchaseId } = purchase;
  if (!items.length) return;

  console.log('reves => ', items);

  // ✅ Delete old stock transactions tied to this purchase
  await StockTransaction.deleteMany({ purchaseId, transactionType: StockTransactionType.PURCHASE }, { session });

  // ✅ Reverse each item by applying negative quantity
  for (const item of items) {
    await forRemoveadjustProductStock(
      {
        productId: item.product,
        date: date || new Date(),
        transactionType: StockTransactionType.PURCHASE_REVERSE,
        quantity: item.previousQuantity <= item.quantity ? -item.previousQuantity : -item.previousQuantity, // 👈 negative to subtract stock
        rate: item.rate,
        mrp: item.mrp,
        batchId: item.batch,
        purchaseId,
        purchasePrice: item.rate,
        remarks: `Purchase reversed for ${item.quantity} units`,
        salePrice: item.sellingPrice,
        //sellingDiscount: item.sellingDiscount,
        discountPrice: item.discountPrice,
        discountType: item.discountType,
        discountPercentage: item.discountPercentage,
        purchaseDiscount: item.purchaseDiscount,
        purchaseDiscountType: item.purchaseDiscountType,
        purchaseDiscountPercentage: item.purchaseDiscountPercentage,
        isTaxInclusive: item.isTaxInclusive,
        isPurchaseTaxInclusive: item.isPurchaseTaxInclusive,
      },
      session
    );
  }
};

export const reverseStockAfterPurchaseDelete = async (purchase, session = null) => {
  const { items = [], date, _id: purchaseId } = purchase;
  if (!items.length) return;

  console.log('reves => ', items);

  // ✅ Delete old stock transactions tied to this purchase
  await StockTransaction.deleteMany({ purchaseId }, { session });

  // ✅ Reverse each item by applying negative quantity
  for (const item of items) {
    await adjustProductStock(
      {
        productId: item.product,
        date: date || new Date(),
        transactionType: StockTransactionType.PURCHASE_REVERSE,
        quantity: -item.quantity, // 👈 negative to subtract stock
        rate: item.rate,
        mrp: item.mrp,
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

export const getPurchaseById = async (id) => {
  const purchase = await Purchase.findById(id);
  if (!purchase) return null;

  const payments = await getVendorPaymentsByPurchase(id);
  const { activeDues, dueCollectedAmount } = await splitPurchasePayments(id);

  return {
    ...purchase.toObject(),
    payments,
    isEditLocked: activeDues.length > 0,
    dueCollectedAmount,
  };
};

export const queryPurchases = async (filter = {}, options = {}) => {
  const { page = 1, limit = 20, sortBy = 'createdAt', order = 'desc' } = options;
  const sort = { [sortBy]: order === 'desc' ? -1 : 1 };

  const aggregate = Purchase.aggregate([{ $match: filter }, { $project: { items: 0 } }]);
  const paginationOptions = {
    page,
    limit,
    sort,
    lean: true,
    leanWithId: false,
  };
  return Purchase.aggregatePaginate(aggregate, paginationOptions);
};

export const addPaymentToPurchase = async (purchaseId, paymentData) => {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();

    // Update purchase payment status
    const purchase = await Purchase.findById(purchaseId).select('-items').session(session);
    if (!purchase || purchase.paymentStatus === 'paid') {
      throw new ApiError(400, 'Invalid payment!', [
        { source: 'params', field: 'purchaseId', message: 'No due amount found!' },
      ]);
    }

    if (paymentData.amount > purchase.amountDue) {
      throw new ApiError(400, 'Invalid payment amount!', [
        { source: 'body', field: 'amount', message: 'Payment amount exceeds purchase grand total' },
      ]);
    }

    const payment = await createVendorPayment(
      {
        store: purchase.store,
        purchase: purchaseId,
        ...paymentData,
        isInitial: false, // ← due payment
      },
      session
    );

    purchase.amountPaid += paymentData.amount;
    purchase.amountDue -= paymentData.amount;

    // Update payment status
    if (purchase.amountPaid >= Math.round(purchase.grandTotal)) {
      purchase.paymentStatus = 'paid';
    } else {
      purchase.paymentStatus = 'partial';
    }
    const updatedPurchase = await purchase.save(session ? { session } : undefined);
    await session.commitTransaction();
    return { updatedPurchase, payment };
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

export const modifyDueAmount = async (purchaseId, amountPaid, amountDue) => {
  const paymentStatus = amountPaid === 0 ? 'unpaid' : amountDue === 0 ? 'paid' : 'partial';
  return Purchase.findByIdAndUpdate(purchaseId, { amountPaid, amountDue, paymentStatus }, { new: true });
};

export const reversePaymentOnPurchase = async (paymentId, { store, reason, user }) => {
  if (!mongoose.Types.ObjectId.isValid(paymentId)) {
    throw new ApiError(400, 'Invalid payment id!');
  }

  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    // 1) Payment find (store scoped)
    const payment = await VendorPayment.findOne({ _id: paymentId, store }).session(session);

    if (!payment) {
      throw new ApiError(404, 'Payment not found!', [
        { source: 'params', field: 'paymentId', message: 'Payment not found' },
      ]);
    }

    if (payment.status === 'cancelled') {
      throw new ApiError(400, 'This payment is already reversed.');
    }

    const isStaff = user?.role?.name === 'staff';
    if (isStaff && payment.userId && String(payment.userId) !== String(user._id)) {
      throw new ApiError(403, 'You can only reverse payments recorded by you.');
    }

    if (!payment.purchase) {
      throw new ApiError(400, 'This payment is not linked to any purchase.');
    }

    // 2) Purchase find
    const purchase = await Purchase.findOne({ _id: payment.purchase, store }).select('-items').session(session);

    if (!purchase) {
      throw new ApiError(404, 'Purchase not found!');
    }

    if (purchase.status === 'cancelled') {
      throw new ApiError(400, 'Cannot reverse a payment of a cancelled purchase.');
    }

    // 3) Atomic guard: double click / 2 ta request ek sathe ashle matro ekta e jitbe
    const reversed = await VendorPayment.findOneAndUpdate(
      { _id: payment._id, status: { $ne: 'cancelled' } },
      {
        $set: {
          status: 'cancelled',
          cancelReason: reason,
          cancelledBy: user._id,
          cancelledAt: new Date(),
        },
      },
      { new: true, session }
    );

    if (!reversed) {
      throw new ApiError(409, 'This payment was already reversed. Please refresh.');
    }

    // 4) Purchase amounts restore
    const paymentAmount = Number(payment.amount || 0);
    const newAmountPaid = Math.max(0, round2((purchase.amountPaid || 0) - paymentAmount));
    const newAmountDue = Math.max(0, round2((purchase.amountDue || 0) + paymentAmount));

    const newPaymentStatus = newAmountPaid <= 0 ? 'unpaid' : newAmountDue <= 0 ? 'paid' : 'partial';

    const updatedPurchase = await Purchase.findByIdAndUpdate(
      purchase._id,
      {
        $set: {
          amountPaid: newAmountPaid,
          amountDue: newAmountDue,
          paymentStatus: newPaymentStatus,
        },
      },
      { new: true, session }
    ).select('-items');

    await session.commitTransaction();

    return { purchase: updatedPurchase, payment: reversed };
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

// export const deletePurchase = async (purchaseId, storeId) => {
//   const MAX_RETRIES = 3;
//   let attempt = 0;

//   while (attempt < MAX_RETRIES) {
//     const session = await mongoose.startSession();
//     try {
//       session.startTransaction({
//         readConcern: { level: 'snapshot' },
//         writeConcern: { w: 'majority' },
//       });

//       // Fetch inside transaction for snapshot consistency
//       const existingPurchase = await Purchase.findOne({
//         _id: purchaseId,
//         store: storeId,
//       }).session(session);

//       if (!existingPurchase) {
//         throw new ApiError(404, 'Purchase not found!', [
//           { source: 'params', field: 'id', message: 'Purchase not found' },
//         ]);
//       }

//       // Step 1: Reverse stock for every item in this purchase
//       await reverseStockAfterDelete(existingPurchase, session);

//       // Step 2: Reverse vendor payment ledger if any amount was paid
//       await updateVendorPayment(
//         {
//           store: existingPurchase.store,
//           purchase: existingPurchase._id,
//           amount: 0, // zero out the payment
//           paymentMethod: existingPurchase.paymentMethod,
//           note: 'Purchase deleted',
//         },
//         session
//       );

//       // Step 3: Hard delete the purchase document
//       await Purchase.deleteOne({ _id: purchaseId }, { session });

//       await session.commitTransaction();
//       return existingPurchase;
//     } catch (error) {
//       await session.abortTransaction();

//       const isTransient = error?.errorLabels?.includes('TransientTransactionError') || error?.code === 112;

//       if (isTransient && attempt < MAX_RETRIES - 1) {
//         attempt++;
//         console.warn(`⚠️ TransientTransactionError on delete, retrying... attempt ${attempt}`);
//         await session.endSession();
//         await new Promise((res) => setTimeout(res, 50 * attempt));
//         continue;
//       }

//       await session.endSession();
//       console.error('❌ deletePurchase error:', error.message);
//       throw error;
//     } finally {
//       if (session.inTransaction()) {
//         await session.abortTransaction();
//       }
//       session.endSession().catch(() => {});
//     }
//   }
// };

export const changePurchaseInvoiceStatus = async (invoiceId, status) => {
  return Purchase.findByIdAndUpdate(invoiceId, { status }, { new: true });
};

export const cancelAfterPurchaseStock = async (purchaseId) => {
  const MAX_RETRIES = 3;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const session = await mongoose.startSession();
    session.startTransaction({
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    });

    try {
      const existingPurchase = await Purchase.findOne({
        _id: purchaseId,
      }).session(session);

      if (!existingPurchase) {
        throw new Error(`Purchase not found: ${purchaseId}`);
      }

      // Step 1: Reverse stock
      await reverseStockAfterPurchaseDelete(existingPurchase, session); // ✅ fixed name
      await reverseBatchesForPurchase(existingPurchase, session, { strict: false });

      // Step 2: Reverse vendor payment ledger
      await cancelAllPaymentsForPurchase(existingPurchase._id, session, 'Purchase cancelled');

      await session.commitTransaction(); // ✅ was missing entirely
      await session.endSession();

      return existingPurchase;
    } catch (error) {
      // Only abort if transaction is still active
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      await session.endSession(); // ✅ single, safe cleanup

      const isTransient = error?.errorLabels?.includes('TransientTransactionError') || error?.code === 112;

      if (isTransient && attempt < MAX_RETRIES - 1) {
        console.warn(`⚠️ TransientTransactionError on cancel, retrying... attempt ${attempt + 1}`);
        await new Promise((res) => setTimeout(res, 50 * (attempt + 1)));
        continue;
      }

      console.error('❌ cancelAfterPurchaseStock error:', error.message);
      throw error;
    }
  }
};

const escapeRegex = (str = '') => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const queryPurchasesReport = async (filters = {}) => {
  const {
    store,
    startDate,
    endDate,
    status = '',
    invoiceSearch = '', // Invoice Number / Vendor Name / Vendor Mobile
    staffName = '',
    paymentMethod = '',
    paymentStatus = '',
  } = filters;

  const matchStage = {};

  // ── Purchase status ──────────────────────────────────────────────────
  if (status === 'cancelled') {
    matchStage.status = 'cancelled';
  } else if (status === 'active') {
    matchStage.status = { $ne: 'cancelled' };
  }
  // else (All): no status filter

  if (store) {
    matchStage.store = new mongoose.Types.ObjectId(String(store));
  }

  if (startDate && endDate) {
    const start = new Date(startDate);
    start.setHours(0, 0, 0, 0);
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);
    matchStage.date = { $gte: start, $lte: end };
  }

  // ── Payment mode filter — exact match against the schema enum ──────────
  const VALID_PAYMENT_METHODS = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];
  if (paymentMethod && VALID_PAYMENT_METHODS.includes(paymentMethod)) {
    matchStage.paymentMethod = paymentMethod;
  }

  // ── Payment status filter ───────────────────────────────────────────────
  if (paymentStatus) {
    matchStage.paymentStatus = paymentStatus;
  }

  // ── Search by Invoice Number / Vendor Name / Vendor Mobile ──────────────
  if (invoiceSearch) {
    const regex = new RegExp(escapeRegex(invoiceSearch), 'i');
    matchStage.$or = [{ invoiceNumber: regex }, { vendorName: regex }, { vendorMobile: regex }];
  }

  // ── Staff/User wise report (resolve name -> userId(s)) ───────────────────
  if (staffName) {
    const matchedUsers = await User.find({
      store: matchStage.store,
      name: { $regex: escapeRegex(staffName), $options: 'i' },
    })
      .select('_id')
      .lean();

    if (matchedUsers.length === 0) {
      return [];
    }

    matchStage.userId = { $in: matchedUsers.map((u) => u._id) };
  }

  const result = await Purchase.aggregate([
    { $match: matchStage },

    {
      $lookup: {
        from: 'stores',
        localField: 'store',
        foreignField: '_id',
        as: 'storeInfo',
      },
    },
    { $unwind: { path: '$storeInfo', preserveNullAndEmptyArrays: true } },

    {
      $addFields: {
        calcItems: {
          $map: {
            input: '$items',
            as: 'it',
            in: {
              $let: {
                vars: {
                  qty: { $toDouble: { $ifNull: ['$$it.quantity', 0] } },
                  rate: { $toDouble: { $ifNull: ['$$it.rate', 0] } },
                  gstRate: { $toDouble: { $ifNull: ['$$it.gstRate', 0] } },
                  isIncl: {
                    $ifNull: ['$$it.isPurchaseTaxInclusive', { $ifNull: ['$$it.isTaxInclusive', false] }],
                  },
                  discPerUnit: { $toDouble: { $ifNull: ['$$it.purchaseDiscount', 0] } },
                  savedTotal: { $toDouble: { $ifNull: ['$$it.total', 0] } },
                },
                in: {
                  $let: {
                    vars: {
                      divisor: { $add: [1, { $divide: ['$$gstRate', 100] }] },
                    },
                    in: {
                      $let: {
                        vars: {
                          baseRate: {
                            $cond: [
                              { $and: ['$$isIncl', { $gt: ['$$gstRate', 0] }] },
                              { $divide: ['$$rate', '$$divisor'] },
                              '$$rate',
                            ],
                          },
                          discExcl: {
                            $cond: [
                              { $and: ['$$isIncl', { $gt: ['$$gstRate', 0] }] },
                              { $divide: ['$$discPerUnit', '$$divisor'] },
                              '$$discPerUnit',
                            ],
                          },
                          lineDiscount: {
                            $round: [{ $multiply: ['$$discPerUnit', '$$qty'] }, 2],
                          },
                        },
                        in: {
                          $let: {
                            vars: {
                              taxableValue: {
                                $cond: [
                                  { $eq: ['$$gstRate', 0] },
                                  0,
                                  {
                                    $max: [0, { $multiply: [{ $subtract: ['$$baseRate', '$$discExcl'] }, '$$qty'] }],
                                  },
                                ],
                              },
                            },
                            in: {
                              qty: '$$qty',
                              gstRate: '$$gstRate',
                              lineDiscount: '$$lineDiscount',
                              taxableValue: { $round: ['$$taxableValue', 2] },
                              gstAmount: {
                                $round: [{ $multiply: ['$$taxableValue', { $divide: ['$$gstRate', 100] }] }, 2],
                              },
                              itemTotal: {
                                $cond: [{ $gt: ['$$savedTotal', 0] }, { $round: ['$$savedTotal', 2] }, 0],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },

    {
      $addFields: {
        totalItemsQty: { $sum: '$calcItems.qty' },
        discountTotal: { $round: [{ $sum: '$calcItems.lineDiscount' }, 2] },
        taxableValue: { $round: [{ $sum: '$calcItems.taxableValue' }, 2] },
        gstTotal: { $round: [{ $sum: '$calcItems.gstAmount' }, 2] },
        netAmount: {
          $round: [
            {
              $cond: [{ $gt: [{ $ifNull: ['$grandTotal', 0] }, 0] }, '$grandTotal', { $sum: '$calcItems.itemTotal' }],
            },
            2,
          ],
        },
      },
    },

    {
      $addFields: {
        subTotal: { $round: [{ $subtract: ['$netAmount', '$gstTotal'] }, 2] },
      },
    },

    {
      $addFields: {
        cgstTotal: { $round: [{ $cond: [{ $eq: ['$isIgst', true] }, 0, { $divide: ['$gstTotal', 2] }] }, 2] },
        sgstTotal: { $round: [{ $cond: [{ $eq: ['$isIgst', true] }, 0, { $divide: ['$gstTotal', 2] }] }, 2] },
        igstTotal: { $round: [{ $cond: [{ $eq: ['$isIgst', true] }, '$gstTotal', 0] }, 2] },
      },
    },

    { $project: { calcItems: 0, items: 0 } },

    { $sort: { date: -1 } },
  ]);

  return result;
};

export const getSearchSuggestions = async ({ store, q }) => {
  const storeId = new mongoose.Types.ObjectId(String(store));

  // ✅ No query yet (e.g. input just focused) — show recent vendors as defaults
  if (!q || q.trim().length < 2) {
    const recentVendors = await Purchase.aggregate([
      {
        $match: {
          store: storeId,
          status: { $ne: 'cancelled' },
          vendorName: { $nin: [null, ''] },
        },
      },
      { $sort: { date: -1 } },
      { $limit: 100 }, // scan recent purchases only
      {
        $group: {
          _id: '$vendorName',
          lastDate: { $first: '$date' }, // first hit per group = most recent, since already sorted desc
        },
      },
      { $sort: { lastDate: -1 } },
      { $limit: 4 },
    ]);

    return recentVendors.filter((d) => d._id).map((d) => ({ type: 'vendor', label: d._id, value: d._id }));
  }

  const regex = new RegExp(escapeRegex(q), 'i');

  const [result] = await Purchase.aggregate([
    {
      $match: {
        store: storeId,
        status: { $ne: 'cancelled' },
        $or: [{ invoiceNumber: regex }, { vendorName: regex }, { vendorMobile: regex }],
      },
    },
    { $sort: { date: -1 } },
    { $limit: 300 },
    {
      $facet: {
        invoiceNumbers: [{ $match: { invoiceNumber: regex } }, { $group: { _id: '$invoiceNumber' } }, { $limit: 5 }],
        vendorNames: [{ $match: { vendorName: regex } }, { $group: { _id: '$vendorName' } }, { $limit: 5 }],
        vendorMobiles: [{ $match: { vendorMobile: regex } }, { $group: { _id: '$vendorMobile' } }, { $limit: 5 }],
      },
    },
  ]);

  const { invoiceNumbers = [], vendorNames = [], vendorMobiles = [] } = result || {};

  return [
    ...invoiceNumbers.filter((d) => d._id).map((d) => ({ type: 'invoice', label: d._id, value: d._id })),
    ...vendorNames.filter((d) => d._id).map((d) => ({ type: 'vendor', label: d._id, value: d._id })),
    ...vendorMobiles.filter((d) => d._id).map((d) => ({ type: 'mobile', label: d._id, value: d._id })),
  ];
};

export const getVendorWisePurchaseReport = async (filters = {}) => {
  const { store, startDate, endDate } = filters;

  const matchStage = {
    status: {
      $ne: 'cancelled',
    },

    paymentStatus: {
      $in: ['partial', 'unpaid'],
    },
  };

  if (store) {
    matchStage.store = new mongoose.Types.ObjectId(String(store));
  }

  if (startDate && endDate) {
    matchStage.date = {
      $gte: new Date(startDate),
      $lte: new Date(endDate),
    };
  }

  return Purchase.aggregate([
    {
      $match: matchStage,
    },

    // Vendor Details
    {
      $lookup: {
        from: 'vendors',
        localField: 'vendor',
        foreignField: '_id',
        as: 'vendor',
      },
    },

    {
      $unwind: {
        path: '$vendor',
        preserveNullAndEmptyArrays: true,
      },
    },

    // Vendor Wise Group
    {
      $group: {
        _id: '$vendor._id',

        vendorName: {
          $first: '$vendor.name',
        },

        vendorMobile: {
          $first: '$vendor.mobile',
        },

        vendorGstNumber: {
          $first: '$vendor.gstNumber',
        },

        totalPurchaseAmount: {
          $sum: '$grandTotal',
        },

        totalPaidAmount: {
          $sum: '$amountPaid',
        },

        totalDueAmount: {
          $sum: '$amountDue',
        },

        totalInvoices: {
          $sum: 1,
        },

        invoices: {
          $push: {
            purchaseId: '$_id',

            invoiceNo: '$invoiceNumber',

            date: '$date',

            grandTotal: '$grandTotal',

            amountPaid: '$amountPaid',

            amountDue: '$amountDue',

            paymentStatus: '$paymentStatus',

            status: '$status',
          },
        },
      },
    },

    {
      $sort: {
        vendorName: 1,
      },
    },
  ]);
};

// Due paid payment gulor common pipeline (initial payment bad)
const duePaidStages = (storeId, { vendorId = null, userId = null, startDate = null, endDate = null } = {}) => [
  {
    $match: {
      store: storeId,
      amount: { $gt: 0 },
      ...(userId ? { userId } : {}),
      ...(startDate && endDate ? { createdAt: { $gte: startDate, $lte: endDate } } : {}),
    },
  },
  {
    $lookup: {
      from: 'purchases',
      localField: 'purchase',
      foreignField: '_id',
      as: 'pur',
      pipeline: [
        {
          $project: {
            vendor: 1,
            vendorName: 1,
            vendorMobile: 1,
            invoiceNumber: 1,
            grandTotal: 1,
            status: 1,
          },
        },
      ],
    },
  },
  { $unwind: '$pur' },
  {
    $match: {
      'pur.status': { $ne: 'cancelled' },
      'pur.vendor': vendorId || { $ne: null },
    },
  },
  {
    $lookup: {
      from: 'vendorpayments',
      let: { purId: '$pur._id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$purchase', '$$purId'] } } },
        { $sort: { createdAt: 1, _id: 1 } },
        { $limit: 1 },
        { $project: { _id: 1 } },
      ],
      as: 'firstPay',
    },
  },
  {
    $addFields: {
      isInitialPayment: {
        $cond: [
          { $eq: ['$isInitial', true] },
          true,
          {
            $cond: [{ $eq: ['$isInitial', false] }, false, { $eq: [{ $arrayElemAt: ['$firstPay._id', 0] }, '$_id'] }],
          },
        ],
      },
    },
  },
  { $match: { isInitialPayment: false } },
];

export const getDuePaidVendors = async ({
  store,
  page = 1,
  limit = 10,
  search = '',
  userId = null,
  startDate = null,
  endDate = null,
}) => {
  const storeId = new mongoose.Types.ObjectId(String(store));
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(100, Math.max(1, Number(limit) || 10));
  const q = String(search || '')
    .trim()
    .slice(0, 50);
  const regex = q ? new RegExp(escapeRegex(q), 'i') : null;
  const staffId = userId ? new mongoose.Types.ObjectId(String(userId)) : null;

  const [result] = await VendorPayment.aggregate([
    ...duePaidStages(storeId, { userId: staffId, startDate, endDate }),
    {
      $group: {
        _id: '$pur.vendor',
        vendorName: { $first: '$pur.vendorName' },
        vendorMobile: { $first: '$pur.vendorMobile' },
        invoiceNumbers: { $addToSet: '$pur.invoiceNumber' }, // search-er jonno
        totalAmount: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, '$amount', 0] } },
        paymentCount: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        cancelledCount: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
        lastPaymentAt: { $max: '$createdAt' },
      },
    },
    {
      $lookup: {
        from: 'vendors',
        localField: '_id',
        foreignField: '_id',
        as: 'v',
      },
    },
    { $unwind: { path: '$v', preserveNullAndEmptyArrays: true } },
    {
      $addFields: {
        name: { $ifNull: ['$v.name', '$vendorName'] },
        mobile: { $ifNull: ['$v.mobile', '$vendorMobile'] },
        gstNumber: '$v.gstNumber',
        address: '$v.address',
        state: '$v.state',
        country: '$v.country',
        totalAmount: { $round: ['$totalAmount', 2] },
      },
    },
    { $project: { v: 0, vendorName: 0, vendorMobile: 0 } },
    ...(regex ? [{ $match: { $or: [{ name: regex }, { mobile: regex }, { invoiceNumbers: regex }] } }] : []),
    { $project: { invoiceNumbers: 0 } },
    { $sort: { lastPaymentAt: -1 } },
    {
      $facet: {
        docs: [{ $skip: (p - 1) * l }, { $limit: l }],
        meta: [{ $count: 'total' }],
      },
    },
  ]);

  const totalDocs = result?.meta?.[0]?.total || 0;

  return {
    docs: result?.docs || [],
    totalDocs,
    page: p,
    limit: l,
    totalPages: Math.max(1, Math.ceil(totalDocs / l)),
  };
};

/**
 * Ekta vendor er sob due paid payment (cancelled soho).
 */
export const getDuePaidVendorDetails = async ({ store, vendorId, userId = null }) => {
  if (!mongoose.Types.ObjectId.isValid(vendorId)) {
    throw new ApiError(400, 'Invalid vendor id!');
  }

  const storeId = new mongoose.Types.ObjectId(String(store));
  const vId = new mongoose.Types.ObjectId(String(vendorId));
  const staffId = userId ? new mongoose.Types.ObjectId(String(userId)) : null;

  const transactions = await VendorPayment.aggregate([
    ...duePaidStages(storeId, { vendorId: vId, userId: staffId }),
    { $sort: { createdAt: -1 } },
    {
      $project: {
        amount: 1,
        paymentMethod: 1,
        note: 1,
        status: 1,
        createdAt: 1,
        cancelReason: 1,
        cancelledAt: 1,
        refId: '$pur._id',
        refNumber: '$pur.invoiceNumber',
        refTotal: '$pur.grandTotal',
        partyName: '$pur.vendorName',
        partyMobile: '$pur.vendorMobile',
      },
    },
  ]);

  if (!transactions.length) {
    throw new ApiError(404, 'No due paid found for this vendor!');
  }

  const vendorDoc = await mongoose
    .model('Vendor')
    .findOne({ _id: vId })
    .select('name mobile address city state gstNumber')
    .lean();

  const party = vendorDoc || {
    _id: vId,
    name: transactions[0].partyName,
    mobile: transactions[0].partyMobile,
  };

  const completed = transactions.filter((t) => t.status === 'completed');
  const summary = {
    totalAmount: round2(completed.reduce((s, t) => s + Number(t.amount || 0), 0)),
    paymentCount: completed.length,
    cancelledCount: transactions.filter((t) => t.status === 'cancelled').length,
  };

  return { party, summary, transactions };
};

/**
 * Cancelled Purchase Report: cancel kora sob purchase, vendor + item details soho.
 * Cancel-er date hishebe updatedAt use kora hoyeche.
 */
export const getCancelledPurchaseReport = async ({ store, startDate, endDate }) => {
  const match = {
    store: new mongoose.Types.ObjectId(String(store)),
    status: 'cancelled',
  };

  if (startDate && endDate) match.updatedAt = { $gte: startDate, $lte: endDate };

  return Purchase.aggregate([
    { $match: match },
    { $sort: { updatedAt: -1 } },
    {
      $lookup: {
        from: 'users',
        localField: 'userId',
        foreignField: '_id',
        as: 'user',
        pipeline: [{ $project: { name: 1 } }],
      },
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        refNumber: '$invoiceNumber',
        date: '$date',
        cancelledAt: '$updatedAt',
        partyName: { $ifNull: ['$vendorName', 'Unknown Vendor'] },
        partyMobile: { $ifNull: ['$vendorMobile', ''] },
        partyGst: { $ifNull: ['$vendorGstNumber', ''] },
        grandTotal: 1,
        amountPaid: 1,
        amountDue: 1,
        paymentStatus: 1,
        paymentMethod: 1,
        createdBy: { $ifNull: ['$user.name', '-'] },
        items: {
          $map: {
            input: { $ifNull: ['$items', []] },
            as: 'it',
            in: {
              name: '$$it.name',
              quantity: '$$it.quantity',
              rate: '$$it.rate',
              gstRate: '$$it.gstRate',
              total: '$$it.total',
            },
          },
        },
      },
    },
  ]);
};
