import http from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { runTurn } from './agent.js';
import { createDemoClient } from './demo-client.js';
import { monthOf, openDb } from './db.js';
import { findPhone, normalizePhone, waNumber } from './phone.js';
import { DEFAULT_MODEL, MODELS, costUsd, responseCost } from './pricing.js';
import { greetingOf } from './prompt.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const SESSION_DAYS = 30;
const MAX_TEXT = 1500;
const MAX_MESSAGES = 60;
export const PAGE = 100;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const notFound = () => new HttpError(404, 'לא נמצא.');

// ---------- בדיקת קלט ----------

const LONG = 20000;
function str(v, max, label, required) {
  const s = v === undefined || v === null ? '' : String(v).trim();
  if (required && !s) throw bad(`חסר: ${label}.`);
  if (s.length > max) throw bad(`${label}: הטקסט ארוך מדי (עד ${max} תווים).`);
  return s;
}
const whole = (v) => (/^\d{1,9}$/.test(v || '') ? Number(v) : 0);
function num(v, label, { min = 0, max, fallback }) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${label}: צריך מספר בין ${min} ל-${max}.`);
  return n;
}
function parseAgent(b) {
  const name = str(b.name, 100, 'שם העסק', true);
  const botName = str(b.bot_name, 60, 'שם הסוכן') || 'העוזר הדיגיטלי';
  const phoneRaw = str(b.owner_phone, 30, 'טלפון בעל העסק');
  const phone = phoneRaw ? normalizePhone(phoneRaw) : '';
  if (phone === null) throw bad('טלפון בעל העסק לא תקין.');
  const model = b.model || DEFAULT_MODEL;
  if (!Object.hasOwn(MODELS, model)) throw bad('מודל לא מוכר.');
  const color = b.color || '#2b3a8f';
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw bad('צבע לא תקין.');
  return {
    name, field: str(b.field, 100, 'תחום', true),
    address: str(b.address, 500, 'כתובת'), hours: str(b.hours, 1000, 'שעות פעילות'),
    services: str(b.services, LONG, 'שירותים ומחירים'), faq: str(b.faq, LONG, 'שאלות נפוצות'), rules: str(b.rules, LONG, 'הנחיות מיוחדות'),
    bot_name: botName, tone: str(b.tone, 200, 'סגנון'),
    greeting: str(b.greeting, 500, 'הודעת פתיחה'),
    color, owner_phone: phone, model,
    monthly_fee_ils: num(b.monthly_fee_ils, 'תשלום חודשי', { max: 1e6, fallback: 0 }),
    monthly_cap_usd: num(b.monthly_cap_usd, 'תקרת עלות', { max: 1e4, fallback: 20 }),
    active: b.active === false || b.active === 0 ? 0 : 1,
  };
}

// ---------- הגבלת קצב, בזיכרון ----------

function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    let h = hits.get(key);
    if (!h || h.until < now) hits.set(key, (h = { n: 0, until: now + windowMs }));
    if (++h.n > max) throw new HttpError(429, 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.');
  };
}

export function createApp({ db, client, password, demo = false, trustProxy = false, secureCookie = false, now = () => new Date() }) {
  const q = (sql) => db.prepare(sql);
  const loginLimit = limiter(10, 15 * 60_000);
  const chatLimit = limiter(20, 60_000);
  const chatDayLimit = limiter(300, 24 * 3600_000);
  const busy = new Set();
  const reserved = new Map(); // עלות משוערת של תשובות שעוד לא חזרו, לפי סוכן

  const ip = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()) || req.socket.remoteAddress;
  const setting = (k) => q('SELECT value FROM settings WHERE key = ?').get(k).value;

  // ---------- כניסה ----------

  const key = createHash('sha256').update(setting('session_secret') + '\0' + password).digest();
  const sign = (exp) => createHmac('sha256', key).update(String(exp)).digest('hex');
  const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
  const cookie = (value, age) => `studio=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secureCookie ? '; Secure' : ''}`;
  function requireAuth(req) {
    const m = /(?:^|;\s*)studio=(\d+)\.([0-9a-f]{64})/.exec(req.headers.cookie || '');
    if (!m || Number(m[1]) < now().getTime() || !same(sign(m[1]), m[2])) throw new HttpError(401, 'צריך להתחבר.');
  }

  // ---------- נתונים ----------

  const agentById = (id) => q('SELECT * FROM agents WHERE id = ?').get(Number(id)) || (() => { throw notFound(); })();
  const correctionsOf = (id) => q('SELECT id, question, answer FROM corrections WHERE agent_id = ? ORDER BY id').all(id);
  const agentView = (id) => { const a = agentById(id); return { ...a, greeting_shown: greetingOf(a), corrections: correctionsOf(a.id) }; };
  const spent = (id) => q('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM usage WHERE agent_id = ? AND month = ?').get(id, monthOf(now())).s;

  function listAgents() {
    const month = monthOf(now());
    return q(`SELECT a.*,
      (SELECT COALESCE(SUM(cost_usd), 0) FROM usage WHERE agent_id = a.id AND month = ?) AS cost_usd,
      (SELECT COUNT(*) FROM conversations WHERE agent_id = a.id AND is_test = 0 AND month = ?) AS conversations,
      (SELECT COUNT(*) FROM leads WHERE agent_id = a.id AND month = ?) AS leads,
      (SELECT COUNT(*) FROM leads WHERE agent_id = a.id AND handled = 0) AS open_leads
      FROM agents a ORDER BY a.active DESC, a.name`).all(month, month, month);
  }

  function upsertLead(conversationId, agentId, f) {
    q('INSERT OR IGNORE INTO leads (conversation_id, agent_id, created_at, month) VALUES (?, ?, ?, ?)').run(conversationId, agentId, now().toISOString(), monthOf(now()));
    if (f.phone) q('UPDATE leads SET name = ?, phone = ?, request = ?, handled = 0 WHERE conversation_id = ?').run(f.name, f.phone, f.request, conversationId);
    if (f.reason !== undefined) q('UPDATE leads SET human_reason = ?, handled = 0 WHERE conversation_id = ?').run(f.reason || 'הלקוח ביקש מענה אנושי', conversationId);
  }

  /** תור שיחה אחד, לניסיון בסטודיו ולצ'אט הציבורי. ההודעות נשמרות רק אחרי תשובה, כך שניסיון חוזר לא מכפיל אותן. */
  async function chat(agent, body, isTest) {
    const text = str(body.text, MAX_TEXT, 'הודעה', true);
    const contact = agent.owner_phone ? waNumber(agent.owner_phone) : null;
    let id = body.conversationId || null;
    if (id) {
      const c = q('SELECT agent_id, is_test FROM conversations WHERE id = ?').get(String(id));
      if (!c || c.agent_id !== agent.id || !!c.is_test !== isTest) throw notFound();
    }
    if (!agent.active && !isTest) return { conversationId: id, text: 'הצ\'אט לא פעיל כרגע. אפשר לפנות ישירות לעסק.', whatsapp: contact };
    if (id && busy.has(id)) throw new HttpError(409, 'עוד רגע, ההודעה הקודמת עדיין בטיפול.');
    const isNew = !id;
    id ||= randomBytes(16).toString('hex');

    function store(answer, lead) {
      const ts = now().toISOString();
      db.exec('BEGIN');
      try {
        if (isNew) q('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?)').run(id, agent.id, isTest ? 1 : 0, ts, ts, monthOf(now()));
        else q('UPDATE conversations SET updated_at = ? WHERE id = ?').run(ts, id);
        const add = q('INSERT INTO messages (conversation_id, role, text, created_at) VALUES (?, ?, ?, ?)');
        add.run(id, 'user', text, ts);
        add.run(id, 'assistant', answer, ts);
        if (!isTest && (lead.phone || lead.reason !== undefined)) upsertLead(id, agent.id, lead);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    /** מענה בלי AI (תקרה או שיחה ארוכה מדי): ההודעה נשמרת, ואם יש בה טלפון היא הופכת לליד. */
    function offline() {
      const found = findPhone(text);
      const answer = found ? 'הפרטים נשמרו והעסק יחזור אליך.' : 'אני לא יכול להמשיך לענות כאן כרגע. אפשר להשאיר שם וטלפון, והעסק יחזור אליך.';
      store(answer, found ? { name: found.rest.length <= 40 ? found.rest : '', phone: found.phone, request: text } : {});
      return { conversationId: id, text: answer, whatsapp: contact };
    }

    const inFlight = reserved.get(agent.id) || 0;
    if (spent(agent.id) + inFlight >= agent.monthly_cap_usd) {
      if (isTest) throw new HttpError(409, 'הסוכן הגיע לתקרת העלות החודשית. אפשר להגדיל אותה בפרטי הסוכן.');
      return offline();
    }
    const history = id ? q('SELECT role, text FROM messages WHERE conversation_id = ? ORDER BY id').all(id) : [];
    if (history.length >= MAX_MESSAGES) {
      if (isTest) throw new HttpError(409, 'השיחה ארוכה מדי. התחילו שיחה חדשה.');
      return offline();
    }
    // שומרים מקום בתקרה להערכה נדיבה של העלות, כדי שהודעות במקביל לא יעקפו אותה
    const chars = 4000 + JSON.stringify([agent, correctionsOf(agent.id), history]).length + text.length;
    const estimate = costUsd(agent.model, { cache_creation_input_tokens: chars, output_tokens: 6000 });
    reserved.set(agent.id, inFlight + estimate);
    busy.add(id);
    const lead = {};
    try {
      const r = await runTurn({
        client, agent, corrections: correctionsOf(agent.id), history, text, now: now(),
        onUsage: (res) => {
          const c = responseCost(res);
          q('INSERT INTO usage (agent_id, model, input_tokens, output_tokens, cost_usd, created_at, month) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(agent.id, res.model, c.inputTokens, c.outputTokens, c.costUsd, now().toISOString(), monthOf(now()));
        },
        onLead: (l) => Object.assign(lead, l),
        onHuman: (reason) => { lead.reason = reason; },
      }).catch((e) => {
        // הלקוח כבר מסר פרטים, אז לא מאבדים אותם גם אם התשובה נכשלה
        if (!lead.phone && lead.reason === undefined) throw e;
        console.error('chat failed after a tool ran:', e.message);
        return { text: lead.phone ? 'הפרטים נשמרו והעסק יחזור אליך.' : 'סימנתי לבעל העסק שצריך לחזור אליך.', handoff: lead.reason !== undefined };
      });
      store(r.text, lead);
      return { conversationId: id, text: r.text, whatsapp: r.handoff ? contact : null, ...(isTest ? { captured: lead.phone ? lead : null, handoff: r.handoff } : {}) };
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) { console.error('Anthropic: מפתח API לא תקין'); throw new HttpError(502, isTest ? 'מפתח ה-API לא תקין. בדקו את ANTHROPIC_API_KEY.' : 'לא הצלחתי לענות. נסו שוב בעוד רגע.'); }
      if (e instanceof Anthropic.APIError) { console.error('Anthropic:', e.status, e.message); throw new HttpError(502, isTest ? `שגיאה מ-Claude: ${e.message}` : 'לא הצלחתי לענות. נסו שוב בעוד רגע.'); }
      throw e;
    } finally {
      busy.delete(id);
      reserved.set(agent.id, Math.max(0, reserved.get(agent.id) - estimate));
    }
  }

  // ---------- נתיבים ----------

  const AGENT_COLS = ['name', 'field', 'address', 'hours', 'services', 'faq', 'rules', 'bot_name', 'tone', 'greeting', 'color', 'owner_phone', 'model', 'monthly_fee_ils', 'monthly_cap_usd', 'active'];
  const publicAgent = (slug) => q('SELECT * FROM agents WHERE slug = ?').get(slug) || (() => { throw notFound(); })();

  // [שיטה, נתיב, פונקציה, ציבורי?]
  const routes = [
    ['POST', /^\/api\/login$/, ({ req, res, body }) => {
      loginLimit(ip(req));
      if (!same(String(body.password || ''), password)) throw new HttpError(401, 'סיסמה שגויה.');
      const exp = now().getTime() + SESSION_DAYS * 86400_000;
      res.setHeader('Set-Cookie', cookie(`${exp}.${sign(exp)}`, SESSION_DAYS * 86400));
      return { ok: true };
    }, true],
    ['POST', /^\/api\/logout$/, ({ res }) => { res.setHeader('Set-Cookie', cookie('', 0)); return { ok: true }; }, true],
    ['GET', /^\/api\/public\/([\w-]+)$/, ({ p }) => {
      const a = publicAgent(p[0]);
      return { name: a.name, field: a.field, botName: a.bot_name, greeting: greetingOf(a), color: a.color, active: !!a.active, demo, whatsapp: a.active || !a.owner_phone ? null : waNumber(a.owner_phone) };
    }, true],
    ['POST', /^\/api\/public\/([\w-]+)\/messages$/, ({ req, p, body }) => {
      chatLimit(ip(req)); chatDayLimit(ip(req));
      return chat(publicAgent(p[0]), body, false);
    }, true],

    ['GET', /^\/api\/me$/, () => ({ demo, models: MODELS, defaultModel: DEFAULT_MODEL, openLeads: q('SELECT COUNT(*) AS n FROM leads WHERE handled = 0').get().n })],
    ['GET', /^\/api\/agents$/, () => listAgents()],
    ['POST', /^\/api\/agents$/, ({ body }) => {
      const a = parseAgent(body);
      const cols = ['slug', 'created_at', ...AGENT_COLS];
      const r = q(`INSERT INTO agents (${cols}) VALUES (${cols.map(() => '?')})`).run(randomBytes(9).toString('base64url'), now().toISOString(), ...AGENT_COLS.map((c) => a[c]));
      return agentView(r.lastInsertRowid);
    }],
    ['GET', /^\/api\/agents\/(\d+)$/, ({ p }) => agentView(p[0])],
    ['PUT', /^\/api\/agents\/(\d+)$/, ({ p, body }) => {
      const current = agentById(p[0]);
      const a = parseAgent(body);
      if (body.version !== current.version) throw new HttpError(409, 'הלקוח עודכן בינתיים ממקום אחר, ולכן לא שמרנו. העתיקו את השינויים שלכם ורעננו את הדף.');
      q(`UPDATE agents SET version = version + 1, ${AGENT_COLS.map((c) => c + ' = ?')} WHERE id = ?`).run(...AGENT_COLS.map((c) => a[c]), current.id);
      return agentView(current.id);
    }],
    ['POST', /^\/api\/agents\/(\d+)\/test$/, ({ p, body }) => chat(agentById(p[0]), body, true)],
    ['POST', /^\/api\/agents\/(\d+)\/corrections$/, ({ p, body }) => {
      const a = agentById(p[0]);
      const question = str(body.question, MAX_TEXT, 'שאלה', true);
      const answer = str(body.answer, 2000, 'תשובה', true);
      q('DELETE FROM corrections WHERE agent_id = ? AND question = ?').run(a.id, question); // תיקון חדש מחליף קודם
      q('INSERT INTO corrections (agent_id, question, answer) VALUES (?, ?, ?)').run(a.id, question, answer);
      return correctionsOf(a.id);
    }],
    ['DELETE', /^\/api\/corrections\/(\d+)$/, ({ p }) => { q('DELETE FROM corrections WHERE id = ?').run(Number(p[0])); return { ok: true }; }],

    ['GET', /^\/api\/leads$/, ({ page }) => q(`SELECT l.*, a.name AS agent_name, a.color, a.owner_phone FROM leads l JOIN agents a ON a.id = l.agent_id WHERE (?1 = 0 OR a.id = ?1) ORDER BY l.handled, l.id DESC LIMIT ${PAGE} OFFSET ?2`).all(...page).map((l) => ({ ...l, owner_wa: waNumber(l.owner_phone) }))],
    ['PATCH', /^\/api\/leads\/(\d+)$/, ({ p, body }) => {
      if (!q('UPDATE leads SET handled = ? WHERE id = ?').run(body.handled ? 1 : 0, Number(p[0])).changes) throw notFound();
      return { ok: true };
    }],
    ['GET', /^\/api\/conversations$/, ({ page }) => q(`SELECT c.id, c.updated_at, a.name AS agent_name, a.color,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id) AS count,
      (SELECT text FROM messages WHERE conversation_id = c.id ORDER BY id LIMIT 1) AS first
      FROM conversations c JOIN agents a ON a.id = c.agent_id WHERE c.is_test = 0 AND (?1 = 0 OR a.id = ?1) ORDER BY c.updated_at DESC, c.id LIMIT ${PAGE} OFFSET ?2`).all(...page)],
    ['GET', /^\/api\/conversations\/([0-9a-f]{32})$/, ({ p }) => {
      const c = q('SELECT c.*, a.name AS agent_name, a.color FROM conversations c JOIN agents a ON a.id = c.agent_id WHERE c.id = ?').get(p[0]);
      if (!c) throw notFound();
      return { ...c, messages: q('SELECT role, text, created_at FROM messages WHERE conversation_id = ? ORDER BY id').all(p[0]) };
    }],
    // מחיקה לבקשת לקוח קצה: השיחה, ההודעות והליד. רישום העלות נשאר, ואין בו תוכן.
    ['DELETE', /^\/api\/conversations\/([0-9a-f]{32})$/, ({ p }) => {
      if (busy.has(p[0])) throw new HttpError(409, 'השיחה פעילה ברגע זה. נסו שוב בעוד רגע.');
      for (const t of ['messages', 'leads']) q(`DELETE FROM ${t} WHERE conversation_id = ?`).run(p[0]);
      q('DELETE FROM conversations WHERE id = ?').run(p[0]);
      return { ok: true };
    }],

    ['GET', /^\/api\/finance$/, () => {
      const usdIls = Number(setting('usd_ils'));
      const rows = listAgents().map((a) => {
        const fee = a.active ? a.monthly_fee_ils : 0;
        const cost = a.cost_usd * usdIls;
        return { id: a.id, name: a.name, color: a.color, active: a.active, fee, cost, costUsd: a.cost_usd, capUsd: a.monthly_cap_usd, profit: fee - cost, conversations: a.conversations, leads: a.leads };
      });
      const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
      return { month: monthOf(now()), usdIls, rows, total: { fee: sum('fee'), cost: sum('cost'), profit: sum('profit') } };
    }],
    ['PUT', /^\/api\/settings$/, ({ body }) => {
      const v = num(body.usdIls, 'שער הדולר', { min: 0.1, max: 100 });
      if (v === undefined) throw bad('חסר שער דולר.');
      q("UPDATE settings SET value = ? WHERE key = 'usd_ils'").run(String(v));
      return { ok: true };
    }],
  ];

  async function readBody(req) {
    if (req.method === 'GET' || req.method === 'DELETE') return {};
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'נדרש JSON.');
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      if ((size += c.length) > 300_000) throw new HttpError(413, 'הבקשה גדולה מדי.');
      chunks.push(c);
    }
    try {
      const b = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (b && typeof b === 'object' && !Array.isArray(b)) return b;
    } catch { /* נופל לשגיאה למטה */ }
    throw bad('JSON לא תקין.');
  }

  async function serveStatic(path, res) {
    let file = path === '/' ? 'index.html' : path.slice(1);
    const isChat = /^\/c\/[\w-]+$/.test(path);
    if (isChat) file = 'chat.html';
    const full = normalize(join(PUBLIC, file));
    if (!full.startsWith(PUBLIC.endsWith(sep) ? PUBLIC : PUBLIC + sep) || !TYPES[extname(full)]) throw notFound();
    const data = await readFile(full).catch(() => { throw notFound(); });
    res.setHeader('Content-Security-Policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors ${isChat ? '*' : "'none'"}; base-uri 'none'`);
    res.writeHead(200, { 'Content-Type': TYPES[extname(full)], 'Cache-Control': extname(full) === '.woff2' ? 'public, max-age=31536000' : 'no-cache' });
    res.end(data);
  }

  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      let path, params;
      try { const u = new URL(req.url, 'http://x'); path = decodeURIComponent(u.pathname); params = u.searchParams; } catch { throw notFound(); }
      if (!path.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'שיטה לא נתמכת.');
        return await serveStatic(path, res);
      }
      const isPublic = path.startsWith('/api/public/') || path === '/api/login' || path === '/api/logout';
      if (!isPublic) requireAuth(req);
      for (const [method, re, fn, open] of routes) {
        const m = req.method === method && re.exec(path);
        if (!m || !!open !== isPublic) continue;
        const body = await readBody(req);
        return send(200, await fn({ req, res, body, p: m.slice(1), page: [whole(params.get('agent')), whole(params.get('offset'))] }));
      }
      throw notFound();
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) return res.destroy();
      send(e.status && e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : 'שגיאה בשרת. נסו שוב.' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { STUDIO_PASSWORD, ANTHROPIC_API_KEY, PORT = '8090', HOST = '127.0.0.1', DB_PATH, TRUST_PROXY, SECURE_COOKIE } = process.env;
  if (!STUDIO_PASSWORD || STUDIO_PASSWORD.length < 10) {
    console.error('צריך להגדיר STUDIO_PASSWORD, לפחות 10 תווים.');
    process.exit(1);
  }
  const demo = !ANTHROPIC_API_KEY;
  const db = openDb(DB_PATH || fileURLToPath(new URL('../data/studio.db', import.meta.url)));
  const app = createApp({ db, demo, client: demo ? createDemoClient() : new Anthropic(), password: STUDIO_PASSWORD, trustProxy: TRUST_PROXY === '1', secureCookie: SECURE_COOKIE === '1' });
  app.listen(Number(PORT), HOST, () => console.log(`הסטודיו פועל: http://${HOST}:${PORT}${demo ? '  (מצב הדגמה: אין ANTHROPIC_API_KEY)' : ''}`));
}
