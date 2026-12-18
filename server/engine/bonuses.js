// Modifier ("bonus") engine. Port of melvor_sim/game/bonuses.py plus the bonus side of
// melvor_sim/game/player.py (Player.stat_block / bait_bonuses / compost_bonuses).
//
// Every bonus in the game data looks like
//   {"Stat": {"StatsType": "MelvorBase:FishingAction", "Name": "DoublingChance"}, "Value": 0.05,
//    "LocalContext": {"Component": {"Entity": "MelvorBase:Fishing", "Component": "Action"},
//                     "Recipe": ..., "Category": ..., "Location": ..., "Item": ..., "Plot": ...}}
// A bonus applies to an action when its Entity is the action's skill and every non-null context key
// matches the action's context. Values for the same stat are summed.
import { NS, SKILLS, strip } from './registry.js';

export const CTX_KEYS = ['Recipe', 'Category', 'Subcategory', 'Location', 'Plot', 'Constellation', 'Tool', 'Area', 'Event'];
const WILDCARD = new Set(['Placeholder']);
const PERCENT_BONFIRE_STATS = new Set(['IncreasedProductChance']);   // bonfire stats written in percent

export class Bonus {
  constructor(statsType, name, value, entity = null, component = null, ctx = [], item = null, source = '') {
    this.statsType = statsType;    // e.g. "FishingAction", "Experience"
    this.name = name;              // e.g. "DoublingChance"
    this.value = value;
    this.entity = entity;          // skill, e.g. "Fishing"
    this.component = component;
    this.ctx = ctx;                // [[key, value], ...]
    this.item = item;
    this.source = source;
  }

  withValue(value) {
    return new Bonus(this.statsType, this.name, value, this.entity, this.component, this.ctx, this.item, this.source);
  }

  matches(skill, ctx) {
    if (this.entity && skill && this.entity !== skill) return false;
    for (const [k, v] of this.ctx) {
      if (WILDCARD.has(v)) continue;
      if ((ctx[k] ?? null) !== v) return false;
    }
    return true;
  }
}

export function parseBonusList(lst, source) {
  const out = [];
  for (const b of lst || []) {
    const st = b.Stat || {};
    if (!('StatsType' in st)) continue;
    const lc = b.LocalContext || {};
    const comp = lc.Component || {};
    const ctx = CTX_KEYS.filter((k) => lc[k]).map((k) => [k, strip(lc[k])]);
    out.push(new Bonus(strip(st.StatsType), st.Name, Number(b.Value || 0), strip(comp.Entity) || null,
      comp.Component ?? null, ctx, strip(lc.Item) || null, source));
  }
  return out;
}

const GLOBAL_MAP = {
  GlobalPercentXpGained: ['Experience', 'PercentXPGained'],
  GlobalPercentActionInterval: ['Global', 'PercentInterval'],
};

/** Parse a {"Global": [...], "Component": [...]} block. */
export function parseBonuses(block, source) {
  if (!block) return [];
  const out = parseBonusList(block.Component, source);
  for (const g of block.Global || []) {
    const m = GLOBAL_MAP[g.StatGroup];
    // global values are written in percent (2 = +2%)
    if (m) out.push(new Bonus(m[0], m[1], Number(g.Value || 0) / 100, null, null, [], null, source));
  }
  return out;
}

export class StatBlock {
  constructor(bonuses = []) {
    this.bonuses = [];
    this._index = new Map();     // "statsType|name" -> [Bonus] (same order as this.bonuses)
    this.add(bonuses);
  }

  add(more) {
    for (const b of more) {
      this.bonuses.push(b);
      const key = `${b.statsType}|${b.name}`;
      let lst = this._index.get(key);
      if (!lst) this._index.set(key, (lst = []));
      lst.push(b);
    }
  }

  /** Copy with extra bonuses appended. */
  extend(more) { return new StatBlock([...this.bonuses, ...more]); }

  get(statsType, name, skill, ctx = null, item = null, anyItem = false) {
    const lst = this._index.get(`${statsType}|${name}`);
    if (!lst) return 0;
    ctx = ctx || {};
    let total = 0;
    for (const b of lst) {
      if (!anyItem && b.item && b.item !== item) continue;
      if (b.matches(skill, ctx)) total += b.value;
    }
    return total;
  }

  xpMult(skill, ctx = null) { return 1 + this.get('Experience', 'PercentXPGained', skill, ctx); }

