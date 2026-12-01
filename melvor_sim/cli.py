"""Command-line interface (all commands use the real game data + player.json).

  python -m melvor_sim gui
  python -m melvor_sim import-save [--save PATH] [--list]
  python -m melvor_sim extract --game "G:\\SteamLibrary\\steamapps\\common\\Melvor Idle 2"
  python -m melvor_sim skill fishing --target 50
  python -m melvor_sim chain --item Herring
  python -m melvor_sim chain --action fishing:CalmShallows
  python -m melvor_sim rank --skill Smithing --top 15
  python -m melvor_sim upgrades --skill Fishing
  python -m melvor_sim bonuses Fishing
  python -m melvor_sim run plans/my_plan.json [--mc 500]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .chain import ChainAnalyzer, ChainError, ChainNode, ChainResult
from .data import DataError
from .game.compile import compile_game, profile_for
from .game.extract import GAMEDATA_DIR, extract
from .game.player import DEFAULT_PLAYER, Player
from .game.registry import SKILLS, Registry
from .game.savefile import find_saves, import_player, load_save
from .game.upgrades import all_upgrades
from .models import ModifierSet
from .simulator import SimResult, Simulator, run_monte_carlo


def _g(x) -> str:
    return "-" if x is None else f"{x:,.2f}"


def _dur(s: float) -> str:
    h, rem = divmod(round(s, 1), 3600)   # round first so 59.96 s never prints as "60.0s"
    m, sec = divmod(rem, 60)
    return f"{int(h)}h {int(m):02d}m {sec:04.1f}s"


def _skill(name: str) -> str:
    for s in SKILLS:
        if s.lower() == name.lower():
            return s
    raise DataError(f"Unknown skill '{name}'. Skills: {', '.join(SKILLS)}")


def _load(args):
    reg = Registry(Path(args.gamedata) if args.gamedata else GAMEDATA_DIR / "MelvorBase.json")
    player = Player.load(args.player or DEFAULT_PLAYER)
    return reg, player, compile_game(reg, player)


def _name(comp, iid):
    it = comp.data.items.get(iid)
    return it.name if it else iid


def print_tree(comp, node: ChainNode, depth: int = 0) -> None:
    pad = "  " * depth
    label = _name(comp, node.item_id) if node.item_id else comp.actions[node.action_id].name
    src = f"<- {'passive ' if node.passive else ''}{node.action_id} ({node.actions:,.3f})" \
        + (" (expanded above)" if node.repeat else "") \
        if node.source == "action" else {"loop": "<- loop (valued at own price)",
                                         "stock": "<- from bank (at sell value)"}.get(node.source, "<- bought")
    print(f"  {pad}{label} x{node.qty:,.3f} {src}")
    for c in node.children:
        print_tree(comp, c, depth + 1)


def print_chain(comp, r: ChainResult, an: ChainAnalyzer) -> None:
    print(f"CHAIN: {r.target} (root {r.root_action})")
    print_tree(comp, r.root)
    print("\nTHROUGHPUT")
    for k, v in r.limits().items():
        print(f"  {k:<26} {v * r.units_per_action:>12,.2f} units/h{'  <- bottleneck' if k == r.bottleneck else ''}")
    print(f"  Player time used          {r.active_utilization * 100:.1f}%")
    print(f"\n  GOLD / HOUR  {_g(r.gold_per_hour)}    GOLD / MIN  {_g(r.gold_per_min)}")
    print("\nPER HOUR")
    for k, v in r.items_per_hour().items():
        print(f"  {_name(comp, k):<30} {v:>12,.2f}")
    for k, v in r.xp_per_hour().items():
        print(f"  {k + ' XP':<30} {v:>12,.1f}")
    locked = [a for a in r.action_counts if comp.actions[a].locked]
    if locked:
        print("\nNot available with current setup: " + ", ".join(locked))
    inter = an.intermediates(r)
    if inter:
        print("\nSTOP EARLY AND SELL")
        for k, ir in sorted(inter.items(), key=lambda kv: -kv[1].gold_per_hour):
            print(f"  {_name(comp, k):<30} {_g(ir.gold_per_hour):>12} gold/h ({r.gold_per_hour - ir.gold_per_hour:+,.2f})")


def print_sim(comp, r: SimResult) -> None:
    for s in r.steps:
        line = f"  [{_dur(s.start_s)}] {s.label:<40}"
        if s.seconds:
            line += f" {_dur(s.seconds):>14}"
        if s.actions:
            line += f" {s.actions:>10,.2f} actions"
        if s.gold_delta:
            line += f"  gold {s.gold_delta:+,.2f}"
        if s.note:
            line += f"  [{s.note}]"
        print(line)
    print(f"\n  Wall time {_dur(r.total_s)} (active {_dur(r.active_s)})   Net gold {_g(r.net_gold)}   "
          f"Gold/min {_g(r.gold_per_min)}")
    for k, v in r.per_hour(r.xp).items():
        print(f"  {k:<14} {v:>12,.1f} xp/h")


# ------------------------------------------------------------------- commands
def cmd_gui(args) -> None:
    try:
        import ttkbootstrap  # noqa: F401  (GUI-only dependency)
    except ModuleNotFoundError:
        msg = ("The GUI needs the ttkbootstrap package. Install it with:\n"
               "    python -m pip install -r requirements.txt")
        try:   # run_gui.bat uses pythonw (no console), so also show a dialog
            import tkinter as tk
            from tkinter import messagebox
            root = tk.Tk()
            root.withdraw()
            messagebox.showerror("Melvor Idle 2 Simulator", msg, parent=root)
            root.destroy()
        except Exception:  # noqa: BLE001 - no display available; the console message below still shows
            pass
        raise DataError(msg) from None
    from .gui import main
    main(args.player, args.gamedata)


def cmd_import_save(args) -> None:
    if args.list:
        for i, s in enumerate(find_saves()):
            print(f"  {i + 1}. {s.label}  {s.path}")
        return
    if args.save:
        path = Path(args.save)
    else:
        saves = find_saves()
        if not saves:
            raise DataError("No Melvor Idle 2 saves found; pass --save PATH")
        path = saves[0].path
    reg = Registry(Path(args.gamedata) if args.gamedata else GAMEDATA_DIR / "MelvorBase.json")
    out = Path(args.player or DEFAULT_PLAYER)
    res = import_player(reg, load_save(path), Player.load(out))
    res.player.save(out)
    p = res.player
    print(f"Imported '{res.character}' from {path.name} into {out}")
    print("  levels:  " + ", ".join(f"{s} {p.level(s)}" for s in SKILLS))
    print("  mastery: " + ", ".join(f"{s} {p.mastery_rank.get(s, 1)}" for s in SKILLS))
    print(f"  {len(p.shop)} shop purchases, {sum(len(v) for v in p.toolbelt.values())} toolbelt items, "
          f"{len(p.equipment)} worn items, {len(p.pets)} pets, {len(p.astrology_nodes)} astrology nodes")
    print(f"  plots {p.plots}, animals {p.ranch_animals}")
    for n in res.notes:
        print("  " + n)


def cmd_extract(args) -> None:
    for f in extract(args.game, Path(args.gamedata).parent if args.gamedata else GAMEDATA_DIR):
        print(f"wrote {f}")


def cmd_skill(args) -> None:
    reg, player, comp = _load(args)
    skill = _skill(args.skill)
    an = ChainAnalyzer(comp.data)
    rows = an.skill_report(skill.lower(), profile_for(player), args.target)
    print(f"{skill} level {player.level(skill)}")
    print(f"{'action':<30} {'lvl':>3} {'sec':>8} {'xp/h':>10} {'gold/h raw':>12} {'gold/h chain':>13} "
          f"{'bottleneck':<20}{' h->' + str(args.target) if args.target else ''}")
    for r in rows:
        c = comp.actions[r.action_id]
        if args.available and c.locked:
            continue
        line = (f"{c.name[:30]:<30} {c.level_req:>3} {c.interval_s:>8.2f} {r.xp_per_hour:>10,.0f} "
                f"{_g(r.gold_per_hour_raw):>12} {_g(r.chain_gold_per_hour):>13} {r.chain_bottleneck[:20]:<20}")
        if args.target:
            line += f" {r.hours_to_target:>7.1f}" if r.hours_to_target is not None else "       -"
        if c.locked:
            line += "  LOCKED"
        print(line)


def cmd_chain(args) -> None:
    reg, player, comp = _load(args)
    an = ChainAnalyzer(comp.data, buy=args.buy or [])
    if bool(args.item) == bool(args.action):
        raise DataError("Give --item ID or --action ID")
    r = an.analyze(args.item) if args.item else an.analyze_action(args.action)
    print_chain(comp, r, an)
    if args.emit_plan:
        plan = an.emit_plan(r, args.hours, "")
        Path(args.emit_plan).write_text(json.dumps(plan, indent=2), encoding="utf-8")
        print(f"\nPlan written: {args.emit_plan}")


def cmd_rank(args) -> None:
    reg, player, comp = _load(args)
    an = ChainAnalyzer(comp.data)
    skill = _skill(args.skill).lower() if args.skill else None

    def ok(r):
        if comp.actions[r.root_action].skill == "bank":
            return False
        if skill and comp.actions[r.root_action].skill != skill:
            return False
        return args.all or all(not comp.actions[a].locked for a in r.action_counts)
    print(f"{'product':<30} {'root action':<36} {'gold/h':>12} {'units/h':>10}  bottleneck")
    for r in an.rank(allowed=ok)[: args.top]:
        print(f"{_name(comp, r.target)[:30]:<30} {r.root_action[:36]:<36} {_g(r.gold_per_hour):>12} "
              f"{r.units_per_hour:>10,.1f}  {r.bottleneck}")


def cmd_upgrades(args) -> None:
    reg, player, _ = _load(args)
    ups = all_upgrades(reg, player, [_skill(args.skill)] if args.skill else None, only_available=not args.all)
    print(f"{'upgrade':<30} {'skill':<13} {'cost':>12} {'gold/h gain':>12} {'payback h':>10}  available")
    for u in ups[: args.top]:
        print(f"{u.name[:30]:<30} {u.skill:<13} {u.cost:>12,.0f} {u.gain_per_hour:>12,.1f} "
              f"{(f'{u.payback_hours:,.1f}' if u.payback_hours else '-'):>10}  {'yes' if u.available else 'no'}")


def cmd_bonuses(args) -> None:
    reg, player, comp = _load(args)
    skill = _skill(args.skill)
    for src, bons in comp.stat_block.sources(skill).items():
        print(f"{src}: " + "; ".join(bons))


def cmd_run(args) -> None:
    reg, player, comp = _load(args)
    plan = json.loads(Path(args.plan).read_text(encoding="utf-8"))
    if args.mc:
        s = run_monte_carlo(comp.data, ModifierSet(), plan, args.mc, args.seed)
        print(f"MONTE CARLO {s.runs} runs: mean {_g(s.mean_gpm)} gold/min, p5 {_g(s.p5_gpm)}, p95 {_g(s.p95_gpm)}")
        print_sim(comp, s.results[0])
    else:
        print_sim(comp, Simulator(comp.data, ModifierSet()).run(plan))


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="melvor_sim", description="Melvor Idle 2 skill and gold simulator")
    p.add_argument("--player", help=f"player setup JSON (default {DEFAULT_PLAYER})")
    p.add_argument("--gamedata", help="path to MelvorBase.json")
    sub = p.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("gui", help="open the desktop GUI")
    sp.set_defaults(func=cmd_gui)
    sp = sub.add_parser("extract", help="extract game data from the Melvor Idle 2 install")
    sp.add_argument("--game", required=True, help="Melvor Idle 2 folder (or Melvor2.exe)")
    sp.set_defaults(func=cmd_extract)
    sp = sub.add_parser("import-save", help="import levels, upgrades and unlocks from a Melvor Idle 2 save")
    sp.add_argument("--save", help="save file (default: the most recently played local save)")
    sp.add_argument("--list", action="store_true", help="list local saves and exit")
    sp.set_defaults(func=cmd_import_save)
    sp = sub.add_parser("skill", help="per-action report for one skill")
    sp.add_argument("skill")
    sp.add_argument("--target", type=int)
    sp.add_argument("--available", action="store_true", help="hide locked actions")
    sp.set_defaults(func=cmd_skill)
    sp = sub.add_parser("chain", help="full production chain")
    sp.add_argument("--item")
    sp.add_argument("--action")
    sp.add_argument("--buy", nargs="*", metavar="ITEM")
    sp.add_argument("--emit-plan", metavar="FILE")
    sp.add_argument("--hours", type=float, default=8.0)
    sp.set_defaults(func=cmd_chain)
    sp = sub.add_parser("rank", help="best gold/h chains")
    sp.add_argument("--skill")
    sp.add_argument("--top", type=int, default=20)
    sp.add_argument("--all", action="store_true", help="include chains not available with current setup")
    sp.set_defaults(func=cmd_rank)
    sp = sub.add_parser("upgrades", help="upgrade payback")
    sp.add_argument("--skill")
    sp.add_argument("--top", type=int, default=30)
    sp.add_argument("--all", action="store_true", help="include upgrades whose requirements are not met")
    sp.set_defaults(func=cmd_upgrades)
    sp = sub.add_parser("bonuses", help="active bonuses for a skill")
    sp.add_argument("skill")
    sp.set_defaults(func=cmd_bonuses)
    sp = sub.add_parser("run", help="simulate a plan file")
    sp.add_argument("plan")
    sp.add_argument("--mc", type=int, default=0)
    sp.add_argument("--seed", type=int, default=0)
    sp.set_defaults(func=cmd_run)
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        args.func(args)
    except (DataError, ChainError, FileNotFoundError, json.JSONDecodeError, ValueError, RuntimeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0
