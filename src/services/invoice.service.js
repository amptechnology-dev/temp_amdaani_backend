import { Invoice } from '../models/invoice.model.js';
import { findOrCreateProduct } from '../services/product.service.js';
import { findOrCreateCustomer } from '../services/customer.service.js';
import { ApiError } from '../utils/responseHandler.js';
import mongoose from 'mongoose';
import { handleDuplicateKeyError } from '../utils/dbErrorHandler.js';
import { createTransaction, getTransactionsByInvoice, splitInvoicePayments } from './transaction.service.js';
import {
  updateStockAfterSale,
  reverseStockAfterSale,
  createupdateStockAfterSale,
  assertSufficientStock,
} from './product.service.js';
import { Product } from '../models/product.model.js';
import { Purchase } from '../models/purchase.model.js';
import { StockTransaction } from '../models/stockTransaction.model.js';
import { Expense } from '../models/expense.model.js';
import { Store } from '../models/store.model.js';
import { json } from 'express';
import { Transaction } from '../models/transaction.model.js';
import {
  allocateBatchesForSale,
  restoreBatchesForSale,
  isBatchTrackingOn,
  assignFefoBatches,
} from './batch.service.js';
const AUTO_BILL_SOURCES = ['voice', 'image'];
import { assertNoReturns, getReturnGstRows, deductReturnedItems } from './return.service.js';

export const createInvoice = async (data) => {
  const { items = [] } = data;
  if (!items.length) {
    throw new ApiError(400, 'Invalid invoice items!', {
      source: 'body',
      field: 'items',
      message: 'Invoice must have at least one item',
    });
  }

  const store = await Store.findById(data.store);
  if (!store) {
    throw new ApiError(404, 'Store not found!', { source: 'body', field: 'store', message: 'Store data not found' });
  }

  const batchOn = !!(store.settings?.batchTracking || store.settings?.batchNumberTracking);
  const wantsNegative = data.allowNegativeStock === true || data.allowNegativeStock === 'true';
  const allowNegativeStock = wantsNegative && !batchOn;

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    let invoiceItems = [];
    for (const item of items) {
      const productId = await findOrCreateProduct(data.store, item, session);

      if (productId) {
        const product = await Product.findById(productId).session(session);
        if (!product) throw new ApiError(404, `Product not found: ${item.name}`);
      }
      invoiceItems.push({ ...item, ...(productId ? { product: productId } : {}) });
    }

    // Batch user er voice/image bill: stock na thakle ekhanei block
    if (batchOn && AUTO_BILL_SOURCES.includes(data.billingSource)) {
      invoiceItems = await assignFefoBatches({ storeId: data.store, items: invoiceItems }, session);
    }

    if (!allowNegativeStock) {
      await assertSufficientStock({ storeId: data.store, items: invoiceItems, session });
    }

    const customerId = await findOrCreateCustomer(
      data.store,
      {
        _id: data.customer,
        name: data.customerName,
        mobile: data.customerMobile,
        address: data.customerAddress,
        deliveryAddress: data.deliveryAddress,
        city: data.customerCity,
        state: data.customerState,
        country: data.customerCountry,
        postalCode: data.customerPostalCode,
        gstNumber: data.customerGstNumber,
      },
      session
    );

    const { allowNegativeStock: _a, billingSource: _b, ...invoiceData } = data;

    const invoice = new Invoice({
      ...invoiceData,
      items: invoiceItems,
      customer: customerId,
      userId: data.userId,
      deliveryAddress: data.deliveryAddress?.trim() || '',

      name: store.name,
      tagline: store.tagline,
      ownershipType: store.ownershipType,
      gstNumber: store.gstNumber,
      panNumber: store.panNumber,
      registrationNo: store.registrationNo,
      contactNo: store.contactNo,
      email: store.email,

      address: {
        street: store.address?.street,
        city: store.address?.city,
        state: store.address?.state,
        country: store.address?.country || 'IN',
        postalCode: store.address?.postalCode,
      },

      bankDetails: {
        bankName: store.bankDetails?.bankName,
        accountNo: store.bankDetails?.accountNo,
        holderName: store.bankDetails?.holderName,
        ifsc: store.bankDetails?.ifsc,
        branch: store.bankDetails?.branch,
        upiId: store.bankDetails?.upiId,
      },

      settings: {
        invoicePrefix: data.settings?.invoicePrefix || store.settings?.invoicePrefix || 'INV',
        invoiceStartNumber: data.settings?.invoiceStartNumber || store.settings?.invoiceStartNumber || 1,
        taxRates: data.settings?.taxRates || store.settings?.taxRates || [],
        invoiceTerms: data.settings?.invoiceTerms || store.settings?.invoiceTerms,
        stockManagement: data.settings?.stockManagement ?? store.settings?.stockManagement ?? false,
        purchaseOrderManagement:
          data.settings?.purchaseOrderManagement ?? store.settings?.purchaseOrderManagement ?? false,
      },

      logoUrl: store.logoUrl,
      signatureUrl: store.signatureUrl,
      isActive: store.isActive,
    });

    await invoice.save({ session });

    await createTransaction(
      {
        store: invoice.store,
        userId: data.userId,
        invoice: invoice._id,
        amount: invoice.amountPaid,
        paymentMethod: invoice.paymentMethod,
        note: invoice.paymentNote,
        isInitial: true,
      },
      session
    );

    await createupdateStockAfterSale(invoice, session, { allowNegativeStock });
    await allocateBatchesForSale(invoice, session);

    await session.commitTransaction();
    return invoice;
  } catch (error) {
    await session.abortTransaction();
    throw handleDuplicateKeyError(error) || error;
  } finally {
    await session.endSession();
  }
};

