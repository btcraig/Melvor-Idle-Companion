import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Dices, GitBranch, Loader2, Play, X } from 'lucide-react';
import { api } from '../api/client';
import { compact, frac, gp, int, num } from '../lib/format';
import { specFromParams, specQuery, targetLabel } from '../lib/spec';
import type { ActivitySimResult, ChainSimResult, SimOutput, Stat } from '../api/types';
import { Card, DataTable, Empty, ErrorBox, ItemName, PageHead, Segmented, SkeletonRows, SkillIcon, StatCard, type Column } from '../components/ui';
import { Histogram } from '../components/charts';
import { Picker } from '../components/Picker';

type Mode = 'activity' | 'chain';

export default function Simulator() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const spec = useMemo(() => specFromParams(params), [params]);
  const action = params.get('action');
  const mode: Mode = (params.get('mode') as Mode) || (params.has('spec') || params.has('item') ? 'chain' : 'activity');
  const [hours, setHours] = useState(8);
  const [runs, setRuns] = useState(500);
  const [seed, setSeed] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error>();
  const [act, setAct] = useState<ActivitySimResult>();
  const [chn, setChn] = useState<ChainSimResult>();
  const [actName, setActName] = useState<string>('');

  const setMode = (m: Mode) => {
    const p = new URLSearchParams(params);
    p.set('mode', m);
    setParams(p, { replace: true });
  };

  useEffect(() => {
    setAct(undefined);
    setChn(undefined);
    setErr(undefined);
  }, [params]);

  const canRun = mode === 'activity' ? !!action : !!spec;
  const run = async () => {
    setBusy(true);
    setErr(undefined);
    const s = seed.trim() === '' ? undefined : Number(seed);
    try {
      if (mode === 'activity' && action) setAct(await api.simulateActivity({ action_id: action, hours, runs, seed: s }));
      else if (spec) setChn(await api.simulateChain({ ...spec, hours, runs, seed: s }));
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };

  const res = mode === 'activity' ? act : chn;

  return (
    <div className="page">
      <PageHead title="Simulator" sub="Monte Carlo runs of an activity or a whole chain: the spread of gold, XP and drops you can expect." />
      <Card>
        <div className="row-wrap" style={{ gap: 16, alignItems: 'flex-end' }}>
          <div className="field">
            <span className="label">Mode</span>
            <Segmented<Mode> value={mode} onChange={setMode} options={[{ value: 'activity', label: 'Activity' }, { value: 'chain', label: 'Chain' }]} />
          </div>
          <div className="field grow" style={{ minWidth: 280 }}>
            <span className="label">{mode === 'activity' ? 'Action' : 'Chain target'}</span>
            {mode === 'activity' ? (
              action ? (
                <span className="chip on" style={{ height: 34, alignSelf: 'flex-start', paddingRight: 4 }}>
                  <span className="mono">{actName || action}</span>
                  <button className="icon-btn sm" onClick={() => setParams({ mode: 'activity' })} aria-label="Clear action"><X size={13} /></button>
                </span>
              ) : (
                <Picker kinds={['action']} placeholder="Search an action…" width="100%" onPick={(p) => (setActName(p.name), setParams({ mode: 'activity', action: p.id }))} />
              )
            ) : spec ? (
              <span className="row">
                <span className="chip on" style={{ height: 34, paddingRight: 4 }}>
                  <span className="mono">{targetLabel(spec)}</span>
                  {(spec.buy?.length || Object.keys(spec.producers ?? {}).length) ? <span className="count">· custom choices</span> : null}
                  <button className="icon-btn sm" onClick={() => setParams({ mode: 'chain' })} aria-label="Clear chain"><X size={13} /></button>
                </span>
                <button className="btn ghost sm" onClick={() => nav(`/chains?${specQuery(spec)}`)}><GitBranch size={13} /> Edit in Chains</button>
              </span>
            ) : (
              <Picker placeholder="Search an item or action to chain…" width="100%" onPick={(p) => setParams(p.kind === 'item' ? { mode: 'chain', item: p.id } : { mode: 'chain', action: p.id })} />
            )}
          </div>
          <div className="field">
            <label className="label" htmlFor="sim-hours">Hours</label>
            <input id="sim-hours" className="input num" type="number" min={0.25} max={24} step={0.25} value={hours} onChange={(e) => setHours(Math.max(0.25, Math.min(24, Number(e.target.value) || 1)))} style={{ width: 84 }} />
          </div>
          <div className="field">
            <label className="label" htmlFor="sim-runs">Runs</label>
            <input id="sim-runs" className="input num" type="number" min={10} max={1000} step={50} value={runs} onChange={(e) => setRuns(Math.max(10, Math.min(1000, Number(e.target.value) || 100)))} style={{ width: 90 }} />
          </div>
          <div className="field">
            <label className="label" htmlFor="sim-seed">Seed</label>
            <input id="sim-seed" className="input num" type="number" placeholder="random" value={seed} onChange={(e) => setSeed(e.target.value)} style={{ width: 100 }} />
          </div>
          <button className="btn primary lg" onClick={run} disabled={!canRun || busy}>
            {busy ? <Loader2 size={16} className="spin" /> : <Play size={16} />}
            Run simulation
          </button>
        </div>
      </Card>

      {err && <ErrorBox error={err} title="Simulation failed" />}
      {busy && !res && (
        <div className="grid grid-2">
          <Card><SkeletonRows rows={6} /></Card>
          <Card><SkeletonRows rows={6} /></Card>
        </div>
      )}
      {!busy && !res && !err && (
        <Card>
          <Empty icon={<Dices size={22} />} title={canRun ? 'Ready to run' : mode === 'activity' ? 'Pick an action' : 'Pick a chain'}>
            {canRun
              ? `${int(runs)} runs of ${num(hours, 2)} hours each. Results show the distribution, not just the average.`
              : mode === 'activity'
                ? 'Search for an action, or open one from the Skills page.'
                : 'Search for an item, or press “Simulate this chain” on the Chains page to bring your choices along.'}
          </Empty>
        </Card>
      )}
      {res && <Results res={res} mode={mode} />}
    </div>
  );
}

