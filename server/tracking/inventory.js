// Inventory tracking: the bank from the latest import, manual corrections, snapshot history and diffs.
import { HttpError } from '../lib/router.js';
import { display } from '../engine/registry.js';
import { bankQuantities } from './savefile.js';
import { itemRef, itemTags, sellPrice } from './catalog.js';
import { Icons } from './icons.js';

/** The stored inventory record for a decoded save (progress from savefile.readProgress). */
export function inventoryRecord(progress, { at, savePath } = {}) {
  const wallet = progress.wallet || {};
  const items = bankQuantities(progress.bank);
  const locked = new Set(progress.bank?.locked || []);
  for (const t of progress.bank?.tabs || []) for (const s of t.stacks) if (s.locked) locked.add(s.id);
  return {
    snapshot_at: at, character: progress.character, save_path: savePath || null,
    gold: Number(wallet.GoldPieces || 0), currencies: wallet, items,
    locked: [...locked].sort(), corrections: {},
    tabs: (progress.bank?.tabs || []).map((t) => ({ label: t.label, icon: t.icon, items: t.stacks.map((s) => s.id) })),
  };
}

export function snapshotOf(inv) {
  return { at: inv.snapshot_at, character: inv.character, gold: inv.gold, currencies: inv.currencies, items: inv.items };
}

/** Quantities with manual corrections applied. */
export function effectiveItems(inv) {
  const out = { ...(inv?.items || {}) };
  for (const [id, q] of Object.entries(inv?.corrections || {})) {
    if (q > 0) out[id] = q; else delete out[id];
  }
  return out;
}

function value(reg, player, items) {
  let v = 0;
  for (const [id, q] of Object.entries(items)) v += q * sellPrice(reg, player, id);
  return v;
}

export function itemRow(reg, player, inv, id, qty) {
  const price = sellPrice(reg, player, id);
  const row = { ...itemRef(reg, id), qty, sell_price: price, value: qty * price, tags: itemTags(reg.items[id]) };
  if (inv?.locked?.includes(id)) row.locked = true;
  if (inv?.corrections && id in inv.corrections) row.corrected = true;
  return row;
}

/** GET /api/inventory */
export function inventoryView(reg, player, inv, { q = '', tag = '', sort = 'value', dir = 'desc' } = {}) {
  if (!inv) {
    return { snapshot_at: null, gold: 0, currencies: [], total_value: 0, items: [] };
  }
  const icons = new Icons();
  const items = effectiveItems(inv);
  const ql = String(q).trim().toLowerCase();
  let rows = Object.entries(items).filter(([id]) => reg.items[id]).map(([id, qty]) => itemRow(reg, player, inv, id, qty));
  const totalValue = rows.reduce((s, r) => s + r.value, 0);
  if (ql) rows = rows.filter((r) => r.name.toLowerCase().includes(ql) || r.id.toLowerCase().includes(ql));
  if (tag) rows = rows.filter((r) => r.tags.includes(tag));
  const key = { value: (r) => r.value, qty: (r) => r.qty, name: (r) => r.name.toLowerCase() }[sort] || ((r) => r.value);
  const sign = dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sign || a.name.localeCompare(b.name);
  });
  const currencies = Object.entries(inv.currencies || {}).map(([id, qty]) => {
    const c = reg.objects.Currency?.[id];
    return { id, name: display(c?.DisplayName) || id, icon: icons.forObject(c), qty };
  });
  return { snapshot_at: inv.snapshot_at, gold: inv.gold, currencies, total_value: totalValue, items: rows };
}

/** PUT /api/inventory/items/:id {qty}: a manual correction kept until the next import. Returns the new record. */
export function correct(reg, inv, id, qty) {
  if (!reg.items[id]) throw new HttpError(400, `unknown item ${id}`);
  const n = Number(qty);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) throw new HttpError(400, 'qty must be a whole number >= 0');
  const next = inv ? structuredClone(inv) : {
    snapshot_at: null, character: null, save_path: null, gold: 0, currencies: {}, items: {}, locked: [], corrections: {},
  };
  next.corrections ??= {};
  if ((next.items[id] || 0) === n) delete next.corrections[id];
  else next.corrections[id] = n;
  return next;
}

/** GET /api/inventory/history */
export function history(reg, player, snapshots) {
  return snapshots.map((s) => ({
    at: s.at, gold: s.gold, total_value: value(reg, player, s.items || {}),
    item_count: Object.keys(s.items || {}).length, character: s.character,
  }));
}

/** GET /api/inventory/diff?from=&to= (defaults: previous vs latest snapshot). */
export function diff(reg, player, snapshots, from, to) {
  if (!snapshots.length) throw new HttpError(400, 'no snapshots yet: import a save first');
  const find = (at) => {
    const s = snapshots.find((x) => x.at === at);
    if (!s) throw new HttpError(400, `no snapshot at ${at}`);
    return s;
  };
  const b = to ? find(to) : snapshots[snapshots.length - 1];
  const bi = snapshots.indexOf(b);
  const a = from ? find(from) : snapshots[Math.max(0, bi - 1)];
  const ai = a.items || {};
  const bitems = b.items || {};
  const ids = new Set([...Object.keys(ai), ...Object.keys(bitems)]);
  const items = [];
  for (const id of ids) {
    const before = ai[id] || 0;
    const after = bitems[id] || 0;
    if (before === after) continue;
    const price = sellPrice(reg, player, id);
    items.push({ ...itemRef(reg, id), before, after, delta: after - before, value_delta: (after - before) * price });
  }
  items.sort((x, y) => Math.abs(y.value_delta) - Math.abs(x.value_delta) || Math.abs(y.delta) - Math.abs(x.delta));
  return {
    from: a.at, to: b.at, gold_delta: (b.gold || 0) - (a.gold || 0),
    value_delta: value(reg, player, bitems) - value(reg, player, ai), items,
  };
}
