"""Import a character from a Melvor Idle 2 save file (.sav).

Save files live in  %APPDATA%\\Games By Malcs\\Melvor Idle 2\\<platform>\\<account>\\saves\\save_<guid>.sav.
A save is Brotli-compressed. Inside is the game's own binary format:

    header      int32 version, 16-byte guid, string character name, string mode, ... (skipped)
    components  int32 count, then per component:  string id, uint32 byte length, int32 field count,
                and per field:  string name, uint32 byte length, payload

Strings are .NET BinaryWriter strings (7-bit length prefix, UTF-8). Every component and field
carries its byte length, so this reader only decodes the fields it needs and skips the rest.
Inside a payload, game object references are written as "MelvorBase:<Id>" strings; most of the
import finds those references and checks them against the game data, which keeps it working when
a patch adds bytes around them.

Imported: skill levels, Mastery Guild ranks, shop purchases, toolbelt items, worn equipment, pets,
astrology nodes, farming plots owned and compost, ranching animals kept, fishing bait, bonfire.
"""
from __future__ import annotations

import base64
import os
import shutil
import struct
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Set, Tuple

from ..data import DataError
from ..models import level_for_xp
from .player import Player
from .registry import NS, SKILLS, Registry, strip

SAVE_ROOT = Path(os.environ.get("APPDATA", "")) / "Games By Malcs" / "Melvor Idle 2"
MAX_SAVE_BYTES = 64 << 20          # compressed or decompressed; real saves are a few MB
_PREFIX = NS.encode()              # b"MelvorBase:"


# ----------------------------------------------------------------- decompress
_PS_SCRIPT = (
    "$ErrorActionPreference='Stop';"
    "$in=[IO.File]::OpenRead($env:MELVOR_SAVE);"
    "$br=[IO.Compression.BrotliStream]::new($in,[IO.Compression.CompressionMode]::Decompress);"
    "$out=[IO.MemoryStream]::new();$br.CopyTo($out);$in.Dispose();"
    "[Console]::Out.Write([Convert]::ToBase64String($out.ToArray()))"
)


def decompress(path: Path) -> bytes:
    """Brotli-decode a save. Uses the `brotli` package when installed, else .NET via PowerShell 7."""
    raw = path.read_bytes()
    if len(raw) > MAX_SAVE_BYTES:
        raise DataError(f"{path.name} is too large to be a save file")
    try:
        import brotli  # type: ignore[import-not-found]
    except ModuleNotFoundError:
        brotli = None
    if brotli is not None:
        try:
            return brotli.decompress(raw)
        except brotli.error as e:
            raise DataError(f"{path.name} is not a Brotli-compressed save ({e})") from None
    pwsh = shutil.which("pwsh")   # PowerShell 7 (.NET); Windows PowerShell 5.1 has no BrotliStream
    if not pwsh:
        raise DataError("Reading saves needs either the 'brotli' package (python -m pip install brotli) "
                        "or PowerShell 7 (pwsh).")
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    r = subprocess.run([pwsh, "-NoProfile", "-NonInteractive", "-Command", _PS_SCRIPT],
                       env={**os.environ, "MELVOR_SAVE": str(path)}, capture_output=True, text=True,
                       timeout=60, creationflags=flags)
    if r.returncode != 0:
        msg = (r.stderr.strip().splitlines() or ["unknown error"])[-1]
        raise DataError(f"Could not decompress {path.name}: {msg}")
    out = base64.b64decode(r.stdout)
    if len(out) > MAX_SAVE_BYTES:
        raise DataError(f"{path.name} decompresses to an implausible size")
    return out


# --------------------------------------------------------------------- reader
class Reader:
    def __init__(self, buf: bytes, pos: int = 0, end: Optional[int] = None):
        self.b, self.pos, self.end = buf, pos, len(buf) if end is None else end

    def _take(self, n: int) -> int:
        p = self.pos
        if n < 0 or p + n > self.end:
            raise DataError("save data ends unexpectedly")
        self.pos = p + n
        return p

    def u8(self) -> int:
        return self.b[self._take(1)]

    def i32(self) -> int:
        return struct.unpack_from("<i", self.b, self._take(4))[0]

    def u32(self) -> int:
        return struct.unpack_from("<I", self.b, self._take(4))[0]

    def f64(self) -> float:
        return struct.unpack_from("<d", self.b, self._take(8))[0]

    def str(self) -> str:
        n = shift = 0
        while True:
            c = self.u8()
            n |= (c & 0x7F) << shift
            shift += 7
            if c < 0x80:
                break
            if shift > 28:
                raise DataError("bad string length in save")
        p = self._take(n)
        return self.b[p:p + n].decode("utf-8", "replace")

    def sub(self, length: int) -> "Reader":
        p = self._take(length)
        return Reader(self.b, p, p + length)

    def bytes(self, length: int) -> bytes:
        p = self._take(length)
        return bytes(self.b[p:p + length])


