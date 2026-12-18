// Simulation API: skill reports, chains, variant comparison, Monte Carlo, rankings. See docs/API.md.
import { DataError } from '../lib/router.js';
import { SKILLS } from '../engine/registry.js';
import { chainResponse, compareChains, evaluate, parseSpec, rankAll, skillReport } from '../engine/chainapi.js';
import { simulateActivity, simulateChain } from '../engine/montecarlo.js';
import { allUpgrades } from '../engine/upgrades.js';
import { Simulator, runMonteCarlo } from '../engine/simulator.js';

const truthy = (v) => v !== undefined && v !== null && ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());

function intParam(v, def, lo, hi, name) {
  if (v === undefined || v === null || v === '') return def;
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n < lo || n > hi) throw new DataError(`${name} must be an integer between ${lo} and ${hi}`);
  return n;
}

function skillParam(s) {
  if (!s) return null;
  const sk = SKILLS.find((x) => x.toLowerCase() === String(s).toLowerCase());
  if (!sk) throw new DataError(`Unknown skill '${s}'. Skills: ${SKILLS.join(', ')}`);
  return sk;
}

async function ctx(req) {
  const comp = await req.state.compiled();
  return { comp, reg: req.state.registry() };
}

export default function register(router) {
  // ---------------------------------------------------------------- skill reports
  router.get('/api/skills/:skill/report', async (req) => {
    const skill = skillParam(req.params.skill);
    const target = intParam(req.query.target, null, 1, 99, 'target');
    const optional = req.query.optional_inputs === 'expand' ? 'expand' : 'fixed';
    return req.state.memo(`report:${skill}:${target}:${optional}`, async () => {
      const { comp, reg } = await ctx(req);
      return skillReport(comp, reg, skill, { targetLevel: target, optional });
    });
  });

  // ---------------------------------------------------------------- chains
  router.post('/api/chain', async (req) => {
    const body = await req.json();
    const { comp, reg } = await ctx(req);
    const spec = parseSpec(body, comp);
    return chainResponse(comp, reg, evaluate(comp, reg, spec), { stopEarly: body.stop_early !== false });
  });

  router.post('/api/chain/compare', async (req) => {
    const body = await req.json();
    const { comp, reg } = await ctx(req);
    const spec = parseSpec(body, comp);
    const minShare = body.min_share === undefined ? undefined : Number(body.min_share);
    if (minShare !== undefined && !(minShare >= 0 && minShare <= 1)) throw new DataError('min_share must be between 0 and 1');
    return compareChains(comp, reg, spec, {
      vary: body.vary ?? 'auto',
      maxVariants: intParam(body.max_variants, 64, 1, 512, 'max_variants'),
      includeLocked: Boolean(body.include_locked),
      ...(minShare !== undefined ? { minShare } : {}),
    });
  });

  // Simulator plan for the chain (the Python "send to planner"): {...chain spec, hours}
  router.post('/api/chain/plan', async (req) => {
    const body = await req.json();
    const { comp, reg } = await ctx(req);
    const spec = parseSpec(body, comp);
    const hours = Number(body.hours ?? 8);
    if (!(hours > 0 && hours <= 720)) throw new DataError('hours must be > 0 and <= 720');
    const ev = evaluate(comp, reg, spec);
    return ev.an.emitPlan(ev.r, hours, '');
  });

  // ---------------------------------------------------------------- rankings / upgrades
  router.get('/api/rank', async (req) => {
    const skill = skillParam(req.query.skill);
    const top = intParam(req.query.top, 30, 1, 5000, 'top');
    const includeLocked = truthy(req.query.include_locked);
    const optional = req.query.optional_inputs === 'expand' ? 'expand' : 'fixed';
    const rows = await req.state.memo(`rank:${optional}`, async () => {
      const { comp, reg } = await ctx(req);
      return rankAll(comp, reg, { optional });
    });
    return rows.filter((r) => (includeLocked || !r.locked) && (!skill || r.skill === skill)).slice(0, top);
  });

  router.get('/api/upgrades', async (req) => {
    const skill = skillParam(req.query.skill);
    const all = truthy(req.query.all);
    const optional = req.query.optional_inputs === 'expand' ? 'expand' : 'fixed';
    return req.state.memo(`upgrades:${skill}:${all}:${optional}`, async () => {
      const comp = await req.state.compiled();
      return allUpgrades(req.state.registry(), comp.player, { skills: skill ? [skill] : null, comp, onlyAvailable: !all, optional });
    });
  });

  // ---------------------------------------------------------------- Monte Carlo
  router.post('/api/simulate/activity', async (req) => {
    const body = await req.json();
    if (!body.action_id) throw new DataError('action_id is required');
    const { comp, reg } = await ctx(req);
    return simulateActivity(comp, reg, body.action_id, { hours: body.hours ?? 8, runs: body.runs ?? 500, seed: body.seed ?? null });
  });

  router.post('/api/simulate/chain', async (req) => {
    const body = await req.json();
    const { comp, reg } = await ctx(req);
    const spec = parseSpec(body, comp);
    return simulateChain(comp, reg, spec, { hours: body.hours ?? 8, runs: body.runs ?? 500, seed: body.seed ?? null });
  });

  // Plan simulator: {plan, runs?: 0 (expected) | n (Monte Carlo, rolls every action), seed?}
  router.post('/api/simulate/plan', async (req) => {
    const body = await req.json();
    if (!body.plan || !Array.isArray(body.plan.steps)) throw new DataError('plan with a steps list is required');
    const runs = intParam(body.runs, 0, 0, 200, 'runs');
    const seed = intParam(body.seed, 0, 0, 2 ** 31, 'seed');
    const { comp } = await ctx(req);
    const out = (r) => ({
      total_s: r.totalS, active_s: r.activeS, net_gold: r.netGold, gold_per_hour: r.goldPerMin * 60,
      xp_per_hour: r.perHour(r.xp), produced: r.produced, inventory: r.inventory, passive: r.passive, steps: r.steps,
    });
    if (!runs) return { mode: 'expected', result: out(new Simulator(comp.data).run(body.plan)) };
    const s = runMonteCarlo(comp.data, null, body.plan, runs, seed);
    return { mode: 'monte_carlo', runs, mean_gold_per_hour: s.mean_gpm * 60, std_gold_per_hour: s.stdev_gpm * 60,
      p5_gold_per_hour: s.p5_gpm * 60, p95_gold_per_hour: s.p95_gpm * 60, mean_xp_per_hour: s.mean_xp_per_hour,
      sample: out(s.results[0]) };
  });
}

