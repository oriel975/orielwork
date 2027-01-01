import { test } from 'node:test';
import assert from 'node:assert/strict';
import { americanToDecimal, parseOdds, removeVig, kelly, expectedValue, overround } from '../server/models/odds.js';
import { scoreMatrix, matrix1x2, matrixTotal, matrixMarkets, fitGoals, expectedGoals, invertMarket, fitFactors, applyFactors, soccerRemainingShare, liveGoalRates } from '../server/models/goals.js';
import { fitPoints, expectedPoints, pointsMarkets, marginFromWinProb } from '../server/models/points.js';
import { tennisPrediction, matchWin } from '../server/models/tennis.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !≈ ${b}`);

test('odds conversions', () => {
  close(americanToDecimal('+150'), 2.5);
  close(americanToDecimal(-200), 1.5);
  close(parseOdds('5/2'), 3.5);
  close(parseOdds('1.85'), 1.85);
  close(parseOdds('-110'), 1 + 100 / 110);
  assert.equal(parseOdds('abc'), null);
});

test('vig removal sums to one and keeps order', () => {
  const p = removeVig([1.5, 4.2, 6.5]);
  close(p.reduce((a, b) => a + b, 0), 1);
  assert.ok(p[0] > p[1] && p[1] > p[2]);
  assert.ok(overround([1.5, 4.2, 6.5]) > 0);
});

test('kelly and EV', () => {
  close(expectedValue(0.55, 2), 0.1);
  close(kelly(0.55, 2), 0.1);
  assert.equal(kelly(0.4, 2), 0);
});

test('score matrix sums to one and handicap logic', () => {
  const m = scoreMatrix(1.6, 1.1, { rho: -0.05 });
  let s = 0; for (const r of m) for (const p of r) s += p;
  close(s, 1);
  const r = matrix1x2(m);
  close(r.home + r.draw + r.away, 1);
  assert.ok(r.home > r.away);
  // home -1 handicap: home win only if margin >= 2, draw if margin == 1
  const h = matrix1x2(m, -1);
  assert.ok(h.home < r.home);
  const mk = matrixMarkets(m);
  close(mk.btts.yes + mk.btts.no, 1);
  close(mk.expected.home, 1.6, 0.05);
});

test('live matrix respects current score', () => {
  const m = scoreMatrix(0.0001, 0.0001, { base: [2, 1] });
  const r = matrix1x2(m);
  assert.ok(r.home > 0.99);
});

test('goal model recovers stronger team', () => {
  const now = Date.now();
  const teams = ['A', 'B', 'C', 'D'];
  const strength = { A: 2.2, B: 1.4, C: 1.0, D: 0.7 };
  const matches = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pois = (l) => { let k = 0, p = Math.exp(-l), s = p; const u = rnd(); while (u > s) { k++; p *= l / k; s += p; } return k; };
  for (let r = 0; r < 30; r++) for (const h of teams) for (const a of teams) {
    if (h === a) continue;
    matches.push({ home: h, away: a, hs: pois(strength[h] / strength[a] * 1.3), as: pois(strength[a] / strength[h] * 1.0), t: now - r * 86400000 * 3 });
  }
  const model = fitGoals(matches, { now });
  const ab = expectedGoals(model, 'A', 'D');
  const da = expectedGoals(model, 'D', 'A');
  assert.ok(ab.lh > ab.la * 2, 'A should dominate D');
  assert.ok(da.la > da.lh, 'A away should still be favoured');
  assert.ok(model.home > 0, 'home advantage should be positive');
});

test('market inversion reproduces probabilities', () => {
  const target = { home: 0.55, draw: 0.25, away: 0.2 };
  const fit = invertMarket(target, { line: 2.5, over: 0.52 });
  const r = matrix1x2(scoreMatrix(fit.lh, fit.la, { rho: -0.05 }));
  close(r.home, 0.55, 0.02);
  close(r.draw, 0.25, 0.02);
});

