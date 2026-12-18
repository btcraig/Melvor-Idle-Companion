// Types matching docs/API.md. Backend developers may add fields; everything not in the contract is optional.

export interface ItemRef {
  id: string;
  name: string;
  icon: string | null;
}

export interface QtyItem extends ItemRef {
  qty: number;
}

// ---------- core ----------
export interface LastImport {
  character: string;
  save_path: string;
  imported_at: string;
  save_modified?: string;
}

export interface Meta {
  app: string;
  skills: string[];
  combat_skills: string[];
  level_cap: number;
  game_data: { extracted_at: string; items: number; shop_purchases: number } | null;
  game_dir: string | null;
  last_import: LastImport | null;
  revision: number;
}

export type ThemeSetting = 'system' | 'light' | 'dark';

export interface Settings {
  theme: ThemeSetting;
  game_dir: string | null;
  accent?: string;
  density?: string;
}

export interface Player {
  levels: Record<string, number>;
  mastery_rank: Record<string, number>;
  shop: string[];
  toolbelt: Record<string, string[]>;
  equipment: string[];
  pets: string[];
  astrology_nodes: string[];
  plots: Record<string, number>;
  compost: Record<string, string>;
  watering: Record<string, boolean>;
  farming_automated: Record<string, boolean>;
  ranch_animals: Record<string, number>;
  bait: Record<string, string>;
  bonfire: string;
  ranching_happiness: number;
  hunting_size: number;
  custom_bonuses: unknown[];
  price_overrides: Record<string, { sell?: number; buy?: number }>;
  [k: string]: unknown;
}

export interface ExtractResult {
  files: string[];
  icons: number;
  game_version?: string;
  [k: string]: unknown;
}

// ---------- catalog ----------
export interface CatalogSkill {
  id: string;
  name: string;
  icon: string | null;
  kind: 'gathering' | 'artisan' | 'combat' | 'other';
  level: number;
  xp: number;
  next_level_xp: number;
  level_cap: number;
  actions: number;
}

export interface CatalogItem extends ItemRef {
  sell_price: number;
  buy_price: number | null;
  tags: string[];
  category: string;
}

export interface ItemPage {
  total: number;
  items: CatalogItem[];
}

export interface ItemSource {
  kind: 'action' | 'shop' | 'drop' | 'openable' | 'enemy' | string;
  id: string;
  name: string;
  skill?: string;
  qty?: number;
  chance?: number;
}

export interface ItemUse {
  kind: string;
  id: string;
  name: string;
  skill?: string;
  qty?: number;
}

export interface ItemDetail extends ItemRef {
  description: string;
  sell_price: number;
  buy_price: number | null;
  tags: string[];
  category?: string;
  equipment?: Record<string, unknown>;
  sources: ItemSource[];
  uses: ItemUse[];
  owned: number;
  found: boolean | null;
}

export interface CatalogAction {
  id: string;
  name: string;
  skill: string;
  category: string;
  level_req: number;
  interval_s: number;
  inputs: QtyItem[];
  outputs: QtyItem[];
  xp: number;
  locked: boolean;
  icon: string | null;
}

export interface SearchResult {
  items: CatalogItem[];
  actions: CatalogAction[];
}

// ---------- import ----------
export interface SaveFile {
  path: string;
  character: string;
  modified: string;
  size: number;
}

export interface ImportResult {
  character: string;
  save_path: string;
  imported_at: string;
  notes: string[];
  summary: {
    levels: Record<string, number>;
    gold: number;
    bank_items: number;
    bank_value: number;
    pets: number;
    completion_pct: number;
  };
}

// ---------- inventory ----------
export interface InventoryItem extends ItemRef {
  qty: number;
  sell_price: number;
  value: number;
  tags: string[];
  locked?: boolean;
  edited?: boolean;
}

export interface Inventory {
  snapshot_at: string | null;
  gold: number;
  currencies: QtyItem[];
  total_value: number;
  items: InventoryItem[];
}

export interface HistoryPoint {
  at: string;
  gold: number;
  total_value: number;
  item_count: number;
  character: string;
}

export interface DiffRow extends ItemRef {
  before: number;
  after: number;
  delta: number;
  value_delta: number;
}

export interface InventoryDiff {
  from: string | null;
  to: string | null;
  gold_delta: number;
  value_delta: number;
  items: DiffRow[];
}

// ---------- completion ----------
export interface CompletionCategory {
  id: string;
  name: string;
  done: number;
  total: number;
  pct: number;
  weight?: number;
  unit?: string;
}

export interface CompletionSummary {
  overall_pct: number;
  updated_at: string | null;
  categories: CompletionCategory[];
}

