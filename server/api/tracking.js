// Tracking API: catalog, save import, inventory, completion. Owned by the tracking module (see docs/API.md).
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, DataError } from '../lib/router.js';
import { SKILLS, COMBAT_SKILLS } from '../engine/registry.js';
import { SAVE_ROOT, MAX_SAVE_BYTES, decompressBytes, findSaves, importPlayer, parse } from '../tracking/savefile.js';
import { Store } from '../tracking/store.js';
import { inventoryRecord, snapshotOf, effectiveItems, inventoryView, correct, itemRow, history, diff } from '../tracking/inventory.js';
import { completionRecord, summary as completionSummary, categoryView, CATEGORIES } from '../tracking/completion.js';
import { buildSourceIndex, itemDetail, listActions, listItems, listSkills, search, sellPrice } from '../tracking/catalog.js';

const store = (req) => new Store(req.state.userdataDir);

/** The compiled game, or null if the simulation engine cannot compile (catalog falls back to raw data). */
async function compiledOrNull(req) {
  try { return await req.state.compiled(); } catch { return null; }
}

async function sourceIndex(req) {
  return req.state.memo('tracking:sources', async () => {
    const comp = await compiledOrNull(req);
    return buildSourceIndex(req.state.registry(), comp?.actions || null);
  });
}

/** Import decompressed save bytes: update the player, store inventory, snapshot and completion. */
function importBytes(req, buf, { savePath = null, modified = null, name = 'save' } = {}) {
  const s = req.state;
  if (!s.hasGameData()) throw new DataError('No game data yet: extract it first (POST /api/extract or npm run extract).');
  const reg = s.registry();
  const save = parse(buf, savePath || name);
  const res = importPlayer(reg, save, s.player());
  const prog = res.progress;
  s.updatePlayer(res.player);
  const at = new Date().toISOString();
  const st = store(req);
  st.saveLastImport({ character: save.character, save_path: savePath, imported_at: at, save_modified: modified });
  const inv = inventoryRecord(prog, { at, savePath });
  st.saveInventory(inv);
  st.addSnapshot(snapshotOf(inv));
  const rec = completionRecord(prog, at);
  st.saveCompletion(rec);
  const player = s.player();
  const comp = completionSummary(reg, player, rec);
  const bankValue = Object.entries(inv.items).reduce((v, [id, q]) => v + q * sellPrice(reg, player, id), 0);
  const levels = {};
  for (const k of [...SKILLS, ...COMBAT_SKILLS]) if (k in prog.levels) levels[k] = prog.levels[k];
  if (!prog.bank) res.notes.push('The save has no bank data; inventory is empty.');
  return {
    character: save.character, save_path: savePath, imported_at: at, notes: res.notes,
    summary: {
      levels, gold: inv.gold, bank_items: Object.keys(inv.items).length, bank_value: bankValue,
      pets: res.player.pets.length, completion_pct: comp.overall_pct,
    },
  };
}

export default function register(router) {
  // ------------------------------------------------------------- catalog
  router.get('/api/catalog/skills', async (req) => {
    const rec = store(req).completion();
    const comp = await compiledOrNull(req);
    return listSkills(req.state.registry(), req.state.player(), rec?.xp || null, comp?.actions || null);
  });

  router.get('/api/catalog/items', (req) => listItems(req.state.registry(), req.state.player(), req.query));

  router.get('/api/catalog/items/:id', async (req) => {
    const reg = req.state.registry();
    const id = req.params.id;
    if (!reg.items[id]) throw new HttpError(400, `unknown item ${id}`);
    const st = store(req);
    const inv = st.inventory();
    const rec = st.completion();
    const owned = effectiveItems(inv)[id] || 0;
    const found = rec ? (rec.found?.[id] || 0) > 0 : null;
    return itemDetail(reg, req.state.player(), id, await sourceIndex(req), { owned, found });
  });

  router.get('/api/catalog/actions', async (req) => {
    const skill = req.query.skill || '';
    if (skill && ![...SKILLS, 'Bank'].some((s) => s.toLowerCase() === skill.toLowerCase())) {
      throw new HttpError(400, `unknown skill ${skill}`);
    }
    let comp;
    try { comp = await req.state.compiled(); } catch (e) {
      throw new HttpError(503, `the simulation engine could not compile the game: ${e.message}`);
    }
    return listActions(req.state.registry(), comp.actions, skill);
  });

  router.get('/api/catalog/search', async (req) => {
    const comp = await compiledOrNull(req);
    return search(req.state.registry(), req.state.player(), comp?.actions || null, req.query.q || '');
  });

  // --------------------------------------------------------------- saves
  router.get('/api/saves', () => findSaves());

  router.post('/api/import', async (req) => {
    const body = await req.json();
    let file = body.path;
    if (!file) {
      const saves = findSaves();
      if (!saves.length) throw new DataError(`No Melvor Idle 2 saves found in ${SAVE_ROOT}`);
      file = saves[0].path;
    }
    let st;
    try { st = fs.statSync(file); } catch { throw new DataError(`Save not found: ${file}`); }
    if (!st.isFile()) throw new DataError(`Not a file: ${file}`);
    if (st.size > MAX_SAVE_BYTES) throw new DataError(`${path.basename(file)} is too large to be a save file`);
    const buf = decompressBytes(fs.readFileSync(file), path.basename(file));
    return importBytes(req, buf, { savePath: file, modified: st.mtime.toISOString() });
  });

  router.post('/api/import/upload', async (req) => {
    const raw = await req.buffer();
    if (!raw.length) throw new DataError('empty upload: send the .sav file bytes as the request body');
    let buf;
    try { buf = decompressBytes(raw, 'upload'); } catch { buf = raw; }   // also accept an already decompressed save
    return importBytes(req, buf, { name: 'upload.sav' });
  });

  // ----------------------------------------------------------- inventory
  router.get('/api/inventory', (req) => inventoryView(req.state.registry(), req.state.player(), store(req).inventory(), req.query));

  router.put('/api/inventory/items/:id', async (req) => {
    const body = await req.json();
    if (body.qty === undefined) throw new HttpError(400, 'body must be {qty}');
    const reg = req.state.registry();
    const st = store(req);
    const next = correct(reg, st.inventory(), req.params.id, body.qty);
    st.saveInventory(next);
    return itemRow(reg, req.state.player(), next, req.params.id, effectiveItems(next)[req.params.id] || 0);
  });

  router.get('/api/inventory/history', (req) => history(req.state.registry(), req.state.player(), store(req).snapshots()));

  router.get('/api/inventory/diff', (req) => diff(req.state.registry(), req.state.player(), store(req).snapshots(),
    req.query.from, req.query.to));

  // ---------------------------------------------------------- completion
  router.get('/api/completion', (req) => completionSummary(req.state.registry(), req.state.player(), store(req).completion()));

  router.get('/api/completion/:category', (req) => {
    const id = req.params.category;
    if (!CATEGORIES.some(([k]) => k === id)) {
      throw new HttpError(400, `unknown completion category ${id} (one of ${CATEGORIES.map(([k]) => k).join(', ')})`);
    }
    const status = req.query.status || 'all';
    if (!['all', 'done', 'missing'].includes(status)) throw new HttpError(400, 'status must be all, done or missing');
    return categoryView(req.state.registry(), req.state.player(), store(req).completion(), id, { ...req.query, status });
  });
}