export const updateInvoice = async (invoiceId, data, user = null) => {
  const { items = [] } = data;

  if (!items.length) {
    throw new ApiError(400, 'Invalid invoice items!', {
      source: 'body',
      field: 'items',
      message: 'Invoice must have at least one item',
    });
  }

  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const invoice = await Invoice.findById(invoiceId).session(session);
    if (!invoice) throw new ApiError(404, 'Invoice not found');

    // Return thakle edit block
    await assertNoReturns(invoice._id, session);

    const allowNegativeStock =
      (data.allowNegativeStock === true || data.allowNegativeStock === 'true') &&
      !(await isBatchTrackingOn(invoice.store, session));

    if (invoice.isLocked) {
      throw new ApiError(400, 'Invoice created from a Proforma Invoice cannot be edited.');
    }

    if (invoice.ewayBill?.status === 'active') {
      throw new ApiError(400, 'This invoice has an active E-way bill and cannot be edited.', [
        { source: 'params', field: 'id', message: 'Cancel the E-way bill first to edit this invoice.' },
      ]);
    }

    // Due payment receive hoye gele edit kora jabe na
    const { initials, activeInitial, activeDues, dueCollectedAmount } = await splitInvoicePayments(
      invoice._id,
      session
    );

    if (activeDues.length > 0) {
      throw new ApiError(400, 'This invoice cannot be edited because a due payment has already been received.', [
        {
          source: 'params',
          field: 'id',
          message: `₹${dueCollectedAmount} due payment already received. Cancel those due payments first to edit this invoice.`,
        },
      ]);
    }

    // Step 1: Build invoice items
    const invoiceItems = [];

    for (const item of items) {
      const productId = await findOrCreateProduct(invoice.store, item, session);

      if (!productId) {
        console.warn(`[updateInvoice] No productId resolved for item: "${item.name}"`);
      }

      invoiceItems.push({ ...item, product: productId ?? item.product ?? null });
    }

    // Stock check
    const alreadyReserved = new Map();
    if (invoice.status !== 'cancelled') {
      for (const oldItem of invoice.items || []) {
        if (!oldItem.product) continue;
        const pid = String(oldItem.product);
        alreadyReserved.set(pid, (alreadyReserved.get(pid) || 0) + Number(oldItem.quantity || 0));
      }
    }

    if (!allowNegativeStock) {
      await assertSufficientStock({ storeId: invoice.store, items: invoiceItems, session, alreadyReserved });
    }

    // Step 2: Update or re-link customer
    const customerId = await findOrCreateCustomer(
      invoice.store,
      {
        _id: data.customer,
        name: data.customerName,
        mobile: data.customerMobile,
        address: data.customerAddress,
        deliveryAddress: data.deliveryAddress,
        city: data.customerCity,
        state: data.customerState,
        country: data.customerCountry,
        postalCode: data.customerPostalCode,
        gstNumber: data.customerGstNumber,
      },
      session
    );

    // Step 3: Reverse old stock
    await reverseStockAfterSale(invoice, session);
    await restoreBatchesForSale(invoice, session);

    // Step 4: Paid / due / status
    const grandTotal = round2(data.grandTotal ?? invoice.grandTotal ?? 0);
    const requestedPaid =
      data.amountPaid !== undefined && data.amountPaid !== null
        ? round2(data.amountPaid)
        : round2(invoice.amountPaid || 0);

    if (requestedPaid < 0) {
      throw new ApiError(400, 'Paid amount cannot be negative.');
    }
    if (requestedPaid > grandTotal + 0.01) {
      throw new ApiError(400, 'Paid amount cannot exceed the grand total.');
    }

    const amountDue = round2(Math.max(grandTotal - requestedPaid, 0));
    const paymentStatus = requestedPaid <= 0 ? 'unpaid' : amountDue <= 0 ? 'paid' : 'partial';

    // Step 5: Update invoice fields
    invoice.set({
      ...data,
      items: invoiceItems,
      customer: customerId,
      amountPaid: requestedPaid,
      amountDue,
      paymentStatus,
      edited: true,
    });
    await invoice.save({ session });

    // Step 6: Initial payment transaction update
    if (activeInitial) {
      const $set = { amount: requestedPaid, isInitial: true };
      if (data.paymentMethod) $set.paymentMethod = data.paymentMethod;
      if (data.paymentNote !== undefined) $set.note = data.paymentNote || '';

      await Transaction.updateOne({ _id: activeInitial._id }, { $set }, { session });
    } else if (requestedPaid > 0 || initials.length === 0) {
      await createTransaction(
        {
          store: invoice.store,
          userId: user?._id || invoice.userId,
          invoice: invoice._id,
          amount: requestedPaid,
          paymentMethod: data.paymentMethod || invoice.paymentMethod,
          note: data.paymentNote || invoice.paymentNote,
          isInitial: true,
        },
        session
      );
    }

    await createupdateStockAfterSale({ ...data, _id: invoice._id, items: invoiceItems }, session, {
      allowNegativeStock,
    });
    await allocateBatchesForSale(invoice, session);

    await session.commitTransaction();
    return invoice;
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw handleDuplicateKeyError(error) || error;
  } finally {
    await session.endSession();
  }
};

export const getInvoiceById = async (id) => {
  const result = await Invoice.aggregate([
    { $match: { _id: new mongoose.Types.ObjectId(id) } },
    {
      $lookup: {
        from: 'customers',
        localField: 'customer',
        foreignField: '_id',
        as: 'customerDetails',
        pipeline: [
          {
            $project: {
              name: 1,
              mobile: 1,
              address: 1,
              deliveryAddress: 1,
              gstNumber: 1,
              city: 1,
              state: 1,
              country: 1,
              postalCode: 1,
            },
          },
        ],
      },
    },
    { $unwind: { path: '$customerDetails', preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: 'products',
        localField: 'items.product',
        foreignField: '_id',
        as: 'productDetails',
        pipeline: [{ $project: { name: 1, hsn: 1, unit: 1, sellingPrice: 1, gstRate: 1 } }],
      },
    },
    {
      $lookup: {
        from: 'transactions',
        localField: '_id',
        foreignField: 'invoice',
        as: 'transactions',
        pipeline: [
          { $sort: { createdAt: -1 } },
          {
            $project: {
              amount: 1,
              paymentMethod: 1,
              note: 1,
              type: 1,
              status: 1,
              cancelReason: 1,
              cancelledAt: 1,
              isInitial: 1,
              createdAt: 1,
            },
          },
        ],
      },
    },
    {
      $project: {
        store: 1,
        invoiceNumber: 1,
        invoiceDate: 1,
        type: 1,
        status: 1,
        edited: 1,
        remarks: 1,
        customer: 1,
        customerName: 1,
        customerMobile: 1,
        customerAddress: 1,
        deliveryAddress: 1,
        customerGstNumber: 1,
        customerCity: 1,
        customerState: 1,
        customerCountry: 1,
        customerPostalCode: 1,
        customerDetails: 1,
        items: 1,
        productDetails: 1,
        subTotal: 1,
        gstTotal: 1,
        isIgst: 1,
        discountTotal: 1,
        roundOff: 1,
        grandTotal: 1,
        returnedAmount: 1,
        refundedAmount: 1,
        paymentStatus: 1,
        amountPaid: 1,
        amountDue: 1,
        paymentMethod: 1,
        paymentNote: 1,
        transactions: 1,
        ewayBill: 1,
        name: 1,
        tagline: 1,
        ownershipType: 1,
        gstNumber: 1,
        panNumber: 1,
        registrationNo: 1,
        contactNo: 1,
        email: 1,
        address: 1,
        bankDetails: 1,
        settings: 1,
        logoUrl: 1,
        signatureUrl: 1,
        isActive: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ]);

  const invoice = result[0];
  if (!invoice) return null;

  const { activeDues, dueCollectedAmount } = await splitInvoicePayments(invoice._id);

  return { ...invoice, isEditLocked: Boolean(invoice.isLocked) || activeDues.length > 0, dueCollectedAmount };
};

export const queryInvoices = async (filter = {}, options = {}) => {
  const { page = 1, limit = 20, sortBy = 'createdAt', order = 'desc' } = options;

  if (filter.userId) {
    filter.userId = new mongoose.Types.ObjectId(String(filter.userId));
  }

  const aggregate = Invoice.aggregate([
    { $match: filter },

    // ── STORE LOOKUP ──────────────────────────────────────────────────────
    {
      $lookup: {
        from: 'stores',
        localField: 'store',
        foreignField: '_id',
        as: 'store',
        pipeline: [
          {
            $project: {
              name: 1,
              type: 1,
              gstNumber: 1,
              contactNo: 1,
              email: 1,
              address: 1,
              logoUrl: 1,
              signatureUrl: 1,
              bankDetails: 1,
              settings: 1,
            },
          },
        ],
      },
    },
    {
      $unwind: {
        path: '$store',
        preserveNullAndEmptyArrays: true,
      },
    },

    // ── MAIN CALCULATION ──────────────────────────────────────────────────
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
        // (only GST items contribute to both fields)
        totalAmount: {
          $round: [{ $add: ['$taxableValue', '$gstTotal'] }, 2],
        },
      },
    },

    // Hide raw items from response
    {
      $project: { items: 0 },
    },

    {
      $sort: {
        [sortBy]: order === 'desc' ? -1 : 1,
      },
    },
  ]);

  return Invoice.aggregatePaginate(aggregate, {
    page: Number(page),
    limit: Number(limit),
    lean: true,
    leanWithId: false,
  });
};

