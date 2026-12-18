// API-level chain features on top of ChainAnalyzer: chain specs, recipe/buy/stock Choices, the chain
// response, variant comparison (every crafting chain, every Choice), rankings and skill reports.
// Response field names follow docs/API.md ("Simulation endpoints").
import { DataError } from '../lib/router.js';
import { SKILLS } from './registry.js';
import { ChainAnalyzer, ChainError } from './chain.js';
import { itemRef, actionIcon } from './icons.js';
import { GP, KNOWLEDGE } from './skills.js';
import { xpForLevel } from './xp.js';

export const OPTIONAL_MODES = ['fixed', 'expand'];

export function skillName(low) {
  if (low === 'bank') return 'Bank';
  return SKILLS.find((s) => s.toLowerCase() === String(low).toLowerCase()) || low;
}

const fmtQ = (x) => {
  if (!Number.isFinite(x)) return String(x);
  const a = Math.abs(x);
  return String(Number(x.toFixed(a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3)));
};

function strList(v, what) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new DataError(`${what} must be a list of ids`);
  return v;
}

/** Validate and normalise a chain spec (see docs/API.md). */
export function parseSpec(body, comp) {
  const b = body && typeof body === 'object' ? body : {};
  const t = b.target && typeof b.target === 'object' ? b.target : {};
  const data = comp.data;
  if (!t.item && !t.action) throw new DataError('target must be {"item": id} or {"action": id}');
  if (t.item && !data.items[t.item]) throw new DataError(`Unknown item '${t.item}'`);
  if (t.action && !data.actions[t.action]) throw new DataError(`Unknown action '${t.action}'`);
  if (t.item && t.action && !((data.actions[t.action].outputs[t.item] ?? 0) > 0)) {
    throw new DataError(`Action '${t.action}' does not produce '${t.item}'`);
  }
  const buy = strList(b.buy, 'buy');
  const stock = strList(b.stock, 'stock');
  for (const i of [...buy, ...stock]) if (!data.items[i]) throw new DataError(`Unknown item '${i}'`);
  for (const i of buy) {
    if (data.items[i].buyPrice === null && !data.bought.has(i)) {
      throw new DataError(`'${data.items[i].name}' (${i}) has no shop price; use "stock" to take it from the bank`);
    }
  }
  const producers = {};
  if (b.producers !== undefined && b.producers !== null) {
    if (typeof b.producers !== 'object' || Array.isArray(b.producers)) throw new DataError('producers must be {item: action id}');
    for (const [i, aid] of Object.entries(b.producers)) {
      if (!data.items[i]) throw new DataError(`Unknown item '${i}'`);
      if (aid === 'buy' || aid === 'stock') { (aid === 'buy' ? buy : stock).push(i); continue; }
      const a = data.actions[aid];
      if (!a) throw new DataError(`Unknown action '${aid}'`);
      if (!((a.outputs[i] ?? 0) > 0)) throw new DataError(`Action '${aid}' does not produce '${i}'`);
      producers[i] = aid;
    }
  }
  const optional = b.optional_inputs ?? 'fixed';
  if (!OPTIONAL_MODES.includes(optional)) throw new DataError('optional_inputs must be "fixed" or "expand"');
  return {
    target: { item: t.item || null, action: t.action || null },
    buy, producers, stock,
    sellByproducts: b.sell_byproducts === undefined ? true : Boolean(b.sell_byproducts),
    optional,
  };
}

/** Analyzer for a spec plus per-item choice overrides (assign: item -> action id | "buy" | "stock"). */
export function buildAnalyzer(comp, spec, assign = {}) {
  const buy = new Set(spec.buy), stock = new Set(spec.stock);
  const producers = { ...spec.producers };
  for (const [item, v] of Object.entries(assign)) {
    buy.delete(item); stock.delete(item); delete producers[item];
    if (v === 'buy') buy.add(item);
    else if (v === 'stock') stock.add(item);
    else producers[item] = v;
  }
  return new ChainAnalyzer(comp.data, {
    buy, producers, stock, valueByproducts: spec.sellByproducts, optional: comp.actions,
    fixedOptional: spec.optional === 'fixed', lenient: true,
  });
}

