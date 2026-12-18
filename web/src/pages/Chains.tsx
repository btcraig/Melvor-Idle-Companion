import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Check, ChevronDown, ChevronRight, Dices, GitBranch, Loader2, Lock, RotateCcw, Scale, ShoppingCart, Warehouse, Repeat, Timer,
} from 'lucide-react';
import { api } from '../api/client';
import { useMeta, useToast } from '../lib/app';
import { useAsync } from '../lib/useAsync';
import { compact, frac, gp, gph, num, seconds, signed } from '../lib/format';
import { applyChoice, applyChoices, normalize, specFromParams, specQuery, variantMatches } from '../lib/spec';
import type { ChainNode, ChainResult, ChainSpec, Choice, CompareResult } from '../api/types';
import { Card, DataTable, Empty, ErrorBox, ItemIcon, ItemName, PageHead, Segmented, Skeleton, SkeletonRows, SkillIcon, StatCard, Switch } from '../components/ui';
import { HBarChart, ShareBar } from '../components/charts';
import { Picker } from '../components/Picker';

const EXAMPLES = [
  { label: 'Emerald Bolts', item: 'EmeraldBolts' },
  { label: 'Steel Platebody', item: 'SteelPlatebody' },
  { label: 'Ruby Bolts', item: 'RubyBolts' },
];