export const getLastInvoice = async (store) => {
  const result = await Invoice.aggregate([
    {
      $match: {
        store: new mongoose.Types.ObjectId(store),
      },
    },
    {
      $sort: { createdAt: -1 },
    },
    {
      $limit: 1,
    },
    {
      $lookup: {
        from: 'customers',
        localField: 'customer',
        foreignField: '_id',
        as: 'customerDetails',
        pipeline: [
          {
            $project: {
              name: 1,
              mobile: 1,
              address: 1,
              gstNumber: 1,
              city: 1,
              state: 1,
              country: 1,
              postalCode: 1,
            },
          },
        ],
      },
    },
    {
      $unwind: {
        path: '$customerDetails',
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $lookup: {
        from: 'products',
        localField: 'items.product',
        foreignField: '_id',
        as: 'productDetails',
        pipeline: [
          {
            $project: {
              name: 1,
              hsn: 1,
              unit: 1,
              sellingPrice: 1,
              gstRate: 1,
            },
          },
        ],
      },
    },
    {
      $project: {
        // ── Invoice core ──────────────────────────────────
        store: 1,
        invoiceNumber: 1,
        invoiceDate: 1,
        type: 1,
        status: 1,
        edited: 1,
        remarks: 1,

        // ── Customer ──────────────────────────────────────
        customer: 1,
        customerName: 1,
        customerMobile: 1,
        customerAddress: 1,
        customerGstNumber: 1,
        customerCity: 1,
        customerState: 1,
        customerCountry: 1,
        customerPostalCode: 1,
        customerDetails: 1,

        // ── Items ─────────────────────────────────────────
        items: 1,
        productDetails: 1,

        // ── Totals ────────────────────────────────────────
        subTotal: 1,
        gstTotal: 1,
        isIgst: 1,
        discountTotal: 1,
        roundOff: 1,
        grandTotal: 1,

        // ── Payment ───────────────────────────────────────
        paymentStatus: 1,
        amountPaid: 1,
        amountDue: 1,
        paymentMethod: 1,
        paymentNote: 1,

        // ── Store snapshot (embedded at invoice creation) ─
        name: 1,
        tagline: 1,
        ownershipType: 1,
        gstNumber: 1,
        panNumber: 1,
        registrationNo: 1,
        contactNo: 1,
        email: 1,
        address: 1,
        bankDetails: 1,
        settings: 1,
        logoUrl: 1,
        signatureUrl: 1,
        isActive: 1,

        // ── Timestamps ────────────────────────────────────
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ]);

  return result[0] || null;
};

export const getProductWiseInvoices = async ({ store, startDate, endDate } = {}) => {
  const query = { status: { $ne: 'cancelled' } };
  if (store) query.store = store;
  if (startDate && endDate) {
    query.invoiceDate = {
      $gte: new Date(new Date(startDate).setHours(0, 0, 0, 0)),
      $lte: new Date(new Date(endDate).setHours(23, 59, 59, 999)),
    };
  }

  const invoices = await Invoice.find(query)
    .select('invoiceNumber invoiceDate grandTotal returnedAmount items')
    .sort({ invoiceDate: 1, invoiceNumber: 1 })
    .lean();
  await deductReturnedItems(invoices);

  return invoices.flatMap((inv) =>
    inv.items
      .filter((i) => i.quantity > 0)
      .map((i) => {
        const taxable = i.gstRate > 0 ? i.total / (1 + i.gstRate / 100) : i.total;
        return {
          _id: inv._id,
          invoiceNumber: inv.invoiceNumber,
          grandTotal: inv.grandTotal - (inv.returnedAmount || 0),
          product: i.name,
          productHsn: i.hsn,
          unit: i.unit,
          price: i.sellingPrice,
          quantity: i.quantity,
          discount: i.discount,
          gstRate: i.gstRate,
          lineTotal: i.total,
          taxableValue: taxable,
          gstAmount: Math.round((i.total - taxable) * 100) / 100,
          date: inv.invoiceDate,
        };
      })
  );
};

// customer-er state (naam ba code) → 2 digit GST state code
const GST_STATE_CODES = {
  jammuandkashmir: '01',
  himachalpradesh: '02',
  punjab: '03',
  chandigarh: '04',
  uttarakhand: '05',
  haryana: '06',
  delhi: '07',
  rajasthan: '08',
  uttarpradesh: '09',
  bihar: '10',
  sikkim: '11',
  arunachalpradesh: '12',
  nagaland: '13',
  manipur: '14',
  mizoram: '15',
  tripura: '16',
  meghalaya: '17',
  assam: '18',
  westbengal: '19',
  jharkhand: '20',
  odisha: '21',
  chhattisgarh: '22',
  madhyapradesh: '23',
  gujarat: '24',
  dadraandnagarhavelianddamananddiu: '26',
  maharashtra: '27',
  karnataka: '29',
  goa: '30',
  lakshadweep: '31',
  kerala: '32',
  tamilnadu: '33',
  puducherry: '34',
  andamanandnicobarislands: '35',
  telangana: '36',
  andhrapradesh: '37',
  ladakh: '38',
};

const toStateCode = (state) => {
  const text = String(state || '').trim();
  const digits = text.match(/^\d{2}/);
  if (digits) return digits[0];
  const key = text
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z]/g, '');
  return GST_STATE_CODES[key] || '';
};

export const getGstSalesReport = async ({ store, startDate, endDate } = {}) => {
  const match = { status: { $ne: 'cancelled' } };
  if (store) match.store = new mongoose.Types.ObjectId(String(store));
  if (startDate && endDate) match.invoiceDate = { $gte: startDate, $lte: endDate };

  const rate = { $ifNull: ['$items.gstRate', 0] };
  const igst = { $eq: ['$isIgst', true] };
  const halfRate = { $divide: [rate, 2] };
  const halfTax = { $round: [{ $divide: ['$lineTax', 2] }, 2] };

  const result = await Invoice.aggregate([
    { $match: match },
    {
      $lookup: {
        from: 'customers',
        localField: 'customer',
        foreignField: '_id',
        as: 'cust',
        pipeline: [{ $project: { state: 1 } }],
      },
    },
    { $unwind: '$items' },
    { $addFields: { lineBase: { $divide: ['$items.total', { $add: [1, { $divide: [rate, 100] }] }] } } },
    { $addFields: { lineTax: { $subtract: ['$items.total', '$lineBase'] } } },
    { $sort: { invoiceDate: 1, invoiceNumber: 1 } },
    {
      $project: {
        invoiceDate: 1,
        invoiceNumber: 1,
        customerName: { $ifNull: ['$customerName', 'Cash Customer'] },
        customerGst: { $ifNull: ['$customerGstNumber', '-'] },
        customerState: { $arrayElemAt: ['$cust.state', 0] },
        item: '$items.name',
        hsn: '$items.hsn',
        unit: '$items.unit',
        quantity: '$items.quantity',
        gstRate: rate,
        isIgst: igst,
        taxableValue: { $round: ['$lineBase', 2] },
        cgstPercent: { $cond: [igst, 0, halfRate] },
        sgstPercent: { $cond: [igst, 0, halfRate] },
        igstPercent: { $cond: [igst, rate, 0] },
        cgstAmount: { $cond: [igst, 0, halfTax] },
        sgstAmount: { $cond: [igst, 0, halfTax] },
        igstAmount: { $cond: [igst, { $round: ['$lineTax', 2] }, 0] },
        invoiceAmount: '$grandTotal',
      },
    },
  ]);

  const returnRows = await getReturnGstRows({ store, type: 'sale', startDate, endDate });
  return [...result, ...returnRows].map(({ customerState, ...row }) => ({
    ...row,
    customerStateCode: toStateCode(customerState),
  }));
};

export const getGstPurchaseReport = async ({ store, startDate, endDate } = {}) => {
  const match = { status: { $ne: 'cancelled' } };
  if (store) match.store = new mongoose.Types.ObjectId(String(store));
  if (startDate || endDate) {
    match.date = {};
    if (startDate) match.date.$gte = new Date(startDate);
    if (endDate) match.date.$lte = new Date(new Date(endDate).setHours(23, 59, 59, 999));
  }

  const half = { $round: [{ $divide: ['$items.gstAmount', 2] }, 2] };
  const halfRate = { $divide: ['$items.gstRate', 2] };

  const result = await Purchase.aggregate([
    { $match: match },
    { $unwind: '$items' },
    { $match: { 'items.gstRate': { $gt: 0 } } },
    {
      $addFields: {
        'items.taxableValue': {
          $round: [{ $divide: ['$items.total', { $add: [1, { $divide: ['$items.gstRate', 100] }] }] }, 2],
        },
      },
    },
    { $addFields: { 'items.gstAmount': { $round: [{ $subtract: ['$items.total', '$items.taxableValue'] }, 2] } } },
    {
      $project: {
        invoiceDate: '$date',
        invoiceNumber: '$invoiceNumber',
        supplierName: { $ifNull: ['$vendorName', 'Unknown Vendor'] },
        supplierGst: { $ifNull: ['$vendorGstNumber', '-'] },
        supplierPan: { $ifNull: ['$vendorPanNumber', '-'] },
        supplierState: { $ifNull: ['$vendorState', '-'] },
        item: '$items.name',
        hsn: { $ifNull: ['$items.hsn', '-'] },
        unit: { $ifNull: ['$items.unit', '-'] },
        quantity: '$items.quantity',
        taxableValue: '$items.taxableValue',
        gstRate: '$items.gstRate',
        isIgst: '$isIgst',
        igstPercent: { $cond: ['$isIgst', '$items.gstRate', 0] },
        igstAmount: { $cond: ['$isIgst', '$items.gstAmount', 0] },
        cgstPercent: { $cond: ['$isIgst', 0, halfRate] },
        sgstPercent: { $cond: ['$isIgst', 0, halfRate] },
        cgstAmount: { $cond: ['$isIgst', 0, half] },
        sgstAmount: { $cond: ['$isIgst', 0, half] },
        totalGstAmount: '$items.gstAmount',
        invoiceAmount: '$grandTotal',
      },
    },
    { $sort: { invoiceDate: 1, invoiceNumber: 1 } },
  ]);

  const returnRows = await getReturnGstRows({ store, type: 'purchase', startDate, endDate });
  return [...result, ...returnRows];
};

export const getProfitLossReport = async ({ store, startDate, endDate, productId } = {}) => {
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const storeId = store ? new mongoose.Types.ObjectId(String(store)) : null;
  const onlyId = productId ? String(productId) : null;
  const KEYS = [
    'totalSales',
    'totalPurchase',
    'profitLoss',
    'totalSalesWithGst',
    'totalPurchaseWithGst',
    'profitLossWithGst',
  ];
  const blank = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
  const addTo = (target, source) => KEYS.forEach((k) => (target[k] += source[k]));
  const rounded = (source) => Object.fromEntries(KEYS.map((k) => [k, round2(source[k])]));

  const query = { status: { $ne: 'cancelled' } };
  if (storeId) query.store = storeId;
  if (startDate && endDate) query.invoiceDate = { $gte: new Date(startDate), $lte: new Date(endDate) };
  if (onlyId) query['items.product'] = new mongoose.Types.ObjectId(onlyId);

  const invoices = await Invoice.find(query)
    .select(
      'invoiceNumber invoiceDate customerName customerMobile items._id items.product items.name items.quantity items.sellingPrice items.gstRate items.isTaxInclusive items.total'
    )
    .sort({ invoiceDate: 1 })
    .maxTimeMS(30000)
    .lean();
  await deductReturnedItems(invoices);

  const needed = new Set();
  invoices.forEach((inv) =>
    (inv.items || []).forEach((it) => {
      if (it.product && (!onlyId || String(it.product) === onlyId)) needed.add(String(it.product));
    })
  );

  const unitCost = (item) => {
    const gst = Number(item.gstRate || 0);
    const qty = Math.max(1, Number(item.quantity || 1));
    const total = Number(item.total || 0);
    const divisor = 1 + gst / 100;
    if (total > 0) return { excl: total / divisor / qty, incl: total / qty };

    const rate = Number(item.rate || 0);
    const inclusive = item.isPurchaseTaxInclusive ?? item.isTaxInclusive ?? false;
    const discount =
      item.purchaseDiscountType === 'percentage'
        ? rate * (Number(item.purchaseDiscountPercentage || 0) / 100)
        : Number(item.purchaseDiscount || 0) / qty;
    const excl = Math.max(0, inclusive && gst > 0 ? (rate - discount) / divisor : rate - discount);
    return { excl, incl: excl * divisor };
  };

  const costs = new Map();
  if (needed.size) {
    const q = {
      status: { $ne: 'cancelled' },
      'items.product': { $in: [...needed].map((id) => new mongoose.Types.ObjectId(id)) },
    };
    if (storeId) q.store = storeId;

    const cursor = Purchase.find(q)
      .select(
        'createdAt items.product items.rate items.gstRate items.quantity items.total items.isPurchaseTaxInclusive items.isTaxInclusive items.purchaseDiscount items.purchaseDiscountType items.purchaseDiscountPercentage'
      )
      .sort({ createdAt: -1 })
      .allowDiskUse(true)
      .maxTimeMS(30000)
      .lean()
      .cursor();

    for await (const purchase of cursor) {
      for (const item of purchase.items || []) {
        const pid = item.product ? String(item.product) : null;
        if (pid && needed.has(pid) && !costs.has(pid)) costs.set(pid, unitCost(item));
      }
      if (costs.size >= needed.size) break;
    }
  }

  const overall = blank();
  const productMap = new Map();
  const rows = [];

  for (const inv of invoices) {
    const invTotals = blank();
    let lines = 0;

    for (const it of inv.items || []) {
      if (onlyId && String(it.product) !== onlyId) continue;
      lines++;

      const qty = Number(it.quantity || 0);
      const total = Number(it.total || 0);
      const sp = Number(it.sellingPrice || 0);
      const divisor = 1 + Number(it.gstRate || 0) / 100;
      const hasTotal = total > 0 && qty > 0;
      const saleExcl = hasTotal ? total / divisor / qty : it.isTaxInclusive ? sp / divisor : sp;
      const saleIncl = hasTotal ? total / qty : it.isTaxInclusive ? sp : sp * divisor;
      const cost = (it.product && costs.get(String(it.product))) || { excl: 0, incl: 0 };
      const costQty = qty + (it.damagedQty || 0); // noshto maler cost loss

      const line = {
        totalSales: round2(saleExcl * qty),
        totalPurchase: round2(cost.excl * costQty),
        totalSalesWithGst: round2(saleIncl * qty),
        totalPurchaseWithGst: round2(cost.incl * costQty),
      };
      line.profitLoss = round2(line.totalSales - line.totalPurchase);
      line.profitLossWithGst = round2(line.totalSalesWithGst - line.totalPurchaseWithGst);
      addTo(invTotals, line);

      const key = it.product ? String(it.product) : `name:${it.name}`;
      if (!productMap.has(key)) {
        productMap.set(key, {
          productId: it.product ? String(it.product) : null,
          productName: it.name || 'Unknown Item',
          quantitySold: 0,
          invoiceIds: new Set(),
          ...blank(),
        });
      }
      const p = productMap.get(key);
      p.quantitySold += qty;
      p.invoiceIds.add(String(inv._id));
      addTo(p, line);
    }

    if (!lines) continue;
    const t = rounded(invTotals);
    addTo(overall, t);
    rows.push({
      _id: inv._id,
      invoiceDate: inv.invoiceDate,
      invoiceNumber: inv.invoiceNumber,
      customerDescription: `${inv.customerName || 'Cash Customer'} , ${inv.customerMobile || '-'}`,
      ...t,
    });
  }

  const margin = (profit, sales) => (sales > 0 ? round2((profit / sales) * 100) : 0);
  const products = [...productMap.values()]
    .map(({ invoiceIds, quantitySold, productId: id, productName, ...sums }) => {
      const t = rounded(sums);
      return {
        productId: id,
        productName,
        quantitySold: parseFloat(quantitySold.toFixed(3)),
        invoiceCount: invoiceIds.size,
        ...t,
        marginPercent: margin(t.profitLoss, t.totalSales),
        marginPercentWithGst: margin(t.profitLossWithGst, t.totalSalesWithGst),
      };
    })
    .sort((a, b) => b.profitLoss - a.profitLoss);

  const { profitLoss, profitLossWithGst, ...summary } = rounded(overall);
  return {
    summary: { ...summary, totalProfit: profitLoss, totalProfitWithGst: profitLossWithGst },
    products,
    invoices: rows,
  };
};

export const getItemStockReport = async (filters = {}) => {
  const { store, itemName, asOnDate, startDate, endDate } = filters;

  // Build date filter
  const dateFilter = asOnDate ? { $lte: asOnDate } : { $gte: startDate, $lte: endDate };

  const baseMatch = {
    store,
    date: dateFilter,
  };

  // --- Aggregate stock IN and OUT from StockTransaction ---
  const pipeline = [
    { $match: baseMatch },
    // Join product to get item name for filtering
    {
      $lookup: {
        from: 'products', // adjust to your actual collection name
        localField: 'product',
        foreignField: '_id',
        as: 'productInfo',
      },
    },
    { $unwind: '$productInfo' },
    // Apply itemName filter if provided
    ...(itemName ? [{ $match: { 'productInfo.name': { $regex: itemName, $options: 'i' } } }] : []),
    {
      $group: {
        _id: '$product',
        itemDescription: { $first: '$productInfo.name' },
        totalIn: {
          $sum: {
            $cond: [{ $eq: ['$direction', 'IN'] }, '$quantity', 0],
          },
        },
        totalOut: {
          $sum: {
            $cond: [{ $eq: ['$direction', 'OUT'] }, '$quantity', 0],
          },
        },
        // Weighted average rate from IN transactions only
        totalInValue: {
          $sum: {
            $cond: [{ $eq: ['$direction', 'IN'] }, { $multiply: ['$quantity', { $ifNull: ['$rate', 0] }] }, 0],
          },
        },
      },
    },
    {
      $project: {
        _id: 0,
        itemDescription: 1,
        quantity: { $subtract: ['$totalIn', '$totalOut'] },
        avgRate: {
          $cond: [{ $gt: ['$totalIn', 0] }, { $divide: ['$totalInValue', '$totalIn'] }, 0],
        },
        totalIn: 1,
        totalOut: 1,
      },
    },
    {
      $addFields: {
        itemValue: {
          $round: [{ $multiply: ['$quantity', '$avgRate'] }, 2],
        },
      },
    },
    { $match: { quantity: { $ne: 0 } } }, // omit zero-stock items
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
};

const getFinancialYearDateRange = (financialYear) => {
  const startYear = parseInt(financialYear.split('-')[0]);
  const endYear = startYear + 1;

  const startDate = new Date(startYear, 3, 1); // April 1
  startDate.setHours(0, 0, 0, 0);

  const endDate = new Date(endYear, 2, 31); // March 31
  endDate.setHours(23, 59, 59, 999);

  return { startDate, endDate };
};

export const getStockBalance = async (filters = {}) => {
  const { store, itemName, transactionType, minStock, maxStock, financialYear } = filters;

  const storeId = new mongoose.Types.ObjectId(String(store));

  const { startDate: fyStartDate, endDate: fyEndDate } = financialYear
    ? getFinancialYearDateRange(financialYear)
    : { startDate: null, endDate: null };

  // ===================
  // PRODUCT FILTER
  // ===================
  const productMatch = {
    store: storeId,
    status: { $ne: 'cancelled' },
  };

  if (itemName && itemName.trim()) {
    productMatch.name = {
      $regex: itemName.trim(),
      $options: 'i',
    };
  }

  // Transaction types that already have their own dedicated report column.
  // Everything else logged in `stocktransactions` (ADJUSTMENT, STOCK_CORRECTION,
  // NEW_PURCHASE, FREE_STOCK, INTERNAL_USE, STOCK_REDUCE, or any future/unknown
  // reason type) is treated as a generic adjustment, signed by its `direction`
  // field. This avoids the old bug where a hardcoded whitelist silently dropped
  // any type it didn't explicitly know about (e.g. plain "ADJUSTMENT").
  const NON_ADJUSTMENT_TYPES = [
    'DAMAGE',
    'EXPIRED',
    'SALE_RETURN',
    'PURCHASE_RETURN',
    'PURCHASE',
    'SALE',
    'OPENINGSTOCK',
  ];

  const data = await Product.aggregate([
    { $match: productMatch },

    // ===================
    // OPENING STOCK QTY & VALUE
    // ===================
    {
      $addFields: {
        _fyStock: {
          $arrayElemAt: [
            {
              $filter: {
                input: '$financialYearStocks',
                as: 'fy',
                cond: { $eq: ['$$fy.financialYear', financialYear] },
              },
            },
            0,
          ],
        },
      },
    },
    {
      $addFields: {
        // Opening stock quantity for this FY
        openingStock: { $ifNull: ['$_fyStock.stock', 0] },

        // Opening stock value for this FY
        openingStockValue: { $ifNull: ['$_fyStock.value', 0] },
      },
    },

    // ===================
    // PURCHASE TABLE
    // ===================
    {
      $lookup: {
        from: 'purchases',
        let: { productId: '$_id' },
        pipeline: [
          {
            $match: {
              store: storeId,
              status: { $ne: 'cancelled' },
              ...(fyStartDate && fyEndDate ? { date: { $gte: fyStartDate, $lte: fyEndDate } } : {}),
            },
          },
          { $unwind: '$items' },
          {
            $match: {
              $expr: { $eq: ['$items.product', '$$productId'] },
            },
          },
          {
            $group: {
              _id: null,
              totalQty: { $sum: '$items.quantity' },
              totalValue: {
                $sum: { $multiply: ['$items.quantity', '$items.rate'] },
              },
              // Last purchase rate — used for currentStockValue
              lastPurchaseRate: { $last: '$items.rate' },
            },
          },
        ],
        as: 'purchaseData',
      },
    },

    // ===================
    // SALES TABLE
    // ===================
    {
      $lookup: {
        from: 'invoices',
        let: { productId: '$_id' },
        pipeline: [
          {
            $match: {
              store: storeId,
              status: { $ne: 'cancelled' },
              ...(fyStartDate && fyEndDate ? { invoiceDate: { $gte: fyStartDate, $lte: fyEndDate } } : {}),
            },
          },
          { $unwind: '$items' },
          {
            $match: {
              $expr: { $eq: ['$items.product', '$$productId'] },
            },
          },
          {
            $group: {
              _id: null,
              qty: { $sum: '$items.quantity' },
            },
          },
        ],
        as: 'salesData',
      },
    },

    // ===================
    // STOCK TRANSACTIONS
    // ===================
    {
      $lookup: {
        from: 'stocktransactions',
        let: { productId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$product', '$$productId'] },
                  { $eq: ['$store', storeId] },
                  ...(fyStartDate && fyEndDate
                    ? [{ $gte: ['$date', fyStartDate] }, { $lte: ['$date', fyEndDate] }]
                    : []),
                ],
              },
            },
          },
        ],
        as: 'transactions',
      },
    },

    // ===================
    // CALCULATIONS
    // ===================
    {
      $addFields: {
        // ---------- Quantities from lookups ----------
        purchaseQty: {
          $ifNull: [{ $arrayElemAt: ['$purchaseData.totalQty', 0] }, 0],
        },
        purchaseTotalValue: {
          $ifNull: [{ $arrayElemAt: ['$purchaseData.totalValue', 0] }, 0],
        },
        lastPurchaseRate: {
          $ifNull: [{ $arrayElemAt: ['$purchaseData.lastPurchaseRate', 0] }, 0],
        },
        saleQty: {
          $ifNull: [{ $arrayElemAt: ['$salesData.qty', 0] }, 0],
        },

        // ---------- Transaction-based quantities ----------
        returnInQty: {
          // SALE_RETURN → stock comes back IN
          $sum: {
            $map: {
              input: '$transactions',
              as: 'tx',
              in: {
                $cond: [{ $eq: ['$$tx.transactionType', 'SALE_RETURN'] }, '$$tx.quantity', 0],
              },
            },
          },
        },

        returnOutQty: {
          // PURCHASE_RETURN → stock goes OUT
          $sum: {
            $map: {
              input: '$transactions',
              as: 'tx',
              in: {
                $cond: [{ $eq: ['$$tx.transactionType', 'PURCHASE_RETURN'] }, '$$tx.quantity', 0],
              },
            },
          },
        },

        damageQty: {
          $sum: {
            $map: {
              input: '$transactions',
              as: 'tx',
              in: {
                $cond: [{ $eq: ['$$tx.transactionType', 'DAMAGE'] }, '$$tx.quantity', 0],
              },
            },
          },
        },

        expiredQty: {
          $sum: {
            $map: {
              input: '$transactions',
              as: 'tx',
              in: {
                $cond: [{ $eq: ['$$tx.transactionType', 'EXPIRED'] }, '$$tx.quantity', 0],
              },
            },
          },
        },

        // ✅ FIXED: adjustmentQty now = sum of (direction=IN ? +qty : -qty)
        // for ALL transaction types EXCEPT the ones already shown in their own
        // dedicated columns (DAMAGE, EXPIRED, SALE_RETURN, PURCHASE_RETURN,
        // PURCHASE, SALE, OPENINGSTOCK). This means generic "ADJUSTMENT",
        // "STOCK_CORRECTION", "NEW_PURCHASE", "FREE_STOCK", "INTERNAL_USE",
        // "STOCK_REDUCE" — or any brand-new reason type added later — is
        // automatically picked up correctly, with no whitelist to maintain.
        adjustmentQty: {
          $sum: {
            $map: {
              input: '$transactions',
              as: 'tx',
              in: {
                $cond: [
                  { $in: ['$$tx.transactionType', NON_ADJUSTMENT_TYPES] },
                  0,
                  {
                    $cond: [{ $eq: ['$$tx.direction', 'IN'] }, '$$tx.quantity', { $multiply: ['$$tx.quantity', -1] }],
                  },
                ],
              },
            },
          },
        },

        closingStock: '$currentStock',
      },
    },

    // ===================
    // RATE CALCULATIONS
    // (done in a separate $addFields so we can reference fields set above)
    // ===================
    {
      $addFields: {
        // Opening stock rate = openingStockValue / openingStock  (0 if no opening stock)
        openingStockRate: {
          $cond: [{ $gt: ['$openingStock', 0] }, { $divide: ['$openingStockValue', '$openingStock'] }, 0],
        },

        // Average Purchase Rate
        // = (openingStockValue + totalPurchaseValue) / (openingStock + purchaseQty)
        avgRate: {
          $cond: [
            { $gt: [{ $add: ['$openingStock', '$purchaseQty'] }, 0] },
            {
              $divide: [
                { $add: ['$openingStockValue', '$purchaseTotalValue'] },
                { $add: ['$openingStock', '$purchaseQty'] },
              ],
            },
            0,
          ],
        },
      },
    },

    // ===================
    // TRANSACTION TYPE FILTER
    // ===================
    ...(transactionType
      ? [
          {
            $match: (() => {
              switch (transactionType) {
                case 'DAMAGE':
                  return {
                    damageQty: { $gt: 0 },
                  };

                case 'EXPIRED':
                  return {
                    expiredQty: { $gt: 0 },
                  };

                case 'PURCHASE':
                  return {
                    purchaseQty: { $gt: 0 },
                  };

                case 'SALE':
                  return {
                    saleQty: { $gt: 0 },
                  };

                case 'PURCHASE_RETURN':
                  return {
                    returnOutQty: { $gt: 0 },
                  };

                case 'SALE_RETURN':
                  return {
                    returnInQty: { $gt: 0 },
                  };

                default:
                  return {};
              }
            })(),
          },
        ]
      : []),

    // ===================
    // STOCK RANGE FILTER
    // ===================
    ...(minStock || maxStock
      ? [
          {
            $match: {
              closingStock: {
                ...(minStock ? { $gte: Number(minStock) } : {}),
                ...(maxStock ? { $lte: Number(maxStock) } : {}),
              },
            },
          },
        ]
      : []),

    // ===================
    // RESPONSE
    // ===================
    {
      $project: {
        _id: 0,

        itemDescription: '$name',

        openingStock: 1,

        purchaseQty: 1,

        saleQty: 1,

        returnInQty: 1,

        returnOutQty: 1,

        damageQty: 1,

        expiredQty: 1,

        adjustmentQty: 1,

        closingStock: 1,

        // Average Purchase Rate
        // = (openingStockValue + totalPurchaseValue) / (openingStock + purchaseQty)
        avgRate: { $ifNull: ['$avgRate', 0] },

        // Average Stock Value = closingStock × avgRate
        averageStockValue: {
          $multiply: ['$closingStock', { $ifNull: ['$avgRate', 0] }],
        },

        // Current Stock Value = closingStock × lastPurchaseRate
        // Fallback: if no purchase in this FY → use openingStockRate
        currentStockValue: {
          $multiply: [
            '$closingStock',
            {
              $cond: [{ $gt: ['$lastPurchaseRate', 0] }, '$lastPurchaseRate', '$openingStockRate'],
            },
          ],
        },
      },
    },

    { $sort: { itemDescription: 1 } },
  ]);

  return { data };
};

