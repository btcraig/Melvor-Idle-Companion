"""Player setup: levels, purchases, mastery ranks, gear, bait, compost, plots, astrology, pets.

Stored as JSON (player.json). Everything here feeds the bonus engine or a skill engine.
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Dict, List, Optional

from ..models import level_for_xp, xp_for_level
from .bonuses import Bonus, StatBlock, parse_bonus_list, parse_bonuses
from .registry import NS, SKILLS, Registry, strip

DEFAULT_PLAYER = Path(__file__).resolve().parent.parent.parent / "player.json"
PERCENT_BONFIRE_STATS = {"IncreasedProductChance"}   # bonfire stats written in percent, not fractions


@dataclass
class Player:
    levels: Dict[str, int] = field(default_factory=dict)            # skill -> level
    mastery_rank: Dict[str, int] = field(default_factory=dict)      # skill -> rank number 1..7
    shop: List[str] = field(default_factory=list)                   # owned ShopPurchase ids
    toolbelt: Dict[str, List[str]] = field(default_factory=dict)    # skill -> equipped toolbelt item ids
    equipment: List[str] = field(default_factory=list)              # worn equipment item ids
    pets: List[str] = field(default_factory=list)
    astrology_nodes: List[str] = field(default_factory=list)        # unlocked AstrologyNode ids
    plots: Dict[str, int] = field(default_factory=dict)             # farming category -> plots owned
    compost: Dict[str, str] = field(default_factory=dict)           # farming category -> compost item id ("" = none)
    watering: Dict[str, bool] = field(default_factory=dict)         # farming category -> watered
    farming_automated: Dict[str, bool] = field(default_factory=dict)  # farming category -> farmhand automation on
    ranch_animals: Dict[str, int] = field(default_factory=dict)     # ranching animal id -> animals kept
    bait: Dict[str, str] = field(default_factory=dict)              # "Fishing"/"Hunting" -> bait item id
    bonfire: str = ""                                               # active FiremakingBonfire id
    ranching_happiness: float = 1.0
    hunting_size: float = 1.0                                       # average size multiplier
    custom_bonuses: List[dict] = field(default_factory=list)        # {"stats_type","name","value","skill"}
    price_overrides: Dict[str, Dict[str, float]] = field(default_factory=dict)  # item -> {"sell":x,"buy":y}

    # ------------------------------------------------------------ persist
    @classmethod
    def load(cls, path: Path | str = DEFAULT_PLAYER) -> "Player":
        p = Path(path)
        if not p.exists():
            return cls.default()
        raw = json.loads(p.read_text(encoding="utf-8"))
        known = {f for f in cls.__dataclass_fields__}
        return cls(**{k: v for k, v in raw.items() if k in known})

    @classmethod
    def default(cls) -> "Player":
        return cls(levels={s: 1 for s in SKILLS}, mastery_rank={s: 1 for s in SKILLS}, plots={"Allotments": 1})

    def save(self, path: Path | str = DEFAULT_PLAYER) -> None:
        Path(path).write_text(json.dumps(asdict(self), indent=2), encoding="utf-8")

    def to_dict(self) -> dict:
        return asdict(self)

    # ------------------------------------------------------------- helpers
    def level(self, skill: str) -> int:
        return int(self.levels.get(skill, 1))

    def owns(self, purchase: str) -> bool:
        return strip(purchase) in self.shop

    def meets(self, reqs: Optional[list]) -> bool:
        """Level and shop requirements only (quests/items treated as met)."""
        for r in reqs or []:
            t = strip(r.get("Type"))
            d = r.get("Data") or {}
            if d.get("IsOr"):
                continue
            if t == "Level":
                skill = strip((d.get("Component") or {}).get("Entity"))
                if skill in SKILLS and self.level(skill) < int(d.get("Level", 1)):
                    return False
            elif t == "ShopPurchase":
                if not self.owns(d.get("ShopPurchase", "")):
                    return False
        return True

    # ------------------------------------------------------------- bonuses
    def stat_block(self, reg: Registry, extra_shop: Optional[List[str]] = None,
                   skip_shop: Optional[str] = None) -> StatBlock:
        sb = StatBlock()
        owned = set(self.shop) | set(extra_shop or [])
        if skip_shop:
            owned.discard(skip_shop)
        for sid in owned:
            sp = reg.shop.get(sid)
            if sp:
                sb.add(parse_bonuses((sp.get("Provides") or {}).get("Bonuses"), f"shop:{sid}"))
        for skill in SKILLS:
            rank = int(self.mastery_rank.get(skill, 1))
            for idx, b in reg.mastery_bonuses(skill):
                if idx <= rank - 1:
                    sb.add(parse_bonuses((b.get("Rewards") or {}).get("Bonuses"), f"mastery:{b['Id']}"))
        worn = set(self.equipment)
        for skill, ids in self.toolbelt.items():
            for iid in ids:
                it = reg.items.get(iid)
                tb = it.capabilities.get(NS + "Toolbelt") if it else None
                if tb:
                    sb.add(parse_bonuses(tb.get("Bonuses"), f"toolbelt:{iid}"))
                worn.add(iid)
        for iid in self.equipment:
            it = reg.items.get(iid)
            eq = it.capabilities.get(NS + "Equipment") if it else None
            if eq:
                sb.add(parse_bonuses(eq.get("Bonuses"), f"equipment:{iid}"))
        for es in reg.all("EquipmentSetBonus"):
            n = sum(1 for i in es.get("Items") or [] if strip(i) in worn)
            for tier in es.get("Bonuses") or []:
                if n >= int(tier.get("ItemCount", 99)):
                    sb.add(parse_bonuses(tier.get("Modifiers"), f"set:{es['Id']}"))
        for pid in self.pets:
            pet = reg.obj("Pet", pid)
            if pet:
                sb.add(parse_bonuses(pet.get("Bonuses"), f"pet:{pid}"))
        unlocked = set(self.astrology_nodes)
        for nid in unlocked:
            node = reg.obj("AstrologyNode", nid)
            if node:
                sb.add(parse_bonuses(node.get("Bonuses"), f"astrology:{nid}"))
        for con in reg.all("AstrologyConstellation"):
            minors = [strip(m) for m in con.get("MinorNodes") or []]
            n = sum(1 for m in minors if m in unlocked)
            for _ in range(n):
                sb.add(parse_bonuses(con.get("PerMinorNodeBonuses"), f"constellation:{con['Id']}"))
        if self.bonfire:
            bf = reg.obj("FiremakingBonfire", self.bonfire)
            if bf:
                # Bonfires state IncreasedProductChance in percent (10 = +10%); every other source
                # (e.g. toolbelt Blackstone 0.1) uses fractions. Normalise here so sums stay consistent.
                sb.add(replace(b, value=b.value / 100.0) if b.name in PERCENT_BONFIRE_STATS else b
                       for b in parse_bonuses(bf.get("Bonuses"), f"bonfire:{self.bonfire}"))
        for c in self.custom_bonuses:
            sb.add([Bonus(c["stats_type"], c["name"], float(c["value"]), c.get("skill"), None, (), c.get("item"),
                          "custom")])
        return sb

    def bait_bonuses(self, reg: Registry, skill: str) -> List[Bonus]:
        iid = self.bait.get(skill)
        it = reg.items.get(iid) if iid else None
        cap = it.capabilities.get(NS + "FishingBait") if it else None
        return parse_bonuses(cap.get("Bonuses"), f"bait:{iid}") if cap else []

    def compost_bonuses(self, reg: Registry, category: str) -> List[Bonus]:
        iid = self.compost.get(category)
        it = reg.items.get(iid) if iid else None
        cap = it.capabilities.get(NS + "Compost") if it else None
        return parse_bonus_list(cap.get("CompostModifierTemplate"), f"compost:{iid}") if cap else []
