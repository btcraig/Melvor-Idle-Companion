// Game catalog for browsing and pickers: skills, items (with sources and uses), actions, global search.
import { SKILLS, COMBAT_SKILLS, GATHERING, NS, strip, display, goldCost } from '../engine/registry.js';
import { itemRef as engineItemRef, iconUrl } from '../engine/icons.js';
import { xpForLevel, levelForXp, LEVEL_CAP } from '../engine/xp.js';
import { Icons } from './icons.js';

export const CAPITALIZED = Object.fromEntries([...SKILLS, ...COMBAT_SKILLS].map((s) => [s.toLowerCase(), s]));
export const skillName = (low) => CAPITALIZED[low] || (low === 'bank' ? 'Bank' : low);

// ------------------------------------------------------------------- items
/** Bank tag ids of an item ("Fletching", "Combat", ...). */
export function itemTags(it) {
  return (it?.raw?.BankTags || []).map((t) => strip(t.BankTag)).filter(Boolean);
}

const CATEGORY_ORDER = [['Weapon', 'Weapon'], ['Equipment', 'Equipment'], ['Toolbelt', 'Toolbelt'],
  ['Openable', 'Openable'], ['Food', 'Food'], ['Compost', 'Compost'], ['FishingBait', 'Bait'], ['Bury', 'Bones'],
  ['HuntingTrap', 'Trap']];

/** A coarse item category from its capabilities ("Material" when it has none). */
export function itemCategory(it) {
  const caps = it?.capabilities || {};
  for (const [cap, label] of CATEGORY_ORDER) if (NS + cap in caps) return label;
  return 'Material';
}

export function sellPrice(reg, player, id) {
  const o = player?.price_overrides?.[id];
  if (o && o.sell !== undefined && o.sell !== null && o.sell !== '') return Number(o.sell);
  return reg.items[id]?.sellPrice ?? 0;
}

export function buyPrice(reg, player, id) {
  const o = player?.price_overrides?.[id];
  if (o && o.buy !== undefined && o.buy !== null && o.buy !== '') return Number(o.buy);
  const b = reg.itemBuyPrices[id];
  return b === undefined ? null : b;
}

export function itemRef(reg, id) { return engineItemRef(reg, id); }

export function itemSummary(reg, player, id) {
  const it = reg.items[id];
  return {
    ...itemRef(reg, id), sell_price: sellPrice(reg, player, id), buy_price: buyPrice(reg, player, id),
    tags: itemTags(it), category: itemCategory(it),
  };
}



/** Relevance for search: exact name, prefix, word prefix, substring. Lower is better; null = no match. */
function rank(name, id, q) {
  const n = name.toLowerCase();
  if (n === q || id.toLowerCase() === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.split(/[\s(]+/).some((w) => w.startsWith(q))) return 2;
  if (n.includes(q) || id.toLowerCase().includes(q)) return 3;
  return null;
}

/** GET /api/catalog/items */
export function listItems(reg, player, { q = '', tag = '', skill = '', category = '', limit = 50, offset = 0 } = {}) {
  const ql = String(q).trim().toLowerCase();
  let rows = [];
  for (const it of Object.values(reg.items)) {
    const tags = itemTags(it);
    if (tag && !tags.includes(tag)) continue;
    if (skill && !tags.includes(skill)) continue;
    if (category && itemCategory(it) !== category) continue;
    let r = 0;
    if (ql) { r = rank(it.name, it.id, ql); if (r === null) continue; }
    rows.push([r, it]);
  }
  rows.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name));
  const total = rows.length;
  const lim = Math.max(1, Math.min(1000, Number(limit) || 50));
  const off = Math.max(0, Number(offset) || 0);
  rows = rows.slice(off, off + lim);
  return { total, items: rows.map(([, it]) => itemSummary(reg, player, it.id)) };
}

// ----------------------------------------------------------- object names
/** id -> display name over every game object kind (for labels of drop sources, tasks, ...). */
export function nameIndex(reg) {
  if (reg._trackingNames) return reg._trackingNames;
  const out = {};
  const prefer = ['Item', 'Enemy', 'Pet', 'Quest', 'ShopPurchase'];
  const kinds = [...prefer, ...Object.keys(reg.objects).filter((k) => !prefer.includes(k))];
  for (const k of kinds) {
    for (const [id, o] of Object.entries(reg.objects[k])) {
      if (id in out) continue;
      const n = display(o.DisplayName);
      if (n) out[id] = n;
    }
  }
  for (const s of [...SKILLS, ...COMBAT_SKILLS]) out[s] ??= s;
  Object.defineProperty(reg, '_trackingNames', { value: out, enumerable: false });
  return out;
}

