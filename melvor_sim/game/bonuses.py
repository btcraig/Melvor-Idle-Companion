"""Modifier ("bonus") engine.

Every bonus in the game data looks like
    {"Stat": {"StatsType": "MelvorBase:FishingAction", "Name": "DoublingChance"},
     "Value": 0.05,
     "LocalContext": {"Component": {"Entity": "MelvorBase:Fishing", "Component": "Action"},
                      "Recipe": ..., "Category": ..., "Location": ..., "Item": ..., "Plot": ...}}

A bonus applies to an action when its Entity is the action's skill and every
non-null context key (Recipe, Category, Location, Subcategory, Item, Plot, ...)
matches the action's context. Values for the same stat are summed.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Tuple

from .registry import strip

CTX_KEYS = ("Recipe", "Category", "Subcategory", "Location", "Plot", "Constellation", "Tool", "Area", "Event")
WILDCARD = {"Placeholder"}


@dataclass(frozen=True)
class Bonus:
    stats_type: str        # e.g. "FishingAction", "Experience"
    name: str              # e.g. "DoublingChance"
    value: float
    entity: Optional[str]  # skill, e.g. "Fishing"
    component: Optional[str]
    ctx: Tuple[Tuple[str, str], ...] = ()
    item: Optional[str] = None
    source: str = ""

    def matches(self, skill: Optional[str], ctx: Dict[str, Optional[str]]) -> bool:
        if self.entity and skill and self.entity != skill:
            return False
        for k, v in self.ctx:
            if v in WILDCARD:
                continue
            if ctx.get(k) != v:
                return False
        return True


def parse_bonus_list(lst: Optional[Iterable[dict]], source: str) -> List[Bonus]:
    out: List[Bonus] = []
    for b in lst or []:
        st = b.get("Stat") or {}
        if "StatsType" not in st:
            continue
        lc = b.get("LocalContext") or {}
        comp = lc.get("Component") or {}
        ctx = tuple((k, strip(lc[k])) for k in CTX_KEYS if lc.get(k))
        out.append(Bonus(
            stats_type=strip(st["StatsType"]), name=st["Name"], value=float(b.get("Value") or 0),
            entity=strip(comp.get("Entity")), component=comp.get("Component"),
            ctx=ctx, item=strip(lc.get("Item")), source=source,
        ))
    return out


GLOBAL_MAP = {"GlobalPercentXpGained": ("Experience", "PercentXPGained"),
              "GlobalPercentActionInterval": ("Global", "PercentInterval")}


def parse_bonuses(block: Optional[dict], source: str) -> List[Bonus]:
    """Parse a {"Global": [...], "Component": [...]} block."""
    if not block:
        return []
    out = parse_bonus_list(block.get("Component"), source)
    for g in block.get("Global") or []:
        m = GLOBAL_MAP.get(g.get("StatGroup"))
        if m:
            # global values are written in percent (2 = +2%)
            out.append(Bonus(m[0], m[1], float(g.get("Value") or 0) / 100.0, None, None, (), None, source))
    return out


@dataclass
class StatBlock:
    bonuses: List[Bonus] = field(default_factory=list)

    def add(self, more: Iterable[Bonus]) -> None:
        self.bonuses.extend(more)

    def get(self, stats_type: str, name: str, skill: Optional[str], ctx: Optional[Dict[str, Optional[str]]] = None,
            item: Optional[str] = None, any_item: bool = False) -> float:
        ctx = ctx or {}
        total = 0.0
        for b in self.bonuses:
            if b.name != name or b.stats_type != stats_type:
                continue
            if not any_item and b.item and b.item != item:
                continue
            if b.matches(skill, ctx):
                total += b.value
        return total

    def xp_mult(self, skill: str, ctx: Optional[Dict[str, Optional[str]]] = None) -> float:
        return 1.0 + self.get("Experience", "PercentXPGained", skill, ctx)

    def global_interval(self) -> float:
        return self.get("Global", "PercentInterval", None)

    def sources(self, skill: Optional[str] = None) -> Dict[str, List[str]]:
        out: Dict[str, List[str]] = defaultdict(list)
        for b in self.bonuses:
            if skill is None or b.entity in (None, skill):
                label = f"{b.name} {b.value:+g}" + (f" [{b.item}]" if b.item else "") + \
                        ("".join(f" {k}={v}" for k, v in b.ctx))
                out[b.source].append(label)
        return dict(out)
