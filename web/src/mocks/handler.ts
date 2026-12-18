// Mock API used only when VITE_MOCK=1 (npm run dev:mock). Shapes follow docs/API.md exactly.
import type * as T from '../api/types';
import { ApiError } from '../api/client';
import { ITEMS, MockError, actionIndex, mockChain, mockCompare, mockRank, ref } from './chain';

const SKILLS = [
  'Woodcutting', 'Mining', 'Fishing', 'Farming', 'Thieving', 'Ranching', 'Hunting', 'Agility', 'Astrology',
  'Smithing', 'Crafting', 'Fletching', 'Runecrafting', 'Beastcrafting', 'Cooking', 'Herblore', 'Firemaking',
];
const ARTISAN = ['Smithing', 'Crafting', 'Fletching', 'Runecrafting', 'Beastcrafting', 'Cooking', 'Herblore', 'Firemaking'];

function xpForLevel(level: number) {
  let total = 0;
  for (let l = 1; l < Math.max(1, Math.min(level, 99)); l++) total += Math.floor(l + 300 * 2 ** (l / 7));
  return Math.floor(total / 4);
}

// deterministic PRNG
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}
function normal(r: () => number) {
  const u = Math.max(1e-9, r());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

let player: T.Player = {
  levels: {
    Woodcutting: 68, Mining: 69, Fishing: 69, Farming: 51, Thieving: 66, Ranching: 62, Hunting: 70, Agility: 61,
    Astrology: 90, Smithing: 60, Crafting: 55, Fletching: 57, Runecrafting: 54, Beastcrafting: 54, Cooking: 64,
    Herblore: 52, Firemaking: 55,
  },
  mastery_rank: Object.fromEntries(SKILLS.map((s, i) => [s, (i % 3) + 1])),
  shop: ['AdamantAxeHead', 'BaitScattering', 'BankSpaceFishing1'],
  toolbelt: { Woodcutting: ['AdamantAxe'] },
  equipment: ['SteelHelmet'],
  pets: ['Beavy'],
  astrology_nodes: [],
  plots: { Allotments: 4, Herbs: 2, Trees: 1 },
  compost: { Allotments: 'Compost' },
  watering: { Allotments: true },
  farming_automated: {},
  ranch_animals: { Chicken: 3 },
  bait: { Fishing: 'Worms' },
  bonfire: '',
  ranching_happiness: 1,
  hunting_size: 1,
  custom_bonuses: [],
  price_overrides: {},
};
let settings: T.Settings = {
  theme: (localStorage.getItem('mc-theme') as T.ThemeSetting) || 'system',
  game_dir: 'G:\\SteamLibrary\\steamapps\\common\\Melvor Idle 2',
};
let lastImport: T.LastImport | null = {
  character: 'Gnome',
  save_path: 'C:\\Users\\me\\AppData\\Roaming\\Games By Malcs\\Melvor Idle 2\\steam\\1\\saves\\slot1.sav',
  imported_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
  save_modified: new Date(Date.now() - 4 * 3600_000).toISOString(),
};

const TAGS = ['Ores', 'Bars', 'Gems', 'Ammo', 'Logs', 'Fish', 'Food', 'Herbs', 'Armour', 'Misc'];
const tagFor = (id: string): string[] => {
  if (/Ore|Coal/.test(id)) return ['Ores'];
  if (/Bar$/.test(id)) return ['Bars'];
  if (/Emerald|Ruby|Sapphire/.test(id) && !/Bolts/.test(id)) return ['Gems'];
  if (/Bolts|Feathers/.test(id)) return ['Ammo'];
  if (/Plate/.test(id)) return ['Armour'];
  return ['Misc'];
};
const EXTRA_ITEMS: [string, string, number, string][] = [
  ['OakLogs', 'Oak Logs', 6, 'Logs'], ['WillowLogs', 'Willow Logs', 12, 'Logs'], ['MapleLogs', 'Maple Logs', 25, 'Logs'],
  ['RawShrimp', 'Raw Shrimp', 2, 'Fish'], ['RawTrout', 'Raw Trout', 9, 'Fish'], ['Shrimp', 'Shrimp', 4, 'Food'],
  ['Trout', 'Trout', 16, 'Food'], ['Guam', 'Guam Leaf', 8, 'Herbs'], ['Marrentill', 'Marrentill', 14, 'Herbs'],
  ['BirdNest', 'Bird Nest', 50, 'Misc'], ['SteelHelmet', 'Steel Helmet', 220, 'Armour'],
];
const catalog: T.CatalogItem[] = [
  ...Object.entries(ITEMS).map(([id, d]) => ({
    id, name: d.name, icon: null, sell_price: d.sell, buy_price: d.buy, tags: tagFor(id), category: tagFor(id)[0],
  })),
  ...EXTRA_ITEMS.map(([id, name, sell, tag]) => ({
    id, name, icon: null, sell_price: sell, buy_price: null, tags: [tag], category: tag,
  })),
];
const byId = Object.fromEntries(catalog.map((i) => [i.id, i]));

const bank: Record<string, number> = {
  EmeraldBolts: 1240, HeadlessBolts: 3500, IronBar: 420, IronsteelBar: 75, IronOre: 2210, Coal: 5100, Emerald: 34,
  UncutEmerald: 61, Sapphire: 12, Feathers: 18000, SteelBar: 140, OakLogs: 860, WillowLogs: 1320, MapleLogs: 95,
  RawShrimp: 400, Trout: 210, Guam: 77, BirdNest: 9, SteelHelmet: 1, SteelPlatebody: 2,
};
const edited = new Set<string>();

function invItems(): T.InventoryItem[] {
  return Object.entries(bank).map(([id, qty]) => {
    const c = byId[id];
    return { id, name: c.name, icon: null, qty, sell_price: c.sell_price, value: qty * c.sell_price, tags: c.tags, edited: edited.has(id) || undefined };
  });
}
const bankValue = () => invItems().reduce((a, b) => a + b.value, 0);

const history: T.HistoryPoint[] = Array.from({ length: 9 }, (_, i) => {
  const t = Date.now() - (8 - i) * 86400_000 * 1.3;
  const v = 120_000 + i * 11_000 + Math.round(Math.sin(i) * 9000);
  return { at: new Date(t).toISOString(), gold: 40_000 + i * 6500, total_value: v, item_count: 140 + i * 3, character: 'Gnome' };
});

function actionsFor(skill: string): T.CatalogAction[] {
  const out: T.CatalogAction[] = [];
  for (const [id, { item, recipe }] of Object.entries(actionIndex)) {
    if (recipe.skill !== skill) continue;
    out.push({
      id, name: recipe.name, skill, category: 'Default', level_req: 10 + (out.length * 7) % 60, interval_s: recipe.seconds,
      inputs: recipe.inputs.map(([i, q]) => ({ ...ref(i), qty: q })), outputs: [{ ...ref(item), qty: recipe.out }],
      xp: recipe.xp, locked: !!recipe.locked, icon: null,
    });
  }
  if (!out.length) {
    for (let i = 0; i < 6; i++) {
      const it = EXTRA_ITEMS[(i + skill.length) % EXTRA_ITEMS.length];
      out.push({
        id: `${skill.toLowerCase()}:Action${i + 1}`, name: `${skill} action ${i + 1}`, skill, category: 'Default',
        level_req: 1 + i * 15, interval_s: 2 + i * 0.5, inputs: [], outputs: [{ id: it[0], name: it[1], icon: null, qty: 1 }],
        xp: 10 + i * 12, locked: (player.levels[skill] ?? 1) < 1 + i * 15, icon: null,
      });
    }
  }
  return out;
}

function stat(mean: number, std: number, runs: number, seed: number): T.Stat {
  const r = rng(seed);
  const xs = Array.from({ length: runs }, () => Math.max(0, mean + std * normal(r))).sort((a, b) => a - b);
  const q = (p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))];
  const lo = xs[0], hi = xs[xs.length - 1];
  const nb = 24;
  const w = (hi - lo) / nb || 1;
  const bins = Array.from({ length: nb + 1 }, (_, i) => lo + i * w);
  const counts = new Array(nb).fill(0);
  for (const x of xs) counts[Math.min(nb - 1, Math.floor((x - lo) / w))]++;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
  return { mean: m, std: sd, min: lo, p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95), max: hi, histogram: { bins, counts } };
}

