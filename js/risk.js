// TailGuard — risk metrics (pure functions, no dependencies)

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const nums = (arr) => (Array.isArray(arr) ? arr.filter(isNum) : []);

// Default thresholds (lower is better)
export const THRESHOLDS = {
  concentration: { green: 0.15, amber: 0.25 }, // HHI
  liquidity: { green: 1, amber: 7 },           // days to exit
  drawdown: { green: 0.5, amber: 0.8 },        // drawdown from ATH
  weight: { green: 0.2, amber: 0.4 },          // single-token weight
};

export const DEFAULT_SHOCKS = { Large: -0.1, Mid: -0.2, Small: -0.4, 'Long-tail': -0.6 };

export function hhi(weights) {
  return nums(weights).reduce((s, w) => s + w * w, 0);
}

export function maxWeight(weights) {
  const w = nums(weights);
  return w.length ? Math.max(...w) : 0;
}

// Assumes you can sell 10% of daily volume per day
export function daysToExit(holdingUsd, volume24h) {
  if (!isNum(holdingUsd)) return null;
  if (!isNum(volume24h) || volume24h <= 0) return null;
  if (holdingUsd <= 0) return 0;
  return holdingUsd / (volume24h * 0.1);
}

// Clamped at 0 when price > ATH (stale ATH data)
export function drawdownFromAth(price, ath) {
  if (!isNum(ath) || ath <= 0 || !isNum(price)) return null;
  return Math.max(0, (ath - price) / ath);
}

export function marketCapTier(marketCap) {
  if (!isNum(marketCap) || marketCap <= 0) return 'Unknown';
  if (marketCap >= 1e9) return 'Large';
  if (marketCap >= 1e8) return 'Mid';
  if (marketCap >= 1e7) return 'Small';
  return 'Long-tail';
}

// Skips pairs with invalid or non-positive previous price
export function dailyReturns(prices) {
  if (!Array.isArray(prices)) return [];
  const out = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1];
    const cur = prices[i];
    if (isNum(prev) && isNum(cur) && prev > 0) out.push(cur / prev - 1);
  }
  return out;
}

// Daily sample std dev (not annualized). Needs at least 2 returns to avoid NaN.
export function volatility(prices) {
  if (!Array.isArray(prices) || prices.length < 2) return null;
  const r = dailyReturns(prices);
  if (r.length < 2) return null;
  const mean = r.reduce((s, x) => s + x, 0) / r.length;
  const variance = r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(variance);
}

// 7-day stressed cash-raising scenario: price shocks above + reported volume halved,
// selling up to 10% of stressed daily volume per day for 7 days.
// Capacity = 7 * 0.10 * 0.50 * volume24h = 0.35 * volume24h (reported USD volume;
// the price shock is NOT applied to volume again).
export const CASH_HORIZON_DAYS = 7;
export const CASH_PARTICIPATION = 0.1;
export const CASH_VOLUME_SHOCK = 0.5; // volume halves

// Splits a stressed holding value into cash raisable in 7 days, modeled unsold
// remainder, and volume-unknown value. Missing/non-positive volume with a positive
// stressed value is unknown (never counted as cash or as illiquid).
export function stressedCash7d(stressedValueUsd, volume24h) {
  if (!isNum(stressedValueUsd) || stressedValueUsd <= 0) {
    return { cash7dUsd: 0, unsold7dUsd: 0, volumeUnknownUsd: 0 };
  }
  if (!isNum(volume24h) || volume24h <= 0) {
    return { cash7dUsd: null, unsold7dUsd: null, volumeUnknownUsd: stressedValueUsd };
  }
  const capacity = CASH_HORIZON_DAYS * CASH_PARTICIPATION * CASH_VOLUME_SHOCK * volume24h;
  const cash = Math.min(stressedValueUsd, capacity);
  return { cash7dUsd: cash, unsold7dUsd: stressedValueUsd - cash, volumeUnknownUsd: 0 };
}

