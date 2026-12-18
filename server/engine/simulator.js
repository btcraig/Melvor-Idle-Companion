// Plan simulator: runs an ordered list of steps on a timeline. Port of melvor_sim/simulator.py.
//
// Active steps occupy the player one at a time. Passive tasks (e.g. Farming plots) run in slots
// concurrently with everything else and harvest/replant on their own cycle timer.
// Modes: expected (deterministic expected values) or Monte Carlo (rng given: every action / slot rolled).
//
// Step types:
//   {"action": id, "minutes"|"hours"|"count": n, "until_exhausted": bool}
//   {"passive_start": id, "slots": n, "replant": true}
//   {"passive_stop": id}
//   {"wait_minutes": n}
//   {"wait_for_passive": id}
//   {"buy": item, "qty": n, "from_bank"?: bool}
//   {"sell": item|"all", "qty": n}
//   {"repeat": n, "steps": [...]}
import { DataError } from '../lib/router.js';
import { ModifierSet } from './models.js';
import { Rng } from './rng.js';

const EPS = 1e-9;
const MAX_ITER = 20_000_000;

export class SimResult {
  constructor(f) { Object.assign(this, f); }
  get netGold() {
    const end = this.gold + (this.sellRemaining ? this.remainingValue : 0);
    const start = this.startGold + (this.sellRemaining ? this.startValue : 0);
    return end - start;
  }
  get goldPerMin() { return this.totalS > 0 ? this.netGold / (this.totalS / 60) : 0; }
  perHour(d) {
    const h = this.totalS / 3600;
    return h > 0 ? Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v / h])) : {};
  }
}

const inc = (m, k, v) => { m[k] = (m[k] ?? 0) + v; };

export class Simulator {
  constructor(data, mods = null, rng = null) {
    this.data = data;
    this.mods = mods || new ModifierSet();
    this.rng = rng;   // null => expected-value mode
  }

  run(plan) {
    this.inv = {};
    for (const [k, v] of Object.entries(plan.starting_inventory || {})) { this.data.item(k); inc(this.inv, k, Number(v)); }
    this.gold = Number(plan.starting_gold || 0);
    this.timeS = 0;
    this.activeS = 0;
    this.xp = {};
    this.mastery = {};
    this.produced = {};
    this.passives = new Map();
    this.steps = [];
    const startGold = this.gold, startValue = this.inventoryValue();
    this.runSteps(plan.steps || []);
    const passive = [...this.passives.values()].map((r) => ({
      action: r.action.id, slots: r.slots, cycles: r.cycles, growing: r.planted, replant: r.replant,
      next_harvest_s: r.nextTime === Infinity ? null : r.nextTime,
    }));
    return new SimResult({
      totalS: this.timeS, activeS: this.activeS, startGold, startValue, gold: this.gold,
      inventory: Object.fromEntries(Object.entries(this.inv).filter(([, v]) => v > EPS)),
      remainingValue: this.inventoryValue(), sellRemaining: plan.sell_remaining === undefined ? true : Boolean(plan.sell_remaining),
      xp: { ...this.xp }, mastery: Object.fromEntries(Object.entries(this.mastery).filter(([, v]) => v)),
      produced: Object.fromEntries(Object.entries(this.produced).filter(([, v]) => v > EPS)), passive, steps: this.steps,
    });
  }

  price(id) {
    const it = this.data.item(id);
    return it.sellable ? it.sellPrice * this.mods.sellMult : 0;
  }

  inventoryValue() {
    let t = 0;
    for (const [k, q] of Object.entries(this.inv)) if (q > EPS) t += q * this.price(k);
    return t;
  }

  addOutputs(a, n, outs, xp) {
    for (const [k, q] of Object.entries(outs)) { inc(this.inv, k, q * n); inc(this.produced, k, q * n); }
    inc(this.xp, a.skill, xp * n);
  }

  inputCap(cons) {
    let cap = Infinity;
    for (const [k, q] of Object.entries(cons)) if (q > 0) cap = Math.min(cap, Math.max(this.inv[k] ?? 0, 0) / q);
    return cap;
  }

  consume(cons, n) {
    for (const [k, q] of Object.entries(cons)) {
      this.inv[k] = (this.inv[k] ?? 0) - q * n;
      if (Math.abs(this.inv[k]) < EPS) this.inv[k] = 0;
    }
  }

  hasInputs(a) { return Object.entries(a.inputs).every(([k, q]) => (this.inv[k] ?? 0) + EPS >= q); }

  /** Fractional quantities are drop chances: 0.02 -> 2% chance of 1; 2.5 -> 2 plus 50% of 1 more. */
  rollQty(q) {
    const out = {};
    for (const [k, v] of Object.entries(q)) {
      const b = Math.floor(v);
      out[k] = b + (this.rng.random() < v - b ? 1 : 0);
    }
    return out;
  }

  rollOne(a) {
    const rng = this.rng;
    if (rng.random() < a.successChance) {
      const mult = rng.random() < a.doubleChance ? 2 : 1;
      this.addOutputs(a, mult, this.rollQty(a.outputs), 0);
      inc(this.xp, a.skill, a.xp);
    } else {
      this.addOutputs(a, 1, this.rollQty(a.failOutputs), 0);
      inc(this.xp, a.skill, a.failXp);
    }
    inc(this.mastery, a.id, a.masteryXp);
  }