test('market-fit correction reproduces the book 1X2 and total exactly', () => {
  // a draw-heavy book: the two-number inversion cannot hit both draw and total
  const target = { home: 0.36, draw: 0.3, away: 0.34 };
  const total = { line: 2.5, over: 0.45 };
  const fit = invertMarket(target, total, { rho: -0.05 });
  const base = scoreMatrix(fit.lh, fit.la, { rho: -0.05 });
  const raw = matrix1x2(base);
  assert.ok(Math.abs(raw.draw - 0.3) > 0.005, 'inversion alone misses the draw');
  const fix = fitFactors(base, target, total);
  const m = applyFactors(base, fix);
  const r = matrix1x2(m);
  close(r.home, 0.36, 1e-4);
  close(r.draw, 0.3, 1e-4);
  close(r.away, 0.34, 1e-4);
  close(matrixTotal(m, 2.5).over, 0.45, 1e-4);
  // the same correction on a shifted (model-blended) matrix keeps it a distribution
  // and moves it the same way: more draws than the uncorrected blend
  const blend = scoreMatrix(fit.lh * 1.05, fit.la * 0.97, { rho: -0.05 });
  const fixed = applyFactors(blend, fix);
  close(fixed.flat().reduce((a, b) => a + b, 0), 1, 1e-9);
  assert.ok(matrix1x2(fixed).draw > matrix1x2(blend).draw);
  assert.ok(matrix1x2(fixed).home > r.home - 0.05);
});

test('market-fit correction: 1X2 only on whole lines, nothing without a draw price', () => {
  const target = { home: 0.5, draw: 0.27, away: 0.23 };
  const base = scoreMatrix(1.5, 1.0, { rho: -0.05 });
  const fix = fitFactors(base, target, { line: 2, over: 0.5 });
  assert.equal(fix.line, null);
  const r = matrix1x2(applyFactors(base, fix));
  close(r.draw, 0.27, 1e-6);
  assert.equal(fitFactors(base, { home: 0.6, away: 0.4 }, null), null);
  assert.equal(applyFactors(base, null), base);
});

test('soccer remaining share', () => {
  close(soccerRemainingShare(0, 1), 1);
  const ht = soccerRemainingShare(45, 1, { halftime: true });
  assert.ok(ht > 0.5 && ht < 0.62);
  assert.ok(soccerRemainingShare(80, 2) < 0.2);
  const r = liveGoalRates({ lh: 1.5, la: 1, share: 0.5, redHome: 1 });
  assert.ok(r.lh < 0.75 && r.la > 0.5);
});

test('points model and markets', () => {
  const now = Date.now();
  const matches = [];
  const rating = { A: 8, B: 2, C: -3, D: -7 };
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  for (let r = 0; r < 25; r++) for (const h in rating) for (const a in rating) {
    if (h === a) continue;
    const margin = 3 + rating[h] - rating[a] + gauss() * 11;
    const total = 225 + gauss() * 15;
    matches.push({ home: h, away: a, hs: Math.round((total + margin) / 2), as: Math.round((total - margin) / 2), t: now - r * 86400000 * 2 });
  }
  const model = fitPoints(matches, { now });
  const e = expectedPoints(model, 'A', 'D');
  assert.ok(e.ph - e.pa > 12, `margin ${e.ph - e.pa}`);
  assert.ok(model.home > 1 && model.home < 6, `home ${model.home}`);
  assert.ok(model.sigmaM > 8 && model.sigmaM < 15, `sigma ${model.sigmaM}`);
  const mk = pointsMarkets({ mu: 5, sigma: 12, tau: 220, sigmaT: 17 });
  close(mk.moneyline.home + mk.moneyline.away, 1, 1e-6);
  assert.ok(mk.moneyline.home > 0.6);
  const h5 = mk.handicaps['-5'];
  close(h5.home + h5.draw + h5.away, 1, 1e-6);
  assert.ok(h5.draw > 0.02);
  const mu = marginFromWinProb(mk.moneyline.home, 12);
  close(mu, 5, 0.3);
});

test('live points: big lead late is near-certain', () => {
  const mk = pointsMarkets({ mu: 0.2, sigma: 12 * Math.sqrt(0.02), tau: 4, sigmaT: 2, current: [110, 95] });
  assert.ok(mk.moneyline.home > 0.99);
});

test('tennis model', () => {
  const t = tennisPrediction({ rankA: 1, rankB: 50, tour: 'atp' });
  assert.ok(t.pre > 0.75);
  close(Object.values(t.setsBetting).reduce((a, b) => a + b, 0), 1, 1e-6);
  const live = matchWin(0.8, 0.8, { bestOf: 3, setsA: 1, setsB: 0, gamesA: 5, gamesB: 2, inSet: true });
  assert.ok(live > 0.9);
});

