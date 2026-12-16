// Train and test the machine-learning layer for soccer 1X2.
//
//   NODE_USE_ENV_PROXY=1 node scripts/train-ml.mjs [--days 300] [--no-fetch]
//   --market open --out <file>: experiment against the OPENING line instead
//     (features known at opening time only); written to <file>, never to data/ml.
//
// 1. Past games of the ESPN soccer leagues, with DraftKings opening and closing
//    1X2 prices (ESPN pickcenter, cached in data/cache/ml-lines-soccer.json).
// 2. Ratings-model probabilities refitted every week from earlier games only.
// 3. Rolling test: for each week, train on all earlier weeks and predict that
//    week. Compared with the closing market, the ratings model and what the app
//    shows today (model + market blend).
// 4. Fit on every game and write data/ml/soccer.json. The app uses the model in
//    place of its blend only when `adopted` is true; otherwise it is shown and
//    logged alongside ("shadow mode") so its live record builds up.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCache } from '../server/lib/cache.js';
import { createEspn } from '../server/providers/espn.js';
import { createTsdb } from '../server/providers/tsdb.js';
import { leaguesInPool, POOLS } from '../server/leagues.js';
import { mapLimit, fetchJson } from '../server/lib/http.js';
import { removeVig } from '../server/models/odds.js';
import * as G from '../server/models/goals.js';
import { fitSoftmax, predictSoftmax, logLoss, rawWeights } from '../server/ml/softmax.js';
import { soccerRow, scheduleIndex, restDiffOf, SOCCER_FEATURES } from '../server/ml/features.js';
import { modelWeight } from '../server/engine.js';
import { config } from '../server/lib/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const DAYS = Number(arg('days', 300));
const FETCH = !args.includes('--no-fetch');
const VS_OPEN = arg('market', 'close') === 'open';
const OUT_FILE = arg('out', null);
if (VS_OPEN && !OUT_FILE) throw new Error('--market open needs --out <file>');
const DAY = 86400000;
const NOW = Date.now();
const START = NOW - DAYS * DAY;
const L2_GRID = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1];
const MIN_TRAIN = 1000; // games before the first test week
const log = (...a) => console.error('[train-ml]', ...a);

// ---------------------------------------------------------------- games
const cache = createCache({ dir: path.join(ROOT, 'data', 'cache') });
const espn = createEspn(cache), tsdb = createTsdb(cache);
const def = POOLS.soccer;
const leagues = leaguesInPool('soccer');
const parts = await mapLimit(leagues, 4, (l) => (l.provider === 'espn' ? espn.history(l) : tsdb.history(l)));
const seen = new Set(), ms = [];
for (const p of parts) for (const m of Array.isArray(p) ? p : []) if (!seen.has(m.league + m.id)) { seen.add(m.league + m.id); ms.push(m); }
ms.sort((a, b) => a.t - b.t);
const espnKeys = new Set(leagues.filter((l) => l.provider === 'espn').map((l) => l.key));
const cand = ms.filter((m) => m.t >= START && m.t < NOW - DAY / 4 && espnKeys.has(m.league));
log(`${ms.length} games in the pool, ${cand.length} ESPN games in the last ${DAYS} days`);

// ---------------------------------------------------------------- lines
const linesFile = path.join(ROOT, 'data', 'cache', 'ml-lines-soccer.json');
const L = fs.existsSync(linesFile) ? JSON.parse(fs.readFileSync(linesFile, 'utf8')) : {};
const am = (s) => { if (s == null) return null; const o = Number(String(s).replace('+', '')); if (!Number.isFinite(o) || o === 0) return null; return o > 0 ? 1 + o / 100 : 1 + 100 / -o; };
if (FETCH) {
  const todo = cand.filter((m) => !(m.id in L));
  log(`fetching lines for ${todo.length} games`);
  let done = 0;
  await mapLimit(todo, 8, async (m) => {
    try {
      const s = await fetchJson(`https://site.api.espn.com/apis/site/v2/sports/soccer/${m.league}/summary?event=${m.id}`, { timeout: 30000, retries: 1 });
      const pc = (s.pickcenter || [])[0];
      const ml = pc?.moneyline;
      L[m.id] = ml ? {
        open: [am(ml.home?.open?.odds), am(ml.draw?.open?.odds), am(ml.away?.open?.odds)],
        close: [am(ml.home?.close?.odds), am(ml.draw?.close?.odds), am(ml.away?.close?.odds)],
        tOpen: pc.total?.over?.open?.line ?? null, tClose: pc.total?.over?.close?.line ?? null,
      } : null;
    } catch { /* network error: try again next run */ }
    if (++done % 300 === 0) { fs.writeFileSync(linesFile, JSON.stringify(L)); log('fetched', done, '/', todo.length); }
  });
  fs.writeFileSync(linesFile, JSON.stringify(L));
}

