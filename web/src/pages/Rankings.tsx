import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { api } from '../api/client';
import { useMeta } from '../lib/app';
import { useAsync } from '../lib/useAsync';
import { compact, gp, gph, hours } from '../lib/format';
import { Card, DataTable, Empty, ErrorBox, ItemName, PageHead, SkeletonRows, SkillIcon, Switch } from '../components/ui';
import { HBarChart } from '../components/charts';

export default function Rankings() {
  const { meta, revision } = useMeta();
  const [tab, setTab] = useState<'chains' | 'upgrades'>('chains');
  const [skill, setSkill] = useState('');
  return (
    <div className="page">
      <PageHead title="Rankings" sub="The best gold per hour you can make with your setup, and which upgrades pay for themselves fastest." />
      <div className="row between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="tabs" role="tablist" style={{ borderBottom: 0 }}>
          <button role="tab" aria-selected={tab === 'chains'} className={tab === 'chains' ? 'on' : ''} onClick={() => setTab('chains')}>Best chains</button>
          <button role="tab" aria-selected={tab === 'upgrades'} className={tab === 'upgrades' ? 'on' : ''} onClick={() => setTab('upgrades')}>Upgrades</button>
        </div>
        <select className="select" value={skill} onChange={(e) => setSkill(e.target.value)} aria-label="Filter by skill" style={{ width: 200 }}>
          <option value="">All skills</option>
          {(meta?.skills ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      {tab === 'chains' ? <Chains skill={skill} revision={revision} /> : <Upgrades skill={skill} revision={revision} />}
    </div>
  );
}

function Chains({ skill, revision }: { skill: string; revision: number }) {
  const nav = useNavigate();
  const [locked, setLocked] = useState(false);
  const [top, setTop] = useState(30);
  const r = useAsync(() => api.rank({ skill: skill || undefined, top, include_locked: locked }), [skill, top, locked, revision]);
  return (
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)' }}>
      <Card
        title="Best gp/h per product"
        sub={r.data ? `${r.data.length} chains` : undefined}
        actions={
          <>
            <Switch checked={locked} onChange={setLocked} label="Include locked" />
            <select className="select sm" value={top} onChange={(e) => setTop(Number(e.target.value))} aria-label="How many">
              {[10, 30, 100, 500].map((n) => <option key={n} value={n}>Top {n}</option>)}
            </select>
          </>
        }
        flush
      >
        {r.error ? (
          <div style={{ padding: '0 16px 16px' }}><ErrorBox error={r.error} onRetry={r.reload} /></div>
        ) : !r.data ? (
          <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={10} /></div>
        ) : (
          <DataTable
            rows={r.data.map((x, i) => ({ ...x, i }))}
            rowKey={(x) => x.root_action}
            initialSort={{ key: 'gph', dir: 'desc' }}
            onRowClick={(x) => nav(`/chains?action=${encodeURIComponent(x.root_action)}`)}
            rowClass={(x) => (x.locked ? 'dim' : '')}
            maxHeight="calc(100vh - 300px)"
            empty={<Empty title="No chains">Nothing craftable for this filter with your current levels.</Empty>}
            columns={[
              { key: 'i', label: '#', num: true, sort: (x) => x.i, render: (x) => x.i + 1, width: 40 },
              { key: 'name', label: 'Product', sort: (x) => x.target.name, render: (x) => <span className="row"><ItemName name={x.target.name} icon={x.target.icon} />{x.locked && <Lock size={12} className="faint" />}</span> },
              { key: 'skill', label: 'Skill', sort: (x) => x.skill, render: (x) => <span className="row gap-4"><SkillIcon skill={x.skill} size={16} />{x.skill}</span> },
              { key: 'gph', label: 'gp/h', num: true, sort: (x) => x.gold_per_hour, render: (x) => <strong style={{ fontWeight: 600 }}>{compact(x.gold_per_hour)}</strong> },
              { key: 'uph', label: 'Units/h', num: true, sort: (x) => x.units_per_hour, render: (x) => compact(x.units_per_hour) },
              { key: 'b', label: 'Bottleneck', render: (x) => <span className="muted small ellipsis" style={{ display: 'inline-block', maxWidth: 220, verticalAlign: 'middle' }} title={x.bottleneck ?? ''}>{x.bottleneck}</span> },
            ]}
          />
        )}
      </Card>
      <Card title="Top 12 at a glance">
        {r.data?.length ? (
          <HBarChart
            data={r.data.slice(0, 12).map((x, i) => ({ key: x.root_action, label: x.target.name, value: x.gold_per_hour, highlight: i === 0, dim: x.locked }))}
            labelW={170}
            onClick={(d) => nav(`/chains?action=${encodeURIComponent(d.key)}`)}
          />
        ) : r.data ? (
          <Empty title="Nothing to chart" />
        ) : (
          <SkeletonRows rows={8} h={20} />
        )}
      </Card>
    </div>
  );
}

function Upgrades({ skill, revision }: { skill: string; revision: number }) {
  const [all, setAll] = useState(false);
  const u = useAsync(() => api.upgrades({ skill: skill || undefined, all }), [skill, all, revision]);
  return (
    <Card title="Upgrade payback" sub="gold cost ÷ extra gold per hour" actions={<Switch checked={all} onChange={setAll} label="Show unavailable" />} flush>
      {u.error ? (
        <div style={{ padding: '0 16px 16px' }}><ErrorBox error={u.error} onRetry={u.reload} /></div>
      ) : !u.data ? (
        <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={8} /></div>
      ) : (
        <DataTable
          rows={u.data}
          rowKey={(x) => x.id}
          initialSort={{ key: 'pb', dir: 'asc' }}
          rowClass={(x) => (x.available ? '' : 'dim')}
          empty={<Empty title="No upgrades">Everything for this filter is already owned.</Empty>}
          columns={[
            { key: 'name', label: 'Upgrade', sort: (x) => x.name, render: (x) => <ItemName name={x.name} icon={x.icon} /> },
            { key: 'skill', label: 'Skill', sort: (x) => x.skill, render: (x) => <span className="row gap-4"><SkillIcon skill={x.skill} size={16} />{x.skill}</span> },
            { key: 'cost', label: 'Cost', num: true, sort: (x) => x.cost, render: (x) => gp(x.cost) },
            { key: 'gain', label: 'Extra gp/h', num: true, sort: (x) => x.gain_per_hour, render: (x) => <span className={x.gain_per_hour > 0 ? 'pos' : 'faint'}>{gph(x.gain_per_hour)}</span> },
            { key: 'pb', label: 'Payback', num: true, sort: (x) => x.payback_hours, render: (x) => <strong style={{ fontWeight: 600 }}>{x.payback_hours == null ? '—' : hours(x.payback_hours)}</strong> },
            { key: 'av', label: '', render: (x) => (x.available ? <span className="badge success">available</span> : <span className="badge">locked</span>) },
          ]}
        />
      )}
    </Card>
  );
}