@dataclass
class Field:
    data: bytes

    def reader(self) -> Reader:
        return Reader(self.data)

    def refs(self) -> List[str]:
        """Every "MelvorBase:<Id>" string reference in this payload, in order, prefix stripped."""
        out, b = [], self.data
        i = b.find(_PREFIX, 1)              # index 0 cannot be a reference: it needs a length byte
        while i != -1:
            n = b[i - 1]                    # 7-bit length prefix; ids are short, so one byte
            end = i + n
            if len(_PREFIX) < n < 0x80 and end <= len(b) and b[i + len(_PREFIX):end].isascii()                     and b[i + len(_PREFIX):end].replace(b"_", b"").isalnum():
                out.append(b[i + len(_PREFIX):end].decode())
                i = b.find(_PREFIX, end)
            else:
                i = b.find(_PREFIX, i + 1)
        return out

    def records(self, ids: Set[str]) -> Iterator[Tuple[str, bytes]]:
        """(id, payload) for each "<id> uint32 length <payload>" record whose id is in `ids`."""
        b = self.data
        for rid in dict.fromkeys(self.refs()):
            if rid not in ids:
                continue
            tag = bytes([len(_PREFIX) + len(rid)]) + _PREFIX + rid.encode()
            i = b.find(tag)
            while i != -1:
                p = i + len(tag)
                if p + 4 <= len(b):
                    n = struct.unpack_from("<I", b, p)[0]
                    if p + 4 + n <= len(b):
                        yield rid, b[p + 4:p + 4 + n]
                i = b.find(tag, i + 1)


@dataclass
class SaveFile:
    path: Path
    version: int
    character: str
    components: Dict[str, Dict[str, Field]]

    def field(self, component: str, name: str) -> Optional[Field]:
        return self.components.get(component, {}).get(name)


def _components_at(b: bytes, pos: int) -> Optional[Dict[str, Dict[str, Field]]]:
    r = Reader(b, pos)
    try:
        count = r.i32()
        if not 0 < count < 1000:
            return None
        out: Dict[str, Dict[str, Field]] = {}
        for _ in range(count):
            cid = strip(r.str())
            body = r.sub(r.u32())
            fields: Dict[str, Field] = {}
            for _ in range(body.i32()):
                name = body.str()
                fields[name] = Field(body.bytes(body.u32()))
            out[cid] = fields
        return out
    except (DataError, struct.error):
        return None


def parse(b: bytes, path: Path = Path("save")) -> SaveFile:
    r = Reader(b)
    try:
        version = r.i32()
        r._take(16)
        character = r.str()
    except DataError:
        raise DataError(f"{path.name} is not a Melvor Idle 2 save") from None
    # The rest of the header (current action, timers) changes between game versions, so find the
    # component table instead: an int32 count followed by a "MelvorBase:" component id.
    start = r.pos
    for pos in range(start, min(len(b) - 16, start + 4096)):
        if b[pos + 5:pos + 5 + len(_PREFIX)] == _PREFIX and b[pos + 1:pos + 4] == b"\0\0\0":
            comps = _components_at(b, pos)
            if comps:
                return SaveFile(path, version, character, comps)
    raise DataError(f"Could not find the game state in {path.name} (unsupported save version {version}?)")


def load_save(path: Path | str) -> SaveFile:
    p = Path(path)
    return parse(decompress(p), p)


# ------------------------------------------------------------------- discovery
@dataclass
class SaveInfo:
    path: Path
    character: str
    modified: datetime

    @property
    def label(self) -> str:
        return f"{self.character}  ({self.modified:%Y-%m-%d %H:%M})"


