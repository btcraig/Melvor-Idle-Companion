// Number, gold, duration and date formatting helpers. All figures use tabular numbers in CSS.

const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** 1234 -> "1.2k", 3_400_000 -> "3.4M". Small numbers keep up to `dp` decimals. */
export function compact(n: number | null | undefined, dp = 1): string {
  if (!isNum(n)) return '—';
  const a = Math.abs(n);
  const s = n < 0 ? '-' : '';
  if (a >= 1e12) return s + trim((a / 1e12).toFixed(dp)) + 'T';
  if (a >= 1e9) return s + trim((a / 1e9).toFixed(dp)) + 'B';
  if (a >= 1e6) return s + trim((a / 1e6).toFixed(dp)) + 'M';
  if (a >= 1e4) return s + trim((a / 1e3).toFixed(dp)) + 'k';
  if (a >= 100) return s + nf0.format(a);
  return s + (a >= 10 ? nf1 : nf2).format(a);
}
function trim(s: string) {
  return s.replace(/\.0+$/, '');
}

/** Integer with thousands separators. */
export function int(n: number | null | undefined): string {
  return isNum(n) ? nf0.format(Math.round(n)) : '—';
}

/** Up to `dp` decimals with separators. */
export function num(n: number | null | undefined, dp = 2): string {
  if (!isNum(n)) return '—';
  if (dp === 0) return nf0.format(n);
  return (dp === 1 ? nf1 : nf2).format(n);
}

/** Gold with separators: "12,345 gp". `short` uses compact notation. */
export function gp(n: number | null | undefined, short = false): string {
  if (!isNum(n)) return '—';
  return `${short ? compact(n) : nf0.format(Math.round(n))} gp`;
}

export function gph(n: number | null | undefined): string {
  return isNum(n) ? `${compact(n)} gp/h` : '—';
}

export function signed(n: number | null | undefined, f: (n: number) => string = compact): string {
  if (!isNum(n)) return '—';
  if (n === 0) return f(0);
  return (n > 0 ? '+' : '−') + f(Math.abs(n));
}

export function pct(n: number | null | undefined, dp = 1): string {
  return isNum(n) ? `${n.toFixed(dp).replace(/\.0+$/, '')}%` : '—';
}

/** Fraction 0..1 -> percent string. */
export function frac(n: number | null | undefined, dp = 1): string {
  return isNum(n) ? pct(n * 100, dp) : '—';
}

/** Seconds -> "2.4s", "3m 10s", "4h 12m", "3d 4h". */
export function seconds(s: number | null | undefined): string {
  if (!isNum(s)) return '—';
  if (s < 60) return `${num(s, s < 10 ? 2 : 1)}s`;
  return hours(s / 3600);
}

/** Hours -> human duration. */
export function hours(h: number | null | undefined): string {
  if (!isNum(h)) return '—';
  if (h <= 0) return 'done';
  const totalMin = Math.round(h * 60);
  if (totalMin < 1) return `${Math.max(1, Math.round(h * 3600))}s`;
  const d = Math.floor(totalMin / 1440);
  const hh = Math.floor((totalMin % 1440) / 60);
  const mm = totalMin % 60;
  if (d >= 100) return `${int(d)}d`;
  if (d > 0) return `${d}d ${hh}h`;
  if (hh > 0) return `${hh}h ${mm}m`;
  return `${mm}m`;
}

export function date(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "3 hours ago" style relative time. */
export function ago(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const s = (Date.now() - t) / 1000;
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (Math.abs(s) < 60) return rtf.format(-Math.round(s), 'second');
  if (Math.abs(s) < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (Math.abs(s) < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return rtf.format(-Math.round(s / 86400), 'day');
}

export function bytes(n: number | null | undefined): string {
  if (!isNum(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${num(n / 1024, 1)} KB`;
  return `${num(n / 1024 ** 2, 1)} MB`;
}

/** "fletching:EmeraldBolts" -> "Fletching". */
export function skillOfAction(id: string): string {
  const s = id.split(':')[0] ?? '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}