/** Actions that output the item, recipe producers (item is a primary product) first. */
export function producerCandidates(comp, item) {
  const prods = comp.data.producersOf(item).filter((a) => (a.outputs[item] ?? 0) > 0);
  const primary = prods.filter((a) => comp.actions[a.id]?.primary.includes(item));
  const rate = (a) => (a.outputs[item] ?? 0) / a.intervalS;
  const other = prods.filter((a) => !primary.includes(a)).sort((x, y) => rate(y) - rate(x));
  return { primary, other };
}

/** Root action for an item target: the crafting recipe that makes it (not an incidental drop such as a
 *  thieving loot table), preferring the default producer, then unlocked recipes. */
export function pickRoot(comp, item) {
  const { primary, other } = producerCandidates(comp, item);
  const pool = primary.length ? primary : other;
  if (!pool.length) throw new ChainError(`Nothing produces '${comp.data.items[item]?.name ?? item}'`);
  const def = comp.data.producers[item];
  const nonBank = pool.filter((a) => a.skill !== 'bank');
  const pref = nonBank.length ? nonBank : pool;
  if (def && pref.some((a) => a.id === def)) return def;
  return (pref.find((a) => !comp.actions[a.id].locked) || pref[0]).id;
}

function actionOption(comp, reg, a, item, primary) {
  const c = comp.actions[a.id];
  const ins = Object.entries(a.inputs).filter(([k]) => !c.optionalInputs.has(k))
    .map(([k, q]) => `${fmtQ(q)} ${itemRef(reg, k).name}`);
  const note = `${ins.length ? ins.join(' + ') : 'nothing'} -> ${fmtQ(a.outputs[item])} ${itemRef(reg, item).name}`
    + ` in ${fmtQ(a.intervalS)}s${a.passive ? ' (passive)' : ''}`;
  return {
    value: a.id, label: `${a.name} (${skillName(a.skill)})`, skill: skillName(a.skill), locked: c.locked,
    cost_note: note, primary,
  };
}

/** Choice options for an item. Root items (the target) can't be bought or taken from the bank. */
export function itemOptions(comp, reg, spec, item, current, isRoot) {
  const { primary, other } = producerCandidates(comp, item);
  const opts = [];
  // incidental drops (thieving loot, openables) are compared only when nothing crafts the item and no shop sells it
  const buyable = !isRoot && comp.data.items[item].buyPrice !== null;
  // a bank trade (shop conversion) as the root of an item target is buying the item, not crafting it
  const crafted = primary.some((a) => a.skill !== 'bank');
  for (const a of primary) opts.push({ ...actionOption(comp, reg, a, item, true), compared: !(isRoot && crafted && a.skill === 'bank') });
  other.forEach((a, i) => {
    if (i < 8 || a.id === current) {
      opts.push({ ...actionOption(comp, reg, a, item, false), compared: a.id === current || (!primary.length && !buyable && i < 3) });
    }
  });
  if (!isRoot) {
    const it = comp.data.items[item];
    if (it.buyPrice !== null) {
      opts.push({ value: 'buy', label: 'Buy from shop', locked: false, cost_note: `${fmtQ(it.buyPrice)} gp each`, compared: true });
    }
    if (current === 'stock' || spec.stock.includes(item) || (comp.data.bought.has(item) && it.buyPrice === null)) {
      opts.push({ value: 'stock', label: 'Take from bank', locked: false,
        cost_note: `valued at ${fmtQ(it.sellable ? it.sellPrice : 0)} gp (sell price)`, compared: true });
    }
  }
  return opts;
}

function nodeCurrent(node) {
  return node.source === 'action' ? node.actionId : node.source;
}

