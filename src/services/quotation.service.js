import { Quotation } from '../models/quotation.model.js';
import { Product } from '../models/product.model.js';
import { Customer } from '../models/customer.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { createInvoice } from './invoice.service.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const prepare = async (data, store, excludeId = null) => {
  const customer = await Customer.findOne({ _id: data.customer, store, isActive: true }).lean();
  if (!customer) throw new ApiError(404, 'Customer not found');

  const duplicate = await Quotation.exists({
    store,
    quotationNumber: data.quotationNumber,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });
  if (duplicate) throw new ApiError(400, 'Quotation number already exists');

  const items = [];
  for (const item of data.items) {
    const p = await Product.findOne({ _id: item.product, store }).lean();
    if (!p) throw new ApiError(404, 'Product not found');

    const gstRate = Number(p.gstRate || 0);
    const net = item.sellingPrice * item.quantity;

    items.push({
      product: p._id,
      name: p.name,
      hsn: p.hsn,
      unit: p.unit,
      gstRate,
      isTaxInclusive: p.isTaxInclusive,
      productPrice: Number(p.sellingPrice || 0),
      sellingPrice: item.sellingPrice,
      quantity: item.quantity,
      total: round2(p.isTaxInclusive ? net : net * (1 + gstRate / 100)),
    });
  }

  return {
    customer: customer._id,
    customerName: customer.name,
    customerMobile: customer.mobile,
    customerAddress: customer.address,
    deliveryAddress: String(data.deliveryAddress || '').trim(),
    customerGstNumber: customer.gstNumber,
    quotationNumber: data.quotationNumber,
    quotationDate: data.quotationDate,
    validTill: data.validTill || null,
    items,
    grandTotal: Math.round(items.reduce((s, i) => s + i.total, 0)),
  };
};

export const createQuotation = async (data, store, userId) => {
  const doc = await prepare(data, store);
  return Quotation.create({ ...doc, store, userId });
};

export const queryQuotations = async (filter, limit = 200) =>
  Quotation.find(filter)
    .sort({ createdAt: -1 })
    .limit(Math.min(Number(limit) || 200, 500))
    .populate('userId', 'name')
    .lean();

export const getQuotationById = async (id, store) => {
  const q = await Quotation.findOne({ _id: id, store }).populate('customer').lean();
  if (!q) throw new ApiError(404, 'Quotation not found');
  return q;
};

export const updateQuotation = async (id, data, store) => {
  const q = await Quotation.findOne({ _id: id, store });
  if (!q) throw new ApiError(404, 'Quotation not found');
  if (q.status === 'invoiced' || q.isInvoiceCreated) throw new ApiError(400, 'Invoiced quotation cannot be edited');

  q.set(await prepare(data, store, q._id));
  q.status = 'pending'; // edit hole abar approve korte hobe
  return q.save();
};

export const approveQuotation = async (id, user) => {
  const q = await Quotation.findOneAndUpdate(
    { _id: id, store: user.store, status: 'pending' },
    { $set: { status: 'approved', approvedBy: user._id, approvedAt: new Date() } },
    { new: true }
  );
  if (!q) throw new ApiError(400, 'Only pending quotations can be approved');
  return q;
};

export const createInvoiceFromQuotation = async (id, body, store, userId) => {
  // lock: double click e duplicate invoice hobe na
  const q = await Quotation.findOneAndUpdate(
    { _id: id, store, status: 'approved', isInvoiceCreated: { $ne: true } },
    { $set: { isInvoiceCreated: true } },
    { new: true }
  );
  if (!q) throw new ApiError(400, 'Quotation is not approved or already invoiced');

  let invoice;
  try {
    invoice = await createInvoice({
      ...body,
      deliveryAddress: body.deliveryAddress ?? q.deliveryAddress,
      store,
      userId,
    });
  } catch (err) {
    await Quotation.updateOne({ _id: q._id }, { $set: { isInvoiceCreated: false } });
    throw err;
  }

  await Quotation.updateOne(
    { _id: q._id },
    { $set: { status: 'invoiced', invoice: invoice._id, invoicedAt: new Date() } }
  );
  return invoice;
};
