"""Upgrade payback: hours of extra gold needed to cover an upgrade's price.

Shop upgrades: the skill's best full-chain gold/h (every input produced or bought,
only chains available with the current setup) is computed with and without the
purchase. Gain = after - before; payback = gold cost / gain.

Farming plots: one more plot earns the best available crop's full-chain gold/h
per plot.

Item costs of upgrades (bars, logs) are listed but not converted to gold.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Dict, List, Optional, Tuple

from ..chain import ChainAnalyzer, ChainError
from .compile import Compiled, compile_game, with_skill_recompiled
from .player import Player
from .registry import Registry, gold_cost, strip
from .skills import CompiledAction

CANDIDATES = 12   # actions per skill evaluated through the full chain


@dataclass
class Upgrade:
    kind: str               # "shop" | "plot"
    id: str
    name: str
    skill: str
    cost: float
    other_costs: Dict[str, float]
    available: bool
    reason: str
    gain_per_hour: float
    payback_hours: Optional[float]
    best_before: str = ""
    best_after: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


def _raw(a: CompiledAction, data) -> float:
    if a.interval_s <= 0:
        return 0.0
    out = sum(q * data.items[k].sell_price for k, q in a.outputs.items() if k in data.items and data.items[k].sellable)
    inp = 0.0
    for k, q in a.inputs.items():
        it = data.items.get(k)
        if it:
            inp += q * (it.buy_price if it.buy_price is not None else it.sell_price)
    return (out - inp) * 3600 / a.interval_s


def best_chain(comp: Compiled, skill: str, pool: Optional[str] = None, per_slot: bool = False) -> Tuple[float, str]:
    """Best full-chain gold/h among available actions of a skill (or slot pool)."""
    acts = [a for a in comp.actions.values()
            if a.skill == skill.lower() and not a.locked and (pool is None or a.slot_pool == pool)]
    acts.sort(key=lambda a: _raw(a, comp.data), reverse=True)
    an = ChainAnalyzer(comp.data, value_byproducts=False)   # count the skill's own products only
    best, name = 0.0, "-"
    for a in acts[:CANDIDATES]:
        try:
            r = an.analyze_action(a.id)
        except ChainError:
            continue
        if any(comp.actions[x].locked for x in r.action_counts):
            continue
        g = r.gold_per_hour
        if per_slot and a.slot_pool:
            g = g / max(1, comp.data.pool_capacity(a.slot_pool))
        if g > best:
            best, name = g, a.name
    return best, name


def shop_upgrades(reg: Registry, p: Player, comp: Compiled, skills: Optional[List[str]] = None,
                  only_available: bool = True) -> List[Upgrade]:
    out: List[Upgrade] = []
    base: Dict[str, Tuple[float, str]] = {}
    for sp in reg.shop_upgrades():
        sid = sp["Id"]
        skill = reg.shop_skill(sp)
        if not skill or (skills and skill not in skills) or p.owns(sid):
            continue
        bonuses = ((sp.get("Provides") or {}).get("Bonuses") or {})
        if not (bonuses.get("Component") or bonuses.get("Global")):
            continue
        available = p.meets(sp.get("Requirements"))
        if only_available and not available:
            continue
        cost = gold_cost(sp.get("Costs"))
        other = {strip(i["Item"]): float(i["Quantity"]) for i in (sp.get("Costs") or {}).get("Items") or []}
        if skill not in base:
            base[skill] = best_chain(comp, skill)
        before, bname = base[skill]
        after_comp = with_skill_recompiled(comp, reg, p, skill, p.stat_block(reg, extra_shop=[sid]))
        after, aname = best_chain(after_comp, skill)
        gain = after - before
        out.append(Upgrade("shop", sid, sp.get("DisplayName", sid), skill, cost, other, available,
                           "" if available else "requirements not met", gain,
                           (cost / gain) if gain > 1e-6 and cost > 0 else None, bname, aname))
    return out


def plot_upgrades(reg: Registry, p: Player, comp: Compiled, only_available: bool = True) -> List[Upgrade]:
    out: List[Upgrade] = []
    for cat in reg.farming_categories():
        cid = cat["Id"]
        plots = reg.farming_plots(cid)
        owned = int(p.plots.get(cid, 0))
        if owned >= len(plots):
            continue
        nxt = plots[owned]
        available = p.meets(nxt.get("Requirements"))
        if only_available and not available:
            continue
        pool = f"plots:{cid}"
        if owned == 0:   # evaluate as if the first plot existed
            trial = Player(**{**p.to_dict(), "plots": {**p.plots, cid: 1}})
            # full compile: seeds often come from bank openables and shop trades, which a
            # skill-restricted compile leaves out (the chain would fail and report 0 gold/h)
            c2 = compile_game(reg, trial)
            gain, name = best_chain(c2, "Farming", pool, per_slot=True)
        else:
            gain, name = best_chain(comp, "Farming", pool, per_slot=True)
        cost = gold_cost(nxt.get("Costs"))
        out.append(Upgrade(
            "plot", nxt["Id"], nxt.get("DisplayName", nxt["Id"]), "Farming", cost,
            {strip(i["Item"]): float(i["Quantity"]) for i in (nxt.get("Costs") or {}).get("Items") or []},
            available, "" if available else "requirements not met", gain,
            (cost / gain) if gain > 1e-6 and cost > 0 else None, f"crop: {name}", f"crop: {name}"))
    return out


def all_upgrades(reg: Registry, p: Player, skills: Optional[List[str]] = None, comp: Optional[Compiled] = None,
                 only_available: bool = True) -> List[Upgrade]:
    comp = comp or compile_game(reg, p)
    ups = shop_upgrades(reg, p, comp, skills, only_available)
    if not skills or "Farming" in skills:
        ups += plot_upgrades(reg, p, comp, only_available)
    return sorted(ups, key=lambda u: (not u.available, u.payback_hours if u.payback_hours is not None else 1e18))
