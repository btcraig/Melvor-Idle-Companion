// Unit tests for the tracking module on synthetic data (no game files needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Reader, Field, parse, decompressBytes, readStatistics, readBank, readWallet, bankQuantities, readPets,
  readQuests, readMasteryTasks, readTechniques, experience,
} from '../tracking/savefile.js';
import { decodeCtex, encodePng, importTarget, iconReferences } from '../tracking/extract.js';
import { Store, snapshotStem } from '../tracking/store.js';
import { inventoryRecord, snapshotOf, correct, effectiveItems, inventoryView, history, diff } from '../tracking/inventory.js';
import { ItemInfo } from '../engine/registry.js';

// ------------------------------------------------------- a BinaryWriter
class W {
  constructor() { this.parts = []; }
  raw(b) { this.parts.push(Buffer.from(b)); return this; }
  u8(v) { return this.raw([v]); }
  bool(v) { return this.u8(v ? 1 : 0); }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); return this.raw(b); }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v); return this.raw(b); }
  i64(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return this.raw(b); }
  f64(v) { const b = Buffer.alloc(8); b.writeDoubleLE(v); return this.raw(b); }
  str(s) {
    const b = Buffer.from(s, 'utf8');
    let n = b.length;
    const len = [];
    do { let c = n & 0x7f; n >>>= 7; if (n) c |= 0x80; len.push(c); } while (n);
    return this.raw(len).raw(b);
  }
  ref(id) { return this.str(`MelvorBase:${id}`); }
  region(fn) { const w = new W(); fn(w); const b = w.buf(); return this.u32(b.length).raw(b); }
  buf() { return Buffer.concat(this.parts); }
}

function saveBytes(components, name = 'Tester') {
  const w = new W().i32(34).raw(Buffer.alloc(16, 7)).str(name).str('Standard').raw([1, 2, 3]);
  w.i32(Object.keys(components).length);
  for (const [cid, fields] of Object.entries(components)) {
    w.ref(cid).region((c) => {
      c.i32(Object.keys(fields).length);
      for (const [fname, payload] of Object.entries(fields)) c.str(fname).u32(payload.length).raw(payload);
    });
  }
  return w.buf();
}

function bankInventory() {
  const w = new W().i32(0).i32(2);
  const tab = (label, stacks, icon) => {
    w.i32(0x7fffffff).i32(0).i32(0x7fffffff).bool(true).bool(false).i32(stacks.length);
    for (const [id, qty, ph, lk] of stacks) w.i32(qty).bool(ph).bool(lk).ref(id);
    w.str(label).i32(1).bool(true).bool(false).ref('Mining');
    if (icon) w.bool(true).ref(icon); else w.bool(false);
  };
  tab('Ores', [['CopperOre', 120, true, false], ['TinOre', 0, true, false]], 'CopperOre');
  tab('Misc', [['CopperOre', 5, false, true], ['Feathers', 2_000_000_000, false, false]], null);
  w.i32(1).ref('Feathers');                        // locked items
  w.i32(1).i32(0).ref('CopperOre');                // default tab per item
  w.i32(2).i32(1).ref('CopperOre').i32(2).ref('TinOre');   // custom sort
  w.i32(1).ref('TinOre');                          // placeholders
  w.bool(false).bool(true).bool(true).i32(0);
  return w.buf();
}

function sampleSave() {
  return saveBytes({
    Bank: {
      Inventory: bankInventory(),
      Wallet: new W().i32(2).i64(959182).ref('GoldPieces').i64(3_000_000_000).ref('SlayerCoins').buf(),
      Statistics: new W().i32(1).ref('BankTotalItemsBuried').u32(8).f64(12)
        .i32(1).ref('BankItemFound').region((b) => b.i32(2).f64(150).ref('CopperOre').f64(0).ref('TinOre')).buf(),
    },
    Woodcutting: {
      Experience: new W().f64(13_034_431).buf(),
      Pets: new W().i32(1).ref('Woody').region((b) => b.bool(true).bool(false).bool(false)).buf(),
      MasteryGuild: new W().bool(true).ref('Expert').i32(3)
        .ref('Task1').region((b) => b.bool(true).str('0').region((g) => g.f64(200).bool(true).bool(false)).bool(true))
        .ref('Task2').region((b) => b.bool(true).str('1').region((g) => g.f64(50).bool(false).bool(false)).bool(true))
        .ref('Task3').region((b) => b.bool(false).bool(false))
        .buf(),
    },
    Mining: { Experience: new W().f64(83).buf(), Pets: new W().i32(1).ref('Stanley').region((b) => b.bool(false).bool(false).bool(false)).buf() },
    Quests: { Quests: new W().i32(2).ref('MQ1').region((b) => b.i32(3).i32(0)).ref('MQ2').region((b) => b.i32(1)).buf() },
    Agility: { Techniques: new W().i32(1).ref('Climbing').region((b) => b.f64(1000)).buf() },
  });
}