export const addPaymentToInvoice = async (invoiceId, paymentData) => {
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const invoice = await Invoice.findById(invoiceId).select('-items').session(session);
    if (!invoice) {
      throw new ApiError(404, 'Invoice not found!');
    }
    if (invoice.paymentStatus === 'paid') {
      throw new ApiError(400, 'Invalid payment!', [
        { source: 'body', field: 'payment', message: 'Invoice already paid' },
      ]);
    }

    // Return er por due kome jay, tai grandTotal noy, amountDue dhore check
    if (paymentData.amount > invoice.amountDue + 0.5) {
      throw new ApiError(400, 'Invalid payment amount!', [
        { source: 'body', field: 'amount', message: 'Payment amount exceeds due amount' },
      ]);
    }

    const transaction = await createTransaction(
      { store: invoice.store, invoice: invoiceId, ...paymentData, isInitial: false },
      session
    );

    invoice.amountPaid = round2(invoice.amountPaid + paymentData.amount);
    invoice.amountDue = round2(Math.max(invoice.amountDue - paymentData.amount, 0));
    invoice.paymentStatus = invoice.amountDue < 0.5 ? 'paid' : 'partial';

    const updatedInvoice = await invoice.save({ session });
    await session.commitTransaction();
    return { updatedInvoice, transaction };
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

export const changeInvoiceStatus = async (invoiceId, status) => {
  if (status === 'cancelled') {
    await assertNoReturns(invoiceId);
    const existing = await Invoice.findById(invoiceId).select('ewayBill.status').lean();
    if (existing?.ewayBill?.status === 'active') {
      throw new ApiError(400, 'Cancel the E-way bill before cancelling this invoice.', [
        { source: 'params', field: 'id', message: 'Invoice has an active E-way bill' },
      ]);
    }
  }
  return Invoice.findByIdAndUpdate(invoiceId, { status }, { new: true });
};

export const modifyDueAmount = async (invoiceId, amountPaid, amountDue) => {
  const paymentStatus = amountPaid === 0 ? 'unpaid' : amountDue === 0 ? 'paid' : 'partial';
  return Invoice.findByIdAndUpdate(invoiceId, { amountPaid, amountDue, paymentStatus }, { new: true });
};

export const cancelAfterSaleStock = async (invoiceId) => {
  const MAX_RETRIES = 3;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const session = await mongoose.startSession();
    session.startTransaction({
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    });

    try {
      const existingInvoice = await Invoice.findOne({
        _id: invoiceId,
      }).session(session);

      if (!existingInvoice) {
        throw new Error(`Purchase not found: ${invoiceId}`);
      }

      // Step 1: Reverse stock
      await reverseStockAfterSale(existingInvoice, session); // ✅ fixed name
      await restoreBatchesForSale(existingInvoice, session);

      // Step 2: Reverse vendor payment ledger

      await session.commitTransaction(); // ✅ was missing entirely
      await session.endSession();

      return existingInvoice;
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
        continue; // ✅ retry with a fresh session
      }

      console.error('❌ cancelAfterPurchaseStock error:', error.message);
      throw error;
    }
  }
};

