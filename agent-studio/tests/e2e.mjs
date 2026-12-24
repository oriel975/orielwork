// בדיקה בדפדפן, על השרת האמיתי עם לקוח ההדגמה. צילומי מסך נשמרים ב-tests/screenshots.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createApp } from '../src/server.js';
import { openDb } from '../src/db.js';
import { createDemoClient } from '../src/demo-client.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const SHOTS = new URL('./screenshots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const server = createApp({ db: openDb(':memory:'), client: createDemoClient(), password: 'demo-password', demo: true });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const errors = [];
const TIMEOUT = 5000;
const watch = (page) => {
  page.setDefaultTimeout(TIMEOUT);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/status of 40[01]/.test(m.text()) && errors.push(m.text()));
};
const noOverflow = async (p, label) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `גלילה לרוחב: ${label}`);
const step = async (name, fn) => { await fn(); console.log('ok', name); };

try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'he-IL' })).newPage();
  watch(page);
  const shot = (n, p = page) => p.screenshot({ path: `${SHOTS}${n}.png` });
  const ask = async (p, text) => { const n = await p.locator('.msg.bot .bubble:not(.typing)').count(); await p.getByLabel('הודעה', { exact: true }).fill(text); await p.getByRole('button', { name: 'שליחה', exact: true }).click(); await p.locator('.msg.bot .bubble:not(.typing)').nth(n).waitFor(); return p.locator('.msg.bot .bubble:not(.typing)').last().innerText(); };

  await step('כניסה', async () => {
    await page.goto(base);
    await page.getByLabel('סיסמה').fill('wrong');
    await page.getByRole('button', { name: 'כניסה' }).click();
    await page.getByText('סיסמה שגויה').waitFor();
    await shot('1-login');
    await page.getByLabel('סיסמה').fill('demo-password');
    await page.getByRole('button', { name: 'כניסה' }).click();
    await page.getByText('עוד אין לקוחות').waitFor();
  });
  await step('יצירת סוכן', async () => {
    await page.getByRole('link', { name: 'לקוח חדש' }).click();
    await page.getByRole('button', { name: 'יצירת סוכן' }).click();
    await page.getByText('חסר: שם העסק').waitFor();
    for (const [l, v] of [['שם העסק', 'המספרה של רון'], ['תחום', 'מספרה'], ['כתובת ואזור שירות', 'הרצל 12, רחובות'], ['טלפון בעל העסק', '052-7654321'], ['שעות פעילות', 'א-ה 9:00-19:00\nו 8:30-14:00'], ['שירותים ומחירים', 'תספורת גבר 80 ₪\nתספורת אישה 160 ₪'], ['שם הסוכן', 'רוני'], ['תשלום חודשי מהלקוח (₪)', '350'], ['צבע', '#c62f4b']]) await page.getByLabel(l, { exact: true }).fill(v);
    await page.getByRole('button', { name: 'יצירת סוכן' }).click();
    await page.getByText('קישור ללקוח').waitFor();
  });
  await step('ניסיון ותיקון', async () => {
    assert.match(await ask(page, 'כמה עולה תספורת?'), /80 ₪/);
    await ask(page, 'יש חניה?');
    await page.getByRole('button', { name: 'תיקון', exact: true }).last().click();
    await page.getByLabel('מה הסוכן צריך לענות').fill('כן, חניה חינם מאחורי הבניין');
    await page.getByRole('button', { name: 'שמירת תיקון' }).click();
    await page.getByText('התיקון נשמר').waitFor();
    assert.match(await ask(page, 'יש חניה?'), /חינם מאחורי/);
    await shot('2-agent');
  });
  await step('שינוי בטופס נשמר ונבדק בהודעה הבאה', async () => {
    await page.getByLabel('שירותים ומחירים').fill('תספורת גבר 90 ₪');
    assert.match(await ask(page, 'כמה עולה?'), /90 ₪/);
  });
  const link = await page.locator('.share code').innerText();
  await step('הדף הציבורי בטלפון, ליד והעברה לאדם', async () => {
    const mob = await (await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined, locale: 'he-IL' })).newPage();
    watch(mob);
    await mob.goto(link);
    assert.match(await ask(mob, 'כמה עולה תספורת?'), /90 ₪/);
    assert.match(await ask(mob, 'דנה לוי 050-1234567'), /נשמרו/);
    await ask(mob, 'אפשר לדבר עם נציג?');
    assert.match(await mob.getByRole('link', { name: 'לדבר עם העסק בוואטסאפ' }).getAttribute('href'), /972527654321/);
    await noOverflow(mob, 'צ\'אט');
    await shot('3-public', mob);
    await mob.reload();
    await mob.getByText('דנה לוי 050-1234567').waitFor();
    await mob.getByRole('link', { name: 'לדבר עם העסק בוואטסאפ' }).waitFor();
  });
  await step('לידים, שיחות וכספים', async () => {
    await page.getByRole('link', { name: 'לידים' }).click();
    await page.getByText('דנה לוי').waitFor();
    await page.getByText('צריך מענה אנושי').waitFor();
    assert.match(decodeURIComponent(await page.getByRole('link', { name: 'שליחה לבעל העסק' }).getAttribute('href')), /972527654321.*0501234567/s);
    await shot('4-leads');
    await page.getByRole('link', { name: 'לשיחה' }).click();
    await page.getByText('אפשר לדבר עם נציג?').waitFor();
    await page.getByRole('link', { name: 'כספים' }).click();
    await page.getByText('הלקוחות משלמים').waitFor();
    await shot('5-finance');
  });
  await step('מעבר מהיר בין מסכים מציג את המסך האחרון', async () => {
    await page.route('**/api/finance', async (r) => { await new Promise((x) => setTimeout(x, 300)); await r.continue(); });
    await page.getByRole('link', { name: 'לידים' }).click();
    await page.getByRole('heading', { name: 'לידים' }).waitFor();
    await page.getByRole('link', { name: 'כספים' }).click();
    await page.getByRole('link', { name: 'לידים' }).click();
    await page.waitForTimeout(600);
    assert.equal(await page.locator('h1').innerText(), 'לידים');
    await page.unroute('**/api/finance');
  });
  await step('ההתחברות פגה באמצע עריכה: הטקסט נשאר', async () => {
    await page.goto(base + '/#/agent/1');
    await page.getByLabel('שעות פעילות').fill('א-ה 10:00-20:00');
    await page.context().clearCookies();
    await page.getByRole('button', { name: 'שמירה', exact: true }).click();
    await page.getByLabel('סיסמה').fill('demo-password');
    await page.getByRole('button', { name: 'כניסה' }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(await page.getByLabel('שעות פעילות').inputValue(), 'א-ה 10:00-20:00');
    await page.getByRole('button', { name: 'שמירה', exact: true }).click();
    await page.locator('.savebar').getByText('נשמר', { exact: true }).waitFor();
  });
  await step('הטמעה באתר אחר', async () => {
    const site = await browser.newPage();
    watch(site);
    // אתר בכתובת אחרת, כמו אתר אמיתי של לקוח
    const shop = http.createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(q.url === '/' ? `<body><h1>shop</h1><script src="${base}/embed.js" data-agent="${link.split('/').pop()}" data-color="#c62f4b" async></script></body>` : ''));
    await new Promise((r) => shop.listen(0, '127.0.0.1', r));
    await site.goto(`http://127.0.0.1:${shop.address().port}/`);
    await site.getByRole('button', { name: 'צ\'אט' }).click();
    await site.frameLocator('iframe').getByText('המספרה של רון').first().waitFor();
    await site.getByRole('button', { name: 'סגירה' }).click();
    assert.equal(await site.locator('iframe').isVisible(), false);
    await site.close();
    shop.close();
  });
  await step('כל המסכים בטלפון', async () => {
    const extra = [['פיצה נאפולי', 'פיצרייה', '#0b7a4b'], ['אור אינסטלציה', 'אינסטלטור', '#ffb703'], ['קליניקת נועם', 'פיזיותרפיה', '#1f6f9f']];
    for (const [name, field, color] of extra) await page.evaluate((b) => fetch('/api/agents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), { name, field, color, active: name !== 'קליניקת נועם', monthly_fee_ils: 400 });
    await page.goto(base + '/#/');
    await page.getByText('פיצה נאפולי').waitFor();
    await shot('6-clients');
    await page.setViewportSize({ width: 375, height: 760 });
    for (const [hash, name] of [['#/', 'clients'], ['#/agent/1', 'agent'], ['#/leads', 'leads'], ['#/conversations', 'conversations'], ['#/finance', 'finance']]) {
      await page.goto(base + '/' + hash);
      await page.waitForLoadState('networkidle');
      await noOverflow(page, name);
      await shot('m-' + name);
    }
  });
  assert.deepEqual(errors, []);
  console.log('הכול עבר');
} finally {
  await browser.close();
  server.close();
}
