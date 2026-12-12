import {
  formatUSD, formatPct, formatNum, formatCompact, formatDays, truncateAddr, timeAgo,
} from './format.js';
import { daysToExit, obligationCoverage, THRESHOLDS } from './risk.js';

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
const exitDaysFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 });
const formatExitEstimate = (days) => isNum(days) ? `${exitDaysFormat.format(days)} d` : 'Unavailable';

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
    renderCgStatus, renderSummary, renderHoldings, renderExitScenario, renderUnpriced, renderRiskSummary,
    renderStress, renderObligation, renderTrending, renderGlobal, renderDecisionLog, renderLastUpdated,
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
  const pricedCount = s.priced?.length ?? 0;
  const unpricedCount = s.unpriced?.length ?? 0;

  el.innerHTML = `
    <div class="summary-grid">
      <div class="stat"><span class="label">Total value</span><span class="value">${safe(formatUSD, s.totalUsd)}</span></div>
      <div class="stat"><span class="label">SOL balance</span><span class="value">${safe(formatNum, s.solBalance)}${isNum(s.solBalance) ? ' SOL' : ''}</span></div>
      <div class="stat"><span class="label">Priced holdings</span><span class="value">${pricedCount}${unpricedCount ? ` of ${pricedCount + unpricedCount}` : ''}</span></div>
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
  const heading = $('holdings-heading');
  if (heading) {
    heading.textContent = (s.priced?.length ?? 0) > holdings.length
      ? `Top ${holdings.length} by value` : 'Holdings';
  }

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
      <td class="num">${safe(formatDays, h.daysToExit, 'Unavailable')}</td>
      <td class="num">${safe(formatPctUnsigned, h.drawdown)}</td>
      <td class="badges">${badges}</td>
    </tr>`;
  }).join('');
}

function renderExitScenario(s) {
  const el = $('exit-scenario');
  if (!el) return;
  const holdings = (s.priced ?? []).filter((h) => isNum(h.valueUsd));
  el.hidden = holdings.length === 0;
  if (el.hidden) {
    $('exit-holding').innerHTML = '';
    $('exit-estimates').textContent = '';
    return;
  }

  const select = $('exit-holding');
  const selected = holdings.find((h) => h.mint === s.exitHoldingMint) ?? holdings[0];
  select.innerHTML = holdings.map((h) => {
    const label = h.symbol || truncateAddr(h.mint);
    return `<option value="${escapeHtml(h.mint)}">${escapeHtml(label)}</option>`;
  }).join('');
  select.value = selected.mint;

  const current = formatExitEstimate(selected.daysToExit);
  const halfVolume = isNum(selected.volume24h) ? selected.volume24h / 2 : null;
  const reduced = formatExitEstimate(daysToExit(selected.valueUsd, halfVolume));
  $('exit-estimates').textContent = `Current reported volume: ${current} · 50% lower volume: ${reduced}`;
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
  const priced = s.priced ?? [];
  const unknownLiquidity = priced.filter((h) => !isNum(h.daysToExit)).length;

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
    riskLine = priced.length > unknownLiquidity ? 'No red flags among estimated holdings' : '—';
  }

  el.innerHTML = `
    <ul class="risk-list">
      <li><span class="label">HHI</span> ${fmtHhi(s.hhi)} ${badge(hhiLevel(s.hhi), 'Concentration (HHI)')}</li>
      <li><span class="label">Largest holding</span> ${top ? `${escapeHtml(top.symbol)} ${safe(formatPctUnsigned, top.weight)} ${badge(top.badges?.concentration, 'Concentration')}` : '—'}</li>
      <li><span class="label">Unpriced</span> ${s.unpriced?.length ?? 0}</li>
      <li><span class="label">Priced holdings without a liquidity estimate</span> ${unknownLiquidity}</li>
      <li><span class="label">Largest holding flagged for liquidity risk</span> ${riskLine}</li>
    </ul>`;
}

