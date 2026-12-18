// XP curve: RuneScape formula; matches the Melvor Idle 2 experience table (83 XP for level 2, 13,034,431 for 99).
export const LEVEL_CAP = 99;

export function xpForLevel(level) {
  let total = 0;
  for (let lvl = 1; lvl < Math.max(1, Math.min(level, LEVEL_CAP)); lvl++) {
    total += Math.floor(lvl + 300 * 2 ** (lvl / 7));
  }
  return Math.floor(total / 4);
}

const XP_TABLE = Array.from({ length: LEVEL_CAP }, (_, i) => xpForLevel(i + 1));

export function levelForXp(xp) {
  let lvl = 1;
  for (let i = 0; i < XP_TABLE.length; i++) {
    if (xp >= XP_TABLE[i]) lvl = i + 1;
    else break;
  }
  return lvl;
}

/** Hours to reach targetLevel from currentXp at xpPerHour, or null. */
export function hoursToLevel(currentXp, targetLevel, xpPerHour) {
  const need = xpForLevel(targetLevel) - currentXp;
  if (need <= 0) return 0;
  return xpPerHour > 0 ? need / xpPerHour : null;
}
