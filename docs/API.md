# Melvor Idle 2 Companion: architecture and API contract

This is the contract between the three parts, which are developed independently:

| Part | Owns | Language |
|---|---|---|
| Core (integration) | `server/index.js`, `server/state.js`, `server/paths.js`, `server/lib/*`, `server/api/core.js`, `server/engine/{registry,player,xp}.js`, `package.json`, this file | Node.js (ESM, no deps) |
| Tracking | `server/tracking/**`, `server/api/tracking.js`, `server/test/tracking*.test.js` | Node.js |
| Simulation | `server/engine/**` except the three core files, `server/api/sim.js`, `server/test/engine*.test.js`, `server/test/sim*.test.js` | Node.js |
| UI | `web/**` (Vite + React + TypeScript) | Browser |

The Python package `melvor_sim/` is the reference implementation being ported (it stays as a
reference for parity checks; the web app does not run it). Its README describes every skill model.

## Runtime
- Node.js >= 22 (installed: 26), ESM (`"type": "module"`). Server code uses only the Node standard library.
- `npm start` serves the API and the built frontend (`web/dist`) on http://127.0.0.1:8770.
- `npm run dev` runs Vite (port 5173) and proxies `/api` and `/icons` to 8770; run `npm run server` alongside it.
- Tests: `npm test` (`node --test server/test/`).

## Files on disk
- `gamedata/MelvorBase.json`, `gamedata/en_GB.po`: extracted from `Melvor2.exe` (Godot 4 pack).
- `gamedata/icons/<IconName>.(webp|png)`: item and other icons extracted from the pack. `<IconName>` is the
  file name of the game's `Icon` path without extension (`res://Assets/Items/EmeraldBolts.png` -> `EmeraldBolts`).
  `ItemInfo.iconName` gives it. URL: `/icons/<IconName>.webp` (or `.png`, whichever was extracted).
  `gamedata/icons/index.json` maps IconName -> file name, so the API can return exact URLs.
- `player.json`: player setup (same keys as the Python version; see `server/engine/player.js`).
- `userdata/`: tracker state (gitignored): `settings.json`, `last_import.json`, `inventory.json`,
  `snapshots/*.json`, `completion.json`.

## Shared server objects
- `req.state` is the `AppState` (`server/state.js`): `registry()`, `player()` (copy), `updatePlayer(fn|Player)`,
  `await compiled()` (engine `compileGame(registry, player)`, cached per revision), `await memo(key, fn)`,
  `settings`, `saveSettings()`, `userdataDir`, `gamedataDir`, `reloadRegistry()`.
- Errors: throw `HttpError(status, msg)` or `DataError(msg)` from `server/lib/router.js`. The response is
  `{"error": msg}` with that status.
- Ids are game ids without the `MelvorBase:` namespace. Skill ids are capitalised (`Fletching`).
  Compiled action ids are `<skill lowercase>:<recipe id>` (e.g. `fletching:EmeraldBolts`,
  `smithing:HeadlessBoltPack`), plus `bank:*` for opening/shop conversions, as in the Python version.
- Every list item that names an item carries `{id, name, icon}`, where `icon` is a URL or null.

---

## Core endpoints (done)
- `GET /api/health` -> `{ok: true}`
- `GET /api/meta` -> `{app, skills: [17 non-combat skill ids], combat_skills: [...], level_cap, game_data: {extracted_at, items, shop_purchases} | null, game_dir, last_import: {character, save_path, imported_at, save_modified} | null, revision}`
- `GET /api/player` -> player JSON. `PUT /api/player` with any subset of player fields -> the new player.
- `GET /api/settings` -> `{theme: "system"|"light"|"dark", game_dir, accent?, density?}`; `PUT /api/settings` partial.
- `POST /api/extract` `{game_dir?}` -> whatever `tracking/extract.js extractAll()` returns (`{files: [...], icons: n, game_version?}`).

## Tracking endpoints
Catalog (all game content, for browsing and pickers):
- `GET /api/catalog/skills` -> `[{id, name, icon, kind: "gathering"|"artisan"|"combat"|"other", level, xp, next_level_xp, level_cap, actions: n}]` (level/xp from the last import, else the player; 17 skills then 8 combat skills; `next_level_xp` null at 99; `actions` counts compiled actions)
- `GET /api/catalog/items?q=&tag=&skill=&category=&limit=50&offset=0` -> `{total, items: [{id, name, icon, sell_price, buy_price|null, tags: [bank tag ids], category}]}`
  (`skill` = items carrying that bank tag; `category` one of Weapon, Equipment, Toolbelt, Openable, Food, Compost, Bait, Bones, Trap, Material; sorted by relevance to `q`, then name)
