// js/app.js
import { SOLANA_RPC_URL, TOP_HOLDINGS, DEMO_WALLETS_URL } from './config.js';
import {
  summarizeHolding, applyWeights, hhi, stressPnl,
  marketCapTier, volatility, DEFAULT_SHOCKS,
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
  stress: { shocks: { ...DEFAULT_SHOCKS }, result: null },
  trending: [],
  global: null,
  decisionLog: loadDecisionLog(),
};

let analyzeSeq = 0;          // 최신 요청만 반영하기 위한 시퀀스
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
  } catch { /* quota 등 무시 */ }
}

function pushDecision(entry) {
  state.decisionLog = [entry, ...state.decisionLog].slice(0, MAX_LOG);
  saveDecisionLog();
}

// resolveMints 결과가 Map이든 객체든 Map으로 통일
function toMap(result) {
  if (result instanceof Map) return result;
  return new Map(Object.entries(result || {}));
}

function normalizeTokenAccounts(accounts) {
  // mint별 합산, 0 잔고 제거
  const byMint = new Map();
  for (const a of accounts || []) {
    const mint = a.mint;
    const amount = Number(a.uiAmount ?? a.amount ?? 0);
    if (!mint || !Number.isFinite(amount) || amount <= 0) continue;
    byMint.set(mint, (byMint.get(mint) || 0) + amount);
  }
  return byMint;
}

/* ---------- 분석 ---------- */

export async function analyzeAddress(address) {
  const addr = (address || '').trim();
  if (!isValidAddress(addr)) {
    state.error = '유효하지 않은 Solana 주소입니다 (32~44자 base58).';
    showError(state.error);
    safeRender();
    return;
  }

  const seq = ++analyzeSeq;
  state.loading = true;
  state.error = null;
  state.address = addr;
  showStatus(`${truncateAddr(addr)} 분석 중…`);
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
    const unmappedMints = mints.filter((m) => !mapping.get(m));

    const [markets, tokenPrices] = await Promise.all([
      ids.length ? getMarkets(ids).catch(() => []) : [],
      unmappedMints.length ? getTokenPrices(unmappedMints).catch(() => ({})) : {},
    ]);
    if (seq !== analyzeSeq) return;

    const marketById = new Map((markets || []).map((m) => [m.id, m]));
    const priced = [];
    const unpriced = [];

    for (const mint of mints) {
      const amount = balances.get(mint);
      const id = mapping.get(mint);
      const m = id ? marketById.get(id) : null;
      const tp = !m ? (tokenPrices?.[mint] || tokenPrices?.[mint.toLowerCase()]) : null;

      let holding = null;
      if (m && Number.isFinite(m.current_price)) {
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
      } else if (tp && Number.isFinite(tp.usd)) {
        holding = {
          mint, id: id || null, amount,
          symbol: truncateAddr(mint),
          name: null,
          image: null,
          priceUsd: Number(tp.usd),
          marketCap: tp.usd_market_cap ?? null,
          priceChange24h: tp.usd_24h_change ?? null,
          volume24h: tp.usd_24h_vol ?? null,
          ath: null,
          source: 'token_price',
        };
      }

      if (holding) {
        holding.tier = marketCapTier(holding.marketCap);
        priced.push(holding);
      } else {
        unpriced.push({ mint, id: id || null, amount });
      }
    }

    const summaries = applyWeights(priced.map(summarizeHolding))
      .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));

    const totalUsd = summaries.reduce((s, h) => s + (Number(h.valueUsd) || 0), 0);
    const concentration = hhi(summaries.map((h) => h.weight || 0));

    // 상위 N개 30일 변동성 (실패 시 null)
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

    Object.assign(state, {
      solBalance,
      priced: summaries,
      unpriced,
      holdings: summaries.slice(0, TOP_HOLDINGS),
      totalUsd,
      hhi: concentration,
      lastUpdated: Date.now(),
    });
    state.stress.result = stressPnl(state.priced, state.stress.shocks);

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

    showStatus(`분석 완료 · ${formatUSD(totalUsd)} · 최대 비중 ${
      summaries[0] ? formatPct(summaries[0].weight) : '-'}`);
  } catch (e) {
    if (seq !== analyzeSeq) return;
    console.error('[tailguard] analyze failed', e);
    state.error = `분석 실패: ${e?.message || e}`;
    showError(state.error);
  } finally {
    if (seq === analyzeSeq) {
      state.loading = false;
      safeRender();
    }
  }
}

/* ---------- 지갑 ---------- */

export async function connectWallet() {
  if (!isWalletAvailable()) {
    showError('Solana 지갑(Phantom 등)을 찾을 수 없습니다.');
    return;
  }
  try {
    const addr = await connect();
    const address = typeof addr === 'string' ? addr : addr?.toString?.();
    if (!address) throw new Error('지갑 주소를 받지 못했습니다.');
    state.connected = true;

    if (typeof unsubscribeAccount === 'function') unsubscribeAccount();
    unsubscribeAccount = onAccountChange((next) => {
      const nextAddr = typeof next === 'string' ? next : next?.toString?.();
      if (!nextAddr) {
        state.connected = false;
        showStatus('지갑 연결이 해제되었습니다.');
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
    showError(`지갑 연결 실패: ${e?.message || e}`);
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
  showStatus('지갑 연결 해제됨');
  safeRender();
}

export async function verifyOwnership() {
  if (!state.connected || !state.address) {
    showError('먼저 지갑을 연결하세요.');
    return;
  }
  const msg = `TailGuard ownership check\nAddress: ${state.address}\nNonce: ${crypto.randomUUID?.() || Math.random().toString(36).slice(2)}\nTime: ${new Date().toISOString()}`;
  try {
    const sig = await signMessage(msg);
    if (!sig) throw new Error('서명이 반환되지 않았습니다.');
    showStatus(`✅ 소유권 확인됨 · ${truncateAddr(state.address)}`);
  } catch (e) {
    showError(`서명 실패: ${e?.message || e}`);
  }
}

/* ---------- 스트레스 ---------- */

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

/* ---------- 데모 / 시장 데이터 ---------- */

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
    showStatus('CoinGecko 연결 정상');
  } catch {
    showStatus('⚠️ CoinGecko 응답 없음 (캐시 사용)');
  }
}

/* ---------- init ---------- */

function bind(sel, fn) {
  const el = $(sel);
  if (el) el.addEventListener('click', (e) => { e.preventDefault(); fn(); });
}

export async function init() {
  bind('#btn-connect', connectWallet);
  bind('#btn-disconnect', disconnectWallet);
  bind('#btn-verify', verifyOwnership);
  bind('#btn-analyze', () => analyzeAddress($('#address-input')?.value));
  bind('#btn-demo', () => {
    const addr = $('#demo-select')?.value;
    if (!addr) return showError('데모 지갑이 없습니다.');
    const input = $('#address-input');
    if (input) input.value = addr;
    analyzeAddress(addr);
  });
  $('#address-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') analyzeAddress(e.currentTarget.value);
  });

  bindStressSliders();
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
