import { CG_BASE, CG_MIN_INTERVAL_MS, CG_CACHE_TTL_MS } from './config.js';

const CACHE_PREFIX = 'tg:cg:';
const MAX_URL_LEN = 2000;
const MAX_RETRIES = 3;
const HEADERS = { accept: 'application/json' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- Request queue: run sequentially at CG_MIN_INTERVAL_MS intervals ---------- */
let chain = Promise.resolve();
let lastAt = 0;

function enqueue(task) {
  const run = chain.then(task);
  chain = run.catch(() => {}); // Keep the queue going even if a task fails
  return run;
}

async function throttledFetch(url) {
  const wait = lastAt + CG_MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  try {
    return await fetch(url, { headers: HEADERS });
  } finally {
    lastAt = Date.now();
  }
}

function retryAfterMs(res) {
  const h = res.headers.get('Retry-After');
  if (!h) return null;
  const sec = Number(h);
  if (Number.isFinite(sec)) return Math.max(0, sec * 1000);
  const date = Date.parse(h);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

// 429 backoff waits inside the queue → other requests are delayed too, respecting the rate limit
function request(path) {
  const url = CG_BASE + path;
  return enqueue(async () => {
    for (let attempt = 0; ; attempt++) {
      const res = await throttledFetch(url);
      if (res.status === 429) {
        if (attempt >= MAX_RETRIES) throw new Error(`CoinGecko rate limited (429): ${path}`);
        await sleep(retryAfterMs(res) ?? 2000 * 2 ** attempt); // 2s→4s→8s
        continue;
      }
      if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}: ${path}`);
      return res.json();
    }
  });
}

/* ---------- localStorage cache ---------- */
function readCache(key) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCache(key, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    /* ignore quota exceeded errors etc. */
  }
}

// Exposed so callers can show stale data on failure
export function peekCache(key) {
  return readCache(key);
}

const inflight = new Map();

async function cached(key, ttl, loader, force = false) {
  if (!force) {
    const hit = readCache(key);
    if (hit && Date.now() - hit.ts < ttl) return hit.data;
  }
  if (inflight.has(key)) return inflight.get(key);
  const p = loader()
    .then((data) => {
      writeCache(key, data);
      return data;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* ---------- Utils ---------- */
const enc = (arr) => arr.map(encodeURIComponent).join(',');

// Split so that both the item-count limit and the URL length (2000 chars) limit are respected
function chunkForUrl(items, maxCount, buildPath) {
  const chunks = [];
  let cur = [];
  for (const it of items) {
    const next = [...cur, it];
    if (cur.length && (next.length > maxCount || (CG_BASE + buildPath(next)).length > MAX_URL_LEN)) {
      chunks.push(cur);
      cur = [it];
    } else {
      cur = next;
    }
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

const uniq = (arr) => [...new Set(arr.filter(Boolean))];

/* ---------- Public API ---------- */
export async function ping() {
  try {
    const r = await request('/ping');
    return !!r;
  } catch {
    return false;
  }
}

// Not cached because of its size (mapping.js handles it with IndexedDB)
export async function getCoinsList() {
  const data = await request('/coins/list?include_platform=true');
  if (!Array.isArray(data)) throw new Error('CoinGecko /coins/list: unexpected response');
  return data;
}

const marketsPath = (ids) =>
  `/coins/markets?vs_currency=usd&ids=${enc(ids)}&sparkline=true` +
  `&price_change_percentage=1h,24h,7d,30d&per_page=250`;

export async function getMarkets(ids, opts = {}) {
  const list = uniq(ids || []);
  if (!list.length) return [];
  const sorted = [...list].sort();
  const chunks =
    sorted.length <= 250 && (CG_BASE + marketsPath(sorted)).length <= MAX_URL_LEN
      ? [sorted]
      : chunkForUrl(sorted, 100, marketsPath);
  const out = [];
  for (const chunk of chunks) {
    try {
      const rows = await cached('markets:' + chunk.join(','), CG_CACHE_TTL_MS.markets, async () => {
        const data = await request(marketsPath(chunk));
        if (!Array.isArray(data)) throw new Error('CoinGecko /coins/markets: unexpected response');
        return data;
      }, opts.force);
      out.push(...rows);
    } catch {
      // Keep successful chunks. The caller can try mint pricing for missing prices.
    }
  }
  return out;
}

export async function getSolPrice() {
  return cached('price:solana', CG_CACHE_TTL_MS.price, async () => {
    const r = await request(
      '/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true'
    );
    const s = r?.solana;
    if (!s) throw new Error('CoinGecko: SOL price missing');
    return { usd: s.usd, usd_24h_change: s.usd_24h_change, last_updated_at: s.last_updated_at };
  });
}

const tokenPricePath = (mints) =>
  `/simple/token_price/solana?contract_addresses=${enc(mints)}&vs_currencies=usd`;

export async function getTokenPrices(mints) {
  const list = uniq(mints || []);
  if (!list.length) return {};
  // Restore the original mint even if the response key casing changes
  const byLower = new Map(list.map((m) => [m.toLowerCase(), m]));
  const result = {};

  for (const chunk of chunkForUrl(list, 100, tokenPricePath)) {
    const key = 'tokenprice:' + [...chunk].sort().join(',');
    const data = await cached(key, CG_CACHE_TTL_MS.price, () => request(tokenPricePath(chunk)))
      .catch(() => ({})); // Keep prices from other chunks.
    for (const [addr, v] of Object.entries(data || {})) {
      const mint = byLower.get(addr.toLowerCase()) ?? addr;
      // This endpoint is queried for USD price only. Market metadata comes from /coins/markets.
      if (Number.isFinite(v?.usd)) result[mint] = { usd: v.usd };
    }
  }
  return result;
}

export async function getMarketChart(id, days = 30) {
  if (!id) throw new Error('getMarketChart: id required');
  return cached(`chart:${id}:${days}`, CG_CACHE_TTL_MS.chart, async () => {
    const r = await request(
      `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}&interval=daily`
    );
    return { prices: Array.isArray(r?.prices) ? r.prices : [] };
  });
}

export async function getTrending() {
  return cached('trending', CG_CACHE_TTL_MS.trending, async () => {
    const r = await request('/search/trending');
    return { ...r, coins: Array.isArray(r?.coins) ? r.coins : [] };
  });
}

export async function getGlobal() {
  return cached('global', CG_CACHE_TTL_MS.global, async () => {
    const r = await request('/global');
    return { data: r?.data ?? {} };
  });
}
