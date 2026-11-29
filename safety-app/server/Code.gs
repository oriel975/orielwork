/**
 * שטח בטוח — שרת (Google Apps Script Web App).
 *
 * הקמה: ממלאים את SETUP_ADMIN למטה, מריצים פעם אחת את setup(),
 * ומפרסמים כ-Web app (Execute as: Me, Who has access: Anyone). פרטים ב-SETUP.md.
 *
 * כל קריאה: POST עם גוף JSON {action, token, payload}; תשובה {ok, data} או {ok:false, code, error}.
 */

// ===== למלא לפני הרצת setup() בפעם הראשונה =====
var SETUP_ADMIN = {
  name: 'מנהל', // השם שיופיע באפליקציה
  phone: '', // למשל '0501234567'
  pin: '', // קוד כניסה: 4–6 ספרות
};

var TZ = 'Asia/Jerusalem';
var TOKEN_TTL_DAYS = 180;
var MAX_LOGIN_FAILS = 5;
var LOGIN_LOCK_SECONDS = 15 * 60;
var MAX_PHOTOS = 5;
var DASH_CACHE_KEY = 'dashboard_v1';
var DASH_CACHE_SECONDS = 60;

var SCHEMA = {
  Users: ['id', 'name', 'phone', 'pin_hash', 'pin_salt', 'role', 'active', 'created_at'],
  Projects: ['id', 'name', 'address', 'cover_file_id', 'folder_id', 'active', 'created_at'],
  Reports: ['id', 'project_id', 'report_date', 'file_id', 'uploaded_by', 'uploaded_at'],
  Categories: ['name', 'active'],
  Posts: ['id', 'project_id', 'type', 'category', 'location', 'description', 'photo_ids', 'author_id', 'created_at',
    'assignee_id', 'responsible', 'due_date', 'status', 'closed_by', 'closed_at'],
  Comments: ['id', 'post_id', 'author_id', 'created_at', 'kind', 'text', 'photo_ids'],
  Workers: ['id', 'project_id', 'name', 'id_number', 'employer', 'phone', 'notes'],
  Equipment: ['id', 'project_id', 'name', 'type', 'serial', 'notes'],
  Settings: ['key', 'value'],
};
var DEFAULT_EXPIRY_COLUMNS = {
  Workers: ['תוקף הדרכת בטיחות', 'תוקף עבודה בגובה'],
  Equipment: ['תוקף בדיקת בודק מוסמך'],
};
var DEFAULT_SETTINGS = [['app_name', 'שטח בטוח'], ['warn_days', '30'], ['default_due_days', '7']];
var DEFAULT_CATEGORIES = ['גידור פתחים וחללים', 'סולמות', 'פיגומים', 'עבודה בגובה', 'חשמל', 'ציוד מגן אישי',
  'הרמה ומנופים', 'חפירות', 'סדר וניקיון', 'אחר'];

// ===================== הקמה =====================

