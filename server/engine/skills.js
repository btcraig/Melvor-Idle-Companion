// Per-skill engines: turn real game recipes + player setup into expected-value actions.
// Port of melvor_sim/game/skills.py.
//
// Each engine returns CompiledAction objects: one repeatable unit (a cut, a break, a cast, a harvest,
// a brew, a heist, a course run, an animal-hour, ...) with its average duration, expected inputs,
// expected outputs, XP and notes. Random parts (doubling, rare drops, junk, burn chance, stuns,
// special items) are folded into the expected quantities. Gold rewards are the pseudo-item "GP".
//
// On top of the Python version every action also carries:
//   primary  - items that are the recipe's own products (not incidental drops); used to pick the
//              crafting recipe as a chain root and to keep recipe choices readable;
//   iconPath - game image path (recipe Icon, else the main product's icon); iconName its file name;
//   mc       - the distributions behind the expected values, for the Monte Carlo sampler
//              (see engine/montecarlo.js): interval distribution, success chance, and per-output /
//              per-input components {item, p, q, d, n, perHit, onSuccess} / {item, q, keep} whose
//              expectations add up to `outputs` / `inputs`.
import { NS, goldCost, itemCosts, levelReq, strip, display } from './registry.js';
import { StatBlock, parseBonusList, baitBonuses, compostBonuses } from './bonuses.js';

export const GP = 'GP';                         // pseudo-item: gold coins (sell price 1)
export const KNOWLEDGE = 'AstrologyKnowledge';

export class CompiledAction {
  constructor(f) {
    this.id = f.id;
    this.name = f.name;
    this.skill = f.skill;                 // lowercase skill id, or "bank"
    this.intervalS = f.intervalS ?? 1;
    this.inputs = f.inputs || {};
    this.outputs = f.outputs || {};
    this.xp = f.xp || 0;
    this.levelReq = f.levelReq || 1;
    this.mode = f.mode || 'active';       // 'active' | 'passive'
    this.slotPool = f.slotPool || '';
    this.category = f.category || '';
    this.locked = Boolean(f.locked);
    this.notes = f.notes || [];
    this.recipeId = f.recipeId || '';
    this.optionalInputs = f.optionalInputs || new Set();   // equipped consumables the action can do without
    this.primary = f.primary || [];
    this.iconName = f.iconName || null;
    this.iconPath = f.iconPath || null;
    this.iconFallback = f.iconFallback || null;
    this.mc = f.mc || { interval: { kind: 'fixed' }, success: 1, outputs: [], inputs: [] };
  }

  toJSON() {
    return {
      id: this.id, name: this.name, skill: this.skill, interval_s: this.intervalS, inputs: this.inputs,
      outputs: this.outputs, xp: this.xp, level_req: this.levelReq, mode: this.mode, slot_pool: this.slotPool,
      category: this.category, locked: this.locked, notes: this.notes, recipe_id: this.recipeId,
      optional_inputs: [...this.optionalInputs], primary: this.primary,
    };
  }
}

function add(d, k, v) {
  if (v) d[k] = (d[k] ?? 0) + v;
}

/** Monte Carlo output component: n trials per action (or per hit), each giving q x (1 + Bernoulli(d)) with chance p. */
function out(a, item, p, q, { d = 0, n = 1, perHit = false, onSuccess = false } = {}) {
  a.mc.outputs.push({ item, p, q, d, n, perHit, onSuccess });
}
function inp(a, item, q, keep = 1) {
  a.mc.inputs.push({ item, q, keep });
}

/** Stat lookups for one skill/recipe context. */
class Ctx {
  constructor(sb, skill, statsType, ctx) {
    this.sb = sb;
    this.skill = skill;
    this.t = statsType;
    this.ctx = ctx;
  }
  s(name, item = null, t = null) { return this.sb.get(t || this.t, name, this.skill, this.ctx, item); }
  xp() { return this.sb.xpMult(this.skill, this.ctx); }
}

function reqsNote(p, reg, reqs, skill) {
  const notes = [];
  for (const r of reqs || []) {
    const t = strip(r.Type);
    const d = r.Data || {};
    if (d.IsOr) continue;
    if (t === 'Level') {
      const s = strip((d.Component || {}).Entity);
      if (s !== skill && p.level(s) < Number(d.Level ?? 1)) notes.push(`needs ${s} ${d.Level}`);
    } else if (t === 'ShopPurchase' && !p.owns(d.ShopPurchase || '')) {
      const sp = reg.shop[strip(d.ShopPurchase)];
      notes.push(`needs shop: ${sp ? display(sp.DisplayName) || sp.Id : strip(d.ShopPurchase)}`);
    } else if (t === 'ToolbeltItemEquipped') {
      notes.push(`uses ${reg.itemName(strip(d.Item))} from toolbelt`);
    } else if (t && t !== 'Level' && t !== 'ShopPurchase') {
      notes.push(`requires ${t}`);
    }
  }
  return notes;
}

export function iconBase(path) {
  if (!path) return null;
  return String(path).split('/').pop().replace(/\.[^.]+$/, '') || null;
}

function base(skill, r, reg, p, rid = null) {
  rid = rid || r.Id;
  const lvl = levelReq(r.Requirements, skill);
  let name = r.DisplayName;
  name = name && typeof name === 'object' ? name.Singular : (name || rid);
  const a = new CompiledAction({
    id: `${skill.toLowerCase()}:${rid}`, name, skill: skill.toLowerCase(), intervalS: 1, levelReq: lvl,
    category: strip(r.Category) || '', recipeId: rid, iconName: iconBase(r.Icon), iconPath: r.Icon || null,
  });
  const blockers = reqsNote(p, reg, r.Requirements, skill);
  if ((a.category || '').toLowerCase().includes('quest')) blockers.push('needs quest-only (quest node/recipe)');
  a.locked = p.level(skill) < lvl || blockers.some((n) => n.startsWith('needs'));
  a.notes.push(...blockers);
  return a;
}

function rctx(r, extra = {}) {
  return { Recipe: r.Id ?? null, Category: strip(r.Category), Subcategory: strip(r.Subcategory), ...extra };
}

function globalMult(sb) { return Math.max(0.05, 1 + sb.globalInterval()); }

