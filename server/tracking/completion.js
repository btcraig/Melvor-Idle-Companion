// Completion tracking, computed the way the game's Completion Log does (decoded from GamesByMalcs.Melvor2.dll):
//   skills   sum of levels / sum of level caps (99) over every skill with experience (17 skills + 8 combat)
//   items    items found (Bank statistic BankItemFound > 0) / items without IgnoreCompletion
//   mastery  Mastery Guild points earned / total task points, over every entity with a Mastery Guild
//            (task points = its category's BasePoints; a task is done as ActiveMasteryGuildTask.CheckIfMet)
//   pets     pets unlocked / pets of every skill
//   enemies  enemies killed (Combat statistic CombatEnemyKilled > 0) / enemies without IgnoreCompletion
//   quests   quests completed (state 3) / quests without IgnoreCompletion
// Overall = the plain average of the six category percentages (CompletionComponent.ComputTotalProgressPercent);
// a category with nothing to do counts as 100%.
import { SKILLS, COMBAT_SKILLS, NS, strip, display } from '../engine/registry.js';
import { levelForXp, LEVEL_CAP } from '../engine/xp.js';
import { iconUrl } from '../engine/icons.js';
import { itemRef, itemTags, nameIndex, skillKind } from './catalog.js';
import { QUEST_COMPLETE, masteryEntities } from './savefile.js';
import { Icons } from './icons.js';

export const CATEGORIES = [
  ['skills', 'Skills'], ['items', 'Items'], ['mastery', 'Mastery Guild'], ['pets', 'Pets'],
  ['enemies', 'Monsters'], ['quests', 'Quests'],
];

/** What completion.json stores for one import (progress from savefile.readProgress). */
export function completionRecord(progress, at) {
  const found = progress.stats?.BankItemFound;
  const killed = progress.stats?.CombatEnemyKilled;
  return {
    updated_at: at, character: progress.character,
    xp: progress.xp,
    found: found && typeof found === 'object' ? found : {},
    killed: killed && typeof killed === 'object' ? killed : {},
    pets: progress.petState || {},
    quests: progress.quests || {},
    mastery: Object.fromEntries(Object.entries(progress.mastery || {}).map(([e, list]) => [e,
      list.map((t) => ({ id: t.id, done: t.done, progress: t.progress, decoded: t.decoded }))])),
  };
}

// ---------------------------------------------------------------- labels
const words = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
const SKILL_PREFIX = new RegExp(`^(${[...SKILLS, ...COMBAT_SKILLS, 'Combat', 'Artisan', 'Action'].join('|')})(?=[A-Z])`);

/** A readable label for a Mastery Guild task built from its goal/condition data. */
export function taskLabel(t, names) {
  const g = t.Goal || t.ConditionGoal || t.TriggerGoal;
  if (!g) return t.Id;
  const type = strip(g.Type);
  const d = g.Data || {};
  const name = (ref) => names[strip(ref)] || words(strip(ref));
  if (type === 'Level') return `Reach level ${d.Level} ${name(d.Component?.Entity)}`;
  if (type === 'PetUnlocked') return `Unlock the pet ${name(d.Pet)}`;
  const refs = Object.entries(d).filter(([k, v]) => typeof v === 'string' && v.startsWith(NS) && k !== 'Statistic')
    .map(([, v]) => name(v));
  const amount = d.MaxProgress ?? d.Value ?? d.Count ?? d.MinimumCount ?? d.Level;
  const what = words((strip(d.Statistic) || type).replace(SKILL_PREFIX, '').replace(/Statistic$/, '')).trim();
  const fmt = typeof amount === 'number' ? amount.toLocaleString('en-GB') : amount;
  return `${what}${refs.length ? `: ${refs.join(', ')}` : ''}${amount !== undefined ? ` (${fmt})` : ''}`;
}

// ------------------------------------------------------------ categories
function pct(done, total) { return total > 0 ? (100 * done) / total : 100; }

