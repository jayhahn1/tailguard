// js/app.js
import { SOLANA_RPC_URL, TOP_HOLDINGS, DEMO_WALLETS_URL } from './config.js';
import {
  summarizeHolding, applyWeights, hhi, stressPnl,
  volatility, DEFAULT_SHOCKS,
} from './risk.js';
import { formatUSD, formatPct, truncateAddr } from './format.js';
import {
  getMarkets, getTokenPrices, getMarketChart,
  getTrending, getGlobal, ping,
} from './coingecko.js';
import {
  isWalletAvailable, connect, disconnect, onAccountChange,
  signMessage, getBalance, getTokenAccounts,
} from './solana.js';
import { resolveMints } from './mapping.js';
import { renderAll, showError, showStatus } from './render.js';

const LS_LAST_ADDRESS = 'tg:last-address';
const LS_DECISION_LOG = 'tg:decision-log';
const MAX_LOG = 20;
const VOL_TOP_N = 5;
const VOL_DAYS = 30;
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const isUsablePrice = (price) => Number.isFinite(price) && price > 0;
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const state = {
  address: null,
  connected: false,
  solBalance: 0,
  holdings: [],
  priced: [],
  unpriced: [],
  totalUsd: 0,
  hhi: 0,
  lastUpdated: null,
  loading: false,
  error: null,
  obligationUsd: 4000,
  stress: { shocks: { ...DEFAULT_SHOCKS }, result: null },
  exitHoldingMint: null,
  trending: [],
  global: null,
  decisionLog: loadDecisionLog(),
};

let analyzeSeq = 0;          // Sequence number so only the latest request is applied
let unsubscribeAccount = null;

/* ---------- utils ---------- */

const $ = (sel) => document.querySelector(sel);

function isValidAddress(addr) {
  return typeof addr === 'string' && BASE58_RE.test(addr.trim());
}

function safeRender() {
  try {
    renderAll(state);
  } catch (e) {
    console.error('[tailguard] render failed', e);
  }
}

function loadDecisionLog() {
  try {
    const raw = localStorage.getItem(LS_DECISION_LOG);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, MAX_LOG) : [];
  } catch {
    return [];
  }
}

function saveDecisionLog() {
  try {
    localStorage.setItem(LS_DECISION_LOG, JSON.stringify(state.decisionLog.slice(0, MAX_LOG)));
  } catch { /* ignore quota errors etc. */ }
}

function pushDecision(entry) {
  state.decisionLog = [entry, ...state.decisionLog].slice(0, MAX_LOG);
  saveDecisionLog();
}

// Normalize the resolveMints result to a Map, whether it is a Map or a plain object
function toMap(result) {
  if (result instanceof Map) return result;
  return new Map(Object.entries(result || {}));
}

function normalizeTokenAccounts(accounts) {
  // Sum per mint, drop zero balances
  const byMint = new Map();
  for (const a of accounts || []) {
    const mint = a.mint;
    const amount = Number(a.uiAmount ?? a.amount ?? 0);
    if (!mint || !Number.isFinite(amount) || amount <= 0) continue;
    byMint.set(mint, (byMint.get(mint) || 0) + amount);
  }
  return byMint;
}

/* ---------- Analysis ---------- */

function clearAnalysisResults() {
  Object.assign(state, {
    solBalance: null, holdings: [], priced: [], unpriced: [],
    totalUsd: null, hhi: null, lastUpdated: null, exitHoldingMint: null,
  });
  state.stress.result = null;
}

