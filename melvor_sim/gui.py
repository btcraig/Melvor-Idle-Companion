"""Desktop GUI (tkinter).

    python -m melvor_sim gui

Tabs: Setup, Skills, Chain, Planner, Rank, Upgrades, Items.
Every setup change is saved to player.json and recompiles the game model.
"""
from __future__ import annotations

import json
import threading
import traceback
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox
from typing import Dict, List, Optional

import ttkbootstrap as ttk

from .chain import ChainAnalyzer, ChainError, ChainNode, ChainResult
from .data import DataError
from .game.bonuses import StatBlock
from .game.compile import Compiled, compile_game, profile_for
from .game.extract import GAMEDATA_DIR, extract
from .game.player import DEFAULT_PLAYER, Player
from .game.savefile import SAVE_ROOT, SaveInfo, find_saves, import_player, load_save
from .game.registry import NS, SKILLS, Registry, gold_cost, strip
from .game.skills import GP, KNOWLEDGE
from .game.upgrades import all_upgrades
from .models import LEVEL_CAP, xp_for_level
from .simulator import Simulator, run_monte_carlo
from .tkwidgets import (DEFAULT_THEME, KPI, ScrollFrame, SearchCombo, Table, apply_theme_styles, dur, fmt, section,
                        theme_families)

ROOT = Path(__file__).resolve().parent.parent
SETTINGS = ROOT / "settings.json"
ERROR_LOG = ROOT / "gui_error.log"
PLANS = ROOT / "plans"
DEFAULT_GAME_DIR = r"G:\SteamLibrary\steamapps\common\Melvor Idle 2"


def load_settings() -> dict:
    try:
        return json.loads(SETTINGS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"game_dir": DEFAULT_GAME_DIR}


def save_settings(s: dict) -> None:
    SETTINGS.write_text(json.dumps(s, indent=2), encoding="utf-8")


# =============================================================================== app
class App(ttk.Window):
    def __init__(self, player_path: Path = DEFAULT_PLAYER, gamedata: Path = GAMEDATA_DIR / "MelvorBase.json"):
        self.settings = load_settings()
        super().__init__(title="Melvor Idle 2 Simulator", themename=DEFAULT_THEME)
        theme = self.settings.get("theme", DEFAULT_THEME)
        if theme != DEFAULT_THEME and theme in self.style.theme_names():
            self.style.theme_use(theme)
        self.geometry("1440x900")
        self.minsize(1080, 680)
        self.player_path = Path(player_path)
        self.gamedata_path = Path(gamedata)
        self._pending = None
        self.reg: Optional[Registry] = None
        self.player = Player.load(self.player_path)
        self.compiled: Optional[Compiled] = None
        self.analyzer: Optional[ChainAnalyzer] = None
        self.listeners: List = []
        self._jobs: Dict[object, object] = {}   # owner -> token of its latest background job
        self.ready = False   # True once the window is fully built; False if startup was cancelled

        self.style.on_theme_change(apply_theme_styles)   # fonts + custom styles; re-runs on every switch

        # ---- header: title + status on the left, theme and file actions on the right
        bar = ttk.Frame(self, padding=(20, 14, 20, 10))
        bar.pack(fill="x")
        titles = ttk.Frame(bar)
        titles.pack(side="left")
        ttk.Label(titles, text="Melvor Idle 2 Simulator", style="Title.TLabel").pack(anchor="w")
        self.status = tk.StringVar()
        ttk.Label(titles, textvariable=self.status, style="Muted.TLabel").pack(anchor="w")
        actions = ttk.Frame(bar)
        actions.pack(side="right")
        ttk.Button(actions, text="Re-extract game data", bootstyle="secondary-outline",
                   command=self.re_extract).pack(side="right")
        ttk.Button(actions, text="Load player", bootstyle="secondary-outline",
                   command=self.load_player).pack(side="right", padx=6)
        ttk.Button(actions, text="Save player as", bootstyle="secondary-outline",
                   command=self.save_player_as).pack(side="right")
        ttk.Button(actions, text="Import from save", bootstyle="primary",
                   command=self.import_save).pack(side="right", padx=(0, 6))
        ttk.Separator(actions, orient="vertical").pack(side="right", fill="y", padx=14)
        self.dark = tk.BooleanVar(value=self.style.theme_mode == "dark")
        ttk.Checkbutton(actions, text="Dark", variable=self.dark, bootstyle="round-toggle",
                        command=self._theme_picked).pack(side="right", padx=(10, 0))
        self.theme_family = ttk.Combobox(actions, values=theme_families(self.style), state="readonly", width=14)
        self.theme_family.set(self.style.theme.name.rsplit("-", 1)[0])
        self.theme_family.pack(side="right")
        self.theme_family.bind("<<ComboboxSelected>>", lambda e: self._theme_picked())
        ttk.Label(actions, text="Theme", style="Muted.TLabel").pack(side="right", padx=(0, 6))
        ttk.Separator(self).pack(fill="x")

        self.nb = ttk.Notebook(self)
        self.nb.pack(fill="both", expand=True, padx=14, pady=(10, 14))
        if not self.load_registry():
            return
        self.recompile()
        self.setup_tab = SetupTab(self.nb, self)
        self.skills_tab = SkillsTab(self.nb, self)
        self.chain_tab = ChainTab(self.nb, self)
        self.planner_tab = PlannerTab(self.nb, self)
        self.rank_tab = RankTab(self.nb, self)
        self.upgrades_tab = UpgradesTab(self.nb, self)
        self.items_tab = ItemsTab(self.nb, self)
        for name, tab in (("Setup", self.setup_tab), ("Skills", self.skills_tab), ("Chain", self.chain_tab),
                          ("Planner", self.planner_tab), ("Rank", self.rank_tab), ("Upgrades", self.upgrades_tab),
                          ("Items", self.items_tab)):
            self.nb.add(tab, text=name)
        for cb in self.listeners:   # tabs registered after the first compile; no need to compile twice
            cb()
        self.ready = True

    def run_async(self, owner: object, work, done) -> None:
        """Run work() on a worker thread and pass its result to done() on the UI thread.

        work() must not touch any widget. A newer job from the same owner supersedes an older one,
        whose result is then dropped.
        """
        token = object()
        self._jobs[owner] = token
        box: dict = {}

        def worker() -> None:
            try:
                box["result"] = work()
            except BaseException as e:  # noqa: BLE001 - reported on the UI thread
                box["error"] = e

        th = threading.Thread(target=worker, daemon=True)
        th.start()

        def poll() -> None:
            if th.is_alive():
                self.after(40, poll)
                return
            if self._jobs.get(owner) is not token:
                return
            del self._jobs[owner]
            if "error" in box:
                e = box["error"]
                self.report_callback_exception(type(e), e, e.__traceback__)
            else:
                done(box["result"])
        self.after(40, poll)

    def _theme_picked(self) -> None:
        name = f"{self.theme_family.get()}-{'dark' if self.dark.get() else 'light'}"
        if name in self.style.theme_names():
            self.style.theme_use(name)
            self.settings["theme"] = name
            save_settings(self.settings)

    # ------------------------------------------------------------ errors
    def report_callback_exception(self, exc, val, tb):
        text = "".join(traceback.format_exception(exc, val, tb))
        try:
            with open(ERROR_LOG, "a", encoding="utf-8") as f:
                f.write(text + "\n")
        except OSError:
            pass
        if isinstance(val, (DataError, ChainError, ValueError, KeyError)):
            messagebox.showerror("Error", str(val), parent=self)
        else:
            messagebox.showerror("Unexpected error", f"{val}\n\nDetails written to {ERROR_LOG}", parent=self)

    # ------------------------------------------------------------- data
    def load_registry(self) -> bool:
        if not self.gamedata_path.exists():
            if not messagebox.askyesno("Game data missing",
                                       "No extracted game data found.\nExtract it from your Melvor Idle 2 install now?"):
                self.destroy()
                return False
            if not self.re_extract(initial=True):
                self.destroy()
                return False
        self.reg = Registry(self.gamedata_path)
        return True

    def re_extract(self, initial: bool = False) -> bool:
        d = filedialog.askdirectory(title="Melvor Idle 2 install folder",
                                    initialdir=self.settings.get("game_dir", DEFAULT_GAME_DIR), parent=self)
        if not d:
            return False
        try:
            files = extract(d, self.gamedata_path.parent)
        except Exception as e:  # noqa: BLE001
            messagebox.showerror("Extract failed", str(e), parent=self)
            return False
        self.settings["game_dir"] = d
        save_settings(self.settings)
        if not initial:
            self.reg = Registry(self.gamedata_path)
            self.recompile()
            self.setup_tab.refresh_all()
            messagebox.showinfo("Extracted", "\n".join(str(f) for f in files), parent=self)
        return True

    def load_player(self) -> None:
        f = filedialog.askopenfilename(title="Player setup", filetypes=[("JSON", "*.json")], parent=self,
                                       initialdir=str(self.player_path.parent))
        if f:
            self.player_path = Path(f)
            self.player = Player.load(self.player_path)
            self.recompile()
            self.setup_tab.refresh_all()

    def import_save(self) -> None:
        self.config(cursor="watch")
        self.update_idletasks()
        try:
            saves = find_saves()
        finally:
            self.config(cursor="")
        if saves:
            path = SavePicker(self, saves).result
        else:
            f = filedialog.askopenfilename(title="Melvor Idle 2 save", parent=self,
                                           filetypes=[("Melvor Idle 2 save", "*.sav"), ("All files", "*.*")],
                                           initialdir=str(SAVE_ROOT) if SAVE_ROOT.exists() else None)
            path = Path(f) if f else None
        if path is None:
            return
        res = import_player(self.reg, load_save(path), self.player)
        if not messagebox.askyesno(
                "Import from save",
                f"Replace the setup in {self.player_path.name} with character '{res.character}'?\n\n"
                "Levels, Mastery Guild ranks, shop purchases, toolbelt, equipment, pets, astrology nodes, "
                "farming plots and compost, ranching animals, fishing bait and bonfire come from the save.\n\n"
                + "\n".join(res.notes), parent=self):
            return
        self.player = res.player
        self.player.save(self.player_path)
        self.recompile()
        self.setup_tab.refresh_all()
        p = self.player
        messagebox.showinfo("Imported", f"Imported '{res.character}':\n"
                            f"total level {sum(p.levels.values())}, {len(p.shop)} shop purchases, "
                            f"{sum(len(v) for v in p.toolbelt.values())} toolbelt items, {len(p.pets)} pets, "
                            f"{len(p.astrology_nodes)} astrology nodes, {sum(p.plots.values())} farming plots, "
                            f"{sum(p.ranch_animals.values())} ranching animals.", parent=self)

    def save_player_as(self) -> None:
        f = filedialog.asksaveasfilename(title="Save player setup", defaultextension=".json", parent=self,
                                         filetypes=[("JSON", "*.json")], initialdir=str(self.player_path.parent))
        if f:
            self.player_path = Path(f)
            self.player.save(self.player_path)
            self.status.set(f"Player: {self.player_path}")

    def changed(self) -> None:
        """Called after any setup edit: save + recompile (debounced)."""
        if self._pending:
            self.after_cancel(self._pending)
        self._pending = self.after(250, self._apply_change)

    def _apply_change(self) -> None:
        self._pending = None
        self.player.save(self.player_path)
        self.recompile()

    def recompile(self) -> None:
        self.compiled = compile_game(self.reg, self.player)
        self.analyzer = ChainAnalyzer(self.compiled.data)
        n_unlocked = sum(1 for a in self.compiled.actions.values() if not a.locked)
        self.status.set(f"Player: {self.player_path.name}  |  {len(self.compiled.actions)} actions, "
                        f"{n_unlocked} available  |  data: {self.gamedata_path.name}")
        for cb in self.listeners:
            cb()

    # ----------------------------------------------------------- lookups
    def item_name(self, iid: str) -> str:
        if iid == GP:
            return "Gold Pieces"
        if iid == KNOWLEDGE:
            return "Knowledge"
        return self.reg.item_name(iid)

    def action_name(self, aid: str) -> str:
        a = self.compiled.actions.get(aid)
        return f"{a.name} ({a.skill})" if a else aid

    def profile(self):
        return profile_for(self.player)

    def open_chain(self, item: Optional[str] = None, action: Optional[str] = None) -> None:
        self.nb.select(self.chain_tab)
        self.chain_tab.analyze(item=item, action=action)


