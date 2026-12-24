import { Quotation } from '../models/quotation.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { createInvoice } from './invoice.service.js';
import { buildDocumentData } from '../utils/documentItems.js';

const prepare = async (data, store, excludeId = null) => {
  const duplicate = await Quotation.exists({
    store,
    quotationNumber: data.quotationNumber,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });
  if (duplicate) throw new ApiError(400, 'Document number already exists');

  return {
    ...(await buildDocumentData(data, store)),
    quotationNumber: data.quotationNumber,
    quotationDate: data.quotationDate,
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
  if (q.status === 'invoiced' || q.isInvoiceCreated) {
    throw new ApiError(400, 'Invoiced document cannot be edited');
  }
  q.set(await prepare(data, store, q._id));
  q.status = 'pending';
  return q.save();
};

export const approveQuotation = async (id, user) => {
  const q = await Quotation.findOneAndUpdate(
    {
      _id: id,
      store: user.store,
      status: { $in: ['pending', null] },
      isInvoiceCreated: { $ne: true },
    },
    { $set: { status: 'approved', approvedBy: user._id, approvedAt: new Date() } },
    { new: true }
  );

  if (!q) {
    const existing = await Quotation.findOne({ _id: id, store: user.store }).lean();
    if (!existing) throw new ApiError(404, 'Quotation not found');
    if (existing.status === 'approved') throw new ApiError(400, 'Quotation is already approved');
    throw new ApiError(400, 'Invoiced quotation cannot be approved');
  }

  return q;
};

export const createInvoiceFromQuotation = async (id, body, store, userId) => {
  const q = await Quotation.findOneAndUpdate(
    { _id: id, store, status: 'approved', isInvoiceCreated: { $ne: true } },
    { $set: { isInvoiceCreated: true } },
    { new: true }
  );
  if (!q) throw new ApiError(400, 'Document is not approved or already invoiced');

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