def find_saves(root: Path = SAVE_ROOT) -> List[SaveInfo]:
    """Local saves, newest first. Reads only the character name from each file."""
    out = []
    for p in sorted(root.glob("*/*/saves/save_*.sav")):
        try:
            b = decompress(p)
            r = Reader(b)
            r.i32()
            r._take(16)
            name = r.str()
        except (OSError, DataError):
            continue
        out.append(SaveInfo(p, name, datetime.fromtimestamp(p.stat().st_mtime)))
    return sorted(out, key=lambda s: s.modified, reverse=True)


# ------------------------------------------------------------------ statistics
def statistics(save: SaveFile) -> Dict[str, object]:
    """All game statistics: stat id -> number, or stat id -> {key id: number} for per-item/animal stats."""
    stats: Dict[str, object] = {}
    for comp in save.components.values():
        f = comp.get("Statistics")
        if not f:
            continue
        r = f.reader()
        try:
            while r.pos < r.end:
                for _ in range(r.i32()):
                    sid = strip(r.str())
                    body = r.sub(r.u32())
                    if body.end - body.pos == 8:
                        stats[sid] = body.f64()
                        continue
                    n = body.i32()
                    body.f64()                       # total over all keys
                    per: Dict[str, float] = {}
                    for _ in range(n):
                        k = strip(body.str())
                        per[k] = body.f64()
                    stats[sid] = per
        except DataError:
            continue                                  # an unknown section layout; keep what was read
    return stats


# ---------------------------------------------------------------------- import
@dataclass
class ImportResult:
    player: Player
    character: str
    notes: List[str] = field(default_factory=list)


def _mastery_rank(reg: Registry, save: SaveFile, skill: str, ctx: dict) -> Tuple[int, float]:
    tasks = reg.objects.get("MasteryGuildTask", {})
    cats = reg.objects.get("MasteryGuildCategory", {})
    ids = reg.config_ids(skill, "MasteryGuildTasks")
    ranks = reg.mastery_ranks(skill)
    if not ids or not ranks:
        return 1, 0.0
    done_triggers: Set[str] = set()
    f = save.field(skill, "MasteryGuild")
    if f:
        r = f.reader()
        try:
            if r.u8():
                r.str()                                # last selected category
            for _ in range(r.i32()):
                tid = strip(r.str())
                data = r.bytes(r.u32())
                # Progress tasks end with (completed, ?, ?) flags; a fresh save has them all 00 01 01.
                if len(data) >= 3 and data[-3] == 1:
                    done_triggers.add(tid)
        except DataError:
            pass
    total = earned = 0.0
    for tid in ids:
        t = tasks.get(tid)
        if not t:
            continue
        pts = float((cats.get(strip(t.get("Category"))) or {}).get("BasePoints", 0))
        total += pts
        done = tid in done_triggers if t.get("Goal") else _condition_met(t.get("ConditionGoal"), ctx)
        if done:
            earned += pts
    share = earned / total if total else 0.0
    rank = 1
    for i, rk in enumerate(ranks):
        if share + 1e-9 >= float(rk.get("PointPercentRequired", 0)):
            rank = i + 1
    return rank, share


def _condition_met(goal: Optional[dict], ctx: dict) -> bool:
    if not goal:
        return False
    t, d = strip(goal.get("Type")), goal.get("Data") or {}
    if t == "Level":
        skill = strip((d.get("Component") or {}).get("Entity"))
        return ctx["levels"].get(skill, 1) >= int(d.get("Level", 1))
    if t == "PetUnlocked":
        return strip(d.get("Pet")) in ctx["pets"]
    if t in ("AstrologyMinorNodeUnlockCount", "AstrologyMajorNodeUnlockCount"):
        kind = "Minor" if "Minor" in t else "Major"
        con = ctx["constellations"].get(strip(d.get("Constellation")), {})
        return len(con.get(kind, ())) >= int(d.get("Count", 1))
    stat = strip(d.get("Statistic"))
    if stat:
        v = ctx["stats"].get(stat)
        keys = [strip(v2) for k2, v2 in d.items() if k2 not in ("Statistic", "Value", "IsOr")
                and isinstance(v2, str) and v2.startswith(NS)]
        if isinstance(v, dict):
            v = v.get(keys[0], 0.0) if keys else sum(v.values())
        return float(v or 0.0) >= float(d.get("Value", 1))
    return False          # agility techniques, hunting journal: not decoded, counted as not done