# ============================================================================ setup tab
class SetupTab(ttk.Frame):
    PAGES = ["All levels", "Pets & astrology", "Equipment"] + SKILLS

    def __init__(self, master, app: App):
        super().__init__(master, padding=(0, 12, 0, 0))
        self.app = app
        self.page_var = tk.StringVar(value=self.PAGES[0])
        nav = ScrollFrame(self, width=200)
        nav.pack(side="left", fill="y")
        nav.canvas.configure(width=190)
        for i, p in enumerate(self.PAGES):
            if i == 0:
                ttk.Label(nav.body, text="GENERAL", style="Hint.TLabel").pack(anchor="w", padx=8, pady=(0, 4))
            elif i == 3:
                ttk.Label(nav.body, text="SKILLS", style="Hint.TLabel").pack(anchor="w", padx=8, pady=(12, 4))
            ttk.Radiobutton(nav.body, text=p, value=p, variable=self.page_var, bootstyle="ghost-toolbutton",
                            command=self.show).pack(fill="x", pady=1)
        ttk.Separator(self, orient="vertical").pack(side="left", fill="y", padx=(8, 16))
        self.sf = ScrollFrame(self)
        self.sf.pack(side="left", fill="both", expand=True)
        self.show()

    def refresh_all(self) -> None:
        self.show()

    def page(self) -> str:
        return self.page_var.get() or self.PAGES[0]

    def show(self) -> None:
        self.sf.clear()
        p = self.page()
        b = self.sf.body
        if p == "All levels":
            self.levels_page(b)
        elif p == "Pets & astrology":
            self.pets_page(b)
        elif p == "Equipment":
            self.equipment_page(b)
        else:
            self.skill_page(b, p)

    # -- helpers -------------------------------------------------------------
    @staticmethod
    def _section(parent, title: str, hint: str = "") -> ttk.Frame:
        return section(parent, title, hint)

    def _spin(self, parent, value: int, lo: int, hi: int, cb, width=6) -> ttk.Spinbox:
        var = tk.StringVar(value=str(value))
        sp = ttk.Spinbox(parent, from_=lo, to=hi, textvariable=var, width=width)

        def apply(*_):
            try:
                v = int(float(var.get()))
            except ValueError:
                return
            cb(max(lo, min(hi, v)))
        sp.configure(command=apply)
        sp.bind("<FocusOut>", apply)
        sp.bind("<Return>", apply)
        return sp

    def _check(self, parent, text: str, value: bool, cb) -> ttk.Checkbutton:
        var = tk.BooleanVar(value=value)
        c = ttk.Checkbutton(parent, text=text, variable=var, bootstyle="round-toggle", command=lambda: cb(var.get()))
        c.var = var
        return c

    def _combo(self, parent, choices, current: Optional[str], cb, width=34) -> SearchCombo:
        sc = SearchCombo(parent, choices, width=width)
        sc.select_id(current)
        sc.bind("<<ComboboxSelected>>", lambda e: cb(sc.value or ""))
        return sc

    # -- pages ---------------------------------------------------------------
    def levels_page(self, b) -> None:
        f = self._section(b, "Skill levels")
        pl = self.app.player
        for i, s in enumerate(SKILLS):
            r, c = divmod(i, 3)
            ttk.Label(f, text=s, width=14).grid(row=r, column=c * 2, sticky="w", pady=2)

            def setlvl(v, s=s):
                pl.levels[s] = v
                self.app.changed()
            self._spin(f, pl.level(s), 1, LEVEL_CAP, setlvl).grid(row=r, column=c * 2 + 1, sticky="w", padx=(0, 24))
        ttk.Label(b, text="Levels gate recipes, plots and shop upgrades. Mastery ranks, gear and skill-specific "
                          "options are on each skill's page.", style="Muted.TLabel", wraplength=700).pack(anchor="w")

    def pets_page(self, b) -> None:
        reg, pl = self.app.reg, self.app.player
        f = self._section(b, "Pets owned", "double-click to toggle")
        t = Table(f, [("owned", "Owned", 60, "center"), ("name", "Pet", 160, "w"), ("bonus", "Bonus", 520, "w")],
                  height=8, on_double=lambda iid: self._toggle(pl.pets, iid, t, rows_pets))

        def rows_pets():
            out = []
            for pet in reg.all("Pet"):
                bon = "; ".join(f"{x['Stat']['Name']} {x['Value']:+g}" for x in
                                ((pet.get("Bonuses") or {}).get("Component") or []))
                out.append({"iid": pet["Id"], "owned": "yes" if pet["Id"] in pl.pets else "",
                            "name": pet.get("DisplayName", pet["Id"]), "bonus": bon})
            return out
        t.set_rows(rows_pets())
        t.pack(fill="x")

        f2 = self._section(b, "Astrology nodes unlocked", "double-click to toggle; select several with the buttons")
        t2 = Table(f2, [("owned", "On", 40, "center"), ("con", "Constellation", 110, "w"), ("node", "Node", 90, "w"),
                        ("bonus", "Bonus", 560, "w")], height=16,
                   on_double=lambda iid: self._toggle(pl.astrology_nodes, iid, t2, rows_nodes))

        def rows_nodes():
            out = []
            for con in reg.all("AstrologyConstellation"):
                for nid in reg.constellation_nodes(con):
                    node = reg.obj("AstrologyNode", nid)
                    if not node:
                        continue
                    bon = "; ".join(
                        f"{x['Stat']['Name']} {x['Value']:+g} ({strip(((x.get('LocalContext') or {}).get('Component') or {}).get('Entity')) or 'all'})"
                        for x in ((node.get("Bonuses") or {}).get("Component") or []))
                    out.append({"iid": nid, "owned": "yes" if nid in pl.astrology_nodes else "",
                                "con": con.get("DisplayName", con["Id"]), "node": node.get("DisplayName", nid),
                                "bonus": bon})
            return out
        t2.set_rows(rows_nodes())
        t2.pack(fill="x")
        row = ttk.Frame(f2)
        row.pack(fill="x", pady=(6, 0))

        def bulk(on: bool):
            ids = [r["iid"] for r in rows_nodes()]
            pl.astrology_nodes = ids if on else []
            t2.set_rows(rows_nodes())
            self.app.changed()
        ttk.Button(row, text="Unlock all", bootstyle="secondary-outline", command=lambda: bulk(True)).pack(side="left")
        ttk.Button(row, text="Clear all", bootstyle="secondary-outline", command=lambda: bulk(False)).pack(side="left", padx=6)

    def equipment_page(self, b) -> None:
        reg, pl = self.app.reg, self.app.player
        skilling = {"Experience", "Global"} | {f"{s}Action" for s in
                                               ("Woodcutting", "Mining", "Fishing", "Farming", "Cooking", "Artisan",
                                                "Firemaking", "Herblore", "Thieving", "Hunting", "Ranching",
                                                "Astrology")} | {"Agility"}
        f = self._section(b, "Worn equipment with skilling bonuses", "double-click to toggle")
        t = Table(f, [("owned", "Worn", 50, "center"), ("name", "Item", 220, "w"), ("bonus", "Bonus", 520, "w")],
                  height=22, on_double=lambda iid: self._toggle(pl.equipment, iid, t, rows))

        def rows():
            out = []
            for it in reg.items.values():
                eq = it.capabilities.get(NS + "Equipment")
                if not eq:
                    continue
                comps = (eq.get("Bonuses") or {}).get("Component") or []
                sk = [x for x in comps if strip(x["Stat"]["StatsType"]) in skilling]
                if not sk:
                    continue
                out.append({"iid": it.id, "owned": "yes" if it.id in pl.equipment else "", "name": it.name,
                            "bonus": "; ".join(f"{x['Stat']['Name']} {x['Value']:+g}" for x in sk)})
            return sorted(out, key=lambda r: r["name"])
        t.set_rows(rows())
        t.pack(fill="x")

    def _toggle(self, lst: List[str], iid: str, table: Table, rows_fn) -> None:
        if iid in lst:
            lst.remove(iid)
        else:
            lst.append(iid)
        table.set_rows(rows_fn())
        self.app.changed()

    def skill_page(self, b, skill: str) -> None:
        reg, pl = self.app.reg, self.app.player
        top = self._section(b, skill)
        ttk.Label(top, text="Level").grid(row=0, column=0, sticky="w")

        def setlvl(v):
            pl.levels[skill] = v
            self.app.changed()
        self._spin(top, pl.level(skill), 1, LEVEL_CAP, setlvl).grid(row=0, column=1, sticky="w", padx=(4, 20))
        ranks = reg.mastery_ranks(skill)
        if ranks:
            ttk.Label(top, text="Mastery Guild rank").grid(row=0, column=2, sticky="w")
            choices = [(str(i + 1), f"{i + 1}. {r.get('DisplayName', r['Id'])}") for i, r in enumerate(ranks)]

            def setrank(v):
                pl.mastery_rank[skill] = int(v or 1)
                self.app.changed()
            self._combo(top, choices, str(pl.mastery_rank.get(skill, 1)), setrank, width=28).grid(
                row=0, column=3, sticky="w", padx=4)
            bon = []
            for idx, mb in reg.mastery_bonuses(skill):
                comps = ((mb.get("Rewards") or {}).get("Bonuses") or {}).get("Component") or []
                if comps:
                    bon.append(f"rank {idx + 1}: " + ", ".join(f"{x['Stat']['Name']} {x['Value']:+g}" for x in comps))
            if bon:
                ttk.Label(top, text="   ".join(bon), style="Muted.TLabel", wraplength=900).grid(
                    row=1, column=0, columnspan=6, sticky="w", pady=(4, 0))

        slots = reg.toolbelt_slots(skill)
        if slots:
            tb = self._section(b, "Toolbelt")
            equipped = pl.toolbelt.setdefault(skill, [])
            for i, slot in enumerate(slots):
                items = reg.toolbelt_items(slot)
                if not items:
                    continue
                label = slot.replace(skill, "") or slot
                ttk.Label(tb, text=label).grid(row=i, column=0, sticky="w", pady=2)
                cur = next((x for x in equipped if x in {it.id for it in items}), "")
                choices = [("", "(none)")] + [(it.id, f"{it.name}  [{self._bonus_text(it)}]") for it in
                                              sorted(items, key=lambda x: x.name)]

                def setslot(v, ids={it.id for it in items}):
                    lst = pl.toolbelt.setdefault(skill, [])
                    lst[:] = [x for x in lst if x not in ids] + ([v] if v else [])
                    self.app.changed()
                self._combo(tb, choices, cur, setslot, width=70).grid(row=i, column=1, sticky="w", padx=4)

        getattr(self, f"extra_{skill.lower()}", lambda b: None)(b)

        sh = self._section(b, "Shop upgrades", "double-click to toggle owned")
        ups = [sp for sp in reg.shop_upgrades(skill)]
        t = Table(sh, [("owned", "Owned", 62, "center"), ("name", "Upgrade", 220, "w"), ("cost", "Gold", 100, "e"),
                       ("other", "Other cost", 200, "w"), ("req", "Requirements", 170, "w"),
                       ("bonus", "Bonus", 360, "w")],
                  height=min(14, max(4, len(ups))), on_double=lambda iid: self._toggle(pl.shop, iid, t, rows))

        def rows():
            out = []
            for sp in ups:
                bon = "; ".join(f"{x['Stat']['Name']} {x['Value']:+g}" for x in
                                (((sp.get("Provides") or {}).get("Bonuses") or {}).get("Component") or []))
                other = ", ".join(f"{q:g} {self.app.item_name(strip(i['Item']))}" for i in
                                  ((sp.get("Costs") or {}).get("Items") or []) for q in [i["Quantity"]])
                out.append({"iid": sp["Id"], "owned": "yes" if sp["Id"] in pl.shop else "",
                            "name": sp.get("DisplayName", sp["Id"]), "cost": gold_cost(sp.get("Costs")),
                            "_digits": 0, "other": other,
                            "req": "met" if pl.meets(sp.get("Requirements")) else "not met", "bonus": bon,
                            "_tags": () if pl.meets(sp.get("Requirements")) else ("locked",)})
            return out
        t.set_rows(rows())
        t.pack(fill="x")

        act = self._section(b, "Active bonuses for this skill")
        txt = ttk.Text(act, height=8, wrap="word", relief="flat", borderwidth=0, padx=10, pady=8)
        sb = self.app.player.stat_block(reg)
        lines = []
        for src, bons in sb.sources(skill).items():
            lines.append(f"{src}: " + "; ".join(bons))
        txt.insert("1.0", "\n".join(lines) or "No bonuses active.")
        txt.configure(state="disabled")
        txt.pack(fill="x")

    @staticmethod
    def _bonus_text(it) -> str:
        tb = it.capabilities.get(NS + "Toolbelt") or {}
        comps = (tb.get("Bonuses") or {}).get("Component") or []
        return ", ".join(f"{x['Stat']['Name']} {x['Value']:+g}" for x in comps)[:120]

    # -- skill extras --------------------------------------------------------
    def extra_fishing(self, b) -> None:
        reg, pl = self.app.reg, self.app.player
        f = self._section(b, "Bait", "one used per cast")
        baits = reg.items_with_capability("FishingBait")
        choices = [("", "(none)")]
        for it in baits:
            comps = (it.capabilities[NS + "FishingBait"].get("Bonuses") or {}).get("Component") or []
            choices.append((it.id, f"{it.name}  [" + ", ".join(f"{x['Stat']['Name']} {x['Value']:+g}" for x in comps) + "]"))

        def setbait(v):
            pl.bait["Fishing"] = v
            self.app.changed()
        self._combo(f, choices, pl.bait.get("Fishing", ""), setbait, width=70).pack(anchor="w")
        ttk.Label(f, text="Special items roll rarest first (max two per catch). Junk is the miss result of the fish "
                          "chance.", style="Muted.TLabel").pack(anchor="w", pady=(4, 0))

    def extra_hunting(self, b) -> None:
        pl = self.app.player
        f = self._section(b, "Hunting options")

        def setbait(v):
            pl.bait["Hunting"] = "preferred" if v else ""
            self.app.changed()
        self._check(f, "Use each animal's preferred bait (one per trap attempt)", bool(pl.bait.get("Hunting")),
                    setbait).grid(row=0, column=0, columnspan=2, sticky="w")
        ttk.Label(f, text="Average size multiplier").grid(row=1, column=0, sticky="w", pady=(6, 0))
        var = tk.StringVar(value=str(pl.hunting_size))
        e = ttk.Entry(f, textvariable=var, width=8)
        e.grid(row=1, column=1, sticky="w", pady=(6, 0))

        def apply(*_):
            try:
                pl.hunting_size = max(0.1, float(var.get()))
                self.app.changed()
            except ValueError:
                pass
        e.bind("<FocusOut>", apply)
        e.bind("<Return>", apply)

    def extra_firemaking(self, b) -> None:
        reg, pl = self.app.reg, self.app.player
        f = self._section(b, "Active bonfire")
        choices = [("", "(none)")] + [(x["Id"], f"{x.get('DisplayName', x['Id'])}  ({gold_cost(x.get('Costs')):,.0f} GP)")
                                     for x in reg.all("FiremakingBonfire")]

        def setbf(v):
            pl.bonfire = v
            self.app.changed()
        self._combo(f, choices, pl.bonfire, setbf).pack(anchor="w")

    def extra_ranching(self, b) -> None:
        reg, pl = self.app.reg, self.app.player
        f = self._section(b, "Animals kept", "each animal is one production slot")
        for i, an in enumerate(reg.recipes("Ranching")):
            r, c = divmod(i, 2)
            name = an["DisplayName"]["Singular"] if isinstance(an.get("DisplayName"), dict) else an["Id"]
            ttk.Label(f, text=name, width=16).grid(row=r, column=c * 2, sticky="w", pady=1)

            def setn(v, aid=an["Id"]):
                pl.ranch_animals[aid] = v
                self.app.changed()
            self._spin(f, int(pl.ranch_animals.get(an["Id"], 0)), 0, 200, setn).grid(
                row=r, column=c * 2 + 1, sticky="w", padx=(0, 30))
        g = self._section(b, "Average happiness", "0-1")
        var = tk.StringVar(value=str(pl.ranching_happiness))
        e = ttk.Entry(g, textvariable=var, width=8)
        e.pack(anchor="w")

        def apply(*_):
            try:
                pl.ranching_happiness = max(0.0, min(1.0, float(var.get())))
                self.app.changed()
            except ValueError:
                pass
        e.bind("<FocusOut>", apply)
        e.bind("<Return>", apply)

    def extra_farming(self, b) -> None:
        reg, pl = self.app.reg, self.app.player
        f = self._section(b, "Plots")
        heads = ["Category", "Owned", "Next plot", "Compost", "Watered", "Farmhand automation"]
        for c, h in enumerate(heads):
            ttk.Label(f, text=h, style="Muted.TLabel").grid(row=0, column=c, sticky="w", padx=4)
        compost_items = reg.items_with_capability("Compost")
        for r, cat in enumerate(reg.farming_categories(), start=1):
            cid = cat["Id"]
            plots = reg.farming_plots(cid)
            owned = int(pl.plots.get(cid, 0))
            ttk.Label(f, text=cat.get("DisplayName", cid)).grid(row=r, column=0, sticky="w", padx=4, pady=2)

            def setn(v, cid=cid):
                pl.plots[cid] = v
                self.app.changed()
                self.after(300, self.show)
            self._spin(f, owned, 0, len(plots), setn, width=4).grid(row=r, column=1, sticky="w", padx=4)
            if owned < len(plots):
                nxt = plots[owned]
                req = "" if pl.meets(nxt.get("Requirements")) else "  (locked)"
                ttk.Label(f, text=f"{nxt.get('DisplayName')}: {gold_cost(nxt.get('Costs')):,.0f} GP{req}").grid(
                    row=r, column=2, sticky="w", padx=4)
            else:
                ttk.Label(f, text="all owned").grid(row=r, column=2, sticky="w", padx=4)
            if cat.get("CanCompost"):
                ch = [("", "(none)")] + [(it.id, it.name) for it in compost_items]

                def setc(v, cid=cid):
                    pl.compost[cid] = v
                    self.app.changed()
                self._combo(f, ch, pl.compost.get(cid, ""), setc, width=16).grid(row=r, column=3, sticky="w", padx=4)
            if cat.get("CanWater"):
                def setw(v, cid=cid):
                    pl.watering[cid] = v
                    self.app.changed()
                self._check(f, "+15 disease prot.", pl.watering.get(cid, False), setw).grid(
                    row=r, column=4, sticky="w", padx=4)

            def seta(v, cid=cid):
                pl.farming_automated[cid] = v
                self.app.changed()
            self._check(f, "pay Wine", pl.farming_automated.get(cid, False), seta).grid(
                row=r, column=5, sticky="w", padx=4)
        ttk.Label(b, text="Yield = base x (1 + compost/bonuses) x (1 - (disease left + pest left)/100). Disease and pest "
                          "come from the plot category and crop; watering and gear add protection. Sprinkler shop "
                          "upgrades water automatically. The best crop per category is chosen on the Skills tab.",
                  style="Muted.TLabel", wraplength=900).pack(anchor="w")


