import { CryptoHasher } from 'bun';
import config from './src/config/config';

const p = {
  key: config.payu.key,
  txnid: 'txn_1797509238184',
  status: 'success',
  mode: 'UPI',
  amount: '5900',
  productinfo: 'Test Plan',
  firstname: 'Test Store',
  email: 'test@example.com',
  udf1: '6b23c0e7c1bc55e4ba1a74a3',
  udf2: '69e2194e34d9fbc74be838e6',
  udf3: 'normal',
};

const str = `${config.payu.salt}|${p.status}||||||||${p.udf3}|${p.udf2}|${p.udf1}|${p.email}|${p.firstname}|${p.productinfo}|${p.amount}|${p.txnid}|${p.key}`;
p.hash = new CryptoHasher('sha512').update(str).digest('hex');

console.log(Object.entries(p).map(([k, v]) => `${k}:${v}`).join('\n'));