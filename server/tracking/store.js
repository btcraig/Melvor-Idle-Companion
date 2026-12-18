// Tracker state on disk (userdata/, gitignored):
//   last_import.json   {character, save_path, imported_at, save_modified}  (read by core /api/meta)
//   inventory.json     latest bank: {snapshot_at, character, save_path, gold, currencies, items, locked, corrections}
//   snapshots/<at>.json one per import: {at, character, gold, currencies, items}
//   completion.json    progress decoded from the latest save (see completion.js)
import fs from 'node:fs';
import path from 'node:path';

/** ISO time -> file-name-safe stem (Windows forbids ':'). */
export function snapshotStem(at) { return at.replace(/:/g, '-').replace(/\./g, '-'); }

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.snapDir = path.join(dir, 'snapshots');
  }

  file(name) { return path.join(this.dir, name); }

  read(name, def = null) {
    try { return JSON.parse(fs.readFileSync(this.file(name), 'utf8')); } catch { return def; }
  }

  /** Write JSON atomically (temp file + rename), so a crash never leaves half a file. */
  write(name, obj) {
    fs.mkdirSync(path.dirname(this.file(name)), { recursive: true });
    const tmp = `${this.file(name)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, this.file(name));
    return obj;
  }

  lastImport() { return this.read('last_import.json'); }
  saveLastImport(o) { return this.write('last_import.json', o); }

  inventory() { return this.read('inventory.json'); }
  saveInventory(o) { return this.write('inventory.json', o); }

  completion() { return this.read('completion.json'); }
  saveCompletion(o) { return this.write('completion.json', o); }

  addSnapshot(snap) {
    fs.mkdirSync(this.snapDir, { recursive: true });
    return this.write(path.join('snapshots', `${snapshotStem(snap.at)}.json`), snap);
  }

  /** All snapshots, oldest first (full objects; a snapshot is a few tens of KB). */
  snapshots() {
    let files = [];
    try { files = fs.readdirSync(this.snapDir).filter((f) => f.endsWith('.json')); } catch { return []; }
    const out = [];
    for (const f of files) {
      try { out.push(JSON.parse(fs.readFileSync(path.join(this.snapDir, f), 'utf8'))); } catch { /* skip broken */ }
    }
    return out.filter((s) => s && s.at).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }
}
