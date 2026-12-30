import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache } from '../server/lib/cache.js';
import { withTimeout, fetchJson } from '../server/lib/http.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('withTimeout: fallback runs only on a real timeout', async () => {
  let fired = 0;
  const fast = await withTimeout(sleep(5).then(() => 'data'), 50, () => { fired++; return 'fallback'; });
  assert.equal(fast, 'data');
  await sleep(80); // past the timeout: the cleared timer must not fire
  assert.equal(fired, 0);
  const slow = await withTimeout(sleep(80).then(() => 'data'), 20, () => { fired++; return 'fallback'; });
  assert.equal(slow, 'fallback');
  assert.equal(fired, 1);
});

test('fetchJson pacing: a 429 pauses requests already waiting for the host', async () => {
  // TheSportsDB's free key allows ~10-12 requests a minute and counts refused ones too.
  // On 29.12.2026, 48 of 98 requests were refused: callers queued before a 429 kept their
  // slots and fired during the pause, so the host stayed blocked.
  const orig = globalThis.fetch;
  const calls = [];
  const t0 = Date.now();
  globalThis.fetch = async (url) => {
    calls.push(Date.now() - t0);
    if (calls.length === 1) return new Response('{}', { status: 429, headers: { 'retry-after': '0.3' } });
    return new Response(JSON.stringify({ ok: calls.length }), { status: 200 });
  };
  try {
    const url = (i) => `https://pace-test.example/x?i=${i}`;
    const res = await Promise.all([0, 1, 2].map((i) => fetchJson(url(i), { minIntervalMs: 60, retries: 2 })));
    assert.equal(res.length, 3);
    for (const r of res) assert.ok(r.ok >= 2, 'every caller gets a successful answer');
    assert.equal(calls.length, 4, 'one refused call, then one call per request');
    for (const t of calls.slice(1)) assert.ok(t >= 280, `no call during the 300 ms pause (call at ${t} ms)`);
    for (let i = 2; i < calls.length; i++) assert.ok(calls[i] - calls[i - 1] >= 50, `calls stay paced (${calls[i] - calls[i - 1]} ms apart)`);
  } finally {
    globalThis.fetch = orig;
  }
});

test('cache swr returns the stale value at once and refreshes in the background', async () => {
  const cache = createCache();
  let calls = 0;
  const fn = async () => { calls++; await sleep(40); return calls; };
  assert.equal(await cache.wrap('k', 1, fn, { swr: true }), 1);
  await sleep(5); // expire
  const t0 = Date.now();
  assert.equal(await cache.wrap('k', 1000, fn, { swr: true }), 1, 'stale value served');
  assert.ok(Date.now() - t0 < 30, 'did not wait for the refresh');
  await sleep(60);
  assert.equal(await cache.wrap('k', 1000, fn, { swr: true }), 2, 'refreshed value');
  assert.equal(calls, 2);
});

test('cache without swr waits for the refresh', async () => {
  const cache = createCache();
  let calls = 0;
  const fn = async () => { calls++; await sleep(20); return calls; };
  await cache.wrap('k', 1, fn);
  await sleep(5);
  assert.equal(await cache.wrap('k', 1000, fn), 2);
});

test('TheSportsDB season fallbacks', async () => {
  const { seasonCandidates } = await import('../server/providers/tsdb.js');
  assert.deepEqual(seasonCandidates('2026'), ['2026', '2026-2027']);
  assert.deepEqual(seasonCandidates('2026-2027'), ['2026-2027', '2026']);
});

test('model weight scales with sample size', async () => {
  const { modelWeight } = await import('../server/engine.js');
  assert.equal(modelWeight(0.3, { home: 30, away: 40 }, true, true), 0.3);
  assert.ok(Math.abs(modelWeight(0.3, { home: 5, away: 20 }, true, true) - 0.125) < 1e-9);
  assert.equal(modelWeight(0.3, { home: 0, away: 0 }, true, true), 0);
  assert.equal(modelWeight(0.3, { home: 5, away: 5 }, true, false), 1, 'no market → model only');
  assert.equal(modelWeight(0.3, null, false, true), 0, 'no model → market only');
  assert.equal(modelWeight(0.3, { home: 30, away: 40 }, true, true, 0.05), 0.05, 'pool cap');
  assert.equal(modelWeight(0.3, { home: 30, away: 40 }, true, false, 0.05), 1, 'cap ignored without a market');
  const { POOLS } = await import('../server/leagues.js');
  assert.ok(POOLS.ncaab.maxModelWeight <= 0.05);
  assert.ok(POOLS.soccer.maxModelWeight <= 0.05, 'soccer: market alone best on 3,133 games (4.12)');
  assert.ok(POOLS.nba.maxModelWeight <= 0.1, 'NBA capped (closing-line recheck 3.12)');
  assert.ok(POOLS.nfl.maxModelWeight <= 0.1, 'NFL capped (walk-forward recheck 12.12: market best in the recent half)');
});

