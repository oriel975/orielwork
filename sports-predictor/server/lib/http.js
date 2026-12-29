// Small fetch wrapper: timeout, retry on 5xx/429, JSON parsing, per-host pacing.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) SportEdge/1.0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nextFree = new Map(); // host -> earliest time its next request may start
const gates = new Map();    // host -> tail of the queue of callers waiting for a slot

// Waits for the host's next free slot. Callers take slots one at a time, and each re-checks the
// host's next free time after it wakes, so a 429 pause set meanwhile holds every waiting caller.
// (Before, callers that had already taken a slot fired during the pause: on 29.12.2026, 48 of 98
// TheSportsDB requests were refused and the morning refresh took ~10 minutes.)
async function takeSlot(host, minIntervalMs) {
  const prev = gates.get(host) || Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const tail = prev.then(() => mine);
  gates.set(host, tail);
  await prev;
  try {
    for (let wait; (wait = (nextFree.get(host) || 0) - Date.now()) > 0;) await sleep(wait);
    nextFree.set(host, Date.now() + minIntervalMs);
  } finally {
    release();
    if (gates.get(host) === tail) gates.delete(host);
  }
}

export async function fetchJson(url, { headers = {}, timeout = 15000, retries = 2, minIntervalMs = 0, withHeaders = false } = {}) {
  const host = new URL(url).host;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (minIntervalMs) await takeSlot(host, minIntervalMs);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json', ...headers }, signal: ctrl.signal });
      if (res.ok) {
        const text = await res.text();
        try { const data = JSON.parse(text); return withHeaders ? { data, headers: res.headers } : data; } catch { throw Object.assign(new Error(`Invalid JSON from ${host}`), { status: 502 }); }
      }
      const err = Object.assign(new Error(`HTTP ${res.status} from ${host}`), { status: res.status, headers: res.headers });
      if (res.status < 500 && res.status !== 429) throw err;
      lastErr = err;
    } catch (e) {
      lastErr = e;
      if (e.status && e.status < 500 && e.status !== 429) throw e;
    } finally {
      clearTimeout(timer);
    }
    let backoff = 500 * (attempt + 1);
    if (lastErr?.status === 429) {
      const ra = Number(lastErr.headers?.get?.('retry-after'));
      backoff = Number.isFinite(ra) && ra > 0 ? Math.min(90, ra) * 1000 : 12000 * (attempt + 1);
      if (minIntervalMs) {
        // Pause the whole host; the retry waits for it in takeSlot, behind callers already queued.
        nextFree.set(host, Math.max(nextFree.get(host) || 0, Date.now() + backoff));
        continue;
      }
    }
    if (attempt < retries) await sleep(backoff);
  }
  throw lastErr;
}

// Resolves with the promise's value, or with fallback() if it takes longer than ms.
// The timer is cleared as soon as the promise settles, so fallback runs only on a real timeout.
export function withTimeout(promise, ms, fallback) {
  let timer;
  const t = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback()), ms); });
  return Promise.race([promise.finally(() => clearTimeout(timer)), t]);
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); } catch (e) { out[idx] = { error: e }; }
    }
  });
  await Promise.all(workers);
  return out;
}
