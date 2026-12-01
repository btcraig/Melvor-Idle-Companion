"""Loading, querying and saving game data (items, actions, slot pools) as JSON."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional

from .models import ACTIVE, PASSIVE, Action, Item

DEFAULT_DATA = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "sample_data.json"


class DataError(ValueError):
    pass


@dataclass
class GameData:
    items: Dict[str, Item]
    actions: Dict[str, Action]
    producers: Dict[str, str] = field(default_factory=dict)
    slot_pools: Dict[str, int] = field(default_factory=dict)
    note: str = ""
    bought: frozenset = frozenset()   # items always bought at buy_price, never produced (e.g. gold)

    def item(self, item_id: str) -> Item:
        try:
            return self.items[item_id]
        except KeyError:
            raise DataError(f"Unknown item '{item_id}'") from None

    def action(self, action_id: str) -> Action:
        try:
            return self.actions[action_id]
        except KeyError:
            raise DataError(f"Unknown action '{action_id}'") from None

    def skills(self) -> List[str]:
        return sorted({a.skill for a in self.actions.values()})

    def producers_of(self, item_id: str) -> List[Action]:
        return [a for a in self.actions.values() if item_id in a.outputs]

    def producer_of(self, item_id: str, overrides: Optional[Dict[str, str]] = None) -> Optional[Action]:
        """Action used to make item_id: override > data 'producers' map > first matching action.

        Items in `bought` (gold) are never produced: without this, an action paying gold
        would be fed by whichever action happens to output gold (e.g. pickpocketing).
        """
        if item_id in self.bought and item_id not in (overrides or {}):
            return None
        for mapping in (overrides or {}, self.producers):
            if item_id in mapping:
                return self.action(mapping[item_id])
        found = self.producers_of(item_id)
        return found[0] if found else None

    def pool_capacity(self, pool: str, overrides: Optional[Dict[str, int]] = None) -> int:
        if overrides and pool in overrides:
            return int(overrides[pool])
        return int(self.slot_pools.get(pool, 1))

    def to_dict(self) -> dict:
        d: dict = {}
        if self.note:
            d["_note"] = self.note
        d["items"] = {k: v.to_dict() for k, v in self.items.items()}
        d["actions"] = {k: v.to_dict() for k, v in self.actions.items()}
        d["slot_pools"] = dict(self.slot_pools)
        d["producers"] = dict(self.producers)
        return d


def _item_from(iid: str, d: dict) -> Item:
    bp = d.get("buy_price")
    return Item(
        id=iid,
        name=d.get("name", iid),
        sell_price=float(d.get("sell_price", 0) or 0),
        buy_price=None if bp in (None, "") else float(bp),
        sellable=bool(d.get("sellable", True)),
    )


def _action_from(aid: str, d: dict) -> Action:
    mode = d.get("mode", ACTIVE)
    if mode not in (ACTIVE, PASSIVE):
        raise DataError(f"Action '{aid}': mode must be '{ACTIVE}' or '{PASSIVE}'")
    a = Action(
        id=aid,
        name=d.get("name", aid),
        skill=str(d["skill"]).lower(),
        interval_s=float(d["interval_s"]),
        inputs={k: float(v) for k, v in d.get("inputs", {}).items()},
        outputs={k: float(v) for k, v in d.get("outputs", {}).items()},
        fail_outputs={k: float(v) for k, v in d.get("fail_outputs", {}).items()},
        xp=float(d.get("xp", 0)),
        fail_xp=float(d.get("fail_xp", 0)),
        mastery_xp=float(d.get("mastery_xp", 0)),
        success_chance=float(d.get("success_chance", 1.0)),
        double_chance=float(d.get("double_chance", 0.0)),
        preserve_chance=float(d.get("preserve_chance", 0.0)),
        level_req=int(d.get("level_req", 1)),
        mode=mode,
        slot_pool=str(d.get("slot_pool", "")),
    )
    if a.interval_s <= 0:
        raise DataError(f"Action '{aid}': interval_s must be > 0")
    return a


def parse_game_data(raw: dict) -> GameData:
    items = {iid: _item_from(iid, d) for iid, d in raw.get("items", {}).items()}
    actions: Dict[str, Action] = {}
    for aid, d in raw.get("actions", {}).items():
        a = _action_from(aid, d)
        for ref in (*a.inputs, *a.outputs, *a.fail_outputs):
            if ref not in items:
                raise DataError(f"Action '{aid}' references unknown item '{ref}'")
        actions[aid] = a
    producers = dict(raw.get("producers", {}))
    for iid, aid in producers.items():
        if aid not in actions:
            raise DataError(f"producers: '{iid}' -> unknown action '{aid}'")
    pools = {k: int(v) for k, v in raw.get("slot_pools", {}).items()}
    return GameData(items, actions, producers, pools, raw.get("_note", ""))


def load_game_data(path: Path | str = DEFAULT_DATA) -> GameData:
    return parse_game_data(json.loads(Path(path).read_text(encoding="utf-8")))


def save_game_data(data: GameData, path: Path | str) -> None:
    Path(path).write_text(json.dumps(data.to_dict(), indent=2), encoding="utf-8")
