import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Dices, GitBranch, Lock } from 'lucide-react';
import { api } from '../api/client';
import { useMeta } from '../lib/app';
import { useAsync, useDebounced } from '../lib/useAsync';
import { compact, gph, hours, int, seconds } from '../lib/format';
import type { SkillReportRow } from '../api/types';
import { Card, DataTable, Empty, ErrorBox, ItemName, PageHead, SkeletonRows, SkillIcon, StatCard, Switch } from '../components/ui';

export default function Skills() {
  const { meta, revision } = useMeta();
  const params = useParams();
  const nav = useNavigate();
  const skills = meta?.skills ?? [];
  const skill = params.skill ?? skills[0] ?? 'Woodcutting';
  const catalog = useAsync(() => api.skills(), [revision]);
  const cur = catalog.data?.find((s) => s.id === skill);
  const [target, setTarget] = useState<number | ''>('');
  const [showLocked, setShowLocked] = useState(true);
  const effTarget = target === '' ? Math.min(meta?.level_cap ?? 99, (cur?.level ?? 1) + 1) : target;
  const dTarget = useDebounced(effTarget, 350);
  const report = useAsync(() => api.skillReport(skill, dTarget), [skill, dTarget, revision]);

  const rows = (report.data?.rows ?? []).filter((r) => showLocked || !r.locked);
  const unlocked = (report.data?.rows ?? []).filter((r) => !r.locked);
  const bestXp = unlocked.reduce<SkillReportRow | null>((b, r) => (!b || r.xp_per_hour > b.xp_per_hour ? r : b), null);
  const bestGp = unlocked.reduce<SkillReportRow | null>(
    (b, r) => (!b || (r.chain_gold_per_hour ?? r.gold_per_hour_raw) > (b.chain_gold_per_hour ?? b.gold_per_hour_raw) ? r : b),
    null,
  );

  return (
    <div className="page">
      <PageHead title="Skills" sub="Every action of a skill with your current setup: speed, XP, gold and time to a target level." />
      <div className="chips" role="tablist" aria-label="Skill">
        {skills.map((s) => (
          <button key={s} role="tab" aria-selected={s === skill} className={`chip ${s === skill ? 'on' : ''}`} onClick={() => nav(`/skills/${s}`)} style={{ height: 30, paddingLeft: 5 }}>
            <SkillIcon skill={s} src={catalog.data?.find((c) => c.id === s)?.icon} size={20} />
            {s}
            <span className="count">{catalog.data?.find((c) => c.id === s)?.level ?? ''}</span>
          </button>
        ))}
      </div>

      <div className="grid grid-4">
        <StatCard label={<><SkillIcon skill={skill} size={16} /> {skill}</>} value={report.data ? `Level ${report.data.level}` : '—'} sub={report.data ? `${int(report.data.xp)} XP` : ' '} loading={!report.data && !report.error} accent />
        <StatCard label="Best XP/h" value={bestXp ? compact(bestXp.xp_per_hour) : '—'} sub={bestXp?.name ?? ' '} loading={!report.data && !report.error} />
        <StatCard label="Best gp/h" value={bestGp ? gph(bestGp.chain_gold_per_hour ?? bestGp.gold_per_hour_raw) : '—'} sub={bestGp?.name ?? ' '} loading={!report.data && !report.error} />
        <div className="card stat-card">
          <label className="stat-label" htmlFor="target-level">Target level</label>
          <div className="row">
            <input
              id="target-level"
              className="input num"
              type="number"
              min={1}
              max={meta?.level_cap ?? 99}
              value={target === '' ? effTarget : target}
              onChange={(e) => setTarget(e.target.value === '' ? '' : Math.max(1, Math.min(meta?.level_cap ?? 99, Number(e.target.value))))}
              style={{ width: 90 }}
            />
            <button className="btn sm ghost" onClick={() => setTarget(meta?.level_cap ?? 99)}>Max</button>
          </div>
          <div className="stat-sub">{bestXp?.hours_to_target != null ? `${hours(bestXp.hours_to_target)} with ${bestXp.name}` : ' '}</div>
        </div>
      </div>

      <Card
        title="Actions"
        sub={report.data ? `${unlocked.length} of ${report.data.rows.length} unlocked` : undefined}
        actions={<Switch checked={showLocked} onChange={setShowLocked} label="Show locked" />}
        flush
      >
        {report.error ? (
          <div style={{ padding: '0 16px 16px' }}><ErrorBox error={report.error} onRetry={report.reload} /></div>
        ) : !report.data ? (
          <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={10} /></div>
        ) : (
          <DataTable
            rows={rows}
            rowKey={(r) => r.action_id}
            initialSort={{ key: 'lvl', dir: 'asc' }}
            onRowClick={(r) => nav(`/chains?action=${encodeURIComponent(r.action_id)}`)}
            rowClass={(r) => (r.locked ? 'dim' : '')}
            maxHeight="calc(100vh - 360px)"
            empty={<Empty title="No actions" />}
            columns={[
              {
                key: 'name', label: 'Action', sort: (r) => r.name,
                render: (r) => (
                  <span className="row">
                    <ItemName name={r.name} icon={r.icon ?? r.outputs_per_hour?.[0]?.icon} />
                    {r.locked && <Lock size={12} className="faint" aria-label="locked" />}
                  </span>
                ),
              },
              { key: 'lvl', label: 'Lvl', num: true, sort: (r) => r.level_req, render: (r) => r.level_req },
              { key: 'secs', label: 'Time', num: true, sort: (r) => r.interval_s, render: (r) => seconds(r.interval_s) },
              { key: 'xph', label: 'XP/h', num: true, sort: (r) => r.xp_per_hour, render: (r) => compact(r.xp_per_hour) },
              { key: 'out', label: 'Output/h', render: (r) => <span className="muted small">{r.outputs_per_hour?.slice(0, 2).map((o) => `${compact(o.qty)} ${o.name}`).join(', ')}</span> },
              { key: 'raw', label: 'gp/h raw', num: true, sort: (r) => r.gold_per_hour_raw, render: (r) => compact(r.gold_per_hour_raw), title: 'Selling the outputs, ignoring input costs' },
              {
                key: 'chain', label: 'Chain gp/h', num: true, sort: (r) => r.chain_gold_per_hour, title: 'Best whole chain (making or buying every input)',
                render: (r) => r.chain_gold_per_hour == null ? <span className="faint">—</span> : <strong className={r.chain_gold_per_hour < 0 ? 'neg' : ''} style={{ fontWeight: 600 }}>{compact(r.chain_gold_per_hour)}</strong>,
              },
              { key: 'bott', label: 'Bottleneck', render: (r) => <span className="muted small ellipsis" style={{ display: 'inline-block', maxWidth: 200 }} title={r.chain_bottleneck ?? ''}>{r.chain_bottleneck ?? ''}</span> },
              { key: 'hrs', label: `To ${dTarget}`, num: true, sort: (r) => r.hours_to_target, render: (r) => hours(r.hours_to_target) },
              {
                key: 'go', label: '', width: 72,
                render: (r) => (
                  <span className="row gap-4" onClick={(e) => e.stopPropagation()}>
                    <button className="icon-btn sm" title="Open in Chains" aria-label={`Open ${r.name} in Chains`} onClick={() => nav(`/chains?action=${encodeURIComponent(r.action_id)}`)}><GitBranch size={14} /></button>
                    <button className="icon-btn sm" title="Simulate" aria-label={`Simulate ${r.name}`} onClick={() => nav(`/simulator?action=${encodeURIComponent(r.action_id)}`)}><Dices size={14} /></button>
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
    </div>
  );
}
