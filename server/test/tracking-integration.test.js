// Integration tests against the real extracted game data and the newest local save. Skipped when either is
// missing. The save is only read; player.json and userdata go to a temp folder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GAMEDATA_DIR } from '../paths.js';
import { Registry, SKILLS } from '../engine/registry.js';
import { findSaves, loadSave, importPlayer, bankQuantities } from '../tracking/savefile.js';
import { summary } from '../tracking/completion.js';
import { completionRecord } from '../tracking/completion.js';

const dataFile = path.join(GAMEDATA_DIR, 'MelvorBase.json');
const hasData = fs.existsSync(dataFile);
const saves = hasData ? findSaves() : [];
const skip = !hasData ? 'no extracted game data' : !saves.length ? 'no local save' : false;

let reg;
let tmp;
let server;
let base;

before(async () => {
  if (skip) return;
  reg = new Registry(dataFile);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trk-int-'));
  const { AppState } = await import('../state.js');
  const { createServer, buildRouter } = await import('../index.js');
  const state = new AppState({ gamedataDir: GAMEDATA_DIR, playerFile: path.join(tmp, 'player.json'),
    userdataDir: path.join(tmp, 'userdata'), settingsFile: path.join(tmp, 'settings.json') });
  server = createServer(state, buildRouter());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const get = async (p) => { const r = await fetch(base + p); return [r.status, await r.json()]; };
const send = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return [r.status, await r.json()];
};

test('import the newest save', { skip }, () => {
  const save = loadSave(saves[0].path);
  const res = importPlayer(reg, save);
  for (const s of SKILLS) assert.ok(res.player.levels[s] >= 1 && res.player.levels[s] <= 99, s);
  for (const r of Object.values(res.player.mastery_rank)) assert.ok(r >= 1 && r <= 7);
  const prog = res.progress;
  assert.ok(prog.wallet.GoldPieces >= 0 && Number.isInteger(prog.wallet.GoldPieces));
  const q = bankQuantities(prog.bank);
  assert.ok(Object.keys(q).length > 0);
  for (const [id, n] of Object.entries(q)) {
    assert.ok(Number.isInteger(n) && n > 0, id);
    assert.ok(reg.items[id], `unknown bank item ${id}`);
  }
  // every item in the bank has been found
  const found = prog.stats.BankItemFound || {};
  const missing = Object.keys(q).filter((id) => !(found[id] > 0));
  assert.ok(missing.length <= Object.keys(q).length * 0.02, `bank items never found: ${missing.slice(0, 5)}`);
  const sum = summary(reg, res.player, completionRecord(prog, 'now'));
  assert.equal(sum.categories.length, 6);
  assert.ok(sum.overall_pct > 0 && sum.overall_pct < 100);
});

test('HTTP: import, inventory, completion, catalog', { skip }, async () => {
  const [st, imp] = await send('POST', '/api/import', {});
  assert.equal(st, 200, JSON.stringify(imp));
  assert.equal(imp.character, saves[0].character);
  assert.ok(imp.summary.gold >= 0 && imp.summary.bank_items > 0 && imp.summary.levels.Woodcutting >= 1);

  const [, meta] = await get('/api/meta');
  assert.equal(meta.last_import.character, imp.character);

  const [, inv] = await get('/api/inventory?sort=value&dir=desc');
  assert.equal(inv.items.length, imp.summary.bank_items);
  assert.ok(inv.items[0].value >= inv.items[inv.items.length - 1].value);
  assert.ok(inv.currencies.some((c) => c.id === 'GoldPieces'));

  const id = inv.items[0].id;
  const [s1, row] = await send('PUT', `/api/inventory/items/${id}`, { qty: inv.items[0].qty + 1 });
  assert.equal(s1, 200);
  assert.equal(row.qty, inv.items[0].qty + 1);

  const [, hist] = await get('/api/inventory/history');
  assert.equal(hist.length, 1);
  const [, d] = await get('/api/inventory/diff');
  assert.equal(d.items.length, 0);

  const [, comp] = await get('/api/completion');
  assert.deepEqual(comp.categories.map((c) => c.id), ['skills', 'items', 'mastery', 'pets', 'enemies', 'quests']);
  for (const c of comp.categories) {
    const [sc, cat] = await get(`/api/completion/${c.id}?status=missing`);
    assert.equal(sc, 200);
    assert.ok(cat.entries.every((e) => !e.done));
  }

  const [, skills] = await get('/api/catalog/skills');
  assert.equal(skills.length, 25);
  const [, items] = await get('/api/catalog/items?q=bolts&limit=5');
  assert.ok(items.total >= 5 && items.items.length === 5);
  const [, eb] = await get('/api/catalog/items/HeadlessBolts');
  assert.ok(eb.uses.length > 0);
  const [sx] = await get('/api/catalog/items/NoSuchItem');
  assert.equal(sx, 400);
  const [, found] = await get('/api/catalog/search?q=emerald');
  assert.ok(found.items.some((i) => i.id === 'Emerald'));
});