# ============================================================================ skills tab
class SkillsTab(ttk.Frame):
    def __init__(self, master, app: App):
        super().__init__(master, padding=(4, 14, 4, 4))
        self.app = app
        row = ttk.Frame(self)
        row.pack(fill="x")
        ttk.Label(row, text="Skill").pack(side="left")
        self.skill = ttk.Combobox(row, values=SKILLS, state="readonly", width=16)
        self.skill.set("Woodcutting")
        self.skill.pack(side="left", padx=4)
        self.skill.bind("<<ComboboxSelected>>", lambda e: self.refresh())
        ttk.Label(row, text="Target level").pack(side="left", padx=(16, 0))
        self.target = tk.StringVar(value="")
        e = ttk.Spinbox(row, from_=2, to=LEVEL_CAP, textvariable=self.target, width=5, command=self.refresh)
        e.pack(side="left", padx=4)
        e.bind("<Return>", lambda ev: self.refresh())
        self.only = tk.BooleanVar(value=False)
        ttk.Checkbutton(row, text="Only available", variable=self.only, bootstyle="round-toggle", command=self.refresh).pack(side="left", padx=16)
        self.head = tk.StringVar()
        ttk.Label(row, textvariable=self.head, style="Muted.TLabel").pack(side="left", padx=16)
        cols = [("name", "Action", 220, "w"), ("lvl", "Lvl", 45, "e"), ("mode", "Mode", 65, "w"),
                ("secs", "Sec/action", 90, "e"), ("xph", "XP/h", 85, "e"), ("main", "Main output / h", 230, "w"),
                ("raw", "Gold/h (inputs at cost)", 180, "e"), ("chain", "Gold/h (full chain)", 140, "e"),
                ("bott", "Bottleneck", 120, "w"), ("hours", "Hours to target", 115, "e"), ("notes", "Notes", 420, "w")]
        self.table = Table(self, cols, height=26, on_double=lambda iid: app.open_chain(action=iid))
        self.table.pack(fill="both", expand=True, pady=(6, 0))
        ttk.Label(self, text="Double-click an action to open its full production chain. Gold/h (inputs at cost): inputs "
                             "at shop price, or sell price if not sold in the shop. Full chain: every input produced or "
                             "bought; plot and animal slot limits apply.", style="Muted.TLabel").pack(anchor="w")
        app.listeners.append(self.refresh)

    def refresh(self) -> None:
        app = self.app
        skill = self.skill.get()
        try:
            target = int(self.target.get()) if self.target.get() else None
        except ValueError:
            target = None
        prof = app.profile()
        rows_by = {r.action_id: r for r in app.analyzer.skill_report(skill.lower(), prof, target)}
        lvl = app.player.level(skill)
        self.head.set(f"{skill} level {lvl} ({xp_for_level(lvl):,} xp)")
        out = []
        for aid, r in rows_by.items():
            c = app.compiled.actions[aid]
            if self.only.get() and c.locked:
                continue
            main = max(r.items_per_hour.items(), key=lambda kv: kv[1] * app.compiled.data.items[kv[0]].sell_price
                       if kv[0] in app.compiled.data.items else 0, default=None)
            out.append({
                "iid": aid, "name": c.name, "lvl": c.level_req, "_digits": 0, "mode": c.mode,
                "secs": c.interval_s, "xph": r.xp_per_hour,
                "main": f"{main[1]:,.1f} {app.item_name(main[0])}" if main else "-",
                "raw": r.gold_per_hour_raw, "chain": r.chain_gold_per_hour, "bott": r.chain_bottleneck,
                "hours": r.hours_to_target, "notes": "; ".join(c.notes) or r.chain_error,
                "_tags": ("locked",) if c.locked else (),
            })
        self.table.set_rows(out)