// --------------------------------------------------------- sources / uses
/** Every weighted table [{Item, MinQuantity, MaxQuantity, Weight}] -> [[item, avgQty, share]]. */
function table(rows) {
  const list = (rows || []).filter((r) => r && r.Item);
  const total = list.reduce((s, r) => s + Number(r.Weight ?? 1), 0) || 1;
  return list.map((r) => {
    const q = r.Quantity !== undefined ? Number(r.Quantity)
      : (Number(r.MinQuantity ?? 1) + Number(r.MaxQuantity ?? r.MinQuantity ?? 1)) / 2;
    return [strip(r.Item), q, Number(r.Weight ?? 1) / total];
  });
}

/**
 * Index item -> {sources: [...], uses: [...]} from the raw game data (shop, openables, enemy drops, thieving
 * tables) and, when given, the compiled actions of every skill (recipes producing / consuming items).
 */
export function buildSourceIndex(reg, compiledActions = null) {
  const idx = {};
  const at = (id) => (idx[id] ??= { sources: [], uses: [] });

  if (compiledActions) {
    for (const a of Object.values(compiledActions)) {
      if (a.skill === 'bank' || a.skill === 'thieving') continue;   // shop/openables and thieving come from raw data
      const skill = skillName(a.skill);
      for (const [iid, q] of Object.entries(a.outputs || {})) {
        if (q > 0 && reg.items[iid]) at(iid).sources.push({ kind: 'action', id: a.id, name: a.name, skill, qty: q });
      }
      for (const [iid, q] of Object.entries(a.inputs || {})) {
        if (q > 0 && reg.items[iid]) at(iid).uses.push({ kind: 'action', id: a.id, name: a.name, skill, qty: q });
      }
    }
  }

  for (const sp of Object.values(reg.shop)) {
    const name = display(sp.DisplayName) || sp.Id;
    const gold = goldCost(sp.Costs);
    for (const p of sp.Provides?.Items || []) {
      const iid = strip(p.Item);
      if (reg.items[iid]) at(iid).sources.push({ kind: 'shop', id: sp.Id, name, qty: Number(p.Quantity || 1), cost: gold || null });
    }
    for (const c of sp.Costs?.Items || []) {
      const iid = strip(c.Item);
      if (reg.items[iid]) at(iid).uses.push({ kind: 'shop', id: sp.Id, name, qty: Number(c.Quantity || 1) });
    }
  }

  for (const it of Object.values(reg.items)) {
    const op = it.capabilities[NS + 'Openable'];
    if (!op) continue;
    for (const [iid, q] of table(op.AlwaysDrops)) {
      if (reg.items[iid]) at(iid).sources.push({ kind: 'openable', id: it.id, name: it.name, qty: q, chance: 1 });
    }
    for (const [iid, q, share] of table(op.DropTable)) {
      if (reg.items[iid]) at(iid).sources.push({ kind: 'openable', id: it.id, name: it.name, qty: q, chance: share });
    }
    at(it.id).uses.push({ kind: 'openable', id: it.id, name: `Open ${it.name}`, qty: 1 });
  }

  for (const e of Object.values(reg.objects.Enemy || {})) {
    const d = e.Drops || {};
    const name = display(e.DisplayName) || e.Id;
    for (const [iid, q] of table(d.FixedItems)) {
      if (reg.items[iid]) at(iid).sources.push({ kind: 'enemy', id: e.Id, name, skill: 'Combat', qty: q, chance: 1 });
    }
    for (const t of d.ItemTables || []) {
      for (const [iid, q, share] of table(t.Table)) {
        if (reg.items[iid]) {
          at(iid).sources.push({ kind: 'enemy', id: e.Id, name, skill: 'Combat', qty: q, chance: Number(t.Chance ?? 1) * share });
        }
      }
    }
  }

  for (const t of Object.values(reg.objects.ThievingRecipe || {})) {
    const name = display(t.DisplayName) || t.Id;
    const tables = [['CommonDropTable', t.BaseCommonLootChance], ['RareDropTable', t.BaseRareLootChance],
      ['CompletionDropTable', 1]];
    for (const [key, chance] of tables) {
      for (const [iid, q, share] of table(t[key])) {
        if (reg.items[iid]) {
          at(iid).sources.push({ kind: 'drop', id: `thieving:${t.Id}`, name, skill: 'Thieving', qty: q,
            chance: Number(chance ?? 1) * share });
        }
      }
    }
  }
  return idx;
}

