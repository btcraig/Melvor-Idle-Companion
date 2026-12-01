"""Core data models: items, actions, modifiers, player profile, XP curve."""
from __future__ import annotations

import math
from dataclasses import dataclass, field, fields, replace
from typing import Dict, Optional

Qty = Dict[str, float]

ACTIVE = "active"
PASSIVE = "passive"


@dataclass(frozen=True)
class Item:
    id: str
    name: str
    sell_price: float = 0.0
    buy_price: Optional[float] = None
    sellable: bool = True

    def to_dict(self) -> dict:
        d = {"name": self.name, "sell_price": self.sell_price}
        if self.buy_price is not None:
            d["buy_price"] = self.buy_price
        if not self.sellable:
            d["sellable"] = False
        return d


@dataclass(frozen=True)
class Action:
    """One repeatable skill action.

    mode 'active'  : occupies the player; one at a time; interval_s per action.
    mode 'passive' : runs in slots (e.g. Farming plots) alongside active work;
                     interval_s is the cycle time per slot; slot_pool groups
                     actions that share the same slots.
    """

    id: str
    name: str
    skill: str
    interval_s: float
    inputs: Qty = field(default_factory=dict)
    outputs: Qty = field(default_factory=dict)
    fail_outputs: Qty = field(default_factory=dict)
    xp: float = 0.0
    fail_xp: float = 0.0
    mastery_xp: float = 0.0
    success_chance: float = 1.0
    double_chance: float = 0.0
    preserve_chance: float = 0.0
    level_req: int = 1
    mode: str = ACTIVE
    slot_pool: str = ""

    @property
    def passive(self) -> bool:
        return self.mode == PASSIVE

    @property
    def pool(self) -> str:
        return self.slot_pool or self.id

    def expected_inputs(self) -> Qty:
        keep = 1.0 - self.preserve_chance
        return {k: v * keep for k, v in self.inputs.items()}

    def expected_outputs(self) -> Qty:
        out: Qty = {}
        s, mult = self.success_chance, 1.0 + self.double_chance
        for k, v in self.outputs.items():
            out[k] = out.get(k, 0.0) + v * s * mult
        for k, v in self.fail_outputs.items():
            out[k] = out.get(k, 0.0) + v * (1.0 - s)
        return out

    def expected_xp(self) -> float:
        return self.xp * self.success_chance + self.fail_xp * (1.0 - self.success_chance)

    def to_dict(self) -> dict:
        d: dict = {"name": self.name, "skill": self.skill, "interval_s": self.interval_s}
        defaults = Action("", "", "", 1.0)
        for f in ("inputs", "outputs", "fail_outputs", "xp", "fail_xp", "mastery_xp", "success_chance",
                  "double_chance", "preserve_chance", "level_req", "mode", "slot_pool"):
            v = getattr(self, f)
            if v != getattr(defaults, f):
                d[f] = v
        return d


def _clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


@dataclass(frozen=True)
class Modifier:
    """Bonuses for one skill ('*' = all skills). Chances are additive, mults multiplicative."""

    interval_mult: float = 1.0
    success_chance: float = 0.0
    double_chance: float = 0.0
    preserve_chance: float = 0.0
    xp_mult: float = 1.0
    mastery_xp_mult: float = 1.0

    @classmethod
    def from_dict(cls, d: dict) -> "Modifier":
        allowed = {f.name for f in fields(cls)}
        unknown = set(d) - allowed
        if unknown:
            raise ValueError(f"Unknown modifier keys {sorted(unknown)}; allowed: {sorted(allowed)}")
        return cls(**{k: float(v) for k, v in d.items()})


@dataclass
class ModifierSet:
    by_skill: Dict[str, Modifier] = field(default_factory=dict)
    sell_mult: float = 1.0
    slots: Dict[str, int] = field(default_factory=dict)   # slot pool -> capacity override

    @classmethod
    def from_dict(cls, d: Optional[dict]) -> "ModifierSet":
        d = dict(d or {})
        sell = float(d.pop("sell_mult", 1.0))
        slots = {k: int(v) for k, v in d.pop("slots", {}).items()}
        return cls({k.lower() if k != "*" else k: Modifier.from_dict(v) for k, v in d.items()}, sell, slots)

    def apply(self, a: Action) -> Action:
        mods = [self.by_skill[k] for k in ("*", a.skill) if k in self.by_skill]
        if not mods:
            return a
        interval, s, dbl, pres, xpm, mxm = (a.interval_s, a.success_chance, a.double_chance,
                                            a.preserve_chance, 1.0, 1.0)
        for m in mods:
            interval *= m.interval_mult
            s += m.success_chance
            dbl += m.double_chance
            pres += m.preserve_chance
            xpm *= m.xp_mult
            mxm *= m.mastery_xp_mult
        return replace(
            a,
            interval_s=interval,
            success_chance=_clamp01(s),
            double_chance=_clamp01(dbl),
            preserve_chance=_clamp01(pres),
            xp=a.xp * xpm,
            fail_xp=a.fail_xp * xpm,
            mastery_xp=a.mastery_xp * mxm,
        )


@dataclass
class Profile:
    """Player's current skill XP (for level gating and time-to-level)."""

    xp: Dict[str, float] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, d: Optional[dict]) -> "Profile":
        xp: Dict[str, float] = {}
        for skill, v in (d or {}).get("skills", {}).items():
            if isinstance(v, dict) and "xp" in v:
                xp[skill.lower()] = float(v["xp"])
            elif isinstance(v, dict) and "level" in v:
                xp[skill.lower()] = float(xp_for_level(int(v["level"])))
            else:
                xp[skill.lower()] = float(xp_for_level(int(v)))
        return cls(xp)

    def to_dict(self) -> dict:
        return {"skills": {k: {"xp": v, "level": level_for_xp(v)} for k, v in sorted(self.xp.items())}}

    def level(self, skill: str) -> int:
        return level_for_xp(self.xp.get(skill, 0.0))

    def can_do(self, a: Action) -> bool:
        return self.level(a.skill) >= a.level_req


# XP curve: RuneScape formula; matches the Melvor Idle 2 experience table (83 XP for level 2, 13,034,431 for 99).
LEVEL_CAP = 99


def xp_for_level(level: int) -> int:
    total = 0
    for lvl in range(1, max(1, min(level, LEVEL_CAP))):
        total += math.floor(lvl + 300 * 2 ** (lvl / 7))
    return math.floor(total / 4)


_XP_TABLE = [xp_for_level(l) for l in range(1, LEVEL_CAP + 1)]


def level_for_xp(xp: float) -> int:
    lvl = 1
    for i, req in enumerate(_XP_TABLE, start=1):
        if xp >= req:
            lvl = i
        else:
            break
    return lvl
