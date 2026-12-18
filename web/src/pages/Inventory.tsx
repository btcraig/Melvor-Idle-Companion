import { useMemo, useState } from 'react';
import { Coins, Package, Pencil } from 'lucide-react';
import { api } from '../api/client';
import { useMeta, useToast } from '../lib/app';
import { useAsync } from '../lib/useAsync';
import { ago, compact, date, gp, int, signed } from '../lib/format';
import type { InventoryItem } from '../api/types';
import { Card, DataTable, Empty, ErrorBox, ItemName, PageHead, SearchInput, SkeletonRows, StatCard, type Column } from '../components/ui';
import { LineChart } from '../components/charts';
import { useNavigate } from 'react-router-dom';

export default function Inventory() {
  const { revision } = useMeta();
  const [tab, setTab] = useState<'bank' | 'history'>('bank');
  const inv = useAsync(() => api.inventory({ sort: 'value', dir: 'desc' }), [revision]);
  const history = useAsync(() => api.inventoryHistory(), [revision]);

  return (
    <div className="page">
      <PageHead
        title="Inventory"
        sub={inv.data?.snapshot_at ? `Bank snapshot from ${date(inv.data.snapshot_at)} (${ago(inv.data.snapshot_at)})` : 'Your bank from the last import'}
      />
      <div className="grid grid-4">
        <StatCard label="Bank value" icon={<Package size={14} />} value={gp(inv.data?.total_value)} accent loading={!inv.data && !inv.error} sub={inv.data ? `${int(inv.data.items.length)} stacks` : ' '} />
        <StatCard label="Gold" icon={<Coins size={14} />} value={gp(inv.data?.gold)} loading={!inv.data && !inv.error} sub=" " />
        <StatCard
          label="Net worth"
          value={inv.data ? gp(inv.data.total_value + inv.data.gold) : '—'}
          loading={!inv.data && !inv.error}
          sub={history.data && history.data.length > 1 ? `${signed(history.data.at(-1)!.total_value + history.data.at(-1)!.gold - history.data.at(-2)!.total_value - history.data.at(-2)!.gold)} gp since previous` : ' '}
        />
        <div className="card stat-card">
          <div className="stat-label">Value trend</div>
          {history.data ? (
            <LineChart points={history.data.map((h) => ({ x: new Date(h.at).getTime(), y: h.total_value + h.gold }))} height={46} axes={false} label="Net worth sparkline" />
          ) : (
            <div className="faint small">{history.error ? 'unavailable' : ' '}</div>
          )}
        </div>
      </div>
      {inv.data?.currencies?.length ? (
        <div className="chips">
          {inv.data.currencies.map((c) => (
            <span key={c.id} className="chip" style={{ cursor: 'default' }}>
              <ItemName name={c.name} icon={c.icon} size={16} /> <span className="tnum" style={{ fontWeight: 600 }}>{int(c.qty)}</span>
            </span>
          ))}
        </div>
      ) : null}

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'bank'} className={tab === 'bank' ? 'on' : ''} onClick={() => setTab('bank')}>Bank</button>
        <button role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>History &amp; changes</button>
      </div>

      {tab === 'bank' ? <Bank inv={inv} /> : <History history={history} />}
    </div>
  );
}

