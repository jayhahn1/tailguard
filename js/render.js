import {
  formatUSD, formatPct, formatNum, formatCompact, formatDays, truncateAddr, timeAgo,
} from './format.js';
import { stressPnl, THRESHOLDS, DEFAULT_SHOCKS } from './risk.js';

const BADGE_TEXT = { green: 'Safe', amber: 'Caution', red: 'Risky', unknown: 'Unknown' };
const BADGE_LABEL = { concentration: 'Concentration', liquidity: 'Liquidity', drawdown: 'Drawdown' };
const ERROR_HIDE_MS = 8000;

let errorTimer = null;
let lastErrorShown = null;

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);

function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const safe = (fn, v, fallback = '—') => {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return fallback;
  try { return escapeHtml(fn(v)); } catch { return fallback; }
};

// For magnitude values: no '+' on positive numbers (weight, drawdown)
const formatPctUnsigned = (v) => formatPct(v, { signed: false });

function badge(level, title = '') {
  const cls = BADGE_TEXT[level] ? level : 'unknown';
  const t = title ? ` title="${escapeHtml(title)}"` : '';
  return `<span class="badge ${cls}"${t}>${BADGE_TEXT[cls]}</span>`;
}

function hhiLevel(h) {
  if (!isNum(h)) return 'unknown';
  const t = THRESHOLDS?.hhi ?? THRESHOLDS?.HHI ?? {};
  const amber = t.amber ?? t.warn ?? 0.15;
  const red = t.red ?? t.danger ?? 0.25;
  if (h >= red) return 'red';
  if (h >= amber) return 'amber';
  return 'green';
}

const fmtHhi = (h) => (isNum(h) ? h.toFixed(3) : '—');

function setHtml(id, html) {
  const el = $(id);
  if (el) el.innerHTML = html;
  return el;
}

// ---------- public ----------
export function showStatus(msg) {
  const el = $('status');
  if (!el) return;
  el.textContent = msg ?? '';
  el.hidden = !msg;
}

export function showError(msg) {
  const el = $('error');
  if (!el) return;
  clearTimeout(errorTimer);
  el.textContent = msg ?? '';
  el.hidden = !msg;
  lastErrorShown = msg || null;
  if (msg) {
    errorTimer = setTimeout(() => {
      el.hidden = true;
      el.textContent = '';
    }, ERROR_HIDE_MS);
  }
}

export function renderAll(state = {}) {
  const s = state || {};

  if (s.loading) showStatus('Analyzing…');
  else showStatus('');

  // Prevent the timer from being reset repeatedly when re-rendering with the same error
  if (s.error && s.error !== lastErrorShown) showError(String(s.error));
  if (!s.error) lastErrorShown = null;

  const sections = [
    renderCgStatus, renderSummary, renderHoldings, renderUnpriced, renderRiskSummary,
    renderStress, renderTrending, renderGlobal, renderDecisionLog, renderLastUpdated,
  ];
  for (const fn of sections) {
    try { fn(s); } catch (e) { console.warn(`[render] ${fn.name} failed`, e); }
  }
}

// ---------- sections ----------
function renderCgStatus(s) {
  const el = $('cg-status');
  if (!el) return;
  const hasData = (s.priced?.length ?? 0) > 0 || (s.trending?.length ?? 0) > 0 || !!s.global?.data;
  let level, text;
  if (s.loading) { level = 'unknown'; text = 'CoinGecko: checking…'; }
  else if (hasData) { level = 'green'; text = 'CoinGecko: connected'; }
  else if (s.error) { level = 'red'; text = 'CoinGecko: connection failed'; }
  else { level = 'unknown'; text = 'CoinGecko: waiting'; }
  el.className = `badge ${level}`;
  el.textContent = text;
}

function renderSummary(s) {
  const el = $('summary');
  if (!el) return;
  const holdings = s.holdings ?? [];
  const unpricedCount = s.unpriced?.length ?? 0;

  el.innerHTML = `
    <div class="summary-grid">
      <div class="stat"><span class="label">Total value</span><span class="value">${safe(formatUSD, s.totalUsd)}</span></div>
      <div class="stat"><span class="label">SOL balance</span><span class="value">${safe(formatNum, s.solBalance)} SOL</span></div>
      <div class="stat"><span class="label">Holdings</span><span class="value">${holdings.length}</span></div>
      <div class="stat"><span class="label">Unpriced</span><span class="value">${unpricedCount}</span></div>
      <div class="stat"><span class="label">HHI</span><span class="value">${fmtHhi(s.hhi)} ${badge(hhiLevel(s.hhi), 'Concentration (HHI)')}</span></div>
    </div>
    <div class="summary-addr"><span class="label">Address</span> <code class="addr"></code></div>
  `;
  // User input (address) is set via textContent
  const addrEl = el.querySelector('.addr');
  if (addrEl) {
    addrEl.textContent = s.address ? truncateAddr(s.address) : '—';
    if (s.address) addrEl.title = s.address;
  }
}

