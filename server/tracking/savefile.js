// Read a Melvor Idle 2 save file (.sav). Port of melvor_sim/game/savefile.py plus a bank decoder.
//
// Saves live in %APPDATA%\Games By Malcs\Melvor Idle 2\<platform>\<account>\saves\save_<guid>.sav and are
// Brotli-compressed. Inside is the game's own binary format:
//
//   header      int32 version, 16-byte guid, string character name, string mode, ... (skipped)
//   components  int32 count, then per component: string id, uint32 byte length, int32 field count,
//               and per field: string name, uint32 byte length, payload
//
// Strings are .NET BinaryWriter strings (7-bit length prefix, UTF-8). Every component and field carries its
// byte length, so only the fields needed are decoded. Inside a payload, game object references are
// "MelvorBase:<Id>" strings; most of the import finds those references and checks them against the game
// data, which keeps it working when a patch adds bytes around them.
//
// The save is only ever read.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DataError } from '../lib/router.js';
import { NS, SKILLS, strip } from '../engine/registry.js';
import { Player } from '../engine/player.js';
import { levelForXp } from '../engine/xp.js';

export const SAVE_ROOT = path.join(process.env.APPDATA || '', 'Games By Malcs', 'Melvor Idle 2');
export const MAX_SAVE_BYTES = 64 << 20;
const PREFIX = Buffer.from(NS);          // "MelvorBase:"