# ============================================================================ chain tab
class ChainTab(ttk.Frame):
    def __init__(self, master, app: App):
        super().__init__(master, padding=(4, 14, 4, 4))
        self.app = app
        self.buy: set = set()
        self.producers: Dict[str, str] = {}
        self.result: Optional[ChainResult] = None
        row = ttk.Frame(self)
        row.pack(fill="x")
        self.kind = tk.StringVar(value="item")
        ttk.Radiobutton(row, text="Item", value="item", variable=self.kind, bootstyle="primary-toolbutton", width=7, command=self.fill_targets).pack(side="left")
        ttk.Radiobutton(row, text="Action", value="action", variable=self.kind, bootstyle="primary-toolbutton", width=7, command=self.fill_targets).pack(side="left")
        self.target = SearchCombo(row, width=50)
        self.target.pack(side="left", padx=6)
        self.target.bind("<<ComboboxSelected>>", lambda e: self.analyze())
        ttk.Button(row, text="Analyse", bootstyle="primary", command=self.analyze).pack(side="left")
        self.byp = tk.BooleanVar(value=True)
        ttk.Checkbutton(row, text="Value by-products", variable=self.byp, bootstyle="round-toggle", command=self.analyze).pack(side="left", padx=10)
        ttk.Button(row, text="Reset choices", bootstyle="secondary-outline", command=self.reset).pack(side="left")
        ttk.Label(row, text="Plan hours").pack(side="left", padx=(20, 2))
        self.hours = tk.StringVar(value="8")
        ttk.Entry(row, textvariable=self.hours, width=6).pack(side="left")
        ttk.Button(row, text="Send to planner", bootstyle="primary-outline", command=self.to_planner).pack(side="left", padx=4)

        kp = ttk.Frame(self)
        kp.pack(fill="x", pady=6)
        self.kpis = {k: KPI(kp, lab) for k, lab in (("gph", "Gold / hour"), ("gpm", "Gold / min"), ("uph", "Units / hour"),
                                                    ("bott", "Bottleneck"), ("util", "Player time used"),
                                                    ("xp", "XP / hour"))}
        for k in self.kpis.values():
            k.pack(side="left", padx=(0, 10))
        self.locked = tk.StringVar()
        ttk.Label(self, textvariable=self.locked, style="Danger.TLabel").pack(anchor="w")

        pan = ttk.Panedwindow(self, orient="horizontal")
        pan.pack(fill="both", expand=True)
        left = ttk.Frame(pan)
        pan.add(left, weight=3)
        self.tree = Table(left, [("qty", "Qty / root", 90, "e"), ("src", "Source", 230, "w"),
                                 ("actions", "Actions", 80, "e"), ("buy", "Buy price", 80, "e")],
                          height=16, tree=True, tree_heading="Item", tree_width=230,
                          on_double=self.toggle_buy, on_select=self.node_selected)
        self.tree.pack(fill="both", expand=True)
        rec = ttk.Frame(left)
        rec.pack(fill="x", pady=4)
        ttk.Label(rec, text="Recipe for selected item:").pack(side="left")
        self.recipe = SearchCombo(rec, width=50)
        self.recipe.pack(side="left", padx=4)
        self.recipe.bind("<<ComboboxSelected>>", lambda e: self.set_recipe())
        ttk.Label(left, text="Double-click a node to toggle buying it instead of producing it.",
                  style="Muted.TLabel").pack(anchor="w")
        right = ttk.Notebook(pan)
        pan.add(right, weight=2)
        self.t_limits = Table(right, [("name", "Limit", 200, "w"), ("v", "Units / h", 100, "e")], height=8)
        self.t_hour = Table(right, [("name", "Per hour", 220, "w"), ("v", "Value", 110, "e")], height=8)
        self.t_items = Table(right, [("name", "Item", 220, "w"), ("v", "Per hour", 110, "e")], height=8)
        self.t_split = Table(right, [("name", "Action", 240, "w"), ("v", "Share of player time", 130, "e")], height=8)
        self.t_stop = Table(right, [("name", "Sell this instead", 200, "w"), ("v", "Gold / h", 100, "e"),
                                    ("d", "Full chain vs", 100, "e")], height=8)
        for t, name in ((self.t_hour, "Gold"), (self.t_limits, "Limits"), (self.t_items, "Items/XP"),
                        (self.t_split, "Time split"), (self.t_stop, "Stop early")):
            right.add(t, text=name)
        app.listeners.append(self.on_recompile)
        self.fill_targets()

    def on_recompile(self) -> None:
        self.fill_targets()
        if self.result:
            self.analyze(quiet=True)

    def fill_targets(self) -> None:
        app = self.app
        cur = self.target.value
        if self.kind.get() == "item":
            ids = sorted({iid for a in app.compiled.data.actions.values() for iid in a.outputs},
                         key=lambda i: app.item_name(i))
            self.target.set_choices([(i, app.item_name(i)) for i in ids if i not in (GP,)])
        else:
            self.target.set_choices(sorted(((aid, app.action_name(aid)) for aid in app.compiled.actions),
                                           key=lambda x: x[1]))
        if cur:
            self.target.select_id(cur)

    def reset(self) -> None:
        self.buy.clear()
        self.producers.clear()
        self.analyze()

    def analyzer(self) -> ChainAnalyzer:
        return ChainAnalyzer(self.app.compiled.data, buy=self.buy, producers=self.producers,
                             value_byproducts=self.byp.get())

    def analyze(self, item: Optional[str] = None, action: Optional[str] = None, quiet: bool = False) -> None:
        if item or action:
            self.kind.set("item" if item else "action")
            self.fill_targets()
            self.target.select_id(item or action)
        tid = self.target.value
        if not tid:
            return
        an = self.analyzer()
        try:
            r = an.analyze(tid) if self.kind.get() == "item" else an.analyze_action(tid)
        except ChainError as e:
            if not quiet:
                messagebox.showerror("Chain", str(e), parent=self)
            return
        self.result = r
        self.render(r, an)

    def render(self, r: ChainResult, an: ChainAnalyzer) -> None:
        app = self.app
        self.kpis["gph"].set(fmt(r.gold_per_hour))
        self.kpis["gpm"].set(fmt(r.gold_per_min))
        self.kpis["uph"].set(fmt(r.units_per_hour))
        self.kpis["bott"].set(r.bottleneck)
        self.kpis["util"].set(f"{r.active_utilization * 100:.1f}%")
        self.kpis["xp"].set(", ".join(f"{k} {v:,.0f}" for k, v in r.xp_per_hour().items()) or "-")
        locked = [a for a in r.action_counts if app.compiled.actions.get(a) and app.compiled.actions[a].locked]
        self.locked.set(("Not available with current setup: " + ", ".join(app.action_name(a) for a in locked))
                        if locked else "")
        self.tree.clear()
        counter = [0]

        def add(node: ChainNode, parent: str) -> None:
            counter[0] += 1
            iid = f"n{counter[0]}"
            it = app.compiled.data.items.get(node.item_id or "")
            src = {"buy": "bought", "loop": "loop: supplied at its own value",
                   "stock": "from your bank (at sell value)"}.get(node.source) or \
                ("passive " if node.passive else "") + app.action_name(node.action_id) + \
                ("  (expanded above)" if node.repeat else "")
            row = {"iid": iid, "qty": node.qty, "_digits": 3, "src": src,
                   "actions": node.actions if node.source == "action" else "",
                   "buy": it.buy_price if it and it.buy_price is not None else "",
                   "_item": node.item_id, "_tags": ("bad",) if node.action_id in locked else ()}
            self.tree.insert_tree(parent, row, text=app.item_name(node.item_id) if node.item_id
                                  else app.action_name(node.action_id))
            for c in node.children:
                add(c, iid)
        add(r.root, "")
        aph = r.actions_per_hour
        self.t_limits.set_rows([{"iid": k, "name": k + ("  <- bottleneck" if k == r.bottleneck else ""),
                                 "v": v * r.units_per_action} for k, v in r.limits().items()] +
                               [{"iid": "slots_" + p, "name": f"slots {p}: {b:.2f} / {r.capacities.get(p, 0)} busy",
                                 "v": ""} for p, b in r.slots_busy().items()])
        self.t_hour.set_rows([
            {"iid": "o", "name": "Output value", "v": r.output_value * aph},
            {"iid": "b", "name": "By-product value", "v": r.byproduct_value * aph},
            {"iid": "c", "name": "Bought inputs", "v": -r.buy_cost * aph},
            {"iid": "p", "name": "Profit", "v": r.gold_per_hour, "_tags": ("bold",)},
        ] + [{"iid": "buy_" + k, "name": f"buy {app.item_name(k)} / h", "v": v * aph} for k, v in r.bought.items()])
        rows = [{"iid": "i_" + k, "name": app.item_name(k), "v": v} for k, v in r.items_per_hour().items()]
        rows += [{"iid": "x_" + k, "name": f"{k} XP", "v": v} for k, v in r.xp_per_hour().items()]
        rows += [{"iid": "m_" + k, "name": f"{app.action_name(k)} mastery XP", "v": v}
                 for k, v in r.mastery_per_hour().items()]
        self.t_items.set_rows(rows)
        self.t_split.set_rows([{"iid": a, "name": app.action_name(a), "v": f"{s * 100:.1f}%"}
                               for a, s in sorted(r.time_share().items(), key=lambda kv: -kv[1])])
        stop = []
        for iid, ir in an.intermediates(r).items():
            d = r.gold_per_hour - ir.gold_per_hour
            stop.append({"iid": iid, "name": app.item_name(iid), "v": ir.gold_per_hour, "d": d,
                         "_tags": ("good",) if d >= 0 else ("bad",)})
        self.t_stop.set_rows(stop)

    def toggle_buy(self, iid: str) -> None:
        item = self.tree.rows.get(iid, {}).get("_item")
        if not item or (self.result and item == self.result.target and self.kind.get() == "item"):
            return
        data = self.app.compiled.data
        if item in self.buy:
            self.buy.discard(item)
        elif item in data.bought and item in self.producers:      # was switched to "make": buy again
            del self.producers[item]
        elif item in data.bought:                                  # bought by default: make it instead
            found = data.producers_of(item)
            if not found:
                messagebox.showinfo("Chain", f"Nothing makes {self.app.item_name(item)}; it can only be bought.",
                                    parent=self)
                return
            unlocked = [a for a in found if not self.app.compiled.actions[a.id].locked]
            self.producers[item] = (unlocked or found)[0].id
        else:
            if self.app.compiled.data.items[item].buy_price is None:
                messagebox.showinfo("Chain", f"{self.app.item_name(item)} has no shop price; it can't be bought.",
                                    parent=self)
                return
            self.buy.add(item)
        self.analyze()

    def node_selected(self, iid: str) -> None:
        item = self.tree.rows.get(iid, {}).get("_item")
        if not item:
            self.recipe.set_choices([])
            self.recipe.set("")
            return
        prods = [aid for aid, a in self.app.compiled.data.actions.items() if item in a.outputs]
        self.recipe.set_choices([(aid, self.app.action_name(aid)) for aid in prods])
        self._recipe_item = item
        cur = self.app.compiled.data.producer_of(item, self.producers)
        self.recipe.select_id(cur.id if cur else None)

    def set_recipe(self) -> None:
        aid = self.recipe.value
        item = getattr(self, "_recipe_item", None)
        if aid and item:
            self.producers[item] = aid
            self.analyze()

    def to_planner(self) -> None:
        if not self.result:
            return
        try:
            hours = float(self.hours.get())
        except ValueError:
            hours = 8.0
        plan = self.analyzer().emit_plan(self.result, hours, "")
        self.app.planner_tab.set_plan(plan)
        self.app.nb.select(self.app.planner_tab)


