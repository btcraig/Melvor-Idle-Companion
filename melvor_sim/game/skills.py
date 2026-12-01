"""Per-skill engines: turn real game recipes + player setup into expected-value actions.

Each engine returns CompiledAction objects: one repeatable unit (a cut, a break,
a cast, a harvest, a brew, a heist, a course run, an animal-hour, ...) with its
average duration, expected inputs, expected outputs, XP and notes. Random parts
(doubling, rare drops, junk, burn chance, stuns, special items) are folded into
the expected quantities. Gold rewards are emitted as the pseudo-item "GP".

Formulas come from the game data plus the mechanics documented on the
Melvor Idle 2 wikis; the ones marked ASSUMPTION are not documented and are
best guesses.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Set

from .bonuses import StatBlock
from .player import Player
from .registry import NS, Registry, gold_cost, item_costs, level_req, strip

GP = "GP"                # pseudo-item: gold coins (sell price 1)
KNOWLEDGE = "AstrologyKnowledge"


@dataclass
class CompiledAction:
    id: str
    name: str
    skill: str
    interval_s: float
    inputs: Dict[str, float] = field(default_factory=dict)
    outputs: Dict[str, float] = field(default_factory=dict)
    xp: float = 0.0
    level_req: int = 1
    mode: str = "active"
    slot_pool: str = ""
    category: str = ""
    locked: bool = False
    notes: List[str] = field(default_factory=list)
    recipe_id: str = ""
    optional_inputs: Set[str] = field(default_factory=set)   # equipped consumables the action can do without


def _add(d: Dict[str, float], k: str, v: float) -> None:
    if v:
        d[k] = d.get(k, 0.0) + v


class Ctx:
    """Stat lookups for one skill/recipe context."""

    def __init__(self, sb: StatBlock, skill: str, stats_type: str, ctx: Dict[str, Optional[str]]):
        self.sb, self.skill, self.t, self.ctx = sb, skill, stats_type, ctx

    def __call__(self, name: str, item: Optional[str] = None, t: Optional[str] = None) -> float:
        return self.sb.get(t or self.t, name, self.skill, self.ctx, item=item)

    def xp(self) -> float:
        return self.sb.xp_mult(self.skill, self.ctx)


def _reqs_note(p: Player, reg: Registry, reqs, skill: str) -> List[str]:
    notes = []
    for r in reqs or []:
        t = strip(r.get("Type"))
        d = r.get("Data") or {}
        if d.get("IsOr"):
            continue
        if t == "Level":
            s = strip((d.get("Component") or {}).get("Entity"))
            if s != skill and p.level(s) < int(d.get("Level", 1)):
                notes.append(f"needs {s} {d.get('Level')}")
        elif t == "ShopPurchase" and not p.owns(d.get("ShopPurchase", "")):
            sp = reg.shop.get(strip(d.get("ShopPurchase")))
            notes.append(f"needs shop: {sp.get('DisplayName') if sp else strip(d.get('ShopPurchase'))}")
        elif t == "ToolbeltItemEquipped":
            notes.append(f"uses {reg.item_name(strip(d.get('Item')))} from toolbelt")
        elif t not in ("Level", "ShopPurchase") and t:
            notes.append(f"requires {t}")
    return notes


def _base(skill: str, r: dict, reg: Registry, p: Player, rid: Optional[str] = None) -> CompiledAction:
    rid = rid or r["Id"]
    lvl = level_req(r.get("Requirements"), skill)
    name = r.get("DisplayName")
    name = name.get("Singular") if isinstance(name, dict) else (name or rid)
    a = CompiledAction(id=f"{skill.lower()}:{rid}", name=name, skill=skill.lower(), interval_s=1.0,
                       level_req=lvl, category=strip(r.get("Category")) or "", recipe_id=rid)
    blockers = _reqs_note(p, reg, r.get("Requirements"), skill)
    if "quest" in (a.category or "").lower():
        blockers.append("needs quest-only (quest node/recipe)")
    a.locked = p.level(skill) < lvl or any(n.startswith("needs") for n in blockers)
    a.notes += blockers
    return a


def _ctx(r: dict, **extra) -> Dict[str, Optional[str]]:
    c = {"Recipe": r.get("Id"), "Category": strip(r.get("Category")), "Subcategory": strip(r.get("Subcategory"))}
    c.update(extra)
    return c


def _global(sb: StatBlock) -> float:
    return max(0.05, 1.0 + sb.global_interval())


# ------------------------------------------------------------------ gathering
def woodcutting(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for r in reg.recipes("Woodcutting"):
        a = _base("Woodcutting", r, reg, p)
        s = Ctx(sb, "Woodcutting", "WoodcuttingAction", _ctx(r))
        hit_ms = (r["BaseInterval"] * (1 + s("PercentInterval")) + s("FlatInterval")) * _global(sb)
        hp = max(1.0, (r.get("BaseMaxHealth", 1) + s("FlatMaxHealth")) * (1 + s("PercentMaxHealth")))
        dd, ws, ic = s("DoubleDamageChance"), s("WeakSpotChance"), s("InstantCutChance")
        dmg = 1 + dd + ws * max(0.0, 3 + 0.1 * hp - 1)
        hits = max(1.0, 1.0 / (ic + (1 - ic) * min(1.0, dmg / hp)))
        a.interval_s = hits * hit_ms / 1000
        prod = r.get("Product")
        if prod:
            iid = strip(prod["Item"])
            _add(a.outputs, iid, (prod["Quantity"] + s("FlatProductQuantity")) * (1 + s("DoublingChance")))
        for d in r.get("RandomProductsPerHit") or []:
            iid = strip(d["Item"])
            ch = min(1.0, d["Chance"] + s("FlatOnHitItemChance", iid))
            _add(a.outputs, iid, hits * ch * (d["Quantity"] + s("FlatOnHitItemQuantity", iid)))
        for d in r.get("RandomProductsPerCut") or []:
            iid = strip(d["Item"])
            ch = min(1.0, d["Chance"] + s("FlatOnCutItemChance", iid))
            _add(a.outputs, iid, ch * (d["Quantity"] + s("FlatOnCutItemQuantity", iid)))
        a.xp = r.get("BaseExperience", 0) * s.xp()
        a.notes.append(f"{hits:.2f} hits/cut x {hit_ms / 1000:.2f}s")
        out.append(a)
    return out


def mining(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for r in reg.recipes("Mining"):
        a = _base("Mining", r, reg, p)
        s = Ctx(sb, "Mining", "MiningAction", _ctx(r))
        hit_ms = (r["BaseInterval"] * (1 + s("PercentInterval")) + s("FlatInterval")) * _global(sb)
        c = min(1.0, max(1e-6, r.get("BaseProductChance", 1.0) * (1 + s("PercentIncreaseRockBreakChance"))))
        n = math.ceil(1 / c - 1e-9)       # hit on which the break bar guarantees a break
        hits = sum(k * c * (1 - c) ** (k - 1) for k in range(1, n)) + n * (1 - c) ** (n - 1)
        a.interval_s = hits * hit_ms / 1000
        prod = r.get("Product")
        if prod:
            iid = strip(prod["Item"])
            qty = prod["Quantity"] + s("FlatProductQuantity") + s("AdditionalProductQuantityChance")
            _add(a.outputs, iid, qty * (1 + s("DoublingChance")))
        for d in r.get("RandomProductsPerHit") or []:
            iid = strip(d["Item"])
            ch = min(1.0, d["Chance"] * (1 + s("PercentOnHitItemChance")) + s("FlatOnHitItemChance", iid))
            _add(a.outputs, iid, hits * ch * d["Quantity"])
        if r.get("BarItem"):
            _add(a.outputs, strip(r["BarItem"]), s("BarItemChance"))
        if r.get("EssenceItem"):
            _add(a.outputs, strip(r["EssenceItem"]), hits * s("EssenceItemChance"))
        if r.get("StoneItem"):
            _add(a.outputs, strip(r["StoneItem"]), s("StoneItemChance"))
        a.xp = r.get("BaseExperience", 0) * s.xp()
        a.notes.append(f"break chance {c:.1%}/hit, {hits:.2f} hits/break (sure by hit {n})")
        out.append(a)
    return out


def fishing(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    bait = p.bait.get("Fishing", "")
    fsb = StatBlock(list(sb.bonuses) + p.bait_bonuses(reg, "Fishing"))
    for r in reg.recipes("Fishing"):
        a = _base("Fishing", r, reg, p)
        s = Ctx(fsb, "Fishing", "FishingAction", _ctx(r, Location=strip(r.get("Location"))))
        mn = r["BaseMinInterval"] * (1 + s("PercentMinInterval"))
        mx = max(mn, r["BaseMaxInterval"] * (1 + s("PercentMaxInterval")) + s("FlatMaxInterval"))
        a.interval_s = (mn + mx) / 2 / 1000 * _global(fsb)
        fish = min(1.0, r.get("FishChance", 1.0) + s("FlatFishChance"))
        junk = 1 - fish
        reroll = s("JunkRerollChance")
        fish_eff = fish + junk * reroll * fish
        junk_eff = junk * (1 - reroll * fish)
        prods = r.get("RandomProducts") or []
        wsum = sum(x.get("Weight", 1) for x in prods) or 1
        dbl = 1 + s("DoublingChance")
        for x in prods:
            q = (x.get("MinQuantity", 1) + x.get("MaxQuantity", 1)) / 2
            _add(a.outputs, strip(x["Item"]), fish_eff * x.get("Weight", 1) / wsum * q * dbl)
        if junk_eff > 0 and r.get("JunkItem"):
            j2gp = s("JunkToGP")
            if j2gp:   # ASSUMPTION: each junk catch becomes JunkToGP gold
                _add(a.outputs, GP, junk_eff * j2gp)
            else:
                _add(a.outputs, strip(r["JunkItem"]), junk_eff)
        inc = 1 + s("IncreasedSpecialProductChance")
        specials = sorted(r.get("SpecialProducts") or [], key=lambda x: x["Chance"])
        none_yet, p_any, exp = 1.0, 0.0, {}
        for x in specials:                       # rarest first, first hit wins
            pi = min(1.0, x["Chance"] * inc)
            exp[strip(x["Item"])] = exp.get(strip(x["Item"]), 0) + none_yet * pi * x["Quantity"]
            p_any += none_yet * pi
            none_yet *= (1 - pi)
        second = 1 + s("SecondSpecialItemChance") * p_any
        for k, v in exp.items():
            _add(a.outputs, k, v * second)
        if bait:
            pres = fsb.get("FishingBait", "PreservationChance", "Fishing", {})
            _add(a.inputs, bait, 1 - min(1.0, pres))
            a.optional_inputs.add(bait)        # fishing works without bait
        a.xp = r.get("BaseExperience", 0) * s.xp()
        a.notes.append(f"cast {mn / 1000:.1f}-{mx / 1000:.1f}s, fish {fish_eff:.0%}, junk {junk_eff:.0%}"
                       + (f", bait {reg.item_name(bait)}" if bait else ""))
        out.append(a)
    return out


def farming(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    cats = {c["Id"]: c for c in reg.farming_categories()}
    for r in reg.recipes("Farming"):
        cat_id = strip(r.get("Category"))
        cat = cats.get(cat_id, {})
        a = _base("Farming", r, reg, p)
        a.mode, a.slot_pool = "passive", f"plots:{cat_id}"
        extra = []
        compost = p.compost.get(cat_id, "") if cat.get("CanCompost") else ""
        if compost:
            extra += p.compost_bonuses(reg, cat_id)
        auto_water = any(p.meets([q]) for q in r.get("FreeAutoWateringRequirements") or []) \
            if r.get("FreeAutoWateringRequirements") else False
        watered = cat.get("CanWater") and (p.watering.get(cat_id, False) or auto_water)
        if watered:
            from .bonuses import parse_bonus_list
            extra += parse_bonus_list(cat.get("WateringModifierTemplate"), "watering")
        fsb = StatBlock(list(sb.bonuses) + extra)
        s = Ctx(fsb, "Farming", "FarmingAction", _ctx(r, Plot=None))
        grow = r["BaseInterval"] * (1 + s("PercentInterval")) / 1000
        harvests = 1 + int(r.get("Regrows") or 0)
        total_s = grow + (harvests - 1) * (r.get("RegrowInterval") or 0) / 1000 * (1 + s("PercentInterval"))
        a.interval_s = total_s
        dis = (cat.get("DiseaseValueAdjuster", 0) + r.get("DiseaseValueAdjuster", 0)) if cat.get("AttractsDisease") else 0
        pest = (cat.get("PestValueAdjuster", 0) + r.get("PestValueAdjuster", 0)) if cat.get("AttractsPests") else 0
        loss = (max(0.0, dis - s("FlatDiseaseProtection")) + max(0.0, pest - s("FlatPestProtection"))) / 100
        loss = min(1.0, loss)
        prod = r.get("Product")
        if prod:
            q = prod["Quantity"] * (1 + s("PercentProductQuantity")) * (1 - loss) * (1 + s("DoublingChance"))
            _add(a.outputs, strip(prod["Item"]), q * harvests)
        pres = min(1.0, s("PreservationChance"))
        for iid, q in item_costs(r.get("Ingredients")).items():
            _add(a.inputs, iid, q * (1 - pres))
        if compost:
            _add(a.inputs, compost, 1 - min(1.0, s("CompostPreservationChance")))
        if p.farming_automated.get(cat_id) and all(p.meets([q]) for q in r.get("AutomationRequirements") or []):
            wine = 1 + s("PercentAutomationCost")
            for iid, q in item_costs(r.get("AutomationCosts")).items():
                _add(a.inputs, iid, q * wine)      # ASSUMPTION: one automation charge per planting
        a.xp = r.get("BaseExperience", 0) * s.xp() * harvests
        cap = p.plots.get(cat_id, 0)
        a.notes.append(f"{cat_id}: {cap} plot(s), grow {grow / 3600:.2f}h"
                       + (f" + {harvests - 1} regrows" if harvests > 1 else "")
                       + f", disease {dis}/prot {s('FlatDiseaseProtection'):g}, pest {pest}/prot {s('FlatPestProtection'):g}"
                       + f", yield x{(1 - loss):.0%}" + (f", compost {reg.item_name(compost)}" if compost else "")
                       + (", watered" if watered else ""))
        if cap <= 0:
            a.locked = True
            a.notes.append(f"no {cat_id} plots owned")
        out.append(a)
    # Grain mill (passive, uses the mill as its own slot)
    for r in reg.all("GrainMillRecipe"):
        a = _base("Farming", r, reg, p, rid="mill_" + r["Id"])
        a.mode, a.slot_pool, a.interval_s = "passive", "grain_mill", 3600.0  # ASSUMPTION: one batch per hour
        prod = r.get("Product")
        if prod:
            _add(a.outputs, strip(prod["Item"]), prod["Quantity"] * (1 + sb.get("GrainMill", "PercentProductQuantity", None)))
        for iid, q in item_costs(r.get("Ingredients")).items():
            _add(a.inputs, iid, q)
        a.xp = r.get("BaseExperience", 0) * sb.xp_mult("Farming")
        a.notes.append("grain mill; batch time not in data (assumed 1h)")
        out.append(a)
    return out


def thieving(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for r in reg.recipes("Thieving"):
        a = _base("Thieving", r, reg, p)
        s = Ctx(sb, "Thieving", "ThievingAction", _ctx(r))
        interval = r["BaseInterval"] * (1 + s("PercentInterval")) * _global(sb)
        stealth = p.level("Thieving") + s("FlatStealth")
        perception = r.get("Perception", 0) * (1 + s("PercentPerception")) + s("FlatPerception")
        ps = min(1.0, (100 + stealth) / (100 + max(0.0, perception)))
        stages = max(1, int(r.get("Stages", 1) + s("FlatStages")))
        stun = 2000 * (1 + s("PercentStunInterval")) * (1 - min(1.0, s("StunAvoidanceChance")))
        per_stage = interval / ps + (1 / ps - 1) * stun
        a.interval_s = stages * per_stage / 1000
        dbl = 1 + s("DoublingChance")
        cur = r.get("CurrencyReward")
        if cur and strip(cur.get("Currency")) == "GoldPieces":
            ch = min(1.0, r.get("BaseCurrencyLootChance", 0) * (1 + s("PercentCurrencyLootChance")))
            avg = (cur.get("MinQuantity", 0) + cur.get("MaxQuantity", 0)) / 2
            _add(a.outputs, GP, ch * avg * (1 + s("PercentCurrencyReward")))
        for table, base_key, pk in (("CommonDropTable", "BaseCommonLootChance", "PercentCommonLootChance"),
                                    ("RareDropTable", "BaseRareLootChance", "PercentRareLootChance")):
            rows = r.get(table) or []
            wsum = sum(x.get("Weight", 1) for x in rows) or 1
            ch = min(1.0, r.get(base_key, 0) * (1 + s(pk)))
            for x in rows:
                q = (x.get("MinQuantity", 1) + x.get("MaxQuantity", 1)) / 2
                _add(a.outputs, strip(x["Item"]), ch * x.get("Weight", 1) / wsum * q * dbl)
        comp = r.get("CompletionDropTable") or []
        csum = sum(x.get("Weight", 1) for x in comp) or 1
        for x in comp:                            # one weighted drop per completion
            q = (x.get("MinQuantity", 1) + x.get("MaxQuantity", 1)) / 2
            _add(a.outputs, strip(x["Item"]), x.get("Weight", 1) / csum * q)
        a.xp = r.get("BaseExperience", 0) * s.xp()
        a.notes.append(f"success {ps:.0%} (stealth {stealth:.0f} vs perception {perception:.0f}), {stages} stage(s)")
        out.append(a)
    return out


def astrology(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    events = [reg.obj("AstrologyItemEvent", strip(e["Id"])) for e in reg.config.get("Astrology", {}).get("GlobalEvents", [])]
    for r in reg.recipes("Astrology"):
        a = _base("Astrology", r, reg, p)
        s = Ctx(sb, "Astrology", "AstrologyAction", {"Constellation": r["Id"], "Recipe": r["Id"]})
        a.interval_s = r["BaseInterval"] * (1 + s("PercentInterval")) / 1000 * _global(sb)
        _add(a.outputs, KNOWLEDGE, r.get("BaseKnowledge", 1) * (1 + s("PercentKnowledge")))
        ev = 1 + s("PercentEventChance")
        for e in events:
            if not e or not e.get("Item"):
                continue
            qty = e.get("BaseQuantity", 1)   # ASSUMPTION: LevelScalingQuantity ignored
            _add(a.outputs, strip(e["Item"]), e.get("Chance", 0) * ev * qty * (1 + s("ItemDoublingChance")))
        a.xp = r.get("BaseExperience", 0) * s.xp()
        a.notes.append("knowledge and sightings logs only; no gold")
        out.append(a)
    return out


def ranching(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for r in reg.recipes("Ranching"):
        a = _base("Ranching", r, reg, p)
        s = Ctx(sb, "Ranching", "RanchingAction", _ctx(r, Animal=r["Id"]))
        a.mode, a.slot_pool = "passive", f"ranch:{r['Id']}"
        hours = r.get("ProductInterval", 3600000) * (1 + s("PercentProductInterval")) / 3.6e6
        a.interval_s = hours * 3600
        happy = min(1.0, max(0.0, p.ranching_happiness + s("FlatHappiness")))
        mult = happy * (1 + s("PercentProductQuantity")) * (1 + s("DoublingChance"))
        for x in r.get("Products") or []:
            _add(a.outputs, strip(x["Item"]), x["Quantity"] * mult)
        life_h = r.get("LifespanInterval", 0) * (1 + s("PercentLifespanInterval")) / 3.6e6
        cost = gold_cost(r.get("PurchaseCosts"))
        if life_h > 0:
            share = hours / life_h            # fraction of one animal used up per production cycle
            if cost:
                _add(a.inputs, GP, cost * share)
            a.xp = r.get("BaseExperience", 0) * s.xp() * share
        for x in r.get("Eats") or []:
            if isinstance(x, dict) and x.get("Item"):
                _add(a.inputs, strip(x["Item"]), x.get("Quantity", 1) * (1 + s("PercentEatsQuantity")))
        a.notes.append(f"per animal: products every {hours:g}h x happiness {happy:.0%}; "
                       f"purchase {cost:,.0f} GP over {life_h:g}h lifespan; XP on purchase (amortised)")
        out.append(a)
    return out


def hunting(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    traps_by_type: Dict[str, List[str]] = {}
    for it in reg.items_with_capability("HuntingTrap"):
        tt = strip(it.capabilities[NS + "HuntingTrap"].get("TrapType"))
        traps_by_type.setdefault(tt, []).append(it.id)
    use_bait = bool(p.bait.get("Hunting"))
    for r in reg.recipes("Hunting"):
        a = _base("Hunting", r, reg, p)
        loc = reg.obj("HuntingLocation", r.get("Location")) or {}
        extra = []
        if use_bait and r.get("PreferredBait"):
            from .bonuses import parse_bonus_list
            extra = parse_bonus_list(r.get("BaitModifierTemplate"), "hunting bait")
        hsb = StatBlock(list(sb.bonuses) + extra)
        s = Ctx(hsb, "Hunting", "HuntingAction", _ctx(r, Animal=r["Id"], Location=strip(r.get("Location")),
                                                      Tool=strip(r.get("Tool"))))
        survey = loc.get("BaseSurveyInterval", 10000) * (1 + s("PercentSurveyInterval")) * 2  # ASSUMPTION: 2 surveys avg
        steps = max(1.0, (r.get("BaseMinTrackingSteps", 1) + r.get("BaseMaxTrackingSteps", 1)) / 2 + s("FlatTrackingSteps"))
        steps *= (1 - min(0.95, s("SkipTrackingStepChance")))
        tmin = r.get("BaseMinTrackInterval", 0) * (1 + s("PercentMinTrackingInterval") + s("PercentTrackingInterval"))
        tmax = r.get("BaseMaxTrackInterval", 0) * (1 + s("PercentMaxTrackingInterval") + s("PercentTrackingInterval")) \
            + s("FlatMaxTrackingInterval")
        track_p = max(0.05, r.get("BaseTrackSuccessChance", 1))
        track = steps * (tmin + max(tmin, tmax)) / 2 / track_p
        pmin = r.get("BaseMinTrapInterval", 0) * (1 + s("PercentMinTrappingInterval") + s("PercentTrappingInterval"))
        pmax = r.get("BaseMaxTrapInterval", 0) * (1 + s("PercentMaxTrappingInterval") + s("PercentTrappingInterval"))
        trap_p = min(1.0, max(0.05, r.get("BaseTrapSuccessChance", 1) + s("FlatTrappingSuccessChance")))
        attempts = 1 / trap_p
        trap = attempts * (pmin + max(pmin, pmax)) / 2
        a.interval_s = (survey + track + trap) / 1000 * _global(hsb)   # ASSUMPTION: failed trap retried, no extra steps
        size = p.hunting_size
        mult = size * (1 + s("PercentProductQuantity")) * (1 + s("DoublingChance"))
        for x in r.get("Products") or []:
            _add(a.outputs, strip(x["Item"]), x["Quantity"] * x.get("Chance", 1) * mult)
        for x in r.get("SurveyingProducts") or []:
            _add(a.outputs, strip(x["Item"]), 2 * x["Quantity"] * x.get("Chance", 1))
        tt = strip(r.get("TrapType"))
        if tt and traps_by_type.get(tt):
            trap_item = traps_by_type[tt][0]
            _add(a.inputs, trap_item, attempts * (1 - min(1.0, s("PreservationChance"))))
        if use_bait and r.get("PreferredBait"):
            _add(a.inputs, strip(r["PreferredBait"]), attempts)
            a.optional_inputs.add(strip(r["PreferredBait"]))
        a.xp = r.get("BaseExperience", 0) * size * s.xp()
        a.notes.append(f"{steps:.1f} tracking steps, trap success {trap_p:.0%}, size x{size:g}; survey count assumed 2")
        out.append(a)
    return out


def agility(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for c in reg.recipes("Agility"):
        for pid in c.get("Paths") or []:
            path = reg.obj("AgilityCoursePath", pid)
            if not path:
                continue
            a = _base("Agility", c, reg, p, rid=f"{c['Id']}.{path['Id']}")
            a.name = f"{a.name} - {path.get('DisplayName', pid)}"
            s = Ctx(sb, "Agility", "Agility", _ctx(c))
            tech = p.level("Agility")   # ASSUMPTION: technique level = Agility level
            times, probs = [], []
            for oid in path.get("Obstacles") or []:
                o = reg.obj("AgilityObstacle", oid) or {}
                t = (o.get("BaseInterval", 1000) * (1 + s("PercentInterval")) + s("FlatInterval")) * _global(sb)
                diff = o.get("Difficulty", 0) + s("FlatObstacleDifficulty")
                if o.get("IsTrap"):
                    pr = min(0.95, 0.8 + s("FlatTrapSuccessChance"))
                elif tech > diff:
                    pr = 1.0
                elif tech == diff:
                    pr = 0.9747
                else:
                    pr = 0.95 ** ((diff - tech + 1) / 2)
                times.append(t)
                probs.append(pr)
            reach, num = 1.0, 0.0
            for t, pr in zip(times, probs):
                num += t * reach
                reach *= pr
            a.interval_s = (num / max(reach, 1e-6)) / 1000
            for x in path.get("RandomObstacleProducts") or []:
                _add(a.outputs, strip(x["Item"]), len(times) * x.get("Chance", 1) * x["Quantity"])
            a.xp = path.get("BaseExperience", 0) * s.xp()
            a.notes.append(f"{len(times)} obstacles, full-path success {reach:.0%}; technique level = Agility level")
            out.append(a)
    return out


# ------------------------------------------------------------------ artisan
def cooking(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for r in reg.recipes("Cooking"):
        a = _base("Cooking", r, reg, p)
        s = Ctx(sb, "Cooking", "CookingAction", _ctx(r))
        a.interval_s = r["BaseInterval"] * (1 + s("PercentInterval")) / 1000 * _global(sb) * max(1, r.get("Steps") or 1)
        prof = p.level("Cooking") + s("FlatProficiency")
        diff = r.get("Difficulty", 0) + s("FlatDifficulty")
        ps = min(1.0, (69 + prof) / (69 + diff)) if diff else 1.0
        for x in r.get("Products") or []:
            q = x["Quantity"] * x.get("Chance", 1) * (1 + s("PercentProductQuantity")) * (1 + s("DoublingChance"))
            _add(a.outputs, strip(x["Item"]), ps * q)
        pres, pres_fail = min(1.0, s("PreservationChance")), min(1.0, s("PreservationChanceOnFail"))
        used = ps * (1 - pres) + (1 - ps) * (1 - pres_fail)
        for iid, q in item_costs(r.get("Ingredients")).items():
            _add(a.inputs, iid, q * used)
        a.xp = r.get("BaseExperience", 0) * s.xp() * ps
        a.notes.append(f"success {ps:.0%} (proficiency {prof:.0f} vs difficulty {diff:.0f})")
        out.append(a)
    return out


def _artisan(skill: str) -> Callable[[Registry, Player, StatBlock], List[CompiledAction]]:
    def run(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
        out = []
        for r in reg.recipes(skill):
            a = _base(skill, r, reg, p)
            s = Ctx(sb, skill, "ArtisanAction", _ctx(r))
            step_ms = (r["BaseInterval"] * (1 + s("PercentInterval")) + s("FlatInterval")) * _global(sb)
            steps = max(1, int(r.get("Steps") or 1))
            exp_steps = 1 + (steps - 1) * (1 - min(1.0, s("SkipStepChance")))   # ASSUMPTION: final step never skipped
            a.interval_s = exp_steps * step_ms / 1000
            for x in r.get("Products") or []:
                q = (x["Quantity"] + s("FlatProductQuantity")) * x.get("Chance", 1)
                _add(a.outputs, strip(x["Item"]), q * (1 + s("PercentProductQuantity")) * (1 + s("DoublingChance")))
            pres = min(1.0, s("PreservationChance"))
            for iid, q in item_costs(r.get("Ingredients")).items():
                _add(a.inputs, iid, q * (1 + s("PercentIngredientCost")) * (1 - pres))
            a.xp = r.get("BaseExperience", 0) * s.xp()
            if steps > 1:
                a.notes.append(f"{steps} steps x {step_ms / 1000:.2f}s (expected {exp_steps:.2f})")
            out.append(a)
        return out
    return run


def firemaking(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for r in reg.recipes("Firemaking"):
        a = _base("Firemaking", r, reg, p)
        s = Ctx(sb, "Firemaking", "FiremakingAction", _ctx(r))
        a.interval_s = (r["BaseInterval"] * (1 + s("PercentInterval")) + s("FlatInterval")) / 1000 * _global(sb)
        for x in r.get("Products") or []:
            iid = strip(x["Item"])
            inc = s("IncreasedProductChance", iid)       # fraction; bonfire percents normalised in Player.stat_block
            ch = min(1.0, (x.get("Chance", 1) + s("FlatProductChance", iid)) * (1 + inc))
            _add(a.outputs, iid, ch * x["Quantity"] * (1 + s("DoublingChance")))
        pres = min(1.0, s("PreservationChance"))
        for iid, q in item_costs(r.get("Ingredients")).items():
            _add(a.inputs, iid, q * (1 - pres))
        a.xp = r.get("BaseExperience", 0) * s.xp()
        out.append(a)
    return out


def herblore(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    out = []
    for r in reg.recipes("Herblore"):
        a = _base("Herblore", r, reg, p)
        s = Ctx(sb, "Herblore", "HerbloreAction", _ctx(r))
        bottles = 10
        t = (r.get("BasePreparingInterval", 0) * (1 + s("PercentPreparingInterval"))
             + r.get("BaseHeatingInterval", 0) * (1 + s("PercentHeatingInterval"))
             + r.get("BaseStirringInterval", 0) * (1 + s("PercentStirringInterval"))
             + bottles * r.get("BaseBottlingInterval", 0))
        a.interval_s = t / 1000 * _global(sb)
        for x in r.get("Products") or []:
            q = x["Quantity"] * x.get("Chance", 1) * (1 + s("PercentProductQuantity")) * (1 + s("DoublingChance"))
            _add(a.outputs, strip(x["Item"]), bottles * q)
        pres = min(1.0, s("PreservationChance"))
        for iid, q in item_costs(r.get("Ingredients")).items():
            _add(a.inputs, iid, bottles * q * (1 - pres))
        a.xp = bottles * r.get("BaseExperience", 0) * s.xp()
        a.notes.append(f"one brew = prepare + heat + stir + {bottles} bottlings")
        out.append(a)
    return out


def toolbelt_consumption(reg: Registry, p: Player, sb: StatBlock, skill: str, actions: List[CompiledAction]) -> None:
    """Add consumable toolbelt items (potions, sightings logs, lockpicks, keys) as inputs.

    Uses each item's ConsumesOn rules; items named in a recipe's ToolbeltItemEquipped
    requirement are counted as equipped. One use per compiled action unless the rule
    gives a chance.
    """
    kind_recipes = {r["Id"]: r for r in reg.recipes(skill)}
    pres = min(1.0, sb.get("Toolbelt", "PreservationChance", skill))
    for a in actions:
        r = kind_recipes.get(a.recipe_id.split(".")[0])
        if r is None:
            # Not one of the skill's own recipes (e.g. grain mill batches under Farming):
            # unfiltered rules such as farming potions would otherwise match it.
            continue
        items = list(p.toolbelt.get(skill, []))
        optional = set(items)               # equipped by choice; items a recipe requires are not optional
        for req in (r.get("Requirements") or []) + (r.get("AccessRequirements") or []):
            if strip(req.get("Type")) == "ToolbeltItemEquipped":
                iid = strip((req.get("Data") or {}).get("Item"))
                if iid:
                    optional.discard(iid)
                    if iid not in items:
                        items.append(iid)
        for iid in items:
            it = reg.items.get(iid)
            tb = it.capabilities.get(NS + "Toolbelt") if it else None
            if not tb:
                continue
            for rule in tb.get("ConsumesOn") or []:
                d = rule.get("Data") or {}
                if strip((d.get("Component") or {}).get("Entity")) not in (None, skill):
                    continue
                if d.get("Recipe") and strip(d["Recipe"]) != r.get("Id"):
                    continue
                if d.get("Category") and strip(d["Category"]) != strip(r.get("Category")):
                    continue
                if d.get("RecipeType") and strip(d["RecipeType"]) != strip(r.get("RecipeType")):
                    continue
                if d.get("Subcategory") and strip(d["Subcategory"]) != strip(r.get("Subcategory")):
                    continue
                ch = d.get("Chance")
                _add(a.inputs, iid, (1.0 if ch is None else float(ch)) * (1 - pres))
                if iid in optional:
                    a.optional_inputs.add(iid)
                break


ENGINES: Dict[str, Callable[[Registry, Player, StatBlock], List[CompiledAction]]] = {
    "Woodcutting": woodcutting, "Mining": mining, "Fishing": fishing, "Farming": farming,
    "Thieving": thieving, "Ranching": ranching, "Hunting": hunting, "Agility": agility, "Astrology": astrology,
    "Cooking": cooking, "Herblore": herblore, "Firemaking": firemaking,
    **{s: _artisan(s) for s in ("Smithing", "Crafting", "Fletching", "Runecrafting", "Beastcrafting")},
}


def openables(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    """Opening boxes/clumps from the bank (Bait Box, Seaweed Clump, nests, ...).

    ASSUMPTION: opening takes 0.1 s of player time per item.
    """
    out = []
    for it in reg.items_with_capability("Openable"):
        cap = it.capabilities[NS + "Openable"]
        a = CompiledAction(id=f"bank:open_{it.id}", name=f"Open {it.name}", skill="bank", interval_s=0.1,
                           inputs={it.id: 1.0}, recipe_id=it.id, category="Openable")
        for d in cap.get("AlwaysDrops") or []:
            _add(a.outputs, strip(d["Item"]), d.get("Quantity", 1))
        table = cap.get("DropTable") or []
        wsum = sum(x.get("Weight", 1) for x in table) or 1
        for x in table:
            q = (x.get("MinQuantity", 1) + x.get("MaxQuantity", 1)) / 2
            _add(a.outputs, strip(x["Item"]), x.get("Weight", 1) / wsum * q)
        if a.outputs:
            a.notes.append("bank: open item")
            out.append(a)
    return out


def shop_conversions(reg: Registry, p: Player, sb: StatBlock) -> List[CompiledAction]:
    """Shop purchases that trade items (plus optional gold) for items, e.g. Cheese from Milk,
    seed packs for marks. Gold-only purchases are buy prices instead. ASSUMPTION: 0.1 s each."""
    out = []
    for sp in reg.shop.values():
        prov = (sp.get("Provides") or {}).get("Items") or []
        costs = sp.get("Costs") or {}
        if not prov or not costs.get("Items"):
            continue
        a = CompiledAction(id=f"bank:shop_{sp['Id']}", name=f"Shop: {sp.get('DisplayName', sp['Id'])}",
                           skill="bank", interval_s=0.1, recipe_id=sp["Id"], category="Shop")
        for x in prov:
            _add(a.outputs, strip(x["Item"]), float(x["Quantity"]))
        for iid, q in item_costs(costs).items():
            _add(a.inputs, iid, q)
        g = gold_cost(costs)
        if g:
            _add(a.inputs, GP, g)
        a.locked = not p.meets(sp.get("Requirements"))
        if a.locked:
            a.notes.append("needs shop requirements")
        out.append(a)
    return out