// ----------------------------------------------------------------- decompress
/** Brotli-decode raw save bytes. */
export function decompressBytes(raw, name = 'save') {
  if (raw.length > MAX_SAVE_BYTES) throw new DataError(`${name} is too large to be a save file`);
  try {
    // The game does not always finish the Brotli stream (no final meta-block), so flush instead of finish.
    return zlib.brotliDecompressSync(raw, { maxOutputLength: MAX_SAVE_BYTES, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
  } catch (e) {
    throw new DataError(`${name} is not a Brotli-compressed Melvor Idle 2 save (${e.code || e.message})`);
  }
}

export function decompress(file) {
  return decompressBytes(fs.readFileSync(file), path.basename(file));
}

// --------------------------------------------------------------------- reader
export class Reader {
  constructor(buf, pos = 0, end = buf.length) {
    this.b = buf;
    this.pos = pos;
    this.end = end;
  }
  take(n) {
    const p = this.pos;
    if (n < 0 || p + n > this.end) throw new DataError('save data ends unexpectedly');
    this.pos = p + n;
    return p;
  }
  get left() { return this.end - this.pos; }
  u8() { return this.b[this.take(1)]; }
  bool() { return this.u8() !== 0; }
  i32() { return this.b.readInt32LE(this.take(4)); }
  u32() { return this.b.readUInt32LE(this.take(4)); }
  i64() { return Number(this.b.readBigInt64LE(this.take(8))); }
  f32() { return this.b.readFloatLE(this.take(4)); }
  f64() { return this.b.readDoubleLE(this.take(8)); }
  str() {
    let n = 0;
    let shift = 0;
    for (;;) {
      const c = this.u8();
      n |= (c & 0x7f) << shift;
      shift += 7;
      if (c < 0x80) break;
      if (shift > 28) throw new DataError('bad string length in save');
    }
    const p = this.take(n);
    return this.b.toString('utf8', p, p + n);
  }
  sub(length) {
    const p = this.take(length);
    return new Reader(this.b, p, p + length);
  }
  bytes(length) {
    const p = this.take(length);
    return this.b.subarray(p, p + length);
  }
}

const ID_RE = /^[A-Za-z0-9_]+$/;

export class Field {
  /** @param {Buffer} data */
  constructor(data) { this.data = data; }
  reader() { return new Reader(this.data); }

  /** Every "MelvorBase:<Id>" string reference in this payload, in order, prefix stripped. */
  refs() {
    const out = [];
    const b = this.data;
    let i = b.indexOf(PREFIX, 1);        // index 0 cannot be a reference: it needs a length byte
    while (i !== -1) {
      const n = b[i - 1];                // 7-bit length prefix; ids are short, so one byte
      const end = i + n;
      if (n > PREFIX.length && n < 0x80 && end <= b.length) {
        const id = b.toString('latin1', i + PREFIX.length, end);
        if (ID_RE.test(id)) {
          out.push(id);
          i = b.indexOf(PREFIX, end);
          continue;
        }
      }
      i = b.indexOf(PREFIX, i + 1);
    }
    return out;
  }

  /** [[id, payload], ...] for each "<id> uint32 length <payload>" record whose id is in `ids` (a Set). */
  records(ids) {
    const out = [];
    const b = this.data;
    for (const rid of new Set(this.refs())) {
      if (!ids.has(rid)) continue;
      const tag = Buffer.concat([Buffer.from([PREFIX.length + rid.length]), PREFIX, Buffer.from(rid)]);
      let i = b.indexOf(tag);
      while (i !== -1) {
        const p = i + tag.length;
        if (p + 4 <= b.length) {
          const n = b.readUInt32LE(p);
          if (p + 4 + n <= b.length) out.push([rid, b.subarray(p + 4, p + 4 + n)]);
        }
        i = b.indexOf(tag, i + 1);
      }
    }
    return out;
  }
}

export class SaveFile {
  constructor(file, version, character, components) {
    this.path = file;
    this.version = version;
    this.character = character;
    /** @type {Record<string, Record<string, Field>>} */
    this.components = components;
  }
  field(component, name) { return this.components[component]?.[name] ?? null; }
}

function componentsAt(b, pos) {
  const r = new Reader(b, pos);
  try {
    const count = r.i32();
    if (!(count > 0 && count < 1000)) return null;
    const out = {};
    for (let c = 0; c < count; c++) {
      const cid = strip(r.str());
      const body = r.sub(r.u32());
      const fields = {};
      const nf = body.i32();
      for (let f = 0; f < nf; f++) {
        const name = body.str();
        fields[name] = new Field(body.bytes(body.u32()));
      }
      out[cid] = fields;
    }
    return out;
  } catch (e) {
    if (e instanceof DataError || e instanceof RangeError) return null;
    throw e;
  }
}

/** Parse decompressed save bytes. */
export function parse(b, file = 'save') {
  const r = new Reader(b);
  let version;
  let character;
  try {
    version = r.i32();
    r.take(16);
    character = r.str();
  } catch {
    throw new DataError(`${path.basename(file)} is not a Melvor Idle 2 save`);
  }
  // The rest of the header changes between game versions, so find the component table instead:
  // an int32 count followed by a "MelvorBase:" component id.
  const start = r.pos;
  const stop = Math.min(b.length - 16, start + 4096);
  for (let pos = start; pos < stop; pos++) {
    if (b[pos + 1] === 0 && b[pos + 2] === 0 && b[pos + 3] === 0
      && b.compare(PREFIX, 0, PREFIX.length, pos + 5, pos + 5 + PREFIX.length) === 0) {
      const comps = componentsAt(b, pos);
      if (comps) return new SaveFile(file, version, character, comps);
    }
  }
  throw new DataError(`Could not find the game state in ${path.basename(file)} (unsupported save version ${version}?)`);
}

export function loadSave(file) {
  return parse(decompress(file), file);
}

/** The character name from decompressed bytes (header only). */
export function readCharacter(b) {
  const r = new Reader(b);
  r.i32();
  r.take(16);
  return r.str();
}

// ------------------------------------------------------------------- discovery
/** Local saves, newest first: [{path, character, modified (ISO), size}]. Reads only the header of each. */
export function findSaves(root = SAVE_ROOT) {
  const out = [];
  let platforms = [];
  try { platforms = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const plat of platforms) {
    let accounts = [];
    try { accounts = fs.readdirSync(path.join(root, plat.name), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
    for (const acc of accounts) {
      const dir = path.join(root, plat.name, acc.name, 'saves');
      let files = [];
      try { files = fs.readdirSync(dir); } catch { continue; }
      for (const f of files) {
        if (!/^save_.*\.sav$/.test(f)) continue;
        const p = path.join(dir, f);
        try {
          const st = fs.statSync(p);
          const character = readCharacter(decompress(p));
          out.push({ path: p, character, modified: st.mtime.toISOString(), size: st.size });
        } catch { /* unreadable: skip */ }
      }
    }
  }
  return out.sort((a, b) => (a.modified < b.modified ? 1 : -1));
}

// ------------------------------------------------------------------ statistics
/** All game statistics: stat id -> number, or stat id -> {key id: number} for per-item/animal stats. */
export function statistics(save) {
  const stats = {};
  for (const comp of Object.values(save.components)) {
    const f = comp.Statistics;
    if (f) Object.assign(stats, readStatistics(f));
  }
  return stats;
}

/** A keyed statistic body: int32 count, then count x (f64 value, string key). Null if it does not fit. */
function keyedStat(body) {
  try {
    const n = body.i32();
    const per = {};
    for (let j = 0; j < n; j++) {
      const v = body.f64();
      per[strip(body.str())] = v;
    }
    return body.left === 0 ? per : null;
  } catch (e) {
    if (e instanceof DataError) return null;
    throw e;
  }
}

/** Decode one Statistics field: sections of int32 count, then count x (string id, uint32 length, body).
 *  A body of 8 bytes is one f64; otherwise it is a keyed statistic (per item / animal / enemy ...).
 *  (The Python reference read keyed bodies as count, total, (key, value)...; that layout never fits.) */
export function readStatistics(f) {
  const stats = {};
  const r = f.reader();
  try {
    while (r.pos < r.end) {
      const n = r.i32();
      for (let i = 0; i < n; i++) {
        const sid = strip(r.str());
        const body = r.sub(r.u32());
        if (body.left === 8) { stats[sid] = body.f64(); continue; }
        const per = keyedStat(body);
        if (per) stats[sid] = per;
      }
    }
  } catch (e) {
    if (!(e instanceof DataError)) throw e;          // an unknown section layout; keep what was read
  }
  return stats;
}

// ------------------------------------------------------------------- experience
/** Skill id -> total experience for every skill (incl. combat) that stores one. */
export function experience(save) {
  const out = {};
  for (const [cid, comp] of Object.entries(save.components)) {
    const f = comp.Experience;
    if (f && f.data.length === 8) out[cid] = f.data.readDoubleLE(0);
  }
  return out;
}

// ------------------------------------------------------------------------- bank
/** A namespaced object reference as written by the game: a string "MelvorBase:<Id>" -> "<Id>". */
function readRef(r) { return strip(r.str()); }

/**
 * Bank.Inventory (BankInventoryComponent, save version >= 32):
 *   int32 default new-item tab, int32 tab count, then per tab (StackableInventory + BankTabInventory):
 *     int32 max stacks, int32 min stack qty, int32 max stack qty, bool combine, bool same-item stacks,
 *     int32 stack count, stacks: (int32 quantity, bool placeholder, bool locked, ref item),
 *     string label, int32 affinity count x (bool product, bool ingredient, ref bank tag), bool has icon [ref item]
 *   int32 n x ref (locked items), int32 n x (int32 tab index, ref item) (default tab per item),
 *   int32 n x (int32 order, ref item) (custom sort), int32 n x ref (placeholder items),
 *   bool config locked, bool auto sort, bool auto placeholder, int32 sorting type
 * Returns {tabs: [{label, icon, stacks: [{id, qty, placeholder, locked}]}], locked: [ids], placeholders: [ids]}.
 */
export function readBank(save) {
  const f = save.field('Bank', 'Inventory');
  if (!f) return null;
  const r = f.reader();
  const out = { tabs: [], locked: [], placeholders: [] };
  r.i32();                                         // default new-item tab
  const nt = r.i32();
  if (!(nt >= 0 && nt < 1000)) throw new DataError('bank inventory has an unexpected layout');
  for (let t = 0; t < nt; t++) {
    r.i32(); r.i32(); r.i32(); r.bool(); r.bool();
    const n = r.i32();
    if (!(n >= 0 && n < 100000)) throw new DataError('bank inventory has an unexpected layout');
    const stacks = [];
    for (let i = 0; i < n; i++) {
      const qty = r.i32();
      const placeholder = r.bool();
      const locked = r.bool();
      stacks.push({ id: readRef(r), qty, placeholder, locked });
    }
    const label = r.str();
    const na = r.i32();
    for (let i = 0; i < na; i++) { r.bool(); r.bool(); r.str(); }
    const icon = r.bool() ? readRef(r) : null;
    out.tabs.push({ label, icon, stacks });
  }
  try {
    for (let i = 0, n = r.i32(); i < n; i++) out.locked.push(readRef(r));
    for (let i = 0, n = r.i32(); i < n; i++) { r.i32(); r.str(); }
    for (let i = 0, n = r.i32(); i < n; i++) { r.i32(); r.str(); }
    for (let i = 0, n = r.i32(); i < n; i++) out.placeholders.push(readRef(r));
  } catch (e) {
    if (!(e instanceof DataError)) throw e;        // the tabs are what matter
  }
  return out;
}

/** Bank.Wallet (CurrencyWalletComponent): int32 count x (int64 quantity, ref currency) -> {currency: qty}. */
export function readWallet(save) {
  const f = save.field('Bank', 'Wallet');
  const out = {};
  if (!f) return out;
  const r = f.reader();
  const n = r.i32();
  for (let i = 0; i < n; i++) {
    const q = r.i64();
    out[readRef(r)] = q;
  }
  return out;
}

/** Item id -> total quantity over all tabs (placeholders with 0 left out). */
export function bankQuantities(bank) {
  const out = {};
  for (const t of bank?.tabs || []) for (const s of t.stacks) if (s.qty > 0) out[s.id] = (out[s.id] || 0) + s.qty;
  return out;
}

// ---------------------------------------------------------------------- quests
/** Quests.Quests: int32 count x (ref quest, uint32 length, ActiveQuest: int32 state, ...) -> {quest: state}.
 *  State 3 is completed (QuestsCompletionComponent.IsQuestComplete). */
export function readQuests(save) {
  const f = save.field('Quests', 'Quests');
  const out = {};
  if (!f) return out;
  const r = f.reader();
  try {
    const n = r.i32();
    for (let i = 0; i < n; i++) {
      const id = readRef(r);
      const body = r.sub(r.u32());
      out[id] = body.left >= 4 ? body.i32() : 0;
    }
  } catch (e) {
    if (!(e instanceof DataError)) throw e;
  }
  return out;
}
export const QUEST_COMPLETE = 3;

// ------------------------------------------------------------------------ pets
/** <Skill>.Pets: int32 count x (ref pet, uint32 length, ActivePet: bool unlocked, ...) -> {pet: unlocked}.
 *  (Every skill lists its pet whether or not it is unlocked.) */
export function readPets(save) {
  const out = {};
  for (const comp of Object.values(save.components)) {
    const f = comp.Pets;
    if (!f) continue;
    const r = f.reader();
    try {
      const n = r.i32();
      for (let i = 0; i < n; i++) {
        const id = readRef(r);
        const body = r.sub(r.u32());
        out[id] = body.left >= 1 && body.u8() === 1;
      }
    } catch (e) {
      if (!(e instanceof DataError)) throw e;
    }
  }
  return out;
}

// --------------------------------------------------------------- mastery guild
/**
 * <Skill>.MasteryGuild: bool has selected category [ref], int32 count x (ref task, uint32 length, record).
 * ActiveMasteryGuildTask record: bool has goal [string goal id, uint32 length, goal: f64 progress, bool complete,
 * bool ...], bool trigger goal met (true when the task has no trigger goal).
 * Returns {task: {goal: null | {progress, complete}, trigger}}.
 */
export function readMasteryTasks(save, component) {
  const f = save.field(component, 'MasteryGuild');
  const out = {};
  if (!f) return out;
  const r = f.reader();
  try {
    if (r.u8()) r.str();
    const n = r.i32();
    for (let i = 0; i < n; i++) {
      const id = readRef(r);
      const rec = r.sub(r.u32());
      const len = rec.left;
      let goal = null;
      let trigger = false;
      try {
        if (rec.u8()) {
          rec.str();
          const g = rec.sub(rec.u32());
          const gl = g.left;
          const progress = gl >= 8 ? g.f64() : 0;
          goal = { progress, complete: gl >= 10 ? g.b[g.end - 2] === 1 : false };
        }
        trigger = rec.u8() === 1;
      } catch (e) {
        if (!(e instanceof DataError)) throw e;
        // Fallback (as the Python reference): the goal's completed flag is the 3rd byte from the end.
        const d = rec.b.subarray(rec.end - len, rec.end);
        goal = { progress: 0, complete: d.length >= 3 && d[d.length - 3] === 1 };
        trigger = d.length >= 1 && d[d.length - 1] === 1;
      }
      out[id] = { goal, trigger };
    }
  } catch (e) {
    if (!(e instanceof DataError)) throw e;
  }
  return out;
}

/** Agility.Techniques: int32 count x (ref technique, uint32 length, f64 xp) -> {technique: xp}. */
export function readTechniques(save) {
  const f = save.field('Agility', 'Techniques');
  const out = {};
  if (!f) return out;
  const r = f.reader();
  try {
    const n = r.i32();
    for (let i = 0; i < n; i++) {
      const id = readRef(r);
      const body = r.sub(r.u32());
      out[id] = body.left === 8 ? body.f64() : 0;
    }
  } catch (e) {
    if (!(e instanceof DataError)) throw e;
  }
  return out;
}

/** Entities that have a Mastery Guild (17 skills, combat skills, Slayer), in game-config order. */
export function masteryEntities(reg) {
  return Object.keys(reg.config).filter((e) => (reg.config[e].MasteryGuildTasks || []).length);
}

/** Per-task completion for one entity, as the game's ActiveMasteryGuildTask.CheckIfMet:
 *  (no goal or goal complete) and (no condition or condition met) and (no trigger goal or trigger met).
 *  Returns [{id, category, points, done, progress, decoded}]. */
export function masteryTaskStatus(reg, save, entity, ctx) {
  const tasks = reg.objects.MasteryGuildTask || {};
  const cats = reg.objects.MasteryGuildCategory || {};
  const records = readMasteryTasks(save, entity);
  const out = [];
  for (const tid of reg.configIds(entity, 'MasteryGuildTasks')) {
    const t = tasks[tid];
    if (!t) continue;
    const cat = strip(t.Category);
    const points = Number(cats[cat]?.BasePoints || 0);
    const rec = records[tid];
    let done = true;
    let decoded = true;
    let progress = null;
    if (t.Goal) {
      const max = Number(t.Goal.Data?.MaxProgress || 0);
      progress = rec?.goal && max ? Math.min(1, rec.goal.progress / max) : null;
      done = Boolean(rec?.goal?.complete);
    }
    if (done && t.ConditionGoal) {
      const c = conditionMet(t.ConditionGoal, ctx);
      if (c === null) decoded = false;
      done = c === true;
    }
    if (done && t.TriggerGoal) done = Boolean(rec?.trigger);
    out.push({ id: tid, category: cat, points, done, progress: done ? 1 : progress, decoded });
  }
  return out;
}

/** Mastery Guild rank (1-based) and point share for an entity, from its task status. */
export function masteryRank(reg, entity, status) {
  const ranks = reg.masteryRanks(entity);
  let total = 0;
  let earned = 0;
  for (const s of status) { total += s.points; if (s.done) earned += s.points; }
  const share = total ? earned / total : 0;
  let rank = 1;
  ranks.forEach((rk, i) => { if (share + 1e-9 >= Number(rk.PointPercentRequired || 0)) rank = i + 1; });
  return { rank: ranks.length ? rank : 1, share, earned, total };
}

/** true / false, or null when the condition type is not decoded from the save (counted as not met). */
export function conditionMet(goal, ctx) {
  if (!goal) return false;
  const t = strip(goal.Type);
  const d = goal.Data || {};
  if (t === 'Level') {
    const skill = strip(d.Component?.Entity);
    return (ctx.levels[skill] ?? 1) >= Number(d.Level ?? 1);
  }
  if (t === 'PetUnlocked') return ctx.pets.has(strip(d.Pet));
  if (t === 'AstrologyMinorNodeUnlockCount' || t === 'AstrologyMajorNodeUnlockCount') {
    const kind = t.includes('Minor') ? 'Minor' : 'Major';
    const con = ctx.constellations[strip(d.Constellation)] || {};
    return (con[kind] || []).length >= Number(d.Count ?? 1);
  }
  if (t === 'AgilityTechniqueLevel') return (ctx.techniques[strip(d.Technique)] ?? 0) >= Number(d.Level ?? 1);
  if (t === 'AgilityNumTechniquesLevel') {
    const n = Object.values(ctx.techniques).filter((l) => l >= Number(d.Level ?? 1)).length;
    return n >= Number(d.NumTechniques ?? 1);
  }
  const stat = strip(d.Statistic);
  if (stat) {
    let v = ctx.stats[stat];
    const keys = Object.entries(d).filter(([k, x]) => !['Statistic', 'Value', 'IsOr'].includes(k)
      && typeof x === 'string' && x.startsWith(NS)).map(([, x]) => strip(x));
    if (v && typeof v === 'object') v = keys.length ? v[keys[0]] ?? 0 : Object.values(v).reduce((a, b) => a + b, 0);
    return Number(v || 0) >= Number(d.Value ?? 1);
  }
  return null;           // hunting journal, agility shortcuts: not decoded
}

// ---------------------------------------------------------------------- import
/** Everything the tracker reads from a save, decoded once. */
export function readProgress(reg, save) {
  const xp = experience(save);
  const levels = Object.fromEntries(Object.entries(xp).map(([k, v]) => [k, levelForXp(v)]));
  const petState = readPets(save);
  const pets = Object.keys(petState).filter((p) => petState[p]);
  const stats = statistics(save);
  const techniques = {};
  const techCaps = reg.objects.AgilityTechnique || {};
  for (const [id, x] of Object.entries(readTechniques(save))) {
    techniques[id] = Math.min(levelForXp(x), Number(techCaps[id]?.LevelCap || 99));
  }
  // astrology nodes, grouped per constellation for mastery tasks
  const nodeType = {};
  for (const [nid, n] of Object.entries(reg.objects.AstrologyNode || {})) nodeType[nid] = n.NodeType || 'Minor';
  for (const nid of Object.keys(reg.objects.AstrologyStarNode || {})) nodeType[nid] = 'Star';
  const af = save.field('Astrology', 'Action');
  const nodes = af ? [...new Set(af.refs())].filter((r) => r in nodeType) : [];
  const nodeSet = new Set(nodes);
  const constellations = {};
  for (const con of reg.all('AstrologyConstellation')) {
    for (const nid of reg.constellationNodes(con)) {
      if (nodeSet.has(nid)) ((constellations[con.Id] ??= {})[nodeType[nid]] ??= []).push(nid);
    }
  }
  const ctx = { levels, pets: new Set(pets), constellations, stats, techniques };
  const mastery = {};
  for (const e of masteryEntities(reg)) mastery[e] = masteryTaskStatus(reg, save, e, ctx);
  const bank = readBank(save);
  return {
    character: save.character, version: save.version,
    xp, levels, pets, petState, stats, nodes, constellations, techniques, mastery,
    quests: readQuests(save), bank, wallet: readWallet(save),
  };
}

/**
 * A Player built from the save (port of import_player). Settings the save does not hold are kept from `base`.
 * Returns {player, character, notes, progress}.
 * Differences from the Python reference (both bugs there): pets are the unlocked ones (every skill's Pets field
 * lists its pet, unlocked or not), and keyed statistics are read as (value, key) pairs, so Mastery Guild tasks
 * checked by item/animal/course statistics are decoded.
 */
export function importPlayer(reg, save, base = null) {
  const p = new Player((base || Player.default()).toJSON());
  const notes = [];
  const items = reg.items;
  const prog = readProgress(reg, save);

  // levels (the 17 non-combat skills the simulator models)
  const levels = {};
  for (const skill of SKILLS) if (skill in prog.xp) levels[skill] = prog.levels[skill];
  p.levels = { ...p.levels, ...levels };

  // pets, shop, toolbelt
  const petIds = reg.objects.Pet || {};
  p.pets = prog.pets.filter((x) => x in petIds).sort();
  const shop = save.field('Shop', 'Shop');
  if (shop) p.shop = [...new Set(shop.refs().filter((r) => r in reg.shop))].sort();
  const toolbelt = {};
  for (const skill of SKILLS) {
    const f = save.field(skill, 'Toolbelt');
    if (!f) continue;
    const ids = [...new Set(f.refs())].filter((r) => items[r]?.toolbeltSlot);
    if (ids.length) toolbelt[skill] = ids;
  }
  p.toolbelt = toolbelt;

  // worn equipment: the first block of Combat.Equipment is what is worn; loadouts follow it
  const eq = save.field('Combat', 'Equipment');
  if (eq) {
    const worn = [];
    const r = eq.reader();
    try {
      for (let i = 0, n = r.i32(); i < n; i++) {
        r.str();                                    // slot id
        worn.push(...new Field(r.bytes(r.u32())).refs().filter((x) => x in items));
      }
    } catch (e) {
      if (!(e instanceof DataError)) throw e;
      notes.push('Worn equipment could not be read.');
    }
    p.equipment = [...new Set(worn)];
  }

  p.astrology_nodes = prog.nodes;

  // farming: a plot that was never bought is stored as 12 zero bytes
  const farm = save.field('Farming', 'Passive');
  if (farm) {
    const plots = reg.objects.FarmingPlot || {};
    const composts = new Set(reg.itemsWithCapability('Compost').map((it) => it.id));
    const owned = {};
    const used = {};
    for (const [pid, payload] of farm.records(new Set(Object.keys(plots)))) {
      if (payload.length <= 12 && payload.every((x) => x === 0)) continue;
      const cat = strip(plots[pid].Category);
      owned[cat] = (owned[cat] || 0) + 1;
      const c = new Field(payload).refs().find((x) => composts.has(x));
      if (c) ((used[cat] ??= {})[c] = (used[cat][c] || 0) + 1);
    }
    p.plots = owned;
    p.compost = Object.fromEntries(Object.entries(used).map(([cat, counts]) => {
      let best = null;
      for (const [c, n] of Object.entries(counts)) if (!best || n > counts[best]) best = c;   // first max wins
      return [cat, best];
    }));
  }

  // ranching: one record per animal kept
  const ranch = save.field('Ranching', 'Passive');
  if (ranch) {
    const animals = new Set(Object.keys(reg.objects.RanchingAnimal || {}));
    const counts = {};
    for (const [a, payload] of ranch.records(animals)) if (payload.length >= 16) counts[a] = (counts[a] || 0) + 1;
    p.ranch_animals = counts;
  }

  // fishing bait, bonfire
  const bait = save.field('Fishing', 'BaitComponent');
  if (bait) {
    const baits = new Set(reg.itemsWithCapability('FishingBait').map((it) => it.id));
    p.bait = { ...p.bait, Fishing: bait.refs().find((r) => baits.has(r)) || '' };
  }
  const bon = save.field('Firemaking', 'Bonfire');
  if (bon) {
    const bonfires = new Set(Object.keys(reg.objects.FiremakingBonfire || {}));
    p.bonfire = bon.refs().find((r) => bonfires.has(r)) || '';
  }

  // mastery guild ranks (the game derives them from completed tasks)
  for (const skill of SKILLS) p.mastery_rank[skill] = prog.mastery[skill] ? masteryRank(reg, skill, prog.mastery[skill]).rank : 1;

  notes.push('Not in the import (kept from your current setup): watering, farmhand automation, '
    + 'hunting bait and size, ranching happiness, price overrides, custom bonuses.');
  return { player: p, character: save.character, notes, progress: prog };
}
