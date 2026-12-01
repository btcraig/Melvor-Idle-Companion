import json
import math
import struct
import tempfile
import unittest
from pathlib import Path

from melvor_sim import ChainAnalyzer, ModifierSet, Simulator, load_game_data, run_monte_carlo
from melvor_sim.models import Profile, level_for_xp, xp_for_level

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = load_game_data(ROOT / "tests" / "fixtures" / "sample_data.json")
GAMEDATA = ROOT / "gamedata" / "MelvorBase.json"


class TestModels(unittest.TestCase):
    def test_xp_curve_matches_game_table(self):
        self.assertEqual(xp_for_level(2), 83)
        self.assertEqual(xp_for_level(10), 1154)
        self.assertEqual(xp_for_level(99), 13034431)  # game data uses 13,034,431 (pet ScaleFactor)
        self.assertEqual(level_for_xp(83), 2)

    def test_modifiers(self):
        mods = ModifierSet.from_dict({"*": {"interval_mult": 0.5}, "cooking": {"success_chance": 0.5}})
        a = mods.apply(SAMPLE.action("cook_shrimp"))
        self.assertAlmostEqual(a.interval_s, 1.5)
        self.assertEqual(a.success_chance, 1.0)


class TestEngine(unittest.TestCase):
    """Generic simulator / chain engine on the small sample data set."""

    def test_passive_runs_during_active(self):
        plan = {"steps": [{"buy": "potato_seed", "qty": 30}, {"passive_start": "grow_potatoes", "slots": 2},
                          {"action": "mine_copper", "minutes": 60}]}
        r = Simulator(SAMPLE).run(plan)
        self.assertAlmostEqual(r.produced["potato"], 100)
        self.assertAlmostEqual(r.total_s, 3600)

    def test_monte_carlo_close_to_expected(self):
        plan = {"steps": [{"action": "fish_shrimp", "minutes": 60}, {"action": "cook_shrimp", "until_exhausted": True},
                          {"sell": "all"}]}
        exp = Simulator(SAMPLE).run(plan).gold_per_min
        mc = run_monte_carlo(SAMPLE, ModifierSet(), plan, runs=200, seed=1)
        self.assertLess(abs(mc.mean_gpm - exp) / exp, 0.02)

    def test_chain_and_emitted_plan(self):
        an = ChainAnalyzer(SAMPLE)
        r = an.analyze("bronze_dagger")
        self.assertAlmostEqual(r.seconds_per_unit, 10)
        sim = Simulator(SAMPLE).run(an.emit_plan(r, hours=4, data_path=""))
        self.assertTrue(math.isclose(sim.gold_per_min, r.gold_per_min, rel_tol=1e-4))

    def test_emitted_plan_has_no_false_shortfall(self):
        an = ChainAnalyzer(SAMPLE)
        r = an.analyze("bronze_dagger")
        sim = Simulator(SAMPLE).run(an.emit_plan(r, hours=4, data_path=""))
        self.assertFalse([s.label for s in sim.steps if s.note])

    def test_monte_carlo_rejects_zero_runs(self):
        with self.assertRaises(ValueError):
            run_monte_carlo(SAMPLE, ModifierSet(), {"steps": []}, runs=0)

    def test_passive_bottleneck(self):
        r = ChainAnalyzer(SAMPLE).analyze("herb_potion")
        self.assertEqual(r.bottleneck, "slots:herb_plot")
        self.assertAlmostEqual(r.units_per_hour, 36)

    def test_shared_ingredients_do_not_explode(self):
        # x_k is made from x_(k-1) and y_(k-1); y_(k-1) is made from x_(k-1). Expanded naively the
        # recipe tree doubles per level (2^40 nodes here); totals must still be exact.
        from melvor_sim.data import parse_game_data
        depth = 40
        items = {f"x{k}": {"name": f"x{k}", "sell_price": 1} for k in range(depth + 1)}
        items.update({f"y{k}": {"name": f"y{k}", "sell_price": 1} for k in range(depth)})
        actions = {"gather": {"name": "gather", "skill": "mining", "interval_s": 1, "outputs": {"x0": 1}}}
        for k in range(depth):
            actions[f"make_y{k}"] = {"name": f"y{k}", "skill": "smithing", "interval_s": 1,
                                     "inputs": {f"x{k}": 1}, "outputs": {f"y{k}": 1}}
            actions[f"make_x{k + 1}"] = {"name": f"x{k + 1}", "skill": "smithing", "interval_s": 1,
                                         "inputs": {f"x{k}": 1, f"y{k}": 1}, "outputs": {f"x{k + 1}": 1}}
        data = parse_game_data({"items": items, "actions": actions})
        r = ChainAnalyzer(data).analyze(f"x{depth}")
        self.assertEqual(r.action_counts["gather"], 2.0 ** depth)

        def size(node):
            return 1 + sum(size(c) for c in node.children)

        def repeats(node):
            return int(node.repeat) + sum(repeats(c) for c in node.children)
        self.assertLess(size(r.root), 4 * depth)
        self.assertEqual(repeats(r.root), depth)       # every x_k's second appearance (under y_k)
        plan = ChainAnalyzer(data).emit_plan(r, 1, "")
        self.assertEqual(plan["steps"][0]["action"], "gather")

    def test_recipe_picker_prefers_unlocked_and_bank(self):
        from melvor_sim.data import parse_game_data
        from melvor_sim.game.compile import choose_producers
        from melvor_sim.game.skills import CompiledAction
        items = {i: {"name": i, "sell_price": 1} for i in ("glass", "vial", "potion", "bait", "fish")}
        items["sand"] = {"name": "sand", "sell_price": 0, "buy_price": 1}
        items["snare"] = {"name": "snare", "sell_price": 5, "buy_price": 20}
        acts = {
            # glass -> vials -> potion, and smelting glass consumes the equipped potion
            "smelt": {"inputs": {"sand": 1, "potion": 1}, "outputs": {"glass": 1}},
            "blow": {"inputs": {"glass": 1}, "outputs": {"vial": 1}},
            "brew": {"inputs": {"vial": 1}, "outputs": {"potion": 1}},
            "meteor": {"outputs": {"glass": 50}},                      # locked, but very cheap
            "craft_snare": {"interval_s": 5000, "outputs": {"snare": 1}},
            "steal": {"outputs": {"snare": 1}},                          # locked, cheaper than buying
            "cook_bait": {"outputs": {"bait": 1}},                       # locked: the only bait source
            "fish": {"inputs": {"bait": 1}, "outputs": {"fish": 1}},
        }
        raw = {"items": items, "actions": {k: {"name": k, "skill": "x", "interval_s": v.pop("interval_s", 1), **v}
                                           for k, v in acts.items()}}
        data = parse_game_data(raw)
        locked = {"meteor", "steal", "cook_bait"}
        optional = {"smelt": {"potion"}, "fish": {"bait"}}
        compiled = {k: CompiledAction(k, k, "x", 1.0, locked=k in locked, optional_inputs=optional.get(k, set()))
                    for k in data.actions}
        prod, buy = choose_producers(data.actions, compiled, data.items, {})
        self.assertEqual(prod["glass"], "smelt")      # the potion loop no longer forces the locked source
        self.assertIn("snare", buy)                   # buying beats the locked shortcut
        self.assertNotEqual(prod.get("snare"), "steal")
        self.assertIn("bait", buy)                    # unmakeable equipped bait comes from the bank