  globalInterval() { return this.get('Global', 'PercentInterval', null); }

  /** source -> [labels] for bonuses that can apply to `skill` (all if null). */
  sources(skill = null) {
    const out = {};
    for (const b of this.bonuses) {
      if (skill === null || b.entity === null || b.entity === skill) {
        const val = (b.value >= 0 ? '+' : '') + Number(b.value.toPrecision(6));
        const label = `${b.name} ${val}` + (b.item ? ` [${b.item}]` : '') + b.ctx.map(([k, v]) => ` ${k}=${v}`).join('');
        (out[b.source] ||= []).push(label);
      }
    }
    return out;
  }
}

/** Every bonus the player has: shop, mastery, toolbelt, equipment, sets, pets, astrology, bonfire, custom. */
export function statBlock(player, reg, { extraShop = null, skipShop = null } = {}) {
  const sb = new StatBlock();
  const owned = new Set([...player.shop, ...(extraShop || [])]);
  if (skipShop) owned.delete(skipShop);
  for (const sid of owned) {
    const sp = reg.shop[sid];
    if (sp) sb.add(parseBonuses((sp.Provides || {}).Bonuses, `shop:${sid}`));
  }
  for (const skill of SKILLS) {
    const rank = Math.trunc(Number(player.mastery_rank[skill] ?? 1));
    for (const [idx, b] of reg.masteryBonuses(skill)) {
      if (idx <= rank - 1) sb.add(parseBonuses((b.Rewards || {}).Bonuses, `mastery:${b.Id}`));
    }
  }
  const worn = new Set(player.equipment);
  for (const ids of Object.values(player.toolbelt)) {
    for (const iid of ids) {
      const tb = reg.items[iid]?.capabilities[NS + 'Toolbelt'];
      if (tb) sb.add(parseBonuses(tb.Bonuses, `toolbelt:${iid}`));
      worn.add(iid);
    }
  }
  for (const iid of player.equipment) {
    const eq = reg.items[iid]?.capabilities[NS + 'Equipment'];
    if (eq) sb.add(parseBonuses(eq.Bonuses, `equipment:${iid}`));
  }
  for (const es of reg.all('EquipmentSetBonus')) {
    const n = (es.Items || []).filter((i) => worn.has(strip(i))).length;
    for (const tier of es.Bonuses || []) {
      if (n >= Number(tier.ItemCount ?? 99)) sb.add(parseBonuses(tier.Modifiers, `set:${es.Id}`));
    }
  }
  for (const pid of player.pets) {
    const pet = reg.obj('Pet', pid);
    if (pet) sb.add(parseBonuses(pet.Bonuses, `pet:${pid}`));
  }
  const unlocked = new Set(player.astrology_nodes);
  for (const nid of unlocked) {
    const node = reg.obj('AstrologyNode', nid);
    if (node) sb.add(parseBonuses(node.Bonuses, `astrology:${nid}`));
  }
  for (const con of reg.all('AstrologyConstellation')) {
    const n = (con.MinorNodes || []).map(strip).filter((m) => unlocked.has(m)).length;
    for (let i = 0; i < n; i++) sb.add(parseBonuses(con.PerMinorNodeBonuses, `constellation:${con.Id}`));
  }
  if (player.bonfire) {
    const bf = reg.obj('FiremakingBonfire', player.bonfire);
    if (bf) {
      // Bonfires state IncreasedProductChance in percent (10 = +10%); other sources use fractions.
      sb.add(parseBonuses(bf.Bonuses, `bonfire:${player.bonfire}`)
        .map((b) => (PERCENT_BONFIRE_STATS.has(b.name) ? b.withValue(b.value / 100) : b)));
    }
  }
  for (const c of player.custom_bonuses || []) {
    sb.add([new Bonus(c.stats_type, c.name, Number(c.value), c.skill || null, null, [], c.item || null, 'custom')]);
  }
  return sb;
}

export function baitBonuses(player, reg, skill) {
  const iid = player.bait[skill];
  const cap = iid ? reg.items[iid]?.capabilities[NS + 'FishingBait'] : null;
  return cap ? parseBonuses(cap.Bonuses, `bait:${iid}`) : [];
}

export function compostBonuses(player, reg, category) {
  const iid = player.compost[category];
  const cap = iid ? reg.items[iid]?.capabilities[NS + 'Compost'] : null;
  return cap ? parseBonusList(cap.CompostModifierTemplate, `compost:${iid}`) : [];
}
