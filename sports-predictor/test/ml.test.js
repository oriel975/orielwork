import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitSoftmax, predictSoftmax, softmax, solve, rawWeights } from '../server/ml/softmax.js';
import { soccerRow, scheduleIndex, restDays, restDiffOf, SOCCER_FEATURES } from '../server/ml/features.js';

// deterministic pseudo-random numbers
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const draw = (p, u) => (u < p[0] ? 0 : u < p[0] + p[1] ? 1 : 2);

test('solve: small linear system', () => {
  const v = solve([[2, 1], [1, 3]], [3, 5]);
  assert.ok(Math.abs(v[0] - 0.8) < 1e-12 && Math.abs(v[1] - 1.4) < 1e-12);
  assert.equal(solve([[1, 2], [2, 4]], [1, 2]), null);
});

test('with no signal the model stays on the market', () => {
  const r = rng(7);
  const rows = [];
  for (let i = 0; i < 3000; i++) {
    const a = 0.2 + 0.5 * r(), d = 0.2 + 0.1 * r();
    const p = [a, d, 1 - a - d].map((v) => Math.max(0.05, v));
    const z = p.reduce((s, v) => s + v, 0);
    const pm = p.map((v) => v / z);
    rows.push({ x: [1, r() - 0.5], off: pm.map(Math.log), y: draw(pm, r()) });
  }
  const m = fitSoftmax(rows, { K: 3, l2: 0.01 });
  for (const w of m.W) for (const v of w) assert.ok(Math.abs(v) < 0.15, `weight ${v}`); // about 3 standard errors at n = 3000
  const p = predictSoftmax(m, [1, 0], [0.5, 0.3, 0.2].map(Math.log));
  assert.ok(Math.abs(p[0] - 0.5) < 0.03 && Math.abs(p[2] - 0.2) < 0.03);
});

test('learns a real signal the market misses', () => {
  const r = rng(11);
  const rows = [];
  // truth: home logit = market + 0.8·x (x is information the market does not have)
  for (let i = 0; i < 6000; i++) {
    const pm = [0.45, 0.27, 0.28];
    const x = r() * 2 - 1;
    const truth = softmax([Math.log(0.45) + 0.8 * x, Math.log(0.27), Math.log(0.28)]);
    rows.push({ x: [1, x], off: pm.map(Math.log), y: draw(truth, r()) });
  }
  const m = fitSoftmax(rows, { K: 3, l2: 1e-4 });
  const w = rawWeights(m, ['bias', 'x']);
  assert.ok(Math.abs(w[0].x - 0.8) < 0.15, `home weight ${w[0].x}`);
  assert.ok(Math.abs(w[1].x) < 0.15, `draw weight ${w[1].x}`);
  const hi = predictSoftmax(m, [1, 1], [0.45, 0.27, 0.28].map(Math.log));
  assert.ok(hi[0] > 0.6);
  assert.ok(Math.abs(hi.reduce((a, b) => a + b, 0) - 1) < 1e-12);
});

test('a strong L2 penalty pulls the model back to the market', () => {
  const r = rng(3);
  const rows = [];
  for (let i = 0; i < 2000; i++) {
    const x = r() * 2 - 1;
    const truth = softmax([0.5 * x + Math.log(0.6), Math.log(0.4)]);
    rows.push({ x: [1, x], off: [0.6, 0.4].map(Math.log), y: r() < truth[0] ? 0 : 1 });
  }
  const loose = fitSoftmax(rows, { K: 2, l2: 1e-4 });
  const tight = fitSoftmax(rows, { K: 2, l2: 10 });
  assert.ok(Math.abs(tight.W[0][1]) < Math.abs(loose.W[0][1]) / 10);
  assert.equal(tight.K, 2);
});

test('soccerRow: features and offset', () => {
  const market = [0.5, 0.25, 0.25];
  const row = soccerRow({ market, open: [0.45, 0.27, 0.28], model: [0.6, 0.2, 0.2], sample: { home: 10, away: 30 }, restDiff: 10 });
  assert.equal(row.x.length, SOCCER_FEATURES.length);
  assert.equal(row.x[0], 1);
  assert.ok(Math.abs(row.x[1] - Math.log(2)) < 1e-12); // mktH
  assert.ok(Math.abs(row.x[2]) < 1e-12); // mktD: draw = away
  assert.ok(Math.abs(row.x[4] - 0.5 * (Math.log(3) - Math.log(2))) < 1e-12); // dmH scaled by 10/20
  assert.ok(row.x[6] > 0); // the market moved towards home
  assert.equal(row.x[8], 1); // rest capped at +7 days
  assert.deepEqual(row.off, market.map(Math.log));
  const bare = soccerRow({ market });
  assert.deepEqual(bare.x.slice(4), [0, 0, 0, 0, 0]);
  assert.equal(soccerRow({ market: [0.5, 0.5] }), null);
  assert.equal(soccerRow({ market: null }), null);
});