export async function analyzeAddress(address) {
  const addr = (address || '').trim();
  const seq = ++analyzeSeq;
  clearAnalysisResults();
  state.address = null;
  state.loading = false;
  if (!isValidAddress(addr)) {
    state.error = 'Invalid Solana address (32-44-char base58).';
    showError(state.error);
    safeRender();
    return;
  }

  state.loading = true;
  state.error = null;
  state.address = addr;
  showError(null);
  safeRender();

  try {
    const [balance, tokenAccounts] = await Promise.all([
      getBalance(addr),
      getTokenAccounts(addr),
    ]);
    if (seq !== analyzeSeq) return;

    const solBalance = Number(balance?.sol) || 0;

    const balances = normalizeTokenAccounts(tokenAccounts);
    if (solBalance > 0) balances.set(SOL_MINT, (balances.get(SOL_MINT) || 0) + solBalance);
    const mints = [...balances.keys()];

    // mint → CoinGecko id
    const mapping = toMap(await resolveMints(mints));
    if (seq !== analyzeSeq) return;
    if (balances.has(SOL_MINT) && !mapping.get(SOL_MINT)) mapping.set(SOL_MINT, 'solana');

    const ids = [...new Set(mints.map((m) => mapping.get(m)).filter(Boolean))];
    const markets = await getMarkets(ids);
    if (seq !== analyzeSeq) return;

    const marketById = new Map(markets
      .filter((m) => isUsablePrice(m?.current_price))
      .map((m) => [m.id, m]));
    const fallbackMints = mints.filter((mint) => !marketById.has(mapping.get(mint)));
    const tokenPrices = await getTokenPrices(fallbackMints);
    if (seq !== analyzeSeq) return;

    const priced = [];
    const unpriced = [];

    for (const mint of mints) {
      const amount = balances.get(mint);
      const id = mapping.get(mint);
      const m = id ? marketById.get(id) : null;
      const tp = !m ? (tokenPrices?.[mint] || tokenPrices?.[mint.toLowerCase()]) : null;

      let holding = null;
      if (m) {
        holding = {
          mint, id, amount,
          symbol: (m.symbol || '').toUpperCase(),
          name: m.name,
          image: m.image,
          priceUsd: Number(m.current_price),
          marketCap: m.market_cap ?? null,
          priceChange24h: m.price_change_percentage_24h ?? null,
          volume24h: m.total_volume ?? null,
          ath: m.ath ?? null,
          source: 'markets',
        };
      } else if (isUsablePrice(tp?.usd)) {
        holding = {
          mint, id: id || null, amount,
          symbol: truncateAddr(mint),
          name: null,
          image: null,
          priceUsd: Number(tp.usd),
          marketCap: null,
          priceChange24h: null,
          volume24h: null,
          ath: null,
          source: 'token_price',
        };
      }

      if (holding) {
        priced.push(holding);
      } else {
        unpriced.push({ mint, id: id || null, amount });
      }
    }

    const summaries = applyWeights(priced.map(summarizeHolding))
      .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));

    const concentration = hhi(summaries.map((h) => h.weight || 0));

    // 30-day volatility for the top N holdings (null on failure)
    const top = summaries.slice(0, VOL_TOP_N);
    const vols = await Promise.all(top.map(async (h) => {
      if (!h.id) return null;
      try {
        const chart = await getMarketChart(h.id, VOL_DAYS);
        const series = (chart?.prices || []).map((p) => (Array.isArray(p) ? p[1] : p));
        const v = volatility(series);
        return Number.isFinite(v) ? v : null;
      } catch {
        return null;
      }
    }));
    if (seq !== analyzeSeq) return;
    top.forEach((h, i) => { h.volatility = vols[i]; });
    summaries.slice(VOL_TOP_N).forEach((h) => { h.volatility ??= null; });

    const stressResult = stressPnl(summaries, state.stress.shocks);
    const totalUsd = stressResult.totalBefore;
    Object.assign(state, {
      solBalance,
      priced: summaries,
      unpriced,
      holdings: summaries.slice(0, TOP_HOLDINGS),
      totalUsd,
      hhi: concentration,
      exitHoldingMint: summaries.some((h) => h.mint === state.exitHoldingMint)
        ? state.exitHoldingMint : (summaries[0]?.mint ?? null),
      lastUpdated: Date.now(),
    });
    state.stress.result = stressResult;

    pushDecision({
      ts: state.lastUpdated,
      address: addr,
      totalUsd,
      hhi: concentration,
      priced: summaries.length,
      unpriced: unpriced.length,
      top: summaries[0] ? { symbol: summaries[0].symbol, weight: summaries[0].weight } : null,
    });

    try { localStorage.setItem(LS_LAST_ADDRESS, addr); } catch { /* ignore */ }

    showStatus(`Analysis complete · ${formatUSD(totalUsd)} · Largest holding ${
      summaries[0] ? formatPct(summaries[0].weight) : '-'}`);
  } catch (e) {
    if (seq !== analyzeSeq) return;
    clearAnalysisResults();
    console.error('[tailguard] analyze failed', e);
    state.error = `Analysis failed: ${e?.message || e}`;
    showError(state.error);
  } finally {
    if (seq === analyzeSeq) {
      state.loading = false;
      safeRender();
    }
  }
}

/* ---------- Wallet ---------- */

export async function connectWallet() {
  if (!isWalletAvailable()) {
    showError('No Solana wallet found (e.g. Phantom).');
    return;
  }
  try {
    const addr = await connect();
    const address = typeof addr === 'string' ? addr : addr?.toString?.();
    if (!address) throw new Error('Wallet address not received.');
    state.connected = true;

    if (typeof unsubscribeAccount === 'function') unsubscribeAccount();
    unsubscribeAccount = onAccountChange((next) => {
      const nextAddr = typeof next === 'string' ? next : next?.toString?.();
      if (!nextAddr) {
        state.connected = false;
        showStatus('Wallet disconnected.');
        safeRender();
        return;
      }
      if (nextAddr !== state.address) analyzeAddress(nextAddr);
    });

    const input = $('#address-input');
    if (input) input.value = address;
    await analyzeAddress(address);
  } catch (e) {
    state.connected = false;
    showError(`Wallet connection failed: ${e?.message || e}`);
    safeRender();
  }
}

