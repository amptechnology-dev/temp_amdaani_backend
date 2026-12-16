import mongoose from 'mongoose';
import { Order } from '../models/order.model.js';
import { Product } from '../models/product.model.js';
import { Customer } from '../models/customer.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { handleDuplicateKeyError } from '../utils/dbErrorHandler.js';
import { createInvoice } from './invoice.service.js';
import { assertSufficientStock } from './product.service.js';
import { Invoice } from '../models/invoice.model.js';
import { Challan } from '../models/challan.model.js';
import { LoadingSheet } from '../models/loadingSheet.model.js';
import { nextSequence } from '../models/docCounter.model.js';
import { nextChallanNumber } from './challan.service.js';

export const createOrder = async (body) => {
  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const customer = await Customer.findOne({
      _id: body.customer,
      store: body.store,
      isActive: true,
    }).session(session);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    const existingOrder = await Order.findOne({
      store: body.store,
      orderNumber: body.orderNumber,
    }).session(session);

    if (existingOrder) {
      throw new ApiError(400, 'Order number already exists');
    }

    const orderItems = [];

    for (const item of body.items) {
      const product = await Product.findOne({
        _id: item.product,
        store: body.store,
      }).session(session);

      if (!product) {
        throw new ApiError(404, 'Product not found');
      }

      orderItems.push({
        product: product._id,
        name: product.name,
        hsn: product.hsn,
        unit: product.unit,
        gstRate: product.gstRate,
        isTaxInclusive: product.isTaxInclusive,
        productPrice: Number(product.sellingPrice || 0),
        quantity: item.quantity,
        sellingPrice: item.sellingPrice,
        discount: 0,
        total: item.quantity * item.sellingPrice,
      });
    }

    await assertSufficientStock({
      storeId: body.store,
      items: orderItems,
      session,
    });

    const deliveryAddress = String(body.deliveryAddress || '').trim();

    // customer er kacheo save thakbe, porer bar auto-fill er jonno
    if (deliveryAddress) {
      await Customer.updateOne({ _id: customer._id }, { $set: { deliveryAddress } }, { session });
    }

    const order = await Order.create(
      [
        {
          ...body,
          customerName: customer.name,
          customerMobile: customer.mobile,
          customerAddress: customer.address,
          customerGstNumber: customer.gstNumber,
          deliveryAddress,
          deliveryDate: body.deliveryDate ? new Date(body.deliveryDate) : null,
          items: orderItems,
        },
      ],
      { session }
    );

    await session.commitTransaction();

    return order[0];
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    await session.endSession();
  }
};

export const updateOrder = async (orderId, data) => {
  const { items = [] } = data;

  if (!items.length) {
    throw new ApiError(400, 'Invalid order items!', {
      source: 'body',
      field: 'items',
      message: 'Order must have at least one item',
    });
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const order = await Order.findById(orderId).session(session);

    if (!order) {
      throw new ApiError(404, 'Order not found');
    }

    if (['invoiced', 'partially_delivered', 'delivered'].includes(order.status)) {
      throw new ApiError(400, `Cannot edit an order that is already ${order.status}`);
    }

    const customer = await Customer.findOne({
      _id: data.customer,
      store: order.store,
      isActive: true,
    }).session(session);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    const existingOrder = await Order.findOne({
      _id: { $ne: orderId },
      store: order.store,
      orderNumber: data.orderNumber,
    }).session(session);

    if (existingOrder) {
      throw new ApiError(400, 'Order number already exists');
    }

    const orderItems = [];

    for (const item of items) {
      const product = await Product.findOne({
        _id: item.product,
        store: order.store,
      }).session(session);

      if (!product) {
        throw new ApiError(404, 'Product not found');
      }

      orderItems.push({
        product: product._id,
        name: product.name,
        hsn: product.hsn,
        unit: product.unit,
        gstRate: product.gstRate,
        isTaxInclusive: product.isTaxInclusive,
        productPrice: Number(product.sellingPrice || 0),
        sellingPrice: item.sellingPrice,
        quantity: item.quantity,
        discount: 0,
        total: item.quantity * item.sellingPrice,
      });
    }

    await assertSufficientStock({
      storeId: order.store,
      items: orderItems,
      session,
    });

    const hasDeliveryAddress = data.deliveryAddress !== undefined;
    const deliveryAddress = String(data.deliveryAddress || '').trim();

    if (deliveryAddress) {
      await Customer.updateOne({ _id: customer._id }, { $set: { deliveryAddress } }, { session });
    }

    order.set({
      orderNumber: data.orderNumber,
      orderDate: data.orderDate,
      ...(Object.prototype.hasOwnProperty.call(data, 'deliveryDate') && {
        deliveryDate: data.deliveryDate ? new Date(data.deliveryDate) : null,
      }),
      ...(hasDeliveryAddress && { deliveryAddress }),
      customer: customer._id,
      customerName: customer.name,
      customerMobile: customer.mobile,
      customerAddress: customer.address,
      customerGstNumber: customer.gstNumber,
      items: orderItems,
      edited: true,
    });

    await order.save({ session });
    await session.commitTransaction();

    return order;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    await session.endSession();
  }
};

