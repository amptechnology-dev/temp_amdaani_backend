import { Quotation } from '../models/quotation.model.js';
import { Product } from '../models/product.model.js';
import { Customer } from '../models/customer.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Store } from '../models/store.model.js';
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
  if (['proforma', 'invoiced'].includes(q.status) || q.isInvoiceCreated) {
    throw new ApiError(400, 'Proforma / Invoiced quotation cannot be edited');
  }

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

// ── Proforma Invoice ──────────────────────────────────────────────
export const createProforma = async (id, store, userId) => {
  const existing = await Quotation.findOne({ _id: id, store }).select('quotationNumber').lean();
  if (!existing) throw new ApiError(404, 'Quotation not found');

  const q = await Quotation.findOneAndUpdate(
    { _id: id, store, status: 'approved', isInvoiceCreated: { $ne: true } },
    {
      $set: {
        status: 'proforma',
        proformaNumber: `PI-${existing.quotationNumber}`,
        proformaAt: new Date(),
        proformaBy: userId,
      },
    },
    { new: true }
  );
  if (!q) throw new ApiError(400, 'Only approved quotations can be converted to Proforma Invoice');
  return q;
};

// frontend er moto same format: PREFIX-2627-12 (IST onujayi FY)
const nextInvoiceNumber = async (store) => {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const startYear = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  const fy = `${String(startYear).slice(-2)}${String(startYear + 1).slice(-2)}`;
  const prefix = store.settings?.invoicePrefix || 'INV';

  const last = await Invoice.findOne({ store: store._id }).sort({ createdAt: -1 }).select('invoiceNumber').lean();
  if (!last) return `${prefix}-${fy}-${store.settings?.invoiceStartNumber || 1}`;

  const parts = String(last.invoiceNumber).split('-');
  const sameYear = parts.at(-2) === fy;
  const seq = sameYear ? (Number(parts.at(-1)) || 0) + 1 : 1;
  return `${prefix}-${fy}-${seq}`;
};

const isInterState = (store, gstNumber, state) => {
  if (store.gstNumber && gstNumber) return store.gstNumber.slice(0, 2) !== gstNumber.slice(0, 2);
  const a = store.address?.state?.trim().toLowerCase();
  const b = state?.trim().toLowerCase();
  return Boolean(a && b && a !== b);
};

export const createInvoiceFromProforma = async (id, payment, store, userId) => {
  const q = await Quotation.findOneAndUpdate(
    { _id: id, store, status: 'proforma', isInvoiceCreated: { $ne: true } },
    { $set: { isInvoiceCreated: true } },
    { new: true }
  ).lean();
  if (!q) throw new ApiError(400, 'Proforma Invoice not found or already billed');

  let invoice;
  try {
    const [storeDoc, customer, products] = await Promise.all([
      Store.findById(store).lean(),
      Customer.findOne({ _id: q.customer, store }).lean(),
      Product.find({ _id: { $in: q.items.map((i) => i.product) }, store })
        .select('mrp')
        .lean(),
    ]);
    if (!storeDoc) throw new ApiError(404, 'Store not found');

    const mrpMap = new Map(products.map((p) => [String(p._id), p.mrp || 0]));
    const subTotal = round2(q.items.reduce((s, i) => s + i.total, 0));
    const gstTotal = round2(q.items.reduce((s, i) => s + (i.total - i.total / (1 + i.gstRate / 100)), 0));
    const grandTotal = q.grandTotal;

    const amountPaid = round2(payment.amountPaid ?? grandTotal);
    if (amountPaid > grandTotal) throw new ApiError(400, 'Paid amount cannot exceed the grand total');
    const amountDue = round2(grandTotal - amountPaid);

    invoice = await createInvoice({
      store,
      userId,
      customer: q.customer,
      customerName: q.customerName,
      customerMobile: q.customerMobile,
      customerAddress: q.customerAddress || '',
      customerGstNumber: q.customerGstNumber || '',
      customerState: customer?.state || '',
      customerCity: customer?.city,
      customerCountry: customer?.country,
      customerPostalCode: customer?.postalCode,
      deliveryAddress: q.deliveryAddress || '',
      invoiceNumber: await nextInvoiceNumber(storeDoc),
      invoiceDate: new Date(),
      type: 'gst',
      isIgst: isInterState(storeDoc, q.customerGstNumber, customer?.state),
      items: q.items.map((i) => ({
        productId: i.product,
        product: i.product,
        name: i.name,
        hsn: i.hsn || '',
        unit: i.unit || 'PCS',
        sellingPrice: i.sellingPrice,
        gstRate: i.gstRate,
        isTaxInclusive: i.isTaxInclusive,
        quantity: i.quantity,
        discount: 0,
        mrp: mrpMap.get(String(i.product)) || 0,
        total: i.total,
      })),
      subTotal,
      gstTotal,
      discountTotal: 0,
      roundOff: round2(grandTotal - subTotal),
      grandTotal,
      amountPaid,
      amountDue,
      paymentStatus: amountPaid <= 0 ? 'unpaid' : amountDue <= 0 ? 'paid' : 'partial',
      paymentMethod: payment.paymentMethod || 'cash',
      paymentNote: payment.paymentNote || '',
      remarks: payment.remarks || `Created from Proforma ${q.proformaNumber}`,
      isLocked: true,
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
