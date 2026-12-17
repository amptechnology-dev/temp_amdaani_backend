import { CryptoHasher } from 'bun';
import config from '../config/config';

const PAYU_KEY = config.payu.key;
const PAYU_SALT = config.payu.salt;

const sha512 = (s) => new CryptoHasher('sha512').update(s).digest('hex');

export function generatePayuHash(p) {
  const email = p.email || `noemail-${p.txnid}@amptechnology.in`;
  return sha512(
    `${PAYU_KEY}|${p.txnid}|${p.amount}|${p.productinfo}|${p.firstname}|${email}|${p.udf1 || ''}|${p.udf2 || ''}|${p.udf3 || ''}||||||||${PAYU_SALT}`
  );
}

export function buildPayuFormData(p) {
  return {
    key: PAYU_KEY,
    txnid: p.txnid,
    amount: p.amount,
    productinfo: p.productinfo,
    firstname: p.firstname,
    email: p.email || `noemail-${p.txnid}@amptechnology.in`,
    phone: p.phone || '',
    surl: p.surl,
    furl: p.furl,
    udf1: p.udf1 || '',
    udf2: p.udf2 || '',
    udf3: p.udf3 || '',
    hash: generatePayuHash(p),
  };
}

export function validatePayuResponse(p) {
  if (!p?.hash) return false;
  const { udf1 = '', udf2 = '', udf3 = '', udf4 = '', udf5 = '' } = p;
  let str = `${PAYU_SALT}|${p.status}||||||${udf5}|${udf4}|${udf3}|${udf2}|${udf1}|${p.email}|${p.firstname}|${p.productinfo}|${p.amount}|${p.txnid}|${p.key}`;
  if (p.additionalCharges) str = `${p.additionalCharges}|${str}`;
  return sha512(str) === String(p.hash).toLowerCase();
}

export function payuDebug(p = {}) {
  const need = ['key', 'txnid', 'status', 'amount', 'productinfo', 'firstname', 'email', 'hash'];
  const missing = need.filter((f) => !p[f]);
  return `missing: [${missing.join(', ')}], keyMatch: ${p.key === PAYU_KEY}, amount: ${p.amount}`;
}