export const queryOrders = async (filter = {}, options = {}) => {
  const { page = 1, limit = 20, sortBy = 'createdAt', order = 'desc' } = options;

  // Only allow sorting on known fields
  const allowedSortFields = ['createdAt', 'updatedAt', 'orderDate', 'deliveryDate', 'orderNumber', 'status'];
  const safeSortBy = allowedSortFields.includes(sortBy) ? sortBy : 'createdAt';
  const sortDirection = order === 'asc' ? 1 : -1;

  // aggregate() does not auto-cast ids like find() does
  if (filter.userId) {
    filter.userId = new mongoose.Types.ObjectId(String(filter.userId));
  }

  if (filter.store) {
    filter.store = new mongoose.Types.ObjectId(String(filter.store));
  }

  if (filter.customer) {
    filter.customer = new mongoose.Types.ObjectId(String(filter.customer));
  }

  const aggregate = Order.aggregate([
    { $match: filter },

    // Sort before lookups (cheaper, stable pagination with _id tie-breaker)
    { $sort: { [safeSortBy]: sortDirection, _id: sortDirection } },

    // ==========================
    // Store Details
    // ==========================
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
              logoUrl: 1,
              contactNo: 1,
              email: 1,
              address: 1,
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

    // ==========================
    // Product Details
    // ==========================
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
              unit: 1,
              image: 1,
            },
          },
        ],
      },
    },

    // ==========================
    // Created By Staff
    // ==========================
    {
      $lookup: {
        from: 'users',
        localField: 'userId',
        foreignField: '_id',
        as: 'createdBy',
        pipeline: [
          {
            $project: {
              name: 1,
              email: 1,
              phone: 1,
              role: 1,
              profileImage: 1,
            },
          },
        ],
      },
    },
    {
      $unwind: {
        path: '$createdBy',
        preserveNullAndEmptyArrays: true,
      },
    },

    // ==========================
    // Response
    // ==========================
    {
      $project: {
        orderNumber: 1,
        orderDate: 1,
        lorryNumber: 1,
        status: 1,
        remarks: 1,

        // Customer snapshot
        customer: 1,
        customerName: 1,
        customerMobile: 1,
        customerAddress: 1,
        customerGstNumber: 1,

        // Delivery
        deliveryDate: 1,
        actualDeliveryDate: 1,
        deliveredBy: 1,
        deliveredByPhone: 1,
        challanNo: 1,
        challanDate: 1,
        deliveryAddress: 1,

        // Invoice
        invoice: 1,
        isInvoiceCreated: 1,

        items: 1,
        productDetails: 1,

        store: 1,

        createdBy: 1,

        createdAt: 1,
        updatedAt: 1,
      },
    },
  ]);

  return Order.aggregatePaginate(aggregate, {
    page: Number(page),
    limit: Number(limit),
    lean: true,
    leanWithId: false,
  });
};