/** יוצר לשוניות, הגדרות, תיקיית קבצים, סוד ומנהל ראשון. בטוח להריץ שוב. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TZ);
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', ss.getId());
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
  MEMO_ = { ss: ss };

  Object.keys(SCHEMA).forEach(function (name) {
    ensureSheet_(ss, name);
  });

  var existingKeys = readRows_('Settings').map(function (r) { return String(r.key); });
  DEFAULT_SETTINGS.forEach(function (kv) {
    if (existingKeys.indexOf(kv[0]) < 0) insertRow_('Settings', { key: kv[0], value: kv[1] });
  });
  if (readRows_('Categories').length === 0) {
    DEFAULT_CATEGORIES.forEach(function (c) { insertRow_('Categories', { name: c, active: 'TRUE' }); });
  }
  if (!props.getProperty('ROOT_FOLDER_ID')) {
    props.setProperty('ROOT_FOLDER_ID', DriveApp.createFolder('שטח בטוח — קבצים').getId());
  }

  if (readRows_('Users').length === 0) {
    var phone = normalizePhone(SETUP_ADMIN.phone);
    var pin = String(SETUP_ADMIN.pin || '').trim();
    if (phone.length < 9 || !/^\d{4,6}$/.test(pin) || !String(SETUP_ADMIN.name || '').trim()) {
      throw new Error('יש למלא SETUP_ADMIN (שם, טלפון וקוד של 4–6 ספרות) בראש הקובץ ולהריץ שוב את setup().');
    }
    var salt = Utilities.getUuid();
    insertRow_('Users', {
      id: newId_(), name: String(SETUP_ADMIN.name).trim(), phone: phone, pin_hash: pinHash_(salt, pin),
      pin_salt: salt, role: 'admin', active: 'TRUE', created_at: nowIso_(),
    });
  }

  var blank = ss.getSheetByName('Sheet1') || ss.getSheetByName('גיליון1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);
  Logger.log('ההקמה הסתיימה. עכשיו: Deploy → New deployment → Web app.');
}

function ensureSheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  var wanted = SCHEMA[name].concat(DEFAULT_EXPIRY_COLUMNS[name] || []);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, wanted.length).setValues([wanted]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.setRightToLeft(true);
    var fixed = SCHEMA[name].length;
    if (DEFAULT_EXPIRY_COLUMNS[name]) {
      sh.getRange('A:' + colLetter_(fixed)).setNumberFormat('@');
      sh.getRange(colLetter_(fixed + 1) + ':' + colLetter_(wanted.length)).setNumberFormat('dd/mm/yyyy');
    } else {
      sh.getRange('A:' + colLetter_(wanted.length)).setNumberFormat('@');
    }
    return sh;
  }
  // לשונית קיימת: מוסיפים בסוף עמודות חובה שחסרות (שדרוג גרסה)
  var headers = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(function (h) { return String(h).trim(); });
  var missing = SCHEMA[name].filter(function (h) { return headers.indexOf(h) < 0; });
  if (missing.length) {
    var start = sh.getLastColumn() + 1;
    sh.getRange(1, start, 1, missing.length).setValues([missing]);
    sh.getRange(colLetter_(start) + ':' + colLetter_(start + missing.length - 1)).setNumberFormat('@');
  }
  return sh;
}

function colLetter_(n) {
  var s = '';
  while (n > 0) {
    var m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// ===================== HTTP =====================

function doGet() {
  return ContentService.createTextOutput('שטח בטוח — השרת פעיל.');
}

function doPost(e) {
  MEMO_ = {};
  var out;
  try {
    var req;
    try {
      req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    } catch (parseErr) {
      fail_('BAD_REQUEST', 'בקשה לא תקינה');
    }
    out = { ok: true, data: dispatch_(req) };
  } catch (err) {
    out = err && err.code
      ? { ok: false, code: err.code, error: err.message }
      : { ok: false, code: 'ERROR', error: 'שגיאה בשרת: ' + (err && err.message ? err.message : err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

var ACTIONS = {
  login: { auth: 'none', fn: actLogin_ },
  bootstrap: { auth: 'user', fn: actBootstrap_ },
  listUsers: { auth: 'admin', fn: actListUsers_ },
  saveUser: { auth: 'admin', write: true, fn: actSaveUser_ },
};

function dispatch_(req) {
  var def = req && Object.prototype.hasOwnProperty.call(ACTIONS, req.action) ? ACTIONS[req.action] : null;
  if (!def) fail_('BAD_REQUEST', 'פעולה לא מוכרת');
  var ctx = { payload: req.payload || {} };
  if (def.auth !== 'none') {
    ctx.user = requireUser_(req.token);
    if (def.auth === 'admin' && ctx.user.role !== 'admin') fail_('FORBIDDEN', 'הפעולה הזו מיועדת למנהלים בלבד');
  }
  if (!def.write) return def.fn(ctx);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    MEMO_ = { ss: MEMO_.ss }; // קוראים מחדש אחרי שקיבלנו את המנעול
    var result = def.fn(ctx);
    CacheService.getScriptCache().remove(DASH_CACHE_KEY);
    return result;
  } finally {
    lock.releaseLock();
  }
}

function fail_(code, message) {
  var err = new Error(message);
  err.code = code;
  throw err;
}

// ===================== טבלאות =====================

var MEMO_ = {};

function ss_() {
  if (!MEMO_.ss) {
    var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
    MEMO_.ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  }
  return MEMO_.ss;
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) fail_('ERROR', 'חסרה הלשונית "' + name + '" בגיליון. הריצו את setup().');
  return sh;
}

/** קורא לשונית שלמה לאובייקטים לפי שורת הכותרות. תאריכים הופכים ל-'YYYY-MM-DD'. */
function table_(name) {
  var key = 't:' + name;
  if (MEMO_[key]) return MEMO_[key];
  var values = sheet_(name).getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var tz = ss_().getSpreadsheetTimeZone();
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var obj = { _row: i + 1 };
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      var v = values[i][c];
      if (Object.prototype.toString.call(v) === '[object Date]') v = isNaN(v.getTime()) ? '' : Utilities.formatDate(v, tz, 'yyyy-MM-dd');
      if (v === null || v === undefined) v = '';
      if (v !== '') empty = false;
      obj[headers[c]] = v;
    }
    if (!empty) rows.push(obj);
  }
  MEMO_[key] = { headers: headers, rows: rows };
  return MEMO_[key];
}

