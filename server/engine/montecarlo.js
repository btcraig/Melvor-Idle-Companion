// Fast Monte Carlo for one activity or a whole chain.
//
// Instead of rolling every action, each run samples per-run totals:
//   - action counts over a time budget from the action's interval distribution (renewal process):
//     exact interval sampling for small counts, the renewal CLT (normal) for large counts. Interval
//     distributions come from the skill engines (CompiledAction.mc.interval): fishing casts uniform
//     between min and max, mining hits until the rock breaks (with the guaranteed-break bar), woodcutting
//     hits per cut, thieving retries + stuns, hunting trap attempts, artisan skipped steps;
//   - successes (cooking) and drops from binomials (exact rolls for small n, waiting-time sampling for
//     rare drops, normal approximation for large counts), doubling as a binomial on the drops;
//   - ingredient use from binomials on preservation.
// A seedable PRNG (xoshiro128**) makes results reproducible with `seed`.
import { DataError } from '../lib/router.js';
import { Rng } from './rng.js';
import { itemRef, actionIcon } from './icons.js';
import { intervalMean } from './skills.js';
import { evaluate, skillName } from './chainapi.js';
import { levelForXp, LEVEL_CAP, xpForLevel } from './xp.js';

// ------------------------------------------------------------------ intervals
function intervalVar(iv, mean) { // eslint-disable-line no-unused-vars
  switch (iv.kind) {
    case 'uniform': return (iv.max - iv.min) ** 2 / 12;
    case 'geom': return iv.b * iv.b * iv.reps * (1 - iv.p) / (iv.p * iv.p);
    case 'pmf': {
      let m = 0, m2 = 0;
      iv.probs.forEach((pk, i) => { m += (i + 1) * pk; m2 += (i + 1) * (i + 1) * pk; });
      return iv.unit * iv.unit * Math.max(0, m2 - m * m);
    }
    default: return 0;
  }
}

/** Interval sampler for an action: {mean, var, sample(rng)} in seconds. */
export function intervalModel(c, intervalS) {
  const iv = c?.mc?.interval || { kind: 'fixed' };
  const mean = intervalS;
  let sample;
  if (iv.kind === 'uniform') sample = (rng) => iv.min + (iv.max - iv.min) * rng.random();
  else if (iv.kind === 'geom') {
    sample = (rng) => {
      let t = iv.a;
      for (let i = 0; i < iv.reps; i++) t += iv.b * rng.geometric(iv.p);
      return t;
    };
  } else if (iv.kind === 'pmf') {
    const cdf = [];
    let acc = 0;
    for (const pk of iv.probs) cdf.push((acc += pk));
    sample = (rng) => {
      const u = rng.random() * acc;
      let lo = 0, hi = cdf.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
      return iv.unit * (lo + 1);
    };
  } else sample = () => mean;
  const m = iv.kind === 'fixed' ? mean : intervalMean(iv, mean);
  return { kind: iv.kind, mean: m, var: intervalVar(iv, m), sample };
}

const EXACT_LIMIT = 400;

/** Actions completed in `budget` seconds (renewal process). `stochasticRound`: fractional expected counts
 *  of deterministic intervals are rounded at random (unbiased) instead of floored. */
export function sampleCount(rng, model, budget, stochasticRound = false) {
  if (budget <= 0 || !(model.mean > 0)) return 0;
  const expected = budget / model.mean;
  if (model.var <= 0) return stochasticRound ? rng.round(expected) : Math.floor(expected + 1e-9);
  if (expected <= EXACT_LIMIT) {
    let t = 0, n = 0;
    for (;;) {
      t += model.sample(rng);
      if (t > budget + 1e-9) return n;
      n++;
    }
  }
  const sd = Math.sqrt(budget * model.var / model.mean ** 3);
  return Math.max(0, Math.round(expected + sd * rng.normal()));
}