// ------------------------------------------------ rows (weekly walk-forward)
const sched = scheduleIndex(ms);
const yOf = (m) => (m.hs > m.as ? 0 : m.hs === m.as ? 1 : 2);
const rows = [];
for (let ws = START; ws < NOW; ws += 7 * DAY) {
  const week = cand.filter((m) => m.t >= ws && m.t < ws + 7 * DAY && L[m.id]);
  if (!week.length) continue;
  const train = ms.filter((m) => m.t < ws);
  const model = train.length >= 200 ? G.fitGoals(train, {
    halfLifeDays: def.halfLifeDays, priorGames: def.priorGames, groupPriorGames: def.groupPriorGames,
    levelHalfLifeDays: def.levelHalfLifeDays, now: ws, iterations: 40, groups: G.teamGroups(train),
  }) : null;
  for (const m of week) {
    const x = L[m.id];
    if (x.close.some((d) => !(d > 1))) continue;
    const openOk = x.open.every((d) => d > 1);
    if (VS_OPEN && !openOk) continue;
    // against the opening line, the "market" is the opening price and there is no move yet
    const close = removeVig(VS_OPEN ? x.open : x.close);
    const open = !VS_OPEN && openOk ? removeVig(x.open) : null;
    let pm = null, sample = null, em = null;
    if (model) {
      em = G.expectedGoals(model, m.home, m.away, { neutral: m.neutral });
      if (em) {
        const r = G.matrix1x2(G.scoreMatrix(em.lh, em.la, { rho: 0 }));
        pm = [r.home, r.draw, r.away];
        sample = em.sample;
      }
    }
    const row = soccerRow({ market: close, open, model: pm, sample, restDiff: restDiffOf(sched, m.home, m.away, m.t) });
    if (!row) continue;
    // what the app shows today: model and market blended on expected goals
    let app = close;
    const wm = modelWeight(config.modelWeight, sample, !!em, true, def.maxModelWeight);
    if (em && wm > 0) {
      const lmk = G.invertMarket({ home: close[0], draw: close[1], away: close[2] }, null, { rho: 0 });
      const bl = (a, b) => Math.exp(wm * Math.log(a) + (1 - wm) * Math.log(b));
      const r = G.matrix1x2(G.scoreMatrix(bl(em.lh, lmk.lh), bl(em.la, lmk.la), { rho: 0 }));
      app = [r.home, r.draw, r.away];
    }
    rows.push({ t: m.t, id: m.id, league: m.league, y: yOf(m), ...row, close, odds: VS_OPEN ? x.open : x.close, closing: removeVig(x.close), model: pm, app });
  }
}
rows.sort((a, b) => a.t - b.t);
log(`${rows.length} games with closing 1X2 prices`);

// ------------------------------------------------------------- fitting
function fitBest(train) {
  // choose the L2 strength on the latest quarter of the training games
  const cut = Math.floor(train.length * 0.75);
  const fit = train.slice(0, cut), val = train.slice(cut);
  let best = null;
  for (const l2 of L2_GRID) {
    const m = fitSoftmax(fit, { K: 3, l2 });
    const ll = val.reduce((s, r) => s + logLoss(predictSoftmax(m, r.x, r.off), r.y), 0) / val.length;
    if (!best || ll < best.ll) best = { l2, ll };
  }
  return fitSoftmax(train, { K: 3, l2: best.l2 });
}

// ------------------------------------------------------- rolling test
const preds = [];
const firstTest = rows[Math.min(rows.length - 1, MIN_TRAIN)]?.t ?? NOW;
for (let ws = firstTest; ws < NOW; ws += 7 * DAY) {
  const test = rows.filter((r) => r.t >= ws && r.t < ws + 7 * DAY);
  if (!test.length) continue;
  const m = fitBest(rows.filter((r) => r.t < ws));
  for (const r of test) preds.push({ ...r, ml: predictSoftmax(m, r.x, r.off), l2: m.l2 });
}

function metrics(list, key) {
  const use = list.filter((r) => r[key]);
  if (!use.length) return { n: 0 };
  let ll = 0, brier = 0, hit = 0;
  for (const r of use) {
    const p = r[key];
    ll += logLoss(p, r.y);
    brier += p.reduce((s, v, i) => s + (v - (i === r.y ? 1 : 0)) ** 2, 0);
    if (p.indexOf(Math.max(...p)) === r.y) hit++;
  }
  return { n: use.length, logloss: ll / use.length, brier: brier / use.length, accuracy: hit / use.length };
}

// paired comparison: per-game log-loss gain of the ML over the market
function paired(list, a = 'close', b = 'ml') {
  const d = list.map((r) => logLoss(r[a], r.y) - logLoss(r[b], r.y));
  const mean = d.reduce((s, v) => s + v, 0) / d.length;
  const sd = Math.sqrt(d.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, d.length - 1));
  return { gain: mean, se: sd / Math.sqrt(d.length), t: mean / (sd / Math.sqrt(d.length)) };
}