# ============================================================================ planner tab
STEP_TYPES = [("action", "Active action"), ("passive_start", "Start passive"), ("passive_stop", "Stop passive"),
              ("wait_for_passive", "Wait for harvest"), ("wait_minutes", "Wait (minutes)"), ("buy", "Buy"),
              ("sell", "Sell"), ("repeat", "Repeat block")]
PARAMS = {"action": ["minutes", "hours", "count", "until_exhausted"], "passive_start": ["slots"], "buy": ["qty"],
          "sell": ["qty", "all"], "wait_minutes": ["minutes"], "repeat": ["times"]}


class PlannerTab(ttk.Frame):
    def __init__(self, master, app: App):
        super().__init__(master, padding=(4, 14, 4, 4))
        self.app = app
        self.plan: dict = {"steps": [], "sell_remaining": True, "starting_gold": 0}
        top = ttk.Frame(self)
        top.pack(fill="x")
        ttk.Button(top, text="New", bootstyle="secondary-outline", command=lambda: self.set_plan({"steps": []})).pack(side="left")
        ttk.Button(top, text="Load", bootstyle="secondary-outline", command=self.load).pack(side="left", padx=4)
        ttk.Button(top, text="Save", bootstyle="secondary-outline", command=self.save).pack(side="left")
        ttk.Label(top, text="Starting gold").pack(side="left", padx=(20, 2))
        self.gold = tk.StringVar(value="0")
        ttk.Entry(top, textvariable=self.gold, width=10).pack(side="left")
        self.sellrem = tk.BooleanVar(value=True)
        ttk.Checkbutton(top, text="Value unsold items", variable=self.sellrem, bootstyle="round-toggle").pack(side="left", padx=10)
        ttk.Label(top, text="Monte Carlo runs").pack(side="left", padx=(20, 2))
        self.mc = tk.StringVar(value="0")
        ttk.Spinbox(top, from_=0, to=5000, textvariable=self.mc, width=6).pack(side="left")
        ttk.Label(top, text="Seed").pack(side="left", padx=(8, 2))
        self.seed = tk.StringVar(value="0")
        ttk.Entry(top, textvariable=self.seed, width=6).pack(side="left")
        ttk.Button(top, text="▶  Run", bootstyle="success", width=10, command=self.run).pack(side="left", padx=10)

        pan = ttk.Panedwindow(self, orient="horizontal")
        pan.pack(fill="both", expand=True, pady=6)
        left = ttk.Frame(pan)
        pan.add(left, weight=1)
        self.steps = Table(left, [("n", "#", 35, "e"), ("type", "Step", 120, "w"), ("target", "Target", 230, "w"),
                                  ("param", "Parameter", 120, "w")], height=10, on_select=self.load_step)
        self.steps.pack(fill="both", expand=True)
        form = section(left, "Step", "pick a type, target and parameter")
        self.stype = ttk.Combobox(form, values=[lab for _, lab in STEP_TYPES], state="readonly", width=18)
        self.stype.set(STEP_TYPES[0][1])
        self.stype.grid(row=0, column=0, padx=2)
        self.stype.bind("<<ComboboxSelected>>", lambda e: self.type_changed())
        self.starget = SearchCombo(form, width=28)
        self.starget.grid(row=0, column=1, padx=2)
        self.sparam = ttk.Combobox(form, state="readonly", width=14)
        self.sparam.grid(row=0, column=2, padx=2)
        self.svalue = tk.StringVar(value="30")
        ttk.Entry(form, textvariable=self.svalue, width=10).grid(row=0, column=3, padx=2)
        btns = ttk.Frame(form)
        btns.grid(row=1, column=0, columnspan=4, sticky="w", pady=(6, 0))
        for text, cmd in (("Add", self.add_step), ("Update", self.update_step), ("Delete", self.del_step),
                          ("Up", lambda: self.move(-1)), ("Down", lambda: self.move(1)),
                          ("Edit repeat steps...", self.edit_repeat)):
            ttk.Button(btns, text=text, command=cmd, bootstyle="primary" if text == "Add" else "secondary-outline").pack(side="left", padx=2)
        ttk.Label(left, text="Passive tasks keep running during every later step. Repeat blocks hold their own step "
                             "list (JSON).", style="Muted.TLabel", wraplength=640).pack(anchor="w")

        right = ttk.Frame(pan)
        pan.add(right, weight=1)
        kp = ttk.Frame(self)
        kp.pack(fill="x", before=pan, pady=(10, 0))
        self.kpis = {k: KPI(kp, lab) for k, lab in (("gpm", "Gold / min"), ("gph", "Gold / hour"), ("net", "Net gold"),
                                                    ("wall", "Wall time"), ("active", "Active time"))}
        for k in self.kpis.values():
            k.pack(side="left", padx=(0, 10))
        self.mcline = tk.StringVar()
        ttk.Label(right, textvariable=self.mcline, style="Muted.TLabel").pack(anchor="w", pady=4)
        nb = ttk.Notebook(right)
        nb.pack(fill="both", expand=True)
        self.t_time = Table(nb, [("start", "Start", 90, "w"), ("label", "Step", 220, "w"), ("dur", "Duration", 90, "e"),
                                 ("actions", "Actions", 80, "e"), ("gold", "Gold", 90, "e"), ("note", "Note", 160, "w")])
        self.t_xp = Table(nb, [("name", "Skill", 140, "w"), ("xp", "XP", 100, "e"), ("xph", "XP/h", 100, "e")])
        self.t_prod = Table(nb, [("name", "Item", 200, "w"), ("tot", "Total", 100, "e"), ("ph", "Per hour", 100, "e")])
        self.t_bank = Table(nb, [("name", "Item", 200, "w"), ("q", "Left in bank", 100, "e")])
        for t, name in ((self.t_time, "Timeline"), (self.t_xp, "XP"), (self.t_prod, "Produced"), (self.t_bank, "Bank")):
            nb.add(t, text=name)
        self.type_changed()
        self.refresh_steps()

    # -- plan editing --------------------------------------------------------
    def stype_key(self) -> str:
        lab = self.stype.get()
        return next((k for k, l in STEP_TYPES if l == lab), "action")

    def type_changed(self) -> None:
        app, k = self.app, self.stype_key()
        acts = app.compiled.actions
        if k == "action":
            ch = [(aid, app.action_name(aid)) for aid, a in acts.items() if a.mode == "active"]
        elif k in ("passive_start", "passive_stop", "wait_for_passive"):
            ch = [(aid, app.action_name(aid)) for aid, a in acts.items() if a.mode == "passive"]
        elif k == "buy":
            ch = [(i, app.item_name(i)) for i, it in app.compiled.data.items.items() if it.buy_price is not None]
        elif k == "sell":
            ch = [("all", "(all items)")] + [(i, app.item_name(i)) for i in app.compiled.data.items]
        else:
            ch = []
        self.starget.set_choices(sorted(ch, key=lambda x: x[1]))
        self.sparam["values"] = PARAMS.get(k, [])
        self.sparam.set(PARAMS.get(k, [""])[0] if PARAMS.get(k) else "")

    def step_from_form(self) -> dict:
        k = self.stype_key()
        t = self.starget.value
        p = self.sparam.get()
        try:
            v = float(self.svalue.get()) if self.svalue.get() else None
        except ValueError:
            v = None
        if k in ("action", "passive_start", "passive_stop", "wait_for_passive", "buy", "sell") and not t:
            raise ValueError("Choose a target")
        s: dict = {k: t} if k not in ("wait_minutes", "repeat") else {}
        if k == "action":
            s.update({"until_exhausted": True} if p == "until_exhausted" else {p: v or 0})
        elif k == "passive_start":
            s["slots"] = int(v or 1)
        elif k == "buy":
            s["qty"] = v or 0
        elif k == "sell" and p == "qty" and v:
            s["qty"] = v
        elif k == "wait_minutes":
            s["wait_minutes"] = v or 0
        elif k == "repeat":
            s = {"repeat": int(v or 1), "steps": []}
        return s

    def add_step(self) -> None:
        self.plan["steps"].append(self.step_from_form())
        self.refresh_steps(select=len(self.plan["steps"]) - 1)

    def update_step(self) -> None:
        i = self.sel_index()
        if i is None:
            return
        new = self.step_from_form()
        if "repeat" in new and "repeat" in self.plan["steps"][i]:
            new["steps"] = self.plan["steps"][i].get("steps", [])
        self.plan["steps"][i] = new
        self.refresh_steps(select=i)

    def del_step(self) -> None:
        i = self.sel_index()
        if i is not None:
            del self.plan["steps"][i]
            self.refresh_steps()

    def move(self, d: int) -> None:
        i = self.sel_index()
        st = self.plan["steps"]
        if i is None or not 0 <= i + d < len(st):
            return
        st[i], st[i + d] = st[i + d], st[i]
        self.refresh_steps(select=i + d)

    def sel_index(self) -> Optional[int]:
        s = self.steps.selected()
        return int(s) if s is not None else None

    def describe(self, s: dict) -> tuple:
        app = self.app
        k = next((k for k, _ in STEP_TYPES if k in s), "?")
        lab = dict(STEP_TYPES).get(k, k)
        if k in ("action", "passive_start", "passive_stop", "wait_for_passive"):
            target = app.action_name(s[k])
        elif k in ("buy", "sell"):
            target = "(all)" if s[k] == "all" else app.item_name(s[k])
        elif k == "repeat":
            target = f"{len(s.get('steps', []))} inner step(s)"
        else:
            target = ""
        if k == "action":
            param = "until inputs run out" if s.get("until_exhausted") else \
                next((f"{s[p]:g} {p}" for p in ("minutes", "hours", "count") if p in s), "")
        elif k == "passive_start":
            param = f"{s.get('slots', 1)} slots"
        elif k in ("buy", "sell"):
            param = f"qty {s['qty']:g}" if "qty" in s else "all"
        elif k == "wait_minutes":
            param = f"{s['wait_minutes']:g} min"
        elif k == "repeat":
            param = f"x{s['repeat']}"
        else:
            param = ""
        return lab, target, param

    def refresh_steps(self, select: Optional[int] = None) -> None:
        rows = []
        for i, s in enumerate(self.plan.get("steps", [])):
            lab, target, param = self.describe(s)
            rows.append({"iid": str(i), "n": i + 1, "_digits": 0, "type": lab, "target": target, "param": param})
        self.steps.set_rows(rows, keep_sort=False)
        if select is not None and str(select) in self.steps.rows:
            self.steps.tv.selection_set(str(select))

    def load_step(self, iid: str) -> None:
        s = self.plan["steps"][int(iid)]
        k = next((k for k, _ in STEP_TYPES if k in s), "action")
        self.stype.set(dict(STEP_TYPES)[k])
        self.type_changed()
        if k in s and isinstance(s[k], str):
            self.starget.select_id(s[k])
        if k == "action":
            p = "until_exhausted" if s.get("until_exhausted") else next((p for p in ("minutes", "hours", "count")
                                                                         if p in s), "minutes")
            self.sparam.set(p)
            self.svalue.set("" if p == "until_exhausted" else f"{s.get(p, 0):g}")
        elif k == "passive_start":
            self.svalue.set(str(s.get("slots", 1)))
        elif k in ("buy", "sell"):
            self.sparam.set("qty" if "qty" in s else "all")
            self.svalue.set(f"{s['qty']:g}" if "qty" in s else "")
        elif k == "wait_minutes":
            self.svalue.set(f"{s['wait_minutes']:g}")
        elif k == "repeat":
            self.svalue.set(str(s["repeat"]))

    def edit_repeat(self) -> None:
        i = self.sel_index()
        if i is None or "repeat" not in self.plan["steps"][i]:
            messagebox.showinfo("Repeat", "Select a repeat block first.", parent=self)
            return
        win = ttk.Toplevel(self)
        win.title("Repeat block steps (JSON)")
        txt = ttk.Text(win, width=90, height=24, font=("Cascadia Mono", 10), padx=10, pady=8, relief="flat")
        txt.pack(fill="both", expand=True)
        txt.insert("1.0", json.dumps(self.plan["steps"][i].get("steps", []), indent=2))

        def ok():
            try:
                self.plan["steps"][i]["steps"] = json.loads(txt.get("1.0", "end"))
            except ValueError as e:
                messagebox.showerror("JSON", str(e), parent=win)
                return
            win.destroy()
            self.refresh_steps(select=i)
        ttk.Button(win, text="Save steps", bootstyle="primary", command=ok).pack(pady=10)

    def set_plan(self, plan: dict) -> None:
        self.plan = plan
        self.plan.setdefault("steps", [])
        self.gold.set(str(plan.get("starting_gold", 0)))
        self.sellrem.set(plan.get("sell_remaining", True))
        self.refresh_steps()

    def collect(self) -> dict:
        try:
            self.plan["starting_gold"] = float(self.gold.get() or 0)
        except ValueError:
            self.plan["starting_gold"] = 0
        self.plan["sell_remaining"] = self.sellrem.get()
        return self.plan

    def load(self) -> None:
        f = filedialog.askopenfilename(initialdir=str(PLANS), filetypes=[("JSON", "*.json")], parent=self)
        if f:
            self.set_plan(json.loads(Path(f).read_text(encoding="utf-8")))

    def save(self) -> None:
        PLANS.mkdir(exist_ok=True)
        f = filedialog.asksaveasfilename(initialdir=str(PLANS), defaultextension=".json",
                                         filetypes=[("JSON", "*.json")], parent=self)
        if f:
            Path(f).write_text(json.dumps(self.collect(), indent=2), encoding="utf-8")

    # -- run -------------------------------------------------------------------
    def run(self) -> None:
        plan = self.collect()
        data = self.app.compiled.data
        try:
            runs = int(self.mc.get() or 0)
            seed = int(self.seed.get() or 0)
        except ValueError:
            runs, seed = 0, 0
        if runs > 0:
            runs = min(runs, 5000)
            self.mcline.set(f"Running {runs} Monte Carlo runs...")

            def done(s) -> None:
                self.show(s.results[0], f"Monte Carlo {s.runs} runs: mean {s.mean_gpm:,.2f} gold/min, 5th-95th pct "
                                        f"{s.p5_gpm:,.2f} - {s.p95_gpm:,.2f}, stdev {s.stdev_gpm:,.2f}. "
                                        "Tables show run #1.")
            snapshot = json.loads(json.dumps(plan))   # the step editor may change self.plan meanwhile
            self.app.run_async(self, lambda: run_monte_carlo(data, None, snapshot, runs, seed), done)
        else:
            from .models import ModifierSet
            self.show(Simulator(data, ModifierSet()).run(plan), "Expected-value run.")

    def show(self, r, line: str) -> None:
        self.mcline.set(line)
        app = self.app
        self.kpis["gpm"].set(fmt(r.gold_per_min))
        self.kpis["gph"].set(fmt(r.gold_per_min * 60))
        self.kpis["net"].set(fmt(r.net_gold))
        self.kpis["wall"].set(dur(r.total_s))
        self.kpis["active"].set(dur(r.active_s))
        self.t_time.set_rows([{"iid": str(i), "start": dur(s.start_s), "label": self._label(s.label),
                               "dur": dur(s.seconds) if s.seconds else "", "actions": s.actions or "",
                               "gold": s.gold_delta or "", "note": s.note, "_tags": ("bad",) if s.note else ()}
                              for i, s in enumerate(r.steps)], keep_sort=False)
        xph = r.per_hour(r.xp)
        self.t_xp.set_rows([{"iid": k, "name": k, "xp": v, "xph": xph.get(k, 0), "_digits": 0} for k, v in r.xp.items()])
        pph = r.per_hour(r.produced)
        self.t_prod.set_rows([{"iid": k, "name": app.item_name(k), "tot": v, "ph": pph.get(k, 0)}
                              for k, v in r.produced.items()])
        self.t_bank.set_rows([{"iid": k, "name": app.item_name(k), "q": v} for k, v in r.inventory.items()])

    def _label(self, label: str) -> str:
        return label


