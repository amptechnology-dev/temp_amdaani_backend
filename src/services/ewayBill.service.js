import mongoose from 'mongoose';
import { Invoice } from '../models/invoice.model.js';
import { Store } from '../models/store.model.js';
import { ApiError } from '../utils/responseHandler.js';
import {
  EWB_MIN_VALUE,
  GSTIN_REGEX,
  VEHICLE_REGEX,
  stateCodeFromName,
  stateCodeFromGstin,
  unitCode,
  formatDMY,
  parseNicDate,
  encryptText,
  decryptText,
} from '../utils/ewayBill.util.js';
import { providerGenerate, providerCancel, providerUpdateVehicle, isMockMode } from './ewayBillProvider.service.js';

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
const strip = (obj) =>
  Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== '' && v !== null && v !== undefined && !Number.isNaN(v))
  );

const LOCK_TIMEOUT_MS = 2 * 60 * 1000;

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------
const normalizeInput = (i = {}) => ({
  toGstin: clean(i.toGstin).toUpperCase(),
  toName: clean(i.toName),
  toAddr1: clean(i.toAddr1),
  toPlace: clean(i.toPlace),
  toPincode: clean(i.toPincode),
  toState: clean(i.toState),
  transMode: Number(i.transMode) || 1,
  transDistance: Math.max(0, Number(i.transDistance) || 0),
  vehicleNo: clean(i.vehicleNo).replace(/[\s-]/g, '').toUpperCase(),
  vehicleType: i.vehicleType === 'O' ? 'O' : 'R',
  transporterId: clean(i.transporterId).toUpperCase(),
  transporterName: clean(i.transporterName),
  transDocNo: clean(i.transDocNo),
  transDocDate: i.transDocDate ? new Date(i.transDocDate) : null,
});

const loadInvoice = async (invoiceId, storeId) => {
  if (!mongoose.Types.ObjectId.isValid(invoiceId)) throw new ApiError(400, 'Invalid invoice id!');
  const invoice = await Invoice.findOne({ _id: invoiceId, store: storeId }).lean();
  if (!invoice) {
    throw new ApiError(404, 'Invoice not found!', [{ source: 'params', field: 'id', message: 'Invoice not found' }]);
  }
  return invoice;
};

const getEligibilityError = (invoice) => {
  if (invoice.status === 'cancelled') return 'Cancelled invoice cannot have an E-way bill';
  if (invoice.type !== 'gst') return 'E-way bill can only be generated for GST invoices';
  if (!invoice.items?.length) return 'Invoice has no items';
  return null;
};

const readCreds = (store) => {
  if (isMockMode()) return undefined;
  const c = store?.ewayBillCredentials;
  if (!c?.username || !c?.password) return undefined;
  return { username: c.username, password: decryptText(c.password) };
};

const loadStoreWithCreds = (storeId) =>
  Store.findById(storeId).select('+ewayBillCredentials.username +ewayBillCredentials.password').lean();

