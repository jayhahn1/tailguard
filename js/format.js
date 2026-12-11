// TailGuard — formatting helpers (pure functions, no dependencies)

const DASH = '—';
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

const UNITS = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

const withCommas = (n, minFd, maxFd) =>
  n.toLocaleString('en-US', { minimumFractionDigits: minFd, maximumFractionDigits: maxFd });

export function formatUSD(n, opts = {}) {
  if (!isNum(n)) return DASH;
  const explicit = opts.decimals !== undefined;
  const d = explicit ? opts.decimals : 2;
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);

  if (!explicit) {
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  }
  const s = withCommas(abs, d, d);
  return Number(s.replace(/,/g, '')) === 0 ? `$${s}` : `${sign}$${s}`;
}

// n is a FRACTION (0.5628 → 56.28%).
// signed=true (default): '+' for positive, '-' for negative.
// signed=false: no '+' for positive, '-' kept for negative.
export function formatPct(n, { decimals, signed = true } = {}) {
  if (!isNum(n)) return DASH;
  const d = decimals ?? 2;
  const v = n * 100;
  const fixed = Math.abs(v).toFixed(d);
  if (Number(fixed) === 0) return `${fixed}%`;
  if (v < 0) return `-${fixed}%`;
  return signed ? `+${fixed}%` : `${fixed}%`;
}

export function formatNum(n, opts = {}) {
  if (!isNum(n)) return DASH;
  const d = opts.decimals;
  return d === undefined ? withCommas(n, 0, 2) : withCommas(n, d, d);
}

export function formatCompact(n) {
  if (!isNum(n)) return DASH;
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  for (const [div, unit] of UNITS) {
    // 0.995 → promotes 999,999 to '1.00M' instead of '1000.00K'
    if (abs / div >= 0.995) return `${sign}${(abs / div).toFixed(2)}${unit}`;
  }
  return `${sign}${abs.toFixed(2)}`;
}

export function rawToUi(rawAmount, decimals = 9) {
  if (rawAmount === null || rawAmount === undefined || rawAmount === '') return 0;
  const d = Number.isInteger(decimals) && decimals >= 0 ? decimals : 9;
  let s;
  try {
    s = BigInt(rawAmount).toString();
  } catch {
    const v = Number(rawAmount) / 10 ** d;
    return isNum(v) ? v : 0;
  }
  const neg = s.startsWith('-');
  if (neg) s = s.slice(1);
  if (d > 0) {
    s = s.padStart(d + 1, '0');
    s = `${s.slice(0, -d)}.${s.slice(-d)}`;
  }
  const v = Number(s);
  return isNum(v) ? (neg ? -v : v) : 0;
}

// Expands exponent notation ('1e-7') into a plain decimal string
function toPlain(str) {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(str);
  if (!m) return str;
  const [, sign, int, frac = '', exp] = m;
  const digits = int + frac;
  const pos = int.length + Number(exp);
  if (pos <= 0) return `${sign}0.${'0'.repeat(-pos)}${digits}`;
  if (pos >= digits.length) return `${sign}${digits}${'0'.repeat(pos - digits.length)}`;
  return `${sign}${digits.slice(0, pos)}.${digits.slice(pos)}`;
}

// Returns a raw integer string (BigInt-safe). Truncates extra decimals.
export function uiToRaw(uiAmount, decimals = 9) {
  if (uiAmount === null || uiAmount === undefined || uiAmount === '') return '0';
  if (typeof uiAmount === 'number' && !isNum(uiAmount)) return '0';
  const d = Number.isInteger(decimals) && decimals >= 0 ? decimals : 9;

  const s = toPlain(String(uiAmount).trim());
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[2] && !m[3])) return '0';

  const [, sign, int = '', frac = ''] = m;
  const fracPart = frac.slice(0, d).padEnd(d, '0');
  const raw = BigInt((int || '0') + fracPart);
  return raw === 0n ? '0' : `${sign}${raw.toString()}`;
}

export function formatDays(d) {
  if (d === null || d === undefined || Number.isNaN(d)) return DASH;
  if (d === Infinity || d > 365) return '>365d';
  if (d < 1) return '<1d';
  return `${d.toFixed(1)}d`;
}

export function truncateAddr(addr, n = 4) {
  if (!addr || typeof addr !== 'string') return '';
  if (addr.length <= n * 2 + 1) return addr;
  return `${addr.slice(0, n)}…${addr.slice(-n)}`;
}

// `now` is injectable for testing
export function timeAgo(ts, now = Date.now()) {
  if (!isNum(ts)) return DASH;
  const s = Math.floor((now - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
