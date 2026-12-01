"""Plan simulator: runs an ordered list of steps on a timeline.

Active steps occupy the player one at a time. Passive tasks (e.g. Farming plots)
run in slots concurrently with everything else and harvest/replant on their own
cycle timer.

Modes:
  expected     - deterministic expected values (fractional quantities allowed)
  monte carlo  - every action / slot rolled with an RNG; repeat for a distribution

Step types:
  {"action": id, "minutes"|"hours"|"count": n, "until_exhausted": bool}
  {"passive_start": id, "slots": n, "replant": true}
  {"passive_stop": id}                      stop replanting (current cycle still completes)
  {"wait_minutes": n}                       idle; passive keeps running
  {"wait_for_passive": id}                  idle until that passive task's next harvest
  {"buy": item, "qty": n}
  {"sell": item|"all", "qty": n}
  {"repeat": n, "steps": [...]}
"""
from __future__ import annotations

import math
import random
import statistics
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional

from .data import DataError, GameData
from .models import Action, ModifierSet

EPS = 1e-9
MAX_ITER = 20_000_000


@dataclass
class StepResult:
    label: str
    start_s: float = 0.0
    seconds: float = 0.0
    actions: float = 0.0
    gold_delta: float = 0.0
    note: str = ""


@dataclass
class PassiveRun:
    action: Action
    slots: int
    replant: bool = True
    planted: float = 0.0
    next_time: float = math.inf
    cycles: float = 0.0          # slot-cycles completed


@dataclass
class SimResult:
    total_s: float
    active_s: float
    start_gold: float
    start_value: float
    gold: float
    inventory: Dict[str, float]
    remaining_value: float
    sell_remaining: bool
    xp: Dict[str, float]
    mastery: Dict[str, float]
    produced: Dict[str, float]
    passive: List[dict]
    steps: List[StepResult] = field(default_factory=list)

    @property
    def net_gold(self) -> float:
        end = self.gold + (self.remaining_value if self.sell_remaining else 0.0)
        start = self.start_gold + (self.start_value if self.sell_remaining else 0.0)
        return end - start

    @property
    def gold_per_min(self) -> float:
        return self.net_gold / (self.total_s / 60) if self.total_s > 0 else 0.0

    def per_hour(self, d: Dict[str, float]) -> Dict[str, float]:
        h = self.total_s / 3600
        return {k: v / h for k, v in d.items()} if h > 0 else {}

    def to_dict(self) -> dict:
        return {
            "total_s": self.total_s,
            "active_s": self.active_s,
            "gold": self.gold,
            "start_gold": self.start_gold,
            "net_gold": self.net_gold,
            "gold_per_min": self.gold_per_min,
            "gold_per_hour": self.gold_per_min * 60,
            "inventory": self.inventory,
            "remaining_value": self.remaining_value,
            "sell_remaining": self.sell_remaining,
            "xp": self.xp,
            "xp_per_hour": self.per_hour(self.xp),
            "mastery": self.mastery,
            "produced": self.produced,
            "produced_per_hour": self.per_hour(self.produced),
            "passive": self.passive,
            "steps": [asdict(s) for s in self.steps],
        }