export function stressPnl(holdings, shocks = DEFAULT_SHOCKS) {
  let totalBefore = 0;
  let lossUsd = 0;
  let cash7dUsd = 0;
  let unsold7dUsd = 0;
  let volumeUnknownUsd = 0;
  let invalidCount = 0;
  const contributions = [];
  for (const h of Array.isArray(holdings) ? holdings : []) {
    if (!h || !isNum(h.valueUsd)) continue; // unpriced: excluded, listed separately
    if (h.valueUsd < 0) { invalidCount++; continue; } // invalid position: excluded + flagged
    const missingMarketCap = h.tier === 'Unknown';
    const shock = !missingMarketCap && isNum(shocks?.[h.tier]) ? shocks[h.tier] : 0;
    const loss = -h.valueUsd * shock;
    const stressedValueUsd = h.valueUsd - loss;
    const cash = stressedCash7d(stressedValueUsd, h.volume24h);
    totalBefore += h.valueUsd;
    lossUsd += loss;
    cash7dUsd += cash.cash7dUsd ?? 0;
    unsold7dUsd += cash.unsold7dUsd ?? 0;
    volumeUnknownUsd += cash.volumeUnknownUsd;
    contributions.push({
      symbol: h.symbol, mint: h.mint ?? null, valueUsd: h.valueUsd, shock, lossUsd: loss,
      missingMarketCap, volume24h: isNum(h.volume24h) ? h.volume24h : null,
      stressedValueUsd, ...cash,
    });
  }
  const pnl = lossUsd === 0 ? 0 : -lossUsd;
  const totalAfter = totalBefore + pnl;
  return {
    totalBefore, totalAfter, pnl,
    pnlPct: totalBefore > 0 ? pnl / totalBefore : 0,
    contributions,
    // Reconciles: cash7dUsd + unsold7dUsd + volumeUnknownUsd === totalAfter.
    cash7dUsd, unsold7dUsd, volumeUnknownUsd, invalidCount,
    // Headline is Unavailable when every positive stressed dollar lacks volume data.
    cash7dAvailable: totalAfter <= 0 || volumeUnknownUsd < totalAfter,
  };
}

// Lower metric = safer. Infinity → red.
export function riskBadge(metric, thresholds) {
  if (metric === null || metric === undefined || Number.isNaN(metric)) return 'unknown';
  if (!thresholds) return 'unknown';
  if (metric < thresholds.green) return 'green';
  if (metric < thresholds.amber) return 'amber';
  return 'red';
}

export const concentrationBadge = (h) => riskBadge(h, THRESHOLDS.concentration);
export const liquidityBadge = (days) => riskBadge(days, THRESHOLDS.liquidity);
export const drawdownBadge = (dd) => riskBadge(dd, THRESHOLDS.drawdown);

// h.amount is the UI amount (already decimals-adjusted)
export function summarizeHolding(h = {}) {
  const base = { ...h, symbol: h.symbol ?? null, mint: h.mint ?? null, weight: null };

  if (!isNum(h.priceUsd)) {
    return {
      ...base,
      valueUsd: null,
      tier: 'Unpriced',
      daysToExit: null,
      drawdown: null,
      badges: { concentration: 'unknown', liquidity: 'unknown', drawdown: 'unknown' },
    };
  }

  const value = (isNum(h.amount) ? h.amount : 0) * h.priceUsd;
  const valueUsd = isNum(value) ? value : null;
  const dte = daysToExit(valueUsd, h.volume24h);
  const drawdown = drawdownFromAth(h.priceUsd, h.ath);

  return {
    ...base,
    valueUsd,
    tier: marketCapTier(h.marketCap),
    volume24h: h.volume24h ?? null,
    daysToExit: dte,
    drawdown,
    badges: {
      concentration: 'unknown', // filled by applyWeights
      liquidity: liquidityBadge(dte),
      drawdown: drawdownBadge(drawdown),
    },
  };
}

