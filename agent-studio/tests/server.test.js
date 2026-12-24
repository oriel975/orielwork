import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import { createApp, PAGE } from '../src/server.js';
import { openDb } from '../src/db.js';

const usage = { input_tokens: 1000, output_tokens: 100 };
const say = (t) => ({ model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text: t }], usage });
const lead = (phone = '0501234567') => ({ model: 'claude-opus-5-6', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'save_lead', input: { name: 'דנה', phone, request: 'תור' } }], usage });
const human = () => ({ ...lead(), content: [{ type: 'tool_use', id: 't', name: 'request_human', input: { reason: 'תלונה' } }] });
const BASE = { name: 'מספרת רון', field: 'מספרה', services: 'תספורת 80 ₪', owner_phone: '052-7654321', monthly_fee_ils: 300 };

async function boot(t, handler = () => say('שלום')) {
  const calls = [];
  const s = { calls, handler };
  t.mock.method(console, 'error', () => {});
  const client = { beta: { messages: { create: async (r) => { calls.push(structuredClone(r)); return s.handler(calls.length, r); } } } };
  const db = openDb(':memory:');
  const app = createApp({ db, client, password: 'correct-horse' });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  s.port = app.address().port;
  let cookie = '';
  s.call = async (method, path, body, { auth = true, headers = {} } = {}) => {
    const r = await fetch(`http://127.0.0.1:${s.port}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(auth ? { cookie } : {}), ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, headers: r.headers, data: await r.json().catch(() => null) };
  };
  s.ok = async (...a) => { const r = await s.call(...a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const r = await s.call('POST', '/api/login', { password: 'correct-horse' });
  cookie = r.headers.get('set-cookie').split(';')[0];
  s.agent = (over) => s.ok('POST', '/api/agents', { ...BASE, ...over });
  s.say = (a, body) => s.call('POST', `/api/public/${a.slug}/messages`, body, { auth: false });
  return s;
}

test('כל נתיב של הסטודיו דורש כניסה', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  for (const [m, p] of [['GET', '/api/me'], ['GET', '/api/agents'], ['POST', '/api/agents'], ['GET', `/api/agents/${a.id}`], ['PUT', `/api/agents/${a.id}`], ['POST', `/api/agents/${a.id}/test`], ['GET', '/api/leads'], ['GET', '/api/conversations'], ['GET', '/api/finance'], ['PUT', '/api/settings'], ['DELETE', '/api/corrections/1']]) {
    assert.equal((await s.call(m, p, ['POST', 'PUT'].includes(m) ? {} : undefined, { auth: false })).status, 401, m + p);
  }
  assert.equal((await s.call('GET', '/api/me', undefined, { auth: false, headers: { cookie: `studio=9999999999999.${'0'.repeat(64)}` } })).status, 401);
  assert.equal((await s.call('POST', '/api/login', { password: 'x' })).status, 401);
});
test('ניחוש סיסמאות נחסם', async (t) => {
  const s = await boot(t);
  let last;
  for (let i = 0; i < 11; i++) last = await s.call('POST', '/api/login', { password: 'x' });
  assert.equal(last.status, 429);
});
test('יצירה, עדכון ובדיקת קלט', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  assert.equal(a.model, 'claude-opus-5-6');
  assert.equal(a.owner_phone, '0527654321');
  assert.ok(a.slug.length >= 12 && a.greeting === '' && a.greeting_shown.includes('מספרת רון'));
  const u = await s.ok('PUT', `/api/agents/${a.id}`, { ...a, hours: 'א-ה 9-18', active: false });
  assert.equal(u.hours, 'א-ה 9-18'); assert.equal(u.active, 0); assert.equal(u.slug, a.slug);
  for (const b of [{ name: '' }, { field: '' }, { owner_phone: '12' }, { model: 'gpt' }, { model: 'toString' }, { color: 'red;x' }, { monthly_fee_ils: -1 }, { monthly_cap_usd: 'abc' }]) {
    assert.equal((await s.call('POST', '/api/agents', { ...BASE, ...b })).status, 400, JSON.stringify(b));
  }
  assert.equal((await s.call('GET', '/api/agents/999')).status, 404);
});
test('צ\'אט ציבורי: היסטוריה נשמרת, מידע פרטי לא נחשף', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  const pub = (await s.call('GET', `/api/public/${a.slug}`, undefined, { auth: false })).data;
  assert.deepEqual(Object.keys(pub).sort(), ['active', 'botName', 'color', 'demo', 'field', 'greeting', 'name', 'whatsapp']);
  const r1 = await s.say(a, { text: 'היי' });
  const r2 = await s.say(a, { text: 'עוד', conversationId: r1.data.conversationId });
  assert.equal(r2.status, 200);
  assert.deepEqual(s.calls[1].messages.map((m) => m.role), ['user', 'assistant', 'user', 'system']);
  assert.equal((await s.ok('GET', '/api/conversations'))[0].count, 4);
});
test('שיחה של סוכן אחד לא נגישה דרך סוכן אחר, ולא דרך הסטודיו', async (t) => {
  const s = await boot(t);
  const a = await s.agent(); const b = await s.agent({ name: 'פיצה', services: 'מגש 50 ₪' });
  const { conversationId } = (await s.say(a, { text: 'היי' })).data;
  assert.equal((await s.say(b, { text: 'x', conversationId })).status, 404);
  assert.equal((await s.call('POST', `/api/agents/${a.id}/test`, { text: 'x', conversationId })).status, 404);
  assert.equal(s.calls.length, 1);
  await s.say(b, { text: 'היי' });
  assert.ok(!s.calls[1].system[0].text.includes('מספרת רון'));
});
test('תיקון מגיע להוראות כבר בהודעה הבאה', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  const r = await s.ok('POST', `/api/agents/${a.id}/test`, { text: 'יש חניה?' });
  const [c] = await s.ok('POST', `/api/agents/${a.id}/corrections`, { question: 'יש חניה?', answer: 'כן, מאחור' });
  await s.ok('POST', `/api/agents/${a.id}/test`, { text: 'יש חניה?', conversationId: r.conversationId });
  assert.ok(!s.calls[0].system[0].text.includes('כן, מאחור') && s.calls[1].system[0].text.includes('כן, מאחור'));
  await s.ok('DELETE', `/api/corrections/${c.id}`);
  assert.deepEqual((await s.ok('GET', `/api/agents/${a.id}`)).corrections, []);
});
test('ליד מהצ\'אט מופיע ברשימה, ליד מניסיון לא', async (t) => {
  const s = await boot(t, (n) => (n % 2 ? lead() : say('נשמר')));
  const a = await s.agent();
  const tr = await s.ok('POST', `/api/agents/${a.id}/test`, { text: 'דנה 0501234567' });
  assert.equal(tr.captured.phone, '0501234567');
  assert.equal((await s.ok('GET', '/api/leads')).length, 0);
  await s.say(a, { text: 'דנה 0501234567' });
  const [l] = await s.ok('GET', '/api/leads');
  assert.equal(l.name, 'דנה'); assert.equal(l.owner_wa, '972527654321');
  await s.ok('PATCH', `/api/leads/${l.id}`, { handled: true });
  assert.equal((await s.ok('GET', '/api/me')).openLeads, 0);
});
test('בקשה לאדם: פנייה נרשמת, הלקוח מקבל וואטסאפ, וטלפון שנמסר אחר כך מצטרף אליה', async (t) => {
  const s = await boot(t, (n) => [human(), say('סימנתי'), lead(), say('נשמר')][n - 1]);
  const a = await s.agent();
  const r = await s.say(a, { text: 'תנו לי מנהל' });
  assert.equal(r.data.whatsapp, '972527654321');
  await s.say(a, { text: 'דנה 0501234567', conversationId: r.data.conversationId });
  const leads = await s.ok('GET', '/api/leads');
  assert.equal(leads.length, 1);
  assert.equal(leads[0].human_reason, 'תלונה'); assert.equal(leads[0].phone, '0501234567');
});
test('תקרה חודשית וסוכן מושהה: אין קריאה ל-API', async (t) => {
  const s = await boot(t);
  const a = await s.agent({ monthly_cap_usd: 0.001 });
  await s.say(a, { text: 'היי' });
  const r = await s.say(a, { text: 'היי' });
  assert.match(r.data.text, /שם וטלפון/); assert.equal(r.data.whatsapp, '972527654321');
  const saved = await s.say(a, { text: 'דנה 050-1234567', conversationId: r.data.conversationId });
  assert.match(saved.data.text, /נשמרו/);
  const [l] = await s.ok('GET', '/api/leads');
  assert.equal(l.phone, '0501234567'); assert.equal(l.name, 'דנה');
  assert.equal((await s.ok('GET', `/api/conversations/${r.data.conversationId}`)).messages.length, 4);
  const p = await s.agent({ active: false });
  assert.equal((await s.say(p, { text: 'היי' })).data.conversationId, null);
  assert.equal(s.calls.length, 1);
});
test('שגיאת API: הודעה בעברית, ההיסטוריה נקייה, העלות שכבר נצברה נשמרת', async (t) => {
  const boom = () => { throw new Anthropic.APIConnectionError({ message: 'secret detail' }); };
  const s = await boot(t, (n) => (n === 2 ? boom() : say('שלום')));
  const a = await s.agent();
  const { conversationId } = (await s.say(a, { text: 'א' })).data;
  const r = await s.say(a, { text: 'ב', conversationId });
  assert.equal(r.status, 502); assert.ok(!r.data.error.includes('secret'));
  await s.say(a, { text: 'ב', conversationId });
  assert.deepEqual(s.calls[2].messages.filter((m) => m.role !== 'system').map((m) => m.content), ['א', 'שלום', 'ב']);
});
test('התשובה נכשלה אחרי שהלקוח מסר פרטים: הליד לא הולך לאיבוד', async (t) => {
  const s = await boot(t, (n) => { if (n === 1) return lead(); throw new Anthropic.APIConnectionError({ message: 'x' }); });
  const a = await s.agent();
  const r = await s.say(a, { text: 'דנה 0501234567' });
  assert.equal(r.status, 200); assert.match(r.data.text, /נשמרו/);
  assert.equal((await s.ok('GET', '/api/leads')).length, 1);
  assert.ok((await s.ok('GET', '/api/finance')).total.cost > 0);
});
test('שתי הודעות במקביל באותה שיחה: השנייה נדחית', async (t) => {
  let release; const gate = new Promise((r) => (release = r));
  const s = await boot(t, async (n) => { if (n === 2) await gate; return say('ok'); });
  const a = await s.agent();
  const { conversationId } = (await s.say(a, { text: 'א' })).data;
  const first = s.say(a, { text: 'ב', conversationId });
  while (s.calls.length < 2) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await s.say(a, { text: 'ג', conversationId })).status, 409);
  release(); assert.equal((await first).status, 200);
});
test('כספים: תשלום פחות עלות, לפי השער שהוגדר', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  await s.agent({ name: 'מושהה', active: false });
  await s.say(a, { text: 'היי' });
  await s.ok('PUT', '/api/settings', { usdIls: 4 });
  const f = await s.ok('GET', '/api/finance');
  assert.equal(f.total.fee, 300);
  assert.ok(Math.abs(f.total.cost - 0.006 * 4) < 1e-9);
  assert.equal((await s.call('PUT', '/api/settings', { usdIls: 0 })).status, 400);
});
test('מחיקת שיחה מוחקת גם הודעות וליד, ומשאירה את העלות', async (t) => {
  const s = await boot(t, (n) => (n === 1 ? lead() : say('נשמר')));
  const a = await s.agent();
  const { conversationId } = (await s.say(a, { text: 'דנה 0501234567' })).data;
  await s.ok('DELETE', `/api/conversations/${conversationId}`);
  assert.equal((await s.ok('GET', '/api/leads')).length, 0);
  assert.equal((await s.call('GET', `/api/conversations/${conversationId}`)).status, 404);
  assert.ok((await s.ok('GET', '/api/finance')).total.cost > 0);
});
test('הודעות במקביל לא עוקפות את התקרה', async (t) => {
  const s = await boot(t, async () => { await new Promise((r) => setTimeout(r, 30)); return say('ok'); });
  const a = await s.agent({ monthly_cap_usd: 0.01 });
  await Promise.all(Array.from({ length: 15 }, () => s.say(a, { text: 'היי' })));
  assert.equal(s.calls.length, 1);
});
test('שני מפעילים: שמירה על גרסה ישנה נדחית', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  await s.ok('PUT', `/api/agents/${a.id}`, { ...a, services: 'תספורת 90 ₪' });
  assert.equal((await s.call('PUT', `/api/agents/${a.id}`, { ...a, hours: 'x' })).status, 409);
  assert.equal((await s.ok('GET', `/api/agents/${a.id}`)).services, 'תספורת 90 ₪');
});
test('ברכת ברירת המחדל עוקבת אחרי שם העסק', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  await s.ok('PUT', `/api/agents/${a.id}`, { ...a, name: 'שם חדש' });
  assert.match((await s.call('GET', `/api/public/${a.slug}`, undefined, { auth: false })).data.greeting, /שם חדש/);
});
test('תיקון חוזר לאותה שאלה מחליף את הקודם', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  for (const answer of ['80', '90']) await s.ok('POST', `/api/agents/${a.id}/corrections`, { question: 'כמה?', answer });
  assert.deepEqual((await s.ok('GET', `/api/agents/${a.id}`)).corrections.map((c) => c.answer), ['90']);
});
test('שיחות: סינון לפי לקוח ודפדוף', async (t) => {
  const s = await boot(t);
  const a = await s.agent(); const b = await s.agent({ name: 'פיצה' });
  await s.say(a, { text: '1' }); await s.say(a, { text: '2' }); await s.say(b, { text: '3' });
  assert.equal(PAGE, 100);
  assert.equal((await s.ok('GET', '/api/conversations')).length, 3);
  assert.equal((await s.ok('GET', `/api/conversations?agent=${a.id}`)).length, 2);
  assert.equal((await s.ok('GET', `/api/conversations?agent=${a.id}&offset=1`)).length, 1);
  assert.equal((await s.ok('GET', `/api/leads?agent=${b.id}`)).length, 0);
});
test('אי אפשר למחוק שיחה בזמן שהסוכן עונה בה', async (t) => {
  let release; const gate = new Promise((r) => (release = r));
  const s = await boot(t, async (n) => { if (n === 2) await gate; return say('ok'); });
  const a = await s.agent();
  const { conversationId } = (await s.say(a, { text: 'א' })).data;
  const reply = s.say(a, { text: 'ב', conversationId });
  while (s.calls.length < 2) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await s.call('DELETE', `/api/conversations/${conversationId}`)).status, 409);
  release(); assert.equal((await reply).status, 200);
});
test('קלט לא תקין והגבלת קצב', async (t) => {
  const s = await boot(t);
  const a = await s.agent();
  for (const b of [{ text: '' }, { text: 'א'.repeat(1501) }]) assert.equal((await s.say(a, b)).status, 400);
  assert.equal((await s.call('POST', `/api/public/${a.slug}/messages`, undefined, { auth: false })).status, 415);
  assert.equal((await s.call('GET', '/api/public/nope', undefined, { auth: false })).status, 404);
  let last;
  for (let i = 0; i < 20; i++) last = await s.say(a, { text: 'x' });
  assert.equal(last.status, 429);
});
test('אי אפשר לקרוא קבצים מחוץ לתיקייה הציבורית', async (t) => {
  const s = await boot(t);
  for (const path of ['/../package.json', '/..%2fsrc%2fserver.js', '/%2e%2e/src/db.js', '/fonts/LICENSE']) {
    const status = await new Promise((r) => http.get({ port: s.port, host: '127.0.0.1', path }, (x) => { x.resume(); r(x.statusCode); }));
    assert.equal(status, 404, path);
  }
});
