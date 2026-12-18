// Filesystem locations shared by the server modules.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');   // project folder
export const GAMEDATA_DIR = process.env.MELVOR_GAMEDATA || path.join(ROOT, 'gamedata');  // extracted game files
export const ICONS_DIR = path.join(GAMEDATA_DIR, 'icons');                               // extracted item/skill icons
export const USERDATA_DIR = process.env.MELVOR_USERDATA || path.join(ROOT, 'userdata');  // tracker state (gitignored)
export const PLAYER_FILE = process.env.MELVOR_PLAYER || path.join(ROOT, 'player.json');  // player setup
export const SETTINGS_FILE = path.join(USERDATA_DIR, 'settings.json');
export const WEB_DIST = path.join(ROOT, 'web', 'dist');                                   // built frontend
export const DEFAULT_GAME_DIR = 'G:\\SteamLibrary\\steamapps\\common\\Melvor Idle 2';