test('market-implied sigma reproduces spread + moneyline', async () => {
  const { sigmaFromMarket, marginPmf, pmfMarkets } = await import('../server/models/points.js');
  const s = sigmaFromMarket(6.5, 0.72);
  assert.ok(s > 8 && s < 20, `sigma ${s}`);
  const ph = pmfMarkets(marginPmf({ mu: 6.5, sigma: s, otMu: 0.65 }).pmf).home;
  close(ph, 0.72, 0.005);
  assert.equal(sigmaFromMarket(6.5, 0.4), null, 'contradictory markets');
});

test('team groups use the domestic league, not cups', async () => {
  const { teamGroups } = await import('../server/models/goals.js');
  const m = (league, home, away) => ({ league, home, away });
  const g = teamGroups([m('esp.1', 'real', 'barca'), m('esp.1', 'real', 'sevilla'), m('uefa.champions', 'real', 'psv'), m('ned.1', 'psv', 'ajax'), m('uefa.champions', 'bodo', 'real'), m('fifa.friendly', 'israel', 'norway')]);
  assert.equal(g.get('real'), 'esp.1');
  assert.equal(g.get('psv'), 'ned.1');
  assert.equal(g.get('bodo'), undefined, 'cup-only team has no league group');
  assert.equal(g.get('israel'), 'national');
});

test('league-centred prior lifts a thin-data team from a strong league', async () => {
  const { fitGoals, teamGroups, expectedGoals } = await import('../server/models/goals.js');
  const now = Date.now();
  const ms = [];
  // strong league S (teams beat weak league W in cups); newcomer s9 has only 1 game
  for (let r = 0; r < 20; r++) {
    ms.push({ league: 'S', home: 's1', away: 's2', hs: 2, as: 1, t: now - r * 86400000 * 3 });
    ms.push({ league: 'W', home: 'w1', away: 'w2', hs: 1, as: 1, t: now - r * 86400000 * 3 });
    ms.push({ league: 'cup', home: r % 2 ? 's1' : 's2', away: r % 2 ? 'w1' : 'w2', hs: 3, as: 0, t: now - r * 86400000 * 3 });
  }
  ms.push({ league: 'S', home: 's9', away: 's1', hs: 1, as: 1, t: now - 86400000 });
  const plain = fitGoals(ms, { now });
  const grouped = fitGoals(ms, { now, groups: teamGroups(ms) });
  const lift = (m) => expectedGoals(m, 's9', 'w1').lh / expectedGoals(m, 's9', 'w1').la;
  assert.ok(lift(grouped) > lift(plain), 'newcomer in strong league should be rated higher with the league prior');
});

test('ESPN football leagues keep last year of history (cross-league links)', async () => {
  const { LEAGUES } = await import('../server/leagues.js');
  const espnSoccer = LEAGUES.filter((l) => l.sport === 'soccer' && l.provider === 'espn');
  assert.ok(espnSoccer.length > 10);
  for (const l of espnSoccer) assert.equal(l.history?.prevYear, true, l.key);
});

test('per-league prior strength pulls thin-data leagues harder', async () => {
  const { fitGoals, teamGroups } = await import('../server/models/goals.js');
  const now = Date.now();
  const ms = [];
  for (let r = 0; r < 6; r++) ms.push({ league: 'L', home: 'hot', away: 'cold', hs: 4, as: 0, t: now - r * 86400000 * 4 });
  for (let r = 0; r < 6; r++) ms.push({ league: 'M', home: 'x', away: 'y', hs: 1, as: 1, t: now - r * 86400000 * 4 });
  const groups = teamGroups(ms);
  const weak = fitGoals(ms, { now, priorGames: 1, groups });
  const strong = fitGoals(ms, { now, priorGames: 1, groups, groupPriorGames: { L: 10 } });
  assert.ok(strong.teams.get('hot').att < weak.teams.get('hot').att, 'stronger league prior shrinks the outlier');
});