export const getOrderById = async (id) => {
  const result = await Order.aggregate([
    {
      $match: {
        _id: new mongoose.Types.ObjectId(id),
      },
    },

    // ==========================
    // Customer Details
    // ==========================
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
              deliveryAddress: 1,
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

    // ==========================
    // Product Details
    // ==========================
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
              unit: 1,
              image: 1,
              hsn: 1,
              sellingPrice: 1,
            },
          },
        ],
      },
    },

    // ==========================
    // Store Details
    // ==========================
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
              logoUrl: 1,
              contactNo: 1,
              email: 1,
              address: 1,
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

    // ==========================
    // Staff Details
    // ==========================
    {
      $lookup: {
        from: 'users',
        localField: 'userId',
        foreignField: '_id',
        as: 'createdBy',
        pipeline: [
          {
            $project: {
              name: 1,
              email: 1,
              phone: 1,
              role: 1,
              profileImage: 1,
            },
          },
        ],
      },
    },
    {
      $lookup: {
        from: 'invoices',
        localField: 'invoice',
        foreignField: '_id',
        as: 'invoiceDetails',
        pipeline: [
          {
            $project: {
              invoiceNumber: 1,
              items: {
                $map: {
                  input: { $ifNull: ['$items', []] },
                  as: 'it',
                  in: {
                    product: '$$it.product',
                    name: '$$it.name',
                    quantity: '$$it.quantity',
                    batchNo: '$$it.batchNo',
                  },
                },
              },
            },
          },
        ],
      },
    },
    {
      $unwind: {
        path: '$invoiceDetails',
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $unwind: {
        path: '$createdBy',
        preserveNullAndEmptyArrays: true,
      },
    },

    // ==========================
    // Final Response
    // ==========================
    {
      $project: {
        orderNumber: 1,
        orderDate: 1,
        lorryNumber: 1,
        status: 1,
        remarks: 1,

        customer: 1,
        customerName: 1,
        customerMobile: 1,
        customerAddress: 1,
        customerGstNumber: 1,

        customerDetails: 1,

        // Delivery
        deliveryDate: 1,
        actualDeliveryDate: 1,
        deliveredBy: 1,
        deliveredByPhone: 1,
        challanNo: 1,
        challanDate: 1,
        deliveryAddress: 1,

        // Status timeline + invoice
        approvedAt: 1,
        invoicedAt: 1,
        invoice: 1,
        isInvoiceCreated: 1,
        deliveries: 1,
        invoiceDetails: 1,

        items: 1,
        productDetails: 1,

        store: 1,

        createdBy: 1,

        createdAt: 1,
        updatedAt: 1,
      },
    },
  ]);

  return result[0] || null;
};

export const changeOrderStatus = async (orderId, data, user) => {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();

    const order = await Order.findOne({ _id: orderId, store: user.store }).session(session);
    if (!order) {
      throw new ApiError(404, 'Order not found');
    }
    if (order.status === 'delivered') {
      throw new ApiError(400, 'Delivered order cannot be modified');
    }

    const { status } = data;

    // Sudhu order_taken -> approved. Invoiced / delivery onno flow diye hoy.
    if (!(order.status === 'order_taken' && status === 'approved')) {
      throw new ApiError(400, `Cannot change status from "${order.status}" to "${status}"`);
    }

    order.status = 'approved';
    order.approvedBy = user._id;
    order.approvedAt = new Date();

    await order.save({ session });
    await session.commitTransaction();

    return order;
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

export const createInvoiceFromOrder = async (orderId, body, store, userId) => {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, store, status: 'approved', isInvoiceCreated: { $ne: true } },
    { $set: { isInvoiceCreated: true } },
    { new: true }
  );

  if (!order) {
    const existing = await Order.findOne({ _id: orderId, store }).select('status isInvoiceCreated').lean();
    if (!existing) throw new ApiError(404, 'Order not found');
    if (existing.isInvoiceCreated) throw new ApiError(400, 'Invoice already created');
    throw new ApiError(400, 'Only approved orders can be converted into invoice');
  }

  // form theke na ashle order er ta jabe
  const deliveryAddress = String(body.deliveryAddress ?? order.deliveryAddress ?? '').trim();

  let invoice;
  try {
    invoice = await createInvoice({ ...body, deliveryAddress, store, userId, order: order._id });
  } catch (err) {
    await Order.updateOne({ _id: order._id }, { $set: { isInvoiceCreated: false } });
    throw err;
  }

  const invoicedMap = new Map();
  for (const it of invoice.items || []) {
    if (!it.product) continue;
    const pid = String(it.product);
    const prev = invoicedMap.get(pid);
    if (prev) prev.qty = round3(prev.qty + Number(it.quantity || 0));
    else invoicedMap.set(pid, { qty: Number(it.quantity || 0), line: it });
  }

  const orderPids = new Set();
  order.items.forEach((it) => {
    const pid = String(it.product);
    orderPids.add(pid);
    it.invoicedQty = invoicedMap.get(pid)?.qty || 0;
    it.deliveredQty = 0;
  });

  for (const [pid, { qty, line }] of invoicedMap) {
    if (orderPids.has(pid)) continue;
    order.items.push({
      product: line.product,
      name: line.name,
      hsn: line.hsn,
      unit: line.unit,
      productPrice: Number(line.sellingPrice || 0),
      sellingPrice: Number(line.sellingPrice || 0),
      gstRate: Number(line.gstRate || 0),
      isTaxInclusive: Boolean(line.isTaxInclusive),
      quantity: 0,
      discount: 0,
      invoicedQty: qty,
      deliveredQty: 0,
      total: 0,
      addedInInvoice: true,
    });
  }

  order.deliveryAddress = deliveryAddress;
  order.invoice = invoice._id;
  order.isInvoiceCreated = true;
  order.status = 'invoiced';
  await order.save();

  return invoice;
};

