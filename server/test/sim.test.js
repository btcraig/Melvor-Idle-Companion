// Simulation API: chains, variant comparison, rankings, reports, Monte Carlo (through the HTTP server).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../index.js';
import { AppState } from '../state.js';
import { GAMEDATA_DIR } from '../paths.js';
import { SKILLS } from '../engine/registry.js';
import { Rng } from '../engine/rng.js';
import { Simulator } from '../engine/simulator.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const skip = !fs.existsSync(path.join(GAMEDATA_DIR, 'MelvorBase.json')) && 'no game data';
let server, base, state, tmp;

before(async () => {
  if (skip) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'melvor-sim-test-'));
  const playerFile = path.join(tmp, 'player.json');
  fs.copyFileSync(path.join(HERE, 'fixtures', 'engine_player.json'), playerFile);
  state = new AppState({ playerFile, userdataDir: path.join(tmp, 'userdata'), settingsFile: path.join(tmp, 'settings.json') });
  server = createServer(state);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  if (server) server.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, body) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const post = (u, b) => call('POST', u, b);
const get = (u) => call('GET', u);

test('POST /api/chain for an action: summary, tree, steps, limits, choices', { skip }, async () => {
  const { status, body } = await post('/api/chain', { target: { action: 'fletching:EmeraldBolts' } });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.root_action, 'fletching:EmeraldBolts');
  for (const k of ['gold_per_hour', 'profit_per_action', 'actions_per_hour', 'units_per_hour', 'seconds_per_unit', 'bottleneck',
    'buy_cost_per_hour', 'output_value_per_hour', 'byproduct_value_per_hour', 'xp_per_hour', 'locked_actions']) {
    assert.ok(k in body.summary, k);
  }
  assert.ok(body.summary.gold_per_hour > 0);
  assert.ok(body.summary.xp_per_hour.Fletching > 0);
  assert.equal(body.tree.source, 'action');
  assert.ok(body.tree.children.some((n) => n.item.id === 'HeadlessBolts'));
  assert.ok(body.steps.every((s) => 'count_per_unit' in s && 'active_share' in s && 'per_hour' in s && 'icon' in s));
  assert.ok(body.limits.length >= 1 && body.limits.every((l) => 'name' in l && 'per_hour' in l));
  const hb = body.choices.find((c) => c.item.id === 'HeadlessBolts');
  assert.ok(hb, 'HeadlessBolts is a choice');
  assert.deepEqual(hb.options.map((o) => o.value).sort(), ['smithing:HeadlessBoltPack', 'smithing:HeadlessBolts']);
  // optional equipped consumables are fixed leaves, not expanded chains
  const walk = (n) => [n, ...n.children.flatMap(walk)];
  assert.ok(walk(body.tree).filter((n) => n.optional).every((n) => n.children.length === 0 && n.source !== 'action'));
});

test('item targets use the crafting recipe as root and list alternative roots', { skip }, async () => {
  const { body } = await post('/api/chain', { target: { item: 'EmeraldBolts' } });
  assert.equal(body.root_action, 'fletching:EmeraldBolts');
  const root = body.choices.find((c) => c.item.id === 'EmeraldBolts');
  assert.ok(root.options.some((o) => o.value === 'thieving:StolenGoods'));
  assert.ok(!root.options.some((o) => o.value === 'buy'));
});

test('producers override switches the recipe', { skip }, async () => {
  const a = await post('/api/chain', { target: { item: 'EmeraldBolts' }, producers: { HeadlessBolts: 'smithing:HeadlessBolts' } });
  const b = await post('/api/chain', { target: { item: 'EmeraldBolts' }, producers: { HeadlessBolts: 'smithing:HeadlessBoltPack' } });
  assert.ok(a.body.steps.some((s) => s.action_id === 'smithing:HeadlessBolts'));
  assert.ok(b.body.steps.some((s) => s.action_id === 'smithing:HeadlessBoltPack'));
  assert.notEqual(a.body.summary.gold_per_hour, b.body.summary.gold_per_hour);
});

test('POST /api/chain/compare: Emerald Bolts with Iron vs Ironsteel bolt heads', { skip }, async () => {
  const { status, body } = await post('/api/chain/compare', { target: { item: 'EmeraldBolts' }, vary: 'auto' });
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(body.varied.some((c) => c.item.id === 'HeadlessBolts'));
  const byHeads = {};
  for (const v of body.variants) byHeads[v.choices.HeadlessBolts] ??= v.gold_per_hour;
  assert.ok(byHeads['smithing:HeadlessBolts'] > 0 && byHeads['smithing:HeadlessBoltPack'] > 0);
  assert.notEqual(byHeads['smithing:HeadlessBolts'], byHeads['smithing:HeadlessBoltPack']);
  for (let i = 1; i < body.variants.length; i++) assert.ok(body.variants[i - 1].gold_per_hour >= body.variants[i].gold_per_hour);
  assert.ok(body.best_index >= 0 && body.best_index < body.variants.length);
  assert.equal(body.variants[body.best_index].delta_vs_best, 0);
  for (const k of ['label', 'choices', 'gold_per_hour', 'profit_per_unit', 'units_per_hour', 'xp_per_hour_total', 'bottleneck', 'locked', 'delta_vs_best']) {
    assert.ok(k in body.variants[0], k);
  }
});

test('compare varies the root recipe for an item made two ways, and make vs buy', { skip }, async () => {
  const { body } = await post('/api/chain/compare', { target: { item: 'HeadlessBolts' } });
  assert.deepEqual(new Set(body.variants.map((v) => v.root_action)), new Set(['smithing:HeadlessBolts', 'smithing:HeadlessBoltPack']));
  const lst = await post('/api/chain/compare', { target: { item: 'EmeraldBolts' }, vary: ['HeadlessBolts'], max_variants: 1 });
  assert.equal(lst.body.variants.length, 1);
});