export const getCustomerReport = async ({ store, startDate, endDate }) => {
  const match = {
    store: new mongoose.Types.ObjectId(String(store)),
    paymentStatus: { $ne: 'paid' },
    status: { $ne: 'cancelled' },
  };
  if (startDate && endDate) match.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };

  const returned = { $ifNull: ['$returnedAmount', 0] };
  const netTotal = { $subtract: ['$grandTotal', returned] };
  const netPaid = { $subtract: ['$amountPaid', { $ifNull: ['$refundedAmount', 0] }] };

  return Invoice.aggregate([
    { $match: match },
    { $lookup: { from: 'customers', localField: 'customer', foreignField: '_id', as: 'customer' } },
    { $unwind: { path: '$customer', preserveNullAndEmptyArrays: true } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: '$customer._id',
        customerName: { $first: '$customer.name' },
        invoices: {
          $push: {
            _id: '$_id',
            invoiceNumber: '$invoiceNumber',
            grandTotal: netTotal,
            returnedAmount: returned,
            amountPaid: netPaid,
            amountDue: '$amountDue',
            paymentStatus: '$paymentStatus',
            status: '$status',
            createdAt: '$createdAt',
          },
        },
        totalInvoices: { $sum: 1 },
        totalAmount: { $sum: netTotal },
        totalPaid: { $sum: netPaid },
        totalDue: { $sum: '$amountDue' },
      },
    },
    { $project: { _id: 0, customerName: 1, totalInvoices: 1, totalAmount: 1, totalPaid: 1, totalDue: 1, invoices: 1 } },
    { $sort: { customerName: 1 } },
  ]);
};