const DELIVERABLE_STATUS = ['invoiced', 'partially_delivered'];
const round3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;

// Invoice-er batch line theke FIFO te batch bhag kore dey.
// alreadyDelivered = ager delivery te jototuku chole geche (skip hobe)
const allocateBatches = (invoiceItems, productId, alreadyDelivered, qty) => {
  const lines = (invoiceItems || []).filter((i) => String(i.product) === String(productId));

  let skip = Number(alreadyDelivered || 0);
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

export const deliverOrders = async (data, user) => {
  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const deliveredAt = new Date();
    const challanDate = data.challanDate ? new Date(data.challanDate) : deliveredAt;
    const sheetId = new mongoose.Types.ObjectId();

    // একটা order হলে user-এর দেওয়া challan no, multiple হলে প্রতিটার জন্য auto number
    const manualChallanNo = data.orders.length === 1 && data.challanNo ? String(data.challanNo).trim() : '';

    const results = [];

    for (const entry of data.orders) {
      const order = await Order.findOne({ _id: entry.order, store: user.store }).session(session);

      if (!order) throw new ApiError(404, 'Order not found');

      if (!DELIVERABLE_STATUS.includes(order.status)) {
        throw new ApiError(400, `Order #${order.orderNumber} is not ready for delivery`);
      }

      const invoice = order.invoice
        ? await Invoice.findById(order.invoice).select('invoiceNumber items').session(session).lean()
        : null;

      const deliveredItems = [];

      for (const line of entry.items) {
        const qty = round3(line.quantity);
        if (!(qty > 0)) continue;

        const item = order.items.find((i) => String(i.product) === String(line.product));
        if (!item) {
          throw new ApiError(404, `Product not found in order #${order.orderNumber}`);
        }

        const pending = round3(item.invoicedQty - item.deliveredQty);
        if (qty > pending) {
          throw new ApiError(400, `${item.name}: only ${pending} pending in order #${order.orderNumber}`);
        }

        // deliveredQty বাড়ার আগে batch allocate করতে হবে
        const batches = allocateBatches(invoice?.items, item.product, item.deliveredQty, qty);

        item.deliveredQty = round3(item.deliveredQty + qty);
        deliveredItems.push({
          product: item.product,
          name: item.name,
          unit: item.unit,
          hsn: item.hsn,
          quantity: qty,
          addedInInvoice: Boolean(item.addedInInvoice),
          batches,
        });
      }

      if (!deliveredItems.length) continue;

      const allDone = order.items.every((i) => i.invoicedQty <= 0 || i.deliveredQty >= i.invoicedQty);

      order.status = allDone ? 'delivered' : 'partially_delivered';
      if (allDone) order.actualDeliveryDate = deliveredAt;

      order.deliveredBy = data.deliveredBy;
      order.deliveredByPhone = data.deliveredByPhone;
      if (data.lorryNumber) order.lorryNumber = data.lorryNumber;
      if (data.deliveryAddress != null) order.deliveryAddress = data.deliveryAddress;

      // ---- Challan (প্রতি order-এ একটা) ----
      const deliveryAddress = data.deliveryAddress ?? order.deliveryAddress ?? '';
      const challanNumber = manualChallanNo || (await nextChallanNumber(order.store, session));
      const deliveryId = new mongoose.Types.ObjectId();
      const orderQty = round3(deliveredItems.reduce((s, i) => s + i.quantity, 0));

      const [challan] = await Challan.create(
        [
          {
            store: order.store,
            userId: user._id,
            challanNumber,
            challanDate,
            source: 'order',

            invoice: order.invoice || undefined,
            invoiceNumber: invoice?.invoiceNumber || '',
            order: order._id,
            orderNumber: order.orderNumber,
            delivery: deliveryId,
            loadingSheet: sheetId,

            customer: order.customer,
            customerName: order.customerName,
            customerMobile: order.customerMobile,
            customerAddress: order.customerAddress,
            customerGstNumber: order.customerGstNumber,

            deliveredBy: data.deliveredBy,
            deliveredByPhone: data.deliveredByPhone,
            lorryNumber: data.lorryNumber || undefined,
            deliveryAddress: deliveryAddress || undefined,

            items: deliveredItems,
            totalQty: orderQty,
          },
        ],
        { session }
      );

      order.challanNo = challanNumber;
      order.challanDate = challanDate;

      order.deliveries.push({
        _id: deliveryId,
        deliveredAt,
        deliveredBy: data.deliveredBy,
        deliveredByPhone: data.deliveredByPhone,
        lorryNumber: data.lorryNumber || undefined,
        challanNo: challanNumber,
        challanDate,
        deliveryAddress: deliveryAddress || undefined,
        invoiceNumber: invoice?.invoiceNumber || undefined,
        challan: challan._id,
        loadingSheet: sheetId,
        items: deliveredItems,
      });

      await order.save({ session });

      results.push({
        _id: order._id,
        orderNumber: order.orderNumber,
        customerName: order.customerName,
        customerMobile: order.customerMobile,
        deliveryAddress, // 👈 notun line, customerMobile er tolay
        invoice: order.invoice || null,
        invoiceNumber: invoice?.invoiceNumber || '',
        challan: challan._id,
        challanNumber,
        status: order.status,
        items: deliveredItems,
      });
    }

    if (!results.length) {
      throw new ApiError(400, 'Enter a delivery quantity for at least one item');
    }

    // ---- Combined loading sheet (সব order মিলিয়ে একটা) ----
    const sheetNumber = `LS-${await nextSequence(user.store, 'loadingSheet', session)}`;
    const totalQty = round3(results.reduce((s, o) => s + o.items.reduce((a, i) => a + i.quantity, 0), 0));

    await LoadingSheet.create(
      [
        {
          _id: sheetId,
          store: user.store,
          userId: user._id,
          sheetNumber,
          deliveredAt,
          deliveredBy: data.deliveredBy,
          deliveredByPhone: data.deliveredByPhone,
          lorryNumber: data.lorryNumber || undefined,
          challanDate,
          deliveryAddress: data.deliveryAddress || undefined,
          orders: results.map((o) => ({
            order: o._id,
            orderNumber: o.orderNumber,
            customerName: o.customerName,
            customerMobile: o.customerMobile,
            deliveryAddress: o.deliveryAddress || undefined, // 👈 notun line, customerMobile er tolay
            invoice: o.invoice || undefined,
            invoiceNumber: o.invoiceNumber,
            challan: o.challan,
            challanNumber: o.challanNumber,
            items: o.items,
          })),
          totalOrders: results.length,
          totalQty,
        },
      ],
      { session }
    );

    await session.commitTransaction();

    return {
      _id: sheetId,
      sheetNumber,
      deliveredAt,
      deliveredBy: data.deliveredBy,
      deliveredByPhone: data.deliveredByPhone,
      lorryNumber: data.lorryNumber || '',
      totalQty,
      orders: results,
    };
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction();
    throw handleDuplicateKeyError(error) || error;
  } finally {
    await session.endSession();
  }
};