// ------------------------------------------------------------------
// Payload builder (NIC format)
// ------------------------------------------------------------------
const buildEwayPayload = (invoice, input) => {
  const errors = [];
  const err = (field, message, source = 'body') => errors.push({ source, field, message });

  // ---- From (supplier = store snapshot on the invoice) ----
  const fromGstin = clean(invoice.gstNumber).toUpperCase();
  if (!GSTIN_REGEX.test(fromGstin)) err('gstNumber', 'Store GSTIN is missing or invalid', 'store');
  const fromPincode = clean(invoice.address?.postalCode);
  if (!/^[1-9][0-9]{5}$/.test(fromPincode)) {
    err('postalCode', 'Store postal code is missing or invalid', 'store');
  }
  const fromStateCode = stateCodeFromGstin(fromGstin);

  // ---- Document ----
  const docNo = clean(invoice.invoiceNumber);
  if (!/^[A-Za-z0-9/-]{1,16}$/.test(docNo)) {
    err('invoiceNumber', 'Invoice number must be max 16 characters (letters, digits, / and - only) for E-way bill', 'invoice');
  }

  // ---- To (customer) ----
  let toGstin = 'URP';
  if (input.toGstin) {
    if (!GSTIN_REGEX.test(input.toGstin)) err('toGstin', 'Invalid customer GSTIN');
    else toGstin = input.toGstin;
  }
  if (!input.toName) err('toName', 'Customer name is required');
  if (!input.toAddr1) err('toAddr1', 'Delivery address is required');
  if (!input.toPlace) err('toPlace', 'Delivery place is required');
  if (!/^[1-9][0-9]{5}$/.test(input.toPincode)) err('toPincode', 'Valid 6 digit delivery pincode is required');

  const shipStateCode = stateCodeFromName(input.toState);
  const toStateCode = toGstin !== 'URP' ? stateCodeFromGstin(toGstin) : shipStateCode;
  if (!shipStateCode && !toStateCode) err('toState', 'Delivery state is required');
  const actToStateCode = shipStateCode || toStateCode;

  // ---- Transport (Part B) ----
  if (![1, 2, 3, 4].includes(input.transMode)) err('transMode', 'Invalid transport mode');
  if (input.transMode === 1) {
    if (!input.vehicleNo && !input.transporterId) {
      err('vehicleNo', 'Vehicle number or Transporter ID is required for road transport');
    }
  } else if (!input.transDocNo || !input.transDocDate) {
    err('transDocNo', 'Transport document number and date are required for rail/air/ship');
  }
  if (input.vehicleNo && !VEHICLE_REGEX.test(input.vehicleNo)) err('vehicleNo', 'Invalid vehicle number');
  if (input.transporterId && !/^[0-9A-Z]{15}$/.test(input.transporterId)) {
    err('transporterId', 'Transporter ID must be a 15 character GSTIN');
  }

  // ---- Items ----
  const isIgst = Boolean(invoice.isIgst);
  let totalValue = 0;
  let cgstValue = 0;
  let sgstValue = 0;
  let igstValue = 0;

  const itemList = (invoice.items || []).map((it, idx) => {
    const rate = Number(it.gstRate || 0);
    const total = Number(it.total || 0);
    // item.total always includes GST (both inclusive and exclusive cases)
    const taxable = r2(rate > 0 ? total / (1 + rate / 100) : total);
    const tax = r2((taxable * rate) / 100);

    const hsn = clean(it.hsn).replace(/\D/g, '');
    if (hsn.length < 4 || hsn.length > 8) {
      err(`items[${idx}].hsn`, `HSN code (4-8 digits) is required for "${it.name}"`, 'invoice');
    }

    totalValue += taxable;
    if (isIgst) igstValue += tax;
    else {
      cgstValue += r2(tax / 2);
      sgstValue += r2(tax / 2);
    }

    return {
      productName: clean(it.name).slice(0, 100),
      productDesc: clean(it.name).slice(0, 100),
      hsnCode: Number(hsn) || 0,
      quantity: r3(it.quantity),
      qtyUnit: unitCode(it.unit),
      taxableAmount: taxable,
      cgstRate: isIgst ? 0 : rate / 2,
      sgstRate: isIgst ? 0 : rate / 2,
      igstRate: isIgst ? rate : 0,
      cessRate: 0,
    };
  });

  if (errors.length) throw new ApiError(400, 'E-way bill data is incomplete', errors);

  totalValue = r2(totalValue);
  cgstValue = r2(cgstValue);
  sgstValue = r2(sgstValue);
  igstValue = r2(igstValue);
  const totInvValue = r2(invoice.grandTotal);
  // Absorbs invoice level discount, round off, and additional charges
  const otherValue = r2(totInvValue - (totalValue + cgstValue + sgstValue + igstValue));

  const payload = strip({
    supplyType: 'O',
    subSupplyType: 1,
    docType: 'INV',
    docNo,
    docDate: formatDMY(invoice.invoiceDate),

    fromGstin,
    fromTrdName: clean(invoice.name).slice(0, 100),
    fromAddr1: clean(invoice.address?.street).slice(0, 120),
    fromPlace: clean(invoice.address?.city || invoice.address?.state).slice(0, 50),
    fromPincode: Number(fromPincode),
    fromStateCode,
    actFromStateCode: fromStateCode,

    toGstin,
    toTrdName: input.toName.slice(0, 100),
    toAddr1: input.toAddr1.slice(0, 120),
    toPlace: input.toPlace.slice(0, 50),
    toPincode: Number(input.toPincode),
    toStateCode,
    actToStateCode,

    transactionType: 1,
    totalValue,
    cgstValue,
    sgstValue,
    igstValue,
    cessValue: 0,
    otherValue,
    totInvValue,

    transporterId: input.transporterId,
    transporterName: input.transporterName.slice(0, 100),
    transDocNo: input.transDocNo.slice(0, 15),
    transDocDate: input.transDocDate ? formatDMY(input.transDocDate) : '',
    transMode: input.transMode,
    transDistance: input.transDistance,
    vehicleNo: input.vehicleNo,
    vehicleType: input.vehicleNo ? input.vehicleType : '',

    itemList,
  });

  const snapshot = {
    toGstin,
    toName: input.toName,
    toAddr1: input.toAddr1,
    toPlace: input.toPlace,
    toPincode: input.toPincode,
    toStateCode,
    actToStateCode,
    fromPlace: payload.fromPlace,
    fromPincode,
    fromStateCode,
    totalValue,
    totInvValue,
    transMode: input.transMode,
    transDistance: input.transDistance,
    vehicleNo: input.vehicleNo || undefined,
    vehicleType: input.vehicleType,
    transporterId: input.transporterId || undefined,
    transporterName: input.transporterName || undefined,
    transDocNo: input.transDocNo || undefined,
    transDocDate: input.transDocDate || undefined,
  };

  return { payload, snapshot };
};