/** Per-node weight of a subtree per root action: player seconds, slot seconds, gold paid. */
function subtreeWeights(an, root) {
  const byRef = new Map();
  const pre = (n) => {
    if (n.source === 'action' && !n.repeat) byRef.set(n.ref, n);
    n.children.forEach(pre);
  };
  pre(root);
  const memo = new Map();
  const weight = (n) => {
    if (n.source !== 'action') return { t: 0, s: 0, c: n.qty * an.supplyCost(n.itemId) };
    const orig = n.repeat ? byRef.get(n.ref) : n;
    if (!orig) return { t: 0, s: 0, c: 0 };
    let w = memo.get(orig.ref);
    if (!w) {
      const a = an.eff(orig.actionId);
      w = { t: a.passive ? 0 : orig.actions * a.intervalS, s: a.passive ? orig.actions * a.intervalS : 0, c: 0 };
      for (const ch of orig.children) {
        const cw = weight(ch);
        w.t += cw.t; w.s += cw.s; w.c += cw.c;
      }
      memo.set(orig.ref, w);
    }
    const k = n.repeat && orig.qty ? n.qty / orig.qty : 1;
    return { t: w.t * k, s: w.s * k, c: w.c * k };
  };
  return weight;
}

/** Every item in the tree that can be obtained more than one way (breadth-first: shallow items first).
 *  `share` is the item's weight in the chain: the largest of its share of player time, slot time and
 *  gold (bought inputs + output value), summed over every place it appears. */
export function collectChoices(comp, reg, spec, an, r, root, targetItem) {
  const weight = subtreeWeights(an, root);
  let slotTotal = 0;
  for (const v of r.slotS.values()) slotTotal += v;
  const goldTotal = r.outputValue + r.buyCost;
  const shareOf = (n) => {
    const w = weight(n);
    return Math.max(r.activeS > 0 ? w.t / r.activeS : 0, slotTotal > 0 ? w.s / slotTotal : 0, goldTotal > 0 ? w.c / goldTotal : 0);
  };
  const first = new Map();     // item -> [node, isRoot]
  const share = new Map();
  const queue = [[root, true]];
  while (queue.length) {
    const [node, isRoot] = queue.shift();
    const item = node.itemId;
    if (item && !node.optional && node.source !== 'loop' && item !== GP && item !== KNOWLEDGE) {
      if (!first.has(item)) first.set(item, [node, isRoot]);
      share.set(item, (share.get(item) ?? 0) + (isRoot ? 1 : shareOf(node)));
    }
    for (const c of node.children) queue.push([c, false]);
  }
  const out = [];
  for (const [item, [node, isRoot]] of first) {
    if (isRoot && !targetItem) continue;
    const current = nodeCurrent(node);
    const opts = itemOptions(comp, reg, spec, item, current, isRoot);
    if (opts.length >= 2) out.push({ item: itemRef(reg, item), current, share: Math.min(1, share.get(item)), options: opts });
  }
  return out;
}

/** Evaluate a spec (+ overrides): the chain result, its tree and the Choices in it. */
export function evaluate(comp, reg, spec, assign = {}) {
  const an = buildAnalyzer(comp, spec, assign);
  let rootId, targetItem = spec.target.item;
  if (spec.target.action) rootId = spec.target.action;
  else rootId = an.producers[targetItem] || pickRoot(comp, targetItem);
  const r = an.analyzeAction(rootId, targetItem);
  const tree = r.root;
  const choices = collectChoices(comp, reg, spec, an, r, tree, targetItem);
  const lockedActions = [...r.actionCounts.keys()].filter((a) => comp.actions[a]?.locked);
  const warnings = [...an.missing].map((i) => `${itemRef(reg, i).name}: nothing makes it and no shop sells it; `
    + 'taken from the bank at its sell value');
  return { an, r, rootId, targetItem, tree, choices, lockedActions, warnings };
}

const xpBySkill = (r) => {
  const out = {};
  for (const [k, v] of Object.entries(r.xpPerHour())) if (k !== 'bank' && v > 0) out[skillName(k)] = v;
  return out;
};

function nodeJson(comp, reg, n) {
  const j = { item: n.itemId ? itemRef(reg, n.itemId) : null, qty: n.qty, source: n.source, children: [] };
  if (n.source === 'action') {
    const c = comp.actions[n.actionId];
    Object.assign(j, { action_id: n.actionId, action_name: c?.name ?? n.actionId, skill: skillName(c?.skill ?? ''),
      actions: n.actions, passive: n.passive, locked: Boolean(c?.locked) });
    if (!n.itemId) j.icon = actionIcon(c);
    if (n.repeat) j.repeat = true;
  }
  if (n.optional) j.optional = true;
  j.children = n.children.map((c) => nodeJson(comp, reg, c));
  return j;
}

