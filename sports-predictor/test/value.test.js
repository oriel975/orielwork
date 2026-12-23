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

test('track record: flat stake on our pick at the odds logged with the snapshot', () => {
  const log = {
    // soccer: pick home (0.5) at 2.1, home wins -> +1.1
    a: { threeWay: true, fair: { home: 0.5, draw: 0.25, away: 0.25 }, odds: { home: 2.1, draw: 3.4, away: 3.6 }, result: { hs: 2, as: 0 } },
    // basketball: pick away (0.7) at 1.4, home wins -> -1
    b: { threeWay: false, fair: { home: 0.3, away: 0.7 }, odds: { home: 3.2, away: 1.4 }, result: { hs: 101, as: 99 } },
    // no odds logged (older snapshot or a league without a book): not a bet
    c: { threeWay: true, fair: { home: 0.6, draw: 0.2, away: 0.2 }, result: { hs: 1, as: 0 } },
    // two-way tie: push, not a bet
    d: { threeWay: false, fair: { home: 0.6, away: 0.4 }, odds: { home: 1.6, away: 2.4 }, result: { hs: 3, as: 3 } },
  };
  const r = trackRecord(log);
  assert.equal(r.flatPick.bets, 2);
  assert.equal(r.flatPick.wins, 1);
  assert.ok(Math.abs(r.flatPick.profit - 0.1) < 1e-9);
  assert.ok(Math.abs(r.flatPick.roi - 0.05) < 1e-9);
  assert.equal(trackRecord({}).flatPick.roi, null);
});

test('pickOddsOf keeps decimal prices only', async () => {
  const { pickOddsOf } = await import('../server/engine.js');
  assert.deepEqual(pickOddsOf({ home: { odds: 1.8, book: 'DraftKings' }, away: { odds: 2.05, book: 'DraftKings' } }), { home: 1.8, away: 2.05 });
  assert.equal(pickOddsOf({}), null);
  assert.equal(pickOddsOf(null), null);
});

test('market move since the opening line marks value against the move as suspicious', async () => {
  const { marketMove, markSuspicious, SUSPICIOUS_MOVE } = await import('../server/value.js');
  // Denver - Miami, 6.12.2026: moneyline 1.20 / 4.80 at the open, 1.065 / 9.9 later (news the model lacks)
  const books = [{ book: 'DraftKings', h2h: { home: 1.065, away: 9.9 }, h2hOpen: { home: 1.2, away: 4.8 } }];
  const mv = marketMove(books);
  assert.ok(mv.away < -SUSPICIOUS_MOVE && mv.home > SUSPICIOUS_MOVE, JSON.stringify(mv));
  const pred = {
    model: { home: 0.8, away: 0.2 }, market: { home: 0.93, away: 0.07 },
    value: [
      { market: 'spread', sel: 'away', line: -16.5, odds: 2.02, ev: 0.106 }, // with Miami: against the move
      { market: '1x2', sel: 'home', odds: 1.065, ev: 0.04 }, // with the move
      { market: 'total', sel: 'under', line: 36.5, odds: 1.88, ev: 0.04 }, // not a side bet
    ],
  };
  markSuspicious(pred, books);
  assert.deepEqual(pred.value.map((v) => v.suspicious), [true, false, false]);
  // no opening prices (other books, older feeds): the rule does not apply
  assert.equal(marketMove([{ book: 'X', h2h: { home: 1.5, away: 2.6 } }]), null);
  // three-way: de-vigged per outcome
  const m3 = marketMove([{ book: 'DK', h2h: { home: 2.6, draw: 3.2, away: 2.8 }, h2hOpen: { home: 2.0, draw: 3.4, away: 3.8 } }]);
  assert.ok(m3.home < -0.05 && m3.away > 0.05 && Math.abs(m3.draw) < 0.03, JSON.stringify(m3));
});

test('track record keeps the suspicious flag logged with a 1X2 value bet', () => {
  const log = {
    a: { threeWay: true, fair: { home: 0.5, draw: 0.25, away: 0.25 }, model: { home: 0.5, draw: 0.25, away: 0.25 }, market: { home: 0.5, draw: 0.25, away: 0.25 },
      result: { hs: 0, as: 1 }, value: [{ sel: 'home', odds: 2.2, ev: 0.06, suspicious: true }] },
  };
  const r = trackRecord(log);
  assert.equal(r.valueSuspicious.bets, 1);
  assert.equal(r.valueClean.bets, 0);
});

test('minimum Winner odds: 3% edge with a market, 10% on the model alone', async () => {
  const { minOdds, markSuspicious } = await import('../server/value.js');
  const withMarket = minOdds({ probs: { home: 0.5, draw: 0.25, away: 0.25 }, market: { home: 0.5, draw: 0.25, away: 0.25 } });
  assert.equal(withMarket.modelOnly, false);
  assert.ok(Math.abs(withMarket.home - 2.06) < 1e-9);
  assert.ok(Math.abs(withMarket.draw - 4.12) < 1e-9);
  const modelOnly = minOdds({ probs: { home: 0.8, away: 0.2 }, market: null });
  assert.equal(modelOnly.modelOnly, true);
  assert.equal(modelOnly.home, 1.38, 'rounded up from 1.375');
  assert.equal(modelOnly.draw, undefined);
  // any odds at or above the minimum give EV >= the edge
  assert.ok(0.8 * modelOnly.home - 1 >= 0.1);
  assert.equal(minOdds({ probs: { home: 0.3, away: 0.7 }, market: {} }).home, 3.44, '1.03 / 0.3 = 3.4333 rounds up');
  // priced from the book's point spread (no moneyline): market-based, 3%
  assert.equal(minOdds({ kind: 'points', probs: { home: 0.9, away: 0.1 }, market: null, spreadLine: -14.5 }).modelOnly, false);
  assert.equal(minOdds({ kind: 'points', probs: { home: 0.9, away: 0.1 }, market: null, spreadLine: null }).modelOnly, true);
  // attached to every prediction with probabilities, value list or not
  const p = markSuspicious({ probs: { home: 0.6, away: 0.4 }, market: { home: 0.6, away: 0.4 }, value: [] });
  assert.equal(p.minOdds.home, 1.72);
  assert.equal(minOdds({ unavailable: true }), null);
});