@unittest.skipUnless(GAMEDATA.exists(), "extracted game data not present")
class TestRealData(unittest.TestCase):
    """Checks against figures published on the Melvor Idle 2 wikis."""

    @classmethod
    def setUpClass(cls):
        from melvor_sim.game.compile import compile_game
        from melvor_sim.game.player import Player
        from melvor_sim.game.registry import Registry
        cls.reg = Registry(GAMEDATA)
        cls.Player = Player
        p = Player.default()
        p.levels = {s: 99 for s in p.levels}
        p.plots = {"Allotments": 2, "Herbs": 1}
        cls.p = p
        cls.comp = compile_game(cls.reg, p)

    def xph(self, aid):
        a = self.comp.actions[aid]
        return a.xp * 3600 / a.interval_s

    def test_woodcutting_oak(self):            # wiki: 4 hits, 4 s per cut, 7,200 XP/h
        self.assertAlmostEqual(self.comp.actions["woodcutting:OakTree"].interval_s, 4.0)
        self.assertAlmostEqual(self.xph("woodcutting:OakTree"), 7200)

    def test_mining_copper(self):              # wiki: 3.80 s per break, 5,685 XP/h
        self.assertAlmostEqual(self.comp.actions["mining:CopperOre"].interval_s, 3.8, places=1)
        self.assertAlmostEqual(self.xph("mining:CopperOre"), 5685, delta=2)

    def test_fishing_spots(self):              # wiki: 4,800 / 5,850 / 44,259 XP/h
        self.assertAlmostEqual(self.xph("fishing:ShallowPools"), 4800)
        self.assertAlmostEqual(self.xph("fishing:CalmShallows"), 5850)
        self.assertAlmostEqual(self.xph("fishing:TunaRun"), 44259, delta=1)
        out = self.comp.actions["fishing:CalmShallows"].outputs
        self.assertAlmostEqual(out["PearlClam"], 0.005)

    def test_farming_potato(self):             # wiki: 48 without protection, 50 with
        a = self.comp.actions["farming:Potato"]
        self.assertAlmostEqual(a.outputs["Potato"], 48)
        self.assertAlmostEqual(a.interval_s, 5400)
        p = self.Player(**{**self.p.to_dict(), "watering": {"Allotments": True}})
        from melvor_sim.game.compile import compile_game
        self.assertAlmostEqual(compile_game(self.reg, p).actions["farming:Potato"].outputs["Potato"], 50)

    def test_compost_and_bait(self):
        from melvor_sim.game.compile import compile_game
        p = self.Player(**{**self.p.to_dict(), "compost": {"Allotments": "Compost"},
                           "bait": {"Fishing": "GlowfinBait"}})
        c = compile_game(self.reg, p)
        self.assertAlmostEqual(c.actions["farming:Potato"].outputs["Potato"], 50 * 1.4 * 0.96)
        self.assertAlmostEqual(c.actions["fishing:CalmShallows"].outputs["PearlClam"], 0.006)
        self.assertAlmostEqual(c.actions["fishing:CalmShallows"].inputs["GlowfinBait"], 1.0)

    def test_shop_upgrade_reel(self):          # Copper Reel: -1 s max cast time
        from melvor_sim.game.compile import compile_game
        p = self.Player(**{**self.p.to_dict(), "shop": ["CopperReel"]})
        self.assertAlmostEqual(compile_game(self.reg, p).actions["fishing:ShallowPools"].interval_s, 5.5)

    def test_cooking_success(self):            # (69 + level) / (69 + difficulty)
        from melvor_sim.game.compile import compile_game
        p = self.Player(**{**self.p.to_dict(), "levels": {**self.p.levels, "Cooking": 1}})
        a = compile_game(self.reg, p).actions["cooking:Herring"]
        self.assertAlmostEqual(a.outputs["Herring"], 70 / 144, places=4)

    def test_firemaking_bonus_units(self):    # bonfire 10 = +10%; Blackstone 0.1 = +10%; they add up
        from melvor_sim.game.compile import compile_game
        base = self.comp.actions["firemaking:NormalLog"].outputs["Ash"]

        def ash(**kw):
            p = self.Player(**{**self.p.to_dict(), **kw})
            return compile_game(self.reg, p, ["Firemaking"]).actions["firemaking:NormalLog"].outputs["Ash"]
        self.assertAlmostEqual(ash(bonfire="Oak") / base, 1.1)
        # Blackstone also gives +3% DoublingChance
        self.assertAlmostEqual(ash(bonfire="Oak", toolbelt={"Firemaking": ["Blackstone"]}) / base, 1.2 * 1.03)

    def test_grain_mill_does_not_use_farming_potions(self):
        from melvor_sim.game.compile import compile_game
        p = self.Player(**{**self.p.to_dict(), "toolbelt": {"Farming": ["FarmingPotionP1A"]}})
        acts = compile_game(self.reg, p, ["Farming"]).actions
        self.assertIn("FarmingPotionP1A", acts["farming:Potato"].inputs)
        self.assertNotIn("FarmingPotionP1A", acts["farming:mill_Flour"].inputs)

    def test_chain_and_rank_and_upgrades(self):
        from melvor_sim.game.upgrades import all_upgrades
        an = ChainAnalyzer(self.comp.data)
        r = an.analyze("Herring")
        self.assertIn("fishing:QuietBend", r.action_counts)
        self.assertTrue(an.rank()[:5])
        ups = all_upgrades(self.reg, self.p)
        self.assertTrue(any(u.kind == "plot" for u in ups))

    def test_gold_inputs_are_paid_in_gold(self):
        # Ranching animal purchases are a GP input; they must cost gold, not pull in pickpocketing.
        from melvor_sim.game.compile import compile_game
        p = self.Player(**{**self.p.to_dict(), "ranch_animals": {"Sheep": 3}})
        r = ChainAnalyzer(compile_game(self.reg, p).data).analyze_action("ranching:Sheep")
        self.assertEqual(set(r.action_counts), {"ranching:Sheep"})
        self.assertGreater(r.bought.get("GP", 0), 0)
        self.assertAlmostEqual(r.buy_cost, r.bought["GP"])

    def test_first_plot_upgrade_is_valued(self):
        # No Herb plots owned: herb seeds come from bank openables/shop trades, so the
        # first-plot evaluation must see the whole game, not only Farming and its consumers.
        from melvor_sim.game.upgrades import plot_upgrades
        p = self.Player(**{**self.p.to_dict(), "plots": {"Allotments": 2}})
        from melvor_sim.game.compile import compile_game
        ups = {u.id: u for u in plot_upgrades(self.reg, p, compile_game(self.reg, p))}
        herb = next(u for u in ups.values() if u.name.startswith("Herb"))
        self.assertGreater(herb.gain_per_hour, 0)

    def test_player_roundtrip(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "p.json"
            self.p.save(f)
            self.assertEqual(self.Player.load(f).to_dict(), self.p.to_dict())


class TestCLI(unittest.TestCase):
    def test_duration_never_shows_60_seconds(self):
        from melvor_sim.cli import _dur
        self.assertEqual(_dur(7199.97), "2h 00m 00.0s")
        self.assertEqual(_dur(59.94), "0h 00m 59.9s")


    @unittest.skipUnless(GAMEDATA.exists(), "extracted game data not present")
    def test_cli(self):
        from melvor_sim.cli import main
        with tempfile.TemporaryDirectory() as d:
            pf = str(Path(d) / "player.json")
            self.assertEqual(main(["--player", pf, "skill", "fishing", "--target", "30"]), 0)
            self.assertEqual(main(["--player", pf, "chain", "--item", "Herring", "--emit-plan",
                                   str(Path(d) / "plan.json"), "--hours", "2"]), 0)
            self.assertEqual(main(["--player", pf, "run", str(Path(d) / "plan.json")]), 0)
            self.assertEqual(main(["--player", pf, "rank", "--top", "5"]), 0)
            self.assertEqual(main(["--player", pf, "upgrades"]), 0)
            self.assertEqual(main(["--player", pf, "bonuses", "Fishing"]), 0)


# ------------------------------------------------------------------ save import
def _s(text: str) -> bytes:
    b = text.encode()
    return bytes([len(b)]) + b


def _field(name: str, payload: bytes) -> bytes:
    return _s(name) + struct.pack("<I", len(payload)) + payload


def _comp(cid: str, *fields: bytes) -> bytes:
    body = struct.pack("<i", len(fields)) + b"".join(fields)
    return _s("MelvorBase:" + cid) + struct.pack("<I", len(body)) + body


def _synthetic_save() -> bytes:
    ns = "MelvorBase:"
    tool = struct.pack("<iB", 1, 1) + _s(ns + "ReinforcedWoodcuttersAxe")
    comps = [
        _comp("Woodcutting",
              _field("Experience", struct.pack("<d", xp_for_level(50) + 10)),
              _field("Toolbelt", struct.pack("<i", 2) + _field(ns + "WoodcuttingTool", tool)
                     + _field(ns + "WoodcuttingCape", struct.pack("<iB", -1, 0))),
              _field("Pets", struct.pack("<i", 1) + _s(ns + "Woody") + struct.pack("<i", 2) + b"\x00\x00")),
        _comp("Shop", _field("Shop", bytes(11) + struct.pack("<ii", 1, 7) + _s(ns + "CopperAxeHead")
                                     + struct.pack("<i", 1))),
        _comp("Farming", _field("Passive", b"\x01" + _s(ns + "Herbs") + bytes(12)
                                + _field(ns + "Allotment1", bytes(6) + _s(ns + "Potato") + _s(ns + "Compost")
                                         + bytes(20))
                                + _field(ns + "Allotment2", bytes(12)))),
        _comp("Bank", _field("Statistics", struct.pack("<i", 1) + _field(ns + "SomeValue", struct.pack("<d", 5.0))
                             + struct.pack("<i", 1)
                             + _field(ns + "SomeItemStat", struct.pack("<id", 1, 3.0) + _s(ns + "Ash")
                                      + struct.pack("<d", 3.0)))),
    ]
    header = struct.pack("<i", 32) + bytes(16) + _s("Tester") + _s("Test") + bytes(9) + b"\x05\x01" + bytes(7)
    return header + struct.pack("<i", len(comps)) + b"".join(comps)


class TestSaveImport(unittest.TestCase):
    def test_parse_components_and_refs(self):
        from melvor_sim.game.savefile import parse, statistics
        save = parse(_synthetic_save())
        self.assertEqual(save.character, "Tester")
        self.assertEqual(save.version, 32)
        self.assertEqual(set(save.components), {"Woodcutting", "Shop", "Farming", "Bank"})
        self.assertEqual(save.field("Woodcutting", "Pets").refs(), ["Woody"])
        stats = statistics(save)
        self.assertEqual(stats["SomeValue"], 5.0)
        self.assertEqual(stats["SomeItemStat"], {"Ash": 3.0})

    def test_rejects_non_save(self):
        from melvor_sim.data import DataError
        from melvor_sim.game.savefile import parse
        with self.assertRaises(DataError):
            parse(b" \x00\x00\x00" + bytes(40))

    @unittest.skipUnless(GAMEDATA.exists(), "extracted game data not present")
    def test_import_player(self):
        from melvor_sim.game.player import Player
        from melvor_sim.game.registry import Registry
        from melvor_sim.game.savefile import import_player, parse
        base = Player.default()
        base.price_overrides = {"Ash": {"sell": 1.0}}
        res = import_player(Registry(GAMEDATA), parse(_synthetic_save()), base)
        p = res.player
        self.assertEqual(p.level("Woodcutting"), 50)
        self.assertEqual(p.toolbelt, {"Woodcutting": ["ReinforcedWoodcuttersAxe"]})
        self.assertEqual(p.pets, ["Woody"])
        self.assertEqual(p.shop, ["CopperAxeHead"])
        self.assertEqual(p.plots, {"Allotments": 1})          # Allotment2 (12 zero bytes) was never bought
        self.assertEqual(p.compost, {"Allotments": "Compost"})
        self.assertEqual(p.price_overrides, {"Ash": {"sell": 1.0}})   # kept from the base setup
        self.assertEqual(base.pets, [])                               # base is not modified

    @unittest.skipUnless(GAMEDATA.exists(), "extracted game data not present")
    def test_real_local_save(self):
        from melvor_sim.game.compile import compile_game
        from melvor_sim.game.registry import Registry
        from melvor_sim.game.savefile import find_saves, import_player, load_save
        saves = find_saves()
        if not saves:
            self.skipTest("no local Melvor Idle 2 save")
        reg = Registry(GAMEDATA)
        res = import_player(reg, load_save(saves[0].path))
        self.assertTrue(all(1 <= v <= 120 for v in res.player.levels.values()))
        compile_game(reg, res.player)


def _gui_available() -> bool:
    try:
        import tkinter
        import ttkbootstrap  # noqa: F401
        tkinter.Tk().destroy()
        return GAMEDATA.exists()
    except Exception:  # noqa: BLE001 - no display, no ttkbootstrap or no game data
        return False


@unittest.skipUnless(_gui_available(), "needs a display, ttkbootstrap and extracted game data")
class TestGUI(unittest.TestCase):
    def test_build_every_tab_and_switch_theme(self):
        from unittest import mock
        from melvor_sim import gui
        with tempfile.TemporaryDirectory() as d, mock.patch.object(gui, "save_settings"):
            app = gui.App(Path(d) / "player.json")
            try:
                self.assertTrue(app.ready)
                for tab in (app.setup_tab, app.skills_tab, app.chain_tab, app.planner_tab, app.items_tab):
                    app.nb.select(tab)
                    app.update()
                app.open_chain(item="Herring")
                self.assertIsNotNone(app.chain_tab.result)
                app.chain_tab.to_planner()
                app.planner_tab.run()
                app.theme_family.set("nord")
                app.dark.set(False)
                app._theme_picked()
                self.assertEqual(app.style.theme.name, "nord-light")
                app.update()
            finally:
                app.destroy()

    def test_declining_extraction_exits_cleanly(self):
        from unittest import mock
        from melvor_sim import gui
        with mock.patch.object(gui.messagebox, "askyesno", return_value=False):
            gui.main(None, str(Path(tempfile.gettempdir()) / "missing" / "MelvorBase.json"))


if __name__ == "__main__":
    unittest.main()
