import test from 'node:test';
import assert from 'node:assert/strict';
import { costUsd, responseCost } from '../src/pricing.js';
import { findPhone, normalizePhone, waNumber } from '../src/phone.js';
import { buildSystemPrompt } from '../src/prompt.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

test('עלות כוללת קלט, פלט, כתיבה למטמון וקריאה ממנו', () => {
  near(costUsd('claude-opus-5-6', { input_tokens: 1e6, output_tokens: 1e6 }), 24);
  near(costUsd('claude-opus-5-6', { cache_creation_input_tokens: 1e6, cache_read_input_tokens: 1e6 }), 5.2);
  near(costUsd('claude-haiku-5-5', { input_tokens: 1e6, output_tokens: 1e6 }), 3);
  near(costUsd('claude-haiku-5-5', { input_tokens: 1e5, output_tokens: 1e5 }), 0.06);
});
test('מודל לא מוכר מתומחר לא פחות מהמודל היקר שלנו', () => {
  const u = { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 1000 };
  assert.ok(costUsd('some-new-model', u) > costUsd('claude-opus-5-6', u));
});
test('כשהיה מודל גיבוי סוכמים את כל הניסיונות', () => {
  const r = responseCost({ model: 'claude-sonnet-5-6', usage: { input_tokens: 1e6, output_tokens: 0, iterations: [
    { type: 'message', model: 'claude-opus-5-6', input_tokens: 1e6, output_tokens: 0 },
    { type: 'fallback_message', model: 'claude-sonnet-5-6', input_tokens: 1e6, output_tokens: 0 },
  ] } });
  near(r.costUsd, 6);
  assert.equal(r.inputTokens, 2e6);
});
test('טלפונים', () => {
  for (const s of ['050-123-4567', '+972 50 123 4567', '972501234567', '00972501234567', '+972-050-1234567']) assert.equal(normalizePhone(s), '0501234567', s);
  assert.equal(normalizePhone('03-1234567'), '031234567');
  for (const s of ['', null, '123', '05012345', '050123456789', 'אין לי']) assert.equal(normalizePhone(s), null);
  assert.equal(waNumber('050-1234567'), '972501234567');
});
test('טלפון בתוך הודעה', () => {
  assert.deepEqual(findPhone('דנה לוי, 050-123 4567'), { phone: '0501234567', rest: 'דנה לוי' });
  assert.equal(findPhone('+972 50-1234567').phone, '0501234567');
  assert.equal(findPhone('הזמנה 123456789012 ב-80 ₪'), null);
});
test('ההוראות כוללות את פרטי העסק, תיקונים ואיסור להמציא', () => {
  const p = buildSystemPrompt({ name: 'מספרת רון', bot_name: 'רוני', field: 'מספרה', services: 'תספורת גבר 80 ₪', hours: '', address: '', faq: '', rules: '' }, [{ question: 'יש חניה?', answer: 'כן, מאחור' }]);
  for (const s of ['מספרת רון', 'רוני', 'תספורת גבר 80 ₪', 'יש חניה?', 'כן, מאחור', 'לא מעריכים ולא מנחשים']) assert.ok(p.includes(s), s);
  assert.ok(!p.includes('## שעות פעילות') && !p.includes('undefined'));
});
