// Core data models: items, actions, modifiers. Port of melvor_sim/models.py (the XP curve is engine/xp.js).
export const ACTIVE = 'active';
export const PASSIVE = 'passive';

export class Item {
  constructor(id, name, sellPrice = 0, buyPrice = null, sellable = true) {
    this.id = id;
    this.name = name;
    this.sellPrice = sellPrice;
    this.buyPrice = buyPrice;       // null if no shop sells it for gold
    this.sellable = sellable;
  }
}

/** One repeatable skill action.
 *  mode 'active'  : occupies the player; one at a time; intervalS per action.
 *  mode 'passive' : runs in slots (e.g. Farming plots) alongside active work; intervalS is the cycle time
 *                   per slot; slotPool groups actions that share the same slots. */
export class Action {
  constructor(f) {
    this.id = f.id;
    this.name = f.name ?? f.id;
    this.skill = f.skill;
    this.intervalS = f.intervalS;
    this.inputs = f.inputs || {};
    this.outputs = f.outputs || {};
    this.failOutputs = f.failOutputs || {};
    this.xp = f.xp || 0;
    this.failXp = f.failXp || 0;
    this.masteryXp = f.masteryXp || 0;
    this.successChance = f.successChance ?? 1;
    this.doubleChance = f.doubleChance || 0;
    this.preserveChance = f.preserveChance || 0;
    this.levelReq = f.levelReq || 1;
    this.mode = f.mode || ACTIVE;
    this.slotPool = f.slotPool || '';
    this._ei = null;
    this._eo = null;
  }

  get passive() { return this.mode === PASSIVE; }
  get pool() { return this.slotPool || this.id; }

  expectedInputs() {
    if (!this._ei) {
      const keep = 1 - this.preserveChance;
      this._ei = Object.fromEntries(Object.entries(this.inputs).map(([k, v]) => [k, v * keep]));
    }
    return this._ei;
  }

  expectedOutputs() {
    if (!this._eo) {
      const out = {};
      const s = this.successChance, mult = 1 + this.doubleChance;
      for (const [k, v] of Object.entries(this.outputs)) out[k] = (out[k] ?? 0) + v * s * mult;
      for (const [k, v] of Object.entries(this.failOutputs)) out[k] = (out[k] ?? 0) + v * (1 - s);
      this._eo = out;
    }
    return this._eo;
  }

  expectedXp() { return this.xp * this.successChance + this.failXp * (1 - this.successChance); }

  with(changes) { return new Action({ ...this, ...changes }); }
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));

/** Bonuses for one skill ('*' = all skills). Chances are additive, mults multiplicative. */
export class Modifier {
  constructor({ interval_mult = 1, success_chance = 0, double_chance = 0, preserve_chance = 0, xp_mult = 1,
    mastery_xp_mult = 1 } = {}) {
    Object.assign(this, { interval_mult, success_chance, double_chance, preserve_chance, xp_mult, mastery_xp_mult });
  }
}

export class ModifierSet {
  constructor(bySkill = {}, sellMult = 1, slots = {}) {
    this.bySkill = bySkill;     // skill (lowercase) or '*' -> Modifier
    this.sellMult = sellMult;
    this.slots = slots;         // slot pool -> capacity override
  }

  static fromDict(d) {
    d = { ...(d || {}) };
    const sell = Number(d.sell_mult ?? 1);
    delete d.sell_mult;
    const slots = Object.fromEntries(Object.entries(d.slots || {}).map(([k, v]) => [k, Math.trunc(v)]));
    delete d.slots;
    const by = {};
    for (const [k, v] of Object.entries(d)) by[k === '*' ? k : k.toLowerCase()] = new Modifier(v);
    return new ModifierSet(by, sell, slots);
  }

  apply(a) {
    const mods = ['*', a.skill].filter((k) => k in this.bySkill).map((k) => this.bySkill[k]);
    if (!mods.length) return a;
    let interval = a.intervalS, s = a.successChance, dbl = a.doubleChance, pres = a.preserveChance, xpm = 1, mxm = 1;
    for (const m of mods) {
      interval *= m.interval_mult;
      s += m.success_chance;
      dbl += m.double_chance;
      pres += m.preserve_chance;
      xpm *= m.xp_mult;
      mxm *= m.mastery_xp_mult;
    }
    return a.with({
      intervalS: interval, successChance: clamp01(s), doubleChance: clamp01(dbl), preserveChance: clamp01(pres),
      xp: a.xp * xpm, failXp: a.failXp * xpm, masteryXp: a.masteryXp * mxm,
    });
  }
}
