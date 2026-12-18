import { Invoice } from '../models/invoice.model.js';
import { Customer } from '../models/customer.model.js';
import {
  PAYMENT_METHODS,
  PAYMENT_TYPES,
  round2,
  fyCode,
  loadContext,
  askAI,
  resolveItems,
  resolveParty,
  partyInfo,
  paidAmountFor,
} from './voiceCommon.service.js';

const nextInvoiceNumber = async (store) => {
  const fy = fyCode();
  const last = await Invoice.findOne({ store: store._id }).sort({ createdAt: -1 }).select('invoiceNumber').lean();
  const [, lastFy, seq] = last?.invoiceNumber?.split('-') || [];

  const next = lastFy === fy ? Number(seq) + 1 : lastFy ? 1 : store.settings?.invoiceStartNumber || 1;
  return `${store.settings?.invoicePrefix || 'INV'}-${fy}-${next}`;
};

const assembleInvoice = async (store, lines, meta, warnings) => {
  const items = [];
  let subTotal = 0;
  let gstTotal = 0;

  for (const { p, name, qty, price: spokenPrice, unit, gst, isNew } of lines) {
    // ---- a new product that could not be saved: keep it as a plain item ----
    if (!p) {
      const price = spokenPrice ?? 0;
      const total = round2(price * qty * (1 + gst / 100));
      subTotal += total;
      gstTotal += total - total / (1 + gst / 100);

      items.push({
        product: null,
        productId: null,
        isNewProduct: true,
        name,
        hsn: '',
        unit,
        mrp: null,
        sellingPrice: price,
        gstRate: gst,
        isTaxInclusive: false,
        quantity: qty,
        discount: 0,
        total,
      });
      continue;
    }

    // ---- product in the database (existing, or just saved from the voice / image) ----
    const price = spokenPrice ?? Number(p.sellingPrice || 0);
    const inclusive = Boolean(p.isTaxInclusive);
    const discount = spokenPrice
      ? 0
      : p.discountType === 'percentage'
        ? (price * Number(p.discountPercentage || 0)) / 100
        : Number(p.discountPrice || 0);
    const net = Math.max(0, price - discount) * qty;
    const total = round2(inclusive ? net : net * (1 + gst / 100));

    subTotal += total;
    gstTotal += total - total / (1 + gst / 100);

    items.push({
      product: String(p._id),
      productId: String(p._id),
      isNewProduct: Boolean(isNew),
      name: p.name,
      hsn: p.hsn || '',
      unit,
      mrp: p.mrp || null,
      sellingPrice: price,
      gstRate: gst,
      isTaxInclusive: inclusive,
      quantity: qty,
      discount: round2(discount),
      total,
    });
  }

  const grandTotal = Math.round(subTotal);
  const paid = paidAmountFor(meta, grandTotal);

  if (paid < grandTotal && !meta.customerName && !meta.customerMobile) {
    warnings.push('For outstanding enter customer name');
  }

  return {
    invoiceNumber: await nextInvoiceNumber(store),
    customer: meta.customerId || null,
    customerName: meta.customerName,
    customerMobile: meta.customerMobile,
    customerAddress: meta.customerAddress,
    customerGstNumber: meta.customerGstNumber,
    type: 'gst',
    isIgst: false,
    items,
    subTotal: round2(subTotal),
    gstTotal: round2(gstTotal),
    discountTotal: 0,
    roundOff: round2(grandTotal - subTotal),
    grandTotal,
    amountPaid: paid,
    amountDue: round2(grandTotal - paid),
    paymentStatus: paid >= grandTotal ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
    paymentMethod: meta.paymentMethod,
  };
};

// ======================================================================
// AI JSON -> invoice draft (audio and image)
// ======================================================================
const draftFromAI = async (store, userId, products, customers, ai) => {
  const { lines, warnings } = await resolveItems({
    kind: 'sale',
    store,
    userId,
    products,
    rows: ai.items,
    cancelled: ai.cancelledItems,
  });

  // customer said in the order: existing one is used, otherwise a new one is saved
  const found = await resolveParty({
    Model: Customer,
    label: 'customer',
    store,
    userId,
    parties: customers,
    said: { name: ai.partyName, mobile: ai.partyMobile, address: ai.partyAddress, gstNumber: ai.partyGstNumber },
    warnings,
  });

  const meta = {
    customerId: found?.party ? String(found.party._id) : null,
    customerName: found?.name || '',
    customerMobile: found?.mobile || '',
    customerAddress: found?.address || '',
    customerGstNumber: found?.gstNumber || '',
    paymentMethod: PAYMENT_METHODS.includes(ai.paymentMethod) ? ai.paymentMethod : 'cash',
    paymentType: PAYMENT_TYPES.includes(ai.paymentType) ? ai.paymentType : 'full',
    paidAmount: ai.paidAmount ?? null,
  };

  const invoice = await assembleInvoice(store, lines, meta, warnings);
  if (!invoice.items.length) warnings.push('No product understood. Please try again.');

  return {
    meta,
    customer: partyInfo(found),
    newProducts: invoice.items
      .filter((i) => i.isNewProduct)
      .map((i) => ({ productId: i.productId, name: i.name, quantity: i.quantity, unit: i.unit, price: i.sellingPrice || null })),
    warnings,
    invoice,
  };
};

// ======================================================================
// Exports used by the controller
// file = multer file { buffer, mimetype, originalname, size }
// ======================================================================
export const buildVoiceDraft = async (storeId, userId, file, subscription) => {
  const { store, products, parties } = await loadContext(storeId, Customer);
  const { ai, billing } = await askAI({ source: 'audio', kind: 'sale', storeId, userId, subscription, file, products, parties });

  const draft = await draftFromAI(store, userId, products, parties, ai);
  return { transcript: String(ai.transcript || ''), ...draft, aiBilling: billing };
};

export const buildImageDraft = async (storeId, userId, file, subscription) => {
  const { store, products, parties } = await loadContext(storeId, Customer);
  const { ai, billing } = await askAI({ source: 'image', kind: 'sale', storeId, userId, subscription, file, products, parties });

  const draft = await draftFromAI(store, userId, products, parties, ai);
  return { extractedText: String(ai.extractedText || ''), ...draft, aiBilling: billing };
};