function skillsCategory(reg, player, rec) {
  const ids = rec?.xp ? [...SKILLS, ...COMBAT_SKILLS].filter((s) => s in rec.xp) : [...SKILLS, ...COMBAT_SKILLS];
  const groups = { gathering: 'Gathering', artisan: 'Artisan', combat: 'Combat', other: 'Other' };
  const entries = ids.map((s) => {
    const level = rec?.xp ? Math.min(LEVEL_CAP, levelForXp(rec.xp[s])) : (SKILLS.includes(s) ? player.level(s) : 1);
    return { id: s, name: s, icon: iconUrl(s), done: level >= LEVEL_CAP, progress: level / LEVEL_CAP,
      detail: `Level ${level} / ${LEVEL_CAP}`, group: groups[skillKind(s)], _skills: [s], _w: level };
  });
  return { done: entries.reduce((a, e) => a + e._w, 0), total: entries.length * LEVEL_CAP, unit: 'levels', entries };
}

function itemsCategory(reg, rec) {
  const order = [];
  const seen = new Set();
  for (const e of reg.config.CompletionLog?.ItemCompletionOrder || []) {
    const id = strip(e.Id);
    if (reg.items[id] && !seen.has(id)) { seen.add(id); order.push(id); }
  }
  for (const id of Object.keys(reg.items)) if (!seen.has(id)) { seen.add(id); order.push(id); }
  const found = rec?.found || {};
  const entries = [];
  for (const id of order) {
    const it = reg.items[id];
    if (it.raw?.IgnoreCompletion) continue;
    const tags = itemTags(it);
    const product = (it.raw?.BankTags || []).find((t) => t.IsProduct);
    const n = found[id] || 0;
    entries.push({ ...itemRef(reg, id), done: n > 0, detail: n > 0 ? `Found ${Math.round(n).toLocaleString('en-GB')}` : null,
      group: strip(product?.BankTag) || tags[0] || 'Other', _skills: tags });
  }
  return { done: entries.filter((e) => e.done).length, total: entries.length, unit: 'items', entries };
}

function masteryCategory(reg, rec) {
  const tasks = reg.objects.MasteryGuildTask || {};
  const cats = reg.objects.MasteryGuildCategory || {};
  const names = nameIndex(reg);
  const entries = [];
  let earned = 0;
  let total = 0;
  for (const e of masteryEntities(reg)) {
    const status = Object.fromEntries((rec?.mastery?.[e] || []).map((s) => [s.id, s]));
    for (const tid of reg.configIds(e, 'MasteryGuildTasks')) {
      const t = tasks[tid];
      if (!t) continue;
      const cat = cats[strip(t.Category)];
      const points = Number(cat?.BasePoints || 0);
      const s = status[tid];
      total += points;
      if (s?.done) earned += points;
      const entry = { id: tid, name: taskLabel(t, names), icon: iconUrl(e), done: Boolean(s?.done),
        detail: `${display(cat?.DisplayName) || strip(t.Category)} · ${points} pts`, group: e, _skills: [e] };
      if (s && s.progress !== null && s.progress !== undefined) entry.progress = s.progress;
      if (s && s.decoded === false) entry.detail += ' · not readable from the save';
      entries.push(entry);
    }
  }
  return { done: earned, total, unit: 'points', tasks_done: entries.filter((x) => x.done).length,
    tasks_total: entries.length, entries };
}

function petsCategory(reg, player, rec) {
  const pets = reg.objects.Pet || {};
  const icons = new Icons();
  const unlocked = rec?.pets ? new Set(Object.keys(rec.pets).filter((p) => rec.pets[p])) : new Set(player.pets);
  const entries = [];
  for (const [entity, cfg] of Object.entries(reg.config)) {
    for (const ref of cfg.Pets || []) {
      const id = strip(ref.Id);
      const p = pets[id];
      if (!p) continue;
      entries.push({ id, name: display(p.DisplayName) || id, icon: icons.forObject(p), done: unlocked.has(id),
        group: entity, _skills: [entity] });
    }
  }
  return { done: entries.filter((e) => e.done).length, total: entries.length, unit: 'pets', entries };
}

function enemyAreaIndex(reg) {
  const out = {};
  for (const kind of ['CombatArea', 'Dungeon', 'SlayerArea', 'BaseCombatArea']) {
    for (const a of Object.values(reg.objects[kind] || {})) {
      for (const e of a.Enemies || []) {
        const id = strip(typeof e === 'string' ? e : e?.Enemy);
        if (id) out[id] ??= display(a.DisplayName) || a.Id;
      }
    }
  }
  return out;
}