// Fills weight + per-token concentration badge. Returns a new array.
export function applyWeights(summaries) {
  const list = Array.isArray(summaries) ? summaries : [];
  const total = list.reduce((s, x) => s + (isNum(x?.valueUsd) ? x.valueUsd : 0), 0);
  return list.map((x) => {
    const weight = isNum(x?.valueUsd) && total > 0 ? x.valueUsd / total : null;
    return {
      ...x,
      weight,
      badges: { ...x.badges, concentration: riskBadge(weight, THRESHOLDS.weight) },
    };
  });
}

export function obligationCoverage(stressResult, obligationUsd) {
  const { totalAfter, cash7dUsd, volumeUnknownUsd, unsold7dUsd, contributions } = stressResult ?? {};
  if (!isNum(obligationUsd) || obligationUsd <= 0 ||
      ![totalAfter, cash7dUsd, volumeUnknownUsd].every(v => isNum(v) && v >= 0) ||
      // Invariant from stressPnl: cash + unknown can never exceed stressed value.
      cash7dUsd + volumeUnknownUsd > totalAfter + Math.max(0.01, totalAfter * 1e-9)) {
    return { valid: false };
  }
  const unsold = isNum(unsold7dUsd) && unsold7dUsd >= 0
    ? unsold7dUsd : Math.max(0, totalAfter - cash7dUsd - volumeUnknownUsd);
  const rows = Array.isArray(contributions) ? contributions : [];

  // Compare in cents so sub-cent float residue cannot produce a headline like
  // "Estimated shortfall $0.00" at 100.0% coverage. Fall back to raw values
  // for absurd magnitudes where scaling by 100 could overflow.
  const scale = Math.max(totalAfter, cash7dUsd, volumeUnknownUsd, obligationUsd) < 1e13 ? 100 : 1;
  const cents = (v) => Math.round(v * scale);
  const cashC = cents(cash7dUsd), unknownC = cents(volumeUnknownUsd);
  const totalC = cents(totalAfter), obligationC = cents(obligationUsd);
  if (obligationC <= 0) return { valid: false }; // sub-cent obligation: no Infinity/NaN ratio

  let outcome;
  if (cashC >= obligationC) outcome = 'covered';
  else if (cashC + unknownC >= obligationC) outcome = 'unknown-volume';
  else if (totalC < obligationC) outcome = 'valuation-shortfall';
  else outcome = 'liquidity-shortfall';

  const constrained = rows
    .filter(h => h && isNum(h.unsold7dUsd) && h.unsold7dUsd > 0)
    .sort((a, b) => b.unsold7dUsd - a.unsold7dUsd)
    .slice(0, 3)
    .map(h => ({
      symbol: h.symbol, mint: h.mint, constrainedUsd: h.unsold7dUsd,
      stressedValueUsd: h.stressedValueUsd, cash7dUsd: h.cash7dUsd,
    }));

  // Holdings whose reported volume is unknown: never counted as cash or as
  // illiquid, but named so the user knows what to verify when they decide
  // the outcome.
  const unknownHoldings = rows
    .filter(h => h && isNum(h.volumeUnknownUsd) && h.volumeUnknownUsd > 0)
    .sort((a, b) => b.volumeUnknownUsd - a.volumeUnknownUsd)
    .slice(0, 3)
    .map(h => ({
      symbol: h.symbol, mint: h.mint, volumeUnknownUsd: h.volumeUnknownUsd,
      stressedValueUsd: h.stressedValueUsd,
    }));

  return {
    valid: true, obligationUsd, stressedValueUsd: totalAfter, cash7dUsd, volumeUnknownUsd,
    unsold7dUsd: unsold,
    coverageRatio: cashC / obligationC,
    shortfallUsd: Math.max(0, obligationC - cashC) / scale,
    surplusUsd: Math.max(0, cashC - obligationC) / scale,
    shortfallEvenWithUnknownUsd: Math.max(0, obligationC - cashC - unknownC) / scale,
    outcome, constrained, unknownHoldings,
  };
}
