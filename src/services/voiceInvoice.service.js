import axios from 'axios';
import { Product } from '../models/product.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Store } from '../models/store.model.js';
import { ApiError } from '../utils/responseHandler.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const MAX_QTY = 100000;

const PROMPT = `Convert a shopkeeper's spoken order (Bengali, Hindi or English) into JSON.
Return ONLY JSON:
{"language":"en","customerName":"","customerMobile":"","items":[{"spoken":"","name":"","quantity":null,"price":null}],"paymentMethod":"cash","paymentType":"full","paidAmount":null}
Rules:
- "language": the language the user spoke in: "bn" (Bengali, even if written in English letters), "hi" (Hindi/Hinglish) or "en" (English).
- The speech may contain repeated or stuttered words and filler words (ka, ki, ke, please, dao, quantity, qty, piece). Ignore them. Each product appears ONCE in items unless clearly named twice with different quantities.
- "spoken": only the product words, once, without quantity, unit or filler, in the same script the user used. "name": the same in English letters (পেপসি -> Pepsi, मुड़ी -> Muri).
- "quantity": a number next to words like quantity, qty, piece, pcs, box, বক্স, টা, पीस. Number words: একটা/एक=1, দুটো/दो=2, তিনটে/तीन=3 and so on. If not said, null.
- "price": ONLY if the user clearly says price words (price, rate, dam, দাম, कीमत, भाव, taka, rupee, ₹) for ONE unit. Otherwise null. A number next to quantity words is NEVER a price.
- paymentMethod: cash, upi, card, bank_transfer or cheque.
- paymentType: full, partial or unpaid.`;

// ======================================================================
// Language
// ======================================================================
const LANGS = ['bn', 'hi', 'en'];
const scriptLang = (t) =>
  /[\u0980-\u09FF]/.test(t || '') ? 'bn' : /[\u0900-\u097F]/.test(t || '') ? 'hi' : null;

const T = {
  bn: {
    or: 'নাকি',
    which: (s, names) => `কোন ${s}? ${names}?`,
    qty: (n) => `${n}, কত পরিমাণ?`,
    notFound: (s) => `${s} নামে কোনো প্রোডাক্ট পাওয়া যায়নি। সঠিক নামটা আবার বলুন, অথবা বাদ বলুন।`,
    total: (g) => `মোট ${g} টাকা।`,
    none: 'কোনো প্রোডাক্ট পাওয়া যায়নি।',
  },
  hi: {
    or: 'या',
    which: (s, names) => `कौन सा ${s}? ${names}?`,
    qty: (n) => `${n}, कितनी मात्रा?`,
    notFound: (s) => `${s} नाम का कोई प्रोडक्ट नहीं मिला। सही नाम फिर से बोलिए, या छोड़ो बोलिए।`,
    total: (g) => `कुल ${g} रुपये।`,
    none: 'कोई प्रोडक्ट नहीं मिला।',
  },
  en: {
    or: 'or',
    which: (s, names) => `Which ${s}? ${names}?`,
    qty: (n) => `${n}, how many?`,
    notFound: (s) => `No product found named ${s}. Say the correct name again, or say skip.`,
    total: (g) => `Total ${g} rupees.`,
    none: 'No product found.',
  },
};

// ======================================================================
// Text helpers
// ======================================================================
const DIGITS = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
};

// "sunrise sunrise sunrise" -> "sunrise"
const normalizeText = (text) => {
  const words = String(text || '')
    .replace(/[০-৯०-९]/g, (d) => DIGITS[d])
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ');
  return words.filter((w, i) => i === 0 || w.toLowerCase() !== words[i - 1].toLowerCase()).join(' ');
};

const STOP = new Set([
  'ka', 'ki', 'ke', 'er', 'ko', 'quantity', 'qty', 'piece', 'pieces', 'pcs', 'pc', 'nos',
  'please', 'de', 'do', 'dao', 'den', 'koro', 'chai', 'chahiye', 'bill', 'add', 'and', 'the', 'of', 'x',
  'কা', 'কি', 'কে', 'এর', 'দাও', 'দিন', 'করো', 'চাই', 'পিস', 'কোয়ান্টিটি',
  'का', 'की', 'के', 'को', 'दीजिए', 'दो', 'चाहिए', 'कृपया', 'पीस', 'क्वांटिटी',
]);

const clean = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const tokens = (s) => [...new Set(clean(s).split(' ').filter((w) => w && !STOP.has(w)))];

