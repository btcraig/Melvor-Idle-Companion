// Read-only view over the extracted Melvor Idle 2 data package (gamedata/MelvorBase.json).
// Port of melvor_sim/game/registry.py. Shared by the engine and the tracking modules.
import fs from 'node:fs';
import { GAMEDATA_DIR } from '../paths.js';
import path from 'node:path';

export const NS = 'MelvorBase:';

export const SKILLS = [
  'Woodcutting', 'Mining', 'Fishing', 'Farming', 'Thieving', 'Ranching', 'Hunting', 'Agility', 'Astrology',
  'Smithing', 'Crafting', 'Fletching', 'Runecrafting', 'Beastcrafting', 'Cooking', 'Herblore', 'Firemaking',
];
export const COMBAT_SKILLS = ['Attack', 'Strength', 'Defence', 'Ranged', 'Magic', 'Hitpoints', 'Prayer', 'Slayer'];
export const GATHERING = SKILLS.slice(0, 9);
export const ARTISAN = ['Smithing', 'Crafting', 'Fletching', 'Runecrafting', 'Beastcrafting'];

export const RECIPE_TYPES = {
  Woodcutting: 'WoodcuttingRecipe', Mining: 'MiningRecipe', Fishing: 'FishingRecipe',
  Farming: 'FarmingRecipe', Thieving: 'ThievingRecipe', Ranching: 'RanchingAnimal',
  Hunting: 'HuntingAnimal', Agility: 'AgilityCourse', Astrology: 'AstrologyConstellation',
  Cooking: 'CookingRecipe', Herblore: 'HerbloreRecipe', Firemaking: 'FiremakingRecipe',
  ...Object.fromEntries(ARTISAN.map((s) => [s, 'ArtisanRecipe'])),
};
export const CONFIG_RECIPE_KEY = { Ranching: 'Animals', Hunting: 'Animals', Agility: 'Courses', Astrology: 'Constellations' };

/** "MelvorBase:Foo" -> "Foo"; null/undefined pass through as null. */
export function strip(ref) {
  if (ref === null || ref === undefined) return null;
  const s = String(ref);
  const i = s.indexOf(':');
  return i >= 0 ? s.slice(i + 1) : s;
}

export function display(name) {
  if (name && typeof name === 'object') return name.Singular || name.Plural || '';
  return String(name ?? '');
}

export class ItemInfo {
  constructor(id, name, sellPrice, capabilities, raw) {
    this.id = id;
    this.name = name;
    this.sellPrice = sellPrice;
    this.capabilities = capabilities || {};
    this.raw = raw;            // the game's Item object (Icon, BankTags, Description, IgnoreCompletion, ...)
  }
  get toolbeltSlot() {
    const tb = this.capabilities[NS + 'Toolbelt'];
    return tb ? strip(tb.FitsInSlot) : null;
  }
  /** "Assets/Items/Foo.png" -> "Foo" (the icon file name used by /icons/<name>.<ext>), or null. */
  get iconName() {
    const icon = this.raw?.Icon;
    if (!icon) return null;
    const base = icon.split('/').pop();
    return base.replace(/\.[^.]+$/, '');
  }
}

export function goldCost(costs) {
  if (!costs) return 0;
  return (costs.Currencies || []).filter((c) => strip(c.Currency) === 'GoldPieces')
    .reduce((s, c) => s + Number(c.Quantity), 0);
}

export function itemCosts(costs) {
  const out = {};
  for (const i of (costs || {}).Items || []) out[strip(i.Item)] = Number(i.Quantity);
  return out;
}

export function levelReq(reqs, skill) {
  let lvl = 1;
  for (const r of reqs || []) {
    if (strip(r.Type) === 'Level') {
      const d = r.Data || {};
      if (strip((d.Component || {}).Entity) === skill) lvl = Math.max(lvl, Number(d.Level ?? 1));
    }
  }
  return lvl;
}

/** [[skill, level], ...] for level requirements on skills other than `skill`. */
export function otherLevelReqs(reqs, skill) {
  const out = [];
  for (const r of reqs || []) {
    if (strip(r.Type) === 'Level') {
      const d = r.Data || {};
      const ent = strip((d.Component || {}).Entity);
      if (ent !== skill) out.push([ent, Number(d.Level ?? 1)]);
    }
  }
  return out;
}

export function shopReqs(reqs) {
  return (reqs || []).filter((r) => strip(r.Type) === 'ShopPurchase' && r.Data?.ShopPurchase)
    .map((r) => strip(r.Data.ShopPurchase));
}

function lazy(obj, key, fn) {
  Object.defineProperty(obj, key, { value: fn(), writable: false, enumerable: false });
  return obj[key];
}

export class Registry {
  /** @param {string} file path to MelvorBase.json */
  constructor(file = path.join(GAMEDATA_DIR, 'MelvorBase.json')) {
    this.path = file;
    if (!fs.existsSync(file)) {
      throw new Error(`${file} not found. Run: npm run extract (or re-extract from the Settings page)`);
    }
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    this.raw = raw;
    /** @type {Record<string, Record<string, any>>} kind -> id -> object (ids without namespace) */
    this.objects = {};
    for (const [k, v] of Object.entries(raw.Objects)) {
      const lst = Array.isArray(v) ? v : Object.values(v);
      const m = {};
      for (const o of lst) if (o && typeof o === 'object' && 'Id' in o) m[o.Id] = o;
      this.objects[k] = m;
    }
    /** @type {Record<string, any>} entity (skill etc., no namespace) -> config */
    this.config = {};
    for (const [k, v] of Object.entries(raw.EntityConfig || {})) this.config[strip(k)] = v;
  }