function enemiesCategory(reg, rec) {
  const order = [];
  const seen = new Set();
  for (const e of reg.config.CompletionLog?.EnemyCompletionOrder || []) {
    const id = strip(e.Id);
    if (reg.objects.Enemy?.[id] && !seen.has(id)) { seen.add(id); order.push(id); }
  }
  for (const id of Object.keys(reg.objects.Enemy || {})) if (!seen.has(id)) { seen.add(id); order.push(id); }
  const areas = enemyAreaIndex(reg);
  const icons = new Icons();
  const killed = rec?.killed || {};
  const entries = [];
  for (const id of order) {
    const e = reg.objects.Enemy[id];
    if (e.IgnoreCompletion) continue;
    const n = killed[id] || 0;
    entries.push({ id, name: display(e.DisplayName) || id, icon: icons.forObject(e), done: n > 0,
      detail: n > 0 ? `Killed ${Math.round(n).toLocaleString('en-GB')}` : null, group: areas[id] || 'Other', _skills: ['Combat'] });
  }
  return { done: entries.filter((x) => x.done).length, total: entries.length, unit: 'enemies', entries };
}

function questsCategory(reg, rec) {
  const quests = reg.objects.Quest || {};
  const cats = reg.objects.QuestCategory || {};
  const ids = reg.configIds('Quests', 'Quests');
  const states = rec?.quests || {};
  const entries = [];
  for (const id of ids.length ? ids : Object.keys(quests)) {
    const q = quests[id];
    if (!q || q.IgnoreCompletion) continue;
    const st = states[id] ?? 0;
    const steps = (q.Steps || []).length;
    entries.push({ id, name: display(q.DisplayName) || id, icon: iconUrl('Quests'), done: st === QUEST_COMPLETE,
      detail: st === QUEST_COMPLETE ? 'Completed' : st > 0 ? 'In progress' : 'Not started',
      group: display(cats[strip(q.Category)]?.DisplayName) || strip(q.Category) || 'Quests', _skills: [],
      ...(steps ? { steps } : {}) });
  }
  return { done: entries.filter((x) => x.done).length, total: entries.length, unit: 'quests', entries };
}

/** Compute one category: {done, total, unit, entries} (entries carry internal _skills). */
export function category(reg, player, rec, id) {
  switch (id) {
    case 'skills': return skillsCategory(reg, player, rec);
    case 'items': return itemsCategory(reg, rec);
    case 'mastery': return masteryCategory(reg, rec);
    case 'pets': return petsCategory(reg, player, rec);
    case 'enemies': return enemiesCategory(reg, rec);
    case 'quests': return questsCategory(reg, rec);
    default: return null;
  }
}

/** GET /api/completion */
export function summary(reg, player, rec) {
  const categories = CATEGORIES.map(([id, name]) => {
    const c = category(reg, player, rec, id);
    const out = { id, name, done: c.done, total: c.total, pct: pct(c.done, c.total), weight: 1 / CATEGORIES.length,
      unit: c.unit };
    if (c.tasks_total !== undefined) { out.tasks_done = c.tasks_done; out.tasks_total = c.tasks_total; }
    return out;
  });
  const overall = categories.reduce((s, c) => s + c.pct, 0) / categories.length;
  return { overall_pct: overall, updated_at: rec?.updated_at ?? null, categories };
}

/** GET /api/completion/:category */
export function categoryView(reg, player, rec, id, { status = 'all', q = '', skill = '' } = {}) {
  const c = category(reg, player, rec, id);
  if (!c) return null;
  const name = CATEGORIES.find(([k]) => k === id)[1];
  const ql = String(q).trim().toLowerCase();
  let entries = c.entries;
  if (status === 'done') entries = entries.filter((e) => e.done);
  else if (status === 'missing') entries = entries.filter((e) => !e.done);
  if (ql) entries = entries.filter((e) => e.name.toLowerCase().includes(ql) || e.id.toLowerCase().includes(ql));
  if (skill) entries = entries.filter((e) => e._skills.includes(skill) || e.group === skill);
  const out = {
    id, name, done: c.done, total: c.total, pct: pct(c.done, c.total), unit: c.unit,
    entries: entries.map(({ _skills, _w, ...e }) => e),     // eslint-disable-line no-unused-vars
  };
  if (c.tasks_total !== undefined) { out.tasks_done = c.tasks_done; out.tasks_total = c.tasks_total; }
  return out;
}