# ======================================================================== save picker
class SavePicker(tk.Toplevel):
    """Modal list of local saves. `result` is the chosen path, or None if cancelled."""

    def __init__(self, app: App, saves: List[SaveInfo]):
        super().__init__(app)
        self.title("Import from save")
        self.transient(app)
        self.resizable(False, False)
        self.result: Optional[Path] = None
        self.saves = saves
        body = ttk.Frame(self, padding=20)
        body.pack(fill="both", expand=True)
        ttk.Label(body, text="Choose a character", style="Section.TLabel").pack(anchor="w")
        ttk.Label(body, text="Saves found on this PC, newest first", style="Hint.TLabel").pack(anchor="w",
                                                                                              pady=(0, 10))
        self.lb = tk.Listbox(body, height=min(8, len(saves)), width=48, activestyle="none", exportselection=False)
        for s in saves:
            self.lb.insert("end", s.label)
        self.lb.selection_set(0)
        self.lb.pack(fill="x")
        self.lb.bind("<Double-1>", lambda e: self._ok())
        btns = ttk.Frame(body)
        btns.pack(fill="x", pady=(14, 0))
        ttk.Button(btns, text="Import", bootstyle="primary", command=self._ok).pack(side="right")
        ttk.Button(btns, text="Cancel", bootstyle="secondary-outline", command=self.destroy).pack(side="right",
                                                                                                padx=6)
        ttk.Button(btns, text="Browse...", bootstyle="secondary-outline", command=self._browse).pack(side="left")
        self.bind("<Return>", lambda e: self._ok())
        self.bind("<Escape>", lambda e: self.destroy())
        self.grab_set()
        self.lb.focus_set()
        self.wait_window()

    def _ok(self) -> None:
        sel = self.lb.curselection()
        if sel:
            self.result = self.saves[sel[0]].path
        self.destroy()

    def _browse(self) -> None:
        f = filedialog.askopenfilename(title="Melvor Idle 2 save", parent=self,
                                       filetypes=[("Melvor Idle 2 save", "*.sav"), ("All files", "*.*")],
                                       initialdir=str(self.saves[0].path.parent))
        if f:
            self.result = Path(f)
            self.destroy()


