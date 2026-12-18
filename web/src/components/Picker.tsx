// Search picker for an item or an action (GET /api/catalog/search).
import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '../api/client';
import type { SearchResult } from '../api/types';
import { useDebounced } from '../lib/useAsync';
import { ItemIcon } from './ui';

export interface Picked {
  kind: 'item' | 'action';
  id: string;
  name: string;
  icon: string | null;
}

export function Picker({
  onPick,
  placeholder = 'Search an item or action…',
  kinds = ['item', 'action'],
  width = 420,
  autoFocus,
}: {
  onPick: (p: Picked) => void;
  placeholder?: string;
  kinds?: ('item' | 'action')[];
  width?: number | string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState<SearchResult>();
  const [err, setErr] = useState<string>();
  const [hl, setHl] = useState(0);
  const dq = useDebounced(q.trim(), 180);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dq) return setRes(undefined);
    let live = true;
    api.search(dq).then(
      (r) => live && (setRes(r), setErr(undefined), setHl(0)),
      (e: Error) => live && (setRes(undefined), setErr(e.message)),
    );
    return () => {
      live = false;
    };
  }, [dq]);

  useEffect(() => {
    const on = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', on);
    return () => document.removeEventListener('mousedown', on);
  }, []);

  const opts: (Picked & { meta: string })[] = [
    ...(kinds.includes('item') ? (res?.items ?? []).map((i) => ({ kind: 'item' as const, id: i.id, name: i.name, icon: i.icon, meta: i.category ?? 'Item' })) : []),
    ...(kinds.includes('action')
      ? (res?.actions ?? []).map((a) => ({ kind: 'action' as const, id: a.id, name: a.name, icon: a.icon, meta: `${a.skill} · lvl ${a.level_req}${a.locked ? ' · locked' : ''}` }))
      : []),
  ];
  const pick = (o: Picked) => {
    onPick(o);
    setQ('');
    setOpen(false);
  };

  return (
    <div ref={box} style={{ position: 'relative', width }}>
      <div className="search-input">
        <Search size={15} />
        <input
          className="input"
          value={q}
          placeholder={placeholder}
          autoFocus={autoFocus}
          aria-label={placeholder}
          onChange={(e) => (setQ(e.target.value), setOpen(true))}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setHl((h) => Math.min(opts.length - 1, h + 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setHl((h) => Math.max(0, h - 1)));
            else if (e.key === 'Enter' && opts[hl]) pick(opts[hl]);
            else if (e.key === 'Escape') setOpen(false);
          }}
        />
      </div>
      {open && dq && (res || err) && (
        <div className="popover" role="listbox">
          {err && <div className="neg small" style={{ padding: 10 }}>{err}</div>}
          {!err && !opts.length && <div className="muted small" style={{ padding: 10 }}>No matches for “{dq}”.</div>}
          {opts.map((o, i) => (
            <div key={`${o.kind}:${o.id}`}>
              {(i === 0 || opts[i - 1].kind !== o.kind) && <div className="group-label">{o.kind === 'item' ? 'Items' : 'Actions'}</div>}
              <button className={`opt ${i === hl ? 'hl' : ''}`} onMouseEnter={() => setHl(i)} onClick={() => pick(o)} role="option" aria-selected={i === hl}>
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
