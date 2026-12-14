import axios from 'axios';
import { Product } from '../models/product.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Store } from '../models/store.model.js';
import { ApiError } from '../utils/responseHandler.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const PROMPT = `Convert a shopkeeper's spoken order (Bengali, Hindi or English) into JSON.
Return ONLY JSON:
{"customerName":"","customerMobile":"","items":[{"spoken":"","name":"","quantity":null,"price":null}],"paymentMethod":"cash","paymentType":"full","paidAmount":null}
Rules:
- "spoken": product words as said, without quantity or unit. "name": the same in English letters (পেপসি -> Pepsi, মুড়ি -> Muri).
- Number words: একটা=1, দুটো/দুই=2, তিনটে=3 and so on. If not said, null.
- "price": price of ONE unit, only if said.
- paymentMethod: cash, upi, card, bank_transfer or cheque.
- paymentType: full, partial or unpaid.`;

const askAI = async (text) => {
  const res = await axios.post(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      model: process.env.OPENROUTER_MODEL,
      temperature: 0,
      reasoning: { effort: 'low' }, // kom chinta, druto uttor
      provider: { sort: 'latency' }, // druto provider age
      messages: [
        { role: 'system', content: PROMPT },
        { role: 'user', content: text },
      ],
    },
    {
      headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
      timeout: 15000,
    }
  );

  const content = res.data?.choices?.[0]?.message?.content || '';
  try {
    return JSON.parse(content.match(/\{[\s\S]*\}/)[0]);
  } catch {
    throw new ApiError(422, 'Could not understand. Please try again.');
  }
};

const clean = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

const distance = (a, b) => {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
};

const score = (query, productName) => {
  const q = clean(query);
  const n = clean(productName);
  if (!q || !n) return 0;
  if (q.replace(/ /g, '') === n.replace(/ /g, '')) return 1;
  const words = n.split(' ');
  if (q.split(' ').every((w) => words.includes(w))) return 0.9;
  if (q.length < 4) return 0;
  return 1 - distance(q, n) / Math.max(q.length, n.length);
};

const matchProduct = (products, queries) => {
  const scored = products
    .map((p) => ({ p, s: Math.max(...queries.map((q) => score(q, p.name))) }))
    .filter((x) => x.s >= 0.6)
    .sort((a, b) => b.s - a.s);

  if (!scored.length) return { product: null, options: [] };

  const top = scored.filter((x) => x.s >= scored[0].s - 0.05);
  if (scored[0].s >= 0.8 && top.length === 1) return { product: top[0].p, options: [] };

  return { product: null, options: top.slice(0, 5).map((x) => x.p.name) };
};

const nextInvoiceNumber = async (store) => {
  const now = new Date();
  const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${String(y).slice(-2)}${String(y + 1).slice(-2)}`;

  const last = await Invoice.findOne({ store: store._id }).sort({ createdAt: -1 }).select('invoiceNumber').lean();
  const [, lastFy, seq] = last?.invoiceNumber?.split('-') || [];

  const next = lastFy === fy ? Number(seq) + 1 : lastFy ? 1 : store.settings?.invoiceStartNumber || 1;
  return `${store.settings?.invoicePrefix || 'INV'}-${fy}-${next}`;
};

export const buildVoiceDraft = async (storeId, text) => {
  const t0 = Date.now();

  const [ai, store, products] = await Promise.all([
    askAI(text).then((r) => {
      console.log(`[voice] AI: ${Date.now() - t0}ms`, JSON.stringify(r));
      return r;
    }),
    Store.findById(storeId).lean(),
    Product.find({ store: storeId, status: 'active' })
      .select('name hsn unit mrp sellingPrice gstRate isTaxInclusive discountType discountPercentage discountPrice')
      .lean(),
  ]);

  if (!store) throw new ApiError(404, 'Store not found');

  const items = [];
  const unresolved = [];
  let subTotal = 0;
  let gstTotal = 0;

  for (const row of ai.items || []) {
    const { product: p, options } = matchProduct(products, [row.name, row.spoken]);
    const qty = Number(row.quantity);

    if (!p) {
      unresolved.push(
        options.length
          ? `${row.spoken}: Which product ? ${options.join(', ')}`
          : `${row.spoken}: Product not found`
      );
      continue;
    }

    if (!(qty > 0)) {
      unresolved.push(`${p.name}: Please enter quantity`);
      continue;
    }

    const spokenPrice = Number(row.price) > 0 ? Number(row.price) : null;
    const price = spokenPrice ?? Number(p.sellingPrice || 0);
    const gst = Number(p.gstRate || 0);
    const discount = spokenPrice
      ? 0
      : p.discountType === 'percentage'
        ? (price * Number(p.discountPercentage || 0)) / 100
        : Number(p.discountPrice || 0);
    const net = Math.max(0, price - discount) * qty;
    const total = round2(p.isTaxInclusive ? net : net * (1 + gst / 100));

    subTotal += total;
    gstTotal += total - total / (1 + gst / 100);

    items.push({
      product: String(p._id),
      productId: String(p._id),
      name: p.name,
      hsn: p.hsn || '',
      unit: p.unit || 'PCS',
      mrp: p.mrp || null,
      sellingPrice: price,
      gstRate: gst,
      isTaxInclusive: Boolean(p.isTaxInclusive),
      quantity: qty,
      discount: round2(discount),
      total,
    });
  }

  const grandTotal = Math.round(subTotal);
  const paid =
    ai.paymentType === 'unpaid' ? 0
    : ai.paymentType === 'partial' ? Math.min(Math.max(0, Number(ai.paidAmount) || 0), grandTotal)
    : grandTotal;

  if (paid < grandTotal && !ai.customerName && !ai.customerMobile) {
    unresolved.push('For outstanding enter customer name');
  }

  const invoiceNumber = await nextInvoiceNumber(store);
  console.log(`[voice] total: ${Date.now() - t0}ms`);

  return {
    unresolved,
    invoice: {
      invoiceNumber,
      customerName: ai.customerName || '',
      customerMobile: ai.customerMobile || '',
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
      paymentMethod: ai.paymentMethod || 'cash',
    },
  };
};