- `GET /api/catalog/items/:id` -> `{id, name, icon, description, sell_price, buy_price, tags, category, equipment?: {type, slots, stats: {stat: value}, requirements: [{skill, level}], ammo_type, weapon}, sources: [{kind: "action"|"shop"|"drop"|"openable"|"enemy", id, name, skill?, qty?, chance?, cost?}], uses: [{kind, id, name, skill?, qty}], owned: qty|0, found: bool|null}`
  (`action` qty = expected items per action with the player's bonuses; `shop` cost = gold or null for item trades; `chance` 0..1 per kill/open/success; `drop` = thieving tables; unknown id -> 400)
- `GET /api/catalog/actions?skill=Fletching` -> `[{id, name, skill, category, level_req, interval_s, inputs: [{id,name,icon,qty}], outputs: [...], xp, locked, icon}]` (from the compiled game; per-player effective numbers; `skill=Bank` for openings/shop trades; 503 if the engine cannot compile)
- `GET /api/catalog/search?q=` -> `{items: [...top 10], actions: [...top 10]}` for the global search box (item rows as in /catalog/items, action rows as in /catalog/actions)

Save import:
- `GET /api/saves` -> `[{path, character, modified (ISO), size (bytes)}]` local saves, newest first
- `POST /api/import` `{path?}` (default: newest save) -> `{character, save_path, imported_at, notes: [str], summary: {levels: {skill: lvl} (all 25 skills), gold, bank_items (distinct items), bank_value (sell value), pets (unlocked), completion_pct}}`. Updates player.json (levels, mastery, shop, toolbelt, gear, pets, astrology, plots, ranching, bait, bonfire as in the Python import; other fields kept), writes `userdata/last_import.json`, stores inventory, a snapshot and completion.
- `POST /api/import/upload` (raw .sav bytes as body, `application/octet-stream`; an already decompressed save is accepted too) -> same as above, with `save_path: null`.

Inventory:
- `GET /api/inventory?q=&tag=&sort=value|qty|name&dir=desc` -> `{snapshot_at, gold, currencies: [{id, name, icon, qty}], total_value, items: [{id, name, icon, qty, sell_price, value, tags, locked?, corrected?}]}`
  (`total_value` = sell value of all items, gold not included; `corrected: true` on manually corrected rows; empty before the first import)
- `PUT /api/inventory/items/:id` `{qty}` -> manual correction (kept until the next import) -> the item row
- `GET /api/inventory/history` -> `[{at, gold, total_value, item_count, character}]` (one per import/snapshot, oldest first; valued at current prices)
- `GET /api/inventory/diff?from=<at>&to=<at>` (defaults: previous vs latest) -> `{from, to, gold_delta, value_delta, items: [{id, name, icon, before, after, delta, value_delta}]}` (sorted by |value_delta|; 400 before any import)

Completion (computed as the game's Completion Log does; see `server/tracking/completion.js`):
- `GET /api/completion` -> `{overall_pct, updated_at, categories: [{id, name, done, total, pct, weight, unit, tasks_done?, tasks_total?}]}` with ids
  `skills` (sum of levels / 25 x 99), `items` (found / items without IgnoreCompletion), `mastery` (Mastery Guild task points earned / total, over all 25 guilds; `tasks_done/tasks_total` also given),
  `pets` (unlocked / 25), `enemies` (killed / enemies without IgnoreCompletion), `quests` (completed / quests in the game config).
  `pct` and `overall_pct` are 0..100. `overall_pct` = plain average of the six category percentages (the game's formula; `weight` = 1/6). `unit` = levels | items | points | pets | enemies | quests.
- `GET /api/completion/:category?status=all|done|missing&q=&skill=` -> `{id, name, done, total, pct, unit, entries: [{id, name, icon, done, progress?: 0..1, detail?, group?, steps?}]}`
  (`group`: skill kind for skills, an item bank tag for items, the guild's skill for mastery tasks, the skill for pets, an area for enemies, the act for quests; `skill=` filters on group / bank tag; unknown category -> 400)

Extraction (`POST /api/extract`, `npm run extract`) returns `{files, icons, skipped, missing, game_version}` (`skipped` = VRAM-compressed textures, `missing` = referenced images not in the pack) and also writes `gamedata/icons/paths.json` (res:// path -> file), which resolves name clashes (`Assets/Skills/Mining/Stone.png` is saved as `Mining_Stone.webp`; `index.json` keeps item icons under the plain name). Skill icons are indexed by skill id (`Defence` -> `Defence_64.webp`).

## Simulation endpoints
Per-skill reports:
- `GET /api/skills/:skill/report?target=<level>` -> `{skill, level, xp, rows: [{action_id, name, icon, level_req, locked, interval_s, xp_per_hour, gold_per_hour_raw, chain_gold_per_hour, chain_bottleneck, hours_to_target|null, outputs_per_hour: [{id,name,icon,qty}]}]}`

Chains (steady-state, expected values). Every crafting chain is supported: the target is any item or any action.
A **chain spec** is:
```json
{"target": {"item": "EmeraldBolts"} | {"action": "fletching:EmeraldBolts"},
 "buy": ["Emerald"],                      // items bought from the shop instead of made
 "producers": {"HeadlessBolts": "smithing:HeadlessBoltPack"},   // recipe choice per item
 "stock": ["Feathers"],                   // optional: taken from the bank at sell value
 "sell_byproducts": true}
```
- `POST /api/chain` chain spec -> `{target, root_action, summary: {gold_per_hour, profit_per_action, actions_per_hour, units_per_hour, seconds_per_unit, bottleneck, buy_cost_per_hour, output_value_per_hour, byproduct_value_per_hour, xp_per_hour: {skill: n}, locked_actions: [ids]}, limits: [{name, per_hour}], steps: [{action_id, name, skill, icon, count_per_unit, active_share, per_hour, locked}], bought: [{id, name, icon, qty_per_hour, cost_per_hour}], tree: Node, choices: [Choice]}`
  - `Node = {item: {id,name,icon}|null, qty, source: "action"|"buy"|"loop"|"stock", action_id?, action_name?, skill?, passive?, repeat?, children: [Node]}`
  - `Choice = {item: {id,name,icon}, current: "<action id>"|"buy"|"stock", options: [{value: "<action id>"|"buy"|"stock", label, skill?, locked, cost_note?}]}`: every item in the tree that can be obtained more than one way (multiple recipes, or make vs buy). This drives the toggles in the UI.
- `POST /api/chain/compare` `{...chain spec, vary: "auto" | [item ids], max_variants: 64, include_locked: false}` ->
  `{variants: [{label, choices: {item: value}, gold_per_hour, profit_per_unit, units_per_hour, xp_per_hour_total, bottleneck, locked, delta_vs_best}], varied: [Choice], best_index}`, sorted by gold_per_hour desc. With `vary: "auto"` every Choice in the chain is varied (cartesian product, pruned to `max_variants` by dropping dominated options). Example: Emerald Bolts with HeadlessBolts from `smithing:HeadlessBolts` (Iron Bar) vs `smithing:HeadlessBoltPack` (Ironsteel Bar), crossed with make vs buy for every other ingredient.
- `GET /api/rank?skill=&top=30&include_locked=0` -> `[{target: {id,name,icon}, root_action, skill, gold_per_hour, units_per_hour, bottleneck, locked}]` best gp/h chain for every craftable product (memoised).
- `GET /api/upgrades?skill=&all=0` -> `[{id, name, skill, cost, gain_per_hour, payback_hours|null, available}]`

Monte Carlo:
- `POST /api/simulate/activity` `{action_id, hours: 8, runs: 500, seed?}` ->
  `{action_id, hours, runs, actions: Stat, gold: Stat, xp: {skill: Stat}, outputs: [{id, name, icon, stat: Stat, p_at_least_one}], level_ups?: {...}, time_ms}`
- `POST /api/simulate/chain` `{...chain spec, hours: 8, runs: 500, seed?}` -> `{hours, runs, gold: Stat, gold_per_hour: Stat, xp: {skill: Stat}, outputs: [...], inputs_used: [...], time_ms}`
- `Stat = {mean, std, min, p5, p25, p50, p75, p95, max, histogram: {bins: [edges...], counts: [...]}}`
- Results must come back in a few seconds for runs <= 1000, hours <= 24 (sample counts from binomial/Poisson-style distributions instead of rolling every action when counts are large).

### Implementation notes and additions (simulation developer)
All fields above are returned as named. Additions (all optional for clients):
- Chain spec: `optional_inputs: "fixed"` (default) | `"expand"`. Equipped consumables an action can do without
  (potions, bait, chisels, carvers: `CompiledAction.optionalInputs`) are, in `fixed` mode, leaf nodes supplied at a
  fixed cost (shop price, else sell value) with `optional: true` on the Node, and never become Choices. `expand`
  builds their own chains (the Python behaviour). `producers` values may also be `"buy"` / `"stock"`.
  `rank`, `skills/:skill/report` and `upgrades` accept `?optional_inputs=expand` and default to `fixed` too.
- Item targets: the root is the crafting recipe that makes the item (an action that has it as a primary product,
  preferring the default producer, then unlocked ones), not an incidental drop (e.g. thieving loot). Pass
  `{action}` (or `producers: {<target>: action}`) to force a root. Alternative roots are the Choice on the target.
  `target` may carry both `item` and `action`.
- Unsourceable items (nothing makes them, no shop sells them, e.g. Torag Trap) no longer fail the chain: they are
  taken from the bank at sell value and listed in `warnings: [str]` (chain, compare variants, chain Monte Carlo).
- `POST /api/chain` extras: `target.kind` ("item"|"action"); summary `gold_per_min, profit_per_unit,
  active_utilization, xp_per_hour_total, locked`; limits `{label, actions_per_hour, bottleneck}` (`per_hour` is in
  target units/h); steps `{passive, interval_s}`; bought `{unit_cost, source: "buy"|"stock"}`; `outputs_per_hour:
  [{id,name,icon,qty,value}]`; `stop_early: [{item, root_action, gold_per_hour, delta}]` ("stop here and sell",
  disable with `stop_early: false`); `warnings`. Node extras: `actions` (count per root action), `locked`, `icon`
  (action-target root), `optional`. `Node.qty` is per root action. `xp_per_hour` keys are capitalised skill ids.
  Choice extras: `share` (0..1, the item's weight in the chain: largest of its share of player time, slot time and
  gold); option extras: `primary` (a recipe that makes the item rather than a drop), `compared` (used by compare).
- `POST /api/chain/compare`: beam search over the Choices in tree order (shallow first), re-evaluating the tree after
  every choice; beam width `max_variants`, at most 3000 chain evaluations. Varied: Choices with `share >= min_share`
  (body param, default 0.02) or listed in `vary`. Options varied: recipes that make the item, buy (if a shop sells
  it), bank (if stock); incidental drops only when nothing crafts the item and no shop sells it; bank trades are not
  varied as the root. Locked options are dropped unless `include_locked`. A locked root does not 400: every variant
  then has `locked: true` and `best_index` is 0. `best_index` = best unlocked variant. Variant extras:
  `root_action, xp_per_hour, locked_actions, warnings`; response extra `evaluations`.
- `GET /api/rank` rows: one per non-bank root action (default choices), named after its most valuable output;
  extras `action_name, root_locked, locked_actions`. `locked` = any action in the chain is locked.
- `GET /api/skills/:skill/report` extras: `target`, row `mode, chain_xp_per_hour, chain_error, notes`;
  `locked` is the compiled lock (levels, shop, plots), `xp` is the XP at the start of the current level.
- `GET /api/upgrades` extras: `kind: "shop"|"plot", other_costs: {item: qty}, reason, best_before, best_after`.
- `POST /api/simulate/activity` extras: `name, skill, seed, gold_per_hour: Stat, inputs_used: [{id,name,icon,stat,
  p_at_least_one}], expected: {actions, interval_s, interval_model}, notes`; outputs carry `expected`;
  `level_ups: {Skill: {start_level, start_xp, end_level: Stat, p_level_up}}`. Gold = outputs at sell value minus
  inputs at shop price (else sell value). Passive actions: plots owned x completed cycles.
- `POST /api/simulate/chain` extras: `target, root_action, seed, expected: {gold, gold_per_hour, units}, actions:
  [{action_id, name, skill, stat, expected}], warnings`; inputs_used rows carry `unit_cost`. Actions get the chain's
  time share, run leaves first and are limited by what their ingredients produced.
- `POST /api/chain/plan` `{...chain spec, hours}` -> simulator plan (Python `emit_plan`).
- `POST /api/simulate/plan` `{plan, runs: 0, seed: 0}` -> expected-value plan run (`runs: 0`) or a Monte Carlo summary
  (rolls every action; runs <= 200).
- Icons: `server/engine/icons.js` (`itemRef`, `itemIcon`, `actionIcon`) wraps `server/tracking/icons.js`.

## Errors and conventions
- JSON in, JSON out, numbers as plain numbers (per-hour values per real hour, seconds as seconds).
- 400 for bad input (unknown id, locked root without include_locked, no producer), 404 unknown route, 500 bug.
