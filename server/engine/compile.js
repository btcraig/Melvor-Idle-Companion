// Compile real game data + player setup into the generic GameData used by the chain analyzer,
// simulator and API. Port of melvor_sim/game/compile.py.
import { SKILLS } from './registry.js';
import { statBlock } from './bonuses.js';
import { GameData } from './data.js';
import { ACTIVE, PASSIVE, Action, Item } from './models.js';
import { ENGINES, GP, KNOWLEDGE, finalizeMc, openables, shopConversions, toolbeltConsumption } from './skills.js';

export class Compiled {
  constructor(data, actions, player, sb) {
    this.data = data;            // GameData
    this.actions = actions;      // id -> CompiledAction
    this.player = player;
    this.statBlock = sb;
  }
  unlocked(actionId) {
    const a = this.actions[actionId];
    return Boolean(a) && !a.locked;
  }
}

export function compileActions(reg, p, skills = null, sb = null) {
  sb = sb || statBlock(p, reg);
  const out = [];
  for (const skill of skills || SKILLS) {
    const acts = ENGINES[skill](reg, p, sb);
    toolbeltConsumption(reg, p, sb, skill, acts);
    out.push(...acts);
  }
  if (!skills) {
    out.push(...openables(reg, p, sb));
    out.push(...shopConversions(reg, p, sb));
  }
  for (const a of out) finalizeMc(a, reg);
  return out;
}

export function toAction(c) {
  return new Action({
    id: c.id, name: c.name, skill: c.skill, intervalS: Math.max(0.001, c.intervalS),
    inputs: Object.fromEntries(Object.entries(c.inputs).filter(([, v]) => v > 0)),
    outputs: Object.fromEntries(Object.entries(c.outputs).filter(([, v]) => v > 0)),
    xp: c.xp, levelReq: c.levelReq, mode: c.mode === 'passive' ? PASSIVE : ACTIVE, slotPool: c.slotPool,
  });
}

export function buildItems(reg, p) {
  const buy = reg.itemBuyPrices;
  const items = {};
  for (const [iid, it] of Object.entries(reg.items)) {
    const o = p.price_overrides[iid] || {};
    const bp = 'buy' in o ? o.buy : buy[iid];
    items[iid] = new Item(iid, it.name, Number(o.sell ?? it.sellPrice), bp === undefined || bp === null || bp === '' ? null : Number(bp));
  }
  items[GP] = new Item(GP, 'Gold Pieces', 1, 1);
  items[KNOWLEDGE] = new Item(KNOWLEDGE, 'Astrology Knowledge', 0, null, false);
  return items;
}

export function slotPools(reg, p, actions) {
  const pools = {};
  for (const c of actions) {
    if (!c.slotPool) continue;
    if (c.slotPool.startsWith('plots:')) pools[c.slotPool] = Math.trunc(Number(p.plots[c.slotPool.slice(6)] ?? 0));
    else if (c.slotPool.startsWith('ranch:')) pools[c.slotPool] = Math.trunc(Number(p.ranch_animals[c.slotPool.slice(6)] ?? 0));
    else if (c.slotPool === 'grain_mill') pools[c.slotPool] = p.owns('GrainMill') ? 1 : 0;
  }
  return pools;
}

export const GOLD_SECONDS = 3600 / 20000;   // producer choice: 1 gold of purchases counts as this many seconds
export const PASSIVE_WEIGHT = 0.1;           // passive slot time is cheaper than player time

/** Default recipe per item: the cheapest way to obtain one unit.
 *  Cost = player seconds (passive slot time weighted down) plus purchases at GOLD_SECONDS per gold, relaxed
 *  over the whole recipe graph. Unlocked actions first; locked ones only for items that can neither be
 *  bought nor made with unlocked ones.
 *  Returns {producers: item -> action id, buy: Set of items not produced (cheaper to buy, or equipped
 *  consumables nothing unlocked can make and no shop sells, which come from the bank at sell value)}. */