// ------------------------------------------------------------- savefile
test('Reader reads .NET strings and numbers', () => {
  const r = new Reader(new W().str('héllo').i32(-5).f64(1.5).i64(2 ** 40).str('x'.repeat(200)).buf());
  assert.equal(r.str(), 'héllo');
  assert.equal(r.i32(), -5);
  assert.equal(r.f64(), 1.5);
  assert.equal(r.i64(), 2 ** 40);
  assert.equal(r.str().length, 200);
  assert.throws(() => r.u8(), /ends unexpectedly/);
});

test('Field.refs finds namespaced references', () => {
  const f = new Field(new W().u8(9).ref('Copper_Ore').i32(5).ref('Feathers').raw(Buffer.from('MelvorBase:')).buf());
  assert.deepEqual(f.refs(), ['Copper_Ore', 'Feathers']);
});

test('parse finds the component table and character', () => {
  const s = parse(sampleSave(), 'x.sav');
  assert.equal(s.character, 'Tester');
  assert.equal(s.version, 34);
  assert.ok(s.field('Bank', 'Inventory'));
  assert.equal(s.field('Nope', 'x'), null);
  assert.throws(() => parse(Buffer.from([1, 2])), /not a Melvor Idle 2 save/);
});

test('decompressBytes handles finished and unfinished Brotli streams', () => {
  const raw = sampleSave();
  assert.deepEqual(decompressBytes(zlib.brotliCompressSync(raw)), raw);
  // an unfinished stream (flushed, no final block), as the game writes it
  const enc = zlib.createBrotliCompress();
  const chunks = [];
  enc.on('data', (c) => chunks.push(c));
  enc.write(raw);
  return new Promise((resolve) => enc.flush(zlib.constants.BROTLI_OPERATION_FLUSH, () => {
    assert.deepEqual(decompressBytes(Buffer.concat(chunks)), raw);
    assert.throws(() => decompressBytes(Buffer.from('not brotli at all, definitely not')), /not a Brotli/);
    enc.close();
    resolve();
  }));
});

test('statistics: scalar and keyed (value, key) layouts', () => {
  const s = parse(sampleSave());
  const st = readStatistics(s.field('Bank', 'Statistics'));
  assert.equal(st.BankTotalItemsBuried, 12);
  assert.deepEqual(st.BankItemFound, { CopperOre: 150, TinOre: 0 });
});

test('bank inventory and wallet', () => {
  const s = parse(sampleSave());
  const bank = readBank(s);
  assert.equal(bank.tabs.length, 2);
  assert.deepEqual(bank.tabs[0], {
    label: 'Ores', icon: 'CopperOre',
    stacks: [{ id: 'CopperOre', qty: 120, placeholder: true, locked: false }, { id: 'TinOre', qty: 0, placeholder: true, locked: false }],
  });
  assert.equal(bank.tabs[1].icon, null);
  assert.deepEqual(bank.locked, ['Feathers']);
  assert.deepEqual(bank.placeholders, ['TinOre']);
  assert.deepEqual(bankQuantities(bank), { CopperOre: 125, Feathers: 2_000_000_000 });
  assert.deepEqual(readWallet(s), { GoldPieces: 959182, SlayerCoins: 3_000_000_000 });
});

test('pets, quests, mastery tasks, techniques, experience', () => {
  const s = parse(sampleSave());
  assert.deepEqual(readPets(s), { Woody: true, Stanley: false });
  assert.deepEqual(readQuests(s), { MQ1: 3, MQ2: 1 });
  const m = readMasteryTasks(s, 'Woodcutting');
  assert.deepEqual(m.Task1, { goal: { progress: 200, complete: true }, trigger: true });
  assert.deepEqual(m.Task2, { goal: { progress: 50, complete: false }, trigger: true });
  assert.deepEqual(m.Task3, { goal: null, trigger: false });
  assert.deepEqual(readTechniques(s), { Climbing: 1000 });
  assert.deepEqual(experience(s), { Woodcutting: 13_034_431, Mining: 83 });
});