test('recent scoring level follows a rise in goals', async () => {
  const { fitGoals, expectedGoals } = await import('../server/models/goals.js');
  const now = Date.now(), DAY = 86400000;
  const ms = [];
  // last season: low scoring; last month: high scoring
  for (let r = 0; r < 40; r++) ms.push({ home: r % 2 ? 'a' : 'b', away: r % 2 ? 'b' : 'a', hs: 1, as: 0, t: now - (200 + r) * DAY });
  for (let r = 0; r < 10; r++) ms.push({ home: r % 2 ? 'a' : 'b', away: r % 2 ? 'b' : 'a', hs: 2, as: 2, t: now - r * 2 * DAY });
  const tot = (m) => { const e = expectedGoals(m, 'a', 'b'); return e.lh + e.la; };
  const slow = fitGoals(ms, { now, halfLifeDays: 200 });
  const fast = fitGoals(ms, { now, halfLifeDays: 200, levelHalfLifeDays: 30 });
  assert.ok(tot(fast) > tot(slow) + 0.5, `${tot(fast)} vs ${tot(slow)}`);
});

test('team ratings: defense above 1 means conceding less', async () => {
  const { fitGoals, teamRatings } = await import('../server/models/goals.js');
  const now = Date.now();
  const ms = [];
  for (let r = 0; r < 12; r++) {
    ms.push({ home: 'wall', away: 'sieve', hs: 2, as: 0, t: now - r * 86400000 * 3 });
    ms.push({ home: 'sieve', away: 'wall', hs: 0, as: 2, t: now - r * 86400000 * 3 - 1 });
  }
  const r = Object.fromEntries(teamRatings(fitGoals(ms, { now })).map((t) => [t.name, t]));
  assert.ok(r.wall.defense > 1 && r.sieve.defense < 1, `${r.wall.defense} / ${r.sieve.defense}`);
});

test('football pool uses plain Poisson (no Dixon-Coles draw boost)', async () => {
  const { POOLS } = await import('../server/leagues.js');
  const { scoreMatrix, matrix1x2 } = await import('../server/models/goals.js');
  assert.equal(POOLS.soccer.dixonColes, false);
  const dc = matrix1x2(scoreMatrix(1.4, 1.1, { rho: -0.05 }));
  const plain = matrix1x2(scoreMatrix(1.4, 1.1, { rho: 0 }));
  assert.ok(dc.draw > plain.draw, 'negative rho raises draws');
});

test('league catalogue: unique keys, second divisions feed the football pool', async () => {
  const { LEAGUES, leaguesInPool } = await import('../server/leagues.js');
  const keys = LEAGUES.map((l) => l.key);
  assert.equal(new Set(keys).size, keys.length, 'duplicate league key');
  const pool = new Set(leaguesInPool('soccer').map((l) => l.key));
  for (const k of ['ger.2', 'esp.2', 'ita.2', 'fra.2', 'eng.2']) assert.ok(pool.has(k), k);
  for (const l of leaguesInPool('soccer')) assert.ok(l.espn || l.tsdbId, `${l.key} has no data source`);
});

test('league catalogue: European domestic basketball leagues feed the eurobasket pool', async () => {
  const { LEAGUES, leaguesInPool } = await import('../server/leagues.js');
  const pool = leaguesInPool('eurobasket');
  const keys = new Set(pool.map((l) => l.key));
  for (const k of ['isr.basket', 'euroleague', 'eurocup', 'bcl', 'esp.basket', 'ita.basket', 'ger.basket', 'tur.basket', 'fra.basket', 'gre.basket', 'ltu.basket']) assert.ok(keys.has(k), k);
  for (const l of pool) {
    assert.equal(l.sport, 'basketball', l.key);
    assert.equal(l.provider, 'tsdb', l.key);
    assert.ok(Number.isInteger(l.tsdbId), `${l.key} has no TheSportsDB id`);
  }
  // two catalogue entries on one TheSportsDB league would share a cache key and double its games
  const ids = LEAGUES.filter((l) => l.tsdbId).map((l) => l.tsdbId);
  assert.equal(new Set(ids).size, ids.length, 'duplicate tsdbId');
});