export const getDueCollectionReport = async ({ store, startDate, endDate, userId, paymentMethod }) => {
  const match = {
    store: new mongoose.Types.ObjectId(String(store)),
    status: 'completed',
    userId: { $ne: null },
  };

  if (userId) {
    match.userId = new mongoose.Types.ObjectId(String(userId));
  }

  if (paymentMethod) {
    match.paymentMethod = paymentMethod;
  }

  if (startDate && endDate) {
    match.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
  }

  return Transaction.aggregate([
    { $match: match },

    // Invoice join
    {
      $lookup: {
        from: 'invoices',
        localField: 'invoice',
        foreignField: '_id',
        as: 'invoice',
      },
    },
    { $unwind: '$invoice' },

    // Cancelled invoice bad
    { $match: { 'invoice.status': { $ne: 'cancelled' } } },

    // Invoice creation-er somoy joto taka paid hoyechilo (same invoice, same user)
    // oita "due collection" noy, tai bad dite hobe.
    // Logic: invoice er prothom transaction (createdAt sob cheye purono) = initial payment
    {
      $lookup: {
        from: 'transactions',
        let: { invId: '$invoice._id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$invoice', '$$invId'] } } },
          { $sort: { createdAt: 1, _id: 1 } },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
        as: 'firstTx',
      },
    },
    {
      $addFields: {
        isInitialPayment: {
          $cond: [
            { $eq: ['$isInitial', true] },
            true,
            {
              $cond: [{ $eq: ['$isInitial', false] }, false, { $eq: [{ $arrayElemAt: ['$firstTx._id', 0] }, '$_id'] }],
            },
          ],
        },
      },
    },
    { $match: { isInitialPayment: false } },

    // Customer join
    {
      $lookup: {
        from: 'customers',
        localField: 'invoice.customer',
        foreignField: '_id',
        as: 'customer',
      },
    },
    { $unwind: { path: '$customer', preserveNullAndEmptyArrays: true } },

    // User join
    {
      $lookup: {
        from: 'users',
        localField: 'userId',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },

    { $sort: { createdAt: -1 } },

    {
      $group: {
        _id: '$userId',
        userName: { $first: { $ifNull: ['$user.name', 'Unknown User'] } },
        userEmail: { $first: '$user.email' },
        totalCollected: { $sum: '$amount' },
        totalPayments: { $sum: 1 },
        collections: {
          $push: {
            _id: '$_id',
            date: '$createdAt',
            amount: '$amount',
            paymentMethod: '$paymentMethod',
            note: '$note',
            invoiceId: '$invoice._id',
            invoiceNumber: '$invoice.invoiceNumber',
            invoiceTotal: '$invoice.grandTotal',
            invoiceDue: '$invoice.amountDue',
            customerName: {
              $ifNull: ['$customer.name', { $ifNull: ['$invoice.customerName', 'Cash Customer'] }],
            },
            customerMobile: {
              $ifNull: ['$customer.mobile', '$invoice.customerMobile'],
            },
          },
        },
      },
    },

    {
      $project: {
        _id: 0,
        userId: '$_id',
        userName: 1,
        userEmail: 1,
        totalCollected: { $round: ['$totalCollected', 2] },
        totalPayments: 1,
        collections: 1,
      },
    },

    { $sort: { userName: 1 } },
  ]);
};

