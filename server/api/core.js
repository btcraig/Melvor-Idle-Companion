// Core API: health, meta, player setup, settings, game-data extraction.
import fs from 'node:fs';
import { HttpError } from '../lib/router.js';
import { Player, PLAYER_FIELDS } from '../engine/player.js';
import { SKILLS, COMBAT_SKILLS } from '../engine/registry.js';
import { LEVEL_CAP } from '../engine/xp.js';

export default function register(router) {
  router.get('/api/health', () => ({ ok: true }));

  router.get('/api/meta', (req) => {
    const s = req.state;
    let gameData = null;
    if (s.hasGameData()) {
      const st = fs.statSync(s.gamedataFile);
      const reg = s.registry();
      gameData = {
        extracted_at: st.mtime.toISOString(),
        items: Object.keys(reg.items).length,
        shop_purchases: Object.keys(reg.shop).length,
      };
    }
    let lastImport = null;
    try { lastImport = JSON.parse(fs.readFileSync(`${s.userdataDir}/last_import.json`, 'utf8')); } catch { /* none */ }
    return {
      app: 'Melvor Idle 2 Companion',
      skills: SKILLS, combat_skills: COMBAT_SKILLS, level_cap: LEVEL_CAP,
      game_data: gameData, game_dir: s.settings.game_dir,
      last_import: lastImport, revision: s.revision,
    };
  });

  router.get('/api/player', (req) => req.state.player().toJSON());

  // Partial update: only known Player fields are taken; each replaces the stored value.
  router.put('/api/player', async (req) => {
    const body = await req.json();
    const unknown = Object.keys(body).filter((k) => !(k in PLAYER_FIELDS));
    if (unknown.length) throw new HttpError(400, `unknown player fields: ${unknown.join(', ')}`);
    return req.state.updatePlayer((p) => new Player({ ...p.toJSON(), ...body })).toJSON();
  });

  router.get('/api/settings', (req) => ({ ...req.state.settings }));

  router.put('/api/settings', async (req) => {
    const body = await req.json();
    const allowed = ['theme', 'game_dir', 'accent', 'density'];
    const bad = Object.keys(body).filter((k) => !allowed.includes(k));
    if (bad.length) throw new HttpError(400, `unknown settings: ${bad.join(', ')}`);
    if (body.theme && !['system', 'light', 'dark'].includes(body.theme)) throw new HttpError(400, 'theme must be system, light or dark');
    return req.state.saveSettings(body);
  });

  // Re-extract game data (MelvorBase.json, en_GB.po, icons) from the install. Body: {game_dir?}
  router.post('/api/extract', async (req) => {
    const body = await req.json();
    const gameDir = body.game_dir || req.state.settings.game_dir;
    const { extractAll } = await import('../tracking/extract.js');
    const result = await extractAll(gameDir, req.state.gamedataDir);
    if (body.game_dir) req.state.saveSettings({ game_dir: body.game_dir });
    req.state.reloadRegistry();
    return result;
  });
}