class Simulator:
    def __init__(self, data: GameData, mods: Optional[ModifierSet] = None, rng: Optional[random.Random] = None):
        self.data = data
        self.mods = mods or ModifierSet()
        self.rng = rng  # None => expected-value mode

    # ---------------------------------------------------------------- public
    def run(self, plan: dict) -> SimResult:
        self.inv: Dict[str, float] = defaultdict(float)
        for k, v in plan.get("starting_inventory", {}).items():
            self.data.item(k)
            self.inv[k] += float(v)
        self.gold = float(plan.get("starting_gold", 0.0))
        self.time_s = 0.0
        self.active_s = 0.0
        self.xp: Dict[str, float] = defaultdict(float)
        self.mastery: Dict[str, float] = defaultdict(float)
        self.produced: Dict[str, float] = defaultdict(float)
        self.passives: Dict[str, PassiveRun] = {}
        self.steps: List[StepResult] = []

        start_gold, start_value = self.gold, self._inventory_value()
        self._run_steps(plan.get("steps", []))

        passive = [{
            "action": r.action.id, "slots": r.slots, "cycles": r.cycles,
            "growing": r.planted, "replant": r.replant,
            "next_harvest_s": None if math.isinf(r.next_time) else r.next_time,
        } for r in self.passives.values()]
        return SimResult(
            total_s=self.time_s,
            active_s=self.active_s,
            start_gold=start_gold,
            start_value=start_value,
            gold=self.gold,
            inventory={k: v for k, v in self.inv.items() if v > EPS},
            remaining_value=self._inventory_value(),
            sell_remaining=bool(plan.get("sell_remaining", True)),
            xp=dict(self.xp),
            mastery={k: v for k, v in self.mastery.items() if v},
            produced={k: v for k, v in self.produced.items() if v > EPS},
            passive=passive,
            steps=self.steps,
        )

    # --------------------------------------------------------------- helpers
    def _price(self, item_id: str) -> float:
        it = self.data.item(item_id)
        return it.sell_price * self.mods.sell_mult if it.sellable else 0.0

    def _inventory_value(self) -> float:
        return sum(q * self._price(k) for k, q in self.inv.items() if q > EPS)

    def _add_outputs(self, a: Action, n: float, outs: Dict[str, float], xp: float) -> None:
        for k, q in outs.items():
            self.inv[k] += q * n
            self.produced[k] += q * n
        self.xp[a.skill] += xp * n

    def _input_cap(self, consumption: Dict[str, float]) -> float:
        cap = math.inf
        for k, q in consumption.items():
            if q > 0:
                cap = min(cap, max(self.inv.get(k, 0.0), 0.0) / q)
        return cap

    def _consume(self, consumption: Dict[str, float], n: float) -> None:
        for k, q in consumption.items():
            self.inv[k] -= q * n
            if abs(self.inv[k]) < EPS:
                self.inv[k] = 0.0

    def _has_inputs(self, a: Action) -> bool:
        return all(self.inv.get(k, 0.0) + EPS >= q for k, q in a.inputs.items())

    def _roll_one(self, a: Action) -> None:
        """Monte Carlo: one action/slot-cycle completion (inputs already handled)."""
        rng = self.rng
        if rng.random() < a.success_chance:
            mult = 2 if rng.random() < a.double_chance else 1
            self._add_outputs(a, mult, self._roll_qty(a.outputs), 0.0)
            self.xp[a.skill] += a.xp
        else:
            self._add_outputs(a, 1, self._roll_qty(a.fail_outputs), 0.0)
            self.xp[a.skill] += a.fail_xp
        self.mastery[a.id] += a.mastery_xp

    def _roll_qty(self, q: Dict[str, float]) -> Dict[str, float]:
        """Fractional quantities are drop chances: 0.02 -> 2% chance of 1; 2.5 -> 2 plus 50% of 1 more."""
        out = {}
        for k, v in q.items():
            base = math.floor(v)
            out[k] = base + (1 if self.rng.random() < v - base else 0)
        return out

    def _consume_mc(self, a: Action) -> None:
        if a.inputs and self.rng.random() >= a.preserve_chance:
            for k, q in a.inputs.items():
                self.inv[k] -= q

    # ---------------------------------------------------------- passive core
    def _plant(self, run: PassiveRun) -> None:
        a = run.action
        if self.rng is None:
            cons = a.expected_inputs()
            k = min(float(run.slots), self._input_cap(cons))
            self._consume(cons, k)
        else:
            k = 0
            while k < run.slots and self._has_inputs(a):
                self._consume_mc(a)
                k += 1
        run.planted = k
        run.next_time = self.time_s + a.interval_s if k > EPS else math.inf

    def _harvest(self, run: PassiveRun) -> None:
        a = run.action
        if self.rng is None:
            self._add_outputs(a, run.planted, a.expected_outputs(), a.expected_xp())
            self.mastery[a.id] += a.mastery_xp * run.planted
        else:
            for _ in range(int(round(run.planted))):
                self._roll_one(a)
        run.cycles += run.planted
        run.planted = 0.0
        run.next_time = math.inf
        if run.replant:
            self._plant(run)

    def _next_event(self) -> float:
        return min((r.next_time for r in self.passives.values()), default=math.inf)

    def _advance_to(self, t: float) -> None:
        while True:
            due = [r for r in self.passives.values() if r.next_time <= t + EPS]
            if not due:
                break
            run = min(due, key=lambda r: r.next_time)
            self.time_s = max(self.time_s, run.next_time)
            self._harvest(run)
        self.time_s = max(self.time_s, t)

    def _retry_stalled(self) -> None:
        for r in self.passives.values():
            if r.replant and r.planted <= EPS and math.isinf(r.next_time):
                self._plant(r)

    # ----------------------------------------------------------------- steps
    def _run_steps(self, steps: list) -> None:
        for step in steps:
            if "repeat" in step:
                for _ in range(int(step["repeat"])):
                    self._run_steps(step.get("steps", []))
                continue
            self._retry_stalled()
            if "action" in step:
                self._do_action(step)
            elif "passive_start" in step:
                self._do_passive_start(step)
            elif "passive_stop" in step:
                run = self.passives.get(step["passive_stop"])
                if run:
                    run.replant = False
                self.steps.append(StepResult(f"stop {step['passive_stop']}", self.time_s))
            elif "wait_minutes" in step:
                start = self.time_s
                self._advance_to(self.time_s + float(step["wait_minutes"]) * 60)
                self.steps.append(StepResult(f"wait {step['wait_minutes']} min", start, self.time_s - start))
            elif "wait_for_passive" in step:
                self._do_wait_passive(step["wait_for_passive"])
            elif "sell" in step:
                self._do_sell(step)
            elif "buy" in step:
                self._do_buy(step)
            else:
                raise DataError(f"Unrecognised step: {step}")

    def _do_passive_start(self, step: dict) -> None:
        a = self.mods.apply(self.data.action(step["passive_start"]))
        if not a.passive:
            raise DataError(f"'{a.id}' is not a passive action")
        cap = self.data.pool_capacity(a.pool, self.mods.slots)
        used = sum(r.slots for r in self.passives.values()
                   if r.action.pool == a.pool and r.action.id != a.id and (r.replant or r.planted > EPS))
        slots = int(step.get("slots", cap - used))
        if slots <= 0 or used + slots > cap:
            raise DataError(f"Slot pool '{a.pool}' has {cap} slots, {used} in use; cannot start {slots} for '{a.id}'")
        run = self.passives.get(a.id)
        if run and run.planted > EPS:
            run.slots, run.replant = slots, bool(step.get("replant", True))
        else:
            run = PassiveRun(a, slots, bool(step.get("replant", True)))
            self.passives[a.id] = run
            self._plant(run)
        note = "" if run.planted > EPS else "no inputs; waiting"
        self.steps.append(StepResult(f"start {a.name} x{slots} slots", self.time_s, note=note))

    def _do_wait_passive(self, aid: str) -> None:
        run = self.passives.get(aid)
        start = self.time_s
        if run is None or math.isinf(run.next_time):
            self.steps.append(StepResult(f"wait for {aid}", start, note="not running"))
            return
        self._advance_to(run.next_time)
        self.steps.append(StepResult(f"wait for {aid}", start, self.time_s - start))

    def _do_sell(self, step: dict) -> None:
        target = step["sell"]
        ids = [k for k in list(self.inv) if self.inv[k] > EPS] if target == "all" else [target]
        total = 0.0
        for iid in ids:
            if not self.data.item(iid).sellable:
                continue
            have = self.inv.get(iid, 0.0)
            qty = have if step.get("qty") in (None, "all") or target == "all" else min(float(step["qty"]), have)
            self.inv[iid] = have - qty
            total += qty * self._price(iid)
        self.gold += total
        self.steps.append(StepResult(f"sell {target}", self.time_s, gold_delta=total))

    def _do_buy(self, step: dict) -> None:
        item = self.data.item(step["buy"])
        qty = float(step["qty"])
        if item.buy_price is not None:
            cost, label = qty * item.buy_price, f"buy {qty:g} {item.id}"
        elif item.id in self.data.bought or step.get("from_bank"):
            # no shop sells it (equipped bait from loot, chain loops): taken from the bank,
            # costing what it would have sold for
            cost, label = qty * (item.sell_price if item.sellable else 0.0), f"take {qty:g} {item.id} from bank"
        else:
            raise DataError(f"Item '{item.id}' has no buy_price")
        self.inv[item.id] += qty
        self.gold -= cost
        self.steps.append(StepResult(label, self.time_s, gold_delta=-cost))

    def _do_action(self, step: dict) -> None:
        a = self.mods.apply(self.data.action(step["action"]))
        if a.passive:
            raise DataError(f"'{a.id}' is passive; use passive_start")
        minutes = float(step.get("minutes", 0)) + 60 * float(step.get("hours", 0))
        limit = math.inf
        if "count" in step:
            limit = float(step["count"])
        if minutes > 0:
            by_time = minutes * 60 / a.interval_s
            limit = min(limit, by_time if self.rng is None else math.floor(by_time + EPS))
        until = bool(step.get("until_exhausted", False))
        if math.isinf(limit) and not until:
            raise DataError(f"Step for '{a.id}' needs 'minutes', 'hours', 'count' or 'until_exhausted'")
        if until and not a.inputs:
            raise DataError(f"'{a.id}' has no inputs; until_exhausted would never stop")

        start = self.time_s
        done = self._action_expected(a, limit) if self.rng is None else self._action_mc(a, limit)
        # relative tolerance: plans emitted from a chain round step lengths, leaving tiny shortfalls
        short = not math.isinf(limit) and done < limit - max(1e-6, 1e-6 * limit)
        note = "inputs ran out early" if short else ""
        self.steps.append(StepResult(a.name, start, self.time_s - start, done, note=note))

    def _action_expected(self, a: Action, limit: float) -> float:
        cons, outs, xp = a.expected_inputs(), a.expected_outputs(), a.expected_xp()
        remaining, done = limit, 0.0
        for _ in range(MAX_ITER):
            if remaining <= EPS:
                break
            self._advance_to(self.time_s)
            k_time = (self._next_event() - self.time_s) / a.interval_s
            cap = self._input_cap(cons)
            n = min(remaining, k_time, cap)
            if math.isinf(n):
                raise DataError(f"'{a.id}' has unbounded length")
            self._consume(cons, n)
            self._add_outputs(a, n, outs, xp)
            self.mastery[a.id] += a.mastery_xp * n
            self.time_s += n * a.interval_s
            self.active_s += n * a.interval_s
            remaining -= n
            done += n
            if cap < k_time - EPS and cap < remaining + n - EPS:
                break  # inputs exhausted before the next passive harvest
        return done

    def _action_mc(self, a: Action, limit: float) -> int:
        done = 0
        while done < limit:
            if done >= MAX_ITER:
                raise DataError(f"'{a.id}' exceeded {MAX_ITER} actions in one step")
            self._advance_to(self.time_s)
            if not self._has_inputs(a):
                break
            self._consume_mc(a)
            self._roll_one(a)
            self.time_s += a.interval_s
            self.active_s += a.interval_s
            done += 1
        return done