/** Sample outputs, inputs and XP for n actions of compiled action c. */
export function sampleBatch(rng, c, n, xpPerAction) {
  const mc = c.mc;
  const succRate = mc.success ?? 1;
  const succ = succRate < 1 ? rng.binomial(n, succRate) : n;
  const hits = Math.round(n * (mc.hits ?? 1));
  const outputs = new Map();
  for (const o of mc.outputs) {
    const base = o.perHit ? hits : o.onSuccess ? succ : n;
    const trials = base * o.n;
    const k = o.p >= 1 ? trials : rng.binomial(trials, o.p);
    const dbl = o.d > 0 ? rng.binomial(k, o.d) : 0;
    const q = o.q * (k + dbl);
    if (q) outputs.set(o.item, (outputs.get(o.item) ?? 0) + q);
  }
  const inputs = new Map();
  for (const i of mc.inputs) {
    const used = i.keep >= 1 ? n * i.q : i.q * rng.binomial(n, i.keep);
    if (used) inputs.set(i.item, (inputs.get(i.item) ?? 0) + used);
  }
  const xp = succRate < 1 ? succ * (xpPerAction / succRate) : n * xpPerAction;
  return { outputs, inputs, xp };
}

// ------------------------------------------------------------------ statistics
export function stat(values, bins = 20) {
  const n = values.length;
  if (!n) return { mean: 0, std: 0, min: 0, p5: 0, p25: 0, p50: 0, p75: 0, p95: 0, max: 0, histogram: { bins: [0, 0], counts: [0] } };
  const s = Float64Array.from(values).sort();
  let mean = 0;
  for (const v of s) mean += v;
  mean /= n;
  let v2 = 0;
  for (const v of s) v2 += (v - mean) ** 2;
  const q = (p) => {
    const pos = p * (n - 1);
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  };
  const min = s[0], max = s[n - 1];
  let edges, counts;
  if (max - min <= 1e-12 * Math.max(1, Math.abs(max))) {
    edges = [min, max];
    counts = [n];
  } else {
    const w = (max - min) / bins;
    edges = Array.from({ length: bins + 1 }, (_, i) => min + w * i);
    counts = new Array(bins).fill(0);
    for (const v of s) counts[Math.min(bins - 1, Math.floor((v - min) / w))]++;
  }
  return { mean, std: Math.sqrt(v2 / n), min, p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95), max,
    histogram: { bins: edges, counts } };
}

function checkArgs(hours, runs) {
  hours = Number(hours ?? 8);
  runs = Math.trunc(Number(runs ?? 500));
  if (!(hours > 0) || hours > 24 * 30) throw new DataError('hours must be > 0 and <= 720');
  if (!(runs >= 1) || runs > 20000) throw new DataError('runs must be between 1 and 20000');
  return [hours, runs];
}

function itemRows(reg, perRun, runs, extra = () => ({})) {
  const rows = [];
  for (const [id, vals] of perRun) {
    while (vals.length < runs) vals.push(0);
    const st = stat(vals);
    rows.push({ ...itemRef(reg, id), stat: st, p_at_least_one: vals.filter((v) => v > 0).length / runs, ...extra(id, st) });
  }
  return rows;
}

function push(map, key, run, v) {
  let arr = map.get(key);
  if (!arr) map.set(key, (arr = []));
  while (arr.length < run) arr.push(0);
  arr.push(v);
}

// ------------------------------------------------------------------ activity
/** POST /api/simulate/activity: one action repeated for `hours`. Gold = output sell value minus inputs at
 *  shop price (else sell value), as in the skill report's raw gold/h. */
