"""Extract the game's data package from the Melvor Idle 2 install.

Melvor Idle 2 is a Godot 4 game; its resources sit in a Godot pack (GDPC)
embedded in Melvor2.exe. The pack directory is unencrypted, and the base game
data lives at  Data/Packages/MelvorBase.json  (plus English names in Locale/en_GB.po).

    python -m melvor_sim extract --game "G:\\SteamLibrary\\steamapps\\common\\Melvor Idle 2"

Re-run after every game patch.
"""
from __future__ import annotations

import struct
from pathlib import Path
from typing import Dict, List, Tuple

WANTED = ("Data/Packages/MelvorBase.json", "Locale/en_GB.po")
GAMEDATA_DIR = Path(__file__).resolve().parent.parent.parent / "gamedata"
CHUNK = 64 << 20


def _find_packs(f) -> List[int]:
    hits, off, prev = [], 0, b""
    while True:
        block = f.read(CHUNK)
        if not block:
            break
        buf = prev + block
        i = buf.find(b"GDPC")
        while i != -1:
            hits.append(off - len(prev) + i)
            i = buf.find(b"GDPC", i + 1)
        prev = buf[-3:]
        off += len(block)
    return hits


def _read_directory(f, base: int) -> Dict[str, Tuple[int, int]]:
    f.seek(base)
    magic, fmt, major, minor, patch = struct.unpack("<4s4I", f.read(20))
    if magic != b"GDPC" or major != 4 or fmt < 2:
        raise ValueError("not a Godot 4 pack header")
    flags, file_base = struct.unpack("<IQ", f.read(12))
    if flags & 1:
        raise ValueError("pack directory is encrypted")
    dir_off, = struct.unpack("<Q", f.read(8))
    f.seek(base + dir_off)
    count, = struct.unpack("<I", f.read(4))
    if not 0 < count < 1_000_000:
        raise ValueError("implausible file count")
    out: Dict[str, Tuple[int, int]] = {}
    rel = bool(flags & 2)
    for _ in range(count):
        n, = struct.unpack("<I", f.read(4))
        path = f.read(n).rstrip(b"\0").decode("utf-8")
        off, size = struct.unpack("<QQ", f.read(16))
        f.read(16)  # md5
        f.read(4)   # file flags
        start = (base + file_base + off) if rel else (file_base + off)
        out[path.removeprefix("res://")] = (start, size)
    return out


def extract(game_dir: str | Path, out_dir: str | Path = GAMEDATA_DIR) -> List[Path]:
    game_dir = Path(game_dir)
    exe = game_dir / "Melvor2.exe" if game_dir.is_dir() else game_dir
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    written: List[Path] = []
    with open(exe, "rb") as f:
        directory = None
        for base in _find_packs(f):
            try:
                directory = _read_directory(f, base)
                if WANTED[0] in directory:
                    break
            except (ValueError, struct.error, UnicodeDecodeError):
                continue
        if not directory or WANTED[0] not in directory:
            raise RuntimeError(f"Could not find {WANTED[0]} inside {exe}")
        for name in WANTED:
            if name not in directory:
                continue
            start, size = directory[name]
            f.seek(start)
            target = out_dir / Path(name).name
            target.write_bytes(f.read(size))
            written.append(target)
    return written
