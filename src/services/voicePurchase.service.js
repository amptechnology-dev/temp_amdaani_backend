import { Purchase } from '../models/purchase.model.js';
import { Vendor } from '../models/vendor.model.js';
import {
  PAYMENT_METHODS,
  PAYMENT_TYPES,
  round2,
  round4,
  fyCode,
  loadContext,
  askAI,
  resolveItems,
  resolveParty,
  partyInfo,
  paidAmountFor,
} from './voiceCommon.service.js';

// supplier's own bill number if it was said, otherwise PUR-2627-1, PUR-2627-2 ...
const purchaseNumber = async (store, said) => {
  const own = String(said || '').trim().slice(0, 40);
  if (own) return own;

  const prefix = `PUR-${fyCode()}-`;
  const count = await Purchase.countDocuments({ store: store._id, invoiceNumber: new RegExp(`^${prefix}`) });
  return `${prefix}${count + 1}`;
};

const assemblePurchase = async (store, lines, meta, warnings) => {
  const items = [];
  let subTotal = 0;
  let gstTotal = 0;

  for (const { p, name, qty, price: spokenPrice, unit, gst, isNew, taxMode } of lines) {
    // purchase items need a real product, so an unsaved one is left out
    if (!p) {
      warnings.push(`"${name}" could not be saved as a product, left out of the purchase`);
      continue;
    }

    const hasSpokenPrice = spokenPrice != null;
    const rate = spokenPrice ?? Number(p.costPrice || 0); // purchase rate of ONE unit
    // what the speaker said wins over the product setting
    const inclusive = taxMode ? taxMode === 'inclusive' : Boolean(p.isPurchaseTaxInclusive);

    // a spoken rate is final, so the product's saved discount is not applied on it
    const discountType = hasSpokenPrice ? 'amount' : p.purchaseDiscountType || 'amount';
    const discountPercentage =
      !hasSpokenPrice && discountType === 'percentage' ? Number(p.purchaseDiscountPercentage || 0) : 0;
    const discount = hasSpokenPrice
      ? 0
      : discountType === 'percentage'
        ? (rate * discountPercentage) / 100
        : Number(p.purchaseDiscount || 0);

    const net = Math.max(0, rate - discount) * qty;
    const taxable = inclusive ? net / (1 + gst / 100) : net;
    const gstAmount = inclusive ? net - taxable : (taxable * gst) / 100;
    const total = round2(inclusive ? net : net + gstAmount);

    subTotal += total;
    gstTotal += gstAmount;

    items.push({
      product: String(p._id),
      productId: String(p._id),
      isNewProduct: Boolean(isNew),
      name: p.name,
      hsn: p.hsn || '',
      unit,
      rate,
      baseRate: round4(inclusive ? rate / (1 + gst / 100) : rate),
      gstRate: gst,
      isPurchaseTaxInclusive: inclusive,
      isTaxInclusive: Boolean(p.isTaxInclusive),
      mrp: p.mrp || 0,
      quantity: qty,
      purchaseDiscount: round2(discount),
      purchaseDiscountType: discountType,
      purchaseDiscountPercentage: discountPercentage,
      sellingPrice: Number(p.sellingPrice || 0),
      taxableValue: round2(taxable),
      gstAmount: round2(gstAmount),
      total,
    });
  }

  const grandTotal = Math.round(subTotal);
  const paid = paidAmountFor(meta, grandTotal);

  if (paid < grandTotal && !meta.vendorName && !meta.vendorMobile) {
    warnings.push('For outstanding enter vendor name');
  }

  return {
    vendor: meta.vendorId || null,
    vendorName: meta.vendorName,
    vendorMobile: meta.vendorMobile,
    vendorAddress: meta.vendorAddress,
    vendorState: meta.vendorState,
    vendorGstNumber: meta.vendorGstNumber,
    vendorPanNumber: '',
    invoiceNumber: await purchaseNumber(store, meta.billNumber),
    date: new Date().toISOString(),
    items,
    subTotal: round2(subTotal),
    gstTotal: round2(gstTotal),
    isIgst: false,
    discountTotal: 0,
    roundOff: round2(grandTotal - subTotal),
    grandTotal,
    amountPaid: paid,
    amountDue: round2(grandTotal - paid),
    paymentStatus: paid >= grandTotal ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
    paymentMethod: meta.paymentMethod,
    paymentNote: '',
  };
};

// ======================================================================
// AI JSON -> purchase draft (audio and image)
// ======================================================================
const draftFromAI = async (store, userId, products, vendors, ai) => {
  const { lines, warnings, pendingItems } = await resolveItems({
    kind: 'purchase',
    store,
    userId,
    products,
    rows: ai.items,
    cancelled: ai.cancelledItems,
    orderTaxMode: ai.orderTaxMode,
  });

  // vendor said in the order: existing one is used, otherwise a new one is saved
  const found = await resolveParty({
    Model: Vendor,
    label: 'vendor',
    store,
    userId,
    parties: vendors,
    said: { name: ai.partyName, mobile: ai.partyMobile, address: ai.partyAddress, gstNumber: ai.partyGstNumber },
    warnings,
  });

  const meta = {
    vendorId: found?.party ? String(found.party._id) : null,
    vendorName: found?.name || '',
    vendorMobile: found?.mobile || '',
    vendorAddress: found?.address || '',
    vendorState: found?.state || '',
    vendorGstNumber: found?.gstNumber || '',
    billNumber: ai.billNumber,
    paymentMethod: PAYMENT_METHODS.includes(ai.paymentMethod) ? ai.paymentMethod : 'cash',
    paymentType: PAYMENT_TYPES.includes(ai.paymentType) ? ai.paymentType : 'full',
    paidAmount: ai.paidAmount ?? null,
  };

  const purchase = await assemblePurchase(store, lines, meta, warnings);
  if (!purchase.items.length && !pendingItems.length) {
    warnings.push('No product understood. Please try again.');
  }

  return {
    meta,
    vendor: partyInfo(found),
    newProducts: purchase.items
      .filter((i) => i.isNewProduct)
      .map((i) => ({ productId: i.productId, name: i.name, quantity: i.quantity, unit: i.unit, rate: i.rate || null })),
    pendingItems,
    warnings,
    purchase,
  };
};

// ======================================================================
// Exports used by the controller
// file = multer file { buffer, mimetype, originalname, size }
// ======================================================================
const buildDraft = async (source, storeId, userId, file, subscription) => {
  const { store, products, parties } = await loadContext(storeId, Vendor);
  const { ai, billing } = await askAI({
    source,
    kind: 'purchase',
    storeId,
    userId,
    subscription,
    file,
    products,
    parties,
  });

  const draft = await draftFromAI(store, userId, products, parties, ai);
  const heard =
    source === 'audio'
      ? { transcript: String(ai.transcript || '') }
      : { extractedText: String(ai.extractedText || '') };

  return { ...heard, ...draft, aiBilling: billing };
};

export const buildPurchaseVoiceDraft = (storeId, userId, file, subscription) =>
  buildDraft('audio', storeId, userId, file, subscription);

export const buildPurchaseImageDraft = (storeId, userId, file, subscription) =>
  buildDraft('image', storeId, userId, file, subscription);