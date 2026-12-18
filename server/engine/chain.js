// Steady-state production-chain analysis. Port of melvor_sim/chain.py.
//
// A chain is rooted at one action (or at the action that makes a target item) and expands every input
// recursively down to gathered or bought materials. For each root action it accumulates active seconds
// (player time), slot-seconds per slot pool (passive actions such as Farming plots), bought-input cost,
// output value, by-product value, XP and mastery XP. Throughput (root actions per hour) is the minimum
// of the active-time limit and each slot pool's limit.
//
// Every total is linear in quantity, so the totals for one unit of each item are computed once per
// analyzer and scaled (_unit). The returned tree expands each distinct subtree once; later identical
// appearances are `repeat` nodes with their quantity but no children.
//
// Additions over the Python version:
//   stock          - items taken from the bank at their sell value instead of being made or bought;
//   fixedOptional  - with `optional` (id -> CompiledAction), equipped consumables that an action can do
//                    without (potions, bait, chisels: CompiledAction.optionalInputs) are supplied at a
//                    fixed cost (shop price, else sell value) instead of being expanded into their own
//                    chains. Keeps chains short and comparisons readable. Off = Python behaviour.
import { DataError } from '../lib/router.js';
import { ModifierSet } from './models.js';
import { xpForLevel } from './xp.js';

export class ChainError extends DataError {}

export class ChainNode {
  constructor(itemId, qty, source, actionId = null, actions = 0, passive = false) {
    this.itemId = itemId;        // null for an action-target root
    this.qty = qty;              // units of this item per root action
    this.source = source;        // "action" | "buy" | "loop" | "stock"
    this.actionId = actionId;
    this.actions = actions;      // actions of actionId per root action
    this.passive = passive;
    this.children = [];
    this.repeat = false;         // identical subtree expanded earlier; children omitted
    this.ref = 0;                // expansion id; a repeat node carries the id of that earlier subtree
    this.optional = false;       // equipped consumable supplied at a fixed cost
  }
}

const EMPTY = new Set();

function addInto(dst, src, k) {
  for (const [key, v] of src) dst.set(key, (dst.get(key) ?? 0) + v * k);
}
const sumMap = (m) => { let t = 0; for (const v of m.values()) t += v; return t; };

export class ChainResult {
  constructor(f) { Object.assign(this, f); this._root = null; }

  /** Recipe tree, built on first use. */
  get root() {
    if (!this._root && this.buildTree) this._root = this.buildTree();
    return this._root;
  }

  limits() {
    const lim = {};
    if (this.activeS > 0) lim['active time'] = 3600 / this.activeS;
    for (const [pool, ss] of this.slotS) if (ss > 0) lim[`slots:${pool}`] = (this.capacities[pool] ?? 1) * 3600 / ss;
    return lim;
  }

  get actionsPerHour() {
    const v = Object.values(this.limits());
    return v.length ? Math.min(...v) : 0;
  }

  get bottleneck() {
    const lim = this.limits();
    let best = null;
    for (const [k, v] of Object.entries(lim)) if (best === null || v < lim[best]) best = k;
    return best ?? '-';
  }

  get profitPerAction() { return this.outputValue + this.byproductValue - this.buyCost; }
  get goldPerHour() { return this.profitPerAction * this.actionsPerHour; }
  get goldPerMin() { return this.goldPerHour / 60; }
  get unitsPerHour() { return this.actionsPerHour * this.unitsPerAction; }
  /** Active (player) seconds per target unit. */
  get secondsPerUnit() { return this.unitsPerAction ? this.activeS / this.unitsPerAction : 0; }
  get activeUtilization() { return this.activeS * this.actionsPerHour / 3600; }

  perHour(m) {
    const aph = this.actionsPerHour;
    const out = {};
    for (const [k, v] of (m instanceof Map ? m : Object.entries(m))) out[k] = v * aph;
    return out;
  }
  xpPerHour() { return this.perHour(this.xp); }
  itemsPerHour() { return this.perHour(this.rootOutputs); }
  slotsBusy() { return this.perHour(new Map([...this.slotS].map(([p, ss]) => [p, ss / 3600]))); }
  timeShare() {
    if (this.activeS <= 0) return {};
    return Object.fromEntries([...this.actionActiveS].map(([a, s]) => [a, s / this.activeS]));
  }
}