  // ------------------------------------------------------------ basics
  obj(kind, ref) { return ref ? (this.objects[kind] || {})[strip(ref)] ?? null : null; }
  all(kind) { return Object.values(this.objects[kind] || {}); }

  /** @returns {Record<string, ItemInfo>} */
  get items() {
    return lazy(this, 'items', () => {
      const out = {};
      for (const [iid, o] of Object.entries(this.objects.Item || {})) {
        const sells = o.SellsFor || {};
        const price = strip(sells.Currency) === 'GoldPieces' ? Number(sells.Quantity || 0) : 0;
        out[iid] = new ItemInfo(iid, display(o.DisplayName) || iid, price, o.Capabilities || {}, o);
      }
      return out;
    });
  }

  itemName(iid) { return this.items[iid]?.name ?? iid; }

  configIds(entity, key) { return ((this.config[entity] || {})[key] || []).map((e) => strip(e.Id)); }

  // ------------------------------------------------------------ recipes
  recipes(skill) {
    const kind = RECIPE_TYPES[skill];
    const key = CONFIG_RECIPE_KEY[skill] || 'Recipes';
    const ids = this.configIds(skill, key);
    const pool = this.objects[kind] || {};
    if (ids.length) return ids.filter((i) => i in pool).map((i) => pool[i]);
    return Object.values(pool);
  }

  // ---------------------------------------------------------------- shop
  get shop() { return lazy(this, 'shop', () => this.objects.ShopPurchase || {}); }

  /** Gold-only shop purchases that give exactly one item type -> gold per item. */
  get itemBuyPrices() {
    return lazy(this, 'itemBuyPrices', () => {
      const out = {};
      for (const sp of Object.values(this.shop)) {
        const prov = (sp.Provides || {}).Items || [];
        const costs = sp.Costs || {};
        if (prov.length === 1 && !(costs.Items && costs.Items.length) && goldCost(costs) > 0) {
          const iid = strip(prov[0].Item);
          const per = goldCost(costs) / Math.max(1, Number(prov[0].Quantity));
          out[iid] = Math.min(per, out[iid] ?? per);
        }
      }
      return out;
    });
  }

  shopSkill(sp) {
    const sub = strip(sp.Subcategory) || '';
    for (const s of SKILLS) if (sub.startsWith(s) || sub.startsWith('AgilityMark' + s)) return s;
    for (const b of ((sp.Provides || {}).Bonuses || {}).Component || []) {
      const ent = strip(((b.LocalContext || {}).Component || {}).Entity);
      if (SKILLS.includes(ent)) return ent;
    }
    return null;
  }

  /** Shop purchases that grant bonuses or unlock automation/capacity (not plain item buys). */
  shopUpgrades(skill = null) {
    const out = [];
    for (const sp of Object.values(this.shop)) {
      const prov = sp.Provides || {};
      const bon = prov.Bonuses || {};
      const hasBonus = Boolean((bon.Component && bon.Component.length) || (bon.Global && bon.Global.length));
      if (!hasBonus && prov.Items && prov.Items.length) continue;
      if (skill && this.shopSkill(sp) !== skill) continue;
      out.push(sp);
    }
    return out;
  }

  // ------------------------------------------------------------- mastery
  masteryRanks(skill) {
    const ranks = this.objects.MasteryGuildRank || {};
    return this.configIds(skill, 'MasteryGuildRanks').filter((i) => i in ranks).map((i) => ranks[i]);
  }

  /** [[required rank index, bonus object], ...] for the skill. */
  masteryBonuses(skill) {
    const ranks = this.masteryRanks(skill).map((r) => r.Id);
    const out = [];
    for (const bid of this.configIds(skill, 'MasteryGuildBonuses')) {
      const b = (this.objects.MasteryGuildBonus || {})[bid];
      if (!b) continue;
      let idx = 0;
      for (const r of b.Requirements || []) {
        const rank = strip((r.Data || {}).Rank);
        if (ranks.includes(rank)) idx = ranks.indexOf(rank);
      }
      out.push([idx, b]);
    }
    return out;
  }

  // ------------------------------------------------------------- farming
  farmingCategories() {
    const cats = this.objects.FarmingCategory || {};
    return this.configIds('Farming', 'Categories').filter((i) => i in cats).map((i) => cats[i]);
  }
  farmingPlots(category) {
    return this.all('FarmingPlot').filter((p) => strip(p.Category) === category);
  }

  // ------------------------------------------------------------ toolbelt
  toolbeltSlots(skill) { return this.configIds(skill, 'ToolbeltSlots'); }
  toolbeltItems(slot) { return Object.values(this.items).filter((it) => it.toolbeltSlot === slot); }
  itemsWithCapability(cap) { return Object.values(this.items).filter((it) => NS + cap in it.capabilities); }

  // ----------------------------------------------------------- astrology
  constellationNodes(con) {
    const ids = [];
    for (const key of ['MinorNodes', 'MajorNodes', 'StarNodes']) for (const x of con[key] || []) ids.push(strip(x));
    return [...new Set(ids)];
  }
  node(nid) { return (this.objects.AstrologyNode || {})[nid] || (this.objects.AstrologyStarNode || {})[nid] || null; }
}
