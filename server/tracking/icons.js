// Icon URLs for game objects: /icons/<file>, from gamedata/icons/index.json (IconName -> file) and paths.json
// (res:// path -> file), both written by tracking/extract.js. Reloaded when the files change (re-extract).
import fs from 'node:fs';
import path from 'node:path';
import { ICONS_DIR } from '../paths.js';

const cache = new Map();   // dir -> {mtime, index, paths}

function load(dir) {
  const file = path.join(dir, 'index.json');
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { /* not extracted */ }
  const hit = cache.get(dir);
  if (hit && hit.mtime === mtime) return hit;
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return {}; } };
  const entry = { mtime, index: mtime ? read('index.json') : {}, paths: mtime ? read('paths.json') : {} };
  cache.set(dir, entry);
  return entry;
}

const url = (file) => (file ? `/icons/${encodeURIComponent(file)}` : null);

export class Icons {
  constructor(dir = ICONS_DIR) { this.dir = dir; }
  get data() { return load(this.dir); }

  /** URL for an IconName (file name of the game's Icon path without extension), or null. */
  byName(name) { return name ? url(this.data.index[name]) : null; }

  /** URL for a res:// image path, or null. */
  byPath(resPath) {
    if (!resPath) return null;
    const d = this.data;
    const p = resPath.startsWith('res://') ? resPath : `res://${resPath}`;
    if (d.paths[p]) return url(d.paths[p]);
    return this.byName(p.split('/').pop().replace(/\.[^.]+$/, ''));
  }

  /** URL for a game object with an Icon / Sprite / Media field (items, pets, enemies, shop purchases...). */
  forObject(o) {
    if (!o) return null;
    return this.byPath(o.Icon || o.Sprite || o.Media || null);
  }

  /** URL for an item id via the registry. */
  item(reg, id) {
    const it = reg.items[id];
    return it ? this.byPath(it.raw?.Icon) : null;
  }

  /** URL for a skill id (Assets/Icons/<Skill>.png). */
  skill(id) { return this.byName(id); }
}

export const icons = new Icons();
