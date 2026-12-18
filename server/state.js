// Shared application state: game registry, player setup, compiled game, settings, caches.
//
// One AppState lives for the life of the server. Node runs handlers on one thread, but handlers are
// async, so:
//   - read the player with state.player() (a copy); change it only with state.updatePlayer(...);
//   - await state.compiled() and state.memo(...) are cached per revision (bumped on every player or
//     game-data change). Treat what they return as read-only; build your own analyzers per request.
import fs from 'node:fs';
import path from 'node:path';
import { GAMEDATA_DIR, PLAYER_FILE, SETTINGS_FILE, USERDATA_DIR, DEFAULT_GAME_DIR } from './paths.js';
import { Registry } from './engine/registry.js';
import { Player } from './engine/player.js';

export class AppState {
  constructor({ gamedataDir = GAMEDATA_DIR, playerFile = PLAYER_FILE, userdataDir = USERDATA_DIR,
    settingsFile = SETTINGS_FILE } = {}) {
    this.gamedataDir = gamedataDir;
    this.gamedataFile = path.join(gamedataDir, 'MelvorBase.json');
    this.playerFile = playerFile;
    this.userdataDir = userdataDir;
    fs.mkdirSync(userdataDir, { recursive: true });
    this.settingsFile = settingsFile;
    this.revision = 0;
    this._reg = null;
    this._player = Player.load(playerFile);
    this._compiled = null;
    this._compiledRev = -1;
    this._memo = new Map();
    this._memoRev = -1;
    this.settings = this._loadSettings();
  }

  // ------------------------------------------------------------ settings
  _loadSettings() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch { /* first run */ }
    return { game_dir: DEFAULT_GAME_DIR, theme: 'system', ...s };   // theme: 'system' | 'light' | 'dark'
  }

  saveSettings(changes) {
    Object.assign(this.settings, changes);
    fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 2), 'utf8');
    return { ...this.settings };
  }

  // ------------------------------------------------------------ game data
  hasGameData() { return fs.existsSync(this.gamedataFile); }

  /** @returns {Registry} */
  registry() {
    if (!this._reg) this._reg = new Registry(this.gamedataFile);
    return this._reg;
  }

  /** Call after re-extracting game data. */
  reloadRegistry() {
    this._reg = null;
    this.revision++;
  }

  // --------------------------------------------------------------- player
  /** @returns {Player} a copy of the current player setup */
  player() { return this._player.clone(); }

  /** Replace the player, or apply change(copy) (may mutate the copy or return a new Player).
   *  Saves player.json and invalidates every cache. Returns a copy of the new player. */
  updatePlayer(change) {
    let next;
    if (change instanceof Player) next = change;
    else {
      const cur = this.player();
      next = change(cur) || cur;
    }
    this._player = next;
    next.save(this.playerFile);
    this.revision++;
    return this.player();
  }

  // -------------------------------------------------------------- caches
  /** The game compiled for the current player (engine/compile.js compileGame), cached per revision. */
  async compiled() {
    if (!this._compiled || this._compiledRev !== this.revision) {
      const { compileGame } = await import('./engine/compile.js');
      this._compiled = compileGame(this.registry(), this._player);
      this._compiledRev = this.revision;
    }
    return this._compiled;
  }

  /** Cache (await fn()) under key until the player or game data changes. */
  async memo(key, fn) {
    if (this._memoRev !== this.revision) {
      this._memo.clear();
      this._memoRev = this.revision;
    }
    if (!this._memo.has(key)) {
      const rev = this.revision;
      const p = Promise.resolve().then(fn);
      this._memo.set(key, p);
      p.catch(() => { if (this._memoRev === rev) this._memo.delete(key); });
    }
    return this._memo.get(key);
  }
}