function readRows_(name) {
  return table_(name).rows;
}

function findRow_(name, id) {
  var rows = readRows_(name);
  for (var i = 0; i < rows.length; i++) if (String(rows[i].id) === String(id)) return rows[i];
  return null;
}

function mustFind_(name, id, what) {
  var row = id ? findRow_(name, id) : null;
  if (!row) fail_('NOT_FOUND', (what || 'הפריט') + ' לא נמצא');
  return row;
}

function insertRow_(name, obj) {
  var t = table_(name);
  var line = t.headers.map(function (h) {
    return Object.prototype.hasOwnProperty.call(obj, h) && obj[h] !== undefined && obj[h] !== null ? sheetSafe(obj[h]) : '';
  });
  sheet_(name).appendRow(line);
  delete MEMO_['t:' + name];
}

function updateRow_(name, id, patch) {
  var t = table_(name);
  var row = mustFind_(name, id);
  var range = sheet_(name).getRange(row._row, 1, 1, t.headers.length);
  var line = range.getValues()[0].map(sheetSafe);
  Object.keys(patch).forEach(function (k) {
    var idx = t.headers.indexOf(k);
    if (idx >= 0) line[idx] = patch[k] === null || patch[k] === undefined ? '' : sheetSafe(patch[k]);
  });
  range.setValues([line]);
  delete MEMO_['t:' + name];
}

function deleteRow_(name, id) {
  var row = mustFind_(name, id);
  sheet_(name).deleteRow(row._row);
  delete MEMO_['t:' + name];
}

// ===================== עזר =====================

function nowMs_() {
  return Date.now();
}
function nowIso_() {
  return new Date(nowMs_()).toISOString();
}
function todayYmd_() {
  return Utilities.formatDate(new Date(nowMs_()), TZ, 'yyyy-MM-dd');
}
function newId_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 12);
}
function toBool_(v) {
  return v === true || String(v).trim().toUpperCase() === 'TRUE';
}
function str_(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}
function splitIds_(v) {
  return str_(v) ? str_(v).split(',').map(function (s) { return s.trim(); }).filter(String) : [];
}

function getSettings_() {
  var map = {};
  readRows_('Settings').forEach(function (r) { map[str_(r.key)] = str_(r.value); });
  return {
    app_name: map.app_name || 'שטח בטוח',
    warn_days: parseInt(map.warn_days, 10) >= 0 ? parseInt(map.warn_days, 10) : 30,
    default_due_days: parseInt(map.default_due_days, 10) > 0 ? parseInt(map.default_due_days, 10) : 7,
  };
}

// ===================== התחברות =====================

function secret_() {
  var s = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!s) fail_('ERROR', 'השרת לא הוקם. הריצו את setup().');
  return s;
}

function hmac_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, secret_())).replace(/=+$/, '');
}

function pinHash_(salt, pin) {
  return hmac_('pin|' + salt + '|' + pin);
}

function publicUser_(u) {
  return {
    id: str_(u.id),
    name: str_(u.name),
    phone: normalizePhone(u.phone),
    role: str_(u.role) === 'admin' ? 'admin' : 'member',
    active: toBool_(u.active),
    createdAt: str_(u.created_at),
  };
}