export class ChainAnalyzer {
  /** @param {import('./data.js').GameData} data */
  constructor(data, { mods = null, buy = [], producers = {}, stock = [], valueByproducts = true, optional = null,
    fixedOptional = false, lenient = false } = {}) {
    this.data = data;
    this.mods = mods || new ModifierSet();
    this.buy = new Set(buy);
    this.producers = { ...(producers || {}) };
    this.stock = new Set(stock);
    this.valueByproducts = valueByproducts;
    this.optional = optional;                 // action id -> CompiledAction (for optionalInputs)
    this.fixedOptional = Boolean(fixedOptional && optional);
    this.lenient = lenient;                   // unsourceable items: taken from the bank at sell value...
    this.missing = new Set();                 // ...and remembered here (for warnings)
    this._units = new Map();                  // item -> [unit]
    this._unitAt = new Map();                 // item + stack key -> unit
    this._eff = new Map();
    this._uid = 0;
  }

  // ------------------------------------------------------------- helpers
  price(itemId) {
    const it = this.data.item(itemId);
    return it.sellable ? it.sellPrice * this.mods.sellMult : 0;
  }

  eff(actionId) {
    let a = this._eff.get(actionId);
    if (!a) this._eff.set(actionId, (a = this.mods.apply(this.data.action(actionId))));
    return a;
  }

  capacity(pool) { return this.data.poolCapacity(pool, this.mods.slots); }

  isFixed(actionId, itemId) {
    return this.fixedOptional && Boolean(this.optional[actionId]?.optionalInputs.has(itemId));
  }

  /** Price paid for an item that is supplied rather than made (buy price, else its sell value). */
  supplyCost(itemId) {
    const it = this.data.item(itemId);
    if (this.stock.has(itemId)) return this.price(itemId);
    return it.buyPrice !== null ? it.buyPrice : this.price(itemId);
  }

  _newUnit(f) {
    return { counts: new Map(), active: new Map(), slot: new Map(), bought: new Map(), xp: new Map(), mastery: new Map(),
      cost: 0, byp: 0, reached: EMPTY, inStack: EMPTY, ...f, uid: ++this._uid };
  }

  _fixedUnit(itemId) {
    const key = itemId + '\u0001fixed';
    let u = this._unitAt.get(key);
    if (!u) {
      const price = this.data.item(itemId).buyPrice ?? this.price(itemId);
      u = this._newUnit({ bought: new Map([[itemId, 1]]), cost: price });
      this._unitAt.set(key, u);
    }
    return u;
  }

  _inputUnit(actionId, itemId, stack) {
    return this.isFixed(actionId, itemId) ? this._fixedUnit(itemId) : this._unit(itemId, stack);
  }

  _reset() {
    this._acc = { counts: new Map(), active: new Map(), slot: new Map(), bought: new Map(), xp: new Map(), mastery: new Map(),
      cost: 0, byp: 0 };
  }

  _account(a, n) {
    const acc = this._acc;
    acc.counts.set(a.id, (acc.counts.get(a.id) ?? 0) + n);
    if (a.passive) acc.slot.set(a.pool, (acc.slot.get(a.pool) ?? 0) + n * a.intervalS);
    else acc.active.set(a.id, (acc.active.get(a.id) ?? 0) + n * a.intervalS);
    acc.xp.set(a.skill, (acc.xp.get(a.skill) ?? 0) + n * a.expectedXp());
    acc.mastery.set(a.id, (acc.mastery.get(a.id) ?? 0) + n * a.masteryXp);
  }

  _add(u, k) {
    const acc = this._acc;
    for (const f of ['counts', 'active', 'slot', 'bought', 'xp', 'mastery']) addInto(acc[f], u[f], k);
    acc.cost += u.cost * k;
    acc.byp += u.byp * k;
  }

  // ------------------------------------------------------------- analysis
  analyzeAction(actionId, targetItem = null) {
    const a = this.eff(actionId);
    this._reset();
    this._account(a, 1);
    const outs = a.expectedOutputs();
    const stack = targetItem ? [targetItem] : [];
    const inputs = Object.entries(a.expectedInputs()).filter(([, q]) => q > 0);
    for (const [inp, q] of inputs) this._add(this._inputUnit(a.id, inp, stack), q);
    const units = targetItem ? (outs[targetItem] ?? 0) : 1;
    if (targetItem && units <= 0) throw new ChainError(`Action '${a.id}' yields no '${targetItem}' with current chances`);
    const acc = this._acc;
    const buildTree = () => {
      const root = new ChainNode(targetItem, targetItem ? (outs[targetItem] ?? 0) : 1, 'action', a.id, 1, a.passive);
      const shown = new Map();
      root.children = inputs.map(([inp, q]) => this._tree(inp, q, stack, shown, a.id));
      return root;
    };
    let outputValue = 0;
    for (const [k, q] of Object.entries(outs)) outputValue += q * this.price(k);
    const capacities = {};
    for (const p of acc.slot.keys()) capacities[p] = this.capacity(p);
    return new ChainResult({
      target: targetItem || actionId,
      targetKind: targetItem ? 'item' : 'action',
      rootAction: a.id,
      unitsPerAction: units,
      activeS: sumMap(acc.active),
      slotS: acc.slot,
      capacities,
      outputValue,
      byproductValue: acc.byp,
      buyCost: acc.cost,
      actionCounts: acc.counts,
      actionActiveS: acc.active,
      bought: acc.bought,
      xp: acc.xp,
      mastery: acc.mastery,
      rootOutputs: outs,
      buildTree,
    });
  }