def import_player(reg: Registry, save: SaveFile, base: Optional[Player] = None) -> ImportResult:
    """A Player built from the save. Settings the save does not hold are kept from `base`."""
    p = Player(**(base or Player.default()).to_dict())
    res = ImportResult(p, save.character)
    items = reg.items

    # levels
    levels: Dict[str, int] = {}
    for skill in SKILLS:
        f = save.field(skill, "Experience")
        if f and len(f.data) == 8:
            levels[skill] = level_for_xp(struct.unpack("<d", f.data)[0])
    p.levels = {**p.levels, **levels}

    # pets, shop, toolbelt
    pet_ids = set(reg.objects.get("Pet", {}))
    p.pets = sorted({r for comp in save.components.values() if "Pets" in comp
                     for r in comp["Pets"].refs() if r in pet_ids})
    shop = save.field("Shop", "Shop")
    p.shop = sorted({r for r in shop.refs() if r in reg.shop}) if shop else p.shop
    toolbelt: Dict[str, List[str]] = {}
    for skill in SKILLS:
        f = save.field(skill, "Toolbelt")
        if f:
            ids = [r for r in dict.fromkeys(f.refs()) if r in items and items[r].toolbelt_slot]
            if ids:
                toolbelt[skill] = ids
    p.toolbelt = toolbelt

    # worn equipment: the first block of Combat.Equipment is what is worn; loadouts follow it
    f = save.field("Combat", "Equipment")
    if f:
        worn: List[str] = []
        r = f.reader()
        try:
            for _ in range(r.i32()):
                r.str()                                # slot id
                worn += [x for x in Field(r.bytes(r.u32())).refs() if x in items]
        except DataError:
            res.notes.append("Worn equipment could not be read.")
        p.equipment = list(dict.fromkeys(worn))

    # astrology nodes, grouped per constellation for mastery tasks
    node_type = {nid: n.get("NodeType", "Minor") for nid, n in reg.objects.get("AstrologyNode", {}).items()}
    node_type.update({nid: "Star" for nid in reg.objects.get("AstrologyStarNode", {})})
    f = save.field("Astrology", "Action")
    nodes = [r for r in dict.fromkeys(f.refs()) if r in node_type] if f else []
    p.astrology_nodes = nodes
    constellations: Dict[str, Dict[str, List[str]]] = {}
    for con in reg.all("AstrologyConstellation"):
        for nid in reg.constellation_nodes(con):
            if nid in nodes:
                constellations.setdefault(con["Id"], {}).setdefault(node_type[nid], []).append(nid)

    # farming: a plot that was never bought is stored as 12 zero bytes
    f = save.field("Farming", "Passive")
    if f:
        plots = reg.objects.get("FarmingPlot", {})
        composts = {it.id for it in reg.items_with_capability("Compost")}
        owned: Counter = Counter()
        compost_used: Dict[str, Counter] = {}
        for pid, payload in f.records(set(plots)):
            if len(payload) <= 12 and not any(payload):
                continue
            cat = strip(plots[pid].get("Category"))
            owned[cat] += 1
            for c in Field(payload).refs():
                if c in composts:
                    compost_used.setdefault(cat, Counter())[c] += 1
                    break
        p.plots = dict(owned)
        p.compost = {cat: c.most_common(1)[0][0] for cat, c in compost_used.items()}

    # ranching: one record per animal kept
    f = save.field("Ranching", "Passive")
    if f:
        animals = set(reg.objects.get("RanchingAnimal", {}))
        p.ranch_animals = dict(Counter(a for a, payload in f.records(animals) if len(payload) >= 16))

    # fishing bait, bonfire
    f = save.field("Fishing", "BaitComponent")
    if f:
        baits = {it.id for it in reg.items_with_capability("FishingBait")}
        p.bait["Fishing"] = next((r for r in f.refs() if r in baits), "")
    f = save.field("Firemaking", "Bonfire")
    if f:
        bonfires = set(reg.objects.get("FiremakingBonfire", {}))
        p.bonfire = next((r for r in f.refs() if r in bonfires), "")

    # mastery guild ranks (the game derives them from completed tasks)
    ctx = {"levels": p.levels, "pets": set(p.pets), "constellations": constellations,
           "stats": statistics(save)}
    for skill in SKILLS:
        p.mastery_rank[skill], _ = _mastery_rank(reg, save, skill, ctx)

    res.notes.append("Not in the import (kept from your current setup): watering, farmhand automation, "
                     "hunting bait and size, ranching happiness, price overrides, custom bonuses.")
    return res
