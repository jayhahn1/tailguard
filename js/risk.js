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

export function stressPnl(holdings, shocks = DEFAULT_SHOCKS) {
  let totalBefore = 0;
  let lossUsd = 0;
  const contributions = [];
  for (const h of Array.isArray(holdings) ? holdings : []) {
    if (!h || !isNum(h.valueUsd)) continue;
    const missingMarketCap = h.tier === 'Unknown';
    const shock = !missingMarketCap && isNum(shocks?.[h.tier]) ? shocks[h.tier] : 0;
    const loss = -h.valueUsd * shock;
    totalBefore += h.valueUsd;
    lossUsd += loss;
    contributions.push({ symbol: h.symbol, valueUsd: h.valueUsd, shock, lossUsd: loss, missingMarketCap });
  }
  const pnl = lossUsd === 0 ? 0 : -lossUsd;
  return {
    totalBefore, totalAfter: totalBefore + pnl, pnl,
    pnlPct: totalBefore > 0 ? pnl / totalBefore : 0,
    contributions,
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
