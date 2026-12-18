# Melvor Idle 2 Companion

Tracker and simulator for Melvor Idle 2, driven by the game's own data: completion tracking, bank
inventory tracking, gold/hour of every crafting chain with recipe and make-or-buy comparison, Monte Carlo
simulation of activities and chains, and import of your character from the local save.

Web app: Node.js backend (standard library only) in `server/`, React + TypeScript frontend in `web/`.

## Start
Needs Node.js 22+ (`winget install OpenJS.NodeJS.LTS`).
```
start.bat                      (double-click: installs, builds the frontend once, opens the browser)
npm start                      (serve API + built frontend on http://127.0.0.1:8770)
npm run build                  (rebuild the frontend after changes; first time: npm --prefix web install)
npm run server  +  npm run dev (development: API with --watch, Vite on http://localhost:5173)
npm --prefix web run dev:mock  (frontend with mock data, no backend)
npm run extract                (after a game patch: game data + 2,885 icons from Melvor2.exe)
npm test
```

## Pages
| Page | Purpose |
|---|---|
| Dashboard | character, completion, bank value and gold, skill levels, best gp/h chains, recent bank changes |
| Completion | the game's six completion categories (skills, items, Mastery Guild, pets, monsters, quests) with drill-down |
| Inventory | bank with values, tag filters, manual corrections, value history and diffs between imports |
| Skills | every action of a skill: time, XP/h, gp/h raw and as a full chain, bottleneck, hours to a target level |
| Chains | any item or action: full recipe tree, gp/h, steps, bought inputs; every item that can be obtained more than one way (several recipes, make vs buy, from bank) is a toggle; "Compare all variants" ranks every combination by gp/h (e.g. Emerald Bolts with Ironsteel vs Iron headless bolts) |
| Simulator | Monte Carlo of an activity or a chain: distributions and percentiles of gold, XP and outputs |
| Rankings | best gp/h chain per product; shop upgrades by payback time |
| Items | every item in the game: sources, uses, owned |
| Setup / Settings | player setup (levels, mastery, gear, bait...), theme (system/light/dark), game folder, re-extract, save import or upload |

## Layout
- `server/engine/`: game registry, bonuses, skill models, chain analyzer, variant comparison (`chainapi.js`),
  Monte Carlo (`montecarlo.js`), plan simulator, upgrades. Ported from the Python version and checked against
  it (`server/test/engine.test.js`, golden values from `tools/gen_golden.py`).
- `server/tracking/`: pack extraction and icons, save reader and import, bank/wallet decoding, inventory
  snapshots, completion, catalog.
- `server/api/`: HTTP routes. `docs/API.md` documents every endpoint.
- `web/`: the frontend. `userdata/` (gitignored) holds settings, inventory snapshots and the last import.

## Save import notes
The save is only read. Besides what the Python import read, the web import decodes the bank (tabs of
quantity/placeholder/locked/item stacks), the wallet (gold, prayer points, slayer coins), per-item statistics
(items found), pet unlock flags, quests and Mastery Guild tasks. Two Python import bugs are fixed there:
per-item statistics were read in the wrong layout, and every pet counted as unlocked.
Hunting-journal and Agility-shortcut Mastery tasks can't be read from the save and count as not done.

---

# Python reference implementation (`melvor_sim/`)

The original Python simulator, CLI and Tk GUI. The web app no longer runs it; it is kept as the reference
for the engine port and its parity tests.