// ------------------------------------------------------------------
// Prefill (used when the dialog opens)
// ------------------------------------------------------------------
export const getEwayPrefill = async (invoiceId, storeId) => {
  const invoice = await loadInvoice(invoiceId, storeId);

  const customer = invoice.customer
    ? await mongoose
        .model('Customer')
        .findById(invoice.customer)
        .select('name address city state postalCode gstNumber')
        .lean()
    : null;

  const credentialsConfigured = Boolean(
    await Store.exists({ _id: storeId, 'ewayBillCredentials.password': { $exists: true } })
  );

  const invoiceValue = r2(invoice.grandTotal);

  return {
    providerMode: isMockMode() ? 'mock' : 'live',
    credentialsConfigured,
    minValue: EWB_MIN_VALUE,
    invoiceValue,
    isRequired: invoiceValue > EWB_MIN_VALUE,
    ineligibleReason: getEligibilityError(invoice),
    ewayBill: invoice.ewayBill || null,
    defaults: {
      toGstin: invoice.customerGstNumber || customer?.gstNumber || '',
      toName: invoice.customerName || customer?.name || '',
      toAddr1: invoice.deliveryAddress || invoice.customerAddress || customer?.address || '',
      toPlace: customer?.city || '',
      toPincode: customer?.postalCode || '',
      toState: customer?.state || '',
    },
  };
};

// ------------------------------------------------------------------
// Generate (via provider)
// ------------------------------------------------------------------
export const generateEwayBill = async (invoiceId, storeId, rawInput, user) => {
  const invoice = await loadInvoice(invoiceId, storeId);
  const eligibilityError = getEligibilityError(invoice);
  if (eligibilityError) throw new ApiError(400, eligibilityError);

  const { payload, snapshot } = buildEwayPayload(invoice, normalizeInput(rawInput));

  const store = await loadStoreWithCreds(storeId);
  const creds = readCreds(store);
  if (!isMockMode() && !creds) {
    throw new ApiError(400, 'E-way bill portal credentials are not configured for this store');
  }

  const prev = invoice.ewayBill || null;

  // Atomic lock: double click / 2 request ek sathe ashle matro ekta e jitbe
  const locked = await Invoice.findOneAndUpdate(
    {
      _id: invoice._id,
      store: storeId,
      status: 'active',
      $or: [
        { ewayBill: null },
        { 'ewayBill.status': 'cancelled' },
        { 'ewayBill.status': 'generating', 'ewayBill.lockedAt': { $lt: new Date(Date.now() - LOCK_TIMEOUT_MS) } },
      ],
    },
    { $set: { ewayBill: { status: 'generating', lockedAt: new Date() } } },
    { new: true }
  ).lean();

  if (!locked) throw new ApiError(409, 'E-way bill is already generated or is being generated for this invoice');

  try {
    const result = await providerGenerate({ gstin: payload.fromGstin, creds, payload });

    const ewayBill = {
      ...snapshot,
      source: isMockMode() ? 'mock' : 'api',
      status: 'active',
      ewayBillNo: String(result.ewayBillNo),
      generatedAt: parseNicDate(result.ewayBillDate) || new Date(),
      validUpto: parseNicDate(result.validUpto),
      generatedBy: user._id,
      vehicleHistory: snapshot.vehicleNo
        ? [{ vehicleNo: snapshot.vehicleNo, reasonCode: 4, remarks: 'First time', updatedAt: new Date(), updatedBy: user._id }]
        : [],
    };

    try {
      const updated = await Invoice.findOneAndUpdate(
        { _id: invoice._id, store: storeId },
        { $set: { ewayBill } },
        { new: true }
      )
        .select('ewayBill')
        .lean();
      return updated.ewayBill;
    } catch (dbErr) {
      // Portal e generate hoye gese kintu DB te save hoyni, tai number log kore rakhi
      console.error('E-way bill generated but DB save failed:', result.ewayBillNo, invoice.invoiceNumber, dbErr);
      throw dbErr;
    }
  } catch (error) {
    // Lock restore
    if (prev) await Invoice.updateOne({ _id: invoice._id }, { $set: { ewayBill: prev } });
    else await Invoice.updateOne({ _id: invoice._id }, { $unset: { ewayBill: 1 } });
    throw error;
  }
};