# ------------------------------------------------------------------ batches
@dataclass
class MCSummary:
    runs: int
    mean_gpm: float
    stdev_gpm: float
    p5_gpm: float
    p95_gpm: float
    mean_net: float
    mean_xp_per_hour: Dict[str, float]
    results: List[SimResult]

    def to_dict(self) -> dict:
        return {
            "runs": self.runs, "mean_gpm": self.mean_gpm, "stdev_gpm": self.stdev_gpm,
            "p5_gpm": self.p5_gpm, "p95_gpm": self.p95_gpm, "mean_net": self.mean_net,
            "mean_xp_per_hour": self.mean_xp_per_hour,
            "sample": self.results[0].to_dict() if self.results else None,
        }


def run_monte_carlo(data: GameData, mods: ModifierSet, plan: dict, runs: int, seed: int = 0) -> MCSummary:
    if runs < 1:
        raise ValueError(f"Monte Carlo needs at least 1 run (got {runs})")
    results = [Simulator(data, mods, random.Random(seed + i)).run(plan) for i in range(runs)]
    gpm = sorted(r.gold_per_min for r in results)

    def pct(p: float) -> float:
        return gpm[min(len(gpm) - 1, int(p * len(gpm)))]

    skills = {s for r in results for s in r.xp}
    xph = {s: statistics.fmean(r.per_hour(r.xp).get(s, 0.0) for r in results) for s in skills}
    return MCSummary(
        runs=runs,
        mean_gpm=statistics.fmean(gpm),
        stdev_gpm=statistics.pstdev(gpm) if runs > 1 else 0.0,
        p5_gpm=pct(0.05),
        p95_gpm=pct(0.95),
        mean_net=statistics.fmean(r.net_gold for r in results),
        mean_xp_per_hour=xph,
        results=results,
    )