const LIMIT_LABEL = (name) => (name === 'active time' ? 'Player time'
  : name.startsWith('slots:plots:') ? `Farming plots: ${name.slice(12)}`
    : name.startsWith('slots:ranch:') ? `Ranch animals: ${name.slice(12)}`
      : name === 'slots:grain_mill' ? 'Grain mill' : name);

/** Full POST /api/chain response for an evaluated chain. */
export function chainResponse(comp, reg, ev, { stopEarly = true } = {}) {
  const { an, r, tree } = ev;
  const aph = r.actionsPerHour;
  const upa = r.unitsPerAction;
  const target = ev.targetItem
    ? { kind: 'item', ...itemRef(reg, ev.targetItem) }
    : { kind: 'action', id: r.rootAction, name: comp.actions[r.rootAction].name, icon: actionIcon(comp.actions[r.rootAction]) };
  // steps in tree order (root first)
  const order = [];
  const walk = (n) => {
    if (n.actionId && !order.includes(n.actionId)) order.push(n.actionId);
    for (const c of n.children) walk(c);
  };
  walk(tree);
  for (const a of r.actionCounts.keys()) if (!order.includes(a)) order.push(a);
  const steps = order.map((aid) => {
    const c = comp.actions[aid];
    const a = an.eff(aid);
    const cnt = r.actionCounts.get(aid) ?? 0;
    return {
      action_id: aid, name: c.name, skill: skillName(c.skill), icon: actionIcon(c),
      count_per_unit: upa ? cnt / upa : cnt, active_share: r.activeS > 0 ? (r.actionActiveS.get(aid) ?? 0) / r.activeS : 0,
      per_hour: cnt * aph, locked: c.locked, passive: a.passive, interval_s: a.intervalS,
    };
  });
  const bought = [...r.bought].map(([k, q]) => {
    const it = comp.data.items[k];
    const cost = an.supplyCost(k);
    return { ...itemRef(reg, k), qty_per_hour: q * aph, cost_per_hour: q * aph * cost, unit_cost: cost,
      source: an.stock.has(k) || it.buyPrice === null ? 'stock' : 'buy' };
  }).sort((x, y) => y.cost_per_hour - x.cost_per_hour);
  const lim = r.limits();
  const limits = Object.entries(lim).map(([name, v]) => ({ name, label: LIMIT_LABEL(name), per_hour: v * upa,
    actions_per_hour: v, bottleneck: name === r.bottleneck }));
  const outputs = Object.entries(r.rootOutputs).map(([k, q]) => ({ ...itemRef(reg, k), qty: q * aph, value: q * aph * an.price(k) }))
    .sort((x, y) => y.value - x.value);
  const xp = xpBySkill(r);
  const res = {
    target,
    root_action: r.rootAction,
    summary: {
      gold_per_hour: r.goldPerHour,
      gold_per_min: r.goldPerMin,
      profit_per_action: r.profitPerAction,
      profit_per_unit: upa ? r.profitPerAction / upa : 0,
      actions_per_hour: aph,
      units_per_hour: r.unitsPerHour,
      seconds_per_unit: r.secondsPerUnit,
      active_utilization: r.activeUtilization,
      bottleneck: r.bottleneck,
      buy_cost_per_hour: r.buyCost * aph,
      output_value_per_hour: r.outputValue * aph,
      byproduct_value_per_hour: r.byproductValue * aph,
      xp_per_hour: xp,
      xp_per_hour_total: Object.values(xp).reduce((t, v) => t + v, 0),
      locked_actions: ev.lockedActions,
      locked: ev.lockedActions.length > 0,
    },
    limits,
    steps,
    bought,
    outputs_per_hour: outputs,
    tree: nodeJson(comp, reg, tree),
    choices: ev.choices,
    warnings: ev.warnings,
  };
  if (stopEarly) {
    const inter = [];
    for (const [iid, ir] of an.intermediates(r)) {
      inter.push({ item: itemRef(reg, iid), root_action: ir.rootAction, gold_per_hour: ir.goldPerHour,
        delta: r.goldPerHour - ir.goldPerHour });
    }
    res.stop_early = inter.sort((x, y) => y.gold_per_hour - x.gold_per_hour);
  }
  return res;
}