test('fitPoints: a league-level prior keeps a weaker domestic league at its own level', async () => {
  const { teamGroups } = await import('../server/models/goals.js');
  const DAY = 86400000, now = Date.UTC(2026, 11, 1);
  // strong league A (strength 0 ± 2) and weaker league B (strength -10 ± 2); A1 and A2 also play in B
  const str = { A1: 2, A2: 1, A3: 0, A4: 0, A5: -1, A6: -2, B1: -8, B2: -9, B3: -10, B4: -10, B5: -11, B6: -12 };
  const matches = [];
  let t = now - 60 * DAY;
  const game = (h, a, league) => {
    const d = (str[h] - str[a]) / 2;
    matches.push({ home: h, away: a, hs: 85 + 1.5 + d, as: 85 - 1.5 - d, t: (t += DAY / 4), league });
  };
  const A = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'], B = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'];
  for (const h of A) for (const a of A) if (h !== a) game(h, a, 'lgA');
  for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) game(B[i], B[j], 'lgB');
  for (const b of B) { game(b, 'A1', 'lgB'); game('A2', b, 'lgB'); }
  const margin = (m) => { const e = expectedPoints(m, 'B3', 'A4', { neutral: true }); return e.ph - e.pa; };
  const plain = fitPoints(matches, { now, ridgeGames: 4 });
  const grouped = fitPoints(matches, { now, ridgeGames: 4, groups: teamGroups(matches) });
  const truth = str.B3 - str.A4; // -10
  assert.ok(Math.abs(margin(grouped) - truth) < Math.abs(margin(plain) - truth), `${margin(grouped)} vs ${margin(plain)}`);
  assert.ok(Math.abs(margin(grouped) - truth) < 2.5, `grouped margin ${margin(grouped)}`);
  assert.equal(teamGroups(matches).get('A1'), 'lgA');
});

test('market margin uses the book prices on both sides of its spread', async () => {
  // 88% of the 51 spread value flags logged to 1.1.2027 were priced 1.93+, against 31% of all
  // DraftKings spread sides: the blend treated the market as 50/50 at the line, so the cheaper
  // side of a shaded line (-116 / -104) looked like value. NCAAB flags: 45 bets, -30%.
  const { marketSpreadFit } = await import('../server/engine.js');
  const { marginPmf, pmfMarkets, normInv, normCdf } = await import('../server/models/points.js');
  close(normInv(normCdf(0.7)), 0.7, 1e-6);
  close(normInv(0.5), 0, 1e-9);
  // equal prices: the centre stays on the line
  const even = marketSpreadFit({ line: -6.5, priceHome: 1.91, priceAway: 1.91, pHome: null, sigmaFallback: 11.3 });
  close(even.mu, 6.5, 1e-9);
  assert.equal(even.sigma, null);
  // Phoenix -9.5 at 1.86, Golden State +9.5 at 1.96, moneyline 1.25 / 4.14 (DraftKings, 29.12.2026)
  const pHome = (1 / 1.2513) / (1 / 1.2513 + 1 / 4.14);
  const fit = marketSpreadFit({ line: -9.5, priceHome: 1.862, priceAway: 1.9615, pHome, sigmaFallback: 13.9 });
  assert.ok(fit.mu > 9.5, 'the dearer side (Phoenix) moves the centre past the line');
  const pmf = marginPmf({ mu: fit.mu, sigma: fit.sigma, otMu: fit.mu * 0.1 }).pmf;
  const r = pmfMarkets(pmf, -9.5);
  const pAway = r.away / (r.home + r.away);
  const devigAway = (1 / 1.9615) / (1 / 1.862 + 1 / 1.9615);
  close(pAway, devigAway, 0.006);
  assert.ok(pAway * 1.9615 - 1 < 0, 'the cheaper side is no value at model weight 0');
  close(pmfMarkets(pmf).home, pHome, 0.005); // the moneyline still matches the market
});

test('fair margin keeps a big favourite on the book spread (no phantom underdog value)', async () => {
  const { fairMargin } = await import('../server/engine.js');
  const { sigmaFromMarket, marginPmf, pmfMarkets } = await import('../server/models/points.js');
  // -27.5 with a moneyline past the 99.5% clamp
  const pMarket = 0.998, muSpread = 27.5;
  const sigma = sigmaFromMarket(muSpread, pMarket);
  assert.ok(sigma > 4 && sigma < 30);
  const free = fairMargin({ pModel: pMarket, pMarket, wm: 0, sigma });
  assert.ok(free < 26, 'the clamp alone pulls the margin under the spread');
  const mu = fairMargin({ pModel: pMarket, pMarket, wm: 0, sigma, muSpread });
  close(mu, 27.5, 1e-6);
  const r = pmfMarkets(marginPmf({ mu, sigma, otMu: mu * 0.1 }).pmf, -27.5);
  close(r.away / (r.home + r.away), 0.5, 0.02);
  // the model still moves it, in its own direction, by its own shift
  const up = fairMargin({ pModel: 0.9, pMarket: 0.8, wm: 0.1, sigma: 10, muSpread: 8.5 });
  const shift = fairMargin({ pModel: 0.9, pMarket: 0.8, wm: 0.1, sigma: 10 }) - fairMargin({ pModel: 0.8, pMarket: 0.8, wm: 0.1, sigma: 10 });
  assert.ok(shift > 0);
  close(up, 8.5 + shift, 1e-6);
});

