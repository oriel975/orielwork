// Features for the machine-learning layer. The same functions build the
// training rows (scripts/train-ml.mjs) and the live rows (server/engine.js),
// so the model always sees features computed the same way.

const FULL_SAMPLE = 20; // team games before the ratings model counts in full
const DAY = 86400000;

const ok = (p, n) => Array.isArray(p) && p.length === n && p.every((v) => Number.isFinite(v) && v > 0);

// Soccer, three outcomes [home, draw, away]; away is the reference class.
export const SOCCER_FEATURES = [
  'bias', // constant: e.g. a general home or draw bias in the market
  'mktH', // market log(home/away): lets the model stretch or shrink favourites (favourite-longshot bias)
  'mktD', // market log(draw/away)
  'balance', // |mktH|: how even the game is, for draw calibration
  'dmH', // ratings model minus market, log(home/away), scaled by sample size
  'dmD', // the same for the draw
  'mvH', // line move since the opening price, log(home/away)
  'mvD', // the same for the draw
  'rest', // home rest days minus away rest days, capped at ±7, divided by 7
];

/**
 * market/open/model: [home, draw, away] probabilities (market without the vig).
 * sample: { home, away } games each team has in the ratings model.
 * restDiff: home rest days minus away rest days (null if unknown).
 * openCurrent: the current price of the same book as `open`, when the market
 *   is a consensus of several books (live); the move is then measured within
 *   that one book. In training the market and the opening line are both DraftKings.
 * Returns { x, off } or null without a usable market.
 */
export function soccerRow({ market, open = null, openCurrent = null, model = null, sample = null, restDiff = null }) {
  if (!ok(market, 3)) return null;
  const lr = (p) => [Math.log(p[0] / p[2]), Math.log(p[1] / p[2])];
  const [mh, md] = lr(market);
  let dmH = 0, dmD = 0;
  if (ok(model, 3)) {
    const rel = Math.min(1, Math.min(sample?.home ?? 0, sample?.away ?? 0) / FULL_SAMPLE);
    const [ph, pd] = lr(model);
    dmH = rel * (ph - mh);
    dmD = rel * (pd - md);
  }
  let mvH = 0, mvD = 0;
  if (ok(open, 3)) {
    const [ch, cd] = ok(openCurrent, 3) ? lr(openCurrent) : [mh, md];
    const [oh, od] = lr(open);
    mvH = ch - oh;
    mvD = cd - od;
  }
  const rest = Number.isFinite(restDiff) ? Math.max(-7, Math.min(7, restDiff)) / 7 : 0;
  return { x: [1, mh, md, Math.abs(mh), dmH, dmD, mvH, mvD, rest], off: market.map(Math.log) };
}

// Last kick-off per team, for rest days. Built from the pool's finished games.
export function scheduleIndex(matches) {
  const idx = new Map();
  for (const m of matches) {
    for (const team of [m.home, m.away]) {
      if (!idx.has(team)) idx.set(team, []);
      idx.get(team).push(m.t);
    }
  }
  for (const list of idx.values()) list.sort((a, b) => a - b);
  return idx;
}

// Days since the team's previous game before time t (games within 12 hours of t
// are the same fixture). Null when the team has no earlier game in 21 days.
export function restDays(idx, team, t) {
  const list = idx.get(team);
  if (!list?.length) return null;
  const limit = t - DAY / 2;
  let lo = 0, hi = list.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < limit) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (best < 0) return null;
  const d = (t - list[best]) / DAY;
  return d > 21 ? null : d;
}

export function restDiffOf(idx, home, away, t) {
  const h = restDays(idx, home, t), a = restDays(idx, away, t);
  return h != null && a != null ? h - a : null;
}