// ----- number words (answer bujhar jonno) -----
const NUM_WORDS = {};
const addWords = (n, list) => list.forEach((w) => (NUM_WORDS[w] = n));
addWords(1, ['এক', 'একটা', 'একটি', 'ek', 'one', 'প্রথম', 'প্রথমটা', 'প্রথমটি', 'first', 'pehla', 'pahela', 'एक', 'पहला', 'पहली', 'पहले']);
addWords(2, ['দুই', 'দুটো', 'দুটি', 'দুটা', 'দু', 'two', 'দ্বিতীয়', 'দ্বিতীয়টা', 'দ্বিতীয়টি', 'second', 'dusra', 'दो', 'दूसरा', 'दूसरी', 'दूसरे']);
addWords(3, ['তিন', 'তিনটে', 'তিনটি', 'তিনটা', 'teen', 'three', 'তৃতীয়', 'তৃতীয়টা', 'third', 'तीन', 'तीसरा', 'तीसरी']);
addWords(4, ['চার', 'চারটে', 'চারটি', 'চারটা', 'char', 'chaar', 'four', 'চতুর্থ', 'চতুর্থটা', 'fourth', 'चार', 'चौथा', 'चौथी']);
addWords(5, ['পাঁচ', 'পাঁচটা', 'পাঁচটি', 'পাচ', 'panch', 'paanch', 'five', 'পঞ্চম', 'পঞ্চমটা', 'fifth', 'पांच', 'पाँच', 'पाँचवा', 'पांचवा']);
addWords(6, ['ছয়', 'ছয়টা', 'ছটা', 'chhoy', 'six', 'छह', 'छे', 'छः']);
addWords(7, ['সাত', 'সাতটা', 'saat', 'sat', 'seven', 'सात']);
addWords(8, ['আট', 'আটটা', 'aath', 'eight', 'आठ']);
addWords(9, ['নয়', 'নয়টা', 'noy', 'nine', 'नौ']);
addWords(10, ['দশ', 'দশটা', 'dosh', 'das', 'ten', 'दस']);
addWords(1.5, ['দেড়', 'der', 'डेढ़', 'डेढ']);
addWords(2.5, ['আড়াই', 'arai', 'ढाई']);

const parseNumber = (text) => {
  const norm = normalizeText(text);
  const m = norm.match(/\d+(?:\.\d+)?/);
  if (m) return Number(m[0]);
  for (const w of clean(norm).split(' ')) if (NUM_WORDS[w] !== undefined) return NUM_WORDS[w];
  return null;
};

const SKIP_WORDS = new Set([
  'skip', 'cancel', 'remove', 'drop', 'leave',
  'বাদ', 'বাতিল', 'থাক', 'ছাড়ো', 'ছাড়', 'chhor', 'chhod',
  'छोड़ो', 'छोड़', 'छोड़ें', 'रद्द', 'हटाओ', 'रहने',
]);
const isSkipText = (text) => clean(text).split(' ').some((w) => SKIP_WORDS.has(w));
const isSkipAnswer = (a) => Boolean(a?.skip) || (a?.text && isSkipText(a.text));

