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

// Minimum odds worth taking at a book whose prices we cannot read (Winner sits behind bot
// protection, so it is compared by eye): EV >= edge against our fair probability. With a
// market behind the fair price the edge is 3%. On the model alone (Israeli leagues,
// EuroLeague, EuroCup: no odds feed) it is 10%: there the model is the only source, and in
// the soccer backtest its strongest favourites ran hot (forecasts of 84-93% won 79% of
// 72 games, 12.12.2026).
export const MIN_EDGE_MARKET = 0.03;
export const MIN_EDGE_MODEL = 0.1;

export function minOdds(prediction) {
  const p = prediction?.probs;
  if (!p) return null;
  // a points game priced from the book's spread alone (no moneyline) is market-based too
  const modelOnly = !prediction.market && !(prediction.kind === 'points' && prediction.spreadLine != null);
  const edge = modelOnly ? MIN_EDGE_MODEL : MIN_EDGE_MARKET;
  const out = { edge, modelOnly };
  // rounded up to the 2 decimals bookmakers quote, so a price shown as the minimum always clears it
  for (const k of ['home', 'draw', 'away']) if (p[k] > 0.005) out[k] = Math.ceil(((1 + edge) / p[k]) * 100 - 1e-9) / 100;
  return out;
}

export function markSuspicious(prediction, books = null) {
  if (prediction?.probs) prediction.minOdds = minOdds(prediction);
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