  analyze(itemId) {
    this.data.item(itemId);
    const producer = this.buy.has(itemId) || this.stock.has(itemId) ? null : this.data.producerOf(itemId, this.producers);
    if (!producer) throw new ChainError(`'${itemId}' has no producing action (or is marked as bought)`);
    return this.analyzeAction(producer.id, itemId);
  }

  /** [effective producing action, units per action], or [null, 0] if the item is bought / stock. */
  _producer(itemId) {
    const producer = this.buy.has(itemId) || this.stock.has(itemId) ? null : this.data.producerOf(itemId, this.producers);
    if (!producer) return [null, 0];
    const a = this.eff(producer.id);
    const perAction = a.expectedOutputs()[itemId] ?? 0;
    if (perAction <= 0) throw new ChainError(`Action '${a.id}' yields no '${itemId}' with current chances`);
    return [a, perAction];
  }

  /** Price of an item that is not produced: shop price, or for stock items (data.bought with no shop price,
   *  or listed in `stock`) its sell value. */
  _supplyPrice(itemId) {
    const item = this.data.item(itemId);
    if (this.stock.has(itemId)) return this.price(itemId);
    if (item.buyPrice !== null) return item.buyPrice;
    if (this.data.bought.has(itemId)) return this.price(itemId);
    if (this.lenient) {
      this.missing.add(itemId);
      return this.price(itemId);
    }
    throw new ChainError(`'${item.name}' (${itemId}) has no producing action and no shop price`);
  }

  _stackKey(itemId, stack) {
    return itemId + '\u0000' + [...new Set(stack)].sort().join('\u0000');
  }

  /** Totals for one unit of itemId with `stack` as its ancestors (cached; only stack items that the
   *  expansion reaches change the result). */
  _unit(itemId, stack) {
    const key = this._stackKey(itemId, stack);
    let u = this._unitAt.get(key);
    if (u) return u;
    const onStack = new Set(stack);
    const cands = this._units.get(itemId) || [];
    for (const cand of cands) {
      let ok = true;
      let n = 0;
      for (const r of cand.reached) {
        if (onStack.has(r)) {
          n++;
          if (!cand.inStack.has(r)) { ok = false; break; }
        }
      }
      if (ok && n === cand.inStack.size) { u = cand; break; }
    }
    if (!u) {
      u = this._computeUnit(itemId, stack);
      cands.push(u);
      this._units.set(itemId, cands);
    }
    this._unitAt.set(key, u);
    return u;
  }

  _computeUnit(itemId, stack) {
    if (stack.includes(itemId)) {
      // Loop (e.g. fishing bait made from the fish it catches): supply the loop item at its buy price,
      // or its sell price as opportunity cost, instead of recursing.
      const it = this.data.item(itemId);
      const price = it.buyPrice !== null ? it.buyPrice : this.price(itemId);
      const s = new Set([itemId]);
      return this._newUnit({ bought: new Map([[itemId, 1]]), cost: price, reached: s, inStack: s });
    }
    const [a, perAction] = this._producer(itemId);
    if (!a) {
      return this._newUnit({ bought: new Map([[itemId, 1]]), cost: this._supplyPrice(itemId), reached: new Set([itemId]) });
    }
    const n = 1 / perAction;
    const counts = new Map([[a.id, n]]);
    const active = new Map(), slot = new Map();
    if (a.passive) slot.set(a.pool, n * a.intervalS);
    else active.set(a.id, n * a.intervalS);
    const xp = new Map([[a.skill, n * a.expectedXp()]]);
    const mastery = new Map([[a.id, n * a.masteryXp]]);
    const bought = new Map();
    let cost = 0, byp = 0;
    if (this.valueByproducts) {
      for (const [k, v] of Object.entries(a.expectedOutputs())) if (k !== itemId) byp += n * v * this.price(k);
    }
    const reached = new Set([itemId]);
    const childStack = [...stack, itemId];
    for (const [inp, q] of Object.entries(a.expectedInputs())) {
      if (q <= 0) continue;
      const c = this._inputUnit(a.id, inp, childStack);
      const k = n * q;
      addInto(counts, c.counts, k);
      addInto(active, c.active, k);
      addInto(slot, c.slot, k);
      addInto(bought, c.bought, k);
      addInto(xp, c.xp, k);
      addInto(mastery, c.mastery, k);
      cost += c.cost * k;
      byp += c.byp * k;
      for (const r of c.reached) reached.add(r);
    }
    const st = new Set(stack);
    const inStack = new Set([...reached].filter((r) => st.has(r)));
    return this._newUnit({ counts, active, slot, bought, xp, mastery, cost, byp, reached, inStack });
  }

