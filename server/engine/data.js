// Generic game data (items, actions, slot pools, default producers). Port of melvor_sim/data.py.
import { DataError } from '../lib/router.js';

export class GameData {
  constructor({ items, actions, producers = {}, slotPools = {}, note = '', bought = new Set() }) {
    this.items = items;           // id -> Item
    this.actions = actions;       // id -> Action
    this.producers = producers;   // item -> default producing action id
    this.slotPools = slotPools;   // pool -> capacity
    this.note = note;
    this.bought = bought;         // items bought (or taken from the bank), never produced by default
    this._producersOf = null;
  }

  item(id) {
    const it = this.items[id];
    if (!it) throw new DataError(`Unknown item '${id}'`);
    return it;
  }

  action(id) {
    const a = this.actions[id];
    if (!a) throw new DataError(`Unknown action '${id}'`);
    return a;
  }

  skills() { return [...new Set(Object.values(this.actions).map((a) => a.skill))].sort(); }

  /** Every action that outputs the item (in action order). */
  producersOf(itemId) {
    if (!this._producersOf) {
      const m = new Map();
      for (const a of Object.values(this.actions)) {
        for (const k of Object.keys(a.outputs)) {
          if (!m.has(k)) m.set(k, []);
          m.get(k).push(a);
        }
      }
      this._producersOf = m;
    }
    return this._producersOf.get(itemId) || [];
  }

  /** Action used to make itemId: override > data producers map > first matching action.
   *  Items in `bought` are never produced unless overridden. */
  producerOf(itemId, overrides = null) {
    if (this.bought.has(itemId) && !(overrides && itemId in overrides)) return null;
    for (const mapping of [overrides || {}, this.producers]) {
      if (itemId in mapping) return this.action(mapping[itemId]);
    }
    const found = this.producersOf(itemId);
    return found.length ? found[0] : null;
  }

  poolCapacity(pool, overrides = null) {
    if (overrides && pool in overrides) return Math.trunc(overrides[pool]);
    return Math.trunc(this.slotPools[pool] ?? 1);
  }
}
