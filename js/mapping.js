import { getCoinsList } from './coingecko.js';
import { CG_CACHE_TTL_MS } from './config.js';

const DB_NAME = 'tailguard';
const STORE = 'kv';
const KEY = 'mint-map';
const TTL = CG_CACHE_TTL_MS?.list ?? 24 * 60 * 60 * 1000;

// In-memory fallback when IndexedDB is unavailable
const memory = new Map();
let dbPromise = null;
let inflight = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

async function readCache() {
  const db = await openDB();
  if (db) {
    try { return (await tx(db, 'readonly', (s) => s.get(KEY))) || null; } catch { /* fallthrough */ }
  }
  return memory.get(KEY) || null;
}

async function writeCache(entry) {
  memory.set(KEY, entry);
  const db = await openDB();
  if (db) {
    try { await tx(db, 'readwrite', (s) => s.put(entry, KEY)); } catch { /* keep memory cache */ }
  }
}

function buildMap(list) {
  const map = {};
  for (const coin of list || []) {
    const mint = coin?.platforms?.solana;
    if (mint && typeof mint === 'string') map[mint.trim().toLowerCase()] = coin.id;
  }
  return map;
}

export async function getMapping(force = false) {
  const cached = await readCache();
  if (!force && cached?.map && Date.now() - cached.ts < TTL) return cached.map;

  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const list = await getCoinsList();
      const entry = { ts: Date.now(), map: buildMap(list) };
      await writeCache(entry);
      return entry.map;
    } catch (err) {
      if (cached?.map) return cached.map; // stale fallback
      throw new Error(`Failed to build mint mapping: ${err.message}`);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export async function getIdForMint(mint) {
  if (!mint) return null;
  try {
    const map = await getMapping();
    return map[String(mint).toLowerCase()] ?? null;
  } catch {
    return null;
  }
}

export async function resolveMints(mints) {
  const out = {};
  let map = {};
  try { map = await getMapping(); } catch { /* all null */ }
  for (const mint of mints || []) {
    out[mint] = map[String(mint).toLowerCase()] ?? null;
  }
  return out;
}

export async function clearMapping() {
  memory.delete(KEY);
  const db = await openDB();
  if (db) {
    try { await tx(db, 'readwrite', (s) => s.delete(KEY)); } catch { /* ignore */ }
  }
}
