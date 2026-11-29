import { CONFIG } from '../config.js';

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const TOKEN_KEY = 'ss.token';
const SESSION_KEY = 'ss.session';

function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* מצב פרטי / אחסון חסום — ממשיכים בלי לשמור */
  }
}
function load(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

let memoryToken = null;
export function getToken() {
  return memoryToken || load(TOKEN_KEY);
}
export function setToken(t) {
  memoryToken = t;
  store(TOKEN_KEY, t);
}
export function clearToken() {
  memoryToken = null;
  store(TOKEN_KEY, null);
  store(SESSION_KEY, null);
}
export function saveCachedSession(s) {
  store(SESSION_KEY, JSON.stringify(s));
}
export function loadCachedSession() {
  try {
    return JSON.parse(load(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

export function isConfigured() {
  return /^https?:\/\//.test(CONFIG.apiUrl) || CONFIG.apiUrl.startsWith('/');
}

let authLost = () => {};
export function onAuthLost(fn) {
  authLost = fn;
}

/** קריאה לשרת. זורק ApiError עם code: NETWORK / AUTH / BAD_REQUEST / FORBIDDEN / NOT_FOUND / LOCKED / ERROR / CONFIG */
export async function api(action, payload = {}) {
  if (!isConfigured()) throw new ApiError('CONFIG', 'האפליקציה עוד לא חוברה לשרת. צריך להדביק את כתובת השרת בקובץ config.js.');
  let res;
  try {
    res = await fetch(CONFIG.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, payload, token: getToken() }),
      redirect: 'follow',
    });
  } catch {
    throw new ApiError('NETWORK', 'אין חיבור לשרת. בדקו קליטה ונסו שוב.');
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new ApiError('NETWORK', 'השרת לא ענה כמו שצריך. נסו שוב בעוד רגע.');
  }
  if (!data.ok) {
    if (data.code === 'AUTH' && action !== 'login') {
      clearToken();
      authLost();
    }
    throw new ApiError(data.code || 'ERROR', data.error || 'שגיאה לא ידועה');
  }
  return data.data;
}

export const photoUrl = (id, w) => CONFIG.photoUrl(id, w);
export const photoFallbackUrl = (id, w) => (CONFIG.photoFallbackUrl ? CONFIG.photoFallbackUrl(id, w) : null);
export const fileUrl = (id) => CONFIG.fileUrl(id);