// ------------------------------------------------------------------
// Manual (portal e age thekei banano e-way bill number save)
// ------------------------------------------------------------------
export const saveManualEwayBill = async (invoiceId, storeId, rawInput, user) => {
  const invoice = await loadInvoice(invoiceId, storeId);
  const eligibilityError = getEligibilityError(invoice);
  if (eligibilityError) throw new ApiError(400, eligibilityError);

  const ewayBillNo = clean(rawInput.ewayBillNo);
  if (!/^\d{12}$/.test(ewayBillNo)) {
    throw new ApiError(400, 'E-way bill number must be 12 digits', [
      { source: 'body', field: 'ewayBillNo', message: 'E-way bill number must be 12 digits' },
    ]);
  }

  const duplicate = await Invoice.exists({
    store: storeId,
    _id: { $ne: invoice._id },
    'ewayBill.ewayBillNo': ewayBillNo,
    'ewayBill.status': 'active',
  });
  if (duplicate) throw new ApiError(409, 'This E-way bill number is already used on another invoice');

  const input = normalizeInput(rawInput);
  const validUpto = rawInput.validUpto ? new Date(rawInput.validUpto) : null;
  const generatedAt = rawInput.generatedAt ? new Date(rawInput.generatedAt) : new Date();

  const ewayBill = {
    source: 'manual',
    status: 'active',
    ewayBillNo,
    generatedAt: Number.isNaN(generatedAt.getTime()) ? new Date() : generatedAt,
    validUpto: validUpto && !Number.isNaN(validUpto.getTime()) ? validUpto : undefined,
    generatedBy: user._id,
    totInvValue: r2(invoice.grandTotal),
    transMode: input.transMode,
    transDistance: input.transDistance,
    vehicleNo: input.vehicleNo || undefined,
    vehicleType: input.vehicleType,
    vehicleHistory: [],
  };

  const updated = await Invoice.findOneAndUpdate(
    {
      _id: invoice._id,
      store: storeId,
      status: 'active',
      $or: [{ ewayBill: null }, { 'ewayBill.status': 'cancelled' }],
    },
    { $set: { ewayBill } },
    { new: true }
  )
    .select('ewayBill')
    .lean();

  if (!updated) throw new ApiError(409, 'An E-way bill already exists for this invoice');
  return updated.ewayBill;
};

