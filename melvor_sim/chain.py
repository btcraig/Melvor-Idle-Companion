"""Steady-state production-chain analysis.

A chain is rooted at one action (or at the action that makes a target item) and
expands every input recursively down to gathered or bought materials. For each
root action it accumulates:
  - active seconds (player time; one active action at a time)
  - slot-seconds per slot pool (passive actions such as Farming plots)
  - bought-input cost, output value, by-product value, XP and mastery XP

Throughput (root actions per hour) is the minimum of the active-time limit and
each slot pool's limit. Everything per hour derives from that, so gold-free
skills (e.g. Astrology) still report XP/h and items/h.

Every total is linear in quantity, so the totals for one unit of each item are
computed once per analyzer and scaled (`_unit`). Expanding the tree naively is
exponential when ingredients are shared (Thieving chains reached millions of
nodes). The returned tree expands each distinct subtree once; later identical
appearances are `repeat` nodes with their quantity but no children.
"""
from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from typing import Callable, Dict, FrozenSet, Iterable, List, Optional, Tuple

from .data import DataError, GameData
from .models import Action, ModifierSet, Profile, level_for_xp, xp_for_level


class ChainError(DataError):
    pass


@dataclass
class ChainNode:
    item_id: Optional[str]
    qty: float                    # units of this item per root action
    source: str                   # "action" | "buy" | "loop" | "stock" (from the bank at sell value)
    action_id: Optional[str] = None
    actions: float = 0.0          # actions of action_id per root action
    passive: bool = False
    children: List["ChainNode"] = field(default_factory=list)
    repeat: bool = False          # an identical subtree was expanded earlier; children omitted
    ref: int = 0                  # expansion id; a repeat node carries the id of that earlier subtree

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class _Unit:
    """Totals for supplying one unit of an item, and which items its expansion touched."""
    counts: Dict[str, float]
    active: Dict[str, float]
    slot: Dict[str, float]
    bought: Dict[str, float]
    xp: Dict[str, float]
    mastery: Dict[str, float]
    cost: float
    byp: float
    reached: FrozenSet[str]       # every item visited below (and including) this one
    in_stack: FrozenSet[str]      # the part of `reached` that was on the stack (treated as loops)


@dataclass
class ChainResult:
    target: str
    target_kind: str                       # "item" | "action"
    root_action: str
    units_per_action: float                # target units per root action (1 for action targets)
    active_s: float                        # per root action
    slot_s: Dict[str, float]               # pool -> slot-seconds per root action
    capacities: Dict[str, int]
    output_value: float                    # sellable value of root outputs
    byproduct_value: float
    buy_cost: float
    action_counts: Dict[str, float]
    action_active_s: Dict[str, float]
    bought: Dict[str, float]
    xp: Dict[str, float]
    mastery: Dict[str, float]
    root_outputs: Dict[str, float]
    build_tree: Optional[Callable[[], ChainNode]] = field(default=None, repr=False, compare=False)
    _root: Optional[ChainNode] = field(default=None, repr=False, compare=False)

    @property
    def root(self) -> ChainNode:
        """Recipe tree, built on first use (rankings and reports never need it)."""
        if self._root is None and self.build_tree is not None:
            self._root = self.build_tree()
        return self._root

    # ------------------------------------------------------------ throughput
    def limits(self) -> Dict[str, float]:
        lim: Dict[str, float] = {}
        if self.active_s > 0:
            lim["active time"] = 3600 / self.active_s
        for pool, ss in self.slot_s.items():
            if ss > 0:
                lim[f"slots:{pool}"] = self.capacities.get(pool, 1) * 3600 / ss
        return lim

    @property
    def actions_per_hour(self) -> float:
        lim = self.limits()
        return min(lim.values()) if lim else 0.0

    @property
    def bottleneck(self) -> str:
        lim = self.limits()
        return min(lim, key=lim.get) if lim else "-"

    @property
    def profit_per_action(self) -> float:
        return self.output_value + self.byproduct_value - self.buy_cost

    @property
    def gold_per_hour(self) -> float:
        return self.profit_per_action * self.actions_per_hour

    @property
    def gold_per_min(self) -> float:
        return self.gold_per_hour / 60

    @property
    def units_per_hour(self) -> float:
        return self.actions_per_hour * self.units_per_action

    @property
    def seconds_per_unit(self) -> float:
        """Active (player) seconds per target unit."""
        return self.active_s / self.units_per_action if self.units_per_action else 0.0

    @property
    def active_utilization(self) -> float:
        return self.active_s * self.actions_per_hour / 3600

    def xp_per_hour(self) -> Dict[str, float]:
        return {k: v * self.actions_per_hour for k, v in self.xp.items()}

    def mastery_per_hour(self) -> Dict[str, float]:
        return {k: v * self.actions_per_hour for k, v in self.mastery.items() if v}

    def items_per_hour(self) -> Dict[str, float]:
        return {k: v * self.actions_per_hour for k, v in self.root_outputs.items()}

    def slots_busy(self) -> Dict[str, float]:
        return {p: ss * self.actions_per_hour / 3600 for p, ss in self.slot_s.items()}

    def time_share(self) -> Dict[str, float]:
        if self.active_s <= 0:
            return {}
        return {a: s / self.active_s for a, s in self.action_active_s.items()}

    def to_dict(self) -> dict:
        return {
            "target": self.target,
            "target_kind": self.target_kind,
            "root_action": self.root_action,
            "units_per_hour": self.units_per_hour,
            "actions_per_hour": self.actions_per_hour,
            "bottleneck": self.bottleneck,
            "limits": self.limits(),
            "active_seconds_per_unit": self.seconds_per_unit,
            "active_utilization": self.active_utilization,
            "output_value_per_action": self.output_value,
            "byproduct_value_per_action": self.byproduct_value,
            "buy_cost_per_action": self.buy_cost,
            "profit_per_action": self.profit_per_action,
            "gold_per_min": self.gold_per_min,
            "gold_per_hour": self.gold_per_hour,
            "xp_per_hour": self.xp_per_hour(),
            "mastery_per_hour": self.mastery_per_hour(),
            "items_per_hour": self.items_per_hour(),
            "slots_busy": self.slots_busy(),
            "capacities": self.capacities,
            "time_share": self.time_share(),
            "bought_per_hour": {k: v * self.actions_per_hour for k, v in self.bought.items()},
            "actions": sorted(self.action_counts),
            "tree": self.root.to_dict(),
        }


