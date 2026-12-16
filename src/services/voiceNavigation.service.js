import { callAI } from './voiceInvoice.service.js';

// ======================================================================
// Screens  (path gulo tomar frontend route onujayi change koro)
// strong = ei screen er dorkari keyword (weight 3)
// weak   = sahayyo keyword (weight 1)
// dates  = true hole "this month" ityadi theke from/to pathano hobe
// ======================================================================
const REPORT_WORDS = ['report', 'reports', 'রিপোর্ট', 'রিপোট', 'रिपोर्ट', 'hisab', 'হিসাব', 'हिसाब'];
const GST_WORDS = ['gst', 'জিএসটি', 'जीएसटी'];

const SCREENS = {
  sales_report: {
    path: '/reports/gst-sales',
    dates: true,
    feature: 'reports',
    title: { en: 'Sales Report', bn: 'বিক্রয় রিপোর্ট', hi: 'बिक्री रिपोर्ट' },
    ai: 'GST sales report (sale report, bikri report)',
    strong: ['sale', 'sales', 'sell', 'sold', 'bikri', 'bikroy', 'বিক্রি', 'বিক্রয়', 'बिक्री'],
    weak: [...REPORT_WORDS, ...GST_WORDS],
  },
  purchase_report: {
    path: '/reports/gst-purchase',
    dates: true,
    feature: 'reports',
    title: { en: 'Purchase Report', bn: 'ক্রয় রিপোর্ট', hi: 'खरीद रिपोर्ट' },
    ai: 'GST purchase report (purchase report, kharid report)',
    strong: ['purchase', 'buy', 'bought', 'kena', 'kharid', 'khareed', 'ক্রয়', 'কেনা', 'কেনাকাটা', 'खरीद', 'खरीदारी'],
    weak: [...REPORT_WORDS, ...GST_WORDS],
  },
  profit_loss: {
    path: '/reports/profit-loss',
    dates: true,
    feature: 'reports',
    title: { en: 'Profit & Loss', bn: 'লাভ-ক্ষতি', hi: 'मुनाफा-नुकसान' },
    ai: 'Profit and loss report',
    strong: ['profit', 'loss', 'pnl', 'nafa', 'labh', 'lav', 'লাভ', 'ক্ষতি', 'মুনাফা', 'मुनाफा', 'नफा', 'फायदा', 'नुकसान'],
    weak: REPORT_WORDS,
  },
  stock_report: {
    path: '/reports/stock',
    dates: false,
    feature: 'reports',
    title: { en: 'Stock Report', bn: 'স্টক রিপোর্ট', hi: 'स्टॉक रिपोर्ट' },
    ai: 'Item stock / inventory report',
    strong: ['stock', 'inventory', 'স্টক', 'মজুত', 'स्टॉक', 'स्टाक'],
    weak: REPORT_WORDS,
  },
  product_wise: {
    path: '/reports/product-wise',
    dates: true,
    feature: 'reports',
    title: { en: 'Product Wise Report', bn: 'প্রোডাক্ট ওয়াইজ রিপোর্ট', hi: 'प्रोडक्ट वाइज रिपोर्ट' },
    ai: 'Product wise / item wise sales report',
    strong: ['product wise', 'item wise', 'productwise', 'itemwise', 'প্রোডাক্ট ওয়াইজ', 'आइटम वाइज', 'प्रोडक्ट वाइज'],
    weak: REPORT_WORDS,
  },
  customer_report: {
    path: '/reports/customer-wise',
    dates: true,
    feature: 'reports',
    title: { en: 'Customer Report', bn: 'কাস্টমার রিপোর্ট', hi: 'कस्टमर रिपोर्ट' },
    ai: 'Customer wise report',
    strong: ['customer', 'customers', 'customerwise', 'কাস্টমার', 'গ্রাহক', 'कस्टमर', 'ग्राहक'],
    weak: REPORT_WORDS,
  },
  due_collection: {
    path: '/reports/due-collection',
    dates: true,
    feature: 'reports',
    title: { en: 'Due Collection', bn: 'বাকি আদায়', hi: 'बकाया वसूली' },
    ai: 'Due / outstanding collection report (baki)',
    strong: ['due', 'dues', 'baki', 'bakir', 'outstanding', 'pending', 'collection', 'বাকি', 'বকেয়া', 'बकाया', 'बाकी', 'उधार', 'उधारी'],
    weak: REPORT_WORDS,
  },
  cancelled_report: {
    path: '/reports/cancelled',
    dates: true,
    feature: 'reports',
    title: { en: 'Cancelled Sales', bn: 'বাতিল বিক্রয়', hi: 'रद्द बिक्री' },
    ai: 'Cancelled invoices / sales report',
    strong: ['cancel', 'cancelled', 'canceled', 'cancellation', 'বাতিল', 'ক্যান্সেল', 'ক্যানসেল', 'रद्द', 'कैंसिल'],
    weak: REPORT_WORDS,
  },
  transactions: {
    path: '/transactions',
    dates: true,
    feature: null,
    title: { en: 'Transactions', bn: 'লেনদেন', hi: 'लेनदेन' },
    ai: 'Payment transactions list',
    strong: ['transaction', 'transactions', 'payment', 'payments', 'লেনদেন', 'ট্রানজ্যাকশন', 'पेमेंट', 'भुगतान', 'लेनदेन', 'ट्रांजैक्शन'],
    weak: [],
  },
  create_invoice: {
    path: '/invoices/create',
    dates: false,
    feature: null,
    title: { en: 'New Invoice', bn: 'নতুন ইনভয়েস', hi: 'नया इनवॉइस' },
    ai: 'Create a new invoice / bill',
    strong: [
      'new invoice', 'create invoice', 'new bill', 'create bill', 'bill banao', 'invoice banao',
      'নতুন বিল', 'নতুন ইনভয়েস', 'বিল বানাও', 'नया बिल', 'बिल बनाओ', 'नया इनवॉइस',
    ],
    weak: [],
  },
};

