import { CryptoHasher } from 'bun';
import { timingSafeEqual } from 'crypto';
import config from '../config/config';

const PAYU_KEY = config.payu.key;
const PAYU_SALT = config.payu.salt;

const sha512 = (s) => new CryptoHasher('sha512').update(s).digest('hex');

const fallbackEmail = (txnid) => `noemail-${txnid}@amptechnology.in`;

export function diagnosePayuHash(p = {}) {
  const g = (k) => String(p[k] ?? '');

  const build = ({ key = PAYU_KEY, withAdditional = true } = {}) => {
    let str = [
      PAYU_SALT,
      g('status'),
      '',
      '',
      '',
      '',
      '',
      g('udf5'),
      g('udf4'),
      g('udf3'),
      g('udf2'),
      g('udf1'),
      g('email'),
      g('firstname'),
      g('productinfo'),
      g('amount'),
      g('txnid'),
      key,
    ].join('|');
    if (withAdditional && p.additionalCharges) str = `${p.additionalCharges}|${str}`;
    return str;
  };

  const received = g('hash').toLowerCase();
  const check = (str) => sha512(str) === received;

  return {
    receivedKeys: Object.keys(p),
    hasHash: Boolean(p.hash),
    keyInBodyMatchesEnv: p.key === PAYU_KEY,
    keyLen: PAYU_KEY?.length,
    saltLen: PAYU_SALT?.length,
    keyHasWhitespace: PAYU_KEY !== PAYU_KEY?.trim() || PAYU_SALT !== PAYU_SALT?.trim(),
    matches: {
      standard: check(build()),
      withoutAdditionalCharges: check(build({ withAdditional: false })),
      keyFromBody: check(build({ key: g('key') })),
    },
    // salt masked, log e safe
    hashString: build().replace(PAYU_SALT, '***SALT***'),
    received,
  };
}

// key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||salt
export function generatePayuHash(p) {
  const email = p.email || fallbackEmail(p.txnid);
  return sha512(
    [
      PAYU_KEY,
      p.txnid,
      p.amount,
      p.productinfo,
      p.firstname,
      email,
      p.udf1 || '',
      p.udf2 || '',
      p.udf3 || '',
      p.udf4 || '',
      p.udf5 || '',
      '',
      '',
      '',
      '',
      '',
      PAYU_SALT,
    ].join('|')
  );
}

export function buildPayuFormData(p) {
  const amount = Number(p.amount).toFixed(2);
  const email = p.email || fallbackEmail(p.txnid);
  const data = { ...p, amount, email };
  return {
    key: PAYU_KEY,
    txnid: p.txnid,
    amount,
    productinfo: p.productinfo,
    firstname: p.firstname,
    email,
    phone: p.phone || '',
    surl: p.surl,
    furl: p.furl,
    udf1: p.udf1 || '',
    udf2: p.udf2 || '',
    udf3: p.udf3 || '',
    hash: generatePayuHash(data),
  };
}

// Response hash:
// [additionalCharges|]salt|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key
export function validatePayuResponse(p) {
  if (!p?.hash) return false;

  const parts = [
    PAYU_SALT,
    p.status ?? '',
    '', '', '', '', '', // 5 empty fields
    p.udf5 ?? '',
    p.udf4 ?? '',
    p.udf3 ?? '',
    p.udf2 ?? '',
    p.udf1 ?? '',
    p.email ?? '',
    p.firstname ?? '',
    p.productinfo ?? '',
    p.amount ?? '',
    p.txnid ?? '',
    PAYU_KEY, // never trust p.key from the request
  ];

  let str = parts.join('|');
  if (p.additionalCharges) str = `${p.additionalCharges}|${str}`;

  const expected = Buffer.from(sha512(str));
  const received = Buffer.from(String(p.hash).toLowerCase());
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function payuDebug(p = {}) {
  const need = ['key', 'txnid', 'status', 'amount', 'productinfo', 'firstname', 'email', 'hash'];
  const missing = need.filter((f) => !p[f]);
  return `missing: [${missing.join(', ')}], keyMatch: ${p.key === PAYU_KEY}, amount: ${p.amount}`;
}