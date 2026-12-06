import { removeVig } from './models/odds.js';
// What counts as a believable value bet.
// Live track record on 27.11.2026: all 95 value flags (model blend vs
// DraftKings) returned -13.8%. Split by this rule: "clean" 25 bets -21.5%,
// suspicious 70 bets -11.0%, so neither group has shown an edge yet.
// Flags where the statistical model and the de-vigged market disagree by more
// than 15 points (or claim an edge above 15%) are still hidden by default:
// such gaps usually mean the market knows something the model does not
// (injuries, line-ups, rotation). The track record reports both groups so the
// rule keeps being tested.

//
// Market move since the opening line (6.12.2026): soccer, 3,133 games walk-forward,
// value flags (EV 3-15%) against DraftKings closing odds at model weight 0.3, split by
// the de-vigged move of the flagged outcome from open to close: moved against it by
// 5+ points 155 bets -26.9%, by 2-5 points 191 bets -18.8%, flat 244 bets -13.9%,
// moved toward it 51 bets +12.5%. A sharp move against our side is news the model
// lacks, so such flags count as suspicious too.

export const SUSPICIOUS_EV = 0.15;
export const SUSPICIOUS_GAP = 0.15;
export const SUSPICIOUS_MOVE = 0.05;

// |model − market| on the home win, comparing like with like (a 3-way model
// against a 2-way market splits the draw).
export function modelMarketGap(p) {
  const m = p?.model, k = p?.market;
  if (!m || !k || m.home == null || k.home == null) return null;
  let mh = m.home;
  if (k.draw == null && m.draw != null) mh = m.home + m.draw / 2;
  return Math.abs(mh - k.home);
}

export function isSuspicious(ev, gap, move = null) {
  return ev > SUSPICIOUS_EV || (gap != null && gap > SUSPICIOUS_GAP) || (move != null && move <= -SUSPICIOUS_MOVE);
}

// De-vigged change per outcome (current − opening) from the first book that quotes both
// (ESPN's DraftKings feed carries the opening moneyline); null without opening prices.
export function marketMove(books) {
  for (const b of books || []) {
    const c = b?.h2h, o = b?.h2hOpen;
    if (!(c?.home > 1 && c?.away > 1 && o?.home > 1 && o?.away > 1)) continue;
    const three = c.draw > 1 && o.draw > 1;
    const pc = removeVig(three ? [c.home, c.draw, c.away] : [c.home, c.away]);
    const po = removeVig(three ? [o.home, o.draw, o.away] : [o.home, o.away]);
    if (!pc || !po) continue;
    return three ? { home: pc[0] - po[0], draw: pc[1] - po[1], away: pc[2] - po[2] } : { home: pc[0] - po[0], away: pc[1] - po[1] };
  }
  return null;
}

const SIDE_MARKETS = new Set(['1x2', 'spread']);

export function markSuspicious(prediction, books = null) {
  if (!prediction?.value) return prediction;
  const gap = modelMarketGap(prediction);
  const move = marketMove(books);
  prediction.gap = gap;
  prediction.move = move;
  for (const v of prediction.value) {
    const mv = move && SIDE_MARKETS.has(v.market) ? move[v.sel] ?? null : null;
    v.suspicious = isSuspicious(v.ev, gap, mv);
  }
  return prediction;
}
