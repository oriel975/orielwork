// Walk-forward backtest: refit the ratings each week using only games played
// before that week, predict the week, score against real results.
import * as G from './models/goals.js';
import * as P from './models/points.js';
import { LEAGUE_BY_KEY } from './leagues.js';
import { modelMarketGap, isSuspicious } from './value.js';

const DAY = 86400000;

function emptyStats() {
  return { n: 0, correct: 0, brier: 0, logloss: 0, baseBrier: 0, baseLogloss: 0, calib: Array.from({ length: 10 }, () => ({ p: 0, hit: 0, n: 0 })) };
}

function score(stats, probs, outcomeIdx, base) {
  stats.n++;
  let best = 0;
  probs.forEach((p, i) => { if (p > probs[best]) best = i; });
  if (best === outcomeIdx) stats.correct++;
  probs.forEach((p, i) => {
    const y = i === outcomeIdx ? 1 : 0;
    stats.brier += (p - y) ** 2;
    stats.baseBrier += (base[i] - y) ** 2;
    const b = Math.min(9, Math.floor(p * 10));
    stats.calib[b].p += p; stats.calib[b].hit += y; stats.calib[b].n++;
  });
  stats.logloss += -Math.log(Math.max(1e-6, probs[outcomeIdx]));
  stats.baseLogloss += -Math.log(Math.max(1e-6, base[outcomeIdx]));
}

function finalize(s) {
  if (!s.n) return { n: 0 };
  return {
    n: s.n,
    accuracy: s.correct / s.n,
    brier: s.brier / s.n,
    logloss: s.logloss / s.n,
    baselineBrier: s.baseBrier / s.n,
    baselineLogloss: s.baseLogloss / s.n,
    skill: 1 - s.brier / s.baseBrier, // >0 = better than base rates
    calibration: s.calib.filter((c) => c.n).map((c) => ({ predicted: c.p / c.n, actual: c.hit / c.n, n: c.n })),
  };
}

export function runBacktest(pool, { days = 56, stepDays = 7, now = Date.now(), groupPrior = pool.def.groupPrior ?? false } = {}) {
  const goals = pool.def.model === 'goals';
  const threeWay = pool.def.sport === 'soccer';
  const matches = pool.matches;
  const overall = emptyStats();
  const byLeague = new Map();
  let weeks = 0;
  for (let ws = now - days * DAY; ws < now; ws += stepDays * DAY) {
    const train = matches.filter((m) => m.t < ws);
    const test = matches.filter((m) => m.t >= ws && m.t < ws + stepDays * DAY);
    if (train.length < 60 || !test.length) continue;
    weeks++;
    const model = goals
      ? G.fitGoals(train, { halfLifeDays: pool.def.halfLifeDays, priorGames: pool.def.priorGames, groupPriorGames: pool.def.groupPriorGames, levelHalfLifeDays: pool.def.levelHalfLifeDays, now: ws, iterations: 40, groups: groupPrior ? G.teamGroups(train) : null })
      : P.fitPoints(train, { halfLifeDays: pool.def.halfLifeDays, ridgeGames: pool.def.ridgeGames, sigmaScale: pool.def.sigmaScale, now: ws, iterations: 50, groups: groupPrior ? G.teamGroups(train) : null });
    // base rates from the training window
    const recent = train.slice(-1500);
    const hw = recent.filter((m) => m.hs > m.as).length / recent.length;
    const dr = recent.filter((m) => m.hs === m.as).length / recent.length;
    const base = threeWay ? [hw, dr, 1 - hw - dr] : [hw / (1 - dr || 1), 1 - hw / (1 - dr || 1)];
    for (const m of test) {
      const th = model.teams.get(m.home), ta = model.teams.get(m.away);
      if (!th || !ta || th.n < 3 || ta.n < 3) continue;
      let probs;
      if (goals) {
        const e = G.expectedGoals(model, m.home, m.away, { neutral: m.neutral });
        const r = G.matrix1x2(G.scoreMatrix(e.lh, e.la, { rho: threeWay && pool.def.dixonColes !== false ? model.rho : 0 }));
        probs = threeWay ? [r.home, r.draw, r.away] : [r.home + r.draw / 2, r.away + r.draw / 2];
      } else {
        const e = P.expectedPoints(model, m.home, m.away, { neutral: m.neutral });
        const mk = P.pointsMarkets({ mu: e.ph - e.pa, sigma: model.sigmaM, tau: e.ph + e.pa, sigmaT: model.sigmaT });
        probs = [mk.moneyline.home, mk.moneyline.away];
      }
      let outcome;
      if (threeWay) outcome = m.hs > m.as ? 0 : m.hs === m.as ? 1 : 2;
      else { if (m.hs === m.as) continue; outcome = m.hs > m.as ? 0 : 1; }
      score(overall, probs, outcome, base);
      if (!byLeague.has(m.league)) byLeague.set(m.league, emptyStats());
      score(byLeague.get(m.league), probs, outcome, base);
    }
  }
  return {
    pool: pool.key, threeWay, weeks, days,
    overall: finalize(overall),
    leagues: [...byLeague.entries()].map(([k, s]) => ({ league: k, name: LEAGUE_BY_KEY.get(k)?.he || k, ...finalize(s) })).sort((a, b) => b.n - a.n),
    generatedAt: new Date().toISOString(),
  };
}

