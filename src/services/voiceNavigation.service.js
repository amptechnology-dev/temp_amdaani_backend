import { callAI, audioMime, AUDIO_MODEL, TEXT_MODEL } from './voiceCommon.service.js';

// ======================================================================
// Screens = route names of the mobile app (Amdaani navigation guide)
// t = title, d = meaning (for the AI)
// tab   = lives inside MainTabs -> navigate('MainTabs', { screen: key })
// plan  = the app checks the store plan before opening it
// dates = accepts period / from / to
// ======================================================================
const SCREENS = {
  // ---- tabs ----
  Dashboard: { t: 'Dashboard', d: 'home / dashboard / business summary', tab: true },
  Invoice: { t: 'Invoices', d: 'list of all invoices / bills / sales entries', tab: true },
  Menu: { t: 'Menu', d: 'main menu / more options', tab: true },

  // ---- quick actions ----
  NewSale: { t: 'New Sale', d: 'create a new sale / bill / invoice (bill banao, sale koro)' },
  AddItem: { t: 'Add Item', d: 'add a new product / item' },
  Purchase: { t: 'New Purchase', d: 'create a new purchase / buy entry (kena, kharid)', plan: true },
  AddParty: { t: 'Add Party', d: 'add a new customer / party' },
  AddVendor: { t: 'Add Vendor', d: 'add a new vendor / supplier', plan: true },
  VoiceInvoice: { t: 'Voice Invoice', d: 'make a bill by speaking' },
  NewOrder: { t: 'New Order', d: 'create a new order' },
  Orders: { t: 'Orders', d: 'list of orders' },
  PendingOrders: { t: 'Pending Orders', d: 'orders that are still pending' },
  Quotations: { t: 'Quotations', d: 'quotations / estimates list' },

  // ---- lists ----
  Itemlist: { t: 'Items', d: 'list of products / items' },
  Stocks: { t: 'Stocks', d: 'stock list / current stock of items', plan: true },
  PartyList: { t: 'Parties', d: 'list of customers / parties' },
  VendorList: { t: 'Vendors', d: 'list of vendors / suppliers', plan: true },
  Expenses: { t: 'Expenses', d: 'expenses list / kharcha', dates: true },
  Transactions: { t: 'Transactions', d: 'sale and purchase transactions / payments received and paid', plan: true, dates: true },
  AllTransactions: { t: 'All Transactions', d: 'all recent transactions', dates: true },

  // ---- reports ----
  Report: { t: 'Reports', d: 'reports menu (only when no specific report is named)', plan: true },
  SalesReport: { t: 'Sales Report', d: 'sales report / bikri report / sale hisab', plan: true, dates: true },
  PurchaseReport: { t: 'Purchase Report', d: 'purchase report / kena / kharid report', plan: true, dates: true },
  ProfitLossReport: { t: 'Profit & Loss', d: 'profit and loss report / labh loss', plan: true, dates: true },
  GstReport: { t: 'GST Report', d: 'GST / tax report', plan: true, dates: true },
  StockReport: { t: 'Stock Report', d: 'stock / inventory report', plan: true },
  BatchStockReport: { t: 'Batch Stock Report', d: 'stock report by batch', plan: true },
  ExpiryReport: { t: 'Expiry Report', d: 'items about to expire / expiry report', plan: true },
  ProductReport: { t: 'Product Report', d: 'product report', plan: true, dates: true },
  ProductWiseSalesReport: { t: 'Product Wise Sales', d: 'product wise / item wise sales report', plan: true, dates: true },
  ExpenseHeadReport: { t: 'Expense Head Report', d: 'expense head wise report', plan: true, dates: true },
  CancelledSalesReport: { t: 'Cancelled Sales', d: 'cancelled sales / cancelled invoices report', plan: true, dates: true },
  CancelledPurchaseReport: { t: 'Cancelled Purchases', d: 'cancelled purchases report', plan: true, dates: true },
  SundryDebtorsReport: { t: 'Sundry Debtors', d: 'money customers still owe us / receivable / due to receive / baki pabo', plan: true },
  SundryCreditorsReport: { t: 'Sundry Creditors', d: 'money we still owe vendors / payable / due to pay / baki dibo', plan: true },

  // ---- account ----
  Settings: { t: 'Settings', d: 'app and store settings' },
  Profile: { t: 'Profile', d: 'my profile' },
  UserList: { t: 'Users', d: 'staff / users list', plan: true },
  UserActivity: { t: 'User Activity', d: 'activity of staff / users', plan: true },
  Pricings: { t: 'Plans', d: 'subscription plans / pricing / upgrade' },
  ActivePlanDetails: { t: 'My Plan', d: 'details of my active plan' },
  AIWallet: { t: 'AI Wallet', d: 'AI credit / AI wallet balance' },
  PrintPreference: { t: 'Print Settings', d: 'invoice print layout settings' },
  SwitchStore: { t: 'Switch Store', d: 'change / switch the store' },
  Help: { t: 'Help', d: 'help and support' },
  Tutorial: { t: 'Tutorial', d: 'tutorials / how to use' },
  Feedback: { t: 'Feedback', d: 'send feedback' },
};