# ============================================================================ rank tab
class RankTab(ttk.Frame):
    def __init__(self, master, app: App):
        super().__init__(master, padding=(4, 14, 4, 4))
        self.app = app
        row = ttk.Frame(self)
        row.pack(fill="x")
        self.only = tk.BooleanVar(value=True)
        ttk.Checkbutton(row, text="Only chains available with my setup", variable=self.only, bootstyle="round-toggle",
                        command=self.refresh).pack(side="left")
        ttk.Label(row, text="Skill").pack(side="left", padx=(20, 2))
        self.skill = ttk.Combobox(row, values=["All"] + SKILLS, state="readonly", width=16)
        self.skill.set("All")
        self.skill.pack(side="left")
        self.skill.bind("<<ComboboxSelected>>", lambda e: self.refresh())
        ttk.Button(row, text="Refresh", bootstyle="secondary-outline", command=self.refresh).pack(side="left", padx=8)
        self.table = Table(self, [("item", "Product", 220, "w"), ("action", "Root action", 230, "w"),
                                  ("gph", "Gold / h", 110, "e"), ("gpm", "Gold / min", 100, "e"),
                                  ("uph", "Units / h", 90, "e"), ("bott", "Bottleneck", 140, "w"),
                                  ("util", "Player time", 90, "e"), ("xp", "XP / h", 260, "w")],
                           height=28, on_double=lambda iid: app.open_chain(action=iid))
        self.table.pack(fill="both", expand=True, pady=6)
        app.listeners.append(lambda: self.refresh() if self.winfo_ismapped() else None)
        self.bind("<Map>", lambda e: self.refresh())

    def refresh(self) -> None:
        app = self.app
        acts = app.compiled.actions
        skill = self.skill.get()

        def ok(r):
            if acts[r.root_action].skill == "bank":          # shop trades / opening boxes are not activities
                return False
            if skill != "All" and acts[r.root_action].skill != skill.lower():
                return False
            return not self.only.get() or all(not acts[a].locked for a in r.action_counts)
        rows = []
        for r in app.analyzer.rank(allowed=ok):
            rows.append({"iid": r.root_action, "item": app.item_name(r.target), "action": app.action_name(r.root_action),
                         "gph": r.gold_per_hour, "gpm": r.gold_per_min, "uph": r.units_per_hour, "bott": r.bottleneck,
                         "util": f"{r.active_utilization * 100:.0f}%",
                         "xp": ", ".join(f"{k} {v:,.0f}" for k, v in r.xp_per_hour().items())})
        self.table.set_rows(rows)