// ======================================================================
// AI (OpenRouter)
// ======================================================================
const callAI = async (system, user, timeout = 15000) => {
  let content = '';
  try {
    const res = await axios.post(
      'https://openrouter.ai/api/v1/chat/completions',
      {
        model: process.env.OPENROUTER_MODEL,
        temperature: 0,
        reasoning: { effort: 'low' },
        provider: { sort: 'latency' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      },
      { headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` }, timeout }
    );
    content = res.data?.choices?.[0]?.message?.content || '';
  } catch (err) {
    console.error('[voice] AI request failed:', err.response?.data || err.message);
    throw new ApiError(502, 'Voice service is busy. Please try again.');
  }

  try {
    return JSON.parse(content.match(/\{[\s\S]*\}/)[0]);
  } catch {
    throw new ApiError(422, 'Could not understand. Please try again.');
  }
};

// user onno script e English nam bolle (সানফ্লাওয়ার / सनफ्लावर) option er sathe milay
const pickOptionByAI = async (options, text) => {
  try {
    const list = options.map((o, i) => `${i + 1}: ${o.name}`).join('\n');
    const ai = await callAI(
      `The user was asked which product they want. Options:
${list}
The answer may be Bengali, Hindi or English, possibly an English product name written in Bengali or Devanagari letters.
Return ONLY JSON: {"choice": <option number or null>}. Use null if unclear or if several options match.`,
      text,
      10000
    );
    const n = Number(ai.choice);
    return Number.isInteger(n) && n >= 1 && n <= options.length ? n : null;
  } catch {
    return null;
  }
};

// ======================================================================
// Product matching
// ======================================================================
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

const wordSim = (a, b) => {
  if (a === b) return 1;
  if (a.length < 4 || b.length < 4) return 0;
  const sim = 1 - distance(a, b) / Math.max(a.length, b.length);
  return sim >= 0.75 ? sim : 0;
};

const coverage = (from, to) =>
  from.length ? from.reduce((sum, w) => sum + Math.max(0, ...to.map((t) => wordSim(w, t))), 0) / from.length : 0;

const matchProduct = (products, queries) => {
  const qs = queries.map(tokens).filter((t) => t.length);
  if (!qs.length) return { product: null, options: [] };

  const scored = products
    .map((p) => {
      const n = tokens(p.name);
      let s = 0;
      let qc = 0;
      for (const q of qs) {
        const c = coverage(q, n);
        const score = 0.65 * c + 0.35 * coverage(n, q);
        if (score > s) {
          s = score;
          qc = c;
        }
      }
      return { p, s, qc };
    })
    .filter((x) => x.s >= 0.6)
    .sort((a, b) => b.s - a.s);

  if (!scored.length) return { product: null, options: [] };

  const top = scored.filter((x) => x.s >= scored[0].s - 0.05);

  if (top.length === 1 && top[0].qc >= 0.99) return { product: top[0].p, options: [] };
  if (top.length === 1 && top[0].s >= 0.8) return { product: top[0].p, options: [] };

  // ekadhik mile gese (jemon "oil") -> user ke jiggesh korte hobe
  return { product: null, options: scored.slice(0, 5).map((x) => x.p) };
};

// ======================================================================
// Questions
// ======================================================================
const speakText = (q, lang) => {
  const t = T[lang] || T.en;
  if (q.type === 'choose_product') {
    const names = q.options.map((o) => o.name);
    const joined = names.length < 2 ? names[0] || '' : `${names.slice(0, -1).join(', ')} ${t.or} ${names[names.length - 1]}`;
    return t.which(q.spoken, joined);
  }
  if (q.type === 'ask_quantity') return t.qty(q.name);
  return t.notFound(q.spoken);
};

const askQuantityQuestion = (ctx, p, spoken, price, attempt = 0) => ({
  id: `${ctx.prefix}${++ctx.n}`,
  type: 'ask_quantity',
  spoken,
  productId: String(p._id),
  name: p.name,
  price,
  attempt,
  options: [],
});

// quantity bola na thakle 1 dhora hoy
const readQty = (raw) => {
  if (raw === null || raw === undefined || raw === '') return 1;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 1;
};

const classify = (products, label, queries, qty, price, ctx, attempt = 0) => {
  const { product: p, options } = matchProduct(products, queries);

  if (!p) {
    return {
      question: {
        id: `${ctx.prefix}${++ctx.n}`,
        type: options.length ? 'choose_product' : 'not_found',
        spoken: label,
        quantity: qty > 0 && qty <= MAX_QTY ? qty : 1,
        price,
        attempt,
        options: options.map((o) => ({ productId: String(o._id), name: o.name })),
      },
    };
  }

  // user nije ekta ojuktik sonkha (0, onek boro) bolle tobei jiggesh korbo
  if (!(qty > 0) || qty > MAX_QTY) return { question: askQuantityQuestion(ctx, p, label, price, attempt) };

  return { line: { p, qty, price } };
};

// ======================================================================
// Invoice assemble
// ======================================================================
const nextInvoiceNumber = async (store) => {
  const now = new Date();
  const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${String(y).slice(-2)}${String(y + 1).slice(-2)}`;

  const last = await Invoice.findOne({ store: store._id }).sort({ createdAt: -1 }).select('invoiceNumber').lean();
  const [, lastFy, seq] = last?.invoiceNumber?.split('-') || [];

  const next = lastFy === fy ? Number(seq) + 1 : lastFy ? 1 : store.settings?.invoiceStartNumber || 1;
  return `${store.settings?.invoicePrefix || 'INV'}-${fy}-${next}`;
};

const addLine = (resolved, p, qty, price) => {
  const key = String(p._id);
  if (resolved.has(key)) {
    const r = resolved.get(key);
    r.qty = Math.round((r.qty + qty) * 1000) / 1000;
    if (price) r.price = price;
  } else {
    resolved.set(key, { p, qty, price });
  }
};

const assembleInvoice = async (store, resolved, meta) => {
  const warnings = [];
  const items = [];
  let subTotal = 0;
  let gstTotal = 0;

  for (const { p, qty, price: spokenPrice } of resolved.values()) {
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
    meta.paymentType === 'unpaid' ? 0
    : meta.paymentType === 'partial' ? Math.min(Math.max(0, Number(meta.paidAmount) || 0), grandTotal)
    : grandTotal;

  if (paid < grandTotal && !meta.customerName && !meta.customerMobile) {
    warnings.push('For outstanding enter customer name');
  }

  return {
    warnings,
    invoice: {
      invoiceNumber: await nextInvoiceNumber(store),
      customerName: meta.customerName || '',
      customerMobile: meta.customerMobile || '',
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
      paymentMethod: meta.paymentMethod || 'cash',
    },
  };
};

const speakSummary = (invoice, lang) => {
  const t = T[lang] || T.en;
  if (!invoice.items.length) return t.none;
  return `${invoice.items.map((i) => `${i.name} ${i.quantity}`).join(', ')}। ${t.total(invoice.grandTotal)}`;
};

const packDraft = ({ invoice, questions, resolved, meta, unresolved, lang }) => {
  questions.forEach((q) => {
    q.speak = speakText(q, lang);
    q.question = q.speak; // screen e dekhanor jonno (optional)
  });

  return {
    lang,
    needsAnswer: questions.length > 0,
    questions, // app prothom ta mukhe jiggesh korbe
    lines: [...resolved.values()].map((r) => ({ productId: String(r.p._id), quantity: r.qty, price: r.price })),
    meta: { ...meta, lang },
    speakSummary: questions.length ? '' : speakSummary(invoice, lang),
    unresolved: [...questions.map((q) => q.question), ...unresolved],
    invoice,
  };
};

const loadProducts = (storeId) =>
  Product.find({ store: storeId, status: 'active' })
    .select('name hsn unit mrp sellingPrice gstRate isTaxInclusive discountType discountPercentage discountPrice')
    .lean();

// ======================================================================
// 1) Prothom bar: user er kotha theke draft
// ======================================================================
export const buildVoiceDraft = async (storeId, rawText) => {
  const t0 = Date.now();
  const text = normalizeText(rawText);

  const [ai, store, products] = await Promise.all([
    callAI(PROMPT, text).then((r) => {
      console.log(`[voice] AI: ${Date.now() - t0}ms | "${text}" =>`, JSON.stringify(r));
      return r;
    }),
    Store.findById(storeId).lean(),
    loadProducts(storeId),
  ]);

  if (!store) throw new ApiError(404, 'Store not found');

  // bhasha: age lekhar script, na hole AI er dhorano bhasha
  const lang = scriptLang(text) || (LANGS.includes(ai.language) ? ai.language : 'en');

  const ctx = { prefix: 'q', n: 0 };
  const questions = [];
  const resolved = new Map();

  for (const row of (ai.items || []).slice(0, 30)) {
    const label = row.spoken || row.name || 'unknown item';
    const qty = readQty(row.quantity); // bola na thakle 1
    const price = Number(row.price) > 0 ? Number(row.price) : null;

    const r = classify(products, label, [row.name, row.spoken], qty, price, ctx);
    if (r.question) questions.push(r.question);
    else addLine(resolved, r.line.p, r.line.qty, r.line.price);
  }

  const meta = {
    customerName: ai.customerName || '',
    customerMobile: ai.customerMobile || '',
    paymentMethod: ai.paymentMethod || 'cash',
    paymentType: ai.paymentType || 'full',
    paidAmount: ai.paidAmount ?? null,
  };

  const { invoice, warnings } = await assembleInvoice(store, resolved, meta);
  if (!invoice.items.length && !questions.length) warnings.push('No product understood. Please try again.');

  console.log(`[voice] total: ${Date.now() - t0}ms | lang=${lang}`);
  return packDraft({ invoice, questions, resolved, meta, unresolved: warnings, lang });
};

// ======================================================================
// 2) Prosner uttor
// ======================================================================
const interpretChoice = async (q, a) => {
  const options = q.options || [];

  if (a.productId) return options.find((x) => x.productId === String(a.productId)) || null;
  if (a.choice) return options[Number(a.choice) - 1] || null;
  if (!a.text) return null;

  // 1) nam diye
  const qt = tokens(a.text);
  if (qt.length) {
    const scores = options.map((o) => coverage(qt, tokens(o.name)));
    const best = Math.max(...scores);
    const winners = scores.filter((s) => s >= best - 0.001).length;
    if (best >= 0.7 && winners === 1) return options[scores.indexOf(best)];
  }

  // 2) nombor / prothom-ditio diye
  const n = parseNumber(a.text);
  if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1];

  // 3) AI fallback (onno script e English nam)
  const k = await pickOptionByAI(options, a.text);
  return k ? options[k - 1] : null;
};

const interpretQty = (a) => {
  const q = a.quantity !== undefined ? Number(a.quantity) : parseNumber(a.text);
  return q > 0 && q <= MAX_QTY ? q : null;
};

// uttor er bhasha: script dekhe, Latin hole English, na hole ager bhasha
const answerLang = (answers, fallback) => {
  for (const a of answers) {
    const s = scriptLang(a.text);
    if (s) return s;
    if (/[a-z]/i.test(a.text || '')) return 'en';
  }
  return LANGS.includes(fallback) ? fallback : 'en';
};

/**
 * answers: [{ id, text }] | [{ id, choice }] | [{ id, productId }] | [{ id, quantity }] | [{ id, skip:true }]
 */
export const resolveVoiceDraft = async (storeId, { lines = [], meta = {}, questions = [], answers = [] }) => {
  const [store, products] = await Promise.all([Store.findById(storeId).lean(), loadProducts(storeId)]);
  if (!store) throw new ApiError(404, 'Store not found');

  const lang = answerLang(answers, meta.lang);
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const resolved = new Map();
  const stillOpen = [];
  const warnings = [];
  const ctx = { prefix: `r${Date.now().toString(36)}`, n: 0 };

  for (const l of lines.slice(0, 30)) {
    const p = byId.get(String(l.productId));
    const qty = Number(l.quantity);
    if (p && qty > 0 && qty <= MAX_QTY) addLine(resolved, p, qty, Number(l.price) > 0 ? Number(l.price) : null);
  }

  for (const q of questions.slice(0, 30)) {
    const a = answers.find((x) => x.id === q.id);
    const price = Number(q.price) > 0 ? Number(q.price) : null;
    const attempt = Number(q.attempt) || 0;

    if (!a) {
      stillOpen.push(q);
      continue;
    }
    if (isSkipAnswer(a)) continue;

    if (attempt >= 3) {
      warnings.push(`${q.spoken || q.name}: skipped`);
      continue;
    }

    if (q.type === 'choose_product') {
      const option = await interpretChoice(q, a);
      const p = option && byId.get(String(option.productId));

      if (!p) {
        stillOpen.push({ ...q, attempt: attempt + 1 });
        continue;
      }
      const qty = Number(q.quantity);
      addLine(resolved, p, qty > 0 && qty <= MAX_QTY ? qty : 1, price);
      continue;
    }

    if (q.type === 'ask_quantity') {
      const p = byId.get(String(q.productId));
      const qty = interpretQty(a);
      if (!p || !qty) {
        stillOpen.push({ ...q, attempt: attempt + 1 });
        continue;
      }
      addLine(resolved, p, qty, price);
      continue;
    }

    // not_found: user notun nam bolche
    const newName = String(a.text || '').trim();
    if (!newName) {
      stillOpen.push({ ...q, attempt: attempt + 1 });
      continue;
    }
    const r = classify(products, newName, [newName], readQty(q.quantity), price, ctx, attempt + 1);
    if (r.question) stillOpen.push(r.question);
    else addLine(resolved, r.line.p, r.line.qty, r.line.price);
  }

  const m = {
    customerName: meta.customerName || '',
    customerMobile: meta.customerMobile || '',
    paymentMethod: meta.paymentMethod || 'cash',
    paymentType: meta.paymentType || 'full',
    paidAmount: meta.paidAmount ?? null,
  };

  const { invoice, warnings: w2 } = await assembleInvoice(store, resolved, m);
  return packDraft({ invoice, questions: stillOpen, resolved, meta: m, unresolved: [...warnings, ...w2], lang });
};