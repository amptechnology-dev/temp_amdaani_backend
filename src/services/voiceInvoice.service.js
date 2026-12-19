import { Invoice } from '../models/invoice.model.js';
import { Customer } from '../models/customer.model.js';
import {
  PAYMENT_METHODS,
  PAYMENT_TYPES,
  round2,
  round3,
  fyCode,
  convertQty,
  productUnit,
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

// ======================================================================
// Stock (only when the store has stock management ON)
// The bill gets what is in stock, the rest goes to stockIssues so the app can ask
// "do you want to add this stock?". With stock management OFF nothing is limited.
// All numbers in stockIssues are in the product's own unit.
// ======================================================================
const applyStockLimits = (store, lines) => {
  if (!store.settings?.stockManagement) return { lines, issues: [], warnings: [] };

  const free = new Map(); // productId -> stock not used by an earlier line of this order
  const out = [];
  const issues = [];
  const warnings = [];

  for (const line of lines) {
    const { p } = line;

    // a product that could not be saved has no stock record to check
    if (!p) {
      out.push(line);
      continue;
    }

    const id = String(p._id);
    const pUnit = productUnit(p);
    if (!free.has(id)) free.set(id, Math.max(0, Number(p.currentStock) || 0));

    // what this line needs, in the product's unit
    const need = line.unit === pUnit ? line.qty : convertQty(line.qty, line.unit, pUnit);
    if (need === null) {
      warnings.push(`"${p.name}": stock not checked because ${line.unit} cannot be converted to ${pUnit}`);
      out.push(line);
      continue;
    }

    const available = free.get(id);
    if (need <= available) {
      free.set(id, round3(available - need));
      out.push(line);
      continue;
    }

    // not enough stock: bill only what is available
    const shortfall = round3(need - available);
    free.set(id, 0);

    if (available > 0) {
      const lineQty = line.unit === pUnit ? available : convertQty(available, pUnit, line.unit);
      if (lineQty && lineQty > 0) out.push({ ...line, qty: lineQty });
    }

    const ask = `Do you want to add ${shortfall} ${pUnit} to stock?`;
    issues.push({
      productId: id,
      name: p.name,
      isNewProduct: Boolean(line.isNew),
      unit: pUnit,
      requested: need,
      available,
      shortfall,
      message: line.isNew
        ? `New product "${p.name}" was saved with 0 stock. ${ask}`
        : available > 0
          ? `Only ${available} ${pUnit} of "${p.name}" in stock, ${shortfall} ${pUnit} short. ${ask}`
          : `"${p.name}" has no stock, ${shortfall} ${pUnit} needed. ${ask}`,
    });
  }

  return { lines: out, issues, warnings };
};

// ======================================================================
// Invoice
// ======================================================================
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

  // stock management ON: bill only what is in stock, report the rest
  const stock = applyStockLimits(store, lines);
  warnings.push(...stock.warnings);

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

  const invoice = await assembleInvoice(store, stock.lines, meta, warnings);
  if (!invoice.items.length && !stock.issues.length) warnings.push('No product understood. Please try again.');

  return {
    meta,
    customer: partyInfo(found),
    // taken from all lines, a new product is saved even when its stock is 0 and it is not on the bill yet
    newProducts: lines
      .filter((l) => l.isNew)
      .map((l) => ({
        productId: l.p ? String(l.p._id) : null,
        name: l.name,
        quantity: l.qty,
        unit: l.unit,
        price: l.price || null,
      })),
    stockManagement: Boolean(store.settings?.stockManagement),
    stockIssues: stock.issues,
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