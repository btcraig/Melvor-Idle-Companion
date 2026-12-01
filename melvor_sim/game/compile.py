"""Compile real game data + player setup into the generic GameData used by the
chain analyzer, simulator and GUI."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Tuple

from ..data import GameData
from ..models import ACTIVE, PASSIVE, Action, Item, Profile, xp_for_level
from .bonuses import StatBlock
from .player import Player
from .registry import SKILLS, Registry
from .skills import ENGINES, GP, KNOWLEDGE, CompiledAction, openables, shop_conversions, toolbelt_consumption


@dataclass
class Compiled:
    data: GameData
    actions: Dict[str, CompiledAction]
    player: Player
    stat_block: StatBlock

    def unlocked(self, action_id: str) -> bool:
        a = self.actions.get(action_id)
        return bool(a) and not a.locked


def compile_actions(reg: Registry, p: Player, skills: Optional[Iterable[str]] = None,
                    sb: Optional[StatBlock] = None) -> List[CompiledAction]:
    sb = sb or p.stat_block(reg)
    out: List[CompiledAction] = []
    for skill in skills or SKILLS:
        acts = ENGINES[skill](reg, p, sb)
        toolbelt_consumption(reg, p, sb, skill, acts)
        out.extend(acts)
    if skills is None:
        out.extend(openables(reg, p, sb))
        out.extend(shop_conversions(reg, p, sb))
    return out


def _to_action(c: CompiledAction) -> Action:
    return Action(
        id=c.id, name=c.name, skill=c.skill, interval_s=max(0.001, c.interval_s),
        inputs={k: v for k, v in c.inputs.items() if v > 0},
        outputs={k: v for k, v in c.outputs.items() if v > 0},
        xp=c.xp, level_req=c.level_req, mode=PASSIVE if c.mode == "passive" else ACTIVE,
        slot_pool=c.slot_pool,
    )


def build_items(reg: Registry, p: Player) -> Dict[str, Item]:
    buy = dict(reg.item_buy_prices)
    items: Dict[str, Item] = {}
    for iid, it in reg.items.items():
        o = p.price_overrides.get(iid, {})
        items[iid] = Item(iid, it.name, float(o.get("sell", it.sell_price)), o.get("buy", buy.get(iid)))
    items[GP] = Item(GP, "Gold Pieces", 1.0, 1.0)
    items[KNOWLEDGE] = Item(KNOWLEDGE, "Astrology Knowledge", 0.0, None, sellable=False)
    return items


def slot_pools(reg: Registry, p: Player, actions: Iterable[CompiledAction]) -> Dict[str, int]:
    pools: Dict[str, int] = {}
    for c in actions:
        if not c.slot_pool:
            continue
        if c.slot_pool.startswith("plots:"):
            pools[c.slot_pool] = int(p.plots.get(c.slot_pool.split(":", 1)[1], 0))
        elif c.slot_pool.startswith("ranch:"):
            pools[c.slot_pool] = int(p.ranch_animals.get(c.slot_pool.split(":", 1)[1], 0))
        elif c.slot_pool == "grain_mill":
            pools[c.slot_pool] = 1 if p.owns("GrainMill") else 0
    return pools


GOLD_SECONDS = 3600 / 20000   # producer choice: 1 gold of purchases counts as this many seconds of effort
PASSIVE_WEIGHT = 0.1           # passive slot time is cheaper than player time


def choose_producers(actions: Dict[str, Action], compiled: Dict[str, CompiledAction],
                     items: Dict[str, Item], pools: Dict[str, int]) -> Tuple[Dict[str, str], frozenset]:
    """Default recipe per item: the cheapest way to obtain one unit.

    Cost = player seconds (passive slot time weighted down) plus purchases converted at
    GOLD_SECONDS per gold, relaxed over the whole recipe graph. Unlocked actions are used
    first; locked ones only for items that can neither be bought nor made with unlocked ones.

    Returns (item -> producing action, items not produced: cheaper to buy, or equipped
    consumables such as bait that nothing unlocked can make and no shop sells, which then
    come from the bank at their sell value).
    """
    cost: Dict[str, float] = {i: it.buy_price * GOLD_SECONDS for i, it in items.items() if it.buy_price is not None}
    prod: Dict[str, str] = {}

    def own_time(a: Action) -> float:
        if a.passive:
            cap = pools.get(a.pool, 1)
            return a.interval_s / max(1, cap) * PASSIVE_WEIGHT if cap > 0 else float("inf")
        return a.interval_s

    settled: set = set()       # items sourced without locked actions (made or bought)
    stock: set = set()
    for allow_locked in (False, True):
        if allow_locked:
            settled = set(cost)
            stock = {i for aid, c in compiled.items() if not c.locked
                     for i in c.optional_inputs if i not in settled}
        pool = [(aid, a) for aid, a in actions.items() if allow_locked or not compiled[aid].locked]
        for _ in range(40):
            changed = False
            for aid, a in pool:
                t = own_time(a)
                if t == float("inf"):
                    continue
                c = t
                optional = compiled[aid].optional_inputs
                for i, q in a.inputs.items():
                    ci = cost.get(i)
                    if ci is None:
                        if i in optional:
                            # An equipped potion nothing has priced yet (it may need this very
                            # output, e.g. glass -> vials -> potion): the action works without it.
                            continue
                        c = None
                        break
                    c += q * ci
                if c is None:
                    continue
                for o, q in a.outputs.items():
                    if q <= 0 or o in (GP, KNOWLEDGE):
                        continue
                    unit = c / q
                    if unit < cost.get(o, float("inf")) - 1e-12 and o not in settled:
                        cost[o] = unit
                        prod[o] = aid
                        changed = True
            if not changed:
                break
    # cheaper to buy than to make: buy (otherwise the chain would fall back to any producer)
    buy = frozenset(i for i, it in items.items() if it.buy_price is not None and i not in prod) | stock
    # items nobody can source: fall back to any producer (chain reports the gap)
    for aid, a in actions.items():
        for o in a.outputs:
            if o not in prod and o not in buy and o not in (GP, KNOWLEDGE):
                prod[o] = aid
    return prod, buy


def compile_game(reg: Registry, p: Player, skills: Optional[Iterable[str]] = None) -> Compiled:
    sb = p.stat_block(reg)
    comp = compile_actions(reg, p, skills, sb)
    compiled = {c.id: c for c in comp}
    items = build_items(reg, p)
    actions = {c.id: _to_action(c) for c in comp}
    pools = slot_pools(reg, p, comp)
    producers, buy = choose_producers(actions, compiled, items, pools)
    data = GameData(items, actions, producers, pools,
                    note="Generated from the Melvor Idle 2 game data package and your player setup.",
                    bought=buy | {GP})
    return Compiled(data, compiled, p, sb)


def profile_for(p: Player) -> Profile:
    return Profile({s.lower(): float(xp_for_level(int(l))) for s, l in p.levels.items()})


def with_skill_recompiled(comp: Compiled, reg: Registry, p: Player, skill: str, sb: StatBlock) -> Compiled:
    """Copy of comp with one skill's actions recompiled under a different stat block."""
    new_acts = ENGINES[skill](reg, p, sb)
    toolbelt_consumption(reg, p, sb, skill, new_acts)
    compiled = {k: v for k, v in comp.actions.items() if v.skill != skill.lower()}
    compiled.update({c.id: c for c in new_acts})
    actions = {k: v for k, v in comp.data.actions.items() if compiled[k].skill != skill.lower()}
    actions.update({c.id: _to_action(c) for c in new_acts})
    producers, buy = choose_producers(actions, compiled, comp.data.items, comp.data.slot_pools)
    data = GameData(comp.data.items, actions, producers, comp.data.slot_pools, comp.data.note, buy | {GP})
    return Compiled(data, compiled, p, sb)
