// Typed client for the companion API (docs/API.md). With VITE_MOCK=1 requests are served from src/mocks.
import type * as T from './types';

export class ApiError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const MOCK = import.meta.env.VITE_MOCK === '1';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

async function request<R>(method: Method, path: string, body?: unknown, raw?: Blob | ArrayBuffer): Promise<R> {
  if (MOCK) {
    const { mockRequest } = await import('../mocks/handler');
    return mockRequest(method, path, body) as Promise<R>;
  }
  const init: RequestInit = { method, headers: {} };
  if (raw !== undefined) {
    init.body = raw;
    (init.headers as Record<string, string>)['Content-Type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (e) {
    throw new ApiError(0, `Cannot reach the companion server (${(e as Error).message}). Is it running?`);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const msg =
      data && typeof data === 'object' && 'error' in (data as object)
        ? String((data as { error: unknown }).error)
        : typeof data === 'string' && data
          ? data
          : `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, msg, (data as { details?: unknown } | null)?.details);
  }
  return data as R;
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    p.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

const enc = encodeURIComponent;

export const api = {
  // core
  health: () => request<{ ok: boolean }>('GET', '/api/health'),
  meta: () => request<T.Meta>('GET', '/api/meta'),
  player: () => request<T.Player>('GET', '/api/player'),
  updatePlayer: (patch: Partial<T.Player>) => request<T.Player>('PUT', '/api/player', patch),
  settings: () => request<T.Settings>('GET', '/api/settings'),
  updateSettings: (patch: Partial<T.Settings>) => request<T.Settings>('PUT', '/api/settings', patch),
  extract: (game_dir?: string) => request<T.ExtractResult>('POST', '/api/extract', game_dir ? { game_dir } : {}),

  // catalog
  skills: () => request<T.CatalogSkill[]>('GET', '/api/catalog/skills'),
  items: (p: { q?: string; tag?: string; skill?: string; limit?: number; offset?: number } = {}) =>
    request<T.ItemPage>('GET', `/api/catalog/items${qs(p)}`),
  item: (id: string) => request<T.ItemDetail>('GET', `/api/catalog/items/${enc(id)}`),
  actions: (skill: string) => request<T.CatalogAction[]>('GET', `/api/catalog/actions${qs({ skill })}`),
  search: (q: string) => request<T.SearchResult>('GET', `/api/catalog/search${qs({ q })}`),

  // import
  saves: () => request<T.SaveFile[]>('GET', '/api/saves'),
  importSave: (path?: string) => request<T.ImportResult>('POST', '/api/import', path ? { path } : {}),
  uploadSave: (file: Blob) => request<T.ImportResult>('POST', '/api/import/upload', undefined, file),

  // inventory
  inventory: (p: { q?: string; tag?: string; sort?: 'value' | 'qty' | 'name'; dir?: 'asc' | 'desc' } = {}) =>
    request<T.Inventory>('GET', `/api/inventory${qs(p)}`),
  setInventoryQty: (id: string, qty: number) =>
    request<T.InventoryItem>('PUT', `/api/inventory/items/${enc(id)}`, { qty }),
  inventoryHistory: () => request<T.HistoryPoint[]>('GET', '/api/inventory/history'),
  inventoryDiff: (from?: string, to?: string) =>
    request<T.InventoryDiff>('GET', `/api/inventory/diff${qs({ from, to })}`),

  // completion
  completion: () => request<T.CompletionSummary>('GET', '/api/completion'),
  completionCategory: (id: string, p: { status?: 'all' | 'done' | 'missing'; q?: string; skill?: string } = {}) =>
    request<T.CompletionDetail>('GET', `/api/completion/${enc(id)}${qs(p)}`),

  // simulation
  skillReport: (skill: string, target?: number) =>
    request<T.SkillReport>('GET', `/api/skills/${enc(skill)}/report${qs({ target })}`),
  chain: (spec: T.ChainSpec) => request<T.ChainResult>('POST', '/api/chain', spec),
  compare: (req: T.CompareRequest) => request<T.CompareResult>('POST', '/api/chain/compare', req),
  rank: (p: { skill?: string; top?: number; include_locked?: boolean } = {}) =>
    request<T.RankRow[]>('GET', `/api/rank${qs(p)}`),
  upgrades: (p: { skill?: string; all?: boolean } = {}) => request<T.UpgradeRow[]>('GET', `/api/upgrades${qs(p)}`),
  simulateActivity: (req: T.ActivitySimRequest) =>
    request<T.ActivitySimResult>('POST', '/api/simulate/activity', req),
  simulateChain: (req: T.ChainSimRequest) => request<T.ChainSimResult>('POST', '/api/simulate/chain', req),
};

export type Api = typeof api;