function renderStress(s) {
  const el = $('stress-result');
  if (!el) return;
  const result = s.stress?.result;
  if (!result?.contributions.length) { el.innerHTML = '<p class="empty">No holdings to evaluate.</p>'; return; }

  const { totalBefore, totalAfter, pnl, pnlPct, contributions } = result;
  const ranked = [...contributions].sort((a, b) => b.lossUsd - a.lossUsd);
  const unsoldRanked = contributions
    .filter((h) => isNum(h.unsold7dUsd) && h.unsold7dUsd > 0)
    .sort((a, b) => b.unsold7dUsd - a.unsold7dUsd);
  const unsoldTop = unsoldRanked.slice(0, 3);
  const unsoldOther = unsoldRanked.slice(3).reduce((sum, h) => sum + h.unsold7dUsd, 0);
  const cashHeadline = result.cash7dAvailable ? safe(formatUSD, result.cash7dUsd) : 'Unavailable';
  const top = ranked.slice(0, 3);
  const other = ranked.slice(3);
  const otherValue = other.reduce((sum, h) => sum + h.valueUsd, 0);
  const otherLoss = other.reduce((sum, h) => sum + h.lossUsd, 0);
  const otherShock = otherValue > 0 ? -otherLoss / otherValue : 0;
  const otherMissingCap = other.filter((h) => h.missingMarketCap).length;
  const level = pnl < 0 ? 'red' : 'green';

  el.innerHTML = `
    <div class="stress-grid">
      <div class="stat"><span class="label">Before shock</span><span class="value">${safe(formatUSD, totalBefore)}</span></div>
      <div class="stat"><span class="label">After shock</span><span class="value">${safe(formatUSD, totalAfter)}</span></div>
      <div class="stat ${level}"><span class="label">P&L</span>
        <span class="value">${safe(formatUSD, pnl)} (${safe(formatPct, pnlPct)})</span></div>
    </div>
    <div class="table-wrap">
      <table aria-label="Stress loss attribution" aria-describedby="attribution-rounding">
        <thead><tr><th>Holding</th><th class="num">Applied shock</th><th class="num">Dollar loss</th></tr></thead>
        <tbody>
          ${top.map((h) => `<tr>
            <td>${escapeHtml(h.symbol || '?')}${h.missingMarketCap ? ' (Market cap unavailable)' : ''}</td>
            <td class="num">${formatPct(h.shock)}</td>
            <td class="num">${formatUSD(h.lossUsd)}</td>
          </tr>`).join('')}
          <tr>
            <td>Other holdings${otherMissingCap ? ` (${otherMissingCap} with market cap unavailable, 0% fallback)` : ''}</td>
            <td class="num">${formatPct(otherShock)}${other.length ? ' (value-weighted)' : ''}</td>
            <td class="num">${formatUSD(otherLoss)}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="note" id="attribution-rounding">Displayed amounts are rounded independently, so rows may differ from the total.</p>
    <h3>7-day stressed cash-raising estimate</h3>
    <p class="note">Same price shocks, with reported trading volume halved: how much cash could this wallet raise in 7 days, selling up to 10% of stressed daily volume per day?</p>
    <div class="stress-grid">
      <div class="stat"><span class="label">Estimated cash in 7 days (holdings with volume data)</span><span class="value">${cashHeadline}</span></div>
      <div class="stat"><span class="label">Still to sell after 7 days</span><span class="value">${safe(formatUSD, result.unsold7dUsd)}</span></div>
      <div class="stat"><span class="label">Volume unknown</span><span class="value">${safe(formatUSD, result.volumeUnknownUsd)}</span></div>
    </div>
    ${unsoldTop.length ? `<div class="table-wrap">
      <table aria-label="Largest amounts still to sell after 7 days">
        <thead><tr><th>Holding</th><th class="num">Stressed value</th><th class="num">Cash in 7 days</th><th class="num">Still to sell</th></tr></thead>
        <tbody>
          ${unsoldTop.map((h) => `<tr>
            <td>${escapeHtml(h.symbol || '?')}</td>
            <td class="num">${formatUSD(h.stressedValueUsd)}</td>
            <td class="num">${formatUSD(h.cash7dUsd)}</td>
            <td class="num">${formatUSD(h.unsold7dUsd)}</td>
          </tr>`).join('')}
          ${unsoldOther > 0 ? `<tr><td>Other holdings</td><td class="num">—</td><td class="num">—</td><td class="num">${formatUSD(unsoldOther)}</td></tr>` : ''}
        </tbody>
      </table>
    </div>` : ''}
    <p class="note">Cash + still to sell + volume unknown = after-shock value. Sales are modeled concurrently at the stressed price using CoinGecko reported aggregate volume — a scenario estimate, not an executable quote. Holdings with missing volume are shown as volume unknown, never as cash or as illiquid.${result.invalidCount ? ` ${result.invalidCount} invalid holding(s) excluded.` : ''}</p>`;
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

function renderObligation(s) {
  const result = s.stress?.result;
  if (!result) {
    return setHtml('obligation-result', '<p class="note">Analyze a wallet to test a hypothetical 7-day payment.</p>');
  }
  if (!result.contributions?.length) {
    const n = s.unpriced?.length ?? 0;
    return setHtml('obligation-result',
      `<p class="note">No priced holdings to test${n ? ` (${n} unpriced token(s) excluded)` : ''}.</p>`);
  }
  const r = obligationCoverage(result, s.obligationUsd);
  if (!r.valid) {
    return setHtml('obligation-result', '<p class="note">Enter a payment amount of at least $0.01 to see coverage.</p>');
  }

  const value = formatUSD(r.stressedValueUsd);
  const cash = formatUSD(r.cash7dUsd);
  const unknown = formatUSD(r.volumeUnknownUsd);
  const gap = formatUSD(r.shortfallEvenWithUnknownUsd);
  const excluded = s.unpriced?.length ? ` (${s.unpriced.length} unpriced token(s) excluded)` : '';
  const headline = r.shortfallUsd ? `Estimated shortfall ${formatUSD(r.shortfallUsd)}`
    : r.surplusUsd ? `Estimated surplus ${formatUSD(r.surplusUsd)}` : 'Estimated cash covers the payment exactly';
  const coverageLine = r.coverageRatio > 1
    ? `Estimated 7-day cash is ${r.coverageRatio.toFixed(2)}× the payment under the current stress assumptions.`
    : `${formatPct(r.coverageRatio, { signed: false, decimals: 1 })} of the payment could be covered under the current stress assumptions.`;
  const unknownTail = r.volumeUnknownUsd > 0
    ? ` Even if all volume-unknown holdings were fully sold, ${gap} would remain uncovered.` : '';
  const conclusions = {
    covered: 'Estimated 7-day cash capacity covers this hypothetical payment under the current stress assumptions.',
    'unknown-volume': `Coverage depends on unknown liquidity: the ${formatUSD(r.shortfallUsd)} shortfall could be closed only if holdings with unknown reported volume (${unknown}) can actually be sold.`,
    'liquidity-shortfall': `This is a liquidity problem, not a valuation problem: stressed priced holdings are worth ${value} — enough to cover the payment on paper — but estimated 7-day cash capacity is only ${cash}.${unknownTail}`,
    'valuation-shortfall': `This is a valuation problem: stressed priced holdings (${value}) are worth less than the payment, before liquidity is even considered.${unknownTail}`,
  };
  const verifyList = r.outcome === 'unknown-volume' && r.unknownHoldings.length
    ? `<p>Verify liquidity for: ${r.unknownHoldings
        .map(h => `${escapeHtml(h.symbol || '?')} (${formatUSD(h.volumeUnknownUsd)} volume unknown)`)
        .join(', ')}.</p>`
    : '';
  const showConstrained = r.outcome !== 'covered' && r.constrained.length;

  setHtml('obligation-result', `
    <p><strong class="${r.shortfallUsd ? 'neg' : 'pos'}">${headline}</strong></p>
    <p>${coverageLine}</p>
    <div class="coverage-bar" role="img" aria-label="${formatPct(r.coverageRatio, { signed: false, decimals: 1 })} covered"><div class="coverage-fill ${r.shortfallUsd ? 'shortfall' : 'covered'}" style="width: ${Math.min(100, r.coverageRatio * 100)}%"></div></div>
    <div class="row">
      <span>Stressed priced value ${value}</span>
      <span>Estimated 7-day cash ${cash}</span>
      <span>Volume unknown ${unknown}</span>
    </div>
    <p>${conclusions[r.outcome]}</p>
    ${verifyList}
    ${showConstrained ? `<div class="table-wrap">
      <table>
        <caption>Largest constrained holdings (not sellable within 7 days under full-liquidation stress)</caption>
        <thead><tr><th scope="col">Holding</th><th scope="col" class="num">Stressed value</th><th scope="col" class="num">Cash in 7 days</th><th scope="col" class="num">Still to sell</th></tr></thead>
        <tbody>${r.constrained.map(h => `<tr>
          <td>${escapeHtml(h.symbol || '?')}</td>
          <td class="num">${formatUSD(h.stressedValueUsd)}</td>
          <td class="num">${formatUSD(h.cash7dUsd)}</td>
          <td class="num">${formatUSD(h.constrainedUsd)}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>` : ''}
    <p class="note">Priced holdings only${excluded}. Hypothetical payment — not a claim this wallet owes anything. Based on CoinGecko reported volume (aggregate reported volume, not guaranteed on-chain exit liquidity); execution and settlement are not guaranteed.</p>`);
}
