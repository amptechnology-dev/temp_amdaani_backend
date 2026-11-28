import mongoose from 'mongoose';
import { Order } from '../models/order.model.js';
import { Product } from '../models/product.model.js';
import { Customer } from '../models/customer.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { handleDuplicateKeyError } from '../utils/dbErrorHandler.js';
import { createInvoice } from './invoice.service.js';
import { assertSufficientStock } from './product.service.js';

export const createOrder = async (body) => {
  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    // ===========================
    // Customer Validation
    // ===========================
    const customer = await Customer.findOne({
      _id: body.customer,
      store: body.store,
      isActive: true,
    }).session(session);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    // ===========================
    // Duplicate Order Number Check
    // ===========================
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

      const total = item.quantity * item.sellingPrice;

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

        total,
      });
    }

    // ✅ Stock check (stockManagement ON thakle)
    await assertSufficientStock({
      storeId: body.store,
      items: orderItems,
      session,
    });

    const order = await Order.create(
      [
        {
          ...body,

          // Customer snapshot
          customerName: customer.name,
          customerMobile: customer.mobile,
          customerAddress: customer.address,
          customerGstNumber: customer.gstNumber,

          // Expected delivery date (empty / missing -> null)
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

    // Invoice hoye gele / deliver hoye gele order edit kora jabe na
    if (['invoiced', 'delivered'].includes(order.status)) {
      throw new ApiError(400, `Cannot edit an order that is already ${order.status}`);
    }

    // Customer Validation
    const customer = await Customer.findOne({
      _id: data.customer,
      store: order.store,
      isActive: true,
    }).session(session);

    if (!customer) {
      throw new ApiError(404, 'Customer not found');
    }

    // Duplicate Order Number Check
    const existingOrder = await Order.findOne({
      _id: { $ne: orderId },
      store: order.store,
      orderNumber: data.orderNumber,
    }).session(session);

    if (existingOrder) {
      throw new ApiError(400, 'Order number already exists');
    }

    // Prepare Items
    const orderItems = [];

    for (const item of items) {
      const product = await Product.findOne({
        _id: item.product,
        store: order.store,
      }).session(session);

      if (!product) {
        throw new ApiError(404, 'Product not found');
      }

      const total = item.quantity * item.sellingPrice;

      orderItems.push({
        product: product._id,

        // Product Snapshot
        name: product.name,
        hsn: product.hsn,
        unit: product.unit,
        gstRate: product.gstRate,
        isTaxInclusive: product.isTaxInclusive,

        productPrice: Number(product.sellingPrice || 0),

        // User Input
        sellingPrice: item.sellingPrice,
        quantity: item.quantity,

        discount: 0,

        total,
      });
    }

    // ✅ Stock check (stockManagement ON thakle)
    await assertSufficientStock({
      storeId: order.store,
      items: orderItems,
      session,
    });

    order.set({
      orderNumber: data.orderNumber,
      orderDate: data.orderDate,

      ...(Object.prototype.hasOwnProperty.call(data, 'deliveryDate') && {
        deliveryDate: data.deliveryDate ? new Date(data.deliveryDate) : null,
      }),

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

    // "invoiced" kokhono manually set kora jabe na —
    // sudhu approved order theke invoice create korle automatically hoy.
    if (status === 'invoiced') {
      throw new ApiError(
        400,
        'Status "invoiced" is set automatically when an invoice is created from an approved order'
      );
    }

    const statusFlow = {
      order_taken: ['approved'],
      approved: [], // approved theke agaate hole invoice create korte hobe
      invoiced: ['delivered'],
      delivered: [],
    };

    if (!statusFlow[order.status]?.includes(status)) {
      throw new ApiError(400, `Cannot change status from "${order.status}" to "${status}"`);
    }

    order.status = status;

    switch (status) {
      case 'approved':
        order.approvedBy = user._id;
        order.approvedAt = new Date();
        break;

      case 'delivered':
        // Required (validation e already check hoyeche)
        order.deliveredBy = data.deliveredBy;
        order.deliveredByPhone = data.deliveredByPhone;

        // Optional
        order.challanNo = data.challanNo || undefined;
        order.lorryNumber = data.lorryNumber || undefined;
        order.challanDate = data.challanDate || new Date();
        order.deliveryAddress = data.deliveryAddress || order.customerAddress;

        // Auto
        order.actualDeliveryDate = new Date();
        break;
    }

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
  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const order = await Order.findOne({
      _id: orderId,
      store,
    }).session(session);

    if (!order) {
      throw new ApiError(404, 'Order not found');
    }

    if (order.isInvoiceCreated) {
      throw new ApiError(400, 'Invoice already created');
    }

    if (order.status !== 'approved') {
      throw new ApiError(400, 'Only approved orders can be converted into invoice');
    }

    const invoiceData = {
      ...body,

      store,
      userId,

      order: order._id,
    };

    const invoice = await createInvoice(invoiceData);

    order.invoice = invoice._id;
    order.isInvoiceCreated = true;
    order.status = 'invoiced';

    await order.save({ session });

    await session.commitTransaction();

    return invoice;
  } catch (err) {
    await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }
};
