// Player setup: levels, purchases, mastery ranks, gear, bait, compost, plots, astrology, pets.
// Port of the data part of melvor_sim/game/player.py. Stored as JSON (player.json) with the same
// snake_case keys as the Python version, so existing files keep working.
// The bonus side (Python Player.stat_block / bait_bonuses / compost_bonuses) lives in engine/bonuses.js.
import fs from 'node:fs';
import { PLAYER_FILE } from '../paths.js';
import { SKILLS, strip } from './registry.js';

export const PLAYER_FIELDS = {
  levels: () => ({}),              // skill -> level
  mastery_rank: () => ({}),        // skill -> Mastery Guild rank number 1..7
  shop: () => [],                  // owned ShopPurchase ids
  toolbelt: () => ({}),            // skill -> equipped toolbelt item ids
  equipment: () => [],             // worn equipment item ids
  pets: () => [],                  // unlocked pet ids
  astrology_nodes: () => [],       // unlocked AstrologyNode / AstrologyStarNode ids
  plots: () => ({}),               // farming category -> plots owned
  compost: () => ({}),             // farming category -> compost item id ('' = none)
  watering: () => ({}),            // farming category -> watered
  farming_automated: () => ({}),   // farming category -> farmhand automation on
  ranch_animals: () => ({}),       // ranching animal id -> animals kept
  bait: () => ({}),                // 'Fishing' / 'Hunting' -> bait item id
  bonfire: () => '',               // active FiremakingBonfire id
  ranching_happiness: () => 1.0,
  hunting_size: () => 1.0,         // average size multiplier
  custom_bonuses: () => [],        // {stats_type, name, value, skill, item}
  price_overrides: () => ({}),     // item -> {sell, buy}
};

export class Player {
  constructor(data = {}) {
    for (const [k, def] of Object.entries(PLAYER_FIELDS)) {
      this[k] = data[k] !== undefined ? structuredClone(data[k]) : def();
    }
  }

  static default() {
    return new Player({
      levels: Object.fromEntries(SKILLS.map((s) => [s, 1])),
      mastery_rank: Object.fromEntries(SKILLS.map((s) => [s, 1])),
      plots: { Allotments: 1 },
    });
  }

  static load(file = PLAYER_FILE) {
    if (!fs.existsSync(file)) return Player.default();
    return new Player(JSON.parse(fs.readFileSync(file, 'utf8')));
  }

  save(file = PLAYER_FILE) {
    fs.writeFileSync(file, JSON.stringify(this.toJSON(), null, 2), 'utf8');
  }

  toJSON() {
    return Object.fromEntries(Object.keys(PLAYER_FIELDS).map((k) => [k, this[k]]));
  }

  clone() { return new Player(this.toJSON()); }

  level(skill) { return Number(this.levels[skill] ?? 1); }

  owns(purchase) { return this.shop.includes(strip(purchase)); }

  /** Level and shop requirements only (quests/items treated as met). */
  meets(reqs) {
    for (const r of reqs || []) {
      const t = strip(r.Type);
      const d = r.Data || {};
      if (d.IsOr) continue;
      if (t === 'Level') {
        const skill = strip((d.Component || {}).Entity);
        if (SKILLS.includes(skill) && this.level(skill) < Number(d.Level ?? 1)) return false;
      } else if (t === 'ShopPurchase') {
        if (!this.owns(d.ShopPurchase || '')) return false;
      }
    }
    return true;
  }
}