// ------------------------------------------------------------------
// Update vehicle (Part B)
// ------------------------------------------------------------------
export const updateEwayVehicle = async (invoiceId, storeId, rawInput, user) => {
  const invoice = await loadInvoice(invoiceId, storeId);
  const eb = invoice.ewayBill;

  if (eb?.status !== 'active') throw new ApiError(400, 'No active E-way bill found for this invoice');
  if (eb.validUpto && new Date(eb.validUpto) < new Date()) {
    throw new ApiError(400, 'E-way bill has expired. Extend the validity on the E-way bill portal first.');
  }

  const vehicleNo = clean(rawInput.vehicleNo).replace(/[\s-]/g, '').toUpperCase();
  if (!VEHICLE_REGEX.test(vehicleNo)) {
    throw new ApiError(400, 'Invalid vehicle number', [
      { source: 'body', field: 'vehicleNo', message: 'Invalid vehicle number' },
    ]);
  }

  const reasonCode = eb.vehicleNo ? Number(rawInput.reasonCode) || 3 : 4; // 1 Breakdown, 2 Transhipment, 3 Others, 4 First time
  const remarks = clean(rawInput.remarks).slice(0, 50);
  const fromPlace = clean(rawInput.fromPlace);
  const fromStateCode = stateCodeFromName(rawInput.fromState);
  const vehicleType = rawInput.vehicleType === 'O' ? 'O' : 'R';

  if (eb.source === 'api') {
    const errors = [];
    if (!remarks) errors.push({ source: 'body', field: 'remarks', message: 'Remarks are required' });
    if (!fromPlace) errors.push({ source: 'body', field: 'fromPlace', message: 'Current vehicle place is required' });
    if (!fromStateCode) errors.push({ source: 'body', field: 'fromState', message: 'Current vehicle state is required' });
    if (errors.length) throw new ApiError(400, 'Vehicle update data is incomplete', errors);
  }

  let newValidUpto = null;
  if (eb.source === 'api') {
    const store = await loadStoreWithCreds(storeId);
    const creds = readCreds(store);
    if (!isMockMode() && !creds) throw new ApiError(400, 'E-way bill portal credentials are not configured for this store');

    const res = await providerUpdateVehicle({
      gstin: invoice.gstNumber,
      creds,
      payload: strip({
        ewbNo: Number(eb.ewayBillNo),
        vehicleNo,
        fromPlace,
        fromState: fromStateCode,
        reasonCode,
        reasonRem: remarks,
        transDocNo: eb.transDocNo || '',
        transDocDate: eb.transDocDate ? formatDMY(eb.transDocDate) : '',
        transMode: String(eb.transMode || 1),
        vehicleType,
      }),
    });
    newValidUpto = parseNicDate(res.validUpto);
  }

  const $set = { 'ewayBill.vehicleNo': vehicleNo, 'ewayBill.vehicleType': vehicleType };
  if (newValidUpto) $set['ewayBill.validUpto'] = newValidUpto;

  const updated = await Invoice.findOneAndUpdate(
    { _id: invoice._id, store: storeId, 'ewayBill.status': 'active' },
    {
      $set,
      $push: {
        'ewayBill.vehicleHistory': { vehicleNo, reasonCode, remarks, fromPlace, updatedAt: new Date(), updatedBy: user._id },
      },
    },
    { new: true }
  )
    .select('ewayBill')
    .lean();

  if (!updated) throw new ApiError(409, 'E-way bill state changed. Please refresh.');
  return updated.ewayBill;
};

// ------------------------------------------------------------------
// Cancel
// ------------------------------------------------------------------
export const cancelEwayBill = async (invoiceId, storeId, rawInput, user) => {
  const invoice = await loadInvoice(invoiceId, storeId);
  const eb = invoice.ewayBill;

  if (eb?.status !== 'active') throw new ApiError(400, 'No active E-way bill found for this invoice');

  const reasonCode = Number(rawInput.reasonCode);
  if (![1, 2, 3, 4].includes(reasonCode)) throw new ApiError(400, 'Invalid cancel reason');
  const remarks = clean(rawInput.remarks).slice(0, 50);

  if (eb.source === 'api') {
    if (!remarks) {
      throw new ApiError(400, 'Remarks are required', [
        { source: 'body', field: 'remarks', message: 'Remarks are required' },
      ]);
    }
    const hoursOld = (Date.now() - new Date(eb.generatedAt).getTime()) / 3600000;
    if (hoursOld > 24) {
      throw new ApiError(400, 'E-way bill can only be cancelled within 24 hours of generation');
    }

    const store = await loadStoreWithCreds(storeId);
    const creds = readCreds(store);
    if (!isMockMode() && !creds) throw new ApiError(400, 'E-way bill portal credentials are not configured for this store');

    await providerCancel({
      gstin: invoice.gstNumber,
      creds,
      payload: { ewbNo: Number(eb.ewayBillNo), cancelRsnCode: reasonCode, cancelRmrk: remarks },
    });
  }

  const updated = await Invoice.findOneAndUpdate(
    { _id: invoice._id, store: storeId, 'ewayBill.status': 'active' },
    {
      $set: {
        'ewayBill.status': 'cancelled',
        'ewayBill.cancelReasonCode': reasonCode,
        'ewayBill.cancelRemarks': remarks,
        'ewayBill.cancelledAt': new Date(),
        'ewayBill.cancelledBy': user._id,
      },
    },
    { new: true }
  )
    .select('ewayBill')
    .lean();

  if (!updated) throw new ApiError(409, 'E-way bill was already cancelled. Please refresh.');
  return updated.ewayBill;
};

// ------------------------------------------------------------------
// Portal credentials (stored encrypted)
// ------------------------------------------------------------------
export const saveEwayCredentials = async (storeId, { username, password }) => {
  const u = clean(username);
  const p = clean(password);
  if (!u || !p) throw new ApiError(400, 'Username and password are required');

  await Store.updateOne(
    { _id: storeId },
    { $set: { 'ewayBillCredentials.username': u, 'ewayBillCredentials.password': encryptText(p) } }
  );
  return { configured: true };
};