const escapeRx = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * সব loading sheet (multi-order delivery একটা sheet হিসেবে)
 */
export const queryLoadingSheets = async ({ store, page = 1, limit = 20, search = '', userId = null }) => {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(100, Math.max(1, Number(limit) || 20));

  const match = { store: new mongoose.Types.ObjectId(String(store)) };
  if (userId) match.userId = new mongoose.Types.ObjectId(String(userId));

  const q = String(search || '')
    .trim()
    .slice(0, 50);
  if (q) {
    const rx = new RegExp(escapeRx(q), 'i');
    match.$or = [
      { sheetNumber: rx },
      { deliveredBy: rx },
      { lorryNumber: rx },
      { 'orders.orderNumber': rx },
      { 'orders.customerName': rx },
      { 'orders.invoiceNumber': rx },
      { 'orders.challanNumber': rx },
    ];
  }

  const [docs, totalDocs] = await Promise.all([
    LoadingSheet.find(match)
      .sort({ deliveredAt: -1 })
      .skip((p - 1) * l)
      .limit(l)
      .lean(),
    LoadingSheet.countDocuments(match),
  ]);

  return { docs, totalDocs, page: p, limit: l, totalPages: Math.max(1, Math.ceil(totalDocs / l)) };
};

export const getLoadingSheetById = async (id, store) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new ApiError(400, 'Invalid loading sheet id!');
  const sheet = await LoadingSheet.findOne({ _id: id, store }).lean();
  if (!sheet) throw new ApiError(404, 'Loading sheet not found!');
  return sheet;
};