  consumeMc(a) {
    if (Object.keys(a.inputs).length && this.rng.random() >= a.preserveChance) {
      for (const [k, q] of Object.entries(a.inputs)) this.inv[k] = (this.inv[k] ?? 0) - q;
    }
  }

  plant(run) {
    const a = run.action;
    let k;
    if (!this.rng) {
      const cons = a.expectedInputs();
      k = Math.min(run.slots, this.inputCap(cons));
      this.consume(cons, k);
    } else {
      k = 0;
      while (k < run.slots && this.hasInputs(a)) { this.consumeMc(a); k++; }
    }
    run.planted = k;
    run.nextTime = k > EPS ? this.timeS + a.intervalS : Infinity;
  }

  harvest(run) {
    const a = run.action;
    if (!this.rng) {
      this.addOutputs(a, run.planted, a.expectedOutputs(), a.expectedXp());
      inc(this.mastery, a.id, a.masteryXp * run.planted);
    } else {
      for (let i = 0; i < Math.round(run.planted); i++) this.rollOne(a);
    }
    run.cycles += run.planted;
    run.planted = 0;
    run.nextTime = Infinity;
    if (run.replant) this.plant(run);
  }

  nextEvent() {
    let t = Infinity;
    for (const r of this.passives.values()) t = Math.min(t, r.nextTime);
    return t;
  }

  advanceTo(t) {
    for (;;) {
      let run = null;
      for (const r of this.passives.values()) if (r.nextTime <= t + EPS && (!run || r.nextTime < run.nextTime)) run = r;
      if (!run) break;
      this.timeS = Math.max(this.timeS, run.nextTime);
      this.harvest(run);
    }
    this.timeS = Math.max(this.timeS, t);
  }

  retryStalled() {
    for (const r of this.passives.values()) if (r.replant && r.planted <= EPS && r.nextTime === Infinity) this.plant(r);
  }

  step(label, start, seconds = 0, actions = 0, goldDelta = 0, note = '') {
    this.steps.push({ label, start_s: start, seconds, actions, gold_delta: goldDelta, note });
  }

  runSteps(steps) {
    for (const st of steps) {
      if ('repeat' in st) {
        for (let i = 0; i < Math.trunc(st.repeat); i++) this.runSteps(st.steps || []);
        continue;
      }
      this.retryStalled();
      if ('action' in st) this.doAction(st);
      else if ('passive_start' in st) this.doPassiveStart(st);
      else if ('passive_stop' in st) {
        const run = this.passives.get(st.passive_stop);
        if (run) run.replant = false;
        this.step(`stop ${st.passive_stop}`, this.timeS);
      } else if ('wait_minutes' in st) {
        const start = this.timeS;
        this.advanceTo(this.timeS + Number(st.wait_minutes) * 60);
        this.step(`wait ${st.wait_minutes} min`, start, this.timeS - start);
      } else if ('wait_for_passive' in st) this.doWaitPassive(st.wait_for_passive);
      else if ('sell' in st) this.doSell(st);
      else if ('buy' in st) this.doBuy(st);
      else throw new DataError(`Unrecognised step: ${JSON.stringify(st)}`);
    }
  }

  doPassiveStart(st) {
    const a = this.mods.apply(this.data.action(st.passive_start));
    if (!a.passive) throw new DataError(`'${a.id}' is not a passive action`);
    const cap = this.data.poolCapacity(a.pool, this.mods.slots);
    let used = 0;
    for (const r of this.passives.values()) {
      if (r.action.pool === a.pool && r.action.id !== a.id && (r.replant || r.planted > EPS)) used += r.slots;
    }
    const slots = Math.trunc(st.slots ?? cap - used);
    if (slots <= 0 || used + slots > cap) {
      throw new DataError(`Slot pool '${a.pool}' has ${cap} slots, ${used} in use; cannot start ${slots} for '${a.id}'`);
    }
    let run = this.passives.get(a.id);
    const replant = st.replant === undefined ? true : Boolean(st.replant);
    if (run && run.planted > EPS) {
      run.slots = slots;
      run.replant = replant;
    } else {
      run = { action: a, slots, replant, planted: 0, nextTime: Infinity, cycles: 0 };
      this.passives.set(a.id, run);
      this.plant(run);
    }
    this.step(`start ${a.name} x${slots} slots`, this.timeS, 0, 0, 0, run.planted > EPS ? '' : 'no inputs; waiting');
  }

  doWaitPassive(aid) {
    const run = this.passives.get(aid);
    const start = this.timeS;
    if (!run || run.nextTime === Infinity) { this.step(`wait for ${aid}`, start, 0, 0, 0, 'not running'); return; }
    this.advanceTo(run.nextTime);
    this.step(`wait for ${aid}`, start, this.timeS - start);
  }