function Results({ res, mode }: { res: ActivitySimResult | ChainSimResult; mode: Mode }) {
  const xpEntries = Object.entries(res.xp ?? {});
  const gold = res.gold;
  const isChain = mode === 'chain' && 'gold_per_hour' in res;
  const totalXp = xpEntries.reduce((a, [, s]) => a + s.mean, 0);
  return (
    <>
      <div className="grid grid-4">
        <StatCard label="Gold (median)" value={gp(gold.p50, true)} sub={`p5 ${compact(gold.p5)} · p95 ${compact(gold.p95)}`} accent />
        {isChain ? (
          <StatCard label="Gold per hour (median)" value={gp((res as ChainSimResult).gold_per_hour.p50, true)} sub={`p5 ${compact((res as ChainSimResult).gold_per_hour.p5)} · p95 ${compact((res as ChainSimResult).gold_per_hour.p95)}`} />
        ) : (
          <StatCard label="Actions (median)" value={compact((res as ActivitySimResult).actions?.p50)} sub={`p5 ${compact((res as ActivitySimResult).actions?.p5)} · p95 ${compact((res as ActivitySimResult).actions?.p95)}`} />
        )}
        <StatCard label="XP (mean, all skills)" value={compact(totalXp)} sub={xpEntries.map(([s]) => s).join(', ') || ' '} />
        <StatCard label="Runs" value={int(res.runs)} sub={`${num(res.hours, 2)} h each · ${int(res.time_ms)} ms`} />
      </div>

      <div className="grid grid-2">
        <Card title="Gold" sub={`mean ${gp(gold.mean, true)} · σ ${compact(gold.std)}`}>
          <Histogram hist={gold.histogram} markers={markers(gold)} fmt={(n) => compact(n)} label="Gold distribution" />
          <Percentiles s={gold} />
        </Card>
        {isChain ? (
          <Card title="Gold per hour" sub={`mean ${compact((res as ChainSimResult).gold_per_hour.mean)}`}>
            <Histogram hist={(res as ChainSimResult).gold_per_hour.histogram} markers={markers((res as ChainSimResult).gold_per_hour)} label="Gold per hour distribution" />
            <Percentiles s={(res as ChainSimResult).gold_per_hour} />
          </Card>
        ) : xpEntries[0] ? (
          <XpCard skill={xpEntries[0][0]} s={xpEntries[0][1]} />
        ) : null}
        {xpEntries.slice(isChain ? 0 : 1).map(([skill, s]) => (
          <XpCard key={skill} skill={skill} s={s} />
        ))}
      </div>

      <Card title="Outputs" sub="per run" flush>
        <OutputsTable rows={res.outputs ?? []} />
      </Card>
      {isChain && (res as ChainSimResult).inputs_used?.length > 0 && (
        <Card title="Inputs used" sub="per run" flush>
          <OutputsTable rows={(res as ChainSimResult).inputs_used as SimOutput[]} showP={false} />
        </Card>
      )}
    </>
  );
}

