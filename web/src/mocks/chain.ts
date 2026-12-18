// A tiny chain engine for mock mode only: enough recipes to exercise every part of the Chains page
// (Choices, compare, tree, steps, bought) with numbers that respond to the toggles.
import type {
  ChainNode,
  ChainResult,
  ChainSpec,
  Choice,
  ChoiceOption,
  CompareRequest,
  CompareResult,
  ItemRef,
  RankRow,
  Variant,
} from '../api/types';

interface Recipe {
  id: string; // action id
  name: string;
  skill: string;
  seconds: number;
  out: number;
  xp: number;
  inputs: [string, number][];
  locked?: boolean;
}

interface ItemDef {
  name: string;
  sell: number;
  buy: number | null;
  recipes: Recipe[];
}

const R = (
  id: string,
  name: string,
  skill: string,
  seconds: number,
  out: number,
  xp: number,
  inputs: [string, number][],
  locked = false,
): Recipe => ({ id, name, skill, seconds, out, xp, inputs, locked });

export const ITEMS: Record<string, ItemDef> = {
  EmeraldBolts: {
    name: 'Emerald Bolts',
    sell: 26,
    buy: null,
    recipes: [R('fletching:EmeraldBolts', 'Emerald Bolts', 'Fletching', 2, 10, 32, [['HeadlessBolts', 10], ['Emerald', 1], ['Feathers', 10]])],
  },
  RubyBolts: {
    name: 'Ruby Bolts',
    sell: 34,
    buy: null,
    recipes: [R('fletching:RubyBolts', 'Ruby Bolts', 'Fletching', 2, 10, 41, [['HeadlessBolts', 10], ['Ruby', 1], ['Feathers', 10]], true)],
  },
  SapphireBolts: {
    name: 'Sapphire Bolts',
    sell: 19,
    buy: null,
    recipes: [R('fletching:SapphireBolts', 'Sapphire Bolts', 'Fletching', 2, 10, 24, [['HeadlessBolts', 10], ['Sapphire', 1], ['Feathers', 10]])],
  },
  HeadlessBolts: {
    name: 'Headless Bolts',
    sell: 3,
    buy: 6,
    recipes: [
      R('smithing:HeadlessBolts', 'Headless Bolts (Iron Bar)', 'Smithing', 3, 10, 18, [['IronBar', 1]]),
      R('smithing:HeadlessBoltPack', 'Headless Bolt Pack (Ironsteel Bar)', 'Smithing', 3.5, 25, 40, [['IronsteelBar', 1]]),
    ],
  },
  IronBar: {
    name: 'Iron Bar',
    sell: 12,
    buy: 30,
    recipes: [R('smithing:IronBar', 'Iron Bar', 'Smithing', 2.5, 1, 12, [['IronOre', 1]])],
  },
  IronsteelBar: {
    name: 'Ironsteel Bar',
    sell: 28,
    buy: 80,
    recipes: [R('smithing:IronsteelBar', 'Ironsteel Bar', 'Smithing', 3, 1, 22, [['IronOre', 1], ['Coal', 2]])],
  },
  IronOre: {
    name: 'Iron Ore',
    sell: 4,
    buy: 9,
    recipes: [R('mining:IronOre', 'Iron Rock', 'Mining', 3, 1, 14, [])],
  },
  Coal: {
    name: 'Coal',
    sell: 3,
    buy: 7,
    recipes: [R('mining:Coal', 'Coal Rock', 'Mining', 3, 1, 10, [])],
  },
  Emerald: {
    name: 'Emerald',
    sell: 45,
    buy: 120,
    recipes: [R('crafting:CutEmerald', 'Cut Emerald', 'Crafting', 2, 1, 30, [['UncutEmerald', 1]])],
  },
  Ruby: {
    name: 'Ruby',
    sell: 60,
    buy: 160,
    recipes: [R('crafting:CutRuby', 'Cut Ruby', 'Crafting', 2, 1, 40, [['UncutRuby', 1]], true)],
  },
  Sapphire: {
    name: 'Sapphire',
    sell: 30,
    buy: 90,
    recipes: [R('crafting:CutSapphire', 'Cut Sapphire', 'Crafting', 2, 1, 22, [['UncutSapphire', 1]])],
  },
  UncutEmerald: { name: 'Uncut Emerald', sell: 25, buy: 70, recipes: [] },
  UncutRuby: { name: 'Uncut Ruby', sell: 35, buy: 95, recipes: [] },
  UncutSapphire: { name: 'Uncut Sapphire', sell: 18, buy: 50, recipes: [] },
  Feathers: { name: 'Feathers', sell: 1, buy: 2, recipes: [] },
  SteelPlatebody: {
    name: 'Steel Platebody',
    sell: 600,
    buy: null,
    recipes: [R('smithing:SteelPlatebody', 'Steel Platebody', 'Smithing', 3, 1, 150, [['SteelBar', 5]])],
  },
  SteelBar: {
    name: 'Steel Bar',
    sell: 40,
    buy: 140,
    recipes: [R('smithing:SteelBar', 'Steel Bar', 'Smithing', 2.5, 1, 25, [['IronOre', 1], ['Coal', 2]])],
  },
};