export const reversePaymentOnInvoice = async (paymentId, { store, reason, user }) => {
  if (!mongoose.Types.ObjectId.isValid(paymentId)) {
    throw new ApiError(400, 'Invalid payment id!');
  }

  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const isStaff = user?.role?.name === 'staff';

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    // 1) Payment find (store scoped, onno store er data touch korte parbe na)
    const payment = await Transaction.findOne({ _id: paymentId, store }).session(session);

    if (!payment) {
      throw new ApiError(404, 'Payment not found!', [
        { source: 'params', field: 'paymentId', message: 'Payment not found' },
      ]);
    }

    if (payment.status === 'cancelled') {
      throw new ApiError(400, 'This payment is already reversed.');
    }

    if (!payment.invoice) {
      throw new ApiError(400, 'This payment is not linked to any invoice.');
    }

    // 2) Staff sudhu nijer receive kora payment reverse korte parbe
    if (isStaff && String(payment.userId) !== String(user._id)) {
      throw new ApiError(403, 'You can only reverse payments recorded by you.');
    }

    // 3) Invoice find
    const invoice = await Invoice.findOne({ _id: payment.invoice, store }).select('-items').session(session);

    if (!invoice) {
      throw new ApiError(404, 'Invoice not found!');
    }

    if (invoice.status === 'cancelled') {
      throw new ApiError(400, 'Cannot reverse a payment of a cancelled invoice.');
    }

    // 4) Atomic guard: double click / 2 ta request ek sathe ashle matro ekta e jitbe
    const reversed = await Transaction.findOneAndUpdate(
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

    // 5) Invoice amounts restore
    const paymentAmount = Number(payment.amount || 0);
    const newAmountPaid = Math.max(0, round2((invoice.amountPaid || 0) - paymentAmount));
    const newAmountDue = Math.max(0, round2((invoice.amountDue || 0) + paymentAmount));

    const newPaymentStatus = newAmountPaid <= 0 ? 'unpaid' : newAmountDue <= 0 ? 'paid' : 'partial';

    const updatedInvoice = await Invoice.findByIdAndUpdate(
      invoice._id,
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

    return { invoice: updatedInvoice, payment: reversed };
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

const escapeRegex = (str = '') => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Due received transaction gulor common pipeline (initial payment bad)
const dueReceivedStages = (storeId, { customerId = null, userId = null, startDate = null, endDate = null } = {}) => [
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
      from: 'invoices',
      localField: 'invoice',
      foreignField: '_id',
      as: 'inv',
      pipeline: [
        {
          $project: {
            customer: 1,
            customerName: 1,
            customerMobile: 1,
            invoiceNumber: 1,
            grandTotal: 1,
            status: 1,
          },
        },
      ],
    },
  },
  { $unwind: '$inv' },
  {
    $match: {
      'inv.status': { $ne: 'cancelled' },
      'inv.customer': customerId || { $ne: null },
    },
  },
  {
    $lookup: {
      from: 'transactions',
      let: { invId: '$inv._id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$invoice', '$$invId'] } } },
        { $sort: { createdAt: 1, _id: 1 } },
        { $limit: 1 },
        { $project: { _id: 1 } },
      ],
      as: 'firstTx',
    },
  },
  {
    $addFields: {
      isInitialPayment: {
        $cond: [
          { $eq: ['$isInitial', true] },
          true,
          {
            $cond: [{ $eq: ['$isInitial', false] }, false, { $eq: [{ $arrayElemAt: ['$firstTx._id', 0] }, '$_id'] }],
          },
        ],
      },
    },
  },
  { $match: { isInitialPayment: false } },
];