function Bank({ inv }: { inv: ReturnType<typeof useAsync<Awaited<ReturnType<typeof api.inventory>>>> }) {
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const toast = useToast();
  const nav = useNavigate();

  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of inv.data?.items ?? []) for (const t of i.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [inv.data]);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (inv.data?.items ?? []).filter((i) => (!s || i.name.toLowerCase().includes(s)) && (!tag || i.tags?.includes(tag)));
  }, [inv.data, q, tag]);
  const shownValue = rows.reduce((a, r) => a + (r.value ?? 0), 0);

  const save = async (row: InventoryItem, qty: number) => {
    setEditing(null);
    if (!Number.isFinite(qty) || qty < 0 || qty === row.qty) return;
    try {
      const upd = await api.setInventoryQty(row.id, qty);
      inv.setData((d) => {
        const data = d!;
        const items = data.items.map((i) => (i.id === row.id ? { ...i, ...upd, edited: true } : i));
        return { ...data, items, total_value: items.reduce((a, b) => a + b.value, 0) };
      });
      toast('success', `${row.name} set to ${int(qty)}`, 'Manual correction kept until the next import.');
    } catch (e) {
      toast('error', 'Could not update quantity', (e as Error).message);
    }
  };

  const columns: Column<InventoryItem>[] = [
    { key: 'name', label: 'Item', sort: (r) => r.name, render: (r) => <ItemName name={r.name} icon={r.icon} size={24} onClick={() => nav(`/items?id=${encodeURIComponent(r.id)}`)} /> },
    { key: 'tags', label: 'Tags', render: (r) => <span className="row gap-4">{r.tags?.slice(0, 2).map((t) => <span key={t} className="badge">{t}</span>)}</span> },
    {
      key: 'qty',
      label: 'Qty',
      num: true,
      sort: (r) => r.qty,
      render: (r) =>
        editing === r.id ? (
          <input
            className="input sm num qty-edit"
            type="number"
            min={0}
            defaultValue={r.qty}
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => save(r, Number(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save(r, Number((e.target as HTMLInputElement).value));
              if (e.key === 'Escape') setEditing(null);
            }}
            aria-label={`Quantity of ${r.name}`}
          />
        ) : (
          <button className="link-btn inline-edit tnum row gap-4" style={{ justifyContent: 'flex-end', width: '100%' }} onClick={() => setEditing(r.id)} title="Click to correct the quantity">
            {r.edited && <Pencil size={11} className="faint" aria-label="edited" />}
            {int(r.qty)}
          </button>
        ),
    },
    { key: 'price', label: 'Sell price', num: true, sort: (r) => r.sell_price, render: (r) => gp(r.sell_price) },
    { key: 'value', label: 'Value', num: true, sort: (r) => r.value, render: (r) => <strong style={{ fontWeight: 600 }}>{gp(r.value)}</strong> },
  ];

  if (inv.error) return <ErrorBox error={inv.error} onRetry={inv.reload} />;
  return (
    <Card
      title="Bank"
      sub={inv.data ? `${int(rows.length)} shown · ${gp(shownValue, true)}` : undefined}
      actions={<SearchInput value={q} onChange={setQ} placeholder="Search bank…" width={240} />}
      flush
    >
      {tags.length > 0 && (
        <div className="chips" style={{ padding: '4px 16px 12px' }}>
          <button className={`chip ${!tag ? 'on' : ''}`} onClick={() => setTag(null)}>All</button>
          {tags.map(([t, n]) => (
            <button key={t} className={`chip ${tag === t ? 'on' : ''}`} onClick={() => setTag(tag === t ? null : t)}>
              {t} <span className="count">{n}</span>
            </button>
          ))}
        </div>
      )}
      {!inv.data ? (
        <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={10} /></div>
      ) : !inv.data.items.length ? (
        <Empty title="No bank data yet">Import your character to see your bank here.</Empty>
      ) : (
        <DataTable rows={rows} columns={columns} rowKey={(r) => r.id} initialSort={{ key: 'value', dir: 'desc' }} maxHeight="calc(100vh - 380px)" empty={<Empty title="No items match" />} />
      )}
    </Card>
  );
}

function History({ history }: { history: ReturnType<typeof useAsync<Awaited<ReturnType<typeof api.inventoryHistory>>>> }) {
  const snaps = history.data ?? [];
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const f = from || snaps.at(-2)?.at || '';
  const t = to || snaps.at(-1)?.at || '';
  const diff = useAsync(() => api.inventoryDiff(f || undefined, t || undefined), [f, t], snaps.length > 1);

  if (history.error) return <ErrorBox error={history.error} onRetry={history.reload} />;
  if (!history.data) return <SkeletonRows rows={6} />;
  if (snaps.length < 2)
    return <Card><Empty title="Not enough snapshots">Each import stores a snapshot. Import again later to compare.</Empty></Card>;

  return (
    <div className="col gap-16">
      <Card title="Value over snapshots" sub={`${snaps.length} snapshots`}>
        <LineChart points={snaps.map((h) => ({ x: new Date(h.at).getTime(), y: h.total_value }))} height={200} label="Bank value" />
      </Card>
      <Card
        title="Changes"
        sub={diff.data ? `gold ${signed(diff.data.gold_delta)} · value ${signed(diff.data.value_delta)} gp` : undefined}
        actions={
          <>
            <select className="select sm" value={f} onChange={(e) => setFrom(e.target.value)} aria-label="From snapshot">
              {snaps.map((s) => <option key={s.at} value={s.at}>{date(s.at)}</option>)}
            </select>
            <span className="faint">→</span>
            <select className="select sm" value={t} onChange={(e) => setTo(e.target.value)} aria-label="To snapshot">
              {snaps.map((s) => <option key={s.at} value={s.at}>{date(s.at)}</option>)}
            </select>
          </>
        }
        flush
      >
        {diff.error ? (
          <div style={{ padding: '0 16px 16px' }}><ErrorBox error={diff.error} onRetry={diff.reload} /></div>
        ) : !diff.data ? (
          <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={6} /></div>
        ) : (
          <DataTable
            rows={diff.data.items}
            rowKey={(r) => r.id}
            initialSort={{ key: 'vd', dir: 'desc' }}
            empty={<Empty title="No item changes between these snapshots" />}
            maxHeight={520}
            columns={[
              { key: 'name', label: 'Item', sort: (r) => r.name, render: (r) => <ItemName name={r.name} icon={r.icon} /> },
              { key: 'before', label: 'Before', num: true, sort: (r) => r.before, render: (r) => int(r.before) },
              { key: 'after', label: 'After', num: true, sort: (r) => r.after, render: (r) => int(r.after) },
              { key: 'delta', label: 'Change', num: true, sort: (r) => r.delta, render: (r) => <span className={r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}>{signed(r.delta, int)}</span> },
              { key: 'vd', label: 'Value change', num: true, sort: (r) => Math.abs(r.value_delta), render: (r) => <span className={r.value_delta > 0 ? 'pos' : r.value_delta < 0 ? 'neg' : ''}>{signed(r.value_delta, compact)} gp</span> },
            ]}
          />
        )}
      </Card>
    </div>
  );
}