export const ref = (id: string): ItemRef => ({ id, name: ITEMS[id]?.name ?? id, icon: null });

const actionIndex: Record<string, { item: string; recipe: Recipe }> = {};
for (const [item, def] of Object.entries(ITEMS)) for (const r of def.recipes) actionIndex[r.id] = { item, recipe: r };

export class MockError extends Error {
  status = 400;
}

function options(item: string): ChoiceOption[] {
  const def = ITEMS[item];
  const opts: ChoiceOption[] = def.recipes.map((r) => ({ value: r.id, label: r.name, skill: r.skill, locked: !!r.locked }));
  if (def.buy != null) opts.push({ value: 'buy', label: 'Buy', locked: false, cost_note: `${def.buy} gp each` });
  return opts;
}

function chosen(item: string, spec: ChainSpec): string {
  const def = ITEMS[item];
  if (spec.producers?.[item]) return spec.producers[item];
  if (spec.buy?.includes(item)) return 'buy';
  if (spec.stock?.includes(item)) return 'stock';
  if (def.recipes.length) return def.recipes[0].id;
  if (def.buy != null) return 'buy';
  throw new MockError(`no producer for ${item}`);
}

interface Acc {
  seconds: number;
  buyCost: number;
  xp: Record<string, number>;
  steps: Record<string, { recipe: Recipe; count: number; seconds: number }>;
  bought: Record<string, number>;
  choices: Map<string, Choice>;
  locked: Set<string>;
}

/** Expand `qty` of `item`, returning the tree node and accumulating per-unit totals. */
function expand(item: string, qty: number, spec: ChainSpec, acc: Acc, depth = 0): ChainNode {
  const def = ITEMS[item];
  if (!def) throw new MockError(`unknown item ${item}`);
  const opts = options(item);
  const cur = chosen(item, spec);
  if (opts.length > 1 && depth > 0 && !acc.choices.has(item)) {
    acc.choices.set(item, { item: ref(item), current: cur, options: opts });
  }
  if (cur === 'buy' || cur === 'stock') {
    const price = cur === 'buy' ? def.buy ?? 0 : def.sell;
    acc.buyCost += price * qty;
    acc.bought[item] = (acc.bought[item] ?? 0) + qty;
    return { item: ref(item), qty, source: cur, children: [] };
  }
  const recipe = def.recipes.find((r) => r.id === cur);
  if (!recipe) throw new MockError(`${cur} does not make ${item}`);
  const actions = qty / recipe.out;
  const secs = actions * recipe.seconds;
  acc.seconds += secs;
  acc.xp[recipe.skill] = (acc.xp[recipe.skill] ?? 0) + actions * recipe.xp;
  const s = (acc.steps[recipe.id] ??= { recipe, count: 0, seconds: 0 });
  s.count += actions;
  s.seconds += secs;
  if (recipe.locked) acc.locked.add(recipe.id);
  const children = recipe.inputs.map(([inp, n]) => expand(inp, n * actions, spec, acc, depth + 1));
  return {
    item: ref(item),
    qty,
    source: 'action',
    action_id: recipe.id,
    action_name: recipe.name,
    skill: recipe.skill,
    children,
  };
}

export function mockChain(spec: ChainSpec): ChainResult {
  let item: string;
  if ('item' in spec.target) item = spec.target.item;
  else {
    const hit = actionIndex[spec.target.action];
    if (!hit) throw new MockError(`unknown action ${spec.target.action}`);
    item = hit.item;
  }
  const def = ITEMS[item];
  if (!def) throw new MockError(`unknown item ${item}`);
  if (!def.recipes.length) throw new MockError(`no producer for ${def.name}: it can only be bought`);
  const root = def.recipes[0];
  const acc: Acc = { seconds: 0, buyCost: 0, xp: {}, steps: {}, bought: {}, choices: new Map(), locked: new Set() };
  const tree = expand(item, root.out, { ...spec, producers: { ...spec.producers, [item]: root.id } }, acc);
  const unitsPerAction = root.out;
  const actionsPerHour = 3600 / acc.seconds;
  const unitsPerHour = actionsPerHour * unitsPerAction;
  const outValue = unitsPerHour * def.sell;
  const buyPerHour = acc.buyCost * actionsPerHour;
  const gph = outValue - buyPerHour;
  const steps = Object.values(acc.steps).map((s) => ({
    action_id: s.recipe.id,
    name: s.recipe.name,
    skill: s.recipe.skill,
    icon: null,
    count_per_unit: s.count / unitsPerAction,
    active_share: s.seconds / acc.seconds,
    per_hour: s.count * actionsPerHour,
    locked: !!s.recipe.locked,
  }));
  steps.sort((a, b) => b.active_share - a.active_share);
  const xp: Record<string, number> = {};
  for (const [k, v] of Object.entries(acc.xp)) xp[k] = v * actionsPerHour;
  return {
    target: ref(item),
    root_action: root.id,
    summary: {
      gold_per_hour: gph,
      profit_per_action: (def.sell * unitsPerAction - acc.buyCost),
      profit_per_unit: (def.sell * unitsPerAction - acc.buyCost) / unitsPerAction,
      actions_per_hour: actionsPerHour,
      units_per_hour: unitsPerHour,
      seconds_per_unit: acc.seconds / unitsPerAction,
      bottleneck: steps[0] ? `${steps[0].name} (${Math.round(steps[0].active_share * 100)}% of time)` : null,
      buy_cost_per_hour: buyPerHour,
      output_value_per_hour: outValue,
      byproduct_value_per_hour: 0,
      xp_per_hour: xp,
      locked_actions: [...acc.locked],
    },
    limits: [{ name: 'Active time (one action at a time)', per_hour: unitsPerHour }],
    steps,
    bought: Object.entries(acc.bought).map(([id, q]) => ({
      ...ref(id),
      qty_per_hour: q * actionsPerHour,
      cost_per_hour: q * actionsPerHour * (spec.stock?.includes(id) ? ITEMS[id].sell : ITEMS[id].buy ?? 0),
    })),
    tree,
    choices: [...acc.choices.values()],
  };
}