/**
 * Order-এর একটা delivery-র challan। আগে থাকলে সেটা দেবে,
 * না থাকলে (পুরোনো delivery) নতুন বানিয়ে দেবে।
 */
export const getOrCreateDeliveryChallan = async (orderId, deliveryId, user) => {
  if (!mongoose.Types.ObjectId.isValid(orderId) || !mongoose.Types.ObjectId.isValid(deliveryId)) {
    throw new ApiError(400, 'Invalid order / delivery id!');
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const order = await Order.findOne({ _id: orderId, store: user.store }).session(session);
    if (!order) throw new ApiError(404, 'Order not found');

    const d = order.deliveries.id(deliveryId);
    if (!d) throw new ApiError(404, 'Delivery not found');

    if (d.challan) {
      const existing = await Challan.findById(d.challan).session(session).lean();
      if (existing) {
        await session.commitTransaction();
        return existing;
      }
    }

    // পুরোনো delivery-র challanNo free থাকলে সেটাই, না হলে auto
    let challanNumber = String(d.challanNo || '').trim();
    if (challanNumber) {
      const taken = await Challan.exists({ store: order.store, challanNumber }).session(session);
      if (taken) challanNumber = '';
    }
    if (!challanNumber) challanNumber = await nextChallanNumber(order.store, session);

    const items = (d.items || []).map((it) => {
      const oi = order.items.find((x) => String(x.product) === String(it.product));
      return {
        product: it.product,
        name: it.name,
        unit: it.unit,
        hsn: it.hsn || oi?.hsn,
        quantity: it.quantity,
        addedInInvoice: Boolean(it.addedInInvoice || oi?.addedInInvoice),
        batches: it.batches || [],
      };
    });

    const [challan] = await Challan.create(
      [
        {
          store: order.store,
          userId: user._id,
          challanNumber,
          challanDate: d.challanDate || d.deliveredAt || new Date(),
          source: 'order',
          invoice: order.invoice || undefined,
          invoiceNumber: d.invoiceNumber || '',
          order: order._id,
          orderNumber: order.orderNumber,
          delivery: d._id,
          loadingSheet: d.loadingSheet || undefined,
          customer: order.customer,
          customerName: order.customerName,
          customerMobile: order.customerMobile,
          customerAddress: order.customerAddress,
          customerGstNumber: order.customerGstNumber,
          deliveredBy: d.deliveredBy,
          deliveredByPhone: d.deliveredByPhone,
          lorryNumber: d.lorryNumber || undefined,
          deliveryAddress: d.deliveryAddress || order.deliveryAddress || undefined,
          totalQty: round3(items.reduce((s, i) => s + Number(i.quantity || 0), 0)),
        },
      ],
      { session }
    );

    d.challan = challan._id;
    d.challanNo = challanNumber;
    await order.save({ session });

    await session.commitTransaction();
    return challan.toObject();
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction();
    throw handleDuplicateKeyError(error) || error;
  } finally {
    await session.endSession();
  }
};

/**
 * Approved (ekhono invoice hoyni) order e kon product koto qty dhora ache
 */
export const getReservedStock = async (storeId) => {
  const store = new mongoose.Types.ObjectId(String(storeId));

  return Order.aggregate([
    { $match: { store, status: 'approved', isInvoiceCreated: { $ne: true } } },
    { $unwind: '$items' },

    // ek order e same product duibar thakle jog hobe
    {
      $group: {
        _id: { product: '$items.product', order: '$_id' },
        orderNumber: { $first: '$orderNumber' },
        quantity: { $sum: '$items.quantity' },
      },
    },
    { $sort: { orderNumber: 1 } },

    // product wise total + order list
    {
      $group: {
        _id: '$_id.product',
        totalReserved: { $sum: '$quantity' },
        orders: {
          $push: { orderId: '$_id.order', orderNumber: '$orderNumber', quantity: '$quantity' },
        },
      },
    },

    // latest current stock
    { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    {
      $project: {
        _id: 0,
        productId: '$_id',
        currentStock: '$product.currentStock',
        totalReserved: 1,
        orders: 1,
      },
    },
  ]);
};