  doSell(st) {
    const target = st.sell;
    const ids = target === 'all' ? Object.keys(this.inv).filter((k) => this.inv[k] > EPS) : [target];
    let total = 0;
    for (const iid of ids) {
      if (!this.data.item(iid).sellable) continue;
      const have = this.inv[iid] ?? 0;
      const qty = st.qty === undefined || st.qty === null || st.qty === 'all' || target === 'all' ? have : Math.min(Number(st.qty), have);
      this.inv[iid] = have - qty;
      total += qty * this.price(iid);
    }
    this.gold += total;
    this.step(`sell ${target}`, this.timeS, 0, 0, total);
  }

  doBuy(st) {
    const item = this.data.item(st.buy);
    const qty = Number(st.qty);
    let cost, label;
    if (item.buyPrice !== null) { cost = qty * item.buyPrice; label = `buy ${qty} ${item.id}`; }
    else if (this.data.bought.has(item.id) || st.from_bank) {
      cost = qty * (item.sellable ? item.sellPrice : 0);
      label = `take ${qty} ${item.id} from bank`;
    } else throw new DataError(`Item '${item.id}' has no buy_price`);
    inc(this.inv, item.id, qty);
    this.gold -= cost;
    this.step(label, this.timeS, 0, 0, -cost);
  }

  doAction(st) {
    const a = this.mods.apply(this.data.action(st.action));
    if (a.passive) throw new DataError(`'${a.id}' is passive; use passive_start`);
    const minutes = Number(st.minutes || 0) + 60 * Number(st.hours || 0);
    let limit = Infinity;
    if ('count' in st) limit = Number(st.count);
    if (minutes > 0) {
      const byTime = minutes * 60 / a.intervalS;
      limit = Math.min(limit, this.rng ? Math.floor(byTime + EPS) : byTime);
    }
    const until = Boolean(st.until_exhausted);
    if (limit === Infinity && !until) throw new DataError(`Step for '${a.id}' needs 'minutes', 'hours', 'count' or 'until_exhausted'`);
    if (until && !Object.keys(a.inputs).length) throw new DataError(`'${a.id}' has no inputs; until_exhausted would never stop`);
    const start = this.timeS;
    const done = this.rng ? this.actionMc(a, limit) : this.actionExpected(a, limit);
    const short = limit !== Infinity && done < limit - Math.max(1e-6, 1e-6 * limit);
    this.step(a.name, start, this.timeS - start, done, 0, short ? 'inputs ran out early' : '');
  }

  actionExpected(a, limit) {
    const cons = a.expectedInputs(), outs = a.expectedOutputs(), xp = a.expectedXp();
    let remaining = limit, done = 0;
    for (let i = 0; i < MAX_ITER; i++) {
      if (remaining <= EPS) break;
      this.advanceTo(this.timeS);
      const kTime = (this.nextEvent() - this.timeS) / a.intervalS;
      const cap = this.inputCap(cons);
      const n = Math.min(remaining, kTime, cap);
      if (n === Infinity) throw new DataError(`'${a.id}' has unbounded length`);
      this.consume(cons, n);
      this.addOutputs(a, n, outs, xp);
      inc(this.mastery, a.id, a.masteryXp * n);
      this.timeS += n * a.intervalS;
      this.activeS += n * a.intervalS;
      remaining -= n;
      done += n;
      if (cap < kTime - EPS && cap < remaining + n - EPS) break;   // inputs exhausted before the next harvest
    }
    return done;
  }

  actionMc(a, limit) {
    let done = 0;
    while (done < limit) {
      if (done >= MAX_ITER) throw new DataError(`'${a.id}' exceeded ${MAX_ITER} actions in one step`);
      this.advanceTo(this.timeS);
      if (!this.hasInputs(a)) break;
      this.consumeMc(a);
      this.rollOne(a);
      this.timeS += a.intervalS;
      this.activeS += a.intervalS;
      done++;
    }
    return done;
  }
}

/** Repeat a plan with seeds seed..seed+runs-1; summary of gold/min. */
export function runMonteCarlo(data, mods, plan, runs, seed = 0) {
  if (runs < 1) throw new DataError(`Monte Carlo needs at least 1 run (got ${runs})`);
  const results = [];
  for (let i = 0; i < runs; i++) results.push(new Simulator(data, mods, new Rng(seed + i)).run(plan));
  const gpm = results.map((r) => r.goldPerMin).sort((x, y) => x - y);
  const pct = (p) => gpm[Math.min(gpm.length - 1, Math.trunc(p * gpm.length))];
  const mean = gpm.reduce((t, v) => t + v, 0) / runs;
  const skills = new Set(results.flatMap((r) => Object.keys(r.xp)));
  const xph = {};
  for (const s of skills) xph[s] = results.reduce((t, r) => t + (r.perHour(r.xp)[s] ?? 0), 0) / runs;
  return {
    runs, mean_gpm: mean,
    stdev_gpm: runs > 1 ? Math.sqrt(gpm.reduce((t, v) => t + (v - mean) ** 2, 0) / runs) : 0,
    p5_gpm: pct(0.05), p95_gpm: pct(0.95),
    mean_net: results.reduce((t, r) => t + r.netGold, 0) / runs,
    mean_xp_per_hour: xph, results,
  };
}