export function mockCompare(req: CompareRequest): CompareResult {
  const base = mockChain(req);
  const varied = base.choices.filter((c) => req.vary === 'auto' || req.vary.includes(c.item.id));
  const variants: Variant[] = [];
  // Cartesian product over the varied choices; nested choices that disappear simply don't apply.
  const combos: Record<string, string>[] = [{}];
  for (const c of varied) {
    const next: Record<string, string>[] = [];
    for (const combo of combos)
      for (const o of c.options) {
        if (o.locked && !req.include_locked) continue;
        next.push({ ...combo, [c.item.id]: o.value });
      }
    combos.splice(0, combos.length, ...next);
  }
  const seen = new Set<string>();
  for (const combo of combos.slice(0, req.max_variants ?? 64)) {
    const spec: ChainSpec = { ...req, producers: { ...req.producers }, buy: [...(req.buy ?? [])] };
    for (const [item, v] of Object.entries(combo)) {
      if (v === 'buy') {
        spec.buy = [...(spec.buy ?? []).filter((x) => x !== item), item];
        delete spec.producers![item];
      } else {
        spec.buy = (spec.buy ?? []).filter((x) => x !== item);
        spec.producers![item] = v;
      }
    }
    const r = mockChain(spec);
    // only keep the choices that are actually live in this variant
    const live: Record<string, string> = {};
    for (const c of r.choices) if (c.item.id in combo) live[c.item.id] = c.current;
    const key = JSON.stringify(live);
    if (seen.has(key)) continue;
    seen.add(key);
    const label = r.choices
      .filter((c) => c.item.id in combo)
      .map((c) => {
        const o = c.options.find((x) => x.value === c.current);
        return `${c.item.name}: ${o?.value === 'buy' ? 'Buy' : o?.label ?? c.current}`;
      })
      .join(' · ');
    variants.push({
      label: label || 'Default',
      choices: live,
      gold_per_hour: r.summary.gold_per_hour,
      profit_per_unit: r.summary.profit_per_unit ?? 0,
      units_per_hour: r.summary.units_per_hour,
      xp_per_hour_total: Object.values(r.summary.xp_per_hour).reduce((a, b) => a + b, 0),
      bottleneck: r.summary.bottleneck,
      locked: r.summary.locked_actions.length > 0,
      delta_vs_best: 0,
    });
  }
  variants.sort((a, b) => b.gold_per_hour - a.gold_per_hour);
  const best = variants[0]?.gold_per_hour ?? 0;
  for (const v of variants) v.delta_vs_best = v.gold_per_hour - best;
  return { variants, varied, best_index: 0 };
}

export function mockRank(skill?: string, includeLocked = false, top = 30): RankRow[] {
  const rows: RankRow[] = [];
  for (const [id, def] of Object.entries(ITEMS)) {
    if (!def.recipes.length) continue;
    const r = def.recipes[0];
    if (skill && r.skill !== skill) continue;
    if (r.locked && !includeLocked) continue;
    try {
      const best = mockCompare({ target: { item: id }, vary: 'auto', include_locked: includeLocked }).variants[0];
      if (!best) continue;
      rows.push({
        target: ref(id),
        root_action: r.id,
        skill: r.skill,
        gold_per_hour: best.gold_per_hour,
        units_per_hour: best.units_per_hour,
        bottleneck: best.bottleneck,
        locked: !!r.locked,
      });
    } catch {
      /* skip */
    }
  }
  rows.sort((a, b) => b.gold_per_hour - a.gold_per_hour);
  return rows.slice(0, top);
}

export { actionIndex };