export interface CompletionEntry {
  id: string;
  name: string;
  icon: string | null;
  done: boolean;
  progress?: number;
  detail?: string;
  group?: string;
}

export interface CompletionDetail {
  id: string;
  name: string;
  done: number;
  total: number;
  entries: CompletionEntry[];
}

// ---------- simulation ----------
export interface SkillReportRow {
  action_id: string;
  name: string;
  icon: string | null;
  level_req: number;
  locked: boolean;
  interval_s: number;
  xp_per_hour: number;
  gold_per_hour_raw: number;
  chain_gold_per_hour: number | null;
  chain_bottleneck: string | null;
  hours_to_target: number | null;
  outputs_per_hour: QtyItem[];
}

export interface SkillReport {
  skill: string;
  level: number;
  xp: number;
  rows: SkillReportRow[];
}

export type ChainTarget = { item: string } | { action: string };

export interface ChainSpec {
  target: ChainTarget;
  buy?: string[];
  producers?: Record<string, string>;
  stock?: string[];
  sell_byproducts?: boolean;
}

export interface ChainSummary {
  gold_per_hour: number;
  profit_per_action: number;
  actions_per_hour: number;
  units_per_hour: number;
  seconds_per_unit: number;
  bottleneck: string | null;
  buy_cost_per_hour: number;
  output_value_per_hour: number;
  byproduct_value_per_hour: number;
  xp_per_hour: Record<string, number>;
  locked_actions: string[];
  profit_per_unit?: number;
}

export interface ChainStep {
  action_id: string;
  name: string;
  skill: string;
  icon: string | null;
  count_per_unit: number;
  active_share: number;
  per_hour: number;
  locked: boolean;
}

export interface ChainBought extends ItemRef {
  qty_per_hour: number;
  cost_per_hour: number;
  unit_cost?: number;
  source?: "buy" | "stock";
}

export type NodeSource = 'action' | 'buy' | 'loop' | 'stock';

export interface ChainNode {
  item: ItemRef | null;
  qty: number;
  source: NodeSource | string;
  action_id?: string;
  action_name?: string;
  skill?: string;
  passive?: boolean;
  repeat?: boolean;
  children: ChainNode[];
}

export interface ChoiceOption {
  value: string; // action id | "buy" | "stock"
  label: string;
  skill?: string;
  locked: boolean;
  cost_note?: string;
}

export interface Choice {
  item: ItemRef;
  current: string;
  options: ChoiceOption[];
}

export interface ChainResult {
  target: ItemRef | { id: string; name: string; icon: string | null };
  root_action: string;
  summary: ChainSummary;
  limits: { name: string; per_hour: number }[];
  steps: ChainStep[];
  bought: ChainBought[];
  tree: ChainNode;
  choices: Choice[];
}

export interface CompareRequest extends ChainSpec {
  vary: 'auto' | string[];
  max_variants?: number;
  include_locked?: boolean;
}

export interface Variant {
  label: string;
  choices: Record<string, string>;
  gold_per_hour: number;
  profit_per_unit: number;
  units_per_hour: number;
  xp_per_hour_total: number;
  bottleneck: string | null;
  locked: boolean;
  delta_vs_best: number;
}

export interface CompareResult {
  variants: Variant[];
  varied: Choice[];
  best_index: number;
}

export interface RankRow {
  target: ItemRef;
  root_action: string;
  skill: string;
  gold_per_hour: number;
  units_per_hour: number;
  bottleneck: string | null;
  locked: boolean;
}

export interface UpgradeRow {
  id: string;
  name: string;
  skill: string;
  cost: number;
  gain_per_hour: number;
  payback_hours: number | null;
  available: boolean;
  icon?: string | null;
}

export interface Histogram {
  bins: number[];
  counts: number[];
}

export interface Stat {
  mean: number;
  std: number;
  min: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  max: number;
  histogram: Histogram;
}

export interface SimOutput extends ItemRef {
  stat: Stat;
  p_at_least_one: number;
}

export interface ActivitySimRequest {
  action_id: string;
  hours: number;
  runs: number;
  seed?: number;
}

export interface ActivitySimResult {
  action_id: string;
  hours: number;
  runs: number;
  actions: Stat;
  gold: Stat;
  xp: Record<string, Stat>;
  outputs: SimOutput[];
  level_ups?: Record<string, unknown>;
  time_ms: number;
}

export interface ChainSimRequest extends ChainSpec {
  hours: number;
  runs: number;
  seed?: number;
}

export interface ChainSimResult {
  hours: number;
  runs: number;
  gold: Stat;
  gold_per_hour: Stat;
  xp: Record<string, Stat>;
  outputs: SimOutput[];
  inputs_used: SimOutput[] | (ItemRef & { stat?: Stat; qty?: number })[];
  time_ms: number;
}
