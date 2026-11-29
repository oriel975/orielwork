/**
 * שטח בטוח — לוגיקה טהורה (בלי גישה לגוגל).
 * הקובץ הזה רץ גם ב-Apps Script וגם ב-Node (לטסטים).
 * תאריכים מיוצגים כמחרוזות 'YYYY-MM-DD'.
 */

var EXPIRY_PREFIX = 'תוקף ';

/** ספרות בלבד; 972… → 0…; 9 ספרות שמתחילות ב-5 → מוסיף 0 (מספר שאיבד את האפס בגיליון). */
function normalizePhone(v) {
  var s = String(v === null || v === undefined ? '' : v).replace(/\D/g, '');
  if (s.indexOf('972') === 0) s = '0' + s.slice(3);
  if (s.length === 9 && s.charAt(0) === '5') s = '0' + s;
  return s;
}

function pad2_(n) {
  return (n < 10 ? '0' : '') + n;
}

function ymdFromParts_(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  var dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return y + '-' + pad2_(m) + '-' + pad2_(d);
}

/** מחזיר 'YYYY-MM-DD' או '' אם אי אפשר להבין את הערך. */
function parseDateValue(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    return ymdFromParts_(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  var s = String(v).trim();
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) return ymdFromParts_(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/);
  if (m) {
    var y = +m[3];
    if (m[3].length === 2) y += 2000;
    return ymdFromParts_(y, +m[2], +m[1]);
  }
  return '';
}

function ymdToUtc_(ymd) {
  var p = ymd.split('-');
  return Date.UTC(+p[0], +p[1] - 1, +p[2]);
}

function addDays(ymd, n) {
  var d = new Date(ymdToUtc_(ymd) + n * 86400000);
  return d.getUTCFullYear() + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate());
}

function daysBetween(fromYmd, toYmd) {
  return Math.round((ymdToUtc_(toYmd) - ymdToUtc_(fromYmd)) / 86400000);
}

/** אדום: תאריך שעבר. צהוב: פג בתוך warnDays (כולל היום). ירוק: כל השאר, כולל בלי תאריכים. */
function expiryColor(dates, todayYmd, warnDays) {
  var color = 'green';
  for (var i = 0; i < (dates || []).length; i++) {
    var d = parseDateValue(dates[i]);
    if (!d) continue;
    if (d < todayYmd) return 'red';
    if (daysBetween(todayYmd, d) <= warnDays) color = 'yellow';
  }
  return color;
}

/** ליקוי: סגור ירוק; פתוח ותאריך היעד עבר — אדום; אחרת צהוב. */
function issueColor(post, todayYmd) {
  if (post.status === 'closed') return 'green';
  var due = parseDateValue(post.due_date);
  if (due && due < todayYmd) return 'red';
  return 'yellow';
}

function countColors(colors) {
  var c = { red: 0, yellow: 0, green: 0 };
  for (var i = 0; i < colors.length; i++) c[colors[i]]++;
  return c;
}

/** floor(100 × לא-אדומים / סך הכול) על כל הקבוצות; 100 כשאין פריטים. */
function projectScore(countsList) {
  var total = 0;
  var ok = 0;
  for (var i = 0; i < countsList.length; i++) {
    var c = countsList[i];
    total += c.red + c.yellow + c.green;
    ok += c.yellow + c.green;
  }
  if (total === 0) return 100;
  return Math.floor((100 * ok) / total);
}

function scoreColor(score) {
  if (score >= 90) return 'green';
  if (score >= 60) return 'yellow';
  return 'red';
}

function expiryColumns(headers) {
  return headers.filter(function (h) {
    return String(h).indexOf(EXPIRY_PREFIX) === 0;
  });
}

// ---- token: base64url(JSON{u,e}) + '.' + hmac(payload) ----

var B64_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function b64urlEncodeAscii_(s) {
  var out = '';
  for (var i = 0; i < s.length; i += 3) {
    var a = s.charCodeAt(i);
    var b = i + 1 < s.length ? s.charCodeAt(i + 1) : NaN;
    var c = i + 2 < s.length ? s.charCodeAt(i + 2) : NaN;
    out += B64_.charAt(a >> 2);
    out += B64_.charAt(((a & 3) << 4) | (isNaN(b) ? 0 : b >> 4));
    if (!isNaN(b)) out += B64_.charAt(((b & 15) << 2) | (isNaN(c) ? 0 : c >> 6));
    if (!isNaN(c)) out += B64_.charAt(c & 63);
  }
  return out;
}

function b64urlDecodeAscii_(s) {
  var out = '';
  var bits = 0;
  var acc = 0;
  for (var i = 0; i < s.length; i++) {
    var v = B64_.indexOf(s.charAt(i));
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 255);
    }
  }
  return out;
}

/** ver: גרסת התחברות של המשתמש — משתנה באיפוס קוד או השבתה, וכך טוקנים ישנים מפסיקים לעבוד. */
function makeToken(userId, expSec, hmacFn, ver) {
  var payload = b64urlEncodeAscii_(JSON.stringify({ u: String(userId), e: expSec, v: String(ver || '') }));
  return payload + '.' + hmacFn(payload);
}

/** מחזיר {u, v} (משתמש וגרסה), או null אם הטוקן פגום, מזויף או פג. */
function readToken(token, nowSec, hmacFn) {
  if (!token || typeof token !== 'string') return null;
  var parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  var expected = hmacFn(parts[0]);
  if (expected.length !== parts[1].length) return null;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ parts[1].charCodeAt(i);
  if (diff !== 0) return null;
  var json = b64urlDecodeAscii_(parts[0]);
  if (!json) return null;
  try {
    var p = JSON.parse(json);
    if (!p || typeof p.u !== 'string' || typeof p.e !== 'number' || p.e <= nowSec) return null;
    return { u: p.u, v: typeof p.v === 'string' ? p.v : '' };
  } catch (e) {
    return null;
  }
}

/** טקסט שמתחיל ב- = + - @ יישמר בגיליון כטקסט ולא כנוסחה. */
function sheetSafe(v) {
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

/** הפעולה ההפוכה ל-sheetSafe: אם הגיליון השאיר את הגרש המגן (תא בפורמט טקסט) — מורידים אותו. */
function fromSheet(v) {
  if (typeof v === 'string' && v.charAt(0) === "'" && /^[=+\-@]/.test(v.charAt(1))) return v.slice(1);
  return v;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizePhone: normalizePhone,
    parseDateValue: parseDateValue,
    addDays: addDays,
    daysBetween: daysBetween,
    expiryColor: expiryColor,
    issueColor: issueColor,
    countColors: countColors,
    projectScore: projectScore,
    scoreColor: scoreColor,
    expiryColumns: expiryColumns,
    makeToken: makeToken,
    readToken: readToken,
    sheetSafe: sheetSafe,
    fromSheet: fromSheet,
  };
}