/** Equipment stats and requirements, or undefined. */
function equipment(reg, it) {
  const eq = it.capabilities[NS + 'Equipment'];
  if (!eq) return undefined;
  const stats = {};
  for (const s of eq.Stats?.Stats || []) stats[strip(s.Stat)] = Number(s.Value);
  const requirements = (eq.Requirements || []).filter((r) => strip(r.Type) === 'Level')
    .map((r) => ({ skill: strip(r.Data?.Component?.Entity), level: Number(r.Data?.Level ?? 1) }));
  return {
    type: strip(eq.Type), slots: (eq.OccupiesSlots || []).map(strip), stats, requirements,
    ammo_type: strip(eq.AmmoType) || null, weapon: Boolean(it.capabilities[NS + 'Weapon']),
  };
}

/** GET /api/catalog/items/:id */
export function itemDetail(reg, player, id, index, { owned = 0, found = null } = {}) {
  const it = reg.items[id];
  if (!it) return null;
  const entry = index[id] || { sources: [], uses: [] };
  const order = { action: 0, shop: 1, openable: 2, drop: 3, enemy: 4 };
  const sort = (l) => [...l].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || (b.chance ?? 1) - (a.chance ?? 1));
  const out = {
    ...itemSummary(reg, player, id),
    description: display(it.raw?.Description) || null,
    sources: sort(entry.sources),
    uses: sort(entry.uses),
    owned,
    found,
  };
  const eq = equipment(reg, it);
  if (eq) out.equipment = eq;
  return out;
}

// ------------------------------------------------------------------ skills
export function skillKind(s) {
  if (COMBAT_SKILLS.includes(s)) return 'combat';
  if (GATHERING.includes(s)) return 'gathering';
  if (SKILLS.includes(s)) return 'artisan';
  return 'other';
}

/** GET /api/catalog/skills. xp: imported experience per skill (or null: from player levels). */
export function listSkills(reg, player, xp, compiledActions) {
  const counts = {};
  if (compiledActions) for (const a of Object.values(compiledActions)) counts[a.skill] = (counts[a.skill] || 0) + 1;
  const iconSet = new Icons();
  return [...SKILLS, ...COMBAT_SKILLS].map((s) => {
    const imported = Boolean(xp && s in xp);
    const level = imported ? levelForXp(xp[s]) : (SKILLS.includes(s) ? player.level(s) : 1);
    const x = imported ? xp[s] : xpForLevel(level);
    const actions = compiledActions ? (counts[s.toLowerCase()] || 0) : (SKILLS.includes(s) ? reg.recipes(s).length : 0);
    return {
      id: s, name: s, icon: iconUrl(s) || iconSet.skill(s), kind: skillKind(s), level, xp: Math.floor(x),
      next_level_xp: level >= LEVEL_CAP ? null : xpForLevel(level + 1), level_cap: LEVEL_CAP, actions,
    };
  });
}

// ----------------------------------------------------------------- actions
function qtyList(reg, d) {
  return Object.entries(d || {}).filter(([, q]) => q > 0).map(([id, qty]) => ({ ...itemRef(reg, id), qty }));
}

export function actionRow(reg, a) {
  const outputs = qtyList(reg, a.outputs);
  const icon = (a.iconName && iconUrl(a.iconName)) || (a.primary?.[0] && itemRef(reg, a.primary[0]).icon)
    || outputs[0]?.icon || null;
  return {
    id: a.id, name: a.name, skill: skillName(a.skill), category: a.category || '', level_req: a.levelReq,
    interval_s: a.intervalS, inputs: qtyList(reg, a.inputs), outputs, xp: a.xp, locked: a.locked, icon,
  };
}

/** GET /api/catalog/actions?skill= */
export function listActions(reg, compiledActions, skill = '') {
  const low = String(skill || '').toLowerCase();
  return Object.values(compiledActions).filter((a) => !low || a.skill === low)
    .sort((a, b) => a.levelReq - b.levelReq || a.name.localeCompare(b.name)).map((a) => actionRow(reg, a));
}

/** GET /api/catalog/search?q= */
export function search(reg, player, compiledActions, q, top = 10) {
  const ql = String(q || '').trim().toLowerCase();
  if (!ql) return { items: [], actions: [] };
  const items = listItems(reg, player, { q: ql, limit: top }).items;
  let actions = [];
  if (compiledActions) {
    actions = Object.values(compiledActions).map((a) => [rank(a.name, a.id, ql), a]).filter(([r]) => r !== null)
      .sort((x, y) => x[0] - y[0] || x[1].name.localeCompare(y[1].name)).slice(0, top).map(([, a]) => actionRow(reg, a));
  }
  return { items, actions };
}


