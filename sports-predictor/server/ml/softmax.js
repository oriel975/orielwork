// Multinomial logistic regression on top of the market ("residual" stacking).
//
//   logit_k = log(pMarket_k) + W_k · x      (k = 0..K-2)
//   logit_last = log(pMarket_last)          (reference class)
//   p = softmax(logit)
//
// The market's log-probabilities are a fixed offset, so with every weight at 0
// the model returns the market unchanged. The L2 penalty pulls the weights
// towards 0, i.e. towards the market: the model moves away from the bookmaker
// only as far as the training data clearly supports. Fitted by Newton's method
// (few parameters, a few thousand games), which converges in ~10 steps.

export function softmax(z) {
  const m = Math.max(...z);
  const e = z.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
}

export function logLoss(p, y) {
  return -Math.log(Math.max(1e-12, p[y]));
}

// Per-feature scale (root mean square), so one L2 strength fits features of
// different sizes. Not centred: x = 0 still means "no information beyond the market".
function scalesOf(rows, F) {
  const s = new Array(F).fill(0);
  for (const r of rows) for (let f = 0; f < F; f++) s[f] += r.x[f] * r.x[f];
  return s.map((v) => {
    const rms = Math.sqrt(v / Math.max(1, rows.length));
    return rms > 1e-9 ? rms : 1;
  });
}

function logits(W, x, off, K) {
  const z = off.slice(0, K);
  for (let k = 0; k < K - 1; k++) {
    let a = 0;
    for (let f = 0; f < x.length; f++) a += W[k][f] * x[f];
    z[k] += a;
  }
  return z;
}

// Solve A·v = b in place (Gaussian elimination, partial pivoting). Small systems only.
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const v = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * v[k];
    v[r] = s / M[r][r];
  }
  return v;
}

function objective(rows, W, K, l2) {
  let ll = 0;
  for (const r of rows) ll += logLoss(softmax(logits(W, r.xs, r.off, K)), r.y);
  let pen = 0;
  for (const w of W) for (const v of w) pen += v * v;
  return ll / rows.length + l2 * pen;
}

/**
 * rows: [{ x: number[F], off: number[K] (log market probs), y: 0..K-1 }]
 * Returns a plain JSON-able model { K, F, W, scale, l2, n, loss, iterations }.
 */
export function fitSoftmax(rows, { K, l2 = 0.01, maxIter = 30, tol = 1e-9 } = {}) {
  if (!rows.length) throw new Error('no training rows');
  const F = rows[0].x.length;
  const scale = scalesOf(rows, F);
  const data = rows.map((r) => ({ xs: r.x.map((v, f) => v / scale[f]), off: r.off, y: r.y }));
  const P = (K - 1) * F;
  let W = Array.from({ length: K - 1 }, () => new Array(F).fill(0));
  let loss = objective(data, W, K, l2);
  let it = 0;
  for (; it < maxIter; it++) {
    const g = new Array(P).fill(0);
    const H = Array.from({ length: P }, () => new Array(P).fill(0));
    for (const r of data) {
      const p = softmax(logits(W, r.xs, r.off, K));
      for (let k = 0; k < K - 1; k++) {
        const resid = p[k] - (r.y === k ? 1 : 0);
        for (let a = 0; a < F; a++) g[k * F + a] += resid * r.xs[a];
        for (let j = 0; j < K - 1; j++) {
          const h = p[k] * ((k === j ? 1 : 0) - p[j]);
          if (!h) continue;
          for (let a = 0; a < F; a++) {
            const ha = h * r.xs[a];
            for (let b = 0; b < F; b++) H[k * F + a][j * F + b] += ha * r.xs[b];
          }
        }
      }
    }
    const n = data.length;
    for (let i = 0; i < P; i++) {
      const k = Math.floor(i / F), a = i % F;
      g[i] = g[i] / n + 2 * l2 * W[k][a];
      for (let j = 0; j < P; j++) H[i][j] /= n;
      H[i][i] += 2 * l2 + 1e-10;
    }
    const step = solve(H, g);
    if (!step) break;
    // damped Newton: halve the step until the objective improves
    let t = 1, next = null, nextLoss = Infinity;
    for (let h = 0; h < 20; h++, t /= 2) {
      next = W.map((w, k) => w.map((v, a) => v - t * step[k * F + a]));
      nextLoss = objective(data, next, K, l2);
      if (nextLoss <= loss) break;
    }
    if (!(nextLoss <= loss)) break;
    const gain = loss - nextLoss;
    W = next; loss = nextLoss;
    if (gain < tol) { it++; break; }
  }
  return { K, F, W, scale, l2, n: rows.length, loss, iterations: it };
}

export function predictSoftmax(model, x, off) {
  const xs = x.map((v, f) => v / model.scale[f]);
  return softmax(logits(model.W, xs, off, model.K));
}

// Weights back on the original feature scale, for reporting.
export function rawWeights(model, names = []) {
  return model.W.map((w) => Object.fromEntries(w.map((v, f) => [names[f] ?? `f${f}`, v / model.scale[f]])));
}