// Profit of a 1-unit bet on a total / handicap / both-to-score market, settled on
// the final score. `line` is the home team's handicap for spreads; integer lines
// can push (0). Null when the bet cannot be settled.
export function settleBet(bet, hs, as) {
  const { market, sel, line, odds } = bet || {};
  if (!(odds > 1) || !Number.isFinite(hs) || !Number.isFinite(as)) return null;
  let r;
  if (market === 'total' && Number.isFinite(line)) { const d = hs + as - line; r = d === 0 ? 0 : (d > 0) === (sel === 'over') ? 1 : -1; }
  else if (market === 'spread' && Number.isFinite(line)) { const d = hs + line - as; r = d === 0 ? 0 : (d > 0) === (sel === 'home') ? 1 : -1; }
  else if (market === 'btts') r = (hs > 0 && as > 0) === (sel === 'yes') ? 1 : -1;
  else return null;
  return r > 0 ? odds - 1 : r < 0 ? -1 : 0;
}

// Track record of real snapshots taken before kick-off (model vs market vs blend).
export function trackRecord(log) {
  const entries = Object.values(log).filter((e) => e.result && e.fair);
  const groups = { model: emptyStats(), market: emptyStats(), fair: emptyStats(), ml: emptyStats() };
  // machine learning (from 6.12.2026) against the market and the blend on the very same games
  const mlSame = { n: 0, ml: 0, market: 0, fair: 0 };
  const byLeague = new Map();
  const valueSim = { bets: 0, staked: 0, profit: 0 };
  // 1 unit on our favourite in every game, at the best price logged with the snapshot (from 5.12.2026)
  const flat = { bets: 0, wins: 0, profit: 0 };
  const sim = { clean: { bets: 0, profit: 0 }, suspicious: { bets: 0, profit: 0 } };
  const byMarket = {};
  const addMarket = (k, pnl, suspicious) => {
    const g = (byMarket[k] ||= { bets: 0, profit: 0, clean: { bets: 0, profit: 0 } });
    g.bets++; g.profit += pnl;
    if (!suspicious) { g.clean.bets++; g.clean.profit += pnl; }
  };
  for (const e of entries) {
    const { hs, as } = e.result;
    const three = e.threeWay;
    // totals / handicaps settle on any score, including a two-way draw
    for (const v of e.valueOther || []) {
      const pnl = settleBet(v, hs, as);
      if (pnl != null) addMarket(v.market, pnl, v.suspicious);
    }
    if (!three && hs === as) continue;
    const outcome = three ? (hs > as ? 0 : hs === as ? 1 : 2) : (hs > as ? 0 : 1);
    const vec = (p) => (!p ? null : three ? [p.home, p.draw, p.away] : [p.home, p.away]);
    const base = three ? [0.45, 0.27, 0.28] : [0.56, 0.44];
    const norm = (k) => {
      const v = vec(e[k]);
      if (!v || v.some((x) => x == null || !Number.isFinite(x) || x < 0)) return null;
      const z = v.reduce((a, b) => a + b, 0);
      return v.map((x) => x / z);
    };
    for (const k of ['model', 'market', 'fair', 'ml']) {
      const v = norm(k);
      if (v) score(groups[k], v, outcome, base);
    }
    const [pm, pk, pf] = [norm('ml'), norm('market'), norm('fair')];
    if (pm && pk && pf) {
      mlSame.n++;
      const ll = (p) => -Math.log(Math.max(1e-6, p[outcome]));
      mlSame.ml += ll(pm); mlSame.market += ll(pk); mlSame.fair += ll(pf);
    }
    if (!byLeague.has(e.league)) byLeague.set(e.league, emptyStats());
    const fv = vec(e.fair);
    if (fv && e.odds) {
      const keys = three ? ['home', 'draw', 'away'] : ['home', 'away'];
      const pick = fv.indexOf(Math.max(...fv));
      const o = e.odds[keys[pick]];
      if (o > 1) { flat.bets++; if (pick === outcome) { flat.wins++; flat.profit += o - 1; } else flat.profit -= 1; }
    }
    if (fv) score(byLeague.get(e.league), fv, outcome, base);
    const gap = modelMarketGap(e);
    for (const v of e.value || []) {
      const idx = three ? { home: 0, draw: 1, away: 2 }[v.sel] : { home: 0, away: 1 }[v.sel];
      const pnl = idx === outcome ? v.odds - 1 : -1;
      valueSim.bets++; valueSim.staked += 1;
      valueSim.profit += pnl;
      // flag logged with the snapshot (from 6.12, includes the line-move rule); older entries recomputed
      const sus = v.suspicious ?? isSuspicious(v.ev, gap);
      const g = sim[sus ? 'suspicious' : 'clean'];
      g.bets++; g.profit += pnl;
      addMarket('1x2', pnl, sus);
    }
  }
  return {
    settled: entries.length,
    pending: Object.values(log).filter((e) => !e.result).length,
    model: finalize(groups.model), market: finalize(groups.market), fair: finalize(groups.fair), ml: finalize(groups.ml),
    mlSame: mlSame.n ? { n: mlSame.n, ml: mlSame.ml / mlSame.n, market: mlSame.market / mlSame.n, fair: mlSame.fair / mlSame.n } : { n: 0 },
    leagues: [...byLeague.entries()].map(([k, s]) => ({ league: k, name: LEAGUE_BY_KEY.get(k)?.he || k, ...finalize(s) })).sort((a, b) => b.n - a.n),
    valueBets: { ...valueSim, roi: valueSim.staked ? valueSim.profit / valueSim.staked : null },
    flatPick: { ...flat, roi: flat.bets ? flat.profit / flat.bets : null },
    // split by the rule the value list now uses (server/value.js)
    valueClean: { ...sim.clean, roi: sim.clean.bets ? sim.clean.profit / sim.clean.bets : null },
    valueSuspicious: { ...sim.suspicious, roi: sim.suspicious.bets ? sim.suspicious.profit / sim.suspicious.bets : null },
    // every flagged market (1x2, total, spread, btts); totals etc. only from 30.11.2026 on
    valueByMarket: Object.fromEntries(Object.entries(byMarket).map(([k, g]) => [k, {
      ...g, roi: g.bets ? g.profit / g.bets : null, clean: { ...g.clean, roi: g.clean.bets ? g.clean.profit / g.clean.bets : null },
    }])),
  };
}