export function simulateActivity(comp, reg, actionId, { hours = 8, runs = 500, seed = null } = {}) {
  const t0 = performance.now();
  [hours, runs] = checkArgs(hours, runs);
  const c = comp.actions[actionId];
  const a = comp.data.actions[actionId];
  if (!c || !a) throw new DataError(`Unknown action '${actionId}'`);
  seed = seed === null || seed === undefined ? Math.floor(Math.random() * 2 ** 31) : Math.trunc(Number(seed));
  const rng = new Rng(seed);
  const T = hours * 3600;
  const model = intervalModel(c, a.intervalS);
  const notes = [];
  let slots = 1;
  if (a.passive) {
    slots = comp.data.poolCapacity(a.pool);
    if (slots <= 0) { notes.push('no slots owned for this passive action; simulated with 1'); slots = 1; }
    notes.push(`passive: ${slots} slot(s), a harvest every ${(a.intervalS / 3600).toFixed(2)} h (only completed cycles count)`);
  }
  const price = (k) => { const it = comp.data.items[k]; return it && it.sellable ? it.sellPrice : 0; };
  const cost = (k) => { const it = comp.data.items[k]; return it ? (it.buyPrice ?? (it.sellable ? it.sellPrice : 0)) : 0; };
  const skill = skillName(c.skill);
  const actions = [], gold = [], xp = [];
  const outs = new Map(), ins = new Map();
  for (let run = 0; run < runs; run++) {
    const n = a.passive ? slots * Math.floor(T / a.intervalS + 1e-9) : sampleCount(rng, model, T);
    const b = sampleBatch(rng, c, n, a.xp);
    let g = 0;
    for (const [k, q] of b.outputs) { g += q * price(k); push(outs, k, run, q); }
    for (const [k, q] of b.inputs) { g -= q * cost(k); push(ins, k, run, q); }
    actions.push(n);
    gold.push(g);
    xp.push(b.xp);
  }
  const res = {
    action_id: actionId, name: c.name, skill, hours, runs, seed,
    actions: stat(actions),
    gold: stat(gold),
    gold_per_hour: stat(gold.map((x) => x / hours)),
    xp: { [skill]: stat(xp) },
    outputs: itemRows(reg, outs, runs, (id) => ({ expected: (a.outputs[id] ?? 0) * (a.passive ? slots * 3600 / a.intervalS : 3600 / a.intervalS) * hours }))
      .sort((x, y) => y.stat.mean * price(y.id) - x.stat.mean * price(x.id)),
    inputs_used: itemRows(reg, ins, runs),
    expected: {
      actions: a.passive ? slots * T / a.intervalS : T / a.intervalS,
      interval_s: a.intervalS,
      interval_model: model.kind,
    },
    notes,
  };
  if (c.skill !== 'bank') {
    const sk = skill;
    const level = comp.player.level(sk);
    if (level < LEVEL_CAP) {
      const startXp = xpForLevel(level);
      const ends = xp.map((v) => levelForXp(startXp + v));
      res.level_ups = { [sk]: { start_level: level, start_xp: startXp, end_level: stat(ends), p_level_up: ends.filter((l) => l > level).length / runs } };
    }
  }
  res.time_ms = performance.now() - t0;
  return res;
}

// ------------------------------------------------------------------ chain
/** POST /api/simulate/chain: the steady-state chain run for `hours`. Each action gets the share of time
 *  (or slot time) the chain gives it; actions run leaves-first, each limited by what its ingredients made;
 *  shop-bought, bank (stock), loop and fixed optional inputs are bought as needed. Left-over intermediate
 *  items are sold at their sell value (only target outputs when sell_byproducts is false). */
