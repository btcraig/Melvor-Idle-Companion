// Small shared UI primitives.
import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertTriangle, Axe, ChevronDown, ChevronUp, CookingPot, Crosshair, Feather, Fish, FlaskConical, Flame,
  Footprints, Gem, Hammer, Inbox, PawPrint, Pickaxe, Rabbit, Search, Sparkles, Sprout, Telescope, VenetianMask, X,
  type LucideIcon,
} from 'lucide-react';

// ---------- icons ----------
export function ItemIcon({ src, name, size = 24 }: { src?: string | null; name?: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    const initials = (name ?? '?')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('');
    return (
      <span className="item-icon ph" style={{ width: size, height: size, fontSize: Math.max(8, size * 0.36) }} aria-hidden>
        {initials}
      </span>
    );
  }
  return (
    <img
      className="item-icon"
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      onError={() => setFailed(true)}
      onLoad={(e) => {
        // crisp pixel scaling only when the icon is enlarged; smooth when it is shrunk
        const img = e.currentTarget;
        if (img.naturalWidth && img.naturalWidth < size * (window.devicePixelRatio || 1)) img.dataset.up = '1';
      }}
    />
  );
}

export function ItemName({
  name,
  icon,
  size = 22,
  sub,
  onClick,
}: {
  name: string;
  icon?: string | null;
  size?: number;
  sub?: ReactNode;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <ItemIcon src={icon} name={name} size={size} />
      <span>
        {name}
        {sub && <span className="faint small"> {sub}</span>}
      </span>
    </>
  );
  if (onClick)
    return (
      <button className="item-name link-btn" onClick={onClick} type="button">
        {inner}
      </button>
    );
  return <span className="item-name">{inner}</span>;
}

export const isKnownSkill = (s: string) => s in SKILL_ICONS;

const SKILL_ICONS: Record<string, LucideIcon> = {
  Woodcutting: Axe, Mining: Pickaxe, Fishing: Fish, Farming: Sprout, Thieving: VenetianMask, Ranching: Rabbit,
  Hunting: Crosshair, Agility: Footprints, Astrology: Telescope, Smithing: Hammer, Crafting: Gem, Fletching: Feather,
  Runecrafting: Sparkles, Beastcrafting: PawPrint, Cooking: CookingPot, Herblore: FlaskConical, Firemaking: Flame,
};

/** Skill icon: the game icon when the API gives one, otherwise a matching line icon. */
export function SkillIcon({ skill, src, size = 20 }: { skill: string; src?: string | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed)
    return <img className="item-icon" src={src} alt="" width={size} height={size} onError={() => setFailed(true)} />;
  const I = SKILL_ICONS[skill];
  if (!I) return <ItemIcon name={skill} size={size} />;
  return (
    <span
      className="item-icon"
      style={{ width: size, height: size, display: 'inline-grid', placeItems: 'center', color: 'var(--accent-text)', background: 'var(--accent-soft)', borderRadius: 6 }}
      aria-hidden
    >
      <I size={Math.round(size * 0.62)} />
    </span>
  );
}

// ---------- layout ----------
export function Card({
  title,
  sub,
  actions,
  children,
  className = '',
  flush,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <h2>
            {title} {sub && <span className="sub">{sub}</span>}
          </h2>
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      <div className={`card-body ${flush ? 'flush' : ''}`}>{children}</div>
    </section>
  );
}

export function StatCard({
  label,
  value,
  sub,
  icon,
  accent,
  loading,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  icon?: ReactNode;
  accent?: boolean;
  loading?: boolean;
}) {
  return (
    <div className={`card stat-card ${accent ? 'accent' : ''}`}>
      <div className="stat-label">
        {icon}
        {label}
      </div>
      {loading ? <Skeleton h={28} w="60%" /> : <div className="stat-value">{value}</div>}
      {sub && <div className="stat-sub">{loading ? <Skeleton h={12} w="40%" /> : sub}</div>}
    </div>
  );
}

export function PageHead({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {actions && <div className="row-wrap">{actions}</div>}
    </div>
  );
}

// ---------- feedback ----------
export function Skeleton({ h = 14, w = '100%', r }: { h?: number; w?: number | string; r?: number }) {
  return <div className="skel" style={{ height: h, width: w, borderRadius: r }} />;
}

export function SkeletonRows({ rows = 6, h = 30 }: { rows?: number; h?: number }) {
  return (
    <div className="col" style={{ gap: 8, padding: '4px 0' }}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} h={h} w={`${100 - ((i * 13) % 30)}%`} />
      ))}
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon ?? <Inbox size={22} />}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div className="mt-8">{action}</div>}
    </div>
  );
}

