// Parity of the JS engine with the Python reference (melvor_sim), using golden values generated from it
// for the player in fixtures/engine_player.json. Skipped when gamedata/MelvorBase.json is not the file
// the golden values were made from (re-generate them after a game patch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Registry } from '../engine/registry.js';
import { Player } from '../engine/player.js';
import { compileGame } from '../engine/compile.js';
import { ChainAnalyzer } from '../engine/chain.js';
import { allUpgrades } from '../engine/upgrades.js';
import { GAMEDATA_DIR } from '../paths.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'engine_golden.json'), 'utf8'));
const GAMEFILE = path.join(GAMEDATA_DIR, 'MelvorBase.json');
const haveData = fs.existsSync(GAMEFILE);
const sameData = haveData && crypto.createHash('sha1').update(fs.readFileSync(GAMEFILE)).digest('hex') === GOLDEN.gamedata_sha1;
const skip = !sameData && (haveData ? 'gamedata changed since the golden values were generated' : 'no game data');

let ctx = null;
function load() {
  if (!ctx) {
    const reg = new Registry(GAMEFILE);
    const player = Player.load(path.join(HERE, 'fixtures', 'engine_player.json'));
    const comp = compileGame(reg, player);
    ctx = { reg, player, comp, an: new ChainAnalyzer(comp.data) };
  }
  return ctx;
}

function close(actual, expected, what, rel = 1e-6) {
  if (expected === null || expected === undefined) {
    assert.ok(actual === null || actual === undefined, `${what}: expected null, got ${actual}`);
    return;
  }
  const tol = rel * Math.max(1, Math.abs(expected));
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} != ${expected}`);
}

function closeMap(actual, expected, what) {
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  for (const k of keys) close(actual[k] ?? 0, expected[k] ?? 0, `${what}.${k}`);
}

test('every compiled action matches Python (interval, xp, inputs, outputs, locks)', { skip }, () => {
  const { comp } = load();
  const ids = Object.keys(GOLDEN.actions);
  assert.deepEqual(Object.keys(comp.actions).sort(), [...ids].sort());
  for (const id of ids) {
    const g = GOLDEN.actions[id];
    const a = comp.actions[id];
    close(a.intervalS, g.interval_s, `${id} interval`);
    close(a.xp, g.xp, `${id} xp`);
    closeMap(a.inputs, g.inputs, `${id} inputs`);
    closeMap(a.outputs, g.outputs, `${id} outputs`);
    assert.equal(a.locked, g.locked, `${id} locked`);
    assert.equal(a.levelReq, g.level_req, `${id} level_req`);
    assert.deepEqual([...a.optionalInputs].sort(), g.optional, `${id} optional inputs`);
  }
});

test('at least one action of every skill is covered', { skip }, () => {
  const skills = new Set(Object.keys(GOLDEN.actions).map((id) => id.split(':')[0]));
  for (const s of ['woodcutting', 'mining', 'fishing', 'farming', 'thieving', 'ranching', 'hunting', 'agility', 'astrology',
    'smithing', 'crafting', 'fletching', 'runecrafting', 'beastcrafting', 'cooking', 'herblore', 'firemaking', 'bank']) {
    assert.ok(skills.has(s), s);
  }
});

test('default producers and bought items match Python', { skip }, () => {
  const { comp } = load();
  assert.deepEqual(comp.data.producers, GOLDEN.producers);
  assert.deepEqual([...comp.data.bought].sort(), GOLDEN.bought);
});

function checkChain(r, g, what) {
  if (g.error) return;
  assert.equal(r.rootAction, g.root_action, `${what} root`);
  close(r.goldPerHour, g.gold_per_hour, `${what} gold/h`);
  assert.equal(r.bottleneck, g.bottleneck, `${what} bottleneck`);
  close(r.unitsPerHour, g.units_per_hour, `${what} units/h`);
  close(r.actionsPerHour, g.actions_per_hour, `${what} actions/h`);
  close(r.buyCost, g.buy_cost, `${what} buy cost`);
  close(r.outputValue, g.output_value, `${what} output value`);
  close(r.byproductValue, g.byproduct_value, `${what} byproduct value`);
  close(r.activeS, g.active_s, `${what} active s`);
  closeMap(r.xpPerHour(), g.xp_per_hour, `${what} xp/h`);
}

test('chains match Python (gold/h, bottleneck, units/h, xp/h), incl. fletching:EmeraldBolts', { skip }, () => {
  const { an } = load();
  assert.ok(GOLDEN.chains['fletching:EmeraldBolts'] && !GOLDEN.chains['fletching:EmeraldBolts'].error);
  for (const [aid, g] of Object.entries(GOLDEN.chains)) {
    if (g.error) {
      assert.throws(() => an.analyzeAction(aid), `${aid} should fail like Python`);
      continue;
    }
    checkChain(an.analyzeAction(aid), g, aid);
  }
  for (const [iid, g] of Object.entries(GOLDEN.items)) {
    if (g.error) assert.throws(() => an.analyze(iid));
    else checkChain(an.analyze(iid), g, iid);
  }
});

test('rank matches Python', { skip }, () => {
  const { an } = load();
  const rows = an.rank().slice(0, GOLDEN.rank.length);
  GOLDEN.rank.forEach((g, i) => {
    assert.equal(rows[i].rootAction, g.root_action, `rank ${i}`);
    close(rows[i].goldPerHour, g.gold_per_hour, `rank ${i} gold/h`);
  });
});

test('skill reports match Python', { skip }, () => {
  const { an } = load();
  for (const [skill, rows] of Object.entries(GOLDEN.reports)) {
    const mine = an.skillReport(skill);
    assert.deepEqual(mine.map((r) => r.actionId), rows.map((r) => r.action_id), skill);
    rows.forEach((g, i) => {
      close(mine[i].xpPerHour, g.xp_per_hour, `${g.action_id} xp/h`);
      close(mine[i].goldPerHourRaw, g.gold_per_hour_raw, `${g.action_id} raw gold/h`);
      close(mine[i].chainGoldPerHour, g.chain_gold_per_hour, `${g.action_id} chain gold/h`);
      if (g.chain_gold_per_hour !== null) assert.equal(mine[i].chainBottleneck, g.chain_bottleneck, `${g.action_id} bottleneck`);
    });
  }
});

test('upgrade payback matches Python', { skip }, () => {
  const { reg, player, comp } = load();
  const mine = allUpgrades(reg, player, { skills: ['Fishing', 'Smithing', 'Farming'], comp, optional: 'expand' });
  const byId = Object.fromEntries(mine.map((u) => [u.id, u]));
  assert.equal(mine.length, GOLDEN.upgrades.length);
  for (const g of GOLDEN.upgrades) {
    const u = byId[g.id];
    assert.ok(u, g.id);
    close(u.gain_per_hour, g.gain_per_hour, `${g.id} gain`, 1e-5);
    close(u.cost, g.cost, `${g.id} cost`);
    if (g.payback_hours === null) assert.equal(u.payback_hours, null, `${g.id} payback`);
    else close(u.payback_hours, g.payback_hours, `${g.id} payback`, 1e-5);
  }
});
