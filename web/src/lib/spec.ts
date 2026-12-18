// Chain spec helpers shared by Chains and Simulator.
import type { ChainSpec, Choice } from '../api/types';

export function specFromParams(p: URLSearchParams): ChainSpec | null {
  const raw = p.get('spec');
  if (raw) {
    try {
      const s = JSON.parse(raw) as ChainSpec;
      if (s && s.target && ('item' in s.target || 'action' in s.target)) return normalize(s);
    } catch {
      /* fall through */
    }
  }
  const item = p.get('item');
  if (item) return normalize({ target: { item } });
  const action = p.get('action');
  if (action) return normalize({ target: { action } });
  return null;
}

export function normalize(s: ChainSpec): ChainSpec {
  return {
    target: s.target,
    buy: s.buy ?? [],
    producers: s.producers ?? {},
    stock: s.stock ?? [],
    sell_byproducts: s.sell_byproducts ?? true,
  };
}

/** URL query for a spec: short form when there are no choices yet. */
export function specQuery(s: ChainSpec): string {
  const bare = !s.buy?.length && !s.stock?.length && !Object.keys(s.producers ?? {}).length && s.sell_byproducts !== false;
  if (bare) return 'item' in s.target ? `item=${encodeURIComponent(s.target.item)}` : `action=${encodeURIComponent(s.target.action)}`;
  return `spec=${encodeURIComponent(JSON.stringify(s))}`;
}

/** Apply a Choice value ("buy" | "stock" | action id) for one item. */
export function applyChoice(s: ChainSpec, item: string, value: string): ChainSpec {
  const buy = (s.buy ?? []).filter((x) => x !== item);
  const stock = (s.stock ?? []).filter((x) => x !== item);
  const producers = { ...(s.producers ?? {}) };
  delete producers[item];
  if (value === 'buy') buy.push(item);
  else if (value === 'stock') stock.push(item);
  else producers[item] = value;
  return { ...s, buy, stock, producers };
}

/** Apply every choice of a compare variant. */
export function applyChoices(s: ChainSpec, choices: Record<string, string>): ChainSpec {
  let out = s;
  for (const [item, v] of Object.entries(choices)) out = applyChoice(out, item, v);
  return out;
}

/** True when a variant's choices equal what the current Choices show. */
export function variantMatches(choices: Record<string, string>, current: Choice[]): boolean {
  const cur = Object.fromEntries(current.map((c) => [c.item.id, c.current]));
  return Object.entries(choices).every(([k, v]) => !(k in cur) || cur[k] === v);
}

export function targetLabel(s: ChainSpec): string {
  return 'item' in s.target ? s.target.item : s.target.action;
}
