// Hand-drawn SVG charts: histogram with percentile markers, ranked horizontal bars, value-over-time line.
// One series each, so a single accent hue; thin marks, recessive grid, hover tooltips.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { compact } from '../lib/format';
import type { Histogram as Hist } from '../api/types';

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const step0 = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? step0;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

/** Axis tick labels with just enough decimals to tell neighbouring ticks apart. */
function tickFmt(ticks: number[]): (n: number) => string {
  const step = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : Math.abs(ticks[0] || 1);
  const maxAbs = Math.max(...ticks.map(Math.abs), 0);
  const [unit, suf] = maxAbs >= 1e9 ? [1e9, 'B'] : maxAbs >= 1e6 ? [1e6, 'M'] : maxAbs >= 1e4 ? [1e3, 'k'] : [1, ''];
  const dp = Math.max(0, Math.min(3, -Math.floor(Math.log10(step / unit) + 1e-9)));
  return (n: number) => `${(n / unit).toFixed(dp)}${suf}`;
}

// rounded-top bar path anchored to the baseline (4px data-end radius)
function barUp(x: number, y: number, w: number, h: number, r = 4) {
  if (h <= 0 || w <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}
function barRight(x: number, y: number, w: number, h: number, r = 4) {
  if (h <= 0 || w <= 0) return '';
  const rr = Math.min(r, h / 2, w);
  return `M${x},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h - rr}Q${x + w},${y + h} ${x + w - rr},${y + h}H${x}Z`;
}
function barLeft(x: number, y: number, w: number, h: number, r = 4) {
  // bar growing left from x (+w is to the left)
  if (h <= 0 || w <= 0) return '';
  const rr = Math.min(r, h / 2, w);
  return `M${x},${y}H${x - w + rr}Q${x - w},${y} ${x - w},${y + rr}V${y + h - rr}Q${x - w},${y + h} ${x - w + rr},${y + h}H${x}Z`;
}

interface Tip {
  x: number;
  y: number;
  content: ReactNode;
}

// ---------- histogram ----------
export function Histogram({
  hist,
  markers = [],
  height = 180,
  fmt = (n: number) => compact(n),
  label,
}: {
  hist: Hist;
  markers?: { value: number; label: string }[];
  height?: number;
  fmt?: (n: number) => string;
  label?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const bins = hist?.bins ?? [];
  const counts = hist?.counts ?? [];
  if (!counts.length || bins.length < 2) return <div className="muted small">No distribution data.</div>;
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const m = { l: 34, r: 8, t: 18, b: 22 };
  const W = Math.max(0, width - m.l - m.r);
  const H = height - m.t - m.b;
  const lo = bins[0];
  const hi = bins[bins.length - 1];
  const span = hi - lo || 1;
  const maxC = Math.max(...counts, 1);
  const X = (v: number) => m.l + ((v - lo) / span) * W;
  const Y = (c: number) => m.t + H - (c / maxC) * H;
  const yTicks = niceTicks(0, maxC, 3);
  const xTicks = niceTicks(lo, hi, Math.max(2, Math.floor(W / 90)));
  const xf = tickFmt(xTicks);
  return (
    <div ref={ref} style={{ position: 'relative' }} onMouseLeave={() => setTip(null)}>
      {width > 0 && (
        <svg className="chart" width={width} height={height} role="img" aria-label={label ?? 'Histogram'}>
          {yTicks.map((t) => (
            <g key={t}>
              <line className="grid-line" x1={m.l} x2={m.l + W} y1={Y(t)} y2={Y(t)} />
              <text x={m.l - 6} y={Y(t) + 4} textAnchor="end">
                {compact(t, 0)}
              </text>
            </g>
          ))}
          {counts.map((c, i) => {
            const x0 = X(bins[i]);
            const x1 = X(bins[i + 1]);
            const w = Math.max(1, x1 - x0 - 2);
            return (
              <g key={i}>
                <path d={barUp(x0 + 1, Y(c), w, m.t + H - Y(c), 3)} fill="var(--chart-1)" opacity={0.9} />
                <rect
                  x={x0}
                  y={m.t}
                  width={Math.max(1, x1 - x0)}
                  height={H}
                  fill="transparent"
                  onMouseMove={() =>
                    setTip({
                      x: (x0 + x1) / 2,
                      y: Y(c),
                      content: (
                        <>
                          <div>
                            {fmt(bins[i])} – {fmt(bins[i + 1])}
                          </div>
                          <div className="muted">
                            {c} runs · {((c / total) * 100).toFixed(1)}%
                          </div>
                        </>
                      ),
                    })
                  }
                />
              </g>
            );
          })}
          <line className="axis" x1={m.l} x2={m.l + W} y1={m.t + H} y2={m.t + H} />
          {xTicks.map((t) => (
            <text key={t} x={X(t)} y={height - 6} textAnchor="middle">
              {xf(t)}
            </text>
          ))}
          {markers.map((mk, i) => {
            const x = X(Math.max(lo, Math.min(hi, mk.value)));
            return (
              <g key={i} pointerEvents="none">
                <line x1={x} x2={x} y1={m.t - 4} y2={m.t + H} stroke="var(--text-2)" strokeWidth={1.5} strokeDasharray="3 3" />
                <text x={x} y={m.t - 7} textAnchor="middle" style={{ fill: 'var(--text-2)', fontWeight: 600 }}>
                  {mk.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {tip && (
        <div className="chart-tip" style={{ left: tip.x, top: tip.y - 8, transform: 'translate(-50%, -100%)' }}>
          {tip.content}
        </div>
      )}
    </div>
  );
}

// ---------- ranked horizontal bars ----------
export interface HBarDatum {
  key: string;
  label: string;
  value: number;
  highlight?: boolean;
  dim?: boolean;
  note?: string;
  /** small text after the label (e.g. delta vs best) */
  sub?: string;
  /** pill after the label (e.g. "current") */
  tag?: string;
}

/**
 * Ranked bars. `stacked` puts each label on its own line above the bar so long labels stay readable;
 * otherwise labels sit in a left gutter of `labelW` px.
 */
export function HBarChart({
  data,
  fmt = (n: number) => compact(n),
  rowH,
  labelW = 260,
  stacked = false,
  onClick,
}: {
  data: HBarDatum[];
  fmt?: (n: number) => string;
  rowH?: number;
  labelW?: number;
  stacked?: boolean;
  onClick?: (d: HBarDatum) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  if (!data.length) return null;
  const rh = rowH ?? (stacked ? 40 : 26);
  const lw = stacked ? 0 : Math.min(labelW, Math.max(120, width * 0.38));
  const valW = 64;
  const W = Math.max(10, width - lw - valW - 8);
  const maxV = Math.max(0, ...data.map((d) => d.value));
  const minV = Math.min(0, ...data.map((d) => d.value));
  const span = maxV - minV || 1;
  const zero = lw + ((0 - minV) / span) * W;
  const scale = (v: number) => (Math.abs(v) / span) * W;
  const height = data.length * rh + 4;
  const maxChars = stacked ? Math.floor((width - 120) / 6.6) : Math.floor(lw / 6.4);
  return (
    <div ref={ref}>
      {width > 0 && (
        <svg className="chart" width={width} height={height} role="img" aria-label="Bar chart">
          {data.map((d, i) => {
            const y = i * rh + 2;
            const bh = stacked ? 10 : rh - 8;
            const by = stacked ? y + rh - bh - 8 : y + 2;
            const w = scale(d.value);
            const fill = d.highlight ? 'var(--chart-1)' : 'color-mix(in srgb, var(--chart-1) 45%, var(--surface-3))';
            const label = d.label.length > maxChars ? d.label.slice(0, Math.max(4, maxChars - 1)) + '…' : d.label;
            const ty = stacked ? y + 13 : y + bh / 2 + 4;
            return (
              <g
                key={d.key}
                onMouseEnter={() => setHover(d.key)}
                onMouseLeave={() => setHover(null)}
                onClick={onClick ? () => onClick(d) : undefined}
                style={{ cursor: onClick ? 'pointer' : undefined }}
                opacity={d.dim ? 0.55 : 1}
              >
                <rect x={0} y={y - 2} width={width} height={rh} fill={hover === d.key ? 'var(--surface-2)' : 'transparent'} rx={6} />
                <title>{`${d.label}: ${fmt(d.value)}${d.sub ? ` (${d.sub})` : ''}${d.note ? ` - ${d.note}` : ''}`}</title>
                <text
                  x={stacked ? zero : lw - 8}
                  y={ty}
                  textAnchor={stacked ? 'start' : 'end'}
                  style={{ fill: d.highlight ? 'var(--text)' : 'var(--text-2)', fontWeight: d.highlight ? 600 : 450, fontSize: stacked ? 12 : 11 }}
                >
                  {label}
                  {d.tag && (
                    <tspan dx={6} style={{ fill: 'var(--accent-text)', fontWeight: 650, fontSize: 10.5 }}>
                      ● {d.tag}
                    </tspan>
                  )}
                  {d.sub && stacked && (
                    <tspan dx={8} style={{ fill: 'var(--faint)', fontSize: 11 }}>
                      {d.sub}
                    </tspan>
                  )}
                </text>
                <path d={d.value >= 0 ? barRight(zero, by, w, bh) : barLeft(zero, by, w, bh)} fill={d.value >= 0 ? fill : 'var(--danger)'} opacity={d.value >= 0 ? 1 : 0.7} />
                <text x={lw + W + 8} y={stacked ? by + bh / 2 + 4 : ty} style={{ fill: 'var(--text)', fontWeight: d.highlight ? 650 : 500 }}>
                  {fmt(d.value)}
                </text>
              </g>
            );
          })}
          <line className="axis" x1={zero} x2={zero} y1={0} y2={height} />
        </svg>
      )}
    </div>
  );
}

// ---------- line / sparkline ----------
export function LineChart({
  points,
  height = 120,
  fmt = (n: number) => compact(n),
  xfmt = (x: number) => new Date(x).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
  axes = true,
  label,
}: {
  points: { x: number; y: number }[];
  height?: number;
  fmt?: (n: number) => string;
  xfmt?: (n: number) => string;
  axes?: boolean;
  label?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hi, setHi] = useState<number | null>(null);
  if (points.length < 2)
    return <div className="muted small" style={{ padding: '8px 0' }}>Import at least twice to see a trend.</div>;
  const m = axes ? { l: 44, r: 10, t: 10, b: 22 } : { l: 2, r: 2, t: 4, b: 4 };
  const W = Math.max(0, width - m.l - m.r);
  const H = height - m.t - m.b;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = (y1 - y0) * 0.1 || Math.abs(y1) * 0.1 || 1;
  y0 -= pad;
  y1 += pad;
  const X = (x: number) => m.l + ((x - x0) / (x1 - x0 || 1)) * W;
  const Y = (y: number) => m.t + H - ((y - y0) / (y1 - y0 || 1)) * H;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const area = `${d}L${X(x1)},${m.t + H}L${X(x0)},${m.t + H}Z`;
  const yTicks = niceTicks(y0, y1, 3);
  const yf = tickFmt(yTicks);
  const gid = `lg${Math.round(height)}${points.length}`;
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - r.left;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(X(points[i].x) - mx) < Math.abs(X(points[best].x) - mx)) best = i;
    setHi(best);
  };
  const hp = hi != null ? points[hi] : null;
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {width > 0 && (
        <svg className="chart" width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHi(null)} role="img" aria-label={label ?? 'Trend'}>
          <defs>
            <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--chart-1)" stopOpacity={0.22} />
              <stop offset="1" stopColor="var(--chart-1)" stopOpacity={0} />
            </linearGradient>
          </defs>
          {axes &&
            yTicks.map((t) => (
              <g key={t}>
                <line className="grid-line" x1={m.l} x2={m.l + W} y1={Y(t)} y2={Y(t)} />
                <text x={m.l - 6} y={Y(t) + 4} textAnchor="end">
                  {yf(t)}
                </text>
              </g>
            ))}
          {axes && (
            <>
              <text x={X(x0)} y={height - 5} textAnchor="start">{xfmt(x0)}</text>
              <text x={X(x1)} y={height - 5} textAnchor="end">{xfmt(x1)}</text>
            </>
          )}
          <path d={area} fill={`url(#${gid})`} />
          <path d={d} fill="none" stroke="var(--chart-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {hp && (
            <g pointerEvents="none">
              <line x1={X(hp.x)} x2={X(hp.x)} y1={m.t} y2={m.t + H} stroke="var(--border-strong)" />
              <circle cx={X(hp.x)} cy={Y(hp.y)} r={4.5} fill="var(--chart-1)" stroke="var(--surface)" strokeWidth={2} />
            </g>
          )}
        </svg>
      )}
      {hp && (
        <div
          className="chart-tip"
          style={{ left: Math.min(Math.max(X(hp.x), 60), width - 60), top: Y(hp.y) - 10, transform: 'translate(-50%, -100%)' }}
        >
          <div style={{ fontWeight: 600 }}>{fmt(hp.y)}</div>
          <div className="muted">{xfmt(hp.x)}</div>
        </div>
      )}
    </div>
  );
}

/** Stacked share bar (time split across chain steps). */
export function ShareBar({ parts }: { parts: { key: string; label: string; share: number }[] }) {
  const colors = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'color-mix(in srgb, var(--chart-1) 50%, var(--surface-3))', 'color-mix(in srgb, var(--chart-2) 50%, var(--surface-3))', 'var(--faint)'];
  const shown = parts.slice(0, 5);
  const rest = parts.slice(5).reduce((a, b) => a + b.share, 0);
  const all = rest > 0 ? [...shown, { key: '_other', label: 'Other', share: rest }] : shown;
  return (
    <div className="col gap-4">
      <div className="share-bar" style={{ gap: 2 }}>
        {all.map((p, i) => (
          <div key={p.key} style={{ width: `${p.share * 100}%`, background: colors[i] }} title={`${p.label}: ${(p.share * 100).toFixed(1)}%`} />
        ))}
      </div>
      <div className="legend">
        {all.map((p, i) => (
          <span key={p.key}>
            <i style={{ background: colors[i] }} />
            {p.label} <span className="tnum">{(p.share * 100).toFixed(0)}%</span>
          </span>
        ))}
      </div>
    </div>
  );
}