// ------------------------------------------------------------------ comparison
const assignKey = (a) => JSON.stringify(Object.entries(a).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));

/** POST /api/chain/compare: enumerate the cartesian product of the chain's Choices (recomputing the tree
 *  as choices change, since another recipe exposes other ingredients) with a beam search by gold/h,
 *  dedupe identical chains, rank by gold/h. */
export function compareChains(comp, reg, spec, { vary = 'auto', maxVariants = 64, includeLocked = false,
  maxEvaluations = 3000, minShare = 0.02 } = {}) {
  maxVariants = Math.max(1, Math.min(512, Math.trunc(Number(maxVariants) || 64)));
  let varySet = null;
  if (vary !== 'auto') {
    if (!Array.isArray(vary)) throw new DataError('vary must be "auto" or a list of item ids');
    varySet = new Set(vary);
  }
  const cache = new Map();
  let evaluations = 0;
  let lastError = null;
  const run = (assign) => {
    const key = assignKey(assign);
    if (cache.has(key)) return cache.get(key);
    evaluations++;
    let ev;
    try {
      const e = evaluate(comp, reg, spec, assign);
      const sig = JSON.stringify(e.choices.map((c) => [c.item.id, c.current]).sort());
      ev = { ...e, gph: e.r.goldPerHour, sig, locked: e.lockedActions.length > 0 };
    } catch (err) {
      if (!(err instanceof DataError)) throw err;
      lastError = err;
      ev = { error: err.message };
    }
    cache.set(key, ev);
    return ev;
  };
  const optsFor = (ch) => {
    let o = ch.options.filter((x) => x.compared && (includeLocked || !x.locked));
    if (!o.some((x) => x.value === ch.current) && !o.length) o = ch.options.filter((x) => x.value === ch.current);
    return o;
  };
  const score = (ev) => (ev.error ? -Infinity : ev.gph - (ev.locked && !includeLocked ? 1e15 : 0));

  const done = new Map();          // signature -> {assign, ev}
  const varied = new Map();        // item -> Choice (as first branched)
  let frontier = [{}];
  for (let depth = 0; frontier.length && depth < 64; depth++) {
    const next = [];
    const budgetLeft = evaluations < maxEvaluations;
    for (const assign of frontier) {
      const ev = run(assign);
      if (ev.error) continue;
      const ch = budgetLeft ? ev.choices.find((c) => !(c.item.id in assign) && (!varySet || varySet.has(c.item.id))
        && (c.share >= minShare || (varySet && varySet.has(c.item.id))) && optsFor(c).length >= 2) : null;
      if (!ch) {
        if (!done.has(ev.sig)) done.set(ev.sig, { assign, ev });
        continue;
      }
      if (!varied.has(ch.item.id)) varied.set(ch.item.id, ch);
      for (const o of optsFor(ch)) next.push({ ...assign, [ch.item.id]: o.value });
    }
    const uniq = new Map();
    for (const a of next) uniq.set(assignKey(a), a);
    frontier = [...uniq.values()];
    if (frontier.length > maxVariants) {
      frontier = frontier.map((a) => [a, run(a)]).filter(([, ev]) => !ev.error)
        .sort((x, y) => score(y[1]) - score(x[1])).slice(0, maxVariants).map(([a]) => a);
    }
  }
  if (!done.size) throw lastError || new ChainError('No chain could be built for this target');

  const variedItems = [...varied.keys()];
  let variants = [...done.values()].map(({ ev }) => {
    const cur = Object.fromEntries(ev.choices.map((c) => [c.item.id, c]));
    const choices = {};
    const parts = [];
    for (const item of variedItems) {
      const c = cur[item];
      if (!c) continue;
      choices[item] = c.current;
      const opt = c.options.find((o) => o.value === c.current);
      parts.push(`${c.item.name}: ${opt ? opt.label : c.current}`);
    }
    const upa = ev.r.unitsPerAction;
    const xp = xpBySkill(ev.r);
    return {
      label: parts.join(' | ') || 'Default',
      choices,
      root_action: ev.r.rootAction,
      gold_per_hour: ev.gph,
      profit_per_unit: upa ? ev.r.profitPerAction / upa : 0,
      units_per_hour: ev.r.unitsPerHour,
      xp_per_hour_total: Object.values(xp).reduce((t, v) => t + v, 0),
      xp_per_hour: xp,
      bottleneck: ev.r.bottleneck,
      locked: ev.locked,
      locked_actions: ev.lockedActions,
      warnings: ev.warnings,
      delta_vs_best: 0,
    };
  });
  variants.sort((x, y) => y.gold_per_hour - x.gold_per_hour);
  variants = variants.slice(0, maxVariants);
  let best = variants.findIndex((v) => !v.locked);
  if (best < 0) best = 0;
  for (const v of variants) v.delta_vs_best = v.gold_per_hour - variants[best].gold_per_hour;
  return {
    variants,
    varied: variedItems.map((i) => varied.get(i)),
    best_index: best,
    evaluations,
  };
}

