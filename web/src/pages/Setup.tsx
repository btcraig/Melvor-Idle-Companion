import { useEffect, useMemo, useState } from 'react';
import { Loader2, RotateCcw, Save } from 'lucide-react';
import { api } from '../api/client';
import { useMeta, useToast } from '../lib/app';
import { useAsync } from '../lib/useAsync';
import type { Player } from '../api/types';
import { Card, ErrorBox, PageHead, SkeletonRows, SkillIcon } from '../components/ui';

const ADVANCED_FIELDS = [
  'shop', 'toolbelt', 'equipment', 'pets', 'astrology_nodes', 'plots', 'compost', 'watering', 'farming_automated',
  'ranch_animals', 'bait', 'bonfire', 'ranching_happiness', 'hunting_size', 'custom_bonuses', 'price_overrides',
];

export default function Setup() {
  const { meta, revision, bump } = useMeta();
  const toast = useToast();
  const p = useAsync(() => api.player(), [revision]);
  const catalog = useAsync(() => api.skills(), [revision]);
  const iconOf = (s: string) => catalog.data?.find((c) => c.id === s)?.icon;
  const [levels, setLevels] = useState<Record<string, number>>({});
  const [mastery, setMastery] = useState<Record<string, number>>({});
  const [field, setField] = useState(ADVANCED_FIELDS[0]);
  const [advText, setAdvText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const reset = (pl: Player) => {
    setLevels({ ...pl.levels });
    setMastery({ ...pl.mastery_rank });
    setAdvText(Object.fromEntries(ADVANCED_FIELDS.filter((f) => f in pl).map((f) => [f, JSON.stringify(pl[f], null, 2)])));
  };
  useEffect(() => {
    if (p.data) reset(p.data);
  }, [p.data]);

  const fields = useMemo(() => {
    const extra = p.data ? Object.keys(p.data).filter((k) => !['levels', 'mastery_rank'].includes(k) && !ADVANCED_FIELDS.includes(k)) : [];
    return [...ADVANCED_FIELDS.filter((f) => !p.data || f in p.data), ...extra];
  }, [p.data]);

  const parsed = useMemo(() => {
    const out: Record<string, unknown> = {};
    const errors: Record<string, string> = {};
    for (const f of fields) {
      const t = advText[f] ?? (p.data ? JSON.stringify(p.data[f], null, 2) : '');
      try {
        out[f] = JSON.parse(t);
      } catch (e) {
        errors[f] = (e as Error).message;
      }
    }
    return { out, errors };
  }, [advText, fields, p.data]);

  const dirty = useMemo(() => {
    if (!p.data) return false;
    return (
      JSON.stringify(levels) !== JSON.stringify(p.data.levels) ||
      JSON.stringify(mastery) !== JSON.stringify(p.data.mastery_rank) ||
      fields.some((f) => JSON.stringify(parsed.out[f]) !== JSON.stringify(p.data![f]))
    );
  }, [levels, mastery, parsed, p.data, fields]);

  const save = async () => {
    if (Object.keys(parsed.errors).length) {
      toast('error', 'Fix the JSON first', Object.entries(parsed.errors).map(([k, v]) => `${k}: ${v}`).join('; '));
      return;
    }
    setBusy(true);
    try {
      const patch: Partial<Player> = { levels, mastery_rank: mastery };
      for (const f of fields) if (JSON.stringify(parsed.out[f]) !== JSON.stringify(p.data![f])) patch[f] = parsed.out[f];
      const np = await api.updatePlayer(patch);
      p.setData(np);
      toast('success', 'Setup saved', 'All simulations now use the new setup.');
      bump();
    } catch (e) {
      toast('error', 'Could not save setup', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const skills = meta?.skills ?? Object.keys(levels);
  const cap = meta?.level_cap ?? 99;

  return (
    <div className="page">
      <PageHead
        title="Setup"
        sub="Your character as the simulator sees it. Importing a save fills most of this in; edit anything here to try what-ifs."
        actions={
          <>
            <button className="btn" onClick={() => p.data && reset(p.data)} disabled={!dirty || busy}><RotateCcw size={14} /> Discard</button>
            <button className="btn primary" onClick={save} disabled={!dirty || busy}>
              {busy ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save setup
            </button>
          </>
        }
      />
      {p.error ? (
        <ErrorBox error={p.error} onRetry={p.reload} />
      ) : !p.data ? (
        <Card><SkeletonRows rows={10} /></Card>
      ) : (
        <>
          <Card
            title="Levels and Mastery Guild rank"
            actions={
              <>
                <button className="btn ghost sm" onClick={() => setLevels(Object.fromEntries(skills.map((s) => [s, cap])))}>All {cap}</button>
                <button className="btn ghost sm" onClick={() => setMastery(Object.fromEntries(skills.map((s) => [s, 7])))}>All rank 7</button>
              </>
            }
          >
            <div className="level-grid">
              {skills.map((s) => (
                <div key={s} className="level-row">
                  <span className="row ellipsis"><SkillIcon skill={s} src={iconOf(s)} size={20} /> {s}</span>
                  <input
                    className="input sm num"
                    type="number"
                    min={1}
                    max={cap}
                    value={levels[s] ?? 1}
                    onChange={(e) => setLevels({ ...levels, [s]: Math.max(1, Math.min(cap, Math.round(Number(e.target.value) || 1))) })}
                    aria-label={`${s} level`}
                  />
                  <select className="select sm" value={mastery[s] ?? 1} onChange={(e) => setMastery({ ...mastery, [s]: Number(e.target.value) })} aria-label={`${s} Mastery Guild rank`} title="Mastery Guild rank">
                    {[1, 2, 3, 4, 5, 6, 7].map((r) => <option key={r} value={r}>R{r}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </Card>

          <Card title="Advanced" sub="shop purchases, toolbelt, gear, farming, bait and more (JSON)">
            <div className="grid" style={{ gridTemplateColumns: '220px minmax(0, 1fr)' }}>
              <div className="col" style={{ gap: 2 }}>
                {fields.map((f) => {
                  const v = parsed.out[f];
                  const n = Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : null;
                  return (
                    <button
                      key={f}
                      className={`btn ghost sm ${field === f ? 'on' : ''}`}
                      style={{ justifyContent: 'space-between', background: field === f ? 'var(--accent-soft)' : undefined, color: field === f ? 'var(--accent-text)' : undefined }}
                      onClick={() => setField(f)}
                    >
                      <span className="mono">{f}</span>
                      {parsed.errors[f] ? <span className="badge danger">error</span> : n != null ? <span className="faint tnum">{n}</span> : null}
                    </button>
                  );
                })}
              </div>
              <div className="col">
                <textarea
                  className="input"
                  rows={18}
                  spellCheck={false}
                  value={advText[field] ?? ''}
                  onChange={(e) => setAdvText({ ...advText, [field]: e.target.value })}
                  aria-label={`${field} JSON`}
                />
                {parsed.errors[field] ? <div className="neg small mono">{parsed.errors[field]}</div> : <div className="faint small">Valid JSON. Ids are game ids without the MelvorBase: prefix.</div>}
              </div>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