  /** Display tree (no accounting). Each distinct subtree is expanded the first time it appears. */
  _tree(itemId, qty, stack, shown, parentAction = null) {
    if (parentAction && this.isFixed(parentAction, itemId)) {
      const node = new ChainNode(itemId, qty, this.data.item(itemId).buyPrice !== null ? 'buy' : 'stock');
      node.optional = true;
      return node;
    }
    if (stack.includes(itemId)) return new ChainNode(itemId, qty, 'loop');
    const [a, perAction] = this._producer(itemId);
    if (!a) {
      const noShop = this.stock.has(itemId) || this.data.item(itemId).buyPrice === null;
      return new ChainNode(itemId, qty, noShop ? 'stock' : 'buy');
    }
    const n = qty / perAction;
    const node = new ChainNode(itemId, qty, 'action', a.id, n, a.passive);
    const key = this._unit(itemId, stack).uid;       // same cached unit <=> identical subtree
    if (shown.has(key)) {
      node.repeat = true;
      node.ref = shown.get(key);
      return node;
    }
    node.ref = shown.size + 1;
    shown.set(key, node.ref);
    const childStack = [...stack, itemId];
    for (const [inp, q] of Object.entries(a.expectedInputs())) {
      if (q > 0) node.children.push(this._tree(inp, n * q, childStack, shown, a.id));
    }
    return node;
  }

  // ----------------------------------------------------------- comparisons
  /** Chain result for each crafted intermediate, i.e. 'stop here and sell'. */
  intermediates(result) {
    const out = new Map();
    const walk = (node) => {
      for (const c of node.children) {
        if (c.source === 'action' && c.itemId && !out.has(c.itemId)) {
          try { out.set(c.itemId, this.analyze(c.itemId)); } catch (e) { if (!(e instanceof ChainError) && !(e instanceof DataError)) throw e; }
        }
        walk(c);
      }
    };
    walk(result.root);
    return out;
  }

  /** Best chains, one per root action, named after its most valuable output (Python rank()). */
  rank(allowed = null) {
    const best = new Map();
    const restrict = Object.keys(this.data.producers).length > 0;
    for (const [iid, it] of Object.entries(this.data.items)) {
      if (!it.sellable || (restrict && !(iid in this.data.producers))) continue;
      let r;
      try { r = this.analyze(iid); } catch (e) { if (e instanceof DataError) continue; throw e; }
      if (allowed && !allowed(r)) continue;
      const val = (r.rootOutputs[iid] ?? 0) * this.price(iid);
      const cur = best.get(r.rootAction);
      if (!cur || val > (cur.rootOutputs[cur.target] ?? 0) * this.price(cur.target)) best.set(r.rootAction, r);
    }
    return [...best.values()].sort((x, y) => y.goldPerMin - x.goldPerMin);
  }

