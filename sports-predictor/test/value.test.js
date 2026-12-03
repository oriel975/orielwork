import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelMarketGap, isSuspicious, markSuspicious } from '../server/value.js';
import { trackRecord, settleBet } from '../server/backtest.js';

test('model-market gap compares like with like', () => {
  assert.ok(Math.abs(modelMarketGap({ model: { home: 0.6, draw: 0.2, away: 0.2 }, market: { home: 0.8, draw: 0.1, away: 0.1 } }) - 0.2) < 1e-9);
  // 3-way model vs 2-way market: the draw is split
  assert.ok(Math.abs(modelMarketGap({ model: { home: 0.4, draw: 0.2, away: 0.4 }, market: { home: 0.5, away: 0.5 } })) < 1e-9);
  assert.equal(modelMarketGap({ model: { home: 0.5 } }), null);
});

test('suspicious: big edge or big model-market disagreement', () => {
  assert.equal(isSuspicious(0.05, 0.05), false);
  assert.equal(isSuspicious(0.2, 0.05), true);
  assert.equal(isSuspicious(0.05, 0.2), true);
  assert.equal(isSuspicious(0.05, null), false);
  const p = markSuspicious({ model: { home: 0.6, draw: 0.2, away: 0.2 }, market: { home: 0.84, draw: 0.11, away: 0.05 }, value: [{ ev: 0.05 }] });
  assert.equal(p.value[0].suspicious, true);
});

test('track record splits clean and suspicious value bets', () => {
  const base = { threeWay: true, fair: { home: 0.5, draw: 0.25, away: 0.25 } };
  const log = {
    a: { ...base, id: 'a', league: 'eng.1', model: { home: 0.5, draw: 0.25, away: 0.25 }, market: { home: 0.52, draw: 0.24, away: 0.24 }, result: { hs: 1, as: 0 }, value: [{ sel: 'home', odds: 2.2, ev: 0.06 }] },
    b: { ...base, id: 'b', league: 'eng.1', model: { home: 0.3, draw: 0.3, away: 0.4 }, market: { home: 0.6, draw: 0.2, away: 0.2 }, result: { hs: 2, as: 0 }, value: [{ sel: 'away', odds: 5, ev: 0.1 }] },
  };
  const r = trackRecord(log);
  assert.equal(r.valueClean.bets, 1);
  assert.ok(Math.abs(r.valueClean.profit - 1.2) < 1e-9);
  assert.equal(r.valueSuspicious.bets, 1);
  assert.equal(r.valueSuspicious.profit, -1);
  assert.equal(r.valueBets.bets, 2);
});

test('settleBet: totals, handicaps (home line) and both-to-score', () => {
  assert.ok(Math.abs(settleBet({ market: 'total', sel: 'over', line: 2.5, odds: 1.9 }, 2, 1) - 0.9) < 1e-9);
  assert.equal(settleBet({ market: 'total', sel: 'under', line: 2.5, odds: 1.9 }, 2, 1), -1);
  assert.equal(settleBet({ market: 'total', sel: 'over', line: 3, odds: 1.9 }, 2, 1), 0, 'integer line pushes');
  // home -3.5: a 4-point home win covers, a 3-point win does not
  assert.ok(Math.abs(settleBet({ market: 'spread', sel: 'home', line: -3.5, odds: 1.95 }, 104, 100) - 0.95) < 1e-9);
  assert.equal(settleBet({ market: 'spread', sel: 'home', line: -3.5, odds: 1.95 }, 103, 100), -1);
  assert.ok(Math.abs(settleBet({ market: 'spread', sel: 'away', line: -3.5, odds: 2 }, 103, 100) - 1) < 1e-9);
  assert.equal(settleBet({ market: 'btts', sel: 'yes', odds: 1.8 }, 1, 0), -1);
  assert.equal(settleBet({ market: 'mystery', sel: 'x', odds: 2 }, 1, 0), null);
});

test('track record settles flagged totals per market, including two-way draws', () => {
  const log = {
    a: { result: { hs: 100, as: 100 }, threeWay: false, fair: { home: 0.5, away: 0.5 }, model: { home: 0.5, away: 0.5 }, market: { home: 0.5, away: 0.5 },
      value: [], valueOther: [{ market: 'total', sel: 'over', line: 195.5, odds: 2, ev: 0.05 }] },
    b: { result: { hs: 1, as: 2 }, threeWay: true, fair: { home: 0.4, draw: 0.3, away: 0.3 }, model: { home: 0.4, draw: 0.3, away: 0.3 }, market: { home: 0.4, draw: 0.3, away: 0.3 },
      value: [{ sel: 'away', odds: 3.5, ev: 0.05 }], valueOther: [{ market: 'total', sel: 'under', line: 2.5, odds: 2, ev: 0.04, suspicious: true }] },
  };
  const r = trackRecord(log);
  assert.equal(r.valueByMarket.total.bets, 2);
  assert.equal(r.valueByMarket.total.profit, 0); // +1 and -1
  assert.equal(r.valueByMarket.total.clean.bets, 1);
  assert.ok(Math.abs(r.valueByMarket['1x2'].profit - 2.5) < 1e-9);
});
