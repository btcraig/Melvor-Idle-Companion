import { Link, useNavigate } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, Coins, Download, Loader2, Package, Trophy } from 'lucide-react';
import { api } from '../api/client';
import { useImport, useMeta } from '../lib/app';
import { useAsync } from '../lib/useAsync';
import { ago, compact, date, gp, gph, int, signed } from '../lib/format';
import { Bar, Card, Empty, ErrorBox, ItemName, PageHead, Ring, Skeleton, SkeletonRows, SkillIcon, StatCard } from '../components/ui';
import { LineChart } from '../components/charts';

export default function Dashboard() {
  const { meta, revision } = useMeta();
  const imp = useImport();
  const nav = useNavigate();
  const skills = useAsync(() => api.skills(), [revision]);
  const completion = useAsync(() => api.completion(), [revision]);
  const inv = useAsync(() => api.inventory({ sort: 'value' }), [revision]);
  const history = useAsync(() => api.inventoryHistory(), [revision]);
  const enoughSnaps = (history.data?.length ?? 0) >= 2;
  const diff = useAsync(() => api.inventoryDiff(), [revision, enoughSnaps], enoughSnaps);
  const rank = useAsync(() => api.rank({ top: 5 }), [revision]);

  const li = meta?.last_import;
  const totalLevel = skills.data?.reduce((a, s) => a + s.level, 0);

  return (
    <div className="page">
      <PageHead
        title={li ? li.character : 'Welcome'}
        sub={
          li ? (
            <>
              Last import {ago(li.imported_at)} · <span title={li.save_path}>{date(li.imported_at)}</span>
            </>
          ) : (
            'No import yet. Import your character from the game to fill in levels, bank and completion.'
          )
        }
        actions={
          <button className="btn primary" onClick={() => imp.run()} disabled={imp.busy}>
            {imp.busy ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
            Import from game
          </button>
        }
      />

      <div className="grid grid-4">
        <div className="card stat-card accent" style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
          {completion.loading && !completion.data ? (
            <Skeleton h={86} w={86} r={43} />
          ) : (
            <Ring value={(completion.data?.overall_pct ?? 0) / 100} size={86} stroke={9} label={<span style={{ fontSize: 18 }}>{Math.round(completion.data?.overall_pct ?? 0)}%</span>} />
          )}
          <div className="col gap-4">
            <div className="stat-label">Overall completion</div>
            <div className="stat-sub">
              {completion.error ? 'unavailable' : `${completion.data?.categories.length ?? 0} categories`}
            </div>
            <Link to="/completion" className="small">View breakdown →</Link>
          </div>
        </div>
        <StatCard
          label="Bank value"
          icon={<Package size={14} />}
          value={gp(inv.data?.total_value, true)}
          sub={inv.data ? `${int(inv.data.items.length)} item stacks` : inv.error ? 'unavailable' : ' '}
          loading={inv.loading && !inv.data}
        />
        <StatCard
          label="Gold"
          icon={<Coins size={14} />}
          value={gp(inv.data?.gold, true)}
          sub={inv.data?.currencies?.length ? inv.data.currencies.map((c) => `${compact(c.qty)} ${c.name}`).join(' · ') : ' '}
          loading={inv.loading && !inv.data}
        />
        <StatCard
          label="Total level"
          icon={<Trophy size={14} />}
          value={totalLevel != null ? int(totalLevel) : '—'}
          sub={skills.data ? `of ${int(skills.data.length * (meta?.level_cap ?? 99))} across ${skills.data.length} skills` : ' '}
          loading={skills.loading && !skills.data}
        />
      </div>

      <Card title="Skills" sub="level and progress to next" actions={<Link to="/skills" className="btn ghost sm">Open skills</Link>}>
        {skills.error ? (
          <ErrorBox error={skills.error} onRetry={skills.reload} />
        ) : !skills.data ? (
          <div className="skill-grid">
            {Array.from({ length: 17 }, (_, i) => (
              <Skeleton key={i} h={62} r={10} />
            ))}
          </div>
        ) : (
          <div className="skill-grid">
            {[...skills.data].sort((a, b) => Number(a.kind === 'combat') - Number(b.kind === 'combat')).map((s) => {
              const prevXp = s.next_level_xp && s.level > 1 ? levelXp(s.level) : 0;
              const prog = s.level >= s.level_cap ? 1 : (s.xp - prevXp) / Math.max(1, s.next_level_xp - prevXp);
              return (
                <button key={s.id} className={`skill-tile ${s.kind === 'combat' ? 'combat' : ''}`} onClick={() => s.kind !== 'combat' && nav(`/skills/${s.id}`)} title={`${int(s.xp)} XP · next level at ${int(s.next_level_xp)}`}>
                  <div className="row">
                    <SkillIcon skill={s.id} src={s.icon} size={24} />
                    <span className="ellipsis" style={{ fontWeight: 550 }}>{s.name}</span>
                    <span className="lvl">
                      {s.level}
                      <small>/{s.level_cap}</small>
                    </span>
                  </div>
                  <Bar value={prog} tone={s.level >= s.level_cap ? 'success' : undefined} />
                </button>
              );
            })}
          </div>
        )}
      </Card>

      <div className="grid grid-3 collapse-md">
        <Card title="Top gp/h chains" actions={<Link to="/rankings" className="btn ghost sm">All rankings</Link>} flush>
          {rank.error ? (
            <div style={{ padding: '0 16px 16px' }}><ErrorBox error={rank.error} onRetry={rank.reload} /></div>
          ) : !rank.data ? (
            <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={5} /></div>
          ) : !rank.data.length ? (
            <Empty title="No chains available">Unlock more recipes or include locked ones in Rankings.</Empty>
          ) : (
            <div className="list" style={{ padding: '0 16px 10px' }}>
              {rank.data.map((r, i) => (
                <div key={r.root_action} className="list-row">
                  <span className="faint tnum" style={{ width: 16 }}>{i + 1}</span>
                  <span className="grow">
                    <ItemName name={r.target.name} icon={r.target.icon} sub={r.skill} onClick={() => nav(`/chains?action=${encodeURIComponent(r.root_action)}`)} />
                  </span>
                  <span className="tnum" style={{ fontWeight: 600 }}>{gph(r.gold_per_hour)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="Bank value over time" actions={<Link to="/inventory" className="btn ghost sm">Inventory</Link>}>
          {history.error ? (
            <ErrorBox error={history.error} onRetry={history.reload} />
          ) : !history.data ? (
            <Skeleton h={150} />
          ) : (
            <LineChart points={history.data.map((h) => ({ x: new Date(h.at).getTime(), y: h.total_value }))} height={170} fmt={(n) => compact(n)} label="Bank value over snapshots" />
          )}
        </Card>

        <Card title="Recent changes" sub={diff.data ? `${signed(diff.data.value_delta)} gp value` : undefined} flush>
          {history.data && !enoughSnaps ? (
            <Empty title="No changes yet">Changes between imports appear here after your second import.</Empty>
          ) : diff.error ? (
            <div style={{ padding: '0 16px 16px' }}><ErrorBox error={diff.error} onRetry={diff.reload} /></div>
          ) : !diff.data ? (
            <div style={{ padding: '0 16px 16px' }}><SkeletonRows rows={5} /></div>
          ) : !diff.data.items.length ? (
            <Empty title="No changes">Changes appear after your second import.</Empty>
          ) : (
            <div className="list" style={{ padding: '0 16px 10px' }}>
              {diff.data.items.slice(0, 7).map((d) => (
                <div key={d.id} className="list-row">
                  <span className="grow"><ItemName name={d.name} icon={d.icon} /></span>
                  <span className={`tnum ${d.delta > 0 ? 'pos' : 'neg'}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                    {d.delta > 0 ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                    {signed(d.delta)}
                  </span>
                  <span className="tnum muted small" style={{ width: 64, textAlign: 'right' }}>{signed(d.value_delta)} gp</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

// XP needed for a level (same formula as the server's xp.js) to show progress within the current level.
function levelXp(level: number) {
  let total = 0;
  for (let l = 1; l < Math.max(1, Math.min(level, 99)); l++) total += Math.floor(l + 300 * 2 ** (l / 7));
  return Math.floor(total / 4);
}
