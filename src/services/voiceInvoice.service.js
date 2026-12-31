import { Invoice } from '../models/invoice.model.js';
import { Customer } from '../models/customer.model.js';
import { ApiError } from '../utils/responseHandler.js';
import {
  PAYMENT_METHODS,
  PAYMENT_TYPES,
  DEFAULT_GST,
  round2,
  round4,
  round6,
  positive,
  clean,
  fyCode,
  convertQty,
  productUnit,
  sameUnit,
  spokenUnit,
  readGst,
  readTaxMode,
  readExtra,
  readOrder,
  hasCharges,
  priceLine,
  loadContext,
  askAI,
  buildEditPrompt,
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
// Stock check (only when the store has stock management ON)
// Lines are NEVER trimmed and the bill is NEVER blocked here. When the stock is short
// it is reported in stockIssues, so the app can ask "Do you want to make the stock negative?".
// All numbers in stockIssues are in the product's own unit.
// With stock management OFF nothing is checked.
// ======================================================================
const ADD_STOCK_ASK = 'Stock will go negative. Do you want to continue?';

const isBatchStore = (store) => !!(store.settings?.batchTracking || store.settings?.batchNumberTracking);

const applyStockLimits = (store, lines) => {
  const batchOn = isBatchStore(store);
  if (!batchOn && !store.settings?.stockManagement) return { lines, issues: [], warnings: [] };

  const free = new Map();
  const issues = [];
  const warnings = [];
  const ending = batchOn ? 'Bill cannot be created until stock is added.' : ADD_STOCK_ASK;

  for (const line of lines) {
    const { p } = line;

    if (!p) {
      if (batchOn) {
        issues.push({ productId: null, name: line.name, message: `"${line.name}" has no stock. ${ending}` });
      }
      continue;
    }
    if (p.type === 'service') continue;

    const id = String(p._id);
    const pUnit = productUnit(p);
    if (!free.has(id)) free.set(id, Math.max(0, Number(p.currentStock) || 0));

    const need = sameUnit(line.unit, pUnit) ? line.qty : convertQty(line.qty, line.unit, pUnit);
    if (need === null) {
      warnings.push(`"${p.name}": stock not checked because ${line.unit} cannot be converted to ${pUnit}`);
      continue;
    }

    const available = free.get(id);
    free.set(id, Math.max(0, round6(available - need)));
    if (need <= available) continue;

    issues.push({
      productId: id,
      name: p.name,
      isNewProduct: Boolean(line.isNew),
      unit: pUnit,
      requested: need,
      available,
      shortfall: round6(need - available),
      message: `Only ${available} ${pUnit} of "${p.name}" is in stock, you want ${need} ${pUnit}. ${ending}`,
    });
  }

  return { lines, issues, warnings };
};

const assembleInvoice = async (store, lines, meta, warnings) => {
  const items = [];
  let subTotal = 0;
  let gstTotal = 0;

  for (const line of lines) {
    const { p, name, qty, unit, isNew, taxMode } = line;
    const x = line.extra || {};
    const gst = meta.billType === 'non-gst' ? 0 : line.gst;
    const spokenPrice = line.price;
    const base = spokenPrice ?? Number(p?.sellingPrice || 0);
    const priced = priceLine(line, base);
    const price = priced.price;
    const inclusive = taxMode ? taxMode === 'inclusive' : Boolean(p?.isTaxInclusive);

    const productDiscount =
      spokenPrice != null || !p
        ? 0
        : p.discountType === 'percentage'
          ? (price * Number(p.discountPercentage || 0)) / 100
          : Number(p.discountPrice || 0);
    const discount = priced.discount ?? line.discount ?? productDiscount;

    const net = Math.max(0, price - discount) * qty;
    const total = round2(inclusive ? net : net * (1 + gst / 100));

    subTotal += total;
    gstTotal += total - total / (1 + gst / 100);

    items.push({
      product: p ? String(p._id) : null,
      productId: p ? String(p._id) : null,
      isNewProduct: p ? Boolean(isNew) : true,
      name: p ? p.name : name,
      hsn: x.hsn || p?.hsn || '',
      unit,
      mrp: x.mrp || p?.mrp || null,
      batchNo: x.batchNo || '',
      mfgDate: x.mfgDate || null,
      expiryDate: x.expiryDate || null,
      sellingPrice: price,
      gstRate: gst,
      isTaxInclusive: inclusive,
      quantity: qty,
      discount: round6(discount),
      ...(x.makingCharge || x.wastagePercent
        ? {
            baseRate: base,
            makingRate: x.makingChargeType === 'perUnit' ? x.makingCharge * (line.factor || 1) : x.makingCharge || 0,
            makingChargeType: x.makingChargeType || 'flat',
            wastagePercent: x.wastagePercent || 0,
            makingCharge: priced.makingCharge,
          }
        : {}),
      total,
    });
  }

  let billDiscount =
    meta.billDiscountType === 'percentage' ? (subTotal * (meta.billDiscount || 0)) / 100 : meta.billDiscount || 0;
  if (meta.finalAmount) billDiscount = subTotal - meta.finalAmount;
  billDiscount = round2(Math.min(Math.max(0, billDiscount), subTotal));

  const share = subTotal > 0 ? billDiscount / subTotal : 0;
  subTotal = 0;
  gstTotal = 0;
  for (const item of items) {
    const billShare = Math.max(0, item.sellingPrice - item.discount) * share;
    item.billShare = round6(billShare);
    item.discount = round6(item.discount + billShare);
    item.total = round2(item.total * (1 - share));
    subTotal += item.total;
    gstTotal += item.total - item.total / (1 + item.gstRate / 100);
  }
  const grandTotal = Math.round(subTotal);
  const paid = paidAmountFor(meta, grandTotal);

  if (paid < grandTotal && !meta.customerName && !meta.customerMobile) {
    warnings.push('For outstanding enter customer name');
  }

  return {
    invoiceNumber: await nextInvoiceNumber(store),
    invoiceDate: meta.invoiceDate || new Date(),
    customer: meta.customerId || null,
    customerName: meta.customerName,
    customerMobile: meta.customerMobile,
    customerAddress: meta.customerAddress,
    customerGstNumber: meta.customerGstNumber,
    deliveryAddress: meta.deliveryAddress || '',
    type: meta.billType || 'gst',
    isIgst: Boolean(meta.isIgst),
    items,
    subTotal: round2(subTotal),
    gstTotal: round2(gstTotal),
    discountTotal: 0,
    billDiscount,
    roundOff: round2(grandTotal - subTotal),
    grandTotal,
    amountPaid: paid,
    amountDue: round2(grandTotal - paid),
    paymentStatus: paid >= grandTotal ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
    paymentMethod: meta.paymentMethod,
    paymentNote: meta.paymentNote || '',
    remarks: meta.remarks || '',
  };
};

const stockInfo = (store, stock) => ({
  stockManagement: Boolean(store.settings?.stockManagement),
  stockIssues: stock.issues,
  stockBlocked: isBatchStore(store) && stock.issues.length > 0,
  needsStockConfirmation: !isBatchStore(store) && stock.issues.length > 0,
});

const newProductsFrom = (lines) =>
  lines
    .filter((l) => l.isNew)
    .map((l) => ({
      productId: l.p ? String(l.p._id) : null,
      name: l.name,
      quantity: l.qty,
      unit: l.unit,
      price: l.price || null,
    }));

const draftFromAI = async (store, userId, products, customers, ai) => {
  const { lines, warnings, pendingItems } = await resolveItems({
    kind: 'sale',
    store,
    userId,
    products,
    rows: ai.items,
    cancelled: ai.cancelledItems,
    orderTaxMode: ai.orderTaxMode,
  });

  const stock = applyStockLimits(store, lines);
  warnings.push(...stock.warnings);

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
    ...readOrder(ai),
  };

  const invoice = await assembleInvoice(store, stock.lines, meta, warnings);
  if (!invoice.items.length && !pendingItems.length) warnings.push('No product understood. Please try again.');

  return {
    meta,
    customer: partyInfo(found),
    newProducts: newProductsFrom(lines),
    pendingItems,
    ...stockInfo(store, stock),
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
  const { ai, billing } = await askAI({
    source: 'audio',
    kind: 'sale',
    storeId,
    userId,
    subscription,
    file,
    products,
    parties,
  });

  const draft = await draftFromAI(store, userId, products, parties, ai);
  return { transcript: String(ai.transcript || ''), ...draft, aiBilling: billing };
};

export const buildImageDraft = async (storeId, userId, file, subscription) => {
  const { store, products, parties } = await loadContext(storeId, Customer);
  const { ai, billing } = await askAI({
    source: 'image',
    kind: 'sale',
    storeId,
    userId,
    subscription,
    file,
    products,
    parties,
  });

  const draft = await draftFromAI(store, userId, products, parties, ai);
  return { extractedText: String(ai.extractedText || ''), ...draft, aiBilling: billing };
};

// ======================================================================
// Voice edit of an existing draft
// ======================================================================
const parseDraft = (raw) => {
  let body;
  try {
    body = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new ApiError(400, 'Invalid draft JSON');
  }

  // accepts the full API response or only its "data" object
  const draft = body?.data?.invoice ? body.data : body;

  const items = draft?.invoice?.items;
  if (!Array.isArray(items) || items.length > 100) {
    throw new ApiError(400, 'draft.invoice.items is required');
  }
  return draft;
};

const linesFromDraft = (items, products) =>
  items.map((item) => ({
    p: products.find((p) => String(p._id) === String(item.product || item.productId)) || null,
    name: String(item.name || ''),
    qty: Number(item.quantity) || 1,
    price: Number(item.baseRate ?? item.sellingPrice) || 0,
    unit: item.unit,
    gst: Number(item.gstRate) || 0,
    isNew: Boolean(item.isNewProduct),
    taxMode: item.isTaxInclusive ? 'inclusive' : 'exclusive',
    discount: Math.max(0, (Number(item.discount) || 0) - (Number(item.billShare) || 0)),
    // discount is already per unit in line.discount, so it is not read again
    extra: readExtra({ ...item, discount: null, makingCharge: item.makingRate }),
  }));

const nameHas = (fullName, said) => {
  const words = clean(said).split(' ').filter(Boolean);
  const target = clean(fullName);
  return words.length > 0 && words.every((w) => target.includes(w));
};

const findTarget = (lines, op) => {
  const byNumber = lines[Number(op.line) - 1];
  if (byNumber) return byNumber;

  const found = lines.filter((l) => !l.removed && nameHas(l.name, op.spokenName || op.name));
  return found.length === 1 ? found[0] : null;
};

const applyUpdate = (line, op, warnings) => {
  const newQty = positive(op.quantity);
  const price = positive(op.price);
  const lineTotal = positive(op.lineTotal);
  const { unit } = spokenUnit(op.unit);

  if (unit && !sameUnit(unit, line.unit)) {
    const factor = convertQty(1000, unit, line.unit);
    if (factor) {
      const ratio = factor / 1000; // one new unit expressed in old units
      line.price = round6(line.price * ratio);
      line.discount = round4(line.discount * ratio);
      if (line.extra?.makingChargeType === 'perUnit') {
        line.extra.makingCharge = round6(line.extra.makingCharge * ratio);
      }
      if (!newQty) line.qty = round6(line.qty / ratio);
    } else if (!price && !lineTotal) {
      warnings.push(`"${line.name}": unit changed to ${unit}, please check the price`);
    }
    line.unit = unit;
  }

  if (newQty) line.qty = newQty;
  else if (Number(op.quantityChange)) line.qty = round6(line.qty + Number(op.quantityChange));

  if (line.qty <= 0) {
    line.removed = true;
    return;
  }

  if (price || lineTotal) {
    line.price = price || round6(lineTotal / line.qty);
    line.discount = 0;
    line.fromTotal = !price;
  }

  const gst = readGst(op.gstRate, line.name, warnings);
  if (gst !== null) line.gst = gst;

  const taxMode = readTaxMode(op.taxMode);
  if (taxMode) line.taxMode = taxMode;

  line.extra = { ...line.extra, ...readExtra(op) };
};

const effectiveTaxMode = (line) => line.taxMode || (line.p?.isTaxInclusive ? 'inclusive' : 'exclusive');

const mergeAdded = (lines, added) => {
  for (const next of added) {
    const same = lines.find(
      (l) =>
        !l.removed &&
        l.p &&
        next.p &&
        !hasCharges(next.extra) &&
        !l.extra?.makingCharge &&
        !l.extra?.wastagePercent &&
        !l.extra?.batchNo &&
        String(l.p._id) === String(next.p._id) &&
        sameUnit(l.unit, next.unit) &&
        effectiveTaxMode(l) === effectiveTaxMode(next)
    );

    if (!same) {
      lines.push(next);
      continue;
    }
    same.qty = round6(same.qty + next.qty);
    if (next.price) {
      same.price = next.price;
      same.discount = 0;
    }
  }
};

export const editVoiceDraft = async (storeId, userId, file, subscription, rawDraft) => {
  const draft = parseDraft(rawDraft);
  const current = draft.invoice;
  const { store, products, parties } = await loadContext(storeId, Customer);

  const lines = linesFromDraft(current.items, products);
  let pendingItems = Array.isArray(draft.pendingItems) ? draft.pendingItems.slice(0, 30) : [];

  const { ai, billing } = await askAI({
    source: 'audio',
    kind: 'sale',
    storeId,
    userId,
    subscription,
    file,
    products,
    parties,
    systemPrompt: buildEditPrompt({ lines, pendingItems, products, parties }),
    userText: 'Return the edit operations for this audio as JSON.',
  });

  const operations = Array.isArray(ai.operations) ? ai.operations : [];
  const warnings = [];
  const additions = [];

  for (const op of operations) {
    if (op.action === 'add') {
      additions.push(op);
      continue;
    }
    if (op.action !== 'update' && op.action !== 'remove') continue;

    const said = op.spokenName || op.name;
    const target = findTarget(lines, op);

    if (!target) {
      const before = pendingItems.length;
      if (op.action === 'remove') pendingItems = pendingItems.filter((p) => !nameHas(p.name, said));
      if (before === pendingItems.length) {
        warnings.push(`Could not identify "${said || 'item'}" on the bill, say the full name`);
      }
      continue;
    }

    if (op.action === 'remove') target.removed = true;
    else applyUpdate(target, op, warnings);
  }

  const orderTaxMode = readTaxMode(ai.orderTaxMode);
  if (orderTaxMode) {
    lines.forEach((l) => {
      l.taxMode = orderTaxMode;
      if (!l.gst) {
        l.gst = Number(l.p?.gstRate) || DEFAULT_GST;
        warnings.push(`"${l.name}": GST ${l.gst}% used because tax was mentioned`);
      }
    });
  }

  const added = await resolveItems({
    kind: 'sale',
    store,
    userId,
    products,
    rows: additions,
    orderTaxMode,
  });
  warnings.push(...added.warnings);
  mergeAdded(lines, added.lines);

  const addedIds = new Set(added.lines.filter((l) => l.p).map((l) => String(l.p._id)));
  pendingItems = [
    ...pendingItems.filter((p) => !(p.candidates || []).some((c) => addedIds.has(c.productId))),
    ...added.pendingItems,
  ];

  const activeLines = lines.filter((l) => !l.removed);
  const stock = applyStockLimits(store, activeLines);
  warnings.push(...stock.warnings);

  let found = null;
  if (ai.partyName || ai.partyMobile) {
    found = await resolveParty({
      Model: Customer,
      label: 'customer',
      store,
      userId,
      parties,
      said: {
        name: ai.partyName || current.customerName,
        mobile: ai.partyMobile,
        address: ai.partyAddress,
        gstNumber: ai.partyGstNumber,
      },
      warnings,
    });
  }

  const oldType =
    current.paymentStatus === 'unpaid' ? 'unpaid' : current.paymentStatus === 'partial' ? 'partial' : 'full';
  const newType = PAYMENT_TYPES.includes(ai.paymentType) ? ai.paymentType : positive(ai.paidAmount) ? 'partial' : null;

  const orderChanges = readOrder(ai);

  const meta = {
    customerId: found ? (found.party ? String(found.party._id) : null) : current.customer,
    customerName: found ? found.name : current.customerName || '',
    customerMobile: found ? found.mobile : current.customerMobile || '',
    customerAddress: found ? found.address : ai.partyAddress || current.customerAddress || '',
    customerGstNumber: found ? found.gstNumber : ai.partyGstNumber || current.customerGstNumber || '',
    paymentMethod: PAYMENT_METHODS.includes(ai.paymentMethod) ? ai.paymentMethod : current.paymentMethod || 'cash',
    paymentType: newType || oldType,
    paidAmount: newType ? ai.paidAmount : current.amountPaid,
    billDiscount: Number(current.billDiscount) || 0,
    billDiscountType: 'amount',
    deliveryAddress: current.deliveryAddress || '',
    invoiceDate: current.invoiceDate,
    billType: current.type,
    isIgst: Boolean(current.isIgst),
    paymentNote: current.paymentNote || '',
    remarks: current.remarks || '',
    ...orderChanges,
  };

  const assembled = await assembleInvoice(store, activeLines, meta, warnings);
  if (
    !operations.length &&
    !ai.partyName &&
    !ai.partyMobile &&
    !ai.paymentMethod &&
    !newType &&
    !orderTaxMode &&
    !Object.keys(orderChanges).length
  ) {
    warnings.push('No change understood. Please try again.');
  }

  return {
    transcript: String(ai.transcript || ''),
    meta,
    customer: found ? partyInfo(found) : draft.customer || null,
    newProducts: newProductsFrom(activeLines),
    pendingItems,
    ...stockInfo(store, stock),
    warnings,
    invoice: {
      ...current,
      ...assembled,
      invoiceNumber: current.invoiceNumber || assembled.invoiceNumber,
    },
    aiBilling: billing,
  };
};