Skill tracker and gold/XP simulator for Melvor Idle 2, driven by the game's own data.
Python 3.10+ (venv: `C:\Users\gnmil\claude\.venv`, Python 3.15). The simulator, CLI and tests use the
standard library only; the GUI is tkinter styled with [ttkbootstrap](https://github.com/israel-dryer/ttkbootstrap).

## Start
```
..\.venv\Scripts\python -m pip install -r requirements.txt   (once, for the GUI)
run_gui.bat                                   (double-click), or:
..\.venv\Scripts\python -m melvor_sim gui
```
After a game patch: GUI button "Re-extract game data..." or
```
..\.venv\Scripts\python -m melvor_sim extract --game "G:\SteamLibrary\steamapps\common\Melvor Idle 2"
```

## Data source
Melvor Idle 2 is a Godot 4 build. `extract` reads the unencrypted pack embedded in `Melvor2.exe`
and copies `Data/Packages/MelvorBase.json` (items, prices, every skill recipe, shop, plots,
mastery guild, astrology, toolbelt/bait/compost bonuses) and `Locale/en_GB.po` into `gamedata/`.
Nothing is typed in by hand.

## Import from your save
GUI button "Import from save" (or `python -m melvor_sim import-save`) reads your local Melvor Idle 2 save
(`%APPDATA%\Games By Malcs\Melvor Idle 2\<platform>\<account>\saves\*.sav`) and fills in skill levels,
Mastery Guild ranks, shop purchases, toolbelt items, worn equipment, pets, astrology nodes, farming plots owned
and compost, ranching animals kept, fishing bait and bonfire. Watering, farmhand automation, hunting bait and
size, ranching happiness, price overrides and custom bonuses are kept from your current setup.
The save is only read, never written. Saves are Brotli-compressed: the import uses the `brotli` package if
installed, otherwise .NET through PowerShell 7 (`pwsh`).

## Player setup (`player.json`, edited in the Setup tab)
Levels, Mastery Guild rank per skill, owned shop upgrades, toolbelt items per slot (gear, tools,
potions, sightings logs), worn equipment, pets, unlocked astrology nodes, farming plots owned per
category, compost and watering per category, farmhand automation (Wine cost), fishing bait,
hunting bait and size, active bonfire, ranching animals kept and happiness, price overrides.

## Skill models
| Skill | Model |
|---|---|
| Woodcutting | hits per cut = tree HP / expected damage (double damage, weak spot, instant cut); per-hit and per-cut drops (nests, seeds) |
| Mining | per-hit break chance with the guaranteed-break bar; geodes per hit; bar/essence/stone chances |
| Fishing | cast time uniform between min and max; fish chance else junk (reroll, junk-to-GP); weighted fish; special items rarest-first plus second-special chance; bait consumed per cast |
| Farming | passive; plots per category; yield x (1 + compost/bonuses) x (1 - (disease left + pest left)/100); watering +15 disease protection; Coalmpost +50% XP and +50% growth time; orchard regrows; seeds and compost consumed; Wine for automation |
| Cooking | success = (69 + proficiency) / (69 + difficulty); failed cooks give nothing |
| Smithing, Crafting, Fletching, Runecrafting, Beastcrafting | multi-step recipes, skip-step chance, doubling, preservation, ingredient cost |
| Herblore | one brew = prepare + heat + stir + 10 bottlings |
| Firemaking | product chances (ash, charcoal), bonfire bonuses |
| Thieving | success = (100 + stealth) / (100 + perception); stun on failure; heist stages; coin, common, rare and completion tables |
| Astrology | study interval, knowledge, sightings-log events (no gold) |
| Ranching | passive per animal: hourly products x happiness; purchase cost and XP spread over lifespan |
| Hunting | survey + tracking steps + trap attempts; size multiplier; traps and bait consumed |
| Agility | obstacle success formula, restart on failure, marks per obstacle |
| Bank | opening boxes/clumps and item-for-item shop trades (used inside chains) |

All bonuses use the game's own stat system: each bonus applies by skill and context
(recipe, category, location, item, plot). Values are expected values; Monte Carlo runs roll
fractional quantities as chances.

## Tabs
The header has a theme picker (family plus a Dark switch); the choice is saved in `settings.json`.

| Tab | Purpose |
|---|---|
| Setup | levels, mastery rank, toolbelt, bait/compost/plots/etc., shop upgrades owned, active bonus list |
| Skills | every action of a skill: seconds/action, XP/h, main output/h, gold/h, bottleneck, hours to target level |
| Chain | full recipe tree for an item or action; buy-instead toggles; recipe choice; throughput limits; gold/h; XP/h; time split; stop-early comparison; send to planner |
| Planner | ordered steps with passive tasks running alongside; expected or Monte Carlo |
| Rank | best gold/h chains available with your setup |
| Upgrades | shop upgrades and next farming plots with gold cost, extra gold/h and payback hours |
| Items | prices, sources, overrides |

## CLI
```
python -m melvor_sim import-save --list
python -m melvor_sim import-save                      (most recently played save)
python -m melvor_sim skill fishing --target 60
python -m melvor_sim chain --item SteelPlatebody
python -m melvor_sim chain --action fishing:CalmShallows --emit-plan plans\calm.json --hours 8
python -m melvor_sim rank --skill Crafting --top 15
python -m melvor_sim upgrades --skill Fishing
python -m melvor_sim bonuses Farming
python -m melvor_sim run plans\calm.json --mc 500
python -m unittest discover -s tests
```

## Assumptions (not in game data or wikis)
- Mining break bar: break is guaranteed on hit ceil(1 / break chance).
- Fishing JunkToGP: each junk catch becomes that much gold.
- Artisan skip-step: the final step is never skipped; XP per finished item.
- Hunting: two surveys per track found; failed traps retried without extra tracking steps; average size from Setup.
- Agility: technique level = Agility level.
- Ranching: animal XP is given on purchase; products every product interval x happiness.
- Grain mill batch time 1 h; opening boxes and shop trades 0.1 s.
- Toolbelt consumables (potions, sightings logs, lockpicks) are used once per action when their rule matches.
- Chain loops (bait made from the fish it catches) are supplied at the item's own value.
- Upgrade payback counts gold only; item costs (bars, logs) are listed separately.
- Save import: the game does not store Mastery Guild rank; it is worked out as the share of task points
  done (task category points vs each rank's required share). Tasks checked by Agility technique levels or
  the Hunting journal are not decoded and count as not done, so a rank can come out one lower than in game.
  A farming plot counts as owned when its save record is not empty.