function XpCard({ skill, s }: { skill: string; s: Stat }) {
  return (
    <Card title={<span className="row"><SkillIcon skill={skill} size={18} /> {skill} XP</span>} sub={`mean ${compact(s.mean)}`}>
      <Histogram hist={s.histogram} markers={markers(s)} label={`${skill} XP distribution`} />
      <Percentiles s={s} />
    </Card>
  );
}

function markers(s: Stat) {
  return [
    { value: s.p5, label: 'p5' },
    { value: s.p50, label: 'p50' },
    { value: s.p95, label: 'p95' },
  ];
}

function Percentiles({ s }: { s: Stat }) {
  const cells: [string, number][] = [['min', s.min], ['p5', s.p5], ['p25', s.p25], ['p50', s.p50], ['p75', s.p75], ['p95', s.p95], ['max', s.max]];
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, marginTop: 10 }}>
      {cells.map(([k, v]) => (
        <div key={k} style={{ textAlign: 'center', padding: '5px 0', borderRadius: 6, background: k === 'p50' ? 'var(--accent-soft)' : 'var(--surface-2)' }}>
          <div className="faint" style={{ fontSize: 10.5, textTransform: 'uppercase', fontWeight: 600 }}>{k}</div>
          <div className="tnum" style={{ fontWeight: 600, fontSize: 12.5 }}>{compact(v)}</div>
        </div>
      ))}
    </div>
  );
}

function OutputsTable({ rows, showP = true }: { rows: SimOutput[]; showP?: boolean }) {
  const cols: Column<SimOutput>[] = [
    { key: 'name', label: 'Item', sort: (r: SimOutput) => r.name, render: (r: SimOutput) => <ItemName name={r.name} icon={r.icon} /> },
    { key: 'mean', label: 'Mean', num: true, sort: (r: SimOutput) => r.stat?.mean, render: (r: SimOutput) => num(r.stat?.mean, 1) },
    { key: 'p5', label: 'p5', num: true, sort: (r: SimOutput) => r.stat?.p5, render: (r: SimOutput) => compact(r.stat?.p5) },
    { key: 'p50', label: 'p50', num: true, sort: (r: SimOutput) => r.stat?.p50, render: (r: SimOutput) => compact(r.stat?.p50) },
    { key: 'p95', label: 'p95', num: true, sort: (r: SimOutput) => r.stat?.p95, render: (r: SimOutput) => compact(r.stat?.p95) },
    { key: 'max', label: 'Max', num: true, sort: (r: SimOutput) => r.stat?.max, render: (r: SimOutput) => compact(r.stat?.max) },
  ];
  if (showP)
    cols.push({
      key: 'p1', label: 'P(≥ 1)', num: true, sort: (r: SimOutput) => r.p_at_least_one,
      render: (r: SimOutput) => (
        <span className="row" style={{ justifyContent: 'flex-end' }}>
          <span className="bar" style={{ width: 54 }}><div style={{ width: `${(r.p_at_least_one ?? 0) * 100}%` }} /></span>
          <span style={{ width: 46 }}>{frac(r.p_at_least_one, r.p_at_least_one > 0.995 || r.p_at_least_one < 0.005 ? 1 : 0)}</span>
        </span>
      ),
    });
  return <DataTable rows={rows} rowKey={(r) => r.id} columns={cols} initialSort={{ key: 'mean', dir: 'desc' }} empty={<Empty title="No outputs" />} />;
}
