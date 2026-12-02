import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTracker } from '../server/tracker.js';

const t = createTracker({ get: () => ({ bets: [] }), save() {} }, {});

test('1X2 and Winner-style handicap settlement', () => {
  assert.equal(t.legResult({ market: '1x2', sel: 'home' }, 2, 1, 'soccer'), 'won');
  assert.equal(t.legResult({ market: '1x2', sel: 'draw' }, 1, 1, 'soccer'), 'won');
  assert.equal(t.legResult({ market: '1x2', sel: 'home', line: -1 }, 2, 1, 'soccer'), 'lost');
  assert.equal(t.legResult({ market: '1x2', sel: 'draw', line: -1 }, 2, 1, 'soccer'), 'won');
  assert.equal(t.legResult({ market: '1x2', sel: 'away', line: 1 }, 0, 2, 'soccer'), 'won');
});

test('totals, BTTS, double chance', () => {
  assert.equal(t.legResult({ market: 'total', sel: 'over', line: 2.5 }, 2, 1), 'won');
  assert.equal(t.legResult({ market: 'total', sel: 'under', line: 2.5 }, 2, 1), 'lost');
  assert.equal(t.legResult({ market: 'total', sel: 'over', line: 3 }, 2, 1), 'void');
  assert.equal(t.legResult({ market: 'btts', sel: 'yes' }, 2, 1), 'won');
  assert.equal(t.legResult({ market: 'dc', sel: '1X' }, 1, 1), 'won');
});

test('spread lines are quoted for the home side', () => {
  assert.equal(t.legResult({ market: 'spread', sel: 'home', line: -1.5 }, 3, 1), 'won');
  assert.equal(t.legResult({ market: 'spread', sel: 'away', line: -1.5 }, 3, 1), 'lost');
  assert.equal(t.legResult({ market: 'spread', sel: 'away', line: -6.5 }, 100, 95), 'won');
  assert.equal(t.legResult({ market: 'spread', sel: 'home', line: -0.25 }, 1, 1), 'half-lost');
});

test('settlePending records late results and drops cancelled games', async () => {
  const { createEngine } = await import('../server/engine.js');
  const now = Date.parse('2026-12-02T06:00:00Z');
  const start = '2026-11-19T19:00:00.000Z';
  const data = {
    'tsdb~euroleague~1': { id: 'tsdb~euroleague~1', league: 'euroleague', start, fair: { home: 0.6, away: 0.4 } },
    'espn~usa.1~2': { id: 'espn~usa.1~2', league: 'usa.1', start, fair: { home: 0.5, draw: 0.25, away: 0.25 } },
    'tsdb~euroleague~3': { id: 'tsdb~euroleague~3', league: 'euroleague', start: '2026-12-02T05:00:00Z', fair: { home: 0.5, away: 0.5 } }, // too recent
    'tsdb~euroleague~4': { id: 'tsdb~euroleague~4', league: 'euroleague', start, fair: { home: 0.5, away: 0.5 }, result: { hs: 1, as: 0 } },
  };
  let saves = 0;
  const predLog = { get: () => data, save: () => { saves++; } };
  const tsdb = { events: async () => [{ id: 'tsdb~euroleague~1', state: 'post', home: { score: 100, winner: true }, away: { score: 81 } }] };
  const espn = {
    summary: async () => ({ header: { name: 'x', competitions: [{ date: start, status: { type: { name: 'STATUS_CANCELED', state: 'post', completed: false } }, competitors: [
      { homeAway: 'home', team: { id: '1', displayName: 'A' }, score: '0' }, { homeAway: 'away', team: { id: '2', displayName: 'B' }, score: '0' }] }] } }),
  };
  const cache = { peek: () => null, wrap: async (k, t, fn) => fn() };
  const engine = createEngine({ cache, espn, tsdb, oddsApi: { enabled: false }, apiFootball: { enabled: false }, predLog, config: { modelWeight: 0.3 } });
  const r = await engine.settlePending({ now });
  assert.deepEqual(data['tsdb~euroleague~1'].result, { hs: 100, as: 81, winner: 'home' });
  assert.equal(r.due, 2);
  assert.equal(r.settled, 1);
  assert.ok(!data['tsdb~euroleague~3'].result, 'not yet due');
  assert.ok(saves > 0);
  // the ESPN fake is a cancelled game: dropped from the log
  assert.equal(r.dropped, 1);
  assert.ok(!data['espn~usa.1~2']);
});