export function ErrorBox({ error, title = 'Something went wrong', onRetry }: { error: Error | string; title?: string; onRetry?: () => void }) {
  const msg = typeof error === 'string' ? error : error.message;
  const status = typeof error === 'object' && 'status' in error ? (error as { status: number }).status : undefined;
  return (
    <div className="error-box" role="alert">
      <AlertTriangle size={18} style={{ flex: 'none', marginTop: 1 }} />
      <div className="grow">
        <div className="title">
          {status === 404 ? 'Not available yet' : title}
          {status ? <span className="faint small"> · HTTP {status}</span> : null}
        </div>
        <div className="msg">{msg}</div>
      </div>
      {onRetry && (
        <button className="btn sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

// ---------- controls ----------
export function Bar({ value, max = 1, tone, lg }: { value: number; max?: number; tone?: 'success'; lg?: boolean }) {
  const w = max > 0 ? Math.max(0, Math.min(1, value / max)) * 100 : 0;
  return (
    <div className={`bar ${tone ?? ''} ${lg ? 'lg' : ''}`} role="progressbar" aria-valuenow={Math.round(w)} aria-valuemin={0} aria-valuemax={100}>
      <div style={{ width: `${w}%` }} />
    </div>
  );
}

export function Ring({ value, size = 132, stroke = 11, label, sub }: { value: number; size?: number; stroke?: number; label?: ReactNode; sub?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className="ring-wrap" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${Math.round(v * 100)}%`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-3)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${c * v} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: 'stroke-dasharray 0.6s var(--ease)' }}
        />
      </svg>
      <div className="ring-label">
        <div>
          <div className="ring-value">{label}</div>
          {sub && <div className="ring-sub">{sub}</div>}
        </div>
      </div>
    </div>
  );
}

export interface SegOption<V extends string> {
  value: V;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
}

export function Segmented<V extends string>({
  options,
  value,
  onChange,
  size,
  ariaLabel,
}: {
  options: SegOption<V>[];
  value: V;
  onChange: (v: V) => void;
  size?: 'sm';
  ariaLabel?: string;
}) {
  return (
    <div className={`seg ${size ?? ''}`} role="radiogroup" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'on' : ''}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" />
      {label}
    </label>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = 'Search…',
  width,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  width?: number | string;
  autoFocus?: boolean;
}) {
  return (
    <div className="search-input" style={{ width }}>
      <Search size={15} />
      <input
        className="input"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
        aria-label={placeholder}
      />
    </div>
  );
}

export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="drawer-overlay" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true">
        <div className="drawer-head">
          <div className="grow">{title}</div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  );
}

// ---------- sortable table ----------
export interface Column<T> {
  key: string;
  label: ReactNode;
  num?: boolean;
  sort?: (row: T) => number | string | null | undefined;
  render: (row: T) => ReactNode;
  width?: number | string;
  title?: string;
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  initialSort,
  onRowClick,
  rowClass,
  maxHeight,
  empty,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T, i: number) => string;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  onRowClick?: (row: T) => void;
  rowClass?: (row: T) => string;
  maxHeight?: number | string;
  empty?: ReactNode;
}) {
  const [sort, setSort] = useState(initialSort);
  const col = columns.find((c) => c.key === sort?.key);
  let sorted = rows;
  if (col?.sort && sort) {
    const f = col.sort;
    const d = sort.dir === 'asc' ? 1 : -1;
    sorted = [...rows].sort((a, b) => {
      const x = f(a), y = f(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1; // nulls last
      if (y == null) return -1;
      if (typeof x === 'string' || typeof y === 'string') return String(x).localeCompare(String(y)) * d;
      return (x - y) * d;
    });
  }
  const clickSort = (c: Column<T>) => {
    if (!c.sort) return;
    setSort((s) =>
      s?.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.num ? 'desc' : 'asc' },
    );
  };
  return (
    <div className="table-wrap" style={{ maxHeight }}>
      <table className="table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                className={`${c.num ? 'num' : ''} ${c.sort ? 'sortable' : ''}`}
                style={{ width: c.width }}
                onClick={() => clickSort(c)}
                title={c.title}
                aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                tabIndex={c.sort ? 0 : undefined}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), clickSort(c))}
              >
                {c.label}
                {c.sort && (
                  <span className="sort-ind">
                    {sort?.key === c.key ? sort.dir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} /> : null}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => (
            <tr
              key={rowKey(r, i)}
              className={`${onRowClick ? 'clickable' : ''} ${rowClass?.(r) ?? ''}`}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(r) : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} className={c.num ? 'num' : ''}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!sorted.length && (empty ?? <Empty title="Nothing to show" />)}
    </div>
  );
}
