import { ApiError } from '../utils/responseHandler.js';

export const isMockMode = () => (process.env.EWB_MODE || 'mock').toLowerCase() !== 'live';

const tokenCache = new Map(); // gstin -> expiry timestamp
const SESSION_TTL_MS = 5 * 60 * 60 * 1000;

const gspHeaders = (gstin) => ({
  'Content-Type': 'application/json',
  ip_address: process.env.EWB_SERVER_IP || '127.0.0.1',
  client_id: process.env.EWB_CLIENT_ID,
  client_secret: process.env.EWB_CLIENT_SECRET,
  gstin,
});

const readGspResponse = (json) => {
  const ok = String(json?.status_cd ?? json?.status) === '1';
  if (!ok) {
    const raw = json?.error?.message || json?.message || json?.error;
    const msg = typeof raw === 'string' && raw ? raw : 'E-way bill provider returned an error';
    throw new ApiError(422, msg, [{ source: 'provider', field: 'ewayBill', message: msg }]);
  }
  return json.data ?? {};
};

const gspFetch = async (path, { method = 'POST', gstin, body, query = {} }) => {
  const url = new URL(`${process.env.EWB_BASE_URL}${path}`);
  Object.entries({ email: process.env.EWB_ASP_EMAIL, ...query }).forEach(([k, v]) => {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  });

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: gspHeaders(gstin),
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new ApiError(504, 'E-way bill provider is not reachable. Please try again.');
  }

  let json;
  try {
    json = await res.json();
  } catch {
    throw new ApiError(502, 'E-way bill provider returned an invalid response');
  }
  return readGspResponse(json);
};

const ensureSession = async (gstin, creds) => {
  const expiry = tokenCache.get(gstin);
  if (expiry && expiry > Date.now()) return;
  if (!creds?.username || !creds?.password) {
    throw new ApiError(400, 'E-way bill portal credentials are not configured for this store');
  }
  await gspFetch('/authenticate', {
    method: 'GET',
    gstin,
    query: { username: creds.username, password: creds.password },
  });
  tokenCache.set(gstin, Date.now() + SESSION_TTL_MS);
};

const callWithSession = async (gstin, creds, path, body) => {
  await ensureSession(gstin, creds);
  try {
    return await gspFetch(path, { gstin, body });
  } catch (err) {
    tokenCache.delete(gstin); // next call will re-authenticate
    throw err;
  }
};

// ---------------- Mock helpers ----------------
const mockNo = () => String(Math.floor(1e11 + Math.random() * 9e11));

// ---------------- Public API ----------------
export const providerGenerate = async ({ gstin, creds, payload }) => {
  if (isMockMode()) {
    const days = Math.max(1, Math.ceil(Number(payload.transDistance || 100) / 100));
    return {
      ewayBillNo: mockNo(),
      ewayBillDate: new Date().toISOString(),
      validUpto: new Date(Date.now() + days * 86400000).toISOString(),
    };
  }
  const data = await callWithSession(gstin, creds, '/ewayapi/genewaybill', payload);
  return { ewayBillNo: data.ewayBillNo, ewayBillDate: data.ewayBillDate, validUpto: data.validUpto };
};

export const providerUpdateVehicle = async ({ gstin, creds, payload }) => {
  if (isMockMode()) return { vehUpdDate: new Date().toISOString(), validUpto: null };
  const data = await callWithSession(gstin, creds, '/ewayapi/vehewb', payload);
  return { vehUpdDate: data.vehUpdDate, validUpto: data.validUpto };
};

export const providerCancel = async ({ gstin, creds, payload }) => {
  if (isMockMode()) return { cancelDate: new Date().toISOString() };
  const data = await callWithSession(gstin, creds, '/ewayapi/canewb', payload);
  return { cancelDate: data.cancelDate };
};