const DEFAULT_OPTIONS = ['SalesReport', 'PurchaseReport', 'NewSale', 'Purchase'];
const PERIODS = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_year',
  'last_year',
  'financial_year',
];

// ======================================================================
// Dates (India time)
// ======================================================================
const mk = (y, m, d) => new Date(Date.UTC(y, m, d));
const fmt = (d) => d.toISOString().slice(0, 10);
const istNow = () => new Date(Date.now() + 330 * 60 * 1000);

const rangeFor = (period) => {
  const n = istNow();
  const y = n.getUTCFullYear();
  const m = n.getUTCMonth();
  const d = n.getUTCDate();
  const monOffset = (n.getUTCDay() + 6) % 7; // week starts on Monday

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

const isoDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : String(s);
};

// { period, from, to } or null
const readRange = (ai) => {
  if (PERIODS.includes(ai.period)) {
    const r = rangeFor(ai.period);
    if (r) return { period: ai.period, from: fmt(r[0]), to: fmt(r[1]) };
  }

  let from = isoDate(ai.from);
  let to = isoDate(ai.to);
  if (from && !to) to = from;
  if (!from && to) from = to;
  if (from && to) {
    if (from > to) [from, to] = [to, from];
    return { period: null, from, to };
  }
  return null;
};

// ======================================================================
// Prompt
// ======================================================================
const buildPrompt = () => {
  const list = Object.entries(SCREENS)
    .map(([key, s]) => `- ${key}: ${s.d}`)
    .join('\n');

  return `You are the voice navigator of a billing app for Indian shopkeepers. The user speaks or writes in Bengali, Hindi, English or a mix of them. Decide which screen of the app they want to open.
Today in India is ${fmt(istNow())}.

Screens (key: meaning):
${list}

Return ONLY JSON: {"transcript":"","screen":null,"alternatives":[],"period":null,"from":null,"to":null}
Rules:
- "transcript": what you heard, in English letters (for audio only, otherwise "").
- "screen": exactly one key from the list, or null if it is unclear. Never invent a key.
- "alternatives": up to 3 other keys when two or more screens could fit. If you cannot decide, set "screen" to null and fill "alternatives".
- "sale report", "bikri report" -> SalesReport. "purchase report", "kena report", "kharid report" -> PurchaseReport. "profit loss" -> ProfitLossReport. "gst report" -> GstReport. "stock report" -> StockReport. The word "report" alone -> Report.
- Customers' dues (baki pabo, receivable) -> SundryDebtorsReport. Dues to vendors (baki dibo, payable) -> SundryCreditorsReport.
- "new bill", "bill banao", "sale koro" -> NewSale. "add product / item" -> AddItem. "new purchase", "kena" -> Purchase. "add customer / party" -> AddParty. "add vendor / supplier" -> AddVendor.
- "period": one of ${PERIODS.join(', ')}, or null.
- "from" and "to": YYYY-MM-DD, only when exact dates or a month name are said ("1 November to 15 November", "october"); then "period" must be null.`;
};

// ======================================================================
// Result
// ======================================================================
const buildResult = (key, range, transcript) => {
  const s = SCREENS[key];
  return {
    found: true,
    screen: key, // route name of the mobile app
    title: s.t,
    inTabs: Boolean(s.tab), // true -> navigation.navigate('MainTabs', { screen: key })
    requiresPlan: Boolean(s.plan), // the app checks the store plan before opening
    params: s.dates && range ? range : {},
    options: [],
    transcript,
  };
};

const buildAsk = (keys, transcript) => ({
  found: false,
  screen: null,
  options: keys.slice(0, 4).map((k) => ({ screen: k, title: SCREENS[k].t })),
  transcript,
});

// text = typed or already transcribed words | file = multer audio file
export const resolveVoiceNavigation = async ({ text = '', file = null }) => {
  const hasAudio = Boolean(file?.buffer?.length);

  const user = hasAudio
    ? [
        { text: 'Which screen does the user want to open? The audio follows.' },
        { inlineData: { mimeType: audioMime(file), data: file.buffer.toString('base64') } },
      ]
    : String(text);

  const ai = await callAI(buildPrompt(), user, 20000, hasAudio ? AUDIO_MODEL : TEXT_MODEL);

  const transcript = String(ai.transcript || (hasAudio ? '' : text)).slice(0, 300);
  const screen = SCREENS[ai.screen] ? ai.screen : null;
  if (screen) return buildResult(screen, readRange(ai), transcript);

  const alternatives = [...new Set(Array.isArray(ai.alternatives) ? ai.alternatives : [])].filter((k) => SCREENS[k]);
  return buildAsk(alternatives.length ? alternatives : DEFAULT_OPTIONS, transcript);
};