function renderHoldings(s) {
  const tbody = $('holdings-body');
  if (!tbody) return;
  const holdings = s.holdings ?? [];

  if (!holdings.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty">${s.loading ? 'Loading…' : 'No holdings.'}</td></tr>`;
    return;
  }

  tbody.innerHTML = holdings.map((h) => {
    const unpriced = h.valueUsd === null || h.valueUsd === undefined;
    const b = h.badges ?? {};
    const badges = ['concentration', 'liquidity', 'drawdown']
      .map((k) => badge(b[k], BADGE_LABEL[k]))
      .join(' ');
    const chg = h.priceChange24h;
    const chgCls = isNum(chg) ? (chg >= 0 ? 'up' : 'down') : '';

    return `<tr${unpriced ? ' class="unpriced"' : ''}>
      <td class="sym" title="${escapeHtml(h.mint)}">${escapeHtml(h.symbol || truncateAddr(h.mint ?? ''))}</td>
      <td class="num">${safe(formatNum, h.amount)}</td>
      <td class="num">${unpriced ? '—' : safe(formatUSD, h.priceUsd)}</td>
      <td class="num">${unpriced ? '<span class="badge unknown">Unpriced</span>' : safe(formatUSD, h.valueUsd)}</td>
      <td class="num">${unpriced ? '—' : safe(formatPctUnsigned, h.weight)}</td>
      <td class="num ${chgCls}">${safe(formatPct, chg)}</td>
      <td>${escapeHtml(h.tier ?? '—')}</td>
      <td class="num">${safe(formatDays, h.daysToExit)}</td>
      <td class="num">${safe(formatPctUnsigned, h.drawdown)}</td>
      <td class="badges">${badges}</td>
    </tr>`;
  }).join('');
}

function renderUnpriced(s) {
  const section = $('unpriced-section');
  const body = $('unpriced-body');
  const list = s.unpriced ?? [];

  if (section) section.hidden = list.length === 0;
  if (!body) return;
  if (!list.length) { body.innerHTML = ''; return; }

  const rows = list.map((t) => `<tr>
      <td class="sym">${escapeHtml(t.symbol || '?')}</td>
      <td><code title="${escapeHtml(t.mint)}">${escapeHtml(truncateAddr(t.mint ?? ''))}</code></td>
      <td class="num">${safe(formatNum, t.amount)}</td>
      <td class="note">No price found — excluded from valuation</td>
    </tr>`).join('');

  // Rows if tbody, otherwise a list
  if (body.tagName === 'TBODY') body.innerHTML = rows;
  else {
    body.innerHTML = `<ul>${list.map((t) => `<li><strong>${escapeHtml(t.symbol || '?')}</strong>
      <code title="${escapeHtml(t.mint)}">${escapeHtml(truncateAddr(t.mint ?? ''))}</code>
      · ${safe(formatNum, t.amount)} — No price found — excluded from valuation</li>`).join('')}</ul>`;
  }
}

function renderRiskSummary(s) {
  const el = $('risk-summary');
  if (!el) return;
  const priced = (s.holdings ?? []).filter((h) => isNum(h.valueUsd));

  const top = priced.reduce((a, h) => (isNum(h.weight) && (!a || h.weight > a.weight) ? h : a), null);
  const riskiest = priced
    .filter((h) => h.badges?.liquidity === 'red')
    .reduce((a, h) => (!a || h.valueUsd > a.valueUsd ? h : a), null);

  let riskLine;
  if (riskiest) {
    const reasons = [];
    if (isNum(riskiest.daysToExit)) reasons.push(`Takes ${formatDays(riskiest.daysToExit)} to exit`);
    if (isNum(riskiest.volume24h)) reasons.push(`24h volume ${formatCompact(riskiest.volume24h)}`);
    if (isNum(riskiest.weight)) reasons.push(`Weight ${formatPct(riskiest.weight, { signed: false })}`);
    const reason = reasons.length ? `Insufficient liquidity: ${reasons.join(', ')}` : 'Insufficient liquidity';
    riskLine = `<strong>${escapeHtml(riskiest.symbol)}</strong> (${safe(formatUSD, riskiest.valueUsd)}) ${badge('red', 'Liquidity')}
      <div class="reason">${escapeHtml(reason)}</div>`;
  } else {
    riskLine = priced.length ? 'No liquidity-risk (red) tokens' : '—';
  }

  el.innerHTML = `
    <ul class="risk-list">
      <li><span class="label">HHI</span> ${fmtHhi(s.hhi)} ${badge(hhiLevel(s.hhi), 'Concentration (HHI)')}</li>
      <li><span class="label">Largest holding</span> ${top ? `${escapeHtml(top.symbol)} ${safe(formatPctUnsigned, top.weight)} ${badge(top.badges?.concentration, 'Concentration')}` : '—'}</li>
      <li><span class="label">Unpriced</span> ${s.unpriced?.length ?? 0}</li>
      <li><span class="label">Riskiest token</span> ${riskLine}</li>
    </ul>`;
}