const COMPLETION: T.CompletionCategory[] = [
  { id: 'skills', name: 'Skills', done: 1012, total: 1683, pct: 60.1 },
  { id: 'items', name: 'Items found', done: 412, total: 905, pct: 45.5 },
  { id: 'mastery', name: 'Mastery Guild', done: 36, total: 119, pct: 30.3 },
  { id: 'pets', name: 'Pets', done: 4, total: 31, pct: 12.9 },
  { id: 'enemies', name: 'Enemies killed', done: 58, total: 140, pct: 41.4 },
  { id: 'quests', name: 'Quests', done: 9, total: 24, pct: 37.5 },
];
function completionEntries(cat: string): T.CompletionEntry[] {
  if (cat === 'skills')
    return SKILLS.map((s) => ({ id: s, name: s, icon: null, done: player.levels[s] >= 99, progress: player.levels[s] / 99, detail: `Level ${player.levels[s]} / 99`, group: ARTISAN.includes(s) ? 'Artisan' : 'Gathering' }));
  if (cat === 'items')
    return catalog.map((c) => ({ id: c.id, name: c.name, icon: null, done: c.id in bank, group: c.tags[0] }));
  if (cat === 'mastery')
    return SKILLS.flatMap((s) => Array.from({ length: 7 }, (_, i) => ({ id: `${s}${i + 1}`, name: `${s} rank ${i + 1}`, icon: null, done: i < (player.mastery_rank[s] ?? 1), group: s })));
  const n = COMPLETION.find((c) => c.id === cat);
  if (!n) throw new MockError(`unknown completion category ${cat}`);
  return Array.from({ length: Math.min(n.total, 40) }, (_, i) => ({ id: `${cat}${i}`, name: `${n.name.replace(/s$/, '')} ${i + 1}`, icon: null, done: i < n.done * (40 / n.total), group: ['Forest', 'Desert', 'Caves', 'Coast'][i % 4] }));
}