export function simulateChain(comp, reg, spec, { hours = 8, runs = 500, seed = null } = {}) {
  const t0 = performance.now();
  [hours, runs] = checkArgs(hours, runs);
  seed = seed === null || seed === undefined ? Math.floor(Math.random() * 2 ** 31) : Math.trunc(Number(seed));
  const ev = evaluate(comp, reg, spec);
  const { an, r, tree } = ev;
  const aph = r.actionsPerHour;
  if (!(aph > 0)) throw new DataError('This chain has no throughput (no slots or time available)');
  // processing order: children before parents (post-order), each action once
  const order = [];
  const post = (n) => {
    for (const ch of n.children) post(ch);
    if (n.actionId && !order.includes(n.actionId)) order.push(n.actionId);
  };
  post(tree);
  for (const aid of r.actionCounts.keys()) if (!order.includes(aid)) order.unshift(aid);
  const pos = new Map(order.map((a, i) => [a, i]));
  // which inputs come from an earlier action in the chain (else bought / stock / loop / fixed)
  const producedBy = (aid, item) => {
    if (an.isFixed(aid, item)) return null;
    const [p] = an._producer(item);
    if (!p || !r.actionCounts.has(p.id)) return null;
    return pos.get(p.id) < pos.get(aid) ? p.id : null;
  };
  const steps = order.map((aid) => {
    const c = comp.actions[aid];
    const a = an.eff(aid);
    const expected = (r.actionCounts.get(aid) ?? 0) * aph * hours;
    const chainInputs = Object.keys(a.expectedInputs()).filter((k) => producedBy(aid, k));
    return { aid, c, a, expected, model: intervalModel(c, a.intervalS), chainInputs: new Set(chainInputs) };
  });
  const rootOuts = new Set(Object.keys(r.rootOutputs));
  const price = (k) => an.price(k);
  const gold = [], gph = [];
  const xpRuns = new Map(), outRuns = new Map(), inRuns = new Map(), actRuns = new Map();
  for (let run = 0; run < runs; run++) {
    const rng = new Rng((seed + Math.imul(run, 0x9e3779b1)) >>> 0);
    const inv = new Map();
    const bought = new Map();
    const xp = new Map();
    let spent = 0;
    for (const st of steps) {
      const { a, c } = st;
      let n;
      if (a.passive) n = rng.round(st.expected);
      else n = sampleCount(rng, st.model, st.expected * a.intervalS, true);
      // limited by chain-made ingredients
      for (const k of st.chainInputs) {
        const per = a.expectedInputs()[k];
        if (per > 0) n = Math.min(n, Math.floor((inv.get(k) ?? 0) / per + 1e-9));
      }
      n = Math.max(0, n);
      const b = sampleBatch(rng, c, n, a.expectedXp());
      for (const [k, q0] of b.inputs) {
        if (st.chainInputs.has(k)) {
          const have = inv.get(k) ?? 0;
          inv.set(k, Math.max(0, have - q0));
        } else {
          bought.set(k, (bought.get(k) ?? 0) + q0);
          spent += q0 * an.supplyCost(k);
        }
      }
      for (const [k, q] of b.outputs) inv.set(k, (inv.get(k) ?? 0) + q);
      const sk = skillName(c.skill);
      if (c.skill !== 'bank') xp.set(sk, (xp.get(sk) ?? 0) + b.xp);
      push(actRuns, st.aid, run, n);
    }
    let value = 0;
    for (const [k, q] of inv) {
      if (q <= 1e-9) continue;
      if (spec.sellByproducts || rootOuts.has(k)) value += q * price(k);
      push(outRuns, k, run, q);
    }
    for (const [k, q] of bought) push(inRuns, k, run, q);
    for (const [k, v] of xp) push(xpRuns, k, run, v);
    gold.push(value - spent);
    gph.push((value - spent) / hours);
  }
  const xpOut = {};
  for (const [k, vals] of xpRuns) { while (vals.length < runs) vals.push(0); xpOut[k] = stat(vals); }
  const outputs = itemRows(reg, outRuns, runs).sort((x, y) => y.stat.mean * price(y.id) - x.stat.mean * price(x.id));
  const inputsUsed = itemRows(reg, inRuns, runs, (id) => ({ unit_cost: an.supplyCost(id) }))
    .sort((x, y) => y.stat.mean * y.unit_cost - x.stat.mean * x.unit_cost);
  const actions = [...actRuns].map(([aid, vals]) => {
    while (vals.length < runs) vals.push(0);
    return { action_id: aid, name: comp.actions[aid].name, skill: skillName(comp.actions[aid].skill), stat: stat(vals),
      expected: (r.actionCounts.get(aid) ?? 0) * aph * hours };
  });
  return {
    target: ev.targetItem ? itemRef(reg, ev.targetItem) : { id: r.rootAction, name: comp.actions[r.rootAction].name, icon: actionIcon(comp.actions[r.rootAction]) },
    root_action: r.rootAction, hours, runs, seed,
    expected: { gold: r.goldPerHour * hours, gold_per_hour: r.goldPerHour, units: r.unitsPerHour * hours },
    gold: stat(gold),
    gold_per_hour: stat(gph),
    xp: xpOut,
    outputs,
    inputs_used: inputsUsed,
    actions,
    warnings: ev.warnings,
    time_ms: performance.now() - t0,
  };
}

export { Rng };