function renderStress(s) {
  const el = $('stress-result');
  if (!el) return;
  const holdings = (s.holdings ?? []).filter((h) => isNum(h.valueUsd));
  if (!holdings.length) { el.innerHTML = '<p class="empty">No holdings to evaluate.</p>'; return; }

  const shocks = s.stress && s.stress.shocks && Object.keys(s.stress.shocks).length ? s.stress.shocks : DEFAULT_SHOCKS;
  let r;
  try { r = stressPnl(holdings, shocks); } catch (e) {
    console.warn('[render] stressPnl failed', e);
    el.innerHTML = '<p class="empty">Stress test calculation failed</p>';
    return;
  }
  r = r ?? {};
  const before = r.before ?? r.totalBefore ?? r.base ?? s.totalUsd ?? 0;
  const after = r.after ?? r.totalAfter ?? r.stressed ?? before;
  const pnl = r.pnl ?? (after - before);
  const pnlPct = r.pnlPct ?? (before ? pnl / before : 0);
  const level = pnl < 0 ? 'red' : 'green';

  el.innerHTML = `
    <div class="stress-grid">
      <div class="stat"><span class="label">Before shock</span><span class="value">${safe(formatUSD, before)}</span></div>
      <div class="stat"><span class="label">After shock</span><span class="value">${safe(formatUSD, after)}</span></div>
      <div class="stat ${level}"><span class="label">P&L</span>
        <span class="value">${safe(formatUSD, pnl)} (${safe(formatPct, pnlPct)})</span></div>
    </div>`;
}

function renderTrending(s) {
  const el = $('trending');
  if (!el) return;
  const list = s.trending ?? [];
  if (!list.length) { el.innerHTML = '<li class="empty">No trending data</li>'; return; }

  const held = new Set((s.holdings ?? []).map((h) => String(h.symbol ?? '').toUpperCase()).filter(Boolean));
  const items = list.map((t) => {
    const c = t?.item ?? t ?? {};
    const sym = String(c.symbol ?? '').toUpperCase();
    const hype = sym && held.has(sym);
    return `<li${hype ? ' class="hype"' : ''}>
      <span class="name">${escapeHtml(c.name ?? '?')}</span>
      <span class="sym">${escapeHtml(sym)}</span>
      ${hype ? '<span class="badge amber" title="Held token is trending">Hype exposure</span>' : ''}
    </li>`;
  }).join('');

  el.innerHTML = el.tagName === 'UL' || el.tagName === 'OL' ? items : `<ul>${items}</ul>`;
}

function renderGlobal(s) {
  const el = $('global-banner');
  if (!el) return;
  const d = s.global?.data;
  if (!d) { el.hidden = true; el.innerHTML = ''; return; }

  const mcap = d.total_market_cap?.usd;
  const btcDom = d.market_cap_percentage?.btc;
  const chg = d.market_cap_change_percentage_24h_usd;
  el.hidden = false;
  el.innerHTML = `
    <span>Total market cap <strong>$${safe(formatCompact, mcap)}</strong></span>
    ${isNum(chg) ? `<span class="${chg >= 0 ? 'up' : 'down'}">(24h ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)</span>` : ''}
    <span>· BTC dominance <strong>${isNum(btcDom) ? `${btcDom.toFixed(1)}%` : '—'}</strong></span>`;
}

function renderDecisionLog(s) {
  const el = $('decision-log');
  if (!el) return;
  const log = [...(s.decisionLog ?? [])];
  if (!log.length) { el.innerHTML = '<li class="empty">No records</li>'; return; }

  const tsOf = (e) => e?.ts ?? e?.timestamp ?? e?.time ?? 0;
  log.sort((a, b) => tsOf(b) - tsOf(a));

  el.innerHTML = log.map((e) => {
    const h = e?.hhi;
    return `<li>
      <span class="when">${safe(timeAgo, tsOf(e))}</span>
      <code title="${escapeHtml(e?.address)}">${escapeHtml(truncateAddr(e?.address ?? ''))}</code>
      <span class="val">${safe(formatUSD, e?.totalUsd)}</span>
      <span class="hhi">HHI ${fmtHhi(h)} ${badge(hhiLevel(h))}</span>
    </li>`;
  }).join('');
}

function renderLastUpdated(s) {
  const el = $('last-updated');
  if (!el) return;
  if (!s.lastUpdated) { el.textContent = ''; return; }
  el.textContent = `Last updated: ${timeAgo(s.lastUpdated)}`;
  try { el.title = new Date(s.lastUpdated).toLocaleString(); } catch { /* noop */ }
}
