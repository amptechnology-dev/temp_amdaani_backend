const GST_RATE = 18;

const STATE_NAMES = {
  '01': ['jammuandkashmir'], '02': ['himachalpradesh'], '03': ['punjab'], '04': ['chandigarh'],
  '05': ['uttarakhand', 'uttaranchal'], '06': ['haryana'], '07': ['delhi', 'newdelhi'],
  '08': ['rajasthan'], '09': ['uttarpradesh'], 10: ['bihar'], 11: ['sikkim'],
  12: ['arunachalpradesh'], 13: ['nagaland'], 14: ['manipur'], 15: ['mizoram'], 16: ['tripura'],
  17: ['meghalaya'], 18: ['assam'], 19: ['westbengal', 'wb'], 20: ['jharkhand'],
  21: ['odisha', 'orissa'], 22: ['chhattisgarh'], 23: ['madhyapradesh'], 24: ['gujarat'],
  26: ['dadraandnagarhavelianddamananddiu'], 27: ['maharashtra'], 29: ['karnataka'], 30: ['goa'],
  31: ['lakshadweep'], 32: ['kerala'], 33: ['tamilnadu'], 34: ['puducherry', 'pondicherry'],
  35: ['andamanandnicobarislands'], 36: ['telangana'], 37: ['andhrapradesh'], 38: ['ladakh'],
};

const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const stateCodeFromName = (name = '') => {
  const key = String(name).toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
  return Object.keys(STATE_NAMES).find((code) => STATE_NAMES[code].includes(key)) || null;
};

export const computeGst = (totalAmount, store) => {
  const sellerState = process.env.SELLER_STATE_CODE || '19';
  const gstin = String(store?.gstNumber || '').trim().toUpperCase();

  const buyerState = GSTIN_REGEX.test(gstin) ? gstin.slice(0, 2) : stateCodeFromName(store?.address?.state);
  const isInterState = Boolean(buyerState) && buyerState !== sellerState;

  // calculate in paise to avoid floating point errors
  const total = Math.round(Number(totalAmount || 0) * 100);
  const taxable = Math.round((total * 100) / (100 + GST_RATE));
  const gst = total - taxable;
  const cgst = isInterState ? 0 : Math.round(gst / 2);
  const sgst = isInterState ? 0 : gst - cgst;
  const igst = isInterState ? gst : 0;

  return {
    taxableAmount: taxable / 100,
    cgst: cgst / 100,
    sgst: sgst / 100,
    igstRate: isInterState ? GST_RATE : 0,
    igst: igst / 100,
    totalAmount: total / 100,
    stateAssumed: !buyerState,
  };
};