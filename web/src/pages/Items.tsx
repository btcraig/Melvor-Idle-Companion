import { Fragment, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, GitBranch } from 'lucide-react';
import { api } from '../api/client';
import { useMeta } from '../lib/app';
import { useAsync, useDebounced } from '../lib/useAsync';
import { frac, gp, int, num } from '../lib/format';
import { Card, DataTable, Drawer, Empty, ErrorBox, ItemIcon, ItemName, PageHead, SearchInput, SkeletonRows, SkillIcon, isKnownSkill } from '../components/ui';

const PAGE = 50;

export default function Items() {
  const { revision } = useMeta();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q, 220);
  const page = useAsync(() => api.items({ q: dq || undefined, tag: tag || undefined, limit: PAGE, offset }), [dq, tag, offset, revision]);
  // tag chips from a wide unfiltered page
  const all = useAsync(() => api.items({ limit: 2000 }), [revision]);
  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of all.data?.items ?? []) for (const t of i.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24);
  }, [all.data]);
  const openId = params.get('id');
  const setOpen = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set('id', id);
    else p.delete('id');
    setParams(p, { replace: !id });
  };

  const total = page.data?.total ?? 0;
  return (
    <div className="page">
      <PageHead title="Items" sub={all.data ? `${int(all.data.total)} items in the game data` : 'Every item in the game'} />
      <Card
        title="Catalog"
        sub={page.data ? `${int(total)} match${total === 1 ? '' : 'es'}` : undefined}
        actions={<SearchInput value={q} onChange={(v) => (setQ(v), setOffset(0))} placeholder="Search items…" width={260} />}
        flush
      >
        {tags.length > 0 && (
          <div className="chips" style={{ padding: '4px 16px 12px' }}>
            <button className={`chip ${!tag ? 'on' : ''}`} onClick={() => (setTag(''), setOffset(0))}>All</button>
            {tags.map(([t, n]) => (
              <button key={t} className={`chip ${tag === t ? 'on' : ''}`} onClick={() => (setTag(tag === t ? '' : t), setOffset(0))}>
                {t} <span className="count">{n}</span>
              </button>
            ))}
          </div>
        )}
        {page.error ? (
          <div style={{ padding: '0 16px 16px' }}><ErrorBox error={page.error} onRetry={page.reload} /></div>
        ) : !page.data ? (
          <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={12} /></div>
        ) : (
          <>
            <DataTable
              rows={page.data.items}
              rowKey={(r) => r.id}
              onRowClick={(r) => setOpen(r.id)}
              maxHeight="calc(100vh - 360px)"
              empty={<Empty title="No items match" />}
              columns={[
                { key: 'name', label: 'Item', sort: (r) => r.name, render: (r) => <ItemName name={r.name} icon={r.icon} size={24} /> },
                { key: 'cat', label: 'Category', sort: (r) => r.category, render: (r) => <span className="muted">{r.category}</span> },
                { key: 'tags', label: 'Tags', render: (r) => <span className="row gap-4">{r.tags?.slice(0, 3).map((t) => <span key={t} className="badge">{t}</span>)}</span> },
                { key: 'sell', label: 'Sell', num: true, sort: (r) => r.sell_price, render: (r) => gp(r.sell_price) },
                { key: 'buy', label: 'Buy', num: true, sort: (r) => r.buy_price, render: (r) => (r.buy_price == null ? <span className="faint">—</span> : gp(r.buy_price)) },
              ]}
            />
            {total > PAGE && (
              <div className="row between" style={{ padding: '10px 16px', borderTop: '1px solid var(--border)' }}>
                <span className="muted small tnum">{int(offset + 1)}–{int(Math.min(total, offset + PAGE))} of {int(total)}</span>
                <span className="row">
                  <button className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}><ChevronLeft size={14} /> Prev</button>
                  <button className="btn sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next <ChevronRight size={14} /></button>
                </span>
              </div>
            )}
          </>
        )}
      </Card>
      <ItemDrawer id={openId} onClose={() => setOpen(null)} />
    </div>
  );
}