test('rest days from the schedule', () => {
  const D = 86400000;
  const t0 = Date.UTC(2026, 10, 1);
  const idx = scheduleIndex([
    { home: 'A', away: 'B', t: t0 },
    { home: 'C', away: 'A', t: t0 + 3 * D },
    { home: 'B', away: 'D', t: t0 + 5 * D },
  ]);
  assert.equal(restDays(idx, 'A', t0 + 7 * D), 4);
  assert.equal(restDays(idx, 'B', t0 + 7 * D), 2);
  assert.equal(restDays(idx, 'A', t0 + 3 * D), 3); // the fixture itself is ignored
  assert.equal(restDays(idx, 'Z', t0), null);
  assert.equal(restDays(idx, 'A', t0 + 40 * D), null);
  assert.equal(restDiffOf(idx, 'A', 'B', t0 + 7 * D), 2);
});

test('soccerRow: the line move is measured within one book when given', () => {
  // consensus market differs from DraftKings, but DraftKings did not move: no move
  const row = soccerRow({ market: [0.5, 0.25, 0.25], open: [0.45, 0.27, 0.28], openCurrent: [0.45, 0.27, 0.28] });
  assert.ok(Math.abs(row.x[6]) < 1e-12 && Math.abs(row.x[7]) < 1e-12);
});

test('createMl loads a model file and applies it live', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createMl, openingLine, soccerMl } = await import('../server/ml/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-'));
  const F = SOCCER_FEATURES.length;
  const W = [new Array(F).fill(0), new Array(F).fill(0)];
  W[0][0] = 0.2; // a pure home boost on top of the market
  fs.writeFileSync(path.join(dir, 'soccer.json'), JSON.stringify({ pool: 'soccer', features: SOCCER_FEATURES, K: 3, W, scale: new Array(F).fill(1), n: 5000, adopted: false, evaluation: { games: 10 } }));
  fs.writeFileSync(path.join(dir, 'stale.json'), JSON.stringify({ pool: 'nba', features: ['old'], W: [[0]] }));
  const ml = createMl(dir);
  const m = ml.get('soccer');
  assert.ok(m);
  assert.equal(ml.get('nba'), null);
  assert.equal(ml.info().soccer.adopted, false);
  const market = { home: 0.4, draw: 0.3, away: 0.3 };
  const p = soccerMl(m, { market });
  assert.ok(p.home > 0.4 && Math.abs(p.home + p.draw + p.away - 1) < 1e-12);
  assert.equal(soccerMl(null, { market }), null);
  assert.equal(soccerMl(m, { market: null }), null);
  const line = openingLine([{ h2h: { home: 2, draw: 3.5, away: 3.8 } }, { h2h: { home: 2.1, draw: 3.4, away: 3.6 }, h2hOpen: { home: 2.3, draw: 3.3, away: 3.2 } }]);
  assert.ok(line.open[0] < line.current[0]); // the home price shortened since the opening
  assert.equal(openingLine([{ h2h: { home: 1.5, away: 2.6 }, h2hOpen: { home: 1.6, away: 2.4 } }]), null);
  createMl(null).get('soccer'); // no directory: no model, no crash
});

test('trackRecord: the ML is scored on the same games as the market and the blend', async () => {
  const { trackRecord } = await import('../server/backtest.js');
  const base = { threeWay: true, league: 'eng.1', model: { home: 0.5, draw: 0.25, away: 0.25 }, fair: { home: 0.5, draw: 0.25, away: 0.25 } };
  const log = {
    a: { ...base, market: { home: 0.5, draw: 0.25, away: 0.25 }, ml: { home: 0.6, draw: 0.2, away: 0.2 }, result: { hs: 1, as: 0 } },
    b: { ...base, market: { home: 0.5, draw: 0.25, away: 0.25 }, ml: null, result: { hs: 0, as: 1 } },
    c: { ...base, market: null, ml: null, result: { hs: 2, as: 2 } },
  };
  const r = trackRecord(log);
  assert.equal(r.ml.n, 1);
  assert.equal(r.mlSame.n, 1);
  assert.ok(Math.abs(r.mlSame.ml + Math.log(0.6)) < 1e-12);
  assert.ok(Math.abs(r.mlSame.market + Math.log(0.5)) < 1e-12);
  assert.equal(r.fair.n, 3);
  assert.equal(trackRecord({}).mlSame.n, 0);
});