  /** Per-action report for one skill (Python skill_report). currentXp: the player's XP in that skill. */
  skillReport(skill, { currentXp = 0, targetLevel = null, isLocked = null } = {}) {
    skill = skill.toLowerCase();
    const rows = [];
    for (const baseA of Object.values(this.data.actions)) {
      if (baseA.skill !== skill) continue;
      const a = this.mods.apply(baseA);
      const rate = 3600 / a.intervalS * (a.passive ? this.capacity(a.pool) : 1);
      const outs = a.expectedOutputs();
      let outVal = 0;
      for (const [k, q] of Object.entries(outs)) outVal += q * this.price(k);
      let inCost = 0;
      for (const [k, q] of Object.entries(a.expectedInputs())) {
        const it = this.data.item(k);
        inCost += q * (it.buyPrice !== null ? it.buyPrice : this.price(k));
      }
      const rawGold = (outVal - inCost) * rate;
      let chainGold = null, chainXp = null, bott = '-', err = '';
      try {
        const cr = this.analyzeAction(a.id);
        chainGold = cr.goldPerHour;
        chainXp = cr.xpPerHour()[skill] ?? 0;
        bott = cr.bottleneck;
      } catch (e) {
        if (!(e instanceof DataError)) throw e;
        err = e.message;
      }
      const xph = a.expectedXp() * rate;
      let hours = null;
      if (targetLevel && xph > 0) hours = Math.max(0, xpForLevel(targetLevel) - currentXp) / xph;
      rows.push({
        actionId: a.id, name: a.name, skill, mode: a.mode, levelReq: a.levelReq,
        locked: isLocked ? isLocked(a.id) : false,
        xpPerHour: xph, masteryPerHour: a.masteryXp * rate,
        itemsPerHour: Object.fromEntries(Object.entries(outs).map(([k, q]) => [k, q * rate])),
        goldPerHourRaw: rawGold, chainGoldPerHour: chainGold, chainXpPerHour: chainXp, chainBottleneck: bott,
        chainError: err, hoursToTarget: hours,
      });
    }
    return rows.sort((x, y) => x.levelReq - y.levelReq || (x.actionId < y.actionId ? -1 : x.actionId > y.actionId ? 1 : 0));
  }

  // --------------------------------------------------------------- plans
  /** Simulator plan for `hours` of wall time (see engine/simulator.js).
   *  Active-only chains: exact balanced split. Chains with passive steps: passive slots run continuously;
   *  active steps repeat once per passive cycle (approximation of the steady state). */
  emitPlan(result, hours, dataPath = '') {
    const aph = result.actionsPerHour;
    const total = aph * hours;
    const order = [];
    const fedByPassive = new Set();
    const seen = new Map();
    const post = (node) => {
      if (node.repeat) return seen.get(node.ref);
      let dep = false;
      for (const c of node.children) dep = post(c) || dep;
      if (node.actionId) {
        if (!order.includes(node.actionId)) order.push(node.actionId);
        if (dep && !node.passive) fedByPassive.add(node.actionId);
        seen.set(node.ref, dep || node.passive);
        return dep || node.passive;
      }
      return false;
    };
    post(result.root);
    const steps = [...result.bought].map(([k, q]) => ({ buy: k, qty: round6(q * total) }));
    for (const st of steps) if (this.data.item(st.buy).buyPrice === null) st.from_bank = true;
    const passiveIds = order.filter((a) => this.data.action(a).passive);
    const activeIds = order.filter((a) => !passiveIds.includes(a));
    if (!passiveIds.length) {
      for (const aid of activeIds) steps.push({ action: aid, minutes: round6((result.actionActiveS.get(aid) ?? 0) * total / 60) });
    } else {
      for (const pid of passiveIds) {
        const p = this.eff(pid);
        const busy = result.actionCounts.get(pid) * p.intervalS * aph / 3600;
        steps.push({ passive_start: pid, slots: Math.max(1, Math.ceil(busy - 1e-9)) });
      }
      const longest = passiveIds.reduce((m, pid) => (this.eff(pid).intervalS > this.eff(m).intervalS ? pid : m), passiveIds[0]);
      const cycle = this.eff(longest).intervalS;
      const perCycle = aph * cycle / 3600;
      const inner = [];
      for (const aid of activeIds) {
        if (fedByPassive.has(aid)) inner.push({ action: aid, until_exhausted: true });
        else inner.push({ action: aid, minutes: round6((result.actionActiveS.get(aid) ?? 0) * perCycle / 60) });
      }
      inner.push({ wait_for_passive: longest });
      steps.push({ repeat: Math.max(1, Math.ceil(hours * 3600 / cycle)), steps: inner });
    }
    steps.push({ sell: 'all' });
    return {
      data: dataPath,
      description: `Chain for ${result.target}: ~${(result.unitsPerHour * hours).toFixed(1)} units over ${hours} h`,
      sell_remaining: true,
      steps,
    };
  }
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;

export function hoursToLevel(currentXp, targetLevel, xpPerHour) {
  if (xpPerHour <= 0) return null;
  return Math.max(0, xpForLevel(targetLevel) - currentXp) / xpPerHour;
}
