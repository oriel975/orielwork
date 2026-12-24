import test from 'node:test';
import assert from 'node:assert/strict';
import { runTurn, FALLBACK_TEXT } from '../src/agent.js';
import { createDemoClient } from '../src/demo-client.js';

const AGENT = { name: 'מספרת רון', bot_name: 'רוני', field: 'מספרה', services: 'תספורת 80 ₪', model: 'claude-opus-5-6' };
const text = (t, stop_reason = 'end_turn') => ({ model: AGENT.model, stop_reason, content: [{ type: 'text', text: t }], usage: {} });
const call = (name, input, stop_reason = 'tool_use') => ({ model: AGENT.model, stop_reason, content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', id: 't1', name, input }], usage: {} });

function fake(...replies) {
  const calls = [];
  return { calls, beta: { messages: { create: async (req) => { calls.push(structuredClone(req)); return replies.length > 1 ? replies.shift() : replies[0]; } } } };
}
const run = (client, over = {}) => {
  const seen = { leads: [], human: [], usage: 0 };
  return runTurn({ client, agent: AGENT, history: [], text: 'שלום', onUsage: () => seen.usage++, onLead: (l) => seen.leads.push(l), onHuman: (r) => seen.human.push(r), ...over }).then((r) => ({ ...r, ...seen }));
};

test('תשובה רגילה, עם ההיסטוריה', async () => {
  const c = fake(text('היי!'));
  const r = await run(c, { history: [{ role: 'user', text: 'א' }, { role: 'assistant', text: 'ב' }] });
  assert.equal(r.text, 'היי!');
  assert.equal(r.usage, 1);
  assert.deepEqual(c.calls[0].messages.map((m) => m.role), ['user', 'assistant', 'user', 'system']);
});
test('ליד נשמר עם טלפון מנורמל, והתור נשלח חזרה בלי שינוי', async () => {
  const c = fake(call('save_lead', { name: 'דנה', phone: '+972 50-1234567', request: 'תספורת' }), text('נשמר'));
  const r = await run(c);
  assert.deepEqual(r.leads, [{ name: 'דנה', phone: '0501234567', request: 'תספורת' }]);
  assert.equal(c.calls[1].messages.at(-2).content[0].type, 'thinking');
  assert.equal(c.calls[1].messages.at(-1).content[0].is_error, undefined);
  assert.equal(r.usage, 2);
});
test('טלפון לא תקין לא נשמר והסוכן מתבקש לשאול שוב', async () => {
  const c = fake(call('save_lead', { name: 'דנה', phone: '123', request: 'x' }), text('אפשר לבדוק את המספר?'));
  const r = await run(c);
  assert.equal(r.leads.length, 0);
  assert.equal(c.calls[1].messages.at(-1).content[0].is_error, true);
});
test('העברה לאדם', async () => {
  const r = await run(fake(call('request_human', { reason: 'תלונה' }), text('סומן')));
  assert.equal(r.handoff, true);
  assert.deepEqual(r.human, ['תלונה']);
});
test('סירוב מחזיר הודעה סבירה', async () => {
  const r = await run(fake({ ...text(''), content: [], stop_reason: 'refusal' }));
  assert.equal(r.text, FALLBACK_TEXT);
});
test('פלט שלא התאים לסכמה: לא מריצים כלים, מנסים שוב', async () => {
  const r = await run(fake(call('save_lead', { name: 'דנה', phone: '0501234567', request: 'x' }, 'schema_enforcement_failed'), text('היי')));
  assert.equal(r.leads.length, 0);
  assert.equal(r.text, 'היי');
});
test('לולאת כלים אינסופית נעצרת', async () => {
  const c = fake(call('request_human', { reason: 'x' }));
  const r = await run(c);
  assert.equal(c.calls.length, 5);
  assert.equal(r.text, FALLBACK_TEXT);
});
test('אחרי מודל גיבוי לא מחזירים מחשבות וכלים שלפני המעבר', async () => {
  const res = call('request_human', { reason: 'x' });
  res.content = [{ type: 'thinking' }, { type: 'tool_use', id: 'old', name: 'request_human', input: {} }, { type: 'fallback' }, ...res.content];
  const c = fake(res, text('ok'));
  await run(c);
  assert.deepEqual(c.calls[1].messages.at(-2).content.map((b) => b.type), ['fallback', 'thinking', 'tool_use']);
  assert.equal(c.calls[1].messages.at(-1).content.length, 1);
});
test('לקוח ההדגמה: מחיר, תיקון וליד', async () => {
  const c = createDemoClient();
  assert.match((await run(c, { text: 'כמה עולה?' })).text, /80 ₪/);
  assert.equal((await run(c, { text: 'יש חניה?', corrections: [{ question: 'יש חניה?', answer: 'כן, מאחור' }] })).text, 'כן, מאחור');
  assert.equal((await run(c, { text: 'דנה לוי 050-1234567' })).leads[0].name, 'דנה לוי');
});
