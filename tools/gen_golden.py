"""Golden values from the Python reference (melvor_sim) for server/test/engine.test.js.
Run from the project root: ../.venv/Scripts/python <this file>"""
import hashlib, json, shutil, time
from pathlib import Path
from melvor_sim.game.registry import Registry, SKILLS
from melvor_sim.game.player import Player
from melvor_sim.game.compile import compile_game
from melvor_sim.game.upgrades import all_upgrades
from melvor_sim.chain import ChainAnalyzer, ChainError

ROOT = Path('.').resolve()
FIX = ROOT / 'server' / 'test' / 'fixtures'
gd = ROOT / 'gamedata' / 'MelvorBase.json'
shutil.copy(ROOT / 'player.json', FIX / 'engine_player.json')
reg = Registry(gd)
p = Player.load(FIX / 'engine_player.json')
c = compile_game(reg, p)
an = ChainAnalyzer(c.data)

def res(r):
    return {"root_action": r.root_action, "gold_per_hour": r.gold_per_hour, "bottleneck": r.bottleneck,
            "units_per_hour": r.units_per_hour, "actions_per_hour": r.actions_per_hour,
            "buy_cost": r.buy_cost, "output_value": r.output_value, "byproduct_value": r.byproduct_value,
            "xp_per_hour": r.xp_per_hour(), "active_s": r.active_s}

chains = {}
picked = ['fletching:EmeraldBolts', 'smithing:HeadlessBoltPack', 'smithing:HeadlessBolts', 'fishing:CalmShallows',
          'cooking:Shrimp', 'herblore:FishingPotionP1A', 'smithing:SteelPlatebody', 'crafting:Emerald']
for s in SKILLS:
    acts = [a for a in c.actions.values() if a.skill == s.lower()]
    un = [a for a in acts if not a.locked]
    for a in (un[:2] + un[-1:] + acts[-1:]):
        if a.id not in picked:
            picked.append(a.id)
for aid in picked:
    try:
        chains[aid] = res(an.analyze_action(aid))
    except ChainError as e:
        chains[aid] = {"error": str(e)}
items = {}
for iid in ['EmeraldBolts', 'HeadlessBolts', 'SteelBar', 'Emerald', 'AirRune', 'Shrimp']:
    try:
        items[iid] = res(an.analyze(iid))
    except ChainError as e:
        items[iid] = {"error": str(e)}
rank = [{"root_action": r.root_action, "target": r.target, "gold_per_hour": r.gold_per_hour}
        for r in an.rank()[:25]]
reports = {}
for s in ['Fishing', 'Smithing', 'Farming', 'Thieving']:
    reports[s] = [{"action_id": r.action_id, "xp_per_hour": r.xp_per_hour, "gold_per_hour_raw": r.gold_per_hour_raw,
                   "chain_gold_per_hour": r.chain_gold_per_hour, "chain_bottleneck": r.chain_bottleneck}
                  for r in an.skill_report(s.lower())]
t = time.time()
ups = [{"id": u.id, "kind": u.kind, "gain_per_hour": u.gain_per_hour, "payback_hours": u.payback_hours, "cost": u.cost}
       for u in all_upgrades(reg, p, ['Fishing', 'Smithing', 'Farming'], comp=c)]
print('upgrades', time.time() - t)
out = {
    "_note": "Golden values from the Python reference melvor_sim (expand mode). Regenerate after a game patch.",
    "gamedata_sha1": hashlib.sha1(gd.read_bytes()).hexdigest(),
    "actions": {a.id: {"interval_s": a.interval_s, "xp": a.xp, "inputs": a.inputs, "outputs": a.outputs,
                       "locked": a.locked, "level_req": a.level_req, "optional": sorted(a.optional_inputs)}
                for a in c.actions.values()},
    "producers": c.data.producers,
    "bought": sorted(c.data.bought),
    "chains": chains, "items": items, "rank": rank, "reports": reports, "upgrades": ups,
}
(FIX / 'engine_golden.json').write_text(json.dumps(out), encoding='utf-8')
print(len(out['actions']), len(chains), (FIX / 'engine_golden.json').stat().st_size)