const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
const g = (x) => String(Number(Number(x).toPrecision(6)));

// ------------------------------------------------------------------ gathering
function woodcutting(reg, p, sb) {
  const res = [];
  for (const r of reg.recipes('Woodcutting')) {
    const a = base('Woodcutting', r, reg, p);
    const c = new Ctx(sb, 'Woodcutting', 'WoodcuttingAction', rctx(r));
    const s = c.s.bind(c);
    const hitMs = (r.BaseInterval * (1 + s('PercentInterval')) + s('FlatInterval')) * globalMult(sb);
    const hp = Math.max(1, ((r.BaseMaxHealth ?? 1) + s('FlatMaxHealth')) * (1 + s('PercentMaxHealth')));
    const dd = s('DoubleDamageChance'), ws = s('WeakSpotChance'), ic = s('InstantCutChance');
    const dmg = 1 + dd + ws * Math.max(0, 3 + 0.1 * hp - 1);
    const hits = Math.max(1, 1 / (ic + (1 - ic) * Math.min(1, dmg / hp)));
    a.intervalS = hits * hitMs / 1000;
    a.mc.interval = { kind: 'geom', a: 0, b: hitMs / 1000, p: 1 / hits, reps: 1 };
    a.mc.hits = hits;
    const prod = r.Product;
    if (prod) {
      const iid = strip(prod.Item);
      add(a.outputs, iid, (prod.Quantity + s('FlatProductQuantity')) * (1 + s('DoublingChance')));
      out(a, iid, 1, prod.Quantity + s('FlatProductQuantity'), { d: s('DoublingChance') });
      a.primary.push(iid);
    }
    for (const d of r.RandomProductsPerHit || []) {
      const iid = strip(d.Item);
      const ch = Math.min(1, d.Chance + s('FlatOnHitItemChance', iid));
      add(a.outputs, iid, hits * ch * (d.Quantity + s('FlatOnHitItemQuantity', iid)));
      out(a, iid, ch, d.Quantity + s('FlatOnHitItemQuantity', iid), { perHit: true });
    }
    for (const d of r.RandomProductsPerCut || []) {
      const iid = strip(d.Item);
      const ch = Math.min(1, d.Chance + s('FlatOnCutItemChance', iid));
      add(a.outputs, iid, ch * (d.Quantity + s('FlatOnCutItemQuantity', iid)));
      out(a, iid, ch, d.Quantity + s('FlatOnCutItemQuantity', iid));
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp();
    a.notes.push(`${hits.toFixed(2)} hits/cut x ${(hitMs / 1000).toFixed(2)}s`);
    res.push(a);
  }
  return res;
}

function mining(reg, p, sb) {
  const res = [];
  for (const r of reg.recipes('Mining')) {
    const a = base('Mining', r, reg, p);
    const c = new Ctx(sb, 'Mining', 'MiningAction', rctx(r));
    const s = c.s.bind(c);
    const hitMs = (r.BaseInterval * (1 + s('PercentInterval')) + s('FlatInterval')) * globalMult(sb);
    const ch = Math.min(1, Math.max(1e-6, (r.BaseProductChance ?? 1) * (1 + s('PercentIncreaseRockBreakChance'))));
    const n = Math.ceil(1 / ch - 1e-9);       // hit on which the break bar guarantees a break
    let hits = 0;
    const probs = [];
    for (let k = 1; k < n; k++) {
      const pk = ch * (1 - ch) ** (k - 1);
      hits += k * pk;
      probs.push(pk);
    }
    hits += n * (1 - ch) ** (n - 1);
    probs.push((1 - ch) ** (n - 1));
    a.intervalS = hits * hitMs / 1000;
    a.mc.interval = n <= 2000
      ? { kind: 'pmf', unit: hitMs / 1000, probs }      // probs[k-1] = P(break on hit k)
      : { kind: 'geom', a: 0, b: hitMs / 1000, p: 1 / hits, reps: 1 };
    a.mc.hits = hits;
    const prod = r.Product;
    if (prod) {
      const iid = strip(prod.Item);
      const qty = prod.Quantity + s('FlatProductQuantity') + s('AdditionalProductQuantityChance');
      add(a.outputs, iid, qty * (1 + s('DoublingChance')));
      out(a, iid, 1, prod.Quantity + s('FlatProductQuantity'), { d: s('DoublingChance') });
      if (s('AdditionalProductQuantityChance')) out(a, iid, Math.min(1, s('AdditionalProductQuantityChance')), 1, { d: s('DoublingChance') });
      a.primary.push(iid);
    }
    for (const d of r.RandomProductsPerHit || []) {
      const iid = strip(d.Item);
      const chi = Math.min(1, d.Chance * (1 + s('PercentOnHitItemChance')) + s('FlatOnHitItemChance', iid));
      add(a.outputs, iid, hits * chi * d.Quantity);
      out(a, iid, chi, d.Quantity, { perHit: true });
    }
    if (r.BarItem) {
      add(a.outputs, strip(r.BarItem), s('BarItemChance'));
      out(a, strip(r.BarItem), s('BarItemChance'), 1);
    }
    if (r.EssenceItem) {
      add(a.outputs, strip(r.EssenceItem), hits * s('EssenceItemChance'));
      out(a, strip(r.EssenceItem), s('EssenceItemChance'), 1, { perHit: true });
    }
    if (r.StoneItem) {
      add(a.outputs, strip(r.StoneItem), s('StoneItemChance'));
      out(a, strip(r.StoneItem), s('StoneItemChance'), 1);
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp();
    a.notes.push(`break chance ${pct(ch, 1)}/hit, ${hits.toFixed(2)} hits/break (sure by hit ${n})`);
    res.push(a);
  }
  return res;
}

function fishing(reg, p, sb) {
  const res = [];
  const bait = p.bait.Fishing || '';
  const fsb = sb.extend(baitBonuses(p, reg, 'Fishing'));
  for (const r of reg.recipes('Fishing')) {
    const a = base('Fishing', r, reg, p);
    const c = new Ctx(fsb, 'Fishing', 'FishingAction', rctx(r, { Location: strip(r.Location) }));
    const s = c.s.bind(c);
    const mn = r.BaseMinInterval * (1 + s('PercentMinInterval'));
    const mx = Math.max(mn, r.BaseMaxInterval * (1 + s('PercentMaxInterval')) + s('FlatMaxInterval'));
    const gm = globalMult(fsb);
    a.intervalS = (mn + mx) / 2 / 1000 * gm;
    a.mc.interval = { kind: 'uniform', min: mn / 1000 * gm, max: mx / 1000 * gm };
    const fish = Math.min(1, (r.FishChance ?? 1) + s('FlatFishChance'));
    const junk = 1 - fish;
    const reroll = s('JunkRerollChance');
    const fishEff = fish + junk * reroll * fish;
    const junkEff = junk * (1 - reroll * fish);
    const prods = r.RandomProducts || [];
    const wsum = prods.reduce((t, x) => t + (x.Weight ?? 1), 0) || 1;
    const dbl = 1 + s('DoublingChance');
    for (const x of prods) {
      const q = ((x.MinQuantity ?? 1) + (x.MaxQuantity ?? 1)) / 2;
      const iid = strip(x.Item);
      add(a.outputs, iid, fishEff * (x.Weight ?? 1) / wsum * q * dbl);
      out(a, iid, fishEff * (x.Weight ?? 1) / wsum, q, { d: dbl - 1 });
      if (!a.primary.includes(iid)) a.primary.push(iid);
    }
    if (junkEff > 0 && r.JunkItem) {
      const j2gp = s('JunkToGP');
      if (j2gp) {   // ASSUMPTION: each junk catch becomes JunkToGP gold
        add(a.outputs, GP, junkEff * j2gp);
        out(a, GP, junkEff, j2gp);
      } else {
        add(a.outputs, strip(r.JunkItem), junkEff);
        out(a, strip(r.JunkItem), junkEff, 1);
      }
    }
    const inc = 1 + s('IncreasedSpecialProductChance');
    const specials = [...(r.SpecialProducts || [])].sort((x, y) => x.Chance - y.Chance);
    let noneYet = 1, pAny = 0;
    const exp = {};
    const rows = [];
    for (const x of specials) {                       // rarest first, first hit wins
      const pi = Math.min(1, x.Chance * inc);
      const k = strip(x.Item);
      exp[k] = (exp[k] ?? 0) + noneYet * pi * x.Quantity;
      rows.push([k, noneYet * pi, x.Quantity]);
      pAny += noneYet * pi;
      noneYet *= (1 - pi);
    }
    const second = 1 + s('SecondSpecialItemChance') * pAny;
    for (const [k, v] of Object.entries(exp)) add(a.outputs, k, v * second);
    for (const [k, pk, q] of rows) out(a, k, Math.min(1, pk * second), q);
    if (bait) {
      const pres = fsb.get('FishingBait', 'PreservationChance', 'Fishing', {});
      add(a.inputs, bait, 1 - Math.min(1, pres));
      inp(a, bait, 1, 1 - Math.min(1, pres));
      a.optionalInputs.add(bait);        // fishing works without bait
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp();
    a.notes.push(`cast ${(mn / 1000).toFixed(1)}-${(mx / 1000).toFixed(1)}s, fish ${pct(fishEff)}, junk ${pct(junkEff)}`
      + (bait ? `, bait ${reg.itemName(bait)}` : ''));
    res.push(a);
  }
  return res;
}

function farming(reg, p, sb) {
  const res = [];
  const cats = Object.fromEntries(reg.farmingCategories().map((c) => [c.Id, c]));
  for (const r of reg.recipes('Farming')) {
    const catId = strip(r.Category);
    const cat = cats[catId] || {};
    const a = base('Farming', r, reg, p);
    a.mode = 'passive';
    a.slotPool = `plots:${catId}`;
    const extra = [];
    const compost = cat.CanCompost ? (p.compost[catId] || '') : '';
    if (compost) extra.push(...compostBonuses(p, reg, catId));
    const autoWater = r.FreeAutoWateringRequirements && r.FreeAutoWateringRequirements.length
      ? r.FreeAutoWateringRequirements.some((q) => p.meets([q])) : false;
    const watered = cat.CanWater && (p.watering[catId] || autoWater);
    if (watered) extra.push(...parseBonusList(cat.WateringModifierTemplate, 'watering'));
    const fsb = sb.extend(extra);
    const c = new Ctx(fsb, 'Farming', 'FarmingAction', rctx(r, { Plot: null }));
    const s = c.s.bind(c);
    const grow = r.BaseInterval * (1 + s('PercentInterval')) / 1000;
    const harvests = 1 + Math.trunc(r.Regrows || 0);
    const totalS = grow + (harvests - 1) * (r.RegrowInterval || 0) / 1000 * (1 + s('PercentInterval'));
    a.intervalS = totalS;
    const dis = cat.AttractsDisease ? ((cat.DiseaseValueAdjuster ?? 0) + (r.DiseaseValueAdjuster ?? 0)) : 0;
    const pest = cat.AttractsPests ? ((cat.PestValueAdjuster ?? 0) + (r.PestValueAdjuster ?? 0)) : 0;
    let loss = (Math.max(0, dis - s('FlatDiseaseProtection')) + Math.max(0, pest - s('FlatPestProtection'))) / 100;
    loss = Math.min(1, loss);
    const prod = r.Product;
    if (prod) {
      const q = prod.Quantity * (1 + s('PercentProductQuantity')) * (1 - loss) * (1 + s('DoublingChance'));
      const iid = strip(prod.Item);
      add(a.outputs, iid, q * harvests);
      out(a, iid, 1, prod.Quantity * (1 + s('PercentProductQuantity')) * (1 - loss), { d: s('DoublingChance'), n: harvests });
      a.primary.push(iid);
    }
    const pres = Math.min(1, s('PreservationChance'));
    for (const [iid, q] of Object.entries(itemCosts(r.Ingredients))) {
      add(a.inputs, iid, q * (1 - pres));
      inp(a, iid, q, 1 - pres);
    }
    if (compost) {
      add(a.inputs, compost, 1 - Math.min(1, s('CompostPreservationChance')));
      inp(a, compost, 1, 1 - Math.min(1, s('CompostPreservationChance')));
    }
    if (p.farming_automated[catId] && (r.AutomationRequirements || []).every((q) => p.meets([q]))) {
      const wine = 1 + s('PercentAutomationCost');
      for (const [iid, q] of Object.entries(itemCosts(r.AutomationCosts))) {
        add(a.inputs, iid, q * wine);      // ASSUMPTION: one automation charge per planting
        inp(a, iid, q * wine, 1);
      }
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp() * harvests;
    const cap = Number(p.plots[catId] ?? 0);
    a.notes.push(`${catId}: ${cap} plot(s), grow ${(grow / 3600).toFixed(2)}h`
      + (harvests > 1 ? ` + ${harvests - 1} regrows` : '')
      + `, disease ${dis}/prot ${g(s('FlatDiseaseProtection'))}, pest ${pest}/prot ${g(s('FlatPestProtection'))}`
      + `, yield x${pct(1 - loss)}` + (compost ? `, compost ${reg.itemName(compost)}` : '')
      + (watered ? ', watered' : ''));
    if (cap <= 0) {
      a.locked = true;
      a.notes.push(`no ${catId} plots owned`);
    }
    res.push(a);
  }
  // Grain mill (passive, uses the mill as its own slot)
  for (const r of reg.all('GrainMillRecipe')) {
    const a = base('Farming', r, reg, p, 'mill_' + r.Id);
    a.mode = 'passive';
    a.slotPool = 'grain_mill';
    a.intervalS = 3600;   // ASSUMPTION: one batch per hour
    const prod = r.Product;
    if (prod) {
      add(a.outputs, strip(prod.Item), prod.Quantity * (1 + sb.get('GrainMill', 'PercentProductQuantity', null)));
      a.primary.push(strip(prod.Item));
    }
    for (const [iid, q] of Object.entries(itemCosts(r.Ingredients))) add(a.inputs, iid, q);
    a.xp = (r.BaseExperience ?? 0) * sb.xpMult('Farming');
    a.notes.push('grain mill; batch time not in data (assumed 1h)');
    res.push(a);
  }
  return res;
}

function thieving(reg, p, sb) {
  const res = [];
  for (const r of reg.recipes('Thieving')) {
    const a = base('Thieving', r, reg, p);
    const c = new Ctx(sb, 'Thieving', 'ThievingAction', rctx(r));
    const s = c.s.bind(c);
    const interval = r.BaseInterval * (1 + s('PercentInterval')) * globalMult(sb);
    const stealth = p.level('Thieving') + s('FlatStealth');
    const perception = (r.Perception ?? 0) * (1 + s('PercentPerception')) + s('FlatPerception');
    const ps = Math.min(1, (100 + stealth) / (100 + Math.max(0, perception)));
    const stages = Math.max(1, Math.trunc((r.Stages ?? 1) + s('FlatStages')));
    const stun = 2000 * (1 + s('PercentStunInterval')) * (1 - Math.min(1, s('StunAvoidanceChance')));
    const perStage = interval / ps + (1 / ps - 1) * stun;
    a.intervalS = stages * perStage / 1000;
    // each stage: attempts ~ Geometric(ps); every failed attempt adds a stun
    a.mc.interval = { kind: 'geom', a: -stages * stun / 1000, b: (interval + stun) / 1000, p: ps, reps: stages };
    const dbl = 1 + s('DoublingChance');
    const cur = r.CurrencyReward;
    if (cur && strip(cur.Currency) === 'GoldPieces') {
      const ch = Math.min(1, (r.BaseCurrencyLootChance ?? 0) * (1 + s('PercentCurrencyLootChance')));
      const avg = ((cur.MinQuantity ?? 0) + (cur.MaxQuantity ?? 0)) / 2;
      add(a.outputs, GP, ch * avg * (1 + s('PercentCurrencyReward')));
      out(a, GP, ch, avg * (1 + s('PercentCurrencyReward')));
    }
    for (const [table, baseKey, pk] of [['CommonDropTable', 'BaseCommonLootChance', 'PercentCommonLootChance'],
      ['RareDropTable', 'BaseRareLootChance', 'PercentRareLootChance']]) {
      const rows = r[table] || [];
      const wsum = rows.reduce((t, x) => t + (x.Weight ?? 1), 0) || 1;
      const ch = Math.min(1, (r[baseKey] ?? 0) * (1 + s(pk)));
      for (const x of rows) {
        const q = ((x.MinQuantity ?? 1) + (x.MaxQuantity ?? 1)) / 2;
        add(a.outputs, strip(x.Item), ch * (x.Weight ?? 1) / wsum * q * dbl);
        out(a, strip(x.Item), ch * (x.Weight ?? 1) / wsum, q, { d: dbl - 1 });
      }
    }
    const comp = r.CompletionDropTable || [];
    const csum = comp.reduce((t, x) => t + (x.Weight ?? 1), 0) || 1;
    for (const x of comp) {                            // one weighted drop per completion
      const q = ((x.MinQuantity ?? 1) + (x.MaxQuantity ?? 1)) / 2;
      add(a.outputs, strip(x.Item), (x.Weight ?? 1) / csum * q);
      out(a, strip(x.Item), (x.Weight ?? 1) / csum, q);
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp();
    a.notes.push(`success ${pct(ps)} (stealth ${stealth.toFixed(0)} vs perception ${perception.toFixed(0)}), ${stages} stage(s)`);
    res.push(a);
  }
  return res;
}

function astrology(reg, p, sb) {
  const res = [];
  const events = ((reg.config.Astrology || {}).GlobalEvents || []).map((e) => reg.obj('AstrologyItemEvent', strip(e.Id)));
  for (const r of reg.recipes('Astrology')) {
    const a = base('Astrology', r, reg, p);
    const c = new Ctx(sb, 'Astrology', 'AstrologyAction', { Constellation: r.Id, Recipe: r.Id });
    const s = c.s.bind(c);
    a.intervalS = r.BaseInterval * (1 + s('PercentInterval')) / 1000 * globalMult(sb);
    add(a.outputs, KNOWLEDGE, (r.BaseKnowledge ?? 1) * (1 + s('PercentKnowledge')));
    out(a, KNOWLEDGE, 1, (r.BaseKnowledge ?? 1) * (1 + s('PercentKnowledge')));
    a.primary.push(KNOWLEDGE);
    const ev = 1 + s('PercentEventChance');
    for (const e of events) {
      if (!e || !e.Item) continue;
      const qty = e.BaseQuantity ?? 1;   // ASSUMPTION: LevelScalingQuantity ignored
      add(a.outputs, strip(e.Item), (e.Chance ?? 0) * ev * qty * (1 + s('ItemDoublingChance')));
      out(a, strip(e.Item), Math.min(1, (e.Chance ?? 0) * ev), qty, { d: s('ItemDoublingChance') });
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp();
    a.notes.push('knowledge and sightings logs only; no gold');
    res.push(a);
  }
  return res;
}

function ranching(reg, p, sb) {
  const res = [];
  for (const r of reg.recipes('Ranching')) {
    const a = base('Ranching', r, reg, p);
    const c = new Ctx(sb, 'Ranching', 'RanchingAction', rctx(r, { Animal: r.Id }));
    const s = c.s.bind(c);
    a.mode = 'passive';
    a.slotPool = `ranch:${r.Id}`;
    const hours = (r.ProductInterval ?? 3600000) * (1 + s('PercentProductInterval')) / 3.6e6;
    a.intervalS = hours * 3600;
    const happy = Math.min(1, Math.max(0, p.ranching_happiness + s('FlatHappiness')));
    const mult = happy * (1 + s('PercentProductQuantity')) * (1 + s('DoublingChance'));
    for (const x of r.Products || []) {
      add(a.outputs, strip(x.Item), x.Quantity * mult);
      a.primary.push(strip(x.Item));
    }
    const lifeH = (r.LifespanInterval ?? 0) * (1 + s('PercentLifespanInterval')) / 3.6e6;
    const cost = goldCost(r.PurchaseCosts);
    if (lifeH > 0) {
      const share = hours / lifeH;            // fraction of one animal used up per production cycle
      if (cost) add(a.inputs, GP, cost * share);
      a.xp = (r.BaseExperience ?? 0) * c.xp() * share;
    }
    for (const x of r.Eats || []) {
      if (x && typeof x === 'object' && x.Item) add(a.inputs, strip(x.Item), (x.Quantity ?? 1) * (1 + s('PercentEatsQuantity')));
    }
    a.notes.push(`per animal: products every ${g(hours)}h x happiness ${pct(happy)}; `
      + `purchase ${Math.round(cost).toLocaleString('en-US')} GP over ${g(lifeH)}h lifespan; XP on purchase (amortised)`);
    res.push(a);
  }
  return res;
}

function hunting(reg, p, sb) {
  const res = [];
  const trapsByType = {};
  for (const it of reg.itemsWithCapability('HuntingTrap')) {
    const tt = strip(it.capabilities[NS + 'HuntingTrap'].TrapType);
    (trapsByType[tt] ||= []).push(it.id);
  }
  const useBait = Boolean(p.bait.Hunting);
  for (const r of reg.recipes('Hunting')) {
    const a = base('Hunting', r, reg, p);
    const loc = reg.obj('HuntingLocation', r.Location) || {};
    let extra = [];
    if (useBait && r.PreferredBait) extra = parseBonusList(r.BaitModifierTemplate, 'hunting bait');
    const hsb = sb.extend(extra);
    const c = new Ctx(hsb, 'Hunting', 'HuntingAction', rctx(r, { Animal: r.Id, Location: strip(r.Location), Tool: strip(r.Tool) }));
    const s = c.s.bind(c);
    const survey = (loc.BaseSurveyInterval ?? 10000) * (1 + s('PercentSurveyInterval')) * 2;  // ASSUMPTION: 2 surveys avg
    let steps = Math.max(1, ((r.BaseMinTrackingSteps ?? 1) + (r.BaseMaxTrackingSteps ?? 1)) / 2 + s('FlatTrackingSteps'));
    steps *= (1 - Math.min(0.95, s('SkipTrackingStepChance')));
    const tmin = (r.BaseMinTrackInterval ?? 0) * (1 + s('PercentMinTrackingInterval') + s('PercentTrackingInterval'));
    const tmax = (r.BaseMaxTrackInterval ?? 0) * (1 + s('PercentMaxTrackingInterval') + s('PercentTrackingInterval'))
      + s('FlatMaxTrackingInterval');
    const trackP = Math.max(0.05, r.BaseTrackSuccessChance ?? 1);
    const track = steps * (tmin + Math.max(tmin, tmax)) / 2 / trackP;
    const pmin = (r.BaseMinTrapInterval ?? 0) * (1 + s('PercentMinTrappingInterval') + s('PercentTrappingInterval'));
    const pmax = (r.BaseMaxTrapInterval ?? 0) * (1 + s('PercentMaxTrappingInterval') + s('PercentTrappingInterval'));
    const trapP = Math.min(1, Math.max(0.05, (r.BaseTrapSuccessChance ?? 1) + s('FlatTrappingSuccessChance')));
    const attempts = 1 / trapP;
    const trapAvg = (pmin + Math.max(pmin, pmax)) / 2;
    const trap = attempts * trapAvg;
    const gm = globalMult(hsb);
    a.intervalS = (survey + track + trap) / 1000 * gm;   // ASSUMPTION: failed trap retried, no extra steps
    a.mc.interval = { kind: 'geom', a: (survey + track) / 1000 * gm, b: trapAvg / 1000 * gm, p: trapP, reps: 1 };
    const size = p.hunting_size;
    const mult = size * (1 + s('PercentProductQuantity')) * (1 + s('DoublingChance'));
    for (const x of r.Products || []) {
      add(a.outputs, strip(x.Item), x.Quantity * (x.Chance ?? 1) * mult);
      out(a, strip(x.Item), Math.min(1, x.Chance ?? 1), x.Quantity * size * (1 + s('PercentProductQuantity')), { d: s('DoublingChance') });
      a.primary.push(strip(x.Item));
    }
    for (const x of r.SurveyingProducts || []) {
      add(a.outputs, strip(x.Item), 2 * x.Quantity * (x.Chance ?? 1));
      out(a, strip(x.Item), Math.min(1, x.Chance ?? 1), x.Quantity, { n: 2 });
    }
    const tt = strip(r.TrapType);
    if (tt && trapsByType[tt]) {
      const trapItem = trapsByType[tt][0];
      add(a.inputs, trapItem, attempts * (1 - Math.min(1, s('PreservationChance'))));
    }
    if (useBait && r.PreferredBait) {
      add(a.inputs, strip(r.PreferredBait), attempts);
      a.optionalInputs.add(strip(r.PreferredBait));
    }
    a.xp = (r.BaseExperience ?? 0) * size * c.xp();
    a.notes.push(`${steps.toFixed(1)} tracking steps, trap success ${pct(trapP)}, size x${g(size)}; survey count assumed 2`);
    res.push(a);
  }
  return res;
}

function agility(reg, p, sb) {
  const res = [];
  for (const c of reg.recipes('Agility')) {
    for (const pid of c.Paths || []) {
      const path = reg.obj('AgilityCoursePath', pid);
      if (!path) continue;
      const a = base('Agility', c, reg, p, `${c.Id}.${path.Id}`);
      a.name = `${a.name} - ${display(path.DisplayName) || pid}`;
      const cx = new Ctx(sb, 'Agility', 'Agility', rctx(c));
      const s = cx.s.bind(cx);
      const tech = p.level('Agility');   // ASSUMPTION: technique level = Agility level
      const times = [], probs = [];
      for (const oid of path.Obstacles || []) {
        const o = reg.obj('AgilityObstacle', oid) || {};
        const t = ((o.BaseInterval ?? 1000) * (1 + s('PercentInterval')) + s('FlatInterval')) * globalMult(sb);
        const diff = (o.Difficulty ?? 0) + s('FlatObstacleDifficulty');
        let pr;
        if (o.IsTrap) pr = Math.min(0.95, 0.8 + s('FlatTrapSuccessChance'));
        else if (tech > diff) pr = 1;
        else if (tech === diff) pr = 0.9747;
        else pr = 0.95 ** ((diff - tech + 1) / 2);
        times.push(t);
        probs.push(pr);
      }
      let reach = 1, num = 0;
      times.forEach((t, i) => { num += t * reach; reach *= probs[i]; });
      a.intervalS = (num / Math.max(reach, 1e-6)) / 1000;
      for (const x of path.RandomObstacleProducts || []) {
        add(a.outputs, strip(x.Item), times.length * (x.Chance ?? 1) * x.Quantity);
        out(a, strip(x.Item), Math.min(1, x.Chance ?? 1), x.Quantity, { n: times.length });
      }
      a.xp = (path.BaseExperience ?? 0) * cx.xp();
      a.notes.push(`${times.length} obstacles, full-path success ${pct(reach)}; technique level = Agility level`);
      res.push(a);
    }
  }
  return res;
}

// ------------------------------------------------------------------ artisan
function cooking(reg, p, sb) {
  const res = [];
  for (const r of reg.recipes('Cooking')) {
    const a = base('Cooking', r, reg, p);
    const c = new Ctx(sb, 'Cooking', 'CookingAction', rctx(r));
    const s = c.s.bind(c);
    a.intervalS = r.BaseInterval * (1 + s('PercentInterval')) / 1000 * globalMult(sb) * Math.max(1, r.Steps || 1);
    const prof = p.level('Cooking') + s('FlatProficiency');
    const diff = (r.Difficulty ?? 0) + s('FlatDifficulty');
    const ps = diff ? Math.min(1, (69 + prof) / (69 + diff)) : 1;
    a.mc.success = ps;
    for (const x of r.Products || []) {
      const q = x.Quantity * (x.Chance ?? 1) * (1 + s('PercentProductQuantity')) * (1 + s('DoublingChance'));
      add(a.outputs, strip(x.Item), ps * q);
      out(a, strip(x.Item), Math.min(1, x.Chance ?? 1), x.Quantity * (1 + s('PercentProductQuantity')),
        { d: s('DoublingChance'), onSuccess: true });
      a.primary.push(strip(x.Item));
    }
    const pres = Math.min(1, s('PreservationChance')), presFail = Math.min(1, s('PreservationChanceOnFail'));
    const used = ps * (1 - pres) + (1 - ps) * (1 - presFail);
    for (const [iid, q] of Object.entries(itemCosts(r.Ingredients))) {
      add(a.inputs, iid, q * used);
      inp(a, iid, q, used);
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp() * ps;
    a.notes.push(`success ${pct(ps)} (proficiency ${prof.toFixed(0)} vs difficulty ${diff.toFixed(0)})`);
    res.push(a);
  }
  return res;
}

function artisan(skill) {
  return (reg, p, sb) => {
    const res = [];
    for (const r of reg.recipes(skill)) {
      const a = base(skill, r, reg, p);
      const c = new Ctx(sb, skill, 'ArtisanAction', rctx(r));
      const s = c.s.bind(c);
      const stepMs = (r.BaseInterval * (1 + s('PercentInterval')) + s('FlatInterval')) * globalMult(sb);
      const steps = Math.max(1, Math.trunc(r.Steps || 1));
      const skip = Math.min(1, s('SkipStepChance'));
      const expSteps = 1 + (steps - 1) * (1 - skip);   // ASSUMPTION: final step never skipped
      a.intervalS = expSteps * stepMs / 1000;
      if (steps > 1 && skip > 0) {
        // each of the first steps-1 steps is skipped independently
        const probs = [];
        for (let k = 0; k < steps; k++) probs.push(binomPmf(steps - 1, 1 - skip, k));
        a.mc.interval = { kind: 'pmf', unit: stepMs / 1000, probs };   // probs[k-1] = P(k steps) (k = 1..steps)
      }
      for (const x of r.Products || []) {
        const q = (x.Quantity + s('FlatProductQuantity')) * (x.Chance ?? 1);
        add(a.outputs, strip(x.Item), q * (1 + s('PercentProductQuantity')) * (1 + s('DoublingChance')));
        out(a, strip(x.Item), Math.min(1, x.Chance ?? 1), (x.Quantity + s('FlatProductQuantity')) * (1 + s('PercentProductQuantity')),
          { d: s('DoublingChance') });
        a.primary.push(strip(x.Item));
      }
      const pres = Math.min(1, s('PreservationChance'));
      for (const [iid, q] of Object.entries(itemCosts(r.Ingredients))) {
        add(a.inputs, iid, q * (1 + s('PercentIngredientCost')) * (1 - pres));
        inp(a, iid, q * (1 + s('PercentIngredientCost')), 1 - pres);
      }
      a.xp = (r.BaseExperience ?? 0) * c.xp();
      if (steps > 1) a.notes.push(`${steps} steps x ${(stepMs / 1000).toFixed(2)}s (expected ${expSteps.toFixed(2)})`);
      res.push(a);
    }
    return res;
  };
}

function binomPmf(n, p, k) {
  let c = 1;
  for (let i = 0; i < k; i++) c = c * (n - i) / (i + 1);
  return c * p ** k * (1 - p) ** (n - k);
}

function firemaking(reg, p, sb) {
  const res = [];
  for (const r of reg.recipes('Firemaking')) {
    const a = base('Firemaking', r, reg, p);
    const c = new Ctx(sb, 'Firemaking', 'FiremakingAction', rctx(r));
    const s = c.s.bind(c);
    a.intervalS = (r.BaseInterval * (1 + s('PercentInterval')) + s('FlatInterval')) / 1000 * globalMult(sb);
    for (const x of r.Products || []) {
      const iid = strip(x.Item);
      const inc = s('IncreasedProductChance', iid);       // fraction; bonfire percents normalised in statBlock
      const ch = Math.min(1, ((x.Chance ?? 1) + s('FlatProductChance', iid)) * (1 + inc));
      add(a.outputs, iid, ch * x.Quantity * (1 + s('DoublingChance')));
      out(a, iid, ch, x.Quantity, { d: s('DoublingChance') });
      a.primary.push(iid);
    }
    const pres = Math.min(1, s('PreservationChance'));
    for (const [iid, q] of Object.entries(itemCosts(r.Ingredients))) {
      add(a.inputs, iid, q * (1 - pres));
      inp(a, iid, q, 1 - pres);
    }
    a.xp = (r.BaseExperience ?? 0) * c.xp();
    res.push(a);
  }
  return res;
}

function herblore(reg, p, sb) {
  const res = [];
  for (const r of reg.recipes('Herblore')) {
    const a = base('Herblore', r, reg, p);
    const c = new Ctx(sb, 'Herblore', 'HerbloreAction', rctx(r));
    const s = c.s.bind(c);
    const bottles = 10;
    const t = ((r.BasePreparingInterval ?? 0) * (1 + s('PercentPreparingInterval'))
      + (r.BaseHeatingInterval ?? 0) * (1 + s('PercentHeatingInterval'))
      + (r.BaseStirringInterval ?? 0) * (1 + s('PercentStirringInterval'))
      + bottles * (r.BaseBottlingInterval ?? 0));
    a.intervalS = t / 1000 * globalMult(sb);
    for (const x of r.Products || []) {
      const q = x.Quantity * (x.Chance ?? 1) * (1 + s('PercentProductQuantity')) * (1 + s('DoublingChance'));
      add(a.outputs, strip(x.Item), bottles * q);
      out(a, strip(x.Item), Math.min(1, x.Chance ?? 1), x.Quantity * (1 + s('PercentProductQuantity')),
        { d: s('DoublingChance'), n: bottles });
      a.primary.push(strip(x.Item));
    }
    const pres = Math.min(1, s('PreservationChance'));
    for (const [iid, q] of Object.entries(itemCosts(r.Ingredients))) {
      add(a.inputs, iid, bottles * q * (1 - pres));
      inp(a, iid, bottles * q, 1 - pres);
    }
    a.xp = bottles * (r.BaseExperience ?? 0) * c.xp();
    a.notes.push(`one brew = prepare + heat + stir + ${bottles} bottlings`);
    res.push(a);
  }
  return res;
}

/** Add consumable toolbelt items (potions, sightings logs, lockpicks, keys) as inputs.
 *  Uses each item's ConsumesOn rules; items named in a recipe's ToolbeltItemEquipped requirement are
 *  counted as equipped. One use per compiled action unless the rule gives a chance. */
export function toolbeltConsumption(reg, p, sb, skill, actions) {
  const kindRecipes = Object.fromEntries(reg.recipes(skill).map((r) => [r.Id, r]));
  const pres = Math.min(1, sb.get('Toolbelt', 'PreservationChance', skill));
  for (const a of actions) {
    const r = kindRecipes[a.recipeId.split('.')[0]];
    // Not one of the skill's own recipes (e.g. grain mill batches under Farming)
    if (!r) continue;
    const items = [...(p.toolbelt[skill] || [])];
    const optional = new Set(items);      // equipped by choice; items a recipe requires are not optional
    for (const req of [...(r.Requirements || []), ...(r.AccessRequirements || [])]) {
      if (strip(req.Type) === 'ToolbeltItemEquipped') {
        const iid = strip((req.Data || {}).Item);
        if (iid) {
          optional.delete(iid);
          if (!items.includes(iid)) items.push(iid);
        }
      }
    }
    for (const iid of items) {
      const tb = reg.items[iid]?.capabilities[NS + 'Toolbelt'];
      if (!tb) continue;
      for (const rule of tb.ConsumesOn || []) {
        const d = rule.Data || {};
        const ent = strip((d.Component || {}).Entity);
        if (ent !== null && ent !== skill) continue;
        if (d.Recipe && strip(d.Recipe) !== r.Id) continue;
        if (d.Category && strip(d.Category) !== strip(r.Category)) continue;
        if (d.RecipeType && strip(d.RecipeType) !== strip(r.RecipeType)) continue;
        if (d.Subcategory && strip(d.Subcategory) !== strip(r.Subcategory)) continue;
        const ch = d.Chance;
        const v = (ch === null || ch === undefined ? 1 : Number(ch)) * (1 - pres);
        add(a.inputs, iid, v);
        inp(a, iid, 1, Math.min(1, v));
        if (optional.has(iid)) a.optionalInputs.add(iid);
        break;
      }
    }
  }
}

export const ENGINES = {
  Woodcutting: woodcutting, Mining: mining, Fishing: fishing, Farming: farming,
  Thieving: thieving, Ranching: ranching, Hunting: hunting, Agility: agility, Astrology: astrology,
  Cooking: cooking, Herblore: herblore, Firemaking: firemaking,
  ...Object.fromEntries(['Smithing', 'Crafting', 'Fletching', 'Runecrafting', 'Beastcrafting'].map((s) => [s, artisan(s)])),
};

/** Opening boxes/clumps from the bank (Bait Box, Seaweed Clump, nests, ...).
 *  ASSUMPTION: opening takes 0.1 s of player time per item. */
export function openables(reg, p, sb) { // eslint-disable-line no-unused-vars
  const res = [];
  for (const it of reg.itemsWithCapability('Openable')) {
    const cap = it.capabilities[NS + 'Openable'];
    const a = new CompiledAction({
      id: `bank:open_${it.id}`, name: `Open ${it.name}`, skill: 'bank', intervalS: 0.1,
      inputs: { [it.id]: 1 }, recipeId: it.id, category: 'Openable', iconName: it.iconName, iconPath: it.raw?.Icon || null,
    });
    for (const d of cap.AlwaysDrops || []) {
      add(a.outputs, strip(d.Item), d.Quantity ?? 1);
      out(a, strip(d.Item), 1, d.Quantity ?? 1);
    }
    const table = cap.DropTable || [];
    const wsum = table.reduce((t, x) => t + (x.Weight ?? 1), 0) || 1;
    for (const x of table) {
      const q = ((x.MinQuantity ?? 1) + (x.MaxQuantity ?? 1)) / 2;
      add(a.outputs, strip(x.Item), (x.Weight ?? 1) / wsum * q);
      out(a, strip(x.Item), (x.Weight ?? 1) / wsum, q);
    }
    if (Object.keys(a.outputs).length) {
      a.notes.push('bank: open item');
      res.push(a);
    }
  }
  return res;
}

/** Shop purchases that trade items (plus optional gold) for items, e.g. Cheese from Milk, seed packs
 *  for marks. Gold-only purchases are buy prices instead. ASSUMPTION: 0.1 s each. */
export function shopConversions(reg, p, sb) { // eslint-disable-line no-unused-vars
  const res = [];
  for (const sp of Object.values(reg.shop)) {
    const prov = (sp.Provides || {}).Items || [];
    const costs = sp.Costs || {};
    if (!prov.length || !(costs.Items && costs.Items.length)) continue;
    const a = new CompiledAction({
      id: `bank:shop_${sp.Id}`, name: `Shop: ${display(sp.DisplayName) || sp.Id}`, skill: 'bank', intervalS: 0.1,
      recipeId: sp.Id, category: 'Shop', iconName: iconBase(sp.Icon), iconPath: sp.Icon || null,
    });
    for (const x of prov) {
      add(a.outputs, strip(x.Item), Number(x.Quantity));
      a.primary.push(strip(x.Item));
    }
    for (const [iid, q] of Object.entries(itemCosts(costs))) add(a.inputs, iid, q);
    const gc = goldCost(costs);
    if (gc) add(a.inputs, GP, gc);
    a.locked = !p.meets(sp.Requirements);
    if (a.locked) a.notes.push('needs shop requirements');
    res.push(a);
  }
  return res;
}

// ------------------------------------------------------------------ MC descriptor checks
/** Make each action's Monte Carlo descriptor consistent with its expected values: components that do
 *  not add up to the expected quantity (or are missing) are replaced by a generic split. */
export function finalizeMc(a, reg) {
  const mc = a.mc;
  const hits = mc.hits ?? 1;
  const byItem = {};
  for (const c of mc.outputs) {
    const trials = (c.perHit ? hits : 1) * c.n * (c.onSuccess ? (mc.success ?? 1) : 1);
    byItem[c.item] = (byItem[c.item] ?? 0) + trials * c.p * c.q * (1 + c.d);
  }
  const keep = [];
  for (const [item, e] of Object.entries(a.outputs)) {
    const got = byItem[item] ?? 0;
    const okItem = Math.abs(got - e) <= 1e-7 * Math.max(1, Math.abs(e))
      && mc.outputs.every((c) => c.item !== item || (c.p >= 0 && c.p <= 1 && c.d >= 0 && c.d <= 1));
    if (okItem) keep.push(...mc.outputs.filter((c) => c.item === item));
    else if (e <= 1) keep.push({ item, p: e, q: 1, d: 0, n: 1, perHit: false, onSuccess: false });
    else keep.push({ item, p: 1, q: e, d: 0, n: 1, perHit: false, onSuccess: false });
  }
  mc.outputs = keep;
  const inByItem = {};
  for (const c of mc.inputs) inByItem[c.item] = (inByItem[c.item] ?? 0) + c.q * c.keep;
  const keepIn = [];
  for (const [item, e] of Object.entries(a.inputs)) {
    const got = inByItem[item] ?? 0;
    if (Math.abs(got - e) <= 1e-7 * Math.max(1, Math.abs(e))) keepIn.push(...mc.inputs.filter((c) => c.item === item));
    else keepIn.push({ item, q: e, keep: 1 });
  }
  mc.inputs = keepIn;
  // interval: check the distribution mean
  const m = intervalMean(mc.interval, a.intervalS);
  if (!(Math.abs(m - a.intervalS) <= 1e-7 * Math.max(1, a.intervalS))) mc.interval = { kind: 'fixed' };
  // icon fallback: the main product's icon (recipe icons can be missing or placeholder artwork)
  const main = a.primary[0] || Object.keys(a.outputs).find((k) => reg.items[k]);
  const it = main ? reg.items[main] : null;
  a.iconFallback = it?.raw?.Icon ?? null;
  if ((!a.iconName || !a.iconPath) && it) {
    a.iconName = it.iconName ?? null;
    a.iconPath = it.raw?.Icon ?? null;
  }
}

/** Mean interval (seconds) of an MC interval descriptor; `fixed` uses the action's interval. */
export function intervalMean(iv, fixed) {
  switch (iv.kind) {
    case 'uniform': return (iv.min + iv.max) / 2;
    case 'geom': return iv.a + iv.b * iv.reps / iv.p;
    case 'pmf': return iv.unit * iv.probs.reduce((t, pk, i) => t + (i + 1) * pk, 0);
    default: return fixed;
  }
}