# ============================================================================ upgrades tab
class UpgradesTab(ttk.Frame):
    def __init__(self, master, app: App):
        super().__init__(master, padding=(4, 14, 4, 4))
        self.app = app
        self.ups = {}
        row = ttk.Frame(self)
        row.pack(fill="x")
        ttk.Label(row, text="Skill").pack(side="left")
        self.skill = ttk.Combobox(row, values=["All"] + SKILLS, state="readonly", width=16)
        self.skill.set("All")
        self.skill.pack(side="left", padx=4)
        self.skill.bind("<<ComboboxSelected>>", lambda e: self.refresh())
        self.only = tk.BooleanVar(value=True)
        ttk.Checkbutton(row, text="Only purchasable now", variable=self.only, bootstyle="round-toggle", command=self.refresh).pack(side="left", padx=10)
        ttk.Button(row, text="Refresh", bootstyle="secondary-outline", command=self.refresh).pack(side="left")
        ttk.Button(row, text="Mark selected as owned", bootstyle="primary", command=self.mark).pack(side="left", padx=10)
        self.busy = tk.StringVar()
        ttk.Label(row, textvariable=self.busy, style="Muted.TLabel").pack(side="left", padx=10)
        self.table = Table(self, [("name", "Upgrade", 220, "w"), ("skill", "Skill", 100, "w"), ("kind", "Type", 60, "w"),
                                  ("cost", "Gold cost", 110, "e"), ("other", "Other cost", 200, "w"),
                                  ("gain", "Extra gold / h", 110, "e"), ("payback", "Payback (h)", 100, "e"),
                                  ("best", "Best action after", 260, "w"), ("avail", "Available", 80, "w")],
                           height=28, on_double=lambda iid: self.mark())
        self.table.pack(fill="both", expand=True, pady=6)
        ttk.Label(self, text="Extra gold/h = change in the skill's best full-chain gold/h (inputs produced or bought, "
                             "only chains available with your setup, by-products not counted). Plots: gold/h per plot "
                             "of the best crop you can grow. Item costs (bars, logs) are listed, not converted to gold. "
                             "Upgrades that only add XP or unlock content show no payback.", style="Muted.TLabel",
                  wraplength=1100).pack(anchor="w")
        self.bind("<Map>", lambda e: self.refresh())

    def refresh(self) -> None:
        """Recalculate in the background: each upgrade recompiles its skill, which takes seconds."""
        app = self.app
        skill = self.skill.get()
        only = self.only.get()
        reg, comp, player = app.reg, app.compiled, Player(**app.player.to_dict())   # snapshot for the thread
        self.busy.set("Calculating paybacks...")
        app.run_async(self, lambda: all_upgrades(reg, player, None if skill == "All" else [skill], comp=comp,
                                                 only_available=only), self.show)

    def show(self, ups) -> None:
        app = self.app
        self.busy.set("")
        self.ups = {u.id: u for u in ups}
        rows = []
        for u in ups:
            if self.only.get() and not u.available:
                continue
            rows.append({"iid": u.id, "name": u.name, "skill": u.skill, "kind": u.kind, "cost": u.cost, "_digits": 0,
                         "other": ", ".join(f"{q:g} {app.item_name(i)}" for i, q in u.other_costs.items()),
                         "gain": u.gain_per_hour,
                         "payback": f"{u.payback_hours:,.2f}" if u.payback_hours is not None else "-",
                         "best": u.best_after if u.best_after == u.best_before else f"{u.best_before} -> {u.best_after}",
                         "avail": "yes" if u.available else u.reason,
                         "_tags": () if u.available else ("locked",)})
        self.table.set_rows(rows)

    def mark(self) -> None:
        iid = self.table.selected()
        u = self.ups.get(iid) if iid else None
        if not u:
            return
        pl = self.app.player
        if u.kind == "shop":
            if u.id not in pl.shop:
                pl.shop.append(u.id)
        else:
            cat = strip(self.app.reg.obj("FarmingPlot", u.id).get("Category"))
            pl.plots[cat] = int(pl.plots.get(cat, 0)) + 1
        self.app.player.save(self.app.player_path)
        self.app.recompile()
        self.refresh()


# ============================================================================ items tab
class ItemsTab(ttk.Frame):
    def __init__(self, master, app: App):
        super().__init__(master, padding=(4, 14, 4, 4))
        self.app = app
        row = ttk.Frame(self)
        row.pack(fill="x")
        ttk.Label(row, text="Search").pack(side="left")
        self.q = tk.StringVar()
        e = ttk.Entry(row, textvariable=self.q, width=30)
        e.pack(side="left", padx=4)
        e.bind("<KeyRelease>", lambda ev: self.refresh())
        ttk.Label(row, text="Sell override").pack(side="left", padx=(20, 2))
        self.sell = tk.StringVar()
        ttk.Entry(row, textvariable=self.sell, width=10).pack(side="left")
        ttk.Label(row, text="Buy override").pack(side="left", padx=(10, 2))
        self.buy = tk.StringVar()
        ttk.Entry(row, textvariable=self.buy, width=10).pack(side="left")
        ttk.Button(row, text="Apply to selected", bootstyle="primary", command=self.apply).pack(side="left", padx=6)
        ttk.Button(row, text="Clear override", bootstyle="secondary-outline", command=self.clear).pack(side="left")
        self.table = Table(self, [("name", "Item", 260, "w"), ("id", "Id", 220, "w"), ("sell", "Sell", 90, "e"),
                                  ("buy", "Buy (shop)", 90, "e"), ("ovr", "Override", 120, "w"),
                                  ("made", "Made by", 360, "w")], height=28, on_select=self.selected)
        self.table.pack(fill="both", expand=True, pady=6)
        ttk.Label(self, text="Prices come from the game data; buy prices come from gold-only shop purchases. "
                             "Overrides are stored in player.json.", style="Muted.TLabel").pack(anchor="w")
        self.bind("<Map>", lambda e: self.refresh())

    def refresh(self) -> None:
        app = self.app
        q = self.q.get().lower()
        data = app.compiled.data
        rows = []
        for iid, it in data.items.items():
            if q and q not in it.name.lower() and q not in iid.lower():
                continue
            prod = data.producers.get(iid)
            ovr = app.player.price_overrides.get(iid)
            rows.append({"iid": iid, "name": it.name, "id": iid, "sell": it.sell_price if it.sellable else "n/a",
                         "buy": it.buy_price if it.buy_price is not None else "", "_digits": 2,
                         "ovr": ", ".join(f"{k} {v:g}" for k, v in (ovr or {}).items()),
                         "made": app.action_name(prod) if prod else ""})
            if len(rows) >= 2000:
                break
        self.table.set_rows(rows)

    def selected(self, iid: str) -> None:
        o = self.app.player.price_overrides.get(iid, {})
        self.sell.set(str(o.get("sell", "")))
        self.buy.set(str(o.get("buy", "")))

    def apply(self) -> None:
        iid = self.table.selected()
        if not iid:
            return
        o = {}
        for k, var in (("sell", self.sell), ("buy", self.buy)):
            if var.get().strip():
                o[k] = float(var.get())
        if o:
            self.app.player.price_overrides[iid] = o
        else:
            self.app.player.price_overrides.pop(iid, None)
        self.app.player.save(self.app.player_path)
        self.app.recompile()
        self.refresh()

    def clear(self) -> None:
        self.sell.set("")
        self.buy.set("")
        self.apply()


def main(player: Optional[str] = None, gamedata: Optional[str] = None) -> None:
    app = App(Path(player) if player else DEFAULT_PLAYER,
              Path(gamedata) if gamedata else GAMEDATA_DIR / "MelvorBase.json")
    if app.ready:   # winfo_exists() raises TclError once the window has been destroyed
        app.mainloop()


if __name__ == "__main__":
    main()