export function chooseProducers(actions, compiled, items, pools) {
  const cost = new Map();
  for (const [i, it] of Object.entries(items)) if (it.buyPrice !== null) cost.set(i, it.buyPrice * GOLD_SECONDS);
  const prod = new Map();
  const ownTime = (a) => {
    if (a.passive) {
      const cap = pools[a.pool] ?? 1;
      return cap > 0 ? a.intervalS / Math.max(1, cap) * PASSIVE_WEIGHT : Infinity;
    }
    return a.intervalS;
  };
  let settled = new Set();
  let stock = new Set();
  const entries = Object.entries(actions).map(([aid, a]) => [aid, a, Object.entries(a.inputs), Object.entries(a.outputs)]);
  for (const allowLocked of [false, true]) {
    if (allowLocked) {
      settled = new Set(cost.keys());
      stock = new Set();
      for (const c of Object.values(compiled)) {
        if (c.locked) continue;
        for (const i of c.optionalInputs) if (!settled.has(i)) stock.add(i);
      }
    }
    const pool = entries.filter(([aid]) => allowLocked || !compiled[aid].locked);
    for (let sweep = 0; sweep < 40; sweep++) {
      let changed = false;
      for (const [aid, a, ins, outs] of pool) {
        const t = ownTime(a);
        if (t === Infinity) continue;
        let c = t;
        const optional = compiled[aid].optionalInputs;
        let ok = true;
        for (const [i, q] of ins) {
          const ci = cost.get(i);
          if (ci === undefined) {
            // An equipped potion nothing has priced yet: the action works without it.
            if (optional.has(i)) continue;
            ok = false;
            break;
          }
          c += q * ci;
        }
        if (!ok) continue;
        for (const [o, q] of outs) {
          if (q <= 0 || o === GP || o === KNOWLEDGE) continue;
          const unit = c / q;
          if (unit < (cost.get(o) ?? Infinity) - 1e-12 && !settled.has(o)) {
            cost.set(o, unit);
            prod.set(o, aid);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  }
  // cheaper to buy than to make: buy (otherwise the chain would fall back to any producer)
  const buy = new Set(stock);
  for (const [i, it] of Object.entries(items)) if (it.buyPrice !== null && !prod.has(i)) buy.add(i);
  // items nobody can source: fall back to any producer (chain reports the gap)
  for (const [aid, a] of Object.entries(actions)) {
    for (const o of Object.keys(a.outputs)) {
      if (!prod.has(o) && !buy.has(o) && o !== GP && o !== KNOWLEDGE) prod.set(o, aid);
    }
  }
  return { producers: Object.fromEntries(prod), buy };
}

export function compileGame(reg, p, skills = null) {
  const sb = statBlock(p, reg);
  const comp = compileActions(reg, p, skills, sb);
  const compiled = {};
  for (const c of comp) compiled[c.id] = c;
  const items = buildItems(reg, p);
  const actions = {};
  for (const c of comp) actions[c.id] = toAction(c);
  const pools = slotPools(reg, p, comp);
  const { producers, buy } = chooseProducers(actions, compiled, items, pools);
  buy.add(GP);
  const data = new GameData({
    items, actions, producers, slotPools: pools, bought: buy,
    note: 'Generated from the Melvor Idle 2 game data package and your player setup.',
  });
  return new Compiled(data, compiled, p, sb);
}

/** Copy of comp with one skill's actions recompiled under a different stat block. */
export function withSkillRecompiled(comp, reg, p, skill, sb) {
  const newActs = ENGINES[skill](reg, p, sb);
  toolbeltConsumption(reg, p, sb, skill, newActs);
  for (const a of newActs) finalizeMc(a, reg);
  const low = skill.toLowerCase();
  const compiled = {};
  for (const [k, v] of Object.entries(comp.actions)) if (v.skill !== low) compiled[k] = v;
  for (const c of newActs) compiled[c.id] = c;
  const actions = {};
  for (const [k, v] of Object.entries(comp.data.actions)) if (compiled[k] && compiled[k].skill !== low) actions[k] = v;
  for (const c of newActs) actions[c.id] = toAction(c);
  const { producers, buy } = chooseProducers(actions, compiled, comp.data.items, comp.data.slotPools);
  buy.add(GP);
  const data = new GameData({ items: comp.data.items, actions, producers, slotPools: comp.data.slotPools,
    note: comp.data.note, bought: buy });
  return new Compiled(data, compiled, p, sb);
}
