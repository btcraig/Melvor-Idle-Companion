import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  BarChart3, Boxes, CheckCircle2, Dices, Download, GitBranch, LayoutDashboard, Monitor, Moon, Package,
  PanelLeftClose, PanelLeftOpen, Settings as SettingsIcon, SlidersHorizontal, Sun, TrendingUp, Loader2,
} from 'lucide-react';
import { api, MOCK } from '../api/client';
import type { SearchResult } from '../api/types';
import { useImport, useMeta, useTheme } from '../lib/app';
import { useDebounced, useStored } from '../lib/useAsync';
import { ago } from '../lib/format';
import { ItemIcon } from './ui';

const NAV = [
  { section: 'Overview' },
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/completion', label: 'Completion', icon: CheckCircle2 },
  { to: '/inventory', label: 'Inventory', icon: Package },
  { section: 'Simulate' },
  { to: '/skills', label: 'Skills', icon: BarChart3 },
  { to: '/chains', label: 'Chains', icon: GitBranch },
  { to: '/simulator', label: 'Simulator', icon: Dices },
  { to: '/rankings', label: 'Rankings', icon: TrendingUp },
  { section: 'Data' },
  { to: '/items', label: 'Items', icon: Boxes },
  { to: '/setup', label: 'Setup', icon: SlidersHorizontal },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
] as const;

export default function Layout() {
  const [collapsed, setCollapsed] = useStored('mc-sidebar-collapsed', false);
  return (
    <div className={`shell ${collapsed ? 'collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <svg width="16" height="16" viewBox="0 0 32 32" aria-hidden>
              <path d="M7 23V9l9 8 9-8v14" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="brand-text">
            Melvor Companion
            <small>Idle 2 tracker &amp; simulator{MOCK ? ' · mock' : ''}</small>
          </div>
        </div>
        <nav className="nav" aria-label="Main">
          {NAV.map((n, i) =>
            'section' in n ? (
              <div key={i} className="nav-section">
                {n.section}
              </div>
            ) : (
              <NavLink key={n.to} to={n.to} end={'end' in n ? n.end : false} title={collapsed ? n.label : undefined}>
                <n.icon size={18} />
                <span className="nav-label">{n.label}</span>
              </NavLink>
            ),
          )}
        </nav>
        <div className="sidebar-foot">
          <button className="btn ghost sm" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            <span className="nav-label">Collapse</span>
          </button>
        </div>
      </aside>
      <div className="main">
        <TopBar />
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function TopBar() {
  const { theme, setTheme, resolved } = useTheme();
  const { meta } = useMeta();
  const imp = useImport();
  const next = theme === 'system' ? (resolved === 'dark' ? 'light' : 'dark') : theme === 'dark' ? 'light' : 'system';
  const ThemeIcon = theme === 'system' ? Monitor : theme === 'dark' ? Moon : Sun;
  return (
    <header className="topbar">
      <GlobalSearch />
      <div className="grow" />
      {meta?.last_import && (
        <span className="muted small nowrap" title={meta.last_import.save_path}>
          {meta.last_import.character} · imported {ago(meta.last_import.imported_at)}
        </span>
      )}
      <button className="btn sm" onClick={() => imp.run()} disabled={imp.busy} title="Import the newest local save">
        {imp.busy ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
        Import
      </button>
      <button
        className="icon-btn"
        onClick={() => setTheme(next)}
        title={`Theme: ${theme} (click for ${next})`}
        aria-label={`Theme: ${theme}. Switch to ${next}`}
      >
        <ThemeIcon size={18} />
      </button>
    </header>
  );
}

function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState<SearchResult>();
  const [hl, setHl] = useState(0);
  const dq = useDebounced(q.trim(), 180);
  const nav = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!dq) {
      setRes(undefined);
      return;
    }
    let live = true;
    api.search(dq).then(
      (r) => live && (setRes(r), setHl(0)),
      () => live && setRes({ items: [], actions: [] }),
    );
    return () => {
      live = false;
    };
  }, [dq]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName))) {
        e.preventDefault();
        input.current?.focus();
        setOpen(true);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const opts = [
    ...(res?.items ?? []).map((i) => ({ kind: 'item' as const, id: i.id, name: i.name, icon: i.icon, meta: i.category })),
    ...(res?.actions ?? []).map((a) => ({ kind: 'action' as const, id: a.id, name: a.name, icon: a.icon, meta: `${a.skill} · lvl ${a.level_req}` })),
  ];
  const go = (o: (typeof opts)[number]) => {
    setOpen(false);
    setQ('');
    if (o.kind === 'item') nav(`/items?id=${encodeURIComponent(o.id)}`);
    else nav(`/chains?action=${encodeURIComponent(o.id)}`);
  };

  return (
    <div className="gsearch" ref={box}>
      <div className="search-input">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          ref={input}
          className="input"
          placeholder="Search items and actions…"
          value={q}
          aria-label="Search items and actions"
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setHl((h) => Math.min(opts.length - 1, h + 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setHl((h) => Math.max(0, h - 1)));
            else if (e.key === 'Enter' && opts[hl]) go(opts[hl]);
            else if (e.key === 'Escape') (setOpen(false), input.current?.blur());
          }}
        />
      </div>
      {!q && <kbd>Ctrl K</kbd>}
      {open && dq && res && (
        <div className="popover" role="listbox">
          {!opts.length && <div className="muted small" style={{ padding: 10 }}>No matches for “{dq}”.</div>}
          {opts.map((o, i) => (
            <div key={`${o.kind}:${o.id}`}>
              {(i === 0 || opts[i - 1].kind !== o.kind) && <div className="group-label">{o.kind === 'item' ? 'Items' : 'Actions → open chain'}</div>}
              <button className={`opt ${i === hl ? 'hl' : ''}`} onMouseEnter={() => setHl(i)} onClick={() => go(o)} role="option" aria-selected={i === hl}>
                <ItemIcon src={o.icon} name={o.name} size={22} />
                <span className="ellipsis">{o.name}</span>
                <span className="meta">{o.meta}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
