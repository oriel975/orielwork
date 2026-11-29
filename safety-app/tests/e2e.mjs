// בדיקות קצה-לקצה בדפדפן אמיתי מול שרת הפיתוח (קוד השרת האמיתי על fakes).
// הרצה: npm run e2e   (צילומי מסך נשמרים ב-tests/screenshots/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const { createDevServer } = require('../dev/server.js');

const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname), 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

let server, base, browser;

test.before(async () => {
  ({ server } = createDevServer({ seedData: true }));
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await chromium.launch();
});
test.after(async () => {
  await browser?.close();
  server?.close();
});

async function phone() {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.errors = errors;
  return page;
}

async function login(page, phoneNo = '0500000000', pin = '1234') {
  await page.goto(base);
  await page.getByLabel('מספר טלפון').fill(phoneNo);
  await page.getByLabel('קוד אישי').fill(pin);
  await page.getByRole('button', { name: 'כניסה' }).click();
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false });
}

test('login with a wrong pin shows an error, the right pin opens the dashboard', async () => {
  const page = await phone();
  await login(page, '0500000000', '9999');
  await page.getByText('טלפון או קוד שגויים').waitFor();
  await page.getByLabel('קוד אישי').fill('1234');
  await page.getByRole('button', { name: 'כניסה' }).click();
  await page.getByRole('heading', { name: 'מגדלי הים — בניין A' }).waitFor();
  const cards = page.locator('[data-test=project-card]');
  assert.equal(await cards.count(), 3);
  const scores = await page.locator('[data-test=score]').allTextContents();
  const nums = scores.map((s) => parseInt(s, 10));
  assert.deepEqual([...nums].sort((a, b) => a - b), nums, 'lowest score first');
  await shot(page, '01-dashboard');
  assert.deepEqual(page.errors, []);
});

test('session survives a reload and logout returns to login', async () => {
  const page = await phone();
  await login(page);
  await page.locator('[data-test=project-card]').first().waitFor();
  await page.reload();
  await page.locator('[data-test=project-card]').first().waitFor();
  await page.getByRole('button', { name: 'תפריט' }).click();
  await page.getByRole('button', { name: 'יציאה' }).click();
  await page.getByLabel('מספר טלפון').waitFor();
});
