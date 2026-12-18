import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, CircleDashed } from 'lucide-react';
import { api } from '../api/client';
import { useMeta } from '../lib/app';
import { useAsync, useDebounced } from '../lib/useAsync';
import { ago, int, pct } from '../lib/format';
import type { CompletionEntry } from '../api/types';
import { Bar, Card, Empty, ErrorBox, ItemIcon, PageHead, Ring, SearchInput, Segmented, Skeleton, SkeletonRows } from '../components/ui';

type Status = 'all' | 'done' | 'missing';

export default function Completion() {
  const { revision } = useMeta();
  const [params, setParams] = useSearchParams();
  const summary = useAsync(() => api.completion(), [revision]);
  const cat = params.get('cat') ?? summary.data?.categories[0]?.id ?? '';
  const [status, setStatus] = useState<Status>('missing');
  const [q, setQ] = useState('');
  const [grouped, setGrouped] = useState(true);
  const dq = useDebounced(q, 200);
  const detail = useAsync(() => api.completionCategory(cat, { status, q: dq || undefined }), [cat, status, dq, revision], !!cat);

  const groups = useMemo(() => {
    const m = new Map<string, CompletionEntry[]>();
    for (const e of detail.data?.entries ?? []) {
      const g = grouped ? e.group || 'Other' : '';
      if (!m.has(g)) m.set(g, []);
      m.get(g)!.push(e);
    }
    return [...m.entries()];
  }, [detail.data, grouped]);

  return (
    <div className="page">
      <PageHead
        title="Completion"
        sub={summary.data?.updated_at ? `Updated ${ago(summary.data.updated_at)} from your last import` : 'Progress toward 100% completion'}
      />
      {summary.error ? (
        <ErrorBox error={summary.error} onRetry={summary.reload} />
      ) : (
        <div className="grid" style={{ gridTemplateColumns: '220px minmax(0, 1fr)' }}>
          <div className="card stat-card accent" style={{ alignItems: 'center', justifyContent: 'center', gap: 10 }}>
            {summary.data ? (
              <Ring value={summary.data.overall_pct / 100} size={150} label={pct(summary.data.overall_pct)} sub="overall" />
            ) : (
              <Skeleton h={150} w={150} r={75} />
            )}
          </div>
          <div className="grid grid-auto" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
            {(summary.data?.categories ?? Array.from({ length: 6 }, () => null)).map((c, i) =>
              c ? (
                <button
                  key={c.id}
                  className="card stat-card"
                  onClick={() => setParams({ cat: c.id })}
                  style={{ cursor: 'pointer', textAlign: 'left', borderColor: c.id === cat ? 'var(--accent)' : undefined, boxShadow: c.id === cat ? '0 0 0 3px var(--accent-soft-2)' : undefined }}
                  aria-pressed={c.id === cat}
                >
                  <div className="row between">
                    <span className="stat-label">{c.name}</span>
                    <span className="badge accent">{pct(c.pct, 0)}</span>
                  </div>
                  <div className="stat-value" style={{ fontSize: 19 }}>
                    {int(c.done)} <span className="faint" style={{ fontSize: 13, fontWeight: 500 }}>/ {int(c.total)}{c.unit ? ` ${c.unit}` : ''}</span>
                  </div>
                  <Bar value={c.pct} max={100} tone={c.pct >= 100 ? 'success' : undefined} />
                </button>
              ) : (
                <Skeleton key={i} h={98} r={14} />
              ),
            )}
          </div>
        </div>
      )}

      {cat && (
        <Card
          title={detail.data?.name ?? summary.data?.categories.find((c) => c.id === cat)?.name ?? cat}
          sub={detail.data ? `${int(detail.data.done)} of ${int(detail.data.total)} done · showing ${int(detail.data.entries.length)}` : undefined}
          actions={
            <>
              <SearchInput value={q} onChange={setQ} placeholder="Filter…" width={200} />
              <Segmented<Status>
                size="sm"
                value={status}
                onChange={setStatus}
                options={[
                  { value: 'missing', label: 'Missing' },
                  { value: 'done', label: 'Done' },
                  { value: 'all', label: 'All' },
                ]}
              />
              <label className="check small">
                <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} />
                Group
              </label>
            </>
          }
        >
          {detail.error ? (
            <ErrorBox error={detail.error} onRetry={detail.reload} />
          ) : !detail.data ? (
            <SkeletonRows rows={8} />
          ) : !detail.data.entries.length ? (
            <Empty title={status === 'missing' ? 'Nothing missing here' : 'No entries'}>
              {status === 'missing' ? 'Every entry in this category is complete.' : 'Try a different filter.'}
            </Empty>
          ) : (
            <div className="col gap-16">
              {groups.map(([g, entries]) => (
                <div key={g}>
                  {g && (
                    <div className="section-title row">
                      {g} <span className="faint">{entries.filter((e) => e.done).length}/{entries.length}</span>
                    </div>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '2px 16px' }}>
                    {entries.map((e) => (
                      <div key={e.id} className="list-row" style={{ opacity: e.done ? 0.75 : 1 }} title={e.detail}>
                        <ItemIcon src={e.icon} name={e.name} size={24} />
                        <div className="grow">
                          <div className="ellipsis">{e.name}</div>
                          {(e.detail || e.progress != null) && (
                            <div className="row" style={{ gap: 6 }}>
                              {e.progress != null && !e.done && <div style={{ width: 60 }}><Bar value={e.progress} /></div>}
                              {e.detail && <span className="faint small ellipsis">{e.detail}</span>}
                            </div>
                          )}
                        </div>
                        {e.done ? <Check size={16} className="pos" aria-label="done" /> : <CircleDashed size={16} className="faint" aria-label="missing" />}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