/**
 * Due Received: je customer der theke due collect hoyeche tader list.
 */
export const getDueReceivedCustomers = async ({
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

  const [result] = await Transaction.aggregate([
    ...dueReceivedStages(storeId, { userId: staffId, startDate, endDate }),
    {
      $group: {
        _id: '$inv.customer',
        customerName: { $first: '$inv.customerName' },
        customerMobile: { $first: '$inv.customerMobile' },
        invoiceNumbers: { $addToSet: '$inv.invoiceNumber' }, // search-er jonno
        totalAmount: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, '$amount', 0] } },
        paymentCount: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        cancelledCount: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
        lastPaymentAt: { $max: '$createdAt' },
      },
    },
    {
      $lookup: {
        from: 'customers',
        localField: '_id',
        foreignField: '_id',
        as: 'c',
      },
    },
    { $unwind: { path: '$c', preserveNullAndEmptyArrays: true } },
    {
      $addFields: {
        name: { $ifNull: ['$c.name', '$customerName'] },
        mobile: { $ifNull: ['$c.mobile', '$customerMobile'] },
        gstNumber: '$c.gstNumber',
        address: '$c.address',
        deliveryAddress: '$c.deliveryAddress',
        state: '$c.state',
        country: '$c.country',
        totalAmount: { $round: ['$totalAmount', 2] },
      },
    },
    { $project: { c: 0, customerName: 0, customerMobile: 0 } },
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
 * Ekta customer er sob due received transaction (cancelled soho).
 */
export const getDueReceivedCustomerDetails = async ({ store, customerId, userId = null }) => {
  if (!mongoose.Types.ObjectId.isValid(customerId)) {
    throw new ApiError(400, 'Invalid customer id!');
  }

  const storeId = new mongoose.Types.ObjectId(String(store));
  const cId = new mongoose.Types.ObjectId(String(customerId));
  const staffId = userId ? new mongoose.Types.ObjectId(String(userId)) : null;

  const transactions = await Transaction.aggregate([
    ...dueReceivedStages(storeId, { customerId: cId, userId: staffId }),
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
        refId: '$inv._id',
        refNumber: '$inv.invoiceNumber',
        refTotal: '$inv.grandTotal',
        partyName: '$inv.customerName',
        partyMobile: '$inv.customerMobile',
      },
    },
  ]);

  if (!transactions.length) {
    throw new ApiError(404, 'No due received found for this customer!');
  }

  const customerDoc = await mongoose
    .model('Customer')
    .findOne({ _id: cId })
    .select('name mobile address deliveryAddress city state gstNumber')
    .lean();

  const party = customerDoc || {
    _id: cId,
    name: transactions[0].partyName,
    mobile: transactions[0].partyMobile,
  };

  const completed = transactions.filter((t) => t.status === 'completed');
  const summary = {
    totalAmount: Math.round(completed.reduce((s, t) => s + Number(t.amount || 0), 0) * 100) / 100,
    paymentCount: completed.length,
    cancelledCount: transactions.filter((t) => t.status === 'cancelled').length,
  };

  return { party, summary, transactions };
};

/**
 * Cancelled Sales Report: cancel kora sob invoice, customer + item details soho.
 * Cancel-er date hishebe updatedAt use kora hoyeche (invoice schema-te cancelledAt nei).
 */
export const getCancelledSalesReport = async ({ store, startDate, endDate, userId = null }) => {
  const match = {
    store: new mongoose.Types.ObjectId(String(store)),
    status: 'cancelled',
  };

  if (userId) match.userId = new mongoose.Types.ObjectId(String(userId));
  if (startDate && endDate) match.updatedAt = { $gte: startDate, $lte: endDate };

  return Invoice.aggregate([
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
        date: '$invoiceDate',
        cancelledAt: '$updatedAt',
        partyName: { $ifNull: ['$customerName', 'Cash Customer'] },
        partyMobile: { $ifNull: ['$customerMobile', ''] },
        partyGst: { $ifNull: ['$customerGstNumber', ''] },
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
              rate: '$$it.sellingPrice',
              gstRate: '$$it.gstRate',
              total: '$$it.total',
            },
          },
        },
      },
    },
  ]);
};