test('chains for smithing, cooking, herblore, runecrafting and beastcrafting items', { skip }, async () => {
  const comp = await state.compiled();
  for (const skill of ['smithing', 'cooking', 'herblore', 'runecrafting', 'beastcrafting', 'crafting', 'firemaking']) {
    const a = Object.values(comp.actions).find((x) => x.skill === skill && !x.locked && x.primary.length);
    const { status, body } = await post('/api/chain', { target: { item: a.primary[0] } });
    assert.equal(status, 200, `${skill}: ${JSON.stringify(body)}`);
    assert.ok(Number.isFinite(body.summary.gold_per_hour), skill);
    const cmp = await post('/api/chain/compare', { target: { item: a.primary[0] } });
    assert.equal(cmp.status, 200, skill);
    assert.ok(cmp.body.variants.length >= 1);
  }
});

test('bad input is a 400', { skip }, async () => {
  assert.equal((await post('/api/chain', { target: { item: 'NoSuchItem' } })).status, 400);
  assert.equal((await post('/api/chain', {})).status, 400);
  assert.equal((await post('/api/chain', { target: { item: 'EmeraldBolts' }, producers: { HeadlessBolts: 'mining:Coal' } })).status, 400);
  assert.equal((await post('/api/simulate/activity', { action_id: 'x:y' })).status, 400);
  assert.equal((await get('/api/skills/Nope/report')).status, 400);
});

test('rank, upgrades and a report for every skill', { skip }, async () => {
  const rank = await get('/api/rank?top=10');
  assert.equal(rank.status, 200);
  assert.equal(rank.body.length, 10);
  assert.ok(rank.body.every((r) => !r.locked && r.target.id && 'gold_per_hour' in r));
  const sm = await get('/api/rank?skill=Smithing&top=5&include_locked=1');
  assert.ok(sm.body.every((r) => r.skill === 'Smithing'));
  const ups = await get('/api/upgrades');
  assert.equal(ups.status, 200);
  assert.ok(Array.isArray(ups.body) && ups.body.every((u) => 'payback_hours' in u && 'gain_per_hour' in u));
  for (const s of SKILLS) {
    const { status, body } = await get(`/api/skills/${s}/report?target=99`);
    assert.equal(status, 200, s);
    assert.equal(body.skill, s);
    assert.ok(body.rows.length > 0, s);
    assert.ok(body.rows.every((r) => 'chain_gold_per_hour' in r && 'outputs_per_hour' in r && 'hours_to_target' in r));
  }
});

test('Monte Carlo activity: reproducible, fast, close to expected', { skip }, async () => {
  const req = { action_id: 'fishing:CalmShallows', hours: 24, runs: 1000, seed: 42 };
  const t = Date.now();
  const a = await post('/api/simulate/activity', req);
  assert.ok(Date.now() - t < 5000);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = await post('/api/simulate/activity', req);
  assert.deepEqual(a.body.gold, b.body.gold);
  const st = a.body.actions;
  for (const k of ['mean', 'std', 'min', 'p5', 'p25', 'p50', 'p75', 'p95', 'max']) assert.ok(k in st, k);
  assert.equal(st.histogram.bins.length, st.histogram.counts.length + 1);
  assert.ok(Math.abs(st.mean - a.body.expected.actions) / a.body.expected.actions < 0.01);
  assert.ok(st.std > 0, 'fishing casts vary');
  for (const o of a.body.outputs) {
    assert.ok(o.p_at_least_one >= 0 && o.p_at_least_one <= 1);
    if (o.expected > 50) assert.ok(Math.abs(o.stat.mean - o.expected) / o.expected < 0.03, o.id);
  }
  assert.ok(a.body.xp.Fishing.mean > 0);
});

test('Monte Carlo chain: mean gold/h close to the steady-state value', { skip }, async () => {
  const t = Date.now();
  const { status, body } = await post('/api/simulate/chain', { target: { item: 'SteelPlatebody' }, hours: 24, runs: 1000, seed: 7 });
  assert.ok(Date.now() - t < 5000);
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(Math.abs(body.gold_per_hour.mean - body.expected.gold_per_hour) / Math.abs(body.expected.gold_per_hour) < 0.03);
  assert.ok(body.outputs.some((o) => o.id === 'SteelPlatebody'));
  assert.ok(body.inputs_used.every((i) => i.stat && 'p_at_least_one' in i));
});

test('PRNG binomial is unbiased', () => {
  const rng = new Rng(1);
  for (const [n, p] of [[10, 0.3], [1000, 0.01], [100000, 0.4], [5000, 0.9]]) {
    let s = 0;
    for (let i = 0; i < 2000; i++) s += rng.binomial(n, p);
    const m = s / 2000;
    assert.ok(Math.abs(m - n * p) < 4 * Math.sqrt(n * p * (1 - p) / 2000) + 0.05, `${n},${p}: ${m}`);
  }
});

test('emitted plan reproduces the chain gold/h in the plan simulator', { skip }, async () => {
  const plan = await post('/api/chain/plan', { target: { item: 'SteelPlatebody' }, hours: 4 });
  assert.equal(plan.status, 200);
  const chain = await post('/api/chain', { target: { item: 'SteelPlatebody' } });
  const comp = await state.compiled();
  const r = new Simulator(comp.data).run(plan.body);
  assert.ok(Math.abs(r.goldPerMin * 60 - chain.body.summary.gold_per_hour) / chain.body.summary.gold_per_hour < 1e-3);
});
