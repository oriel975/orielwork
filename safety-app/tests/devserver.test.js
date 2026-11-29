const test = require('node:test');
const assert = require('node:assert/strict');
const { createDevServer } = require('../dev/server');

async function withServer(fn) {
  const { server, backend } = createDevServer({ seedData: true });
  await new Promise((r) => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    await fn(base, backend);
  } finally {
    server.close();
  }
}

const api = (base, action, payload, token) =>
  fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ action, payload, token }) }).then((r) => r.json());

test('dev server: seeded login, dashboard, photos and dev config', async () => {
  await withServer(async (base) => {
    const login = await api(base, 'login', { phone: '0500000000', pin: '1234' });
    assert.equal(login.ok, true);
    const dash = await api(base, 'dashboard', {}, login.data.token);
    assert.equal(dash.data.projects.length, 3);
    const cover = dash.data.projects[0].coverId;
    const img = await fetch(base + '/drive/' + cover);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
    const cfg = await (await fetch(base + '/config.js')).text();
    assert.match(cfg, /apiUrl: '\/api'/);
  });
});

test('dev server refuses paths outside web/', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/..%2fserver%2fCode.gs');
    assert.equal(r.status, 404);
    const r2 = await fetch(base + '/drive/nope');
    assert.equal(r2.status, 404);
  });
});
