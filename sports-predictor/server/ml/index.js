// Loads the trained models (data/ml/<pool>.json, written by scripts/train-ml.mjs)
// and applies them to live games. A file that changes on disk is picked up
// within a minute, without restarting the server.
import fs from 'node:fs';
import path from 'node:path';
import { predictSoftmax } from './softmax.js';
import { soccerRow, SOCCER_FEATURES } from './features.js';
import { removeVig } from '../models/odds.js';

const FEATURES = { soccer: SOCCER_FEATURES };

export function createMl(dir) {
  const models = new Map(); // pool → { model, mtime, file }
  let checkedAt = 0;

  function refresh() {
    if (!dir || Date.now() - checkedAt < 60000) return;
    checkedAt = Date.now();
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return; }
    for (const f of files) {
      const p = path.join(dir, f);
      try {
        const mtime = fs.statSync(p).mtimeMs;
        if ([...models.values()].some((v) => v.file === p && v.mtime === mtime)) continue;
        const m = JSON.parse(fs.readFileSync(p, 'utf8'));
        // ignore a file whose features no longer match the code
        if (!m?.pool || !Array.isArray(m.W) || JSON.stringify(m.features) !== JSON.stringify(FEATURES[m.pool])) continue;
        models.set(m.pool, { model: m, mtime, file: p });
      } catch { /* half-written file: try again next minute */ }
    }
  }

  function get(pool) {
    refresh();
    return models.get(pool)?.model || null;
  }

  // Short status for /api/meta and the track-record page.
  function info() {
    refresh();
    return Object.fromEntries([...models].map(([k, { model: m }]) => [k, {
      adopted: !!m.adopted, games: m.n, trainedAt: m.trainedAt, data: m.data,
      test: m.evaluation && {
        games: m.evaluation.games, from: m.evaluation.from, to: m.evaluation.to,
        market: m.evaluation.market?.logloss, app: m.evaluation.app?.logloss, ml: m.evaluation.ml?.logloss,
        gain: m.evaluation.gainVsMarket?.gain, t: m.evaluation.gainVsMarket?.t,
        valueBets: m.evaluation.valueBets,
      },
    }]));
  }

  return { get, info };
}

// Opening and current 1X2 prices of the same bookmaker (ESPN's DraftKings line),
// so the line move is measured within one book.
export function openingLine(books) {
  for (const b of books || []) {
    const o = b?.h2hOpen, c = b?.h2h;
    if (o?.home > 1 && o?.draw > 1 && o?.away > 1 && c?.home > 1 && c?.draw > 1 && c?.away > 1) {
      return { open: removeVig([o.home, o.draw, o.away]), current: removeVig([c.home, c.draw, c.away]) };
    }
  }
  return null;
}

// market: { home, draw, away } without the vig; modelProbs: { home, draw, away } or null.
export function soccerMl(model, { market, line = null, modelProbs = null, sample = null, restDiff = null }) {
  if (!model || !market) return null;
  const row = soccerRow({
    market: [market.home, market.draw, market.away],
    open: line?.open, openCurrent: line?.current,
    model: modelProbs ? [modelProbs.home, modelProbs.draw, modelProbs.away] : null,
    sample, restDiff,
  });
  if (!row) return null;
  const p = predictSoftmax(model, row.x, row.off);
  return { home: p[0], draw: p[1], away: p[2] };
}