const DEFAULT_OPTIONS = ['sales_report', 'purchase_report', 'profit_loss', 'stock_report'];

// ======================================================================
// Language / messages
// ======================================================================
const scriptLang = (t) =>
  /[\u0980-\u09FF]/.test(t || '') ? 'bn' : /[\u0900-\u097F]/.test(t || '') ? 'hi' : 'en';

const T = {
  bn: {
    open: (s) => `${s} খুলছি।`,
    which: (names) => `কোনটা খুলব? ${names}?`,
    or: 'নাকি',
    none: 'কোন পেজ বুঝতে পারিনি। যেমন বলুন: সেলস রিপোর্ট বা পারচেজ রিপোর্ট।',
  },
  hi: {
    open: (s) => `${s} खोल रहे हैं।`,
    which: (names) => `कौन सा खोलूँ? ${names}?`,
    or: 'या',
    none: 'कौन सा पेज है समझ नहीं आया। जैसे बोलिए: सेल्स रिपोर्ट या परचेज रिपोर्ट।',
  },
  en: {
    open: (s) => `Opening ${s}.`,
    which: (names) => `Which one should I open? ${names}?`,
    or: 'or',
    none: "I couldn't understand which page. Try saying: sales report or purchase report.",
  },
};

const joinNames = (names, or) =>
  names.length < 2 ? names[0] || '' : `${names.slice(0, -1).join(', ')} ${or} ${names[names.length - 1]}`;

// ======================================================================
// Text matching
// ======================================================================
const clean = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const isLatin = (s) => /^[a-z0-9 ]+$/i.test(s);

// Latin: whole word (4+ char hole prefix o cholbe: sale -> sales)
// Bengali/Hindi: suffix lege thake (বিক্রির, रिपोर्टटा) tai substring
const has = (text, tokens, kw) => {
  const k = clean(kw);
  if (!k) return false;
  if (k.includes(' ')) return text.includes(k);
  if (isLatin(k)) return tokens.some((t) => t === k || (k.length >= 4 && t.startsWith(k)));
  return text.includes(k);
};

const countHits = (text, tokens, list) => list.filter((kw) => has(text, tokens, kw)).length;

// ======================================================================
// Date period (IST)
// ======================================================================
const PERIODS = [
  // lombaa/specific agey, tarpor chhoto
  ['financial_year', ['financial year', 'fy', 'আর্থিক বছর', 'वित्त वर्ष']],
  ['last_year', ['last year', 'gato bochor', 'গত বছর', 'पिछले साल', 'पिछला साल']],
  ['this_year', ['this year', 'ei bochor', 'is saal', 'এই বছর', 'इस साल', 'इस वर्ष']],
  ['last_month', ['last month', 'previous month', 'pichle mahine', 'gato mash', 'gato mas', 'গত মাস', 'पिछले महीने', 'पिछला महीना']],
  ['this_month', ['this month', 'current month', 'is mahine', 'ei mash', 'ei mas', 'এই মাস', 'इस महीने', 'इस माह']],
  ['last_week', ['last week', 'pichle hafte', 'gato saptaho', 'গত সপ্তাহ', 'पिछले हफ्ते', 'पिछले सप्ताह']],
  ['this_week', ['this week', 'is hafte', 'ei saptaho', 'এই সপ্তাহ', 'इस हफ्ते', 'इस सप्ताह']],
  ['yesterday', ['yesterday', 'gotokal', 'gatokal', 'গতকাল', 'बीते कल']],
  ['today', ['today', 'aaj', 'আজ', 'आज']],
];