function requireUser_(token) {
  var uid = readToken(token, Math.floor(nowMs_() / 1000), hmac_);
  var u = uid ? findRow_('Users', uid) : null;
  if (!u || !toBool_(u.active)) fail_('AUTH', 'צריך להתחבר מחדש');
  return publicUser_(u);
}

function actLogin_(ctx) {
  var phone = normalizePhone(ctx.payload.phone);
  var pin = str_(ctx.payload.pin);
  if (!phone || !pin) fail_('BAD_REQUEST', 'יש להזין טלפון וקוד');
  var cache = CacheService.getScriptCache();
  var failKey = 'fail:' + phone;
  var fails = parseInt(cache.get(failKey) || '0', 10);
  if (fails >= MAX_LOGIN_FAILS) fail_('LOCKED', 'יותר מדי ניסיונות. נסו שוב בעוד 15 דקות.');
  var user = null;
  readRows_('Users').forEach(function (u) {
    if (!user && normalizePhone(u.phone) === phone && toBool_(u.active)) user = u;
  });
  if (!user || pinHash_(str_(user.pin_salt), pin) !== str_(user.pin_hash)) {
    cache.put(failKey, String(fails + 1), LOGIN_LOCK_SECONDS);
    fail_('AUTH', 'טלפון או קוד שגויים');
  }
  cache.remove(failKey);
  var exp = Math.floor(nowMs_() / 1000) + TOKEN_TTL_DAYS * 86400;
  return { token: makeToken(str_(user.id), exp, hmac_), user: publicUser_(user) };
}

function actBootstrap_(ctx) {
  return {
    user: ctx.user,
    settings: getSettings_(),
    categories: readRows_('Categories')
      .filter(function (c) { return str_(c.name) && (str_(c.active) === '' || toBool_(c.active)); })
      .map(function (c) { return str_(c.name); }),
    users: readRows_('Users')
      .filter(function (u) { return toBool_(u.active); })
      .map(function (u) { return { id: str_(u.id), name: str_(u.name) }; }),
  };
}

// ===================== משתמשים (מנהל) =====================

function actListUsers_() {
  return readRows_('Users').map(publicUser_);
}

function actSaveUser_(ctx) {
  var p = ctx.payload;
  var name = str_(p.name);
  var phone = normalizePhone(p.phone);
  var role = str_(p.role);
  var active = p.active !== false;
  var pin = str_(p.pin);
  if (!name) fail_('BAD_REQUEST', 'חסר שם');
  if (phone.length < 9 || phone.length > 10) fail_('BAD_REQUEST', 'מספר טלפון לא תקין');
  if (role !== 'admin' && role !== 'member') fail_('BAD_REQUEST', 'תפקיד לא תקין');
  if (pin && !/^\d{4,6}$/.test(pin)) fail_('BAD_REQUEST', 'הקוד צריך להיות 4–6 ספרות');
  var dup = readRows_('Users').some(function (u) { return normalizePhone(u.phone) === phone && str_(u.id) !== str_(p.id); });
  if (dup) fail_('BAD_REQUEST', 'כבר יש משתמש עם מספר הטלפון הזה');

  var id = str_(p.id);
  if (id) {
    mustFind_('Users', id, 'המשתמש');
    if (id === ctx.user.id && (role !== 'admin' || !active)) fail_('BAD_REQUEST', 'אי אפשר להוריד לעצמך הרשאות או להשבית את עצמך');
    var patch = { name: name, phone: phone, role: role, active: active ? 'TRUE' : 'FALSE' };
    if (pin) {
      patch.pin_salt = Utilities.getUuid();
      patch.pin_hash = pinHash_(patch.pin_salt, pin);
    }
    updateRow_('Users', id, patch);
  } else {
    if (!pin) fail_('BAD_REQUEST', 'למשתמש חדש חובה להגדיר קוד');
    id = newId_();
    var salt = Utilities.getUuid();
    insertRow_('Users', {
      id: id, name: name, phone: phone, pin_hash: pinHash_(salt, pin), pin_salt: salt,
      role: role, active: active ? 'TRUE' : 'FALSE', created_at: nowIso_(),
    });
  }
  return publicUser_(findRow_('Users', id));
}
