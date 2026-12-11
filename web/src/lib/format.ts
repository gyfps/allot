export const usd = (x: number | null | undefined, d = 2) =>
  x == null || !isFinite(x) ? '—' : x.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: d, maximumFractionDigits: d });

export const usdShort = (x: number | null | undefined) => {
  if (x == null || !isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 1e9) return `$${(x / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `$${(x / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${(x / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k`;
  return `$${x.toFixed(0)}`;
};

/** Basis points as a signed percent: +0.24% */
export const pctBps = (b: number | null | undefined, d = 2) =>
  b == null || !isFinite(b) ? '—' : `${b > 0 ? '+' : b < 0 ? '−' : ''}${Math.abs(b / 100).toFixed(d)}%`;

export const pct = (x: number | null | undefined, d = 1) =>
  x == null || !isFinite(x) ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}%`;

export const num = (x: number, d = 4) => x.toLocaleString('en-US', { maximumFractionDigits: d });

export const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

export const tone = (b: number | null | undefined, warn = 50, stop = 150) =>
  b == null ? 'plain' : b > stop ? 'stop' : b > warn ? 'warn' : 'fair';

export const COLORS = ['#2F6FED', '#E0533D', '#1C9A6C', '#D99A1E', '#7A4FD6', '#0E9AAE', '#C9478E', '#5B6B82', '#8A6A3B', '#3D8B3A', '#B0452F', '#2C5DA8'];
