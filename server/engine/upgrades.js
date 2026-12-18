// Upgrade payback: hours of extra gold needed to cover an upgrade's price. Port of
// melvor_sim/game/upgrades.py.
//
// Shop upgrades: the skill's best full-chain gold/h (only chains available with the current setup) is
// computed with and without the purchase. Gain = after - before; payback = gold cost / gain.
// Farming plots: one more plot earns the best available crop's full-chain gold/h per plot.
// Item costs of upgrades (bars, logs) are listed but not converted to gold.
import { goldCost, strip, display } from './registry.js';
import { Player } from './player.js';
import { statBlock } from './bonuses.js';
import { ChainAnalyzer } from './chain.js';
import { compileGame, withSkillRecompiled } from './compile.js';
import { DataError } from '../lib/router.js';

export const CANDIDATES = 12;   // actions per skill evaluated through the full chain

function raw(a, data) {
  if (a.intervalS <= 0) return 0;
  let out = 0, inp = 0;
  for (const [k, q] of Object.entries(a.outputs)) {
    const it = data.items[k];
    if (it && it.sellable) out += q * it.sellPrice;
  }
  for (const [k, q] of Object.entries(a.inputs)) {
    const it = data.items[k];
    if (it) inp += q * (it.buyPrice !== null ? it.buyPrice : it.sellPrice);
  }
  return (out - inp) * 3600 / a.intervalS;
}

/** Best full-chain gold/h among available actions of a skill (or slot pool): [gold/h, action name]. */
export function bestChain(comp, skill, { pool = null, perSlot = false, optional = 'expand' } = {}) {
  const low = skill.toLowerCase();
  const acts = Object.values(comp.actions)
    .filter((a) => a.skill === low && !a.locked && (pool === null || a.slotPool === pool))
    .map((a) => [a, raw(a, comp.data)])
    .sort((x, y) => y[1] - x[1])
    .map(([a]) => a);
  // count the skill's own products only
  const an = new ChainAnalyzer(comp.data, { valueByproducts: false, optional: comp.actions, fixedOptional: optional === 'fixed' });
  let best = 0, name = '-';
  for (const a of acts.slice(0, CANDIDATES)) {
    let r;
    try { r = an.analyzeAction(a.id); } catch (e) { if (e instanceof DataError) continue; throw e; }
    if ([...r.actionCounts.keys()].some((x) => comp.actions[x].locked)) continue;
    let g = r.goldPerHour;
    if (perSlot && a.slotPool) g /= Math.max(1, comp.data.poolCapacity(a.slotPool));
    if (g > best) { best = g; name = a.name; }
  }
  return [best, name];
}

function upgrade(f) {
  return {
    kind: f.kind, id: f.id, name: f.name, skill: f.skill, cost: f.cost, other_costs: f.otherCosts,
    available: f.available, reason: f.reason, gain_per_hour: f.gain,
    payback_hours: f.gain > 1e-6 && f.cost > 0 ? f.cost / f.gain : null,
    best_before: f.before || '', best_after: f.after || '',
  };
}

export function shopUpgrades(reg, p, comp, { skills = null, onlyAvailable = true, optional = 'expand' } = {}) {
  const out = [];
  const base = new Map();
  for (const sp of reg.shopUpgrades()) {
    const sid = sp.Id;
    const skill = reg.shopSkill(sp);
    if (!skill || (skills && !skills.includes(skill)) || p.owns(sid)) continue;
    const bonuses = (sp.Provides || {}).Bonuses || {};
    if (!((bonuses.Component && bonuses.Component.length) || (bonuses.Global && bonuses.Global.length))) continue;
    const available = p.meets(sp.Requirements);
    if (onlyAvailable && !available) continue;
    const cost = goldCost(sp.Costs);
    const otherCosts = Object.fromEntries(((sp.Costs || {}).Items || []).map((i) => [strip(i.Item), Number(i.Quantity)]));
    if (!base.has(skill)) base.set(skill, bestChain(comp, skill, { optional }));
    const [before, bname] = base.get(skill);
    const after = withSkillRecompiled(comp, reg, p, skill, statBlock(p, reg, { extraShop: [sid] }));
    const [aft, aname] = bestChain(after, skill, { optional });
    out.push(upgrade({ kind: 'shop', id: sid, name: display(sp.DisplayName) || sid, skill, cost, otherCosts, available,
      reason: available ? '' : 'requirements not met', gain: aft - before, before: bname, after: aname }));
  }
  return out;
}

export function plotUpgrades(reg, p, comp, { onlyAvailable = true, optional = 'expand' } = {}) {
  const out = [];
  for (const cat of reg.farmingCategories()) {
    const cid = cat.Id;
    const plots = reg.farmingPlots(cid);
    const owned = Math.trunc(Number(p.plots[cid] ?? 0));
    if (owned >= plots.length) continue;
    const nxt = plots[owned];
    const available = p.meets(nxt.Requirements);
    if (onlyAvailable && !available) continue;
    const pool = `plots:${cid}`;
    let gain, name;
    if (owned === 0) {   // evaluate as if the first plot existed (full compile: seeds come from openables/shop)
      const trial = new Player({ ...p.toJSON(), plots: { ...p.plots, [cid]: 1 } });
      [gain, name] = bestChain(compileGame(reg, trial), 'Farming', { pool, perSlot: true, optional });
    } else {
      [gain, name] = bestChain(comp, 'Farming', { pool, perSlot: true, optional });
    }
    const cost = goldCost(nxt.Costs);
    out.push(upgrade({ kind: 'plot', id: nxt.Id, name: display(nxt.DisplayName) || nxt.Id, skill: 'Farming', cost,
      otherCosts: Object.fromEntries(((nxt.Costs || {}).Items || []).map((i) => [strip(i.Item), Number(i.Quantity)])),
      available, reason: available ? '' : 'requirements not met', gain, before: `crop: ${name}`, after: `crop: ${name}` }));
  }
  return out;
}

export function allUpgrades(reg, p, { skills = null, comp = null, onlyAvailable = true, optional = 'expand' } = {}) {
  comp = comp || compileGame(reg, p);
  const ups = shopUpgrades(reg, p, comp, { skills, onlyAvailable, optional });
  if (!skills || skills.includes('Farming')) ups.push(...plotUpgrades(reg, p, comp, { onlyAvailable, optional }));
  return ups.sort((x, y) => (x.available === y.available ? 0 : x.available ? -1 : 1)
    || (x.payback_hours ?? 1e18) - (y.payback_hours ?? 1e18));
}
