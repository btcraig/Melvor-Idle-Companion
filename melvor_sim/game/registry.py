"""Read-only view over the extracted Melvor Idle 2 data package (MelvorBase.json)."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from functools import cached_property
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .extract import GAMEDATA_DIR

NS = "MelvorBase:"

SKILLS = [
    "Woodcutting", "Mining", "Fishing", "Farming", "Thieving", "Ranching", "Hunting", "Agility", "Astrology",
    "Smithing", "Crafting", "Fletching", "Runecrafting", "Beastcrafting", "Cooking", "Herblore", "Firemaking",
]
GATHERING = SKILLS[:9]
ARTISAN = ["Smithing", "Crafting", "Fletching", "Runecrafting", "Beastcrafting"]

RECIPE_TYPES = {
    "Woodcutting": "WoodcuttingRecipe", "Mining": "MiningRecipe", "Fishing": "FishingRecipe",
    "Farming": "FarmingRecipe", "Thieving": "ThievingRecipe", "Ranching": "RanchingAnimal",
    "Hunting": "HuntingAnimal", "Agility": "AgilityCourse", "Astrology": "AstrologyConstellation",
    "Cooking": "CookingRecipe", "Herblore": "HerbloreRecipe", "Firemaking": "FiremakingRecipe",
    **{s: "ArtisanRecipe" for s in ARTISAN},
}
CONFIG_RECIPE_KEY = {"Ranching": "Animals", "Hunting": "Animals", "Agility": "Courses", "Astrology": "Constellations"}


def strip(ref: Optional[str]) -> Optional[str]:
    if ref is None:
        return None
    return ref.split(":", 1)[1] if ":" in ref else ref


def display(name: Any) -> str:
    if isinstance(name, dict):
        return name.get("Singular") or name.get("Plural") or ""
    return str(name or "")


@dataclass
class ItemInfo:
    id: str
    name: str
    sell_price: float
    capabilities: Dict[str, Any] = field(default_factory=dict)

    @property
    def toolbelt_slot(self) -> Optional[str]:
        tb = self.capabilities.get(NS + "Toolbelt")
        return strip(tb.get("FitsInSlot")) if tb else None


def gold_cost(costs: Optional[dict]) -> float:
    if not costs:
        return 0.0
    return sum(c["Quantity"] for c in costs.get("Currencies") or [] if strip(c["Currency"]) == "GoldPieces")


def item_costs(costs: Optional[dict]) -> Dict[str, float]:
    return {strip(i["Item"]): float(i["Quantity"]) for i in (costs or {}).get("Items") or []}


def level_req(reqs: Optional[list], skill: str) -> int:
    lvl = 1
    for r in reqs or []:
        if strip(r.get("Type")) == "Level":
            d = r.get("Data", {})
            if strip(d.get("Component", {}).get("Entity")) == skill:
                lvl = max(lvl, int(d.get("Level", 1)))
    return lvl


def other_level_reqs(reqs: Optional[list], skill: str) -> List[Tuple[str, int]]:
    out = []
    for r in reqs or []:
        if strip(r.get("Type")) == "Level":
            d = r.get("Data", {})
            ent = strip(d.get("Component", {}).get("Entity"))
            if ent != skill:
                out.append((ent, int(d.get("Level", 1))))
    return out


def shop_reqs(reqs: Optional[list]) -> List[str]:
    return [strip(r["Data"]["ShopPurchase"]) for r in reqs or []
            if strip(r.get("Type")) == "ShopPurchase" and r.get("Data", {}).get("ShopPurchase")]


class Registry:
    def __init__(self, path: Path | str = GAMEDATA_DIR / "MelvorBase.json"):
        self.path = Path(path)
        if not self.path.exists():
            raise FileNotFoundError(
                f"{self.path} not found. Run: python -m melvor_sim extract --game \"<Melvor Idle 2 folder>\"")
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        self.raw = raw
        self.objects: Dict[str, Dict[str, dict]] = {}
        for k, v in raw["Objects"].items():
            lst = list(v.values()) if isinstance(v, dict) else v
            self.objects[k] = {o["Id"]: o for o in lst if isinstance(o, dict) and "Id" in o}
        self.config: Dict[str, dict] = {strip(k): v for k, v in raw.get("EntityConfig", {}).items()}

    # -------------------------------------------------------------- basics
    def obj(self, kind: str, ref: Optional[str]) -> Optional[dict]:
        return self.objects.get(kind, {}).get(strip(ref)) if ref else None

    def all(self, kind: str) -> List[dict]:
        return list(self.objects.get(kind, {}).values())

    @cached_property
    def items(self) -> Dict[str, ItemInfo]:
        out = {}
        for iid, o in self.objects["Item"].items():
            sells = o.get("SellsFor") or {}
            price = float(sells.get("Quantity", 0)) if strip(sells.get("Currency")) == "GoldPieces" else 0.0
            out[iid] = ItemInfo(iid, display(o.get("DisplayName")) or iid, price, o.get("Capabilities") or {})
        return out

    def item_name(self, iid: str) -> str:
        it = self.items.get(iid)
        return it.name if it else iid

    def config_ids(self, skill: str, key: str) -> List[str]:
        return [strip(e["Id"]) for e in self.config.get(skill, {}).get(key, []) or []]

    # ------------------------------------------------------------- recipes
    def recipes(self, skill: str) -> List[dict]:
        kind = RECIPE_TYPES[skill]
        key = CONFIG_RECIPE_KEY.get(skill, "Recipes")
        ids = self.config_ids(skill, key)
        pool = self.objects.get(kind, {})
        if ids:
            return [pool[i] for i in ids if i in pool]
        return list(pool.values())

    # ---------------------------------------------------------------- shop
    @cached_property
    def shop(self) -> Dict[str, dict]:
        return self.objects.get("ShopPurchase", {})

    @cached_property
    def item_buy_prices(self) -> Dict[str, float]:
        """Gold-only shop purchases that give exactly one item type -> gold per item."""
        out: Dict[str, float] = {}
        for sp in self.shop.values():
            prov = (sp.get("Provides") or {}).get("Items") or []
            costs = sp.get("Costs") or {}
            if len(prov) == 1 and not costs.get("Items") and gold_cost(costs) > 0:
                iid = strip(prov[0]["Item"])
                per = gold_cost(costs) / max(1.0, float(prov[0]["Quantity"]))
                out[iid] = min(per, out.get(iid, per))
        return out

    def shop_skill(self, sp: dict) -> Optional[str]:
        sub = strip(sp.get("Subcategory")) or ""
        for s in SKILLS:
            if sub.startswith(s) or sub.startswith("AgilityMark" + s):
                return s
        for b in ((sp.get("Provides") or {}).get("Bonuses") or {}).get("Component") or []:
            ent = strip(((b.get("LocalContext") or {}).get("Component") or {}).get("Entity"))
            if ent in SKILLS:
                return ent
        return None

    def shop_upgrades(self, skill: Optional[str] = None) -> List[dict]:
        """Shop purchases that grant bonuses or unlock automation/capacity (not plain item buys)."""
        out = []
        for sp in self.shop.values():
            prov = sp.get("Provides") or {}
            has_bonus = bool((prov.get("Bonuses") or {}).get("Component") or (prov.get("Bonuses") or {}).get("Global"))
            if not has_bonus and prov.get("Items"):
                continue
            if skill and self.shop_skill(sp) != skill:
                continue
            out.append(sp)
        return out

    # ------------------------------------------------------------- mastery
    def mastery_ranks(self, skill: str) -> List[dict]:
        return [self.objects["MasteryGuildRank"][i] for i in self.config_ids(skill, "MasteryGuildRanks")
                if i in self.objects.get("MasteryGuildRank", {})]

    def mastery_bonuses(self, skill: str) -> List[Tuple[int, dict]]:
        """(required rank index, bonus object) for the skill."""
        ranks = [r["Id"] for r in self.mastery_ranks(skill)]
        out = []
        for bid in self.config_ids(skill, "MasteryGuildBonuses"):
            b = self.objects.get("MasteryGuildBonus", {}).get(bid)
            if not b:
                continue
            idx = 0
            for r in b.get("Requirements") or []:
                rank = strip((r.get("Data") or {}).get("Rank"))
                if rank in ranks:
                    idx = ranks.index(rank)
            out.append((idx, b))
        return out

    # ------------------------------------------------------------- farming
    def farming_categories(self) -> List[dict]:
        ids = self.config_ids("Farming", "Categories")
        cats = self.objects.get("FarmingCategory", {})
        return [cats[i] for i in ids if i in cats]

    def farming_plots(self, category: str) -> List[dict]:
        return [p for p in self.objects.get("FarmingPlot", {}).values() if strip(p.get("Category")) == category]

    # -------------------------------------------------------------- toolbelt
    def toolbelt_slots(self, skill: str) -> List[str]:
        return self.config_ids(skill, "ToolbeltSlots")

    def toolbelt_items(self, slot: str) -> List[ItemInfo]:
        return [it for it in self.items.values() if it.toolbelt_slot == slot]

    def items_with_capability(self, cap: str) -> List[ItemInfo]:
        return [it for it in self.items.values() if NS + cap in it.capabilities]

    # ------------------------------------------------------------ astrology
    def constellation_nodes(self, constellation: dict) -> List[str]:
        ids: List[str] = []
        for key in ("MinorNodes", "MajorNodes", "StarNodes"):
            ids += [strip(x) for x in constellation.get(key) or []]
        return list(dict.fromkeys(ids))

    def node(self, nid: str) -> Optional[dict]:
        return self.objects.get("AstrologyNode", {}).get(nid) or self.objects.get("AstrologyStarNode", {}).get(nid)
