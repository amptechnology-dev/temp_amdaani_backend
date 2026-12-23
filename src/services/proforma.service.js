import { Proforma } from '../models/proforma.model.js';
import { Quotation } from '../models/quotation.model.js';
import { ApiError } from '../utils/responseHandler.js';
import { buildDocumentData } from '../utils/documentItems.js';
import { createInvoice } from './invoice.service.js';

export const getNextNumber = async (store) => {
  const docs = await Proforma.find({ store }).select('proformaNumber').lean();
  const max = docs.reduce(
    (m, d) => Math.max(m, Number(d.proformaNumber.match(/\d+$/)?.[0]) || 0),
    1000
  );
  return `PI-${max + 1}`;
};

// form "quotationNumber / quotationDate" pathay, ekhane map hocche
const prepare = async (data, store, excludeId) => {
  const duplicate = await Proforma.exists({
    store,
    proformaNumber: data.quotationNumber,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });
  if (duplicate) throw new ApiError(400, 'Proforma number already exists');

  return {
    ...(await buildDocumentData(data, store)),
    proformaNumber: data.quotationNumber,
    proformaDate: data.quotationDate,
  };
};

export const createProforma = async (data, store, userId) =>
  Proforma.create({ ...(await prepare(data, store)), store, userId });

export const createFromQuotation = async (quotationId, store, userId) => {
  const q = await Quotation.findOne({ _id: quotationId, store, status: 'approved' }).lean();
  if (!q) throw new ApiError(400, 'Only approved quotations can be used');

  if (await Proforma.exists({ store, sourceQuotation: q._id })) {
    throw new ApiError(400, 'Proforma already created for this quotation');
  }

  // quotation-e kono change hocche na, sudhu copy
  return Proforma.create({
    store,
    userId,
    customer: q.customer,
    customerName: q.customerName,
    customerMobile: q.customerMobile,
    customerAddress: q.customerAddress,
    deliveryAddress: q.deliveryAddress,
    customerGstNumber: q.customerGstNumber,
    validTill: q.validTill,
    items: q.items,
    grandTotal: q.grandTotal,
    proformaNumber: await getNextNumber(store),
    sourceQuotation: q._id,
    sourceQuotationNumber: q.quotationNumber,
  });
};

export const queryProformas = (filter) =>
  Proforma.find(filter).sort({ createdAt: -1 }).limit(200).populate('userId', 'name').lean();

export const getProformaById = async (id, store) => {
  const doc = await Proforma.findOne({ _id: id, store }).populate('customer').lean();
  if (!doc) throw new ApiError(404, 'Proforma Invoice not found');
  return doc;
};

export const updateProforma = async (id, data, store) => {
  const doc = await Proforma.findOne({ _id: id, store });
  if (!doc) throw new ApiError(404, 'Proforma Invoice not found');
  if (doc.isInvoiceCreated) throw new ApiError(400, 'Invoiced Proforma cannot be edited');

  doc.set(await prepare(data, store, doc._id));
  return doc.save();
};

export const createInvoiceFromProforma = async (id, body, store, userId) => {
  const doc = await Proforma.findOneAndUpdate(
    { _id: id, store, isInvoiceCreated: { $ne: true } },
    { $set: { isInvoiceCreated: true } },
    { new: true }
  );
  if (!doc) throw new ApiError(400, 'Proforma not found or already invoiced');

  let invoice;
  try {
    invoice = await createInvoice({
      ...body,
      deliveryAddress: body.deliveryAddress ?? doc.deliveryAddress,
      store,
      userId,
    });
  } catch (err) {
    await Proforma.updateOne({ _id: doc._id }, { $set: { isInvoiceCreated: false } });
    throw err;
  }

  await Proforma.updateOne(
    { _id: doc._id },
    { $set: { status: 'invoiced', invoice: invoice._id, invoicedAt: new Date() } }
  );
  return invoice;
};