const kl = (p, q) => p.reduce((s, v, i) => s + v * Math.log(v / q[i]), 0);

// value bets the ML finds against the DraftKings closing price
function valueSim(list, lo = 0.03, hi = Infinity) {
  let bets = 0, profit = 0;
  for (const r of list) {
    for (let k = 0; k < 3; k++) {
      const ev = r.ml[k] * r.odds[k] - 1;
      if (ev >= lo && ev < hi) { bets++; profit += r.y === k ? r.odds[k] - 1 : -1; }
    }
  }
  return { bets, profit, roi: bets ? profit / bets : null };
}

const half = Math.floor(preds.length / 2);
const evaluation = {
  games: preds.length,
  from: preds.length ? new Date(preds[0].t).toISOString().slice(0, 10) : null,
  to: preds.length ? new Date(preds.at(-1).t).toISOString().slice(0, 10) : null,
  market: metrics(preds, 'close'), ml: metrics(preds, 'ml'), app: metrics(preds, 'app'), model: metrics(preds, 'model'),
  gainVsMarket: paired(preds),
  gainVsApp: paired(preds, 'app'),
  closingMarket: VS_OPEN ? metrics(preds, 'closing') : undefined,
  // distance to the closing line (KL divergence): below the opening line's means the ML
  // anticipates where the price will move, i.e. it would beat the closing line
  toClose: VS_OPEN ? {
    open: preds.reduce((s, r) => s + kl(r.closing, r.close), 0) / preds.length,
    ml: preds.reduce((s, r) => s + kl(r.closing, r.ml), 0) / preds.length,
  } : undefined,
  firstHalf: paired(preds.slice(0, half)),
  secondHalf: paired(preds.slice(half)),
  valueBets: valueSim(preds),
  valueBetsUpTo15: valueSim(preds, 0.03, 0.15),
};
// Adopt only on clear evidence: better than the market in both halves of the
// test period, and at least two standard errors overall.
const adopted = evaluation.firstHalf.gain > 0 && evaluation.secondHalf.gain > 0 && evaluation.gainVsMarket.t >= 2;

const final = fitBest(rows);
const out = {
  pool: 'soccer', kind: 'softmax-over-market', version: 1,
  features: SOCCER_FEATURES, K: final.K, W: final.W, scale: final.scale, l2: final.l2,
  n: rows.length, trainedAt: new Date().toISOString(),
  data: { from: new Date(rows[0].t).toISOString().slice(0, 10), to: new Date(rows.at(-1).t).toISOString().slice(0, 10), source: 'ESPN / DraftKings closing 1X2' },
  weights: { home: rawWeights(final, SOCCER_FEATURES)[0], draw: rawWeights(final, SOCCER_FEATURES)[1] },
  evaluation, adopted,
  rule: 'adopted when better than the closing market in both halves of the rolling test and by at least 2 standard errors overall',
};
if (OUT_FILE) fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 1));
else {
  fs.mkdirSync(path.join(ROOT, 'data', 'ml'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'data', 'ml', 'soccer.json'), JSON.stringify(out, null, 1));
}

const f = (v, d = 4) => (v == null ? '-' : Number(v).toFixed(d));
console.log(`rolling test ${evaluation.from} – ${evaluation.to}, ${evaluation.games} games`);
for (const k of ['market', 'app', 'ml', 'model', ...(VS_OPEN ? ['closingMarket'] : [])]) {
  const s = evaluation[k];
  console.log(`  ${k.padEnd(6)} n=${s.n} logloss=${f(s.logloss)} brier=${f(s.brier)} hit=${f(s.accuracy * 100, 1)}%`);
}
for (const k of ['gainVsMarket', 'gainVsApp', 'firstHalf', 'secondHalf']) {
  const s = evaluation[k];
  console.log(`  ${k.padEnd(13)} gain=${f(s.gain, 5)} se=${f(s.se, 5)} t=${f(s.t, 2)}`);
}
if (VS_OPEN) console.log(`  distance to closing line: opening ${f(evaluation.toClose.open, 5)}, ML ${f(evaluation.toClose.ml, 5)}`);
console.log(`  value EV≥3%: ${evaluation.valueBets.bets} bets, ROI ${f(evaluation.valueBets.roi * 100, 1)}%; 3–15%: ${evaluation.valueBetsUpTo15.bets} bets, ROI ${f(evaluation.valueBetsUpTo15.roi * 100, 1)}%`);
console.log(`  final fit: n=${out.n}, l2=${out.l2}, adopted=${adopted}`);
console.log('  weights home', Object.entries(out.weights.home).map(([k, v]) => `${k}=${f(v, 3)}`).join(' '));
console.log('  weights draw', Object.entries(out.weights.draw).map(([k, v]) => `${k}=${f(v, 3)}`).join(' '));