export async function disconnectWallet() {
  try {
    await disconnect();
  } catch { /* ignore */ }
  if (typeof unsubscribeAccount === 'function') unsubscribeAccount();
  unsubscribeAccount = null;
  state.connected = false;
  showStatus('Wallet disconnected');
  safeRender();
}

export async function verifyOwnership() {
  if (!state.connected) {
    showError('Connect your wallet first.');
    return;
  }
  const address = state.address;
  if (!address || state.lastUpdated === null) {
    showError('Complete a wallet analysis first.');
    return;
  }
  const seq = analyzeSeq;
  try {
    const msg = `TailGuard ownership check\nAddress: ${address}\nNonce: ${crypto.randomUUID()}\nTime: ${new Date().toISOString()}`;
    await signMessage(msg, address);
    if (!state.connected || seq !== analyzeSeq) {
      throw new Error('The analyzed address or wallet connection changed. Try again.');
    }
    showError(null);
    showStatus(`✅ Ownership verified · ${truncateAddr(address)}`);
  } catch (e) {
    showStatus('');
    showError(`Ownership verification failed: ${e?.message || e}`);
  }
}

/* ---------- Stress ---------- */

function bindStressSliders() {
  const sliders = document.querySelectorAll('input[type="range"][data-shock]');
  sliders.forEach((el) => {
    const key = el.dataset.shock;
    if (key in state.stress.shocks) el.value = String(state.stress.shocks[key] * 100);
    el.addEventListener('input', () => {
      const pct = Number(el.value);
      if (!Number.isFinite(pct)) return;
      state.stress.shocks = { ...state.stress.shocks, [key]: pct / 100 };
      state.stress.result = state.priced.length ? stressPnl(state.priced, state.stress.shocks) : null;
      safeRender();
    });
  });
}

/* ---------- Demo / market data ---------- */

async function loadDemoWallets() {
  const select = $('#demo-select');
  try {
    const res = await fetch(DEMO_WALLETS_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = Array.isArray(data) ? data : data?.wallets || [];
    if (select) {
      select.innerHTML = '';
      for (const w of list) {
        const addr = typeof w === 'string' ? w : w.address;
        if (!isValidAddress(addr)) continue;
        const opt = document.createElement('option');
        opt.value = addr;
        opt.textContent = w.label ? `${w.label} (${truncateAddr(addr)})` : truncateAddr(addr);
        select.appendChild(opt);
      }
    }
    return list;
  } catch (e) {
    console.warn('[tailguard] demo wallets load failed', e);
    return [];
  }
}

async function loadMarketContext() {
  const [trending, global] = await Promise.allSettled([getTrending(), getGlobal()]);
  if (trending.status === 'fulfilled') state.trending = trending.value?.coins || trending.value || [];
  if (global.status === 'fulfilled') state.global = global.value?.data || global.value || null;
  safeRender();
}

async function checkCoinGecko() {
  try {
    await ping();
    showStatus('CoinGecko connected');
  } catch {
    showStatus('⚠️ CoinGecko unavailable (using cache)');
  }
}

/* ---------- init ---------- */

function bind(sel, fn) {
  const el = $(sel);
  if (el) el.addEventListener('click', (e) => { e.preventDefault(); fn(); });
}

export async function init() {
  $('#obligation-input')?.addEventListener('input', (e) => {
    const amount = Number(e.currentTarget.value);
    state.obligationUsd = Number.isFinite(amount) && amount > 0 ? amount : null;
    safeRender();
  });
  bind('#btn-connect', connectWallet);
  bind('#btn-disconnect', disconnectWallet);
  bind('#btn-verify', verifyOwnership);
  bind('#btn-analyze', () => analyzeAddress($('#address-input')?.value));
  bind('#btn-demo', () => {
    const addr = $('#demo-select')?.value;
    if (!addr) return showError('No demo wallet available.');
    const input = $('#address-input');
    if (input) input.value = addr;
    analyzeAddress(addr);
  });
  $('#address-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') analyzeAddress(e.currentTarget.value);
  });

  bindStressSliders();
  $('#exit-holding')?.addEventListener('change', (e) => {
    state.exitHoldingMint = e.currentTarget.value;
    safeRender();
  });
  safeRender();

  console.debug('[tailguard] RPC', SOLANA_RPC_URL);
  checkCoinGecko();
  loadMarketContext();
  await loadDemoWallets();

  let last = null;
  try { last = localStorage.getItem(LS_LAST_ADDRESS); } catch { /* ignore */ }
  if (isValidAddress(last)) {
    const input = $('#address-input');
    if (input) input.value = last;
    analyzeAddress(last);
  }
}

window.__tailguard = { state, analyzeAddress };

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
