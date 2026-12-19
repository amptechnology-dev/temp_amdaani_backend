import crypto from 'crypto';

export const EWB_MIN_VALUE = Number(process.env.EWB_MIN_VALUE || 50000);

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const VEHICLE_REGEX = /^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{2})$/;

// ---------- State codes (GST) ----------
const STATE_CODES = {
  'jammu and kashmir': 1,
  'himachal pradesh': 2,
  punjab: 3,
  chandigarh: 4,
  uttarakhand: 5,
  haryana: 6,
  delhi: 7,
  rajasthan: 8,
  'uttar pradesh': 9,
  bihar: 10,
  sikkim: 11,
  'arunachal pradesh': 12,
  nagaland: 13,
  manipur: 14,
  mizoram: 15,
  tripura: 16,
  meghalaya: 17,
  assam: 18,
  'west bengal': 19,
  jharkhand: 20,
  odisha: 21,
  orissa: 21,
  chhattisgarh: 22,
  'madhya pradesh': 23,
  gujarat: 24,
  'dadra and nagar haveli and daman and diu': 26,
  'daman and diu': 26,
  'dadra and nagar haveli': 26,
  maharashtra: 27,
  karnataka: 29,
  goa: 30,
  lakshadweep: 31,
  kerala: 32,
  'tamil nadu': 33,
  puducherry: 34,
  'andaman and nicobar islands': 35,
  telangana: 36,
  'andhra pradesh': 37,
  ladakh: 38,
  'other territory': 97,
};

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const NORMALIZED_STATES = Object.entries(STATE_CODES).map(([name, code]) => [norm(name), code]);

export const stateCodeFromName = (name) => {
  const n = norm(name);
  if (!n) return null;
  const exact = NORMALIZED_STATES.find(([k]) => k === n);
  if (exact) return exact[1];
  if (n.length < 5) return null;
  const fuzzy = NORMALIZED_STATES.find(([k]) => k.startsWith(n) || n.startsWith(k));
  return fuzzy ? fuzzy[1] : null;
};

export const stateCodeFromGstin = (gstin) =>
  GSTIN_REGEX.test(String(gstin || '')) ? Number(String(gstin).slice(0, 2)) : null;

// ---------- Units ----------
const UNIT_MAP = {
  pcs: 'PCS', pc: 'PCS', piece: 'PCS', pieces: 'PCS',
  nos: 'NOS', no: 'NOS', number: 'NOS',
  kg: 'KGS', kgs: 'KGS', kilogram: 'KGS',
  g: 'GMS', gm: 'GMS', gms: 'GMS', gram: 'GMS',
  l: 'LTR', ltr: 'LTR', litre: 'LTR', liter: 'LTR',
  ml: 'MLT',
  m: 'MTR', mtr: 'MTR', meter: 'MTR', metre: 'MTR',
  box: 'BOX', bag: 'BAG', btl: 'BTL', bottle: 'BTL',
  pac: 'PAC', pack: 'PAC', packet: 'PAC',
  doz: 'DOZ', dozen: 'DOZ',
  set: 'SET', ton: 'TON', tonne: 'TON',
  ctn: 'CTN', carton: 'CTN', roll: 'ROL', pair: 'PRS', prs: 'PRS',
  unit: 'UNT', units: 'UNT',
};

export const unitCode = (unit) => UNIT_MAP[String(unit || '').toLowerCase().replace(/[^a-z]/g, '')] || 'OTH';

// ---------- Dates (always IST) ----------
export const formatDMY = (value) => {
  const d = new Date(value || Date.now());
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(Number.isNaN(d.getTime()) ? new Date() : d);
};

// "dd/MM/yyyy hh:mm:ss AM|PM" or "dd/MM/yyyy HH:mm:ss" or ISO
export const parseNicDate = (value) => {
  if (!value) return null;
  const s = String(value).trim();
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})\s?(AM|PM)?$/i);
  if (m) {
    let [, dd, mm, yyyy, hh, mi, ss, ap] = m;
    let h = Number(hh);
    if (ap) {
      const isPm = ap.toUpperCase() === 'PM';
      if (isPm && h < 12) h += 12;
      if (!isPm && h === 12) h = 0;
    }
    const d = new Date(`${yyyy}-${mm}-${dd}T${String(h).padStart(2, '0')}:${mi}:${ss}+05:30`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

// ---------- Encrypt / decrypt portal password ----------
const secretKey = () => {
  if (!process.env.EWB_SECRET) throw new Error('EWB_SECRET is not configured');
  return crypto.createHash('sha256').update(String(process.env.EWB_SECRET)).digest();
};

export const encryptText = (text) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const enc = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
};

export const decryptText = (payload) => {
  const [iv, tag, enc] = String(payload).split('.').map((p) => Buffer.from(p, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
};