export function ItemDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const d = useAsync(() => api.item(id!), [id], !!id);
  const nav = useNavigate();
  const it = d.data && d.data.id === id ? d.data : undefined;
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      title={
        it ? (
          <div className="row" style={{ gap: 12 }}>
            <ItemIcon src={it.icon} name={it.name} size={40} />
            <div>
              <h2>{it.name}</h2>
              <div className="faint small mono">{it.id}</div>
            </div>
          </div>
        ) : (
          <h2>{id}</h2>
        )
      }
    >
      {d.error ? (
        <ErrorBox error={d.error} onRetry={d.reload} />
      ) : !it ? (
        <SkeletonRows rows={8} />
      ) : (
        <>
          {it.description && <p className="muted">{it.description}</p>}
          <div className="row-wrap">
            {it.tags?.map((t) => <span key={t} className="badge">{t}</span>)}
            {it.found === true && <span className="badge success">found</span>}
            {it.found === false && <span className="badge warning">not found yet</span>}
          </div>
          <dl className="kv">
            <dt>Owned</dt><dd>{int(it.owned)}</dd>
            <dt>Sell price</dt><dd>{gp(it.sell_price)}</dd>
            <dt>Buy price</dt><dd>{it.buy_price == null ? '—' : gp(it.buy_price)}</dd>
            {it.owned > 0 && (<><dt>Bank value</dt><dd>{gp(it.owned * it.sell_price)}</dd></>)}
          </dl>
          {it.sources.some((s) => s.kind === 'action') && (
            <button className="btn primary" onClick={() => nav(`/chains?item=${encodeURIComponent(it.id)}`)}>
              <GitBranch size={15} /> Open crafting chain
            </button>
          )}
          {it.equipment && Object.keys(it.equipment).length > 0 && (
            <div>
              <div className="section-title">Equipment</div>
              <dl className="kv">
                {Object.entries(it.equipment).filter(([, v]) => !isEmpty(v)).map(([k, v]) => (<Fragment key={k}><dt>{humanKey(k)}</dt><dd style={{ whiteSpace: 'pre-line' }}>{fmtValue(v)}</dd></Fragment>))}
              </dl>
            </div>
          )}
          <div>
            <div className="section-title">Sources ({it.sources.length})</div>
            {!it.sources.length ? <div className="faint small">No known source.</div> : (
              <div className="list">
                {it.sources.map((s, i) => (
                  <div key={`${s.kind}${s.id}${i}`} className="list-row">
                    {s.skill && isKnownSkill(s.skill) ? <SkillIcon skill={s.skill} size={20} /> : <span className="badge">{s.kind}</span>}
                    <span className="grow ellipsis">{s.name}</span>
                    {s.qty != null && <span className="tnum muted small">×{num(s.qty, 2)}</span>}
                    {s.chance != null && <span className="tnum muted small" style={{ width: 52, textAlign: 'right' }}>{frac(s.chance, s.chance < 0.01 ? 2 : 1)}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div className="section-title">Used in ({it.uses.length})</div>
            {!it.uses.length ? <div className="faint small">Not used in any recipe.</div> : (
              <div className="list">
                {it.uses.map((u, i) => (
                  <div key={`${u.kind}${u.id}${i}`} className="list-row">
                    {u.skill && isKnownSkill(u.skill) ? <SkillIcon skill={u.skill} size={20} /> : <span className="badge">{u.kind}</span>}
                    <span className="grow ellipsis">
                      {u.kind === 'action' ? <a href={`/chains?action=${encodeURIComponent(u.id)}`} onClick={(e) => (e.preventDefault(), nav(`/chains?action=${encodeURIComponent(u.id)}`))}>{u.name}</a> : u.name}
                    </span>
                    {u.qty != null && <span className="tnum muted small">×{num(u.qty, 2)}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}

function isEmpty(v: unknown): boolean {
  return v == null || v === '' || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0);
}
function humanKey(k: string): string {
  return k.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}
/** Equipment stats can be numbers, strings, lists or nested objects; show them readably. */
function fmtValue(v: unknown): string {
  if (v == null) return '—';
  if (typeof v === 'number') return num(v, 2);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(fmtValue).join(', ');
  return Object.entries(v as Record<string, unknown>)
    .filter(([, x]) => !isEmpty(x))
    .map(([k, x]) => `${humanKey(k)}: ${fmtValue(x)}`)
    .join('\n');
}