const mk = (y, m, d) => new Date(Date.UTC(y, m, d));
const fmt = (d) => d.toISOString().slice(0, 10);

const rangeFor = (period) => {
  const n = new Date(Date.now() + 330 * 60 * 1000); // IST
  const y = n.getUTCFullYear();
  const m = n.getUTCMonth();
  const d = n.getUTCDate();
  const monOffset = (n.getUTCDay() + 6) % 7; // week Monday theke

  switch (period) {
    case 'today': return [mk(y, m, d), mk(y, m, d)];
    case 'yesterday': return [mk(y, m, d - 1), mk(y, m, d - 1)];
    case 'this_week': return [mk(y, m, d - monOffset), mk(y, m, d)];
    case 'last_week': return [mk(y, m, d - monOffset - 7), mk(y, m, d - monOffset - 1)];
    case 'this_month': return [mk(y, m, 1), mk(y, m, d)];
    case 'last_month': return [mk(y, m - 1, 1), mk(y, m, 0)];
    case 'this_year': return [mk(y, 0, 1), mk(y, m, d)];
    case 'last_year': return [mk(y - 1, 0, 1), mk(y - 1, 11, 31)];
    case 'financial_year': {
      const sy = m >= 3 ? y : y - 1;
      return [mk(sy, 3, 1), mk(sy + 1, 2, 31)];
    }
    default: return null;
  }
};

const detectPeriod = (text, tokens) => {
  for (const [period, words] of PERIODS) {
    if (words.some((w) => has(text, tokens, w))) {
      const r = rangeFor(period);
      return r ? { period, from: fmt(r[0]), to: fmt(r[1]) } : null;
    }
  }
  return null;
};

// ======================================================================
// AI fallback (shudhu confuse hole)
// ======================================================================
const pickByAI = async (text, keys) => {
  try {
    const list = keys.map((k) => `${k}: ${SCREENS[k].ai}`).join('\n');
    const ai = await callAI(
      `A shopkeeper said (Bengali, Hindi or English) which screen of a billing app to open.
Screens:
${list}
Return ONLY JSON: {"screen":"<key or null>"}. Use null if unclear or if several screens could match.`,
      text,
      8000
    );
    return keys.includes(ai.screen) ? ai.screen : null;
  } catch {
    return null;
  }
};

// ======================================================================
// Main
// ======================================================================
const buildResult = (lang, key, period) => {
  const s = SCREENS[key];
  const title = s.title[lang] || s.title.en;
  return {
    found: true,
    lang,
    screen: key,
    title,
    path: s.path,
    feature: s.feature, // frontend e plan/feature check korte chaile
    params: s.dates && period ? { period: period.period, from: period.from, to: period.to } : {},
    options: [],
    speak: T[lang].open(title),
  };
};

const buildAsk = (lang, keys) => {
  const options = keys.map((k) => ({ screen: k, title: SCREENS[k].title[lang] || SCREENS[k].title.en }));
  return {
    found: false,
    lang,
    screen: null,
    options,
    speak: T[lang].which(joinNames(options.map((o) => o.title), T[lang].or)),
  };
};

export const resolveVoiceNavigation = async (rawText) => {
  const text = clean(rawText);
  const tokens = text.split(' ').filter(Boolean);
  const lang = scriptLang(rawText);
  const period = detectPeriod(text, tokens);

  // 1) local scoring
  const scored = Object.entries(SCREENS)
    .map(([key, s]) => {
      const strong = countHits(text, tokens, s.strong);
      const weak = countHits(text, tokens, s.weak);
      return { key, strong, score: strong * 3 + weak };
    })
    .filter((x) => x.strong > 0)
    .sort((a, b) => b.score - a.score);

  // clear winner
  if (scored.length && (scored.length === 1 || scored[0].score > scored[1].score)) {
    return buildResult(lang, scored[0].key, period);
  }

  // 2) tie ba kono strong match nei -> AI
  const candidates = scored.length ? scored.filter((x) => x.score === scored[0].score).map((x) => x.key) : Object.keys(SCREENS);
  const aiKey = await pickByAI(rawText, candidates);
  if (aiKey) return buildResult(lang, aiKey, period);

  // 3) ekhono bujhini -> user ke jiggesh
  if (scored.length) return buildAsk(lang, candidates.slice(0, 4));
  return { ...buildAsk(lang, DEFAULT_OPTIONS), speak: T[lang].none };
};