export default function Chains() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const { revision } = useMeta();
  const toast = useToast();
  const spec = useMemo(() => specFromParams(params), [params]);
  const specKey = spec ? JSON.stringify(spec) : '';
  const targetKey = spec ? JSON.stringify(spec.target) : '';
  const chain = useAsync(() => api.chain(spec!), [specKey, revision], !!spec);

  const [cmp, setCmp] = useState<CompareResult>();
  const [cmpBusy, setCmpBusy] = useState(false);
  const [cmpErr, setCmpErr] = useState<Error>();
  const [includeLocked, setIncludeLocked] = useState(false);
  useEffect(() => {
    setCmp(undefined);
    setCmpErr(undefined);
  }, [targetKey]);

  const setSpec = (s: ChainSpec) => setParams(specQuery(s), { replace: true });
  const choose = (item: string, value: string) => spec && setSpec(applyChoice(spec, item, value));

  const compare = async () => {
    if (!spec) return;
    setCmpBusy(true);
    setCmpErr(undefined);
    try {
      const r = await api.compare({ ...spec, vary: 'auto', max_variants: 64, include_locked: includeLocked });
      setCmp(r);
      if (!r.variants.length) toast('info', 'No variants', 'Nothing in this chain can be made more than one way.');
    } catch (e) {
      setCmpErr(e as Error);
    } finally {
      setCmpBusy(false);
    }
  };

  const simulate = () => spec && nav(`/simulator?mode=chain&${specQuery(spec)}`);

  const data = chain.data;
  return (
    <div className="page">
      <PageHead
        title="Chains"
        sub="Full crafting chain for any item or action: gold per hour, bottleneck, and every make-or-buy choice."
        actions={<Picker onPick={(p) => setParams(p.kind === 'item' ? { item: p.id } : { action: p.id })} />}
      />

      {!spec ? (
        <Card>
          <Empty icon={<GitBranch size={22} />} title="Pick something to craft">
            Search for an item or action above. Every recipe with more than one way to get its inputs shows toggles you can flip and compare.
          </Empty>
          <div className="row" style={{ justifyContent: 'center', paddingBottom: 18 }}>
            {EXAMPLES.map((e) => (
              <button key={e.item} className="btn sm" onClick={() => setParams({ item: e.item })}>
                {e.label} <ArrowRight size={13} />
              </button>
            ))}
          </div>
        </Card>
      ) : chain.error && !data ? (
        <ErrorBox error={chain.error} title="Could not build this chain" onRetry={chain.reload} />
      ) : (
        <div className="chain-layout">
          <div className="col gap-16" style={{ minWidth: 0 }}>
            {chain.error && <ErrorBox error={chain.error} title="Could not apply that choice" onRetry={chain.reload} />}
            <ChainHeader data={data} loading={chain.loading} />
            <Summary data={data} />
            {(cmp || cmpErr || cmpBusy) && (
              <CompareCard
                cmp={cmp}
                err={cmpErr}
                busy={cmpBusy}
                choices={data?.choices ?? []}
                onApply={(c) => spec && setSpec(applyChoices(spec, c))}
                onClose={() => (setCmp(undefined), setCmpErr(undefined))}
              />
            )}
            <Steps data={data} />
            <Tree data={data} onChoose={choose} />
          </div>

          <div className="chain-side">
            <Card
              title="Choices"
              sub={data ? `${data.choices.length} item${data.choices.length === 1 ? '' : 's'} with options` : undefined}
              actions={
                spec && (spec.buy?.length || spec.stock?.length || Object.keys(spec.producers ?? {}).length) ? (
                  <button className="btn ghost sm" onClick={() => setSpec(normalize({ target: spec.target, sell_byproducts: spec.sell_byproducts }))} title="Back to the default choices">
                    <RotateCcw size={13} /> Reset
                  </button>
                ) : null
              }
            >
              {!data ? (
                <SkeletonRows rows={3} h={52} />
              ) : !data.choices.length ? (
                <div className="muted small">Every input in this chain has exactly one source, so there is nothing to toggle.</div>
              ) : (
                <div className="col" style={{ gap: 0 }}>
                  {data.choices.map((c) => (
                    <ChoiceRow key={c.item.id} c={c} onChange={(v) => choose(c.item.id, v)} disabled={chain.loading} />
                  ))}
                </div>
              )}
              <div className="col mt-16" style={{ gap: 10 }}>
                <Switch checked={spec.sell_byproducts !== false} onChange={(v) => setSpec({ ...spec, sell_byproducts: v })} label="Sell byproducts" />
                <Switch checked={includeLocked} onChange={setIncludeLocked} label="Include locked recipes in compare" />
                <button className="btn primary" onClick={compare} disabled={cmpBusy || !data}>
                  {cmpBusy ? <Loader2 size={15} className="spin" /> : <Scale size={15} />}
                  Compare all variants
                </button>
                <button className="btn" onClick={simulate} disabled={!data}>
                  <Dices size={15} /> Simulate this chain
                </button>
              </div>
            </Card>
            {data && data.bought.length > 0 && (
              <Card title="Bought inputs" sub={`${gph(data.summary.buy_cost_per_hour)} total`} flush>
                <div className="list" style={{ padding: '0 16px 8px' }}>
                  {data.bought.map((b) => (
                    <div key={b.id} className="list-row">
                      <span className="grow ellipsis" style={{ minWidth: 0 }} title={b.source === "stock" ? `${b.name} (from bank)` : b.name}><ItemName name={b.name} icon={b.icon} /></span>
                      <span className="tnum muted small">{compact(b.qty_per_hour)}/h</span>
                      <span className="tnum" style={{ width: 80, textAlign: 'right' }}>{compact(b.cost_per_hour)} gp</span>
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ChoiceRow({ c, onChange, disabled }: { c: Choice; onChange: (v: string) => void; disabled?: boolean }) {
  const cur = c.options.find((o) => o.value === c.current);
  return (
    <div className="choice">
      <div className="row between">
        <ItemName name={c.item.name} icon={c.item.icon} size={20} />
        {cur?.cost_note && <span className="faint small">{cur.cost_note}</span>}
      </div>
      <Segmented
        ariaLabel={`Source of ${c.item.name}`}
        value={c.current}
        onChange={(v) => !disabled && onChange(v)}
        options={c.options.map((o) => ({
          value: o.value,
          title: [o.label, o.skill, o.cost_note, o.locked ? 'locked with your current setup' : ''].filter(Boolean).join(' · '),
          label: (
            <>
              {o.value === 'buy' ? <ShoppingCart size={12} /> : o.value === 'stock' ? <Warehouse size={12} /> : o.skill ? <SkillIcon skill={o.skill} size={14} /> : null}
              {o.value === 'buy' ? 'Buy' : o.value === 'stock' ? 'From bank' : optionText(o, c)}
              {o.locked && <Lock size={11} />}
            </>
          ),
        }))}
      />
    </div>
  );
}

/** Compact label for a variant from its choices: "Headless Bolts: Ironsteel Bar · Emerald: Buy". */
function variantLabel(vc: Record<string, string>, varied: Choice[]): string {
  const byId = Object.fromEntries(varied.map((c) => [c.item.id, c]));
  return Object.entries(vc)
    .map(([item, v]) => {
      const c = byId[item];
      const name = c?.item.name ?? item.replace(/([a-z])([A-Z])/g, '$1 $2');
      const o = c?.options.find((x) => x.value === v);
      const what =
        v === 'buy' ? 'Buy' : v === 'stock' ? 'Bank' : o && c ? optionText(o, c) : (v.split(':')[1] ?? v).replace(/([a-z])([A-Z])/g, '$1 $2');
      return `${name}: ${what === name ? 'Make' : what}`;
    })
    .join(' · ');
}

/** Inputs of an option from its cost note: "0.97 Ironsteel Bar -> 27.3 Headless Bolts in 3.68s" -> "Ironsteel Bar". */
function optionInputs(o: Choice['options'][number]): string {
  const ins = (o.cost_note ?? '').split(' -> ')[0];
  if (!ins || ins === 'nothing') return '';
  return ins.split(' + ').map((t) => t.replace(/^[\d.,]+\s*/, '')).join(' + ');
}

/** Toggle text for an option. Recipes that would read the same (e.g. two Smithing recipes for Headless Bolts)
 *  are told apart by what they consume: "Iron Bar" vs "Ironsteel Bar". */
function optionText(o: Choice['options'][number], c: Choice): string {
  const short = shortLabel(o.label, c.item.name);
  const clash = c.options.some((x) => x !== o && x.value !== 'buy' && x.value !== 'stock' && shortLabel(x.label, c.item.name) === short);
  if (!clash) return short;
  const ins = optionInputs(o);
  if (ins) return ins;
  const m = o.label.match(/^(.*?)\s*\((.+)\)$/);
  return m ? m[1] : o.label;
}

/** "Headless Bolts (Iron Bar)" -> "Iron Bar" when the item name is redundant. */
function shortLabel(label: string, item: string): string {
  const m = label.match(/^(.*?)\s*\((.+)\)$/);
  if (m && (m[1] === item || item.startsWith(m[1]) || m[1].startsWith(item) || m[1].split(' ')[0] === item.split(' ')[0])) return m[2];
  return label;
}

function ChainHeader({ data, loading }: { data?: ChainResult; loading: boolean }) {
  if (!data) return <Skeleton h={44} />;
  return (
    <div className="row" style={{ gap: 12 }}>
      <ItemIcon src={data.target.icon} name={data.target.name} size={40} />
      <div className="grow">
        <h2 style={{ fontSize: 19 }}>{data.target.name}</h2>
        <div className="muted small mono">{data.root_action}</div>
      </div>
      {loading && <Loader2 size={18} className="spin faint" aria-label="Updating" />}
      {data.summary.locked_actions?.length > 0 && (
        <span className="badge warning" title={data.summary.locked_actions.join(', ')}>
          <Lock size={11} /> {data.summary.locked_actions.length} locked step{data.summary.locked_actions.length > 1 ? 's' : ''}
        </span>
      )}
    </div>
  );
}

function Summary({ data }: { data?: ChainResult }) {
  const s = data?.summary;
  const profitUnit = s ? (s.profit_per_unit ?? (s.units_per_hour ? s.gold_per_hour / s.units_per_hour : null)) : null;
  return (
    <>
      <div className="grid grid-4">
        <StatCard
          label="Gold per hour"
          value={s ? <span className={s.gold_per_hour < 0 ? 'neg' : ''}>{gph(s.gold_per_hour)}</span> : '—'}
          sub={s ? `${compact(s.output_value_per_hour)} sold − ${compact(s.buy_cost_per_hour)} bought${s.byproduct_value_per_hour ? ` + ${compact(s.byproduct_value_per_hour)} byproducts` : ''}` : ' '}
          loading={!s}
          accent
        />
        <StatCard label="Profit per unit" value={profitUnit != null ? gp(profitUnit) : '—'} sub={s ? `${gp(s.profit_per_action)} per action` : ' '} loading={!s} />
        <StatCard label="Units per hour" value={s ? compact(s.units_per_hour) : '—'} sub={s ? `${seconds(s.seconds_per_unit)} per unit · ${compact(s.actions_per_hour)} actions/h` : ' '} loading={!s} />
        <StatCard label={<><Timer size={13} /> Bottleneck</>} value={<span style={{ fontSize: 15, lineHeight: 1.3, display: 'block' }}>{s?.bottleneck ?? 'None'}</span>} loading={!s} sub={data?.limits?.[0] ? `${data.limits[0].name}: ${compact(data.limits[0].per_hour)}/h` : ' '} />
      </div>
      {s && Object.keys(s.xp_per_hour ?? {}).length > 0 && (
        <div className="row-wrap">
          {Object.entries(s.xp_per_hour)
            .sort((a, b) => b[1] - a[1])
            .map(([skill, xp]) => (
              <span key={skill} className="chip" style={{ cursor: 'default', paddingLeft: 4 }}>
                <SkillIcon skill={skill} size={18} /> {skill} <span className="tnum" style={{ fontWeight: 600, color: 'var(--text)' }}>{compact(xp)} XP/h</span>
              </span>
            ))}
        </div>
      )}
    </>
  );
}

function Steps({ data }: { data?: ChainResult }) {
  if (!data) return <Card title="Steps"><SkeletonRows rows={4} /></Card>;
  return (
    <Card title="Steps" sub="share of active time per action" flush>
      <div style={{ padding: '2px 16px 12px' }}>
        <ShareBar parts={data.steps.map((s) => ({ key: s.action_id, label: s.name, share: s.active_share }))} />
      </div>
      <DataTable
        rows={data.steps}
        rowKey={(r) => r.action_id}
        initialSort={{ key: 'share', dir: 'desc' }}
        rowClass={(r) => (r.locked ? 'dim' : '')}
        columns={[
          { key: 'name', label: 'Action', sort: (r) => r.name, render: (r) => <span className="row"><ItemName name={r.name} icon={r.icon} />{r.locked && <Lock size={12} className="faint" />}</span> },
          { key: 'skill', label: 'Skill', sort: (r) => r.skill, render: (r) => <span className="row gap-4"><SkillIcon skill={r.skill} size={16} />{r.skill}</span> },
          { key: 'cpu', label: 'Per unit', num: true, sort: (r) => r.count_per_unit, render: (r) => num(r.count_per_unit, 2), title: 'Actions per unit of the target' },
          { key: 'ph', label: 'Per hour', num: true, sort: (r) => r.per_hour, render: (r) => compact(r.per_hour) },
          {
            key: 'share', label: 'Time share', num: true, sort: (r) => r.active_share, width: 150,
            render: (r) => (
              <span className="row" style={{ justifyContent: 'flex-end' }}>
                <span style={{ width: 60 }} className="bar"><div style={{ width: `${r.active_share * 100}%` }} /></span>
                <span style={{ width: 42 }}>{frac(r.active_share, 0)}</span>
              </span>
            ),
          },
        ]}
      />
    </Card>
  );
}

function Tree({ data, onChoose }: { data?: ChainResult; onChoose: (item: string, v: string) => void }) {
  const [allOpen, setAllOpen] = useState(true);
  const [gen, setGen] = useState(0);
  if (!data) return <Card title="Recipe tree"><SkeletonRows rows={5} /></Card>;
  const choiceMap = Object.fromEntries(data.choices.map((c) => [c.item.id, c]));
  return (
    <Card
      title="Recipe tree"
      sub="quantities per target action"
      actions={
        <button className="btn ghost sm" onClick={() => (setAllOpen(!allOpen), setGen(gen + 1))}>
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      }
    >
      <div className="tree">
        <TreeNode key={gen} node={data.tree} depth={0} defaultOpen={allOpen} choiceMap={choiceMap} onChoose={onChoose} />
      </div>
    </Card>
  );
}

function TreeNode({
  node, depth, defaultOpen, choiceMap, onChoose,
}: {
  node: ChainNode;
  depth: number;
  defaultOpen: boolean;
  choiceMap: Record<string, Choice>;
  onChoose: (item: string, v: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen || depth < 1);
  const kids = node.children ?? [];
  const choice = node.item ? choiceMap[node.item.id] : undefined;
  const src = node.source;
  return (
    <div>
      <div className="tree-node">
        {kids.length ? (
          <button className="tree-toggle" onClick={() => setOpen(!open)} aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        ) : (
          <span className="tree-spacer" />
        )}
        <ItemIcon src={node.item?.icon} name={node.item?.name ?? node.action_name} size={22} />
        <span className="tnum" style={{ fontWeight: 600, minWidth: 44 }}>{num(node.qty, node.qty < 10 ? 2 : 1)}×</span>
        <span className="ellipsis" style={{ fontWeight: depth === 0 ? 600 : 450 }}>{node.item?.name ?? node.action_name}</span>
        <span className="grow" />
        {src === 'action' && node.skill && !choice && (
          <span className="badge" title={node.action_id}>
            <SkillIcon skill={node.skill} size={12} /> {node.action_name ?? node.action_id}
            {node.passive && ' · passive'}
          </span>
        )}
        {src === 'buy' && !choice && <span className="badge accent"><ShoppingCart size={11} /> Buy</span>}
        {src === 'stock' && !choice && <span className="badge"><Warehouse size={11} /> Bank</span>}
        {src === 'loop' && <span className="badge warning"><Repeat size={11} /> Loop</span>}
        {node.repeat && <span className="badge" title="Appears elsewhere in the tree">repeat</span>}
        {choice && (
          <select
            className="select sm"
            style={{ width: 'auto', maxWidth: 170 }}
            value={choice.current}
            onChange={(e) => onChoose(choice.item.id, e.target.value)}
            aria-label={`Source of ${choice.item.name}`}
          >
            {choice.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.value === 'buy' ? 'Buy' : o.value === 'stock' ? 'From bank' : `${o.label}${optionInputs(o) ? ` · ${optionInputs(o)}` : ''}`}
                {o.locked ? ' (locked)' : ''}
              </option>
            ))}
          </select>
        )}
      </div>
      {open && kids.length > 0 && (
        <div className="tree-children">
          {kids.map((k, i) => (
            <TreeNode key={`${k.item?.id ?? k.action_id}-${i}`} node={k} depth={depth + 1} defaultOpen={defaultOpen} choiceMap={choiceMap} onChoose={onChoose} />
          ))}
        </div>
      )}
    </div>
  );
}

function CompareCard({
  cmp, err, busy, choices, onApply, onClose,
}: {
  cmp?: CompareResult;
  err?: Error;
  busy: boolean;
  choices: Choice[];
  onApply: (c: Record<string, string>) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  return (
    <Card
      title="Variant comparison"
      sub={cmp ? `${cmp.variants.length} variants across ${cmp.varied.length} choice${cmp.varied.length === 1 ? '' : 's'}` : undefined}
      actions={
        <>
          <Segmented size="sm" value={view} onChange={setView} options={[{ value: 'chart', label: 'Chart' }, { value: 'table', label: 'Table' }]} />
          <button className="btn ghost sm" onClick={onClose}>Close</button>
        </>
      }
    >
      {err ? (
        <ErrorBox error={err} title="Compare failed" />
      ) : !cmp ? (
        busy ? <SkeletonRows rows={5} h={22} /> : null
      ) : !cmp.variants.length ? (
        <Empty title="No variants">Nothing in this chain can be obtained more than one way.</Empty>
      ) : view === 'chart' ? (
        <div className="col">
          <HBarChart
            data={cmp.variants.map((v, i) => ({
              key: String(i),
              label: variantLabel(v.choices, cmp.varied) || v.label,
              value: v.gold_per_hour,
              highlight: i === cmp.best_index,
              dim: v.locked,
              tag: i === cmp.best_index ? 'best' : variantMatches(v.choices, choices) ? 'current' : undefined,
              sub: v.delta_vs_best ? `${signed(v.delta_vs_best)} vs best` : undefined,
              note: v.locked ? 'uses a locked recipe' : undefined,
            }))}
            fmt={(n) => compact(n)}
            stacked
            onClick={(d) => onApply(cmp.variants[Number(d.key)].choices)}
          />
          <div className="faint small">gp/h per variant; the best is highlighted. Click a bar to apply that variant.</div>
        </div>
      ) : (
        <DataTable
          rows={cmp.variants.map((v, i) => ({ ...v, i }))}
          rowKey={(r) => String(r.i)}
          initialSort={{ key: 'gph', dir: 'desc' }}
          rowClass={(r) => (r.i === cmp.best_index ? 'best' : r.locked ? 'dim' : '')}
          maxHeight={420}
          columns={[
            { key: 'rank', label: '#', num: true, sort: (r) => r.i, render: (r) => r.i + 1, width: 36 },
            {
              key: 'label', label: 'Variant', sort: (r) => r.label,
              render: (r) => (
                <span className="row" style={{ alignItems: 'flex-start', minWidth: 300, flexWrap: 'wrap', gap: 6 }}>
                  <span style={{ whiteSpace: 'normal' }} title={r.label}>{variantLabel(r.choices, cmp.varied) || r.label}</span>
                  {r.i === cmp.best_index && <span className="badge accent">best</span>}
                  {variantMatches(r.choices, choices) && <span className="badge success"><Check size={10} /> current</span>}
                  {r.locked && <Lock size={12} className="faint" />}
                </span>
              ),
            },
            { key: 'gph', label: 'gp/h', num: true, sort: (r) => r.gold_per_hour, render: (r) => <strong style={{ fontWeight: 600 }}>{compact(r.gold_per_hour)}</strong> },
            { key: 'delta', label: 'Δ vs best', num: true, sort: (r) => r.delta_vs_best, render: (r) => (r.delta_vs_best === 0 ? <span className="faint">—</span> : <span className="neg">{signed(r.delta_vs_best)}</span>) },
            { key: 'ppu', label: 'Profit/unit', num: true, sort: (r) => r.profit_per_unit, render: (r) => num(r.profit_per_unit, 1) },
            { key: 'uph', label: 'Units/h', num: true, sort: (r) => r.units_per_hour, render: (r) => compact(r.units_per_hour) },
            { key: 'xp', label: 'XP/h', num: true, sort: (r) => r.xp_per_hour_total, render: (r) => compact(r.xp_per_hour_total) },
            { key: 'apply', label: '', render: (r) => <button className="btn sm" onClick={() => onApply(r.choices)} disabled={variantMatches(r.choices, choices)}>Apply</button> },
          ]}
        />
      )}
    </Card>
  );
}