test('margin sigma: the market spread error when a game has a spread but no moneyline', async () => {
  const { marginSigma } = await import('../server/engine.js');
  const { POOLS } = await import('../server/leagues.js');
  const { marginPmf } = await import('../server/models/points.js');
  // implied sigma from spread + moneyline wins over everything
  assert.deepEqual(marginSigma({ sigmaModel: 15.3, sigmaImp: 10, spreadSigma: 11.3, hasSpread: true, wm: 0 }), { sigma: 10, sigmaMarket: 10 });
  // spread only: the league's measured closing-spread error, the model keeps its share
  const s = marginSigma({ sigmaModel: 15.3, spreadSigma: POOLS.ncaab.spreadSigma, hasSpread: true, wm: 0.05 });
  assert.ok(Math.abs(s.sigma - (0.05 * 15.3 + 0.95 * 11.3)) < 1e-9 && s.sigmaMarket === 11.3);
  // no market at all: the model's own sigma
  assert.deepEqual(marginSigma({ sigmaModel: 15.3, spreadSigma: 11.3, hasSpread: false, wm: 1 }), { sigma: 15.3, sigmaMarket: null });
  // a -25.5 favourite priced from the spread: ~98.5% at the market's 11.3, not ~95% at the model's 15.3
  const pm = (sigma) => { const pmf = marginPmf({ mu: 25.5, sigma, otMu: 2.5 }).pmf; let w = 0; for (const [m, p] of pmf) if (m > 0) w += p; return w; };
  assert.ok(pm(11.3) > 0.985 && pm(15.3) < 0.96, `${pm(11.3)} ${pm(15.3)}`);
  for (const k of ['nba', 'ncaab', 'nfl', 'ncaaf']) assert.ok(POOLS[k].spreadSigma > 10 && POOLS[k].spreadSigma < 16, k);
});

test('sigmaScale widens the margin SD of the points model (eurobasket overfit fix)', async () => {
  const now = Date.UTC(2026, 11, 1);
  const rating = { A: 8, B: 3, C: -2, D: -9 };
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const matches = [];
  for (let r = 0; r < 10; r++) for (const h in rating) for (const a in rating) {
    if (h === a) continue;
    const margin = 3 + rating[h] - rating[a] + gauss() * 11;
    matches.push({ home: h, away: a, hs: Math.round((220 + margin) / 2), as: Math.round((220 - margin) / 2), t: now - r * 86400000 * 3 });
  }
  const base = fitPoints(matches, { now });
  const wide = fitPoints(matches, { now, sigmaScale: 1.1 });
  close(wide.sigmaM / base.sigmaM, 1.1, 1e-9);
  close(wide.sigmaT, base.sigmaT, 1e-9); // totals untouched
  // same ratings, so the favourite's win probability only moves towards 50%
  const e = expectedPoints(base, 'A', 'D');
  const pBase = pointsMarkets({ mu: e.ph - e.pa, sigma: base.sigmaM, tau: e.ph + e.pa, sigmaT: base.sigmaT }).moneyline.home;
  const pWide = pointsMarkets({ mu: e.ph - e.pa, sigma: wide.sigmaM, tau: e.ph + e.pa, sigmaT: wide.sigmaT }).moneyline.home;
  assert.ok(pBase > 0.8 && pWide < pBase && pWide > 0.75, `${pBase} ${pWide}`);
  const { POOLS } = await import('../server/leagues.js');
  assert.equal(POOLS.eurobasket.sigmaScale, 1.1);
  assert.equal(POOLS.nba.sigmaScale, undefined); // market-anchored pools keep the fitted SD
});