// ------------------------------------------------------------------ rankings
/** Gold/h of every root action's chain (default choices), named after its most valuable output. */
export function rankAll(comp, reg, { optional = 'fixed' } = {}) {
  const an = new ChainAnalyzer(comp.data, { optional: comp.actions, fixedOptional: optional === 'fixed' });
  const rows = [];
  for (const [aid, c] of Object.entries(comp.actions)) {
    if (c.skill === 'bank') continue;
    let r;
    try { r = an.analyzeAction(aid); } catch (e) { if (e instanceof DataError) continue; throw e; }
    let main = null, mainVal = -Infinity;
    for (const [k, q] of Object.entries(r.rootOutputs)) {
      const v = q * an.price(k);
      if (v > mainVal || (v === mainVal && c.primary.includes(k))) { main = k; mainVal = v; }
    }
    if (!main) continue;
    const upa = r.rootOutputs[main] ?? 0;
    const locked = [...r.actionCounts.keys()].filter((a) => comp.actions[a]?.locked);
    rows.push({
      target: itemRef(reg, main), root_action: aid, action_name: c.name, skill: skillName(c.skill),
      gold_per_hour: r.goldPerHour, units_per_hour: r.actionsPerHour * upa, bottleneck: r.bottleneck,
      locked: locked.length > 0, root_locked: c.locked, locked_actions: locked,
    });
  }
  return rows.sort((x, y) => y.gold_per_hour - x.gold_per_hour);
}

/** GET /api/skills/:skill/report rows. */
export function skillReport(comp, reg, skill, { targetLevel = null, optional = 'fixed' } = {}) {
  const sk = SKILLS.find((s) => s.toLowerCase() === String(skill).toLowerCase());
  if (!sk) throw new DataError(`Unknown skill '${skill}'. Skills: ${SKILLS.join(', ')}`);
  const level = comp.player.level(sk);
  const xp = xpForLevel(level);
  const an = new ChainAnalyzer(comp.data, { optional: comp.actions, fixedOptional: optional === 'fixed' });
  const rows = an.skillReport(sk, { currentXp: xp, targetLevel, isLocked: (a) => Boolean(comp.actions[a]?.locked) });
  return {
    skill: sk, level, xp, target: targetLevel,
    rows: rows.map((r) => {
      const c = comp.actions[r.actionId];
      return {
        action_id: r.actionId, name: r.name, icon: actionIcon(c), level_req: r.levelReq, locked: r.locked,
        mode: r.mode, interval_s: comp.data.actions[r.actionId].intervalS, xp_per_hour: r.xpPerHour,
        gold_per_hour_raw: r.goldPerHourRaw, chain_gold_per_hour: r.chainGoldPerHour, chain_xp_per_hour: r.chainXpPerHour,
        chain_bottleneck: r.chainBottleneck, chain_error: r.chainError || null, hours_to_target: r.hoursToTarget,
        outputs_per_hour: Object.entries(r.itemsPerHour).map(([k, q]) => ({ ...itemRef(reg, k), qty: q })),
        notes: c.notes,
      };
    }),
  };
}