test('points totals follow the market line when a book quotes one', async () => {
  const { expectedTotal } = await import('../server/engine.js');
  assert.equal(expectedTotal(228.4, 217.5, 160), 217.5, 'market line wins over the model');
  assert.equal(expectedTotal(161.2, null, 160), 161.2, 'no book (EuroLeague): the model');
  assert.equal(expectedTotal(null, 44.5, 44), 44.5);
  assert.equal(expectedTotal(null, null, 44), 44, 'neither: the sport default');
});

test('basic auth', async () => {
  const { checkBasicAuth } = await import('../server/lib/auth.js');
  const hdr = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
  assert.equal(checkBasicAuth(undefined, ''), true, 'no password configured → open');
  assert.equal(checkBasicAuth(undefined, 'secret'), false);
  assert.equal(checkBasicAuth(hdr('any', 'secret'), 'secret'), true);
  assert.equal(checkBasicAuth(hdr('any', 'wrong'), 'secret'), false);
  assert.equal(checkBasicAuth(hdr('x', 'pa:ss'), 'pa:ss'), true, 'colon inside password');
});

test('TheSportsDB: stale "not started" after kick-off is shown as awaiting result', async () => {
  const { normalize } = await import('../server/providers/tsdb.js');
  const league = { key: 'isr.basket', sport: 'basketball' };
  const ev = (minsFromNow, status, hs = null, as = null) => ({
    idEvent: '1', name: 'A vs B', start: new Date(Date.now() + minsFromNow * 60000).toISOString(),
    homeName: 'A', awayName: 'B', hs, as, status, progress: '', postponed: false,
  });
  assert.equal(normalize(ev(60, 'NS'), league).state, 'pre');
  const stale = normalize(ev(-300, 'NS'), league);
  assert.equal(stale.state, 'off');
  assert.equal(stale.status.short, 'ממתין לתוצאה');
  assert.equal(normalize(ev(-300, 'FT', 67, 73), league).state, 'post');
  assert.equal(normalize(ev(-300, 'NS', 67, 73), league).state, 'post', 'scores present → finished');
});

test('TheSportsDB round cache lifetime', async () => {
  const { roundTtl } = await import('../server/providers/tsdb.js');
  const DAY = 86400000, now = Date.now();
  const ev = (daysAgo, status) => ({ start: new Date(now - daysAgo * DAY).toISOString(), status });
  assert.equal(roundTtl([ev(20, 'FT'), ev(19, 'FT')], now), 30 * DAY, 'old finished round');
  assert.equal(roundTtl([ev(3, 'FT'), ev(4, 'FT')], now), 5 * DAY, 'recent finished round');
  assert.equal(roundTtl([ev(1, 'FT'), ev(1, 'NS')], now), 90000, 'round in progress');
  // Future rounds are kept until 2 days before their first game (at most 3 days): on 30.12.2026,
  // 24 of 58 morning requests were future rounds re-fetched after a 30-minute lifetime.
  assert.equal(roundTtl([ev(-0.5, 'NS')], now), 30 * 60000, 'round starting within 2 days');
  assert.equal(roundTtl([ev(-2.2, 'NS'), ev(-3, 'NS')], now), 17280000, 'round starting in 2.2 days: 4.8 h');
  assert.equal(roundTtl([ev(-3.5, 'NS'), ev(-4, 'NS')], now), 1.5 * DAY, 'kept until 2 days before its first game');
  assert.equal(roundTtl([ev(-10, 'NS')], now), 3 * DAY, 'far round: at most 3 days');
  assert.equal(roundTtl([ev(-0.1, 'NS')], now), 90000, 'game within hours');
  // A finished round held open only by a game still "not started" days after its date
  // (TheSportsDB never filled it in: 8 Turkish/Greek rounds were re-fetched every morning).
  assert.equal(roundTtl([ev(30, 'FT'), ev(30, 'NS')], now), 2 * DAY, 'stale unplayed game');
  assert.equal(roundTtl([ev(1, 'FT'), ev(1, 'NS')], now), 90000, 'a game from yesterday may still get its score');
});

test('per-sport weight caps are exposed and described', async () => {
  const { weightCaps, POOLS } = await import('../server/leagues.js');
  const caps = weightCaps();
  assert.equal(caps.soccer, POOLS.soccer.maxModelWeight);
  assert.ok(!('eurobasket' in caps), 'uncapped pools are left out');
  const { capsHtml } = await import('../public/lib.js');
  const n = (name, x) => `<bdi>${name} <span class="num">${x}</span></bdi>`;
  assert.equal(capsHtml({ ncaab: 0.05, nba: 0.1, soccer: 0.05 }), `${n('כדורגל', '5%')}, ${n('NBA', '10%')}, ${n('כדורסל מכללות', '5%')}`);
  assert.equal(capsHtml(null), '');
});
