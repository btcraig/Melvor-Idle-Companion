// Icon URLs for API responses. Delegates to the tracking module's Icons (gamedata/icons/paths.json:
// full res:// path -> file, then index.json: IconName -> file; names collide, so paths win).
//   iconUrl(name)          -> "/icons/<file>" or null (by IconName)
//   iconForPath(resPath)   -> by full game image path, falling back to the name
//   actionIcon(c)          -> icon for a CompiledAction (recipe icon, else main product's icon)
//   itemIcon(reg, itemId)  -> icon URL for an item (handles the "GP" and knowledge pseudo-items)
//   itemRef(reg, itemId)   -> {id, name, icon}
import { icons } from '../tracking/icons.js';

export function iconUrl(name) { return name ? icons.byName(name) : null; }

export function iconForPath(resPath) { return resPath ? icons.byPath(resPath) : null; }

const usable = (url) => (url && !/missing_artwork/i.test(url) ? url : null);

export function actionIcon(c) {
  if (!c) return null;
  return usable(iconForPath(c.iconPath)) || usable(iconForPath(c.iconFallback)) || usable(iconUrl(c.iconName));
}

const PSEUDO_ICONS = { GP: 'res://Assets/Currencies/GoldPieces.svg', AstrologyKnowledge: 'res://Assets/Icons/Astrology.png' };
const PSEUDO_NAMES = { GP: 'Gold Pieces', AstrologyKnowledge: 'Astrology Knowledge' };

export function itemIcon(reg, itemId) {
  const it = reg.items[itemId];
  if (!it) return PSEUDO_ICONS[itemId] ? iconForPath(PSEUDO_ICONS[itemId]) : null;
  return iconForPath(it.raw?.Icon) || iconUrl(it.iconName);
}

export function itemRef(reg, itemId) {
  return { id: itemId, name: reg.items[itemId]?.name ?? PSEUDO_NAMES[itemId] ?? itemId, icon: itemIcon(reg, itemId) };
}