// --------------------------------------------------------------- extract
test('decodeCtex extracts embedded WebP/PNG and skips VRAM textures', () => {
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8L')]);
  const head = (fmt, imgFmt = 5) => {
    const h = Buffer.alloc(52);
    h.write('GST2', 0, 'latin1'); h.writeUInt32LE(1, 4); h.writeUInt32LE(16, 8); h.writeUInt32LE(16, 12);
    h.writeUInt32LE(fmt, 36); h.writeUInt16LE(2, 40); h.writeUInt16LE(1, 42); h.writeUInt32LE(1, 44); h.writeUInt32LE(imgFmt, 48);
    return h;
  };
  const size = Buffer.alloc(4); size.writeUInt32LE(webp.length);
  assert.equal(decodeCtex(Buffer.concat([head(2), size, webp])).ext, 'webp');
  const raw = decodeCtex(Buffer.concat([head(0, 5), Buffer.from([255, 0, 0, 255, 0, 255, 0, 128])]));
  assert.equal(raw.ext, 'png');
  assert.equal(raw.data.toString('latin1', 1, 4), 'PNG');
  assert.equal(decodeCtex(Buffer.concat([head(0, 0x16), Buffer.alloc(64)])).skip, 'vram');
  assert.ok(decodeCtex(Buffer.from('nope')).skip);
});

test('encodePng writes a valid header', () => {
  const png = encodePng(1, 1, 4, Buffer.from([1, 2, 3, 4]));
  assert.equal(png.readUInt32BE(16), 1);
  assert.equal(png[25], 6);                         // RGBA
  assert.equal(png.toString('latin1', 12, 16), 'IHDR');
});

test('importTarget and iconReferences', () => {
  assert.equal(importTarget('[remap]\nimporter="texture"\npath="res://.godot/imported/A.png-123.ctex"\n'), '.godot/imported/A.png-123.ctex');
  assert.equal(importTarget('path.s3tc="res://.godot/imported/B.png-1.s3tc.ctex"'), '.godot/imported/B.png-1.s3tc.ctex');
  const refs = iconReferences({ Objects: {
    Enemy: [{ Id: 'E', Sprite: 'res://Assets/Monsters/Stone.png' }],
    Item: [{ Id: 'S', Icon: 'res://Assets/Items/Stone.png', CoverBackground: 'res://Assets/Bg.png' }],
  } });
  assert.deepEqual(refs.map(([p]) => p), ['res://Assets/Items/Stone.png', 'res://Assets/Monsters/Stone.png']);
});

// ------------------------------------------------------ store / inventory
function fakeReg() {
  const mk = (id, price) => new ItemInfo(id, id.replace(/([a-z])([A-Z])/g, '$1 $2'), price, {}, { Icon: null, BankTags: [{ BankTag: 'MelvorBase:Mining' }] });
  return { items: { CopperOre: mk('CopperOre', 2), TinOre: mk('TinOre', 3), Feathers: mk('Feathers', 1) }, itemBuyPrices: {}, objects: { Currency: {} } };
}
const player = { price_overrides: {} };

test('inventory record, corrections, view, history, diff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trk-'));
  try {
    const st = new Store(dir);
    const reg = fakeReg();
    const s = parse(sampleSave());
    const prog = { character: 'Tester', bank: readBank(s), wallet: readWallet(s) };
    const inv1 = inventoryRecord(prog, { at: '2026-01-01T00:00:00.000Z' });
    assert.equal(inv1.gold, 959182);
    assert.deepEqual(inv1.locked, ['CopperOre', 'Feathers']);
    st.saveInventory(inv1);
    st.addSnapshot(snapshotOf(inv1));
    const inv2 = { ...inv1, snapshot_at: '2026-01-02T00:00:00.000Z', gold: 1000, items: { CopperOre: 100, TinOre: 4 } };
    st.addSnapshot(snapshotOf(inv2));
    assert.ok(fs.existsSync(path.join(dir, 'snapshots', `${snapshotStem(inv2.snapshot_at)}.json`)));

    const fixed = correct(reg, st.inventory(), 'TinOre', 7);
    assert.deepEqual(effectiveItems(fixed).TinOre, 7);
    assert.equal(correct(reg, fixed, 'TinOre', 0).corrections.TinOre, undefined);   // back to the imported 0
    assert.throws(() => correct(reg, fixed, 'Nope', 1), /unknown item/);
    assert.throws(() => correct(reg, fixed, 'TinOre', 1.5), /whole number/);
    const view = inventoryView(reg, player, fixed, { sort: 'qty', dir: 'asc' });
    assert.equal(view.total_value, 125 * 2 + 7 * 3 + 2_000_000_000);
    assert.deepEqual(view.items.map((r) => r.id), ['TinOre', 'CopperOre', 'Feathers']);
    assert.equal(view.items[0].corrected, true);
    assert.equal(view.items[2].locked, true);

    const snaps = st.snapshots();
    assert.deepEqual(history(reg, player, snaps).map((h) => h.item_count), [2, 2]);
    const d = diff(reg, player, snaps);
    assert.equal(d.gold_delta, 1000 - 959182);
    assert.deepEqual(d.items.find((x) => x.id === 'TinOre'), { id: 'TinOre', name: 'Tin Ore', icon: null, before: 0, after: 4, delta: 4, value_delta: 12 });
    assert.throws(() => diff(reg, player, snaps, 'nope'), /no snapshot/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