@dataclass
class SkillRow:
    action_id: str
    name: str
    skill: str
    mode: str
    level_req: int
    locked: bool
    xp_per_hour: float                # inputs on hand
    mastery_per_hour: float
    items_per_hour: Dict[str, float]
    gold_per_hour_raw: Optional[float]     # sell outputs; inputs bought (None if not buyable)
    chain_gold_per_hour: Optional[float]   # full chain
    chain_xp_per_hour: Optional[float]     # this skill's XP/h with full chain
    chain_bottleneck: str
    chain_error: str = ""
    hours_to_target: Optional[float] = None

    def to_dict(self) -> dict:
        return asdict(self)


class ChainAnalyzer:
    def __init__(
        self,
        data: GameData,
        mods: Optional[ModifierSet] = None,
        buy: Iterable[str] = (),
        producers: Optional[Dict[str, str]] = None,
        value_byproducts: bool = True,
    ):
        self.data = data
        self.mods = mods or ModifierSet()
        self.buy = set(buy)
        self.producers = dict(producers or {})
        self.value_byproducts = value_byproducts
        self._units: Dict[str, List[_Unit]] = {}   # item -> cached per-unit totals (valid for this analyzer)
        self._unit_at: Dict[Tuple[str, FrozenSet[str]], _Unit] = {}   # (item, stack items) -> unit

    # ------------------------------------------------------------- helpers
    def price(self, item_id: str) -> float:
        it = self.data.item(item_id)
        return it.sell_price * self.mods.sell_mult if it.sellable else 0.0

    def eff(self, action_id: str) -> Action:
        return self.mods.apply(self.data.action(action_id))

    def capacity(self, pool: str) -> int:
        return self.data.pool_capacity(pool, self.mods.slots)

    def _reset(self) -> None:
        self._counts: Dict[str, float] = defaultdict(float)
        self._active: Dict[str, float] = defaultdict(float)
        self._slot: Dict[str, float] = defaultdict(float)
        self._bought: Dict[str, float] = defaultdict(float)
        self._xp: Dict[str, float] = defaultdict(float)
        self._mastery: Dict[str, float] = defaultdict(float)
        self._cost = 0.0
        self._byp = 0.0

    def _account(self, a: Action, n: float) -> None:
        self._counts[a.id] += n
        if a.passive:
            self._slot[a.pool] += n * a.interval_s
        else:
            self._active[a.id] += n * a.interval_s
        self._xp[a.skill] += n * a.expected_xp()
        self._mastery[a.id] += n * a.mastery_xp

    # ------------------------------------------------------------- analysis
    def analyze_action(self, action_id: str, target_item: Optional[str] = None) -> ChainResult:
        a = self.eff(action_id)
        self._reset()
        self._account(a, 1.0)
        outs = a.expected_outputs()
        stack = (target_item,) if target_item else ()
        inputs = {inp: q for inp, q in a.expected_inputs().items() if q > 0}
        for inp, q in inputs.items():
            self._add(self._unit(inp, stack), q)

        def build_tree() -> ChainNode:
            root = ChainNode(target_item, outs.get(target_item, 0.0) if target_item else 1.0,
                             "action", a.id, 1.0, a.passive)
            shown: Dict[int, int] = {}
            root.children = [self._tree(inp, q, stack, shown) for inp, q in inputs.items()]
            return root
        units = outs.get(target_item, 0.0) if target_item else 1.0
        if target_item and units <= 0:
            raise ChainError(f"Action '{a.id}' yields no '{target_item}' with current chances")
        return ChainResult(
            target=target_item or action_id,
            target_kind="item" if target_item else "action",
            root_action=a.id,
            units_per_action=units,
            active_s=sum(self._active.values()),
            slot_s=dict(self._slot),
            capacities={p: self.capacity(p) for p in self._slot},
            output_value=sum(q * self.price(k) for k, q in outs.items()),
            byproduct_value=self._byp,
            buy_cost=self._cost,
            action_counts=dict(self._counts),
            action_active_s=dict(self._active),
            bought=dict(self._bought),
            xp=dict(self._xp),
            mastery=dict(self._mastery),
            root_outputs=outs,
            build_tree=build_tree,
        )

    def analyze(self, item_id: str) -> ChainResult:
        self.data.item(item_id)
        producer = None if item_id in self.buy else self.data.producer_of(item_id, self.producers)
        if producer is None:
            raise ChainError(f"'{item_id}' has no producing action (or is marked as bought)")
        return self.analyze_action(producer.id, item_id)

    def _producer(self, item_id: str) -> Tuple[Optional[Action], float]:
        """(effective producing action, units per action), or (None, 0) if the item is bought."""
        producer = None if item_id in self.buy else self.data.producer_of(item_id, self.producers)
        if producer is None:
            return None, 0.0
        a = self.mods.apply(producer)
        per_action = a.expected_outputs().get(item_id, 0.0)
        if per_action <= 0:
            raise ChainError(f"Action '{a.id}' yields no '{item_id}' with current chances")
        return a, per_action

    def _supply_price(self, item_id: str) -> float:
        """Price of an item that is not produced: its shop price, or for stock items (data.bought
        with no shop price, e.g. equipped bait nothing unlocked can make) its sell value."""
        item = self.data.item(item_id)
        if item.buy_price is not None:
            return item.buy_price
        if item_id in self.data.bought:
            return self.price(item_id)
        raise ChainError(f"'{item_id}' has no producing action and no buy_price")

    def _add(self, u: _Unit, k: float) -> None:
        for dst, src in ((self._counts, u.counts), (self._active, u.active), (self._slot, u.slot),
                         (self._bought, u.bought), (self._xp, u.xp), (self._mastery, u.mastery)):
            for key, v in src.items():
                dst[key] += v * k
        self._cost += u.cost * k
        self._byp += u.byp * k

    def _unit(self, item_id: str, stack: tuple) -> _Unit:
        """Totals for one unit of `item_id` with `stack` as its ancestors.

        A cached result is reused when the stack overlaps its expansion exactly as before,
        since only items on the stack change the result (they are supplied as loops).
        """
        on_stack = frozenset(stack)
        key = (item_id, on_stack)
        u = self._unit_at.get(key)
        if u is not None:
            return u
        for cand in self._units.get(item_id, ()):
            if cand.reached & on_stack == cand.in_stack:
                u = cand
                break
        else:
            u = self._compute_unit(item_id, stack)
            self._units.setdefault(item_id, []).append(u)
        self._unit_at[key] = u
        return u

    def _compute_unit(self, item_id: str, stack: tuple) -> _Unit:
        counts: Dict[str, float] = defaultdict(float)
        active: Dict[str, float] = defaultdict(float)
        slot: Dict[str, float] = defaultdict(float)
        bought: Dict[str, float] = defaultdict(float)
        xp: Dict[str, float] = defaultdict(float)
        mastery: Dict[str, float] = defaultdict(float)
        if item_id in stack:
            # Loop (e.g. fishing bait made from the fish it catches): supply the loop item
            # at its buy price, or its sell price as opportunity cost, instead of recursing.
            it = self.data.item(item_id)
            price = it.buy_price if it.buy_price is not None else self.price(item_id)
            return _Unit({}, {}, {}, {item_id: 1.0}, {}, {}, price, 0.0, frozenset([item_id]),
                         frozenset([item_id]))
        a, per_action = self._producer(item_id)
        if a is None:
            return _Unit({}, {}, {}, {item_id: 1.0}, {}, {}, self._supply_price(item_id), 0.0,
                         frozenset([item_id]), frozenset())
        n = 1.0 / per_action
        counts[a.id] += n
        if a.passive:
            slot[a.pool] += n * a.interval_s
        else:
            active[a.id] += n * a.interval_s
        xp[a.skill] += n * a.expected_xp()
        mastery[a.id] += n * a.mastery_xp
        cost = byp = 0.0
        if self.value_byproducts:
            byp = sum(n * v * self.price(k) for k, v in a.expected_outputs().items() if k != item_id)
        reached = {item_id}
        child_stack = stack + (item_id,)
        for inp, q in a.expected_inputs().items():
            if q <= 0:
                continue
            c = self._unit(inp, child_stack)
            k = n * q
            for dst, src in ((counts, c.counts), (active, c.active), (slot, c.slot), (bought, c.bought),
                             (xp, c.xp), (mastery, c.mastery)):
                for key, v in src.items():
                    dst[key] += v * k
            cost += c.cost * k
            byp += c.byp * k
            reached |= c.reached
        return _Unit(dict(counts), dict(active), dict(slot), dict(bought), dict(xp), dict(mastery), cost, byp,
                     frozenset(reached), frozenset(reached & set(stack)))

    def _tree(self, item_id: str, qty: float, stack: tuple, shown: Dict[int, int]) -> ChainNode:
        """Display tree (no accounting). Each distinct subtree is expanded the first time it appears."""
        if item_id in stack:
            return ChainNode(item_id, qty, "loop")
        a, per_action = self._producer(item_id)
        if a is None:
            no_shop = self.data.item(item_id).buy_price is None and item_id not in self.buy
            return ChainNode(item_id, qty, "stock" if no_shop else "buy")
        n = qty / per_action
        node = ChainNode(item_id, qty, "action", a.id, n, a.passive)
        key = id(self._unit(item_id, stack))      # same cached unit <=> identical subtree
        if key in shown:
            node.repeat, node.ref = True, shown[key]
            return node
        node.ref = shown[key] = len(shown) + 1
        for inp, q in a.expected_inputs().items():
            if q > 0:
                node.children.append(self._tree(inp, n * q, stack + (item_id,), shown))
        return node

    # ----------------------------------------------------------- comparisons
    def intermediates(self, result: ChainResult) -> Dict[str, ChainResult]:
        """Chain result for each crafted intermediate, i.e. 'stop here and sell'."""
        out: Dict[str, ChainResult] = {}

        def walk(node: ChainNode) -> None:
            for c in node.children:
                if c.source == "action" and c.item_id and c.item_id not in out:
                    try:
                        out[c.item_id] = self.analyze(c.item_id)
                    except ChainError:
                        pass
                walk(c)

        walk(result.root)
        return out

    def _allowed(self, r: ChainResult, profile: Optional[Profile]) -> bool:
        return profile is None or all(profile.can_do(self.data.action(a)) for a in r.action_counts)

    def rank(self, profile: Optional[Profile] = None, allowed=None) -> List[ChainResult]:
        """Best chains, one entry per root action (named after its most valuable output)."""
        best: Dict[str, ChainResult] = {}
        restrict = bool(self.data.producers)
        for iid, it in self.data.items.items():
            if not it.sellable or (restrict and iid not in self.data.producers):
                continue
            try:
                r = self.analyze(iid)
            except ChainError:
                continue
            if not self._allowed(r, profile) or (allowed and not allowed(r)):
                continue
            val = r.root_outputs.get(iid, 0) * self.price(iid)
            cur = best.get(r.root_action)
            if cur is None or val > cur.root_outputs.get(cur.target, 0) * self.price(cur.target):
                best[r.root_action] = r
        return sorted(best.values(), key=lambda r: r.gold_per_min, reverse=True)

    def skill_report(self, skill: str, profile: Optional[Profile] = None,
                     target_level: Optional[int] = None) -> List[SkillRow]:
        skill = skill.lower()
        rows: List[SkillRow] = []
        for base in self.data.actions.values():
            if base.skill != skill:
                continue
            a = self.mods.apply(base)
            rate = 3600 / a.interval_s * (self.capacity(a.pool) if a.passive else 1)
            outs = a.expected_outputs()
            out_val = sum(q * self.price(k) for k, q in outs.items())
            ins = a.expected_inputs()
            in_cost = 0.0
            for k, q in ins.items():
                it = self.data.item(k)
                in_cost += q * (it.buy_price if it.buy_price is not None else self.price(k))
            raw_gold: Optional[float] = (out_val - in_cost) * rate
            try:
                cr = self.analyze_action(a.id)
                chain_gold, chain_xp, bott, err = cr.gold_per_hour, cr.xp_per_hour().get(skill, 0.0), cr.bottleneck, ""
            except ChainError as e:
                chain_gold, chain_xp, bott, err = None, None, "-", str(e)
            xph = a.expected_xp() * rate
            hours = None
            if target_level and xph > 0:
                cur = profile.xp.get(skill, 0.0) if profile else 0.0
                hours = max(0.0, xp_for_level(target_level) - cur) / xph
            rows.append(SkillRow(
                action_id=a.id, name=a.name, skill=skill, mode=a.mode, level_req=a.level_req,
                locked=bool(profile and not profile.can_do(a)),
                xp_per_hour=xph, mastery_per_hour=a.mastery_xp * rate,
                items_per_hour={k: q * rate for k, q in outs.items()},
                gold_per_hour_raw=raw_gold, chain_gold_per_hour=chain_gold,
                chain_xp_per_hour=chain_xp, chain_bottleneck=bott, chain_error=err,
                hours_to_target=hours,
            ))
        return sorted(rows, key=lambda r: (r.level_req, r.action_id))

    # --------------------------------------------------------------- plans
    def emit_plan(self, result: ChainResult, hours: float, data_path: str) -> dict:
        """Simulator plan for `hours` of wall time.

        Active-only chains: exact balanced split.
        Chains with passive steps: passive slots run continuously; active steps
        repeat once per passive cycle (approximation of the steady state).
        """
        aph = result.actions_per_hour
        total = aph * hours
        order: List[str] = []
        fed_by_passive: set = set()

        seen: Dict[int, bool] = {}

        def post(node: ChainNode) -> bool:
            if node.repeat:                       # identical to an earlier subtree
                return seen[node.ref]
            dep = False
            for c in node.children:
                dep = post(c) or dep
            if node.action_id:
                if node.action_id not in order:
                    order.append(node.action_id)
                if dep and not node.passive:
                    fed_by_passive.add(node.action_id)
                seen[node.ref] = dep or node.passive
                return dep or node.passive
            return False

        post(result.root)
        steps: List[dict] = [{"buy": k, "qty": round(q * total, 6)} for k, q in result.bought.items()]
        for st in steps:   # loops and stock items have no shop price: the plan takes them from the bank
            if self.data.item(st["buy"]).buy_price is None:
                st["from_bank"] = True
        passive_ids = [a for a in order if self.data.action(a).passive]
        active_ids = [a for a in order if a not in passive_ids]

        if not passive_ids:
            for aid in active_ids:
                steps.append({"action": aid, "minutes": round(result.action_active_s[aid] * total / 60, 6)})
        else:
            for pid in passive_ids:
                p = self.eff(pid)
                busy = result.action_counts[pid] * p.interval_s * aph / 3600
                steps.append({"passive_start": pid, "slots": max(1, math.ceil(busy - 1e-9))})
            longest = max(passive_ids, key=lambda pid: self.eff(pid).interval_s)
            cycle = self.eff(longest).interval_s
            per_cycle = aph * cycle / 3600
            inner: List[dict] = []
            for aid in active_ids:
                if aid in fed_by_passive:
                    inner.append({"action": aid, "until_exhausted": True})
                else:
                    inner.append({"action": aid, "minutes": round(result.action_active_s[aid] * per_cycle / 60, 6)})
            inner.append({"wait_for_passive": longest})
            steps.append({"repeat": max(1, math.ceil(hours * 3600 / cycle)), "steps": inner})
        steps.append({"sell": "all"})
        return {
            "data": data_path,
            "description": f"Chain for {result.target}: ~{result.units_per_hour * hours:,.1f} units over {hours:g} h",
            "sell_remaining": True,
            "steps": steps,
        }


def hours_to_level(current_xp: float, target_level: int, xp_per_hour: float) -> Optional[float]:
    if xp_per_hour <= 0:
        return None
    return max(0.0, xp_for_level(target_level) - current_xp) / xp_per_hour


__all__ = ["ChainAnalyzer", "ChainError", "ChainNode", "ChainResult", "SkillRow", "hours_to_level", "level_for_xp"]