function skillsList(): T.CatalogSkill[] {
  return SKILLS.map((s) => {
    const level = player.levels[s] ?? 1;
    const base = xpForLevel(level);
    const next = xpForLevel(level + 1);
    return {
      id: s, name: s, icon: null, kind: ARTISAN.includes(s) ? 'artisan' : 'gathering', level,
      xp: Math.round(base + (next - base) * ((s.length * 13) % 100) / 100), next_level_xp: next, level_cap: 99,
      actions: actionsFor(s).length,
    };
  });
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function mockRequest(method: string, fullPath: string, body?: unknown): Promise<unknown> {
  await delay(120 + Math.random() * 200);
  const url = new URL(fullPath, 'http://mock');
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);
  const b = (body ?? {}) as Record<string, unknown>;
  try {
    return route(method, p, q, b);
  } catch (e) {
    if (e instanceof MockError) throw new ApiError(e.status, e.message);
    throw e;
  }
}

function route(method: string, p: string, q: Record<string, string>, b: Record<string, unknown>): unknown {
  const m = (re: RegExp) => p.match(re);
  let mm: RegExpMatchArray | null;
  const key = `${method} ${p}`;
  switch (key) {
    case 'GET /api/health': return { ok: true };
    case 'GET /api/meta':
      return {
        app: 'Melvor Idle 2 Companion (mock)', skills: SKILLS, combat_skills: ['Attack', 'Strength', 'Defence', 'Ranged', 'Magic', 'Hitpoints', 'Prayer', 'Slayer'],
        level_cap: 99, game_data: { extracted_at: new Date(Date.now() - 86400_000).toISOString(), items: 905, shop_purchases: 212 },
        game_dir: settings.game_dir, last_import: lastImport, revision: 3,
      } satisfies T.Meta;
    case 'GET /api/player': return player;
    case 'PUT /api/player': player = { ...player, ...(b as Partial<T.Player>) }; return player;
    case 'GET /api/settings': return settings;
    case 'PUT /api/settings': settings = { ...settings, ...(b as Partial<T.Settings>) }; return settings;
    case 'POST /api/extract': return { files: ['MelvorBase.json', 'en_GB.po'], icons: 1834, game_version: '0.2.1' };
    case 'GET /api/catalog/skills': return skillsList();
    case 'GET /api/catalog/items': {
      let items = catalog;
      if (q.q) items = items.filter((i) => i.name.toLowerCase().includes(q.q.toLowerCase()));
      if (q.tag) items = items.filter((i) => i.tags.includes(q.tag));
      const off = Number(q.offset ?? 0), lim = Number(q.limit ?? 50);
      return { total: items.length, items: items.slice(off, off + lim) } satisfies T.ItemPage;
    }
    case 'GET /api/catalog/actions': return actionsFor(q.skill ?? 'Fletching');
    case 'GET /api/catalog/search': {
      const s = (q.q ?? '').toLowerCase();
      const items = catalog.filter((i) => i.name.toLowerCase().includes(s)).slice(0, 10);
      const actions = SKILLS.flatMap(actionsFor).filter((a) => a.name.toLowerCase().includes(s)).slice(0, 10);
      return { items, actions } satisfies T.SearchResult;
    }
    case 'GET /api/saves':
      return [
        { path: lastImport!.save_path, character: 'Gnome', modified: new Date(Date.now() - 4 * 3600_000).toISOString(), size: 1_843_221 },
        { path: lastImport!.save_path.replace('slot1', 'slot2'), character: 'Ironman Gnome', modified: new Date(Date.now() - 9 * 86400_000).toISOString(), size: 612_004 },
      ] satisfies T.SaveFile[];
    case 'POST /api/import':
    case 'POST /api/import/upload': {
      lastImport = { character: 'Gnome', save_path: (b.path as string) ?? 'upload.sav', imported_at: new Date().toISOString() };
      history.push({ at: lastImport.imported_at, gold: 102_000, total_value: bankValue(), item_count: Object.keys(bank).length, character: 'Gnome' });
      return {
        ...lastImport, notes: ['Hunting bait kept from current setup', 'Unknown item id "MelvorBase:TestItem" skipped'],
        summary: { levels: player.levels, gold: 102_000, bank_items: Object.keys(bank).length, bank_value: bankValue(), pets: 4, completion_pct: 41.2 },
      } satisfies T.ImportResult;
    }
    case 'GET /api/inventory': {
      let items = invItems();
      if (q.q) items = items.filter((i) => i.name.toLowerCase().includes(q.q.toLowerCase()));
      if (q.tag) items = items.filter((i) => i.tags.includes(q.tag));
      const sort = (q.sort ?? 'value') as 'value' | 'qty' | 'name';
      const dir = q.dir === 'asc' ? 1 : -1;
      items.sort((a, c) => (sort === 'name' ? a.name.localeCompare(c.name) : a[sort] - c[sort]) * dir);
      return {
        snapshot_at: lastImport?.imported_at ?? null, gold: 102_000,
        currencies: [{ id: 'SlayerCoins', name: 'Slayer Coins', icon: null, qty: 4210 }, { id: 'Marks', name: 'Agility Marks', icon: null, qty: 87 }],
        total_value: bankValue(), items,
      } satisfies T.Inventory;
    }
    case 'GET /api/inventory/history': return history;
    case 'GET /api/inventory/diff': {
      const from = q.from ?? history[history.length - 2]?.at ?? null;
      const to = q.to ?? history[history.length - 1]?.at ?? null;
      const fi = history.findIndex((h) => h.at === from), ti = history.findIndex((h) => h.at === to);
      const r = rng(fi * 31 + ti * 7 + 3);
      const items = invItems().slice(0, 12).map((i) => {
        const delta = Math.round((r() - 0.35) * i.qty * 0.4);
        return { id: i.id, name: i.name, icon: null, before: i.qty - delta, after: i.qty, delta, value_delta: delta * i.sell_price };
      }).filter((d) => d.delta !== 0).sort((a, c) => Math.abs(c.value_delta) - Math.abs(a.value_delta));
      const H = (i: number) => history[i] ?? history[history.length - 1];
      return {
        from, to, gold_delta: H(ti).gold - H(fi).gold, value_delta: H(ti).total_value - H(fi).total_value, items,
      } satisfies T.InventoryDiff;
    }
    case 'GET /api/completion':
      return { overall_pct: 41.2, updated_at: lastImport?.imported_at ?? null, categories: COMPLETION } satisfies T.CompletionSummary;
    case 'POST /api/chain': return mockChain(b as unknown as T.ChainSpec);
    case 'POST /api/chain/compare': return mockCompare(b as unknown as T.CompareRequest);
    case 'GET /api/rank': return mockRank(q.skill || undefined, q.include_locked === '1', Number(q.top ?? 30));
    case 'GET /api/upgrades':
      return [
        { id: 'RuneAxeHead', name: 'Rune Axe Head', skill: 'Woodcutting', cost: 450_000, gain_per_hour: 3_100, payback_hours: 145.2, available: true },
        { id: 'FarmingPlotAllotments5', name: 'Allotment plot #5', skill: 'Farming', cost: 50_000, gain_per_hour: 1_400, payback_hours: 35.7, available: true },
        { id: 'AdamantPickaxeHead', name: 'Adamant Pickaxe Head', skill: 'Mining', cost: 120_000, gain_per_hour: 2_250, payback_hours: 53.3, available: true },
        { id: 'DragonFishingRod', name: 'Dragon Fishing Rod', skill: 'Fishing', cost: 2_000_000, gain_per_hour: 4_800, payback_hours: 416.7, available: false },
        { id: 'AutoBury', name: 'Auto Bury', skill: 'Prayer', cost: 1_000_000, gain_per_hour: 0, payback_hours: null, available: true },
      ].filter((u) => (!q.skill || u.skill === q.skill) && (q.all === '1' || u.available)) satisfies T.UpgradeRow[];
    case 'POST /api/simulate/activity': {
      const req = b as unknown as T.ActivitySimRequest;
      const hit = actionIndex[req.action_id];
      const runs = Math.min(req.runs ?? 500, 5000), hours = req.hours ?? 8, seed = req.seed ?? 42;
      const secs = hit?.recipe.seconds ?? 3;
      const n = (3600 / secs) * hours;
      const outItem = hit ? hit.item : 'OakLogs';
      const sell = byId[outItem]?.sell_price ?? 5;
      const outQty = hit?.recipe.out ?? 1;
      return {
        action_id: req.action_id, hours, runs,
        actions: stat(n, Math.sqrt(n) * 0.6, runs, seed),
        gold: stat(n * outQty * sell * 0.97, Math.sqrt(n) * sell * 4, runs, seed + 1),
        xp: { [hit?.recipe.skill ?? 'Woodcutting']: stat(n * (hit?.recipe.xp ?? 20), Math.sqrt(n) * 30, runs, seed + 2) },
        outputs: [
          { ...ref(outItem), name: byId[outItem]?.name ?? outItem, stat: stat(n * outQty, Math.sqrt(n * outQty), runs, seed + 3), p_at_least_one: 1 },
          { id: 'BirdNest', name: 'Bird Nest', icon: null, stat: stat(hours * 1.6, Math.sqrt(hours * 1.6), runs, seed + 4), p_at_least_one: 1 - Math.exp(-hours * 1.6) },
          { id: 'Sapphire', name: 'Sapphire', icon: null, stat: stat(hours * 0.08, 0.3, runs, seed + 5), p_at_least_one: 1 - Math.exp(-hours * 0.08) },
        ],
        time_ms: 312,
      } satisfies T.ActivitySimResult;
    }
    case 'POST /api/simulate/chain': {
      const req = b as unknown as T.ChainSimRequest;
      const c = mockChain(req);
      const runs = Math.min(req.runs ?? 500, 5000), hours = req.hours ?? 8, seed = req.seed ?? 42;
      const g = c.summary.gold_per_hour;
      const gold = stat(g * hours, Math.abs(g) * Math.sqrt(hours) * 0.08, runs, seed);
      const gph = stat(g, Math.abs(g) * 0.08 / Math.sqrt(hours), runs, seed + 1);
      return {
        hours, runs, gold, gold_per_hour: gph,
        xp: Object.fromEntries(Object.entries(c.summary.xp_per_hour).map(([s, v], i) => [s, stat(v * hours, v * Math.sqrt(hours) * 0.05, runs, seed + 10 + i)])),
        outputs: [{ ...c.target, stat: stat(c.summary.units_per_hour * hours, Math.sqrt(c.summary.units_per_hour * hours), runs, seed + 3), p_at_least_one: 1 } as T.SimOutput],
        inputs_used: c.bought.map((x, i) => ({ id: x.id, name: x.name, icon: x.icon, stat: stat(x.qty_per_hour * hours, Math.sqrt(x.qty_per_hour * hours), runs, seed + 20 + i), p_at_least_one: 1 })),
        time_ms: 845,
      } satisfies T.ChainSimResult;
    }
  }
  if (method === 'GET' && (mm = m(/^\/api\/catalog\/items\/([^/]+)$/))) {
    const id = decodeURIComponent(mm[1]);
    const c = byId[id];
    if (!c) throw new MockError(`unknown item ${id}`);
    const def = ITEMS[id];
    const sources: T.ItemSource[] = [];
    for (const r of def?.recipes ?? []) sources.push({ kind: 'action', id: r.id, name: r.name, skill: r.skill, qty: r.out });
    if (c.buy_price != null) sources.push({ kind: 'shop', id: `shop:${id}`, name: 'General Store', qty: 1 });
    if (id === 'Sapphire') sources.push({ kind: 'drop', id: 'woodcutting:Oak', name: 'Oak Tree (gem drop)', skill: 'Woodcutting', chance: 0.002 });
    const uses: T.ItemUse[] = [];
    for (const [aid, { recipe }] of Object.entries(actionIndex))
      for (const [inp, qty] of recipe.inputs) if (inp === id) uses.push({ kind: 'action', id: aid, name: recipe.name, skill: recipe.skill, qty });
    return {
      ...c, description: `${c.name}. A mock description for the item detail drawer.`, sources, uses,
      owned: bank[id] ?? 0, found: id in bank,
      ...(c.tags.includes('Armour') ? { equipment: { Slot: 'Body', 'Melee Defence': 32, 'Ranged Defence': 28 } } : {}),
    } satisfies T.ItemDetail;
  }
  if (method === 'PUT' && (mm = m(/^\/api\/inventory\/items\/([^/]+)$/))) {
    const id = decodeURIComponent(mm[1]);
    if (!byId[id]) throw new MockError(`unknown item ${id}`);
    bank[id] = Number(b.qty);
    edited.add(id);
    return invItems().find((i) => i.id === id);
  }
  if (method === 'GET' && (mm = m(/^\/api\/completion\/([^/]+)$/))) {
    const id = decodeURIComponent(mm[1]);
    const cat = COMPLETION.find((c) => c.id === id);
    if (!cat) throw new MockError(`unknown completion category ${id}`);
    let entries = completionEntries(id);
    const all = entries;
    if (q.status === 'done') entries = entries.filter((e) => e.done);
    if (q.status === 'missing') entries = entries.filter((e) => !e.done);
    if (q.q) entries = entries.filter((e) => e.name.toLowerCase().includes(q.q.toLowerCase()));
    if (q.skill) entries = entries.filter((e) => e.group === q.skill);
    return { id, name: cat.name, done: all.filter((e) => e.done).length, total: all.length, entries } satisfies T.CompletionDetail;
  }
  if (method === 'GET' && (mm = m(/^\/api\/skills\/([^/]+)\/report$/))) {
    const skill = decodeURIComponent(mm[1]);
    if (!SKILLS.includes(skill)) throw new MockError(`unknown skill ${skill}`);
    const lvl = player.levels[skill] ?? 1;
    const target = Number(q.target ?? Math.min(99, lvl + 1));
    const xp = xpForLevel(lvl);
    const rows: T.SkillReportRow[] = actionsFor(skill).map((a) => {
      const xph = (a.xp * 3600) / a.interval_s;
      const out = a.outputs[0];
      const raw = (3600 / a.interval_s) * out.qty * (byId[out.id]?.sell_price ?? 5);
      let chain: number | null = null, bott: string | null = null;
      try {
        const c = mockChain({ target: { action: a.id } });
        chain = c.summary.gold_per_hour;
        bott = c.summary.bottleneck;
      } catch { /* not a chain */ }
      const need = xpForLevel(target) - xp;
      return {
        action_id: a.id, name: a.name, icon: null, level_req: a.level_req, locked: a.locked, interval_s: a.interval_s,
        xp_per_hour: xph, gold_per_hour_raw: raw, chain_gold_per_hour: chain, chain_bottleneck: bott,
        hours_to_target: a.locked ? null : Math.max(0, need / xph), outputs_per_hour: [{ ...out, qty: (3600 / a.interval_s) * out.qty }],
      };
    });
    return { skill, level: lvl, xp, rows } satisfies T.SkillReport;
  }
  throw new ApiError(404, `no route ${p}`);
}

export const MOCK_TAGS = TAGS;
