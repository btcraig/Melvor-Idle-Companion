// Extract the game's data package and icons from the Melvor Idle 2 install. Port of melvor_sim/game/extract.py,
// plus icon extraction.
//
// Melvor Idle 2 is a Godot 4 game; its resources sit in a Godot pack (GDPC) embedded in Melvor2.exe. The pack
// directory is unencrypted. Base game data: Data/Packages/MelvorBase.json, English names: Locale/en_GB.po.
// Textures are imported as Godot 4 CompressedTexture2D files (.godot/imported/<Name>.png-<hash>.ctex, "GST2"),
// pointed to by Assets/.../<Name>.png.import files. Lossless/lossy textures embed PNG or WebP bytes, which are
// written out as they are; VRAM-compressed ones (BCn/ETC) are skipped and counted.
//
//   node server/tracking/extract.js ["G:\SteamLibrary\steamapps\common\Melvor Idle 2"] [outDir]
//
// Re-run after every game patch. The game folder is only read.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DEFAULT_GAME_DIR, GAMEDATA_DIR } from '../paths.js';
import { SKILLS, COMBAT_SKILLS } from '../engine/registry.js';

export const WANTED = ['Data/Packages/MelvorBase.json', 'Locale/en_GB.po'];
const CHUNK = 64 << 20;
const MAGIC = Buffer.from('GDPC');

// Fields of MelvorBase.json objects whose image paths are extracted as icons. (Backgrounds and panel textures
// such as CoverBackground or FishingLocation.TiledTexture are left out.)
const ICON_KEYS = new Set(['Icon', 'Sprite', 'Media', 'EatingIcon', 'SleepingIcon', 'ResistanceIcon',
  'InvertedMedia', 'LeafMedia']);
// Kinds whose icons win a file-name clash (Assets/Items/Stone.png over Assets/Skills/Mining/Stone.png).
const ICON_PRIORITY = ['Item', 'Currency', 'Pet', 'Enemy', 'ShopPurchase', 'SkillNavigationOption'];
const IMAGE_RE = /^res:\/\/.+\.(png|svg|webp|jpg|jpeg)$/i;

// ------------------------------------------------------------------- pack
class Pack {
  constructor(file) {
    this.file = file;
    this.fd = fs.openSync(file, 'r');
    this.size = fs.fstatSync(this.fd).size;
    this.dir = null;      // Map path (no res://) -> [start, size]
  }
  close() { fs.closeSync(this.fd); }

  read(start, size) {
    const b = Buffer.allocUnsafe(size);
    let got = 0;
    while (got < size) {
      const n = fs.readSync(this.fd, b, got, size - got, start + got);
      if (n <= 0) throw new Error(`unexpected end of ${this.file}`);
      got += n;
    }
    return b;
  }

  file_(name) {
    const e = this.dir.get(name);
    return e ? this.read(e[0], e[1]) : null;
  }

  /** Offsets of every "GDPC" in the file, last first (the embedded pack sits near the end). */
  findMagic() {
    const hits = [];
    let prev = Buffer.alloc(0);
    for (let off = 0; off < this.size; off += CHUNK) {
      const block = this.read(off, Math.min(CHUNK, this.size - off));
      const buf = prev.length ? Buffer.concat([prev, block]) : block;
      let i = buf.indexOf(MAGIC);
      while (i !== -1) {
        hits.push(off - prev.length + i);
        i = buf.indexOf(MAGIC, i + 1);
      }
      prev = buf.subarray(buf.length - 3);
    }
    return hits;
  }

  /** Read the pack directory at `base`; throws if it is not a Godot 4 pack header. */
  readDirectory(base) {
    const h = this.read(base, 40);
    if (h.toString('latin1', 0, 4) !== 'GDPC') throw new Error('no magic');
    const fmt = h.readUInt32LE(4);
    const major = h.readUInt32LE(8);
    if (major !== 4 || fmt < 2) throw new Error('not a Godot 4 pack header');
    const flags = h.readUInt32LE(20);
    if (flags & 1) throw new Error('pack directory is encrypted');
    const fileBase = Number(h.readBigUInt64LE(24));
    const dirStart = fmt >= 3 ? base + Number(h.readBigUInt64LE(32)) : base + 32 + 64;
    if (dirStart + 4 > this.size) throw new Error('bad directory offset');
    const count = this.read(dirStart, 4).readUInt32LE(0);
    if (!(count > 0 && count < 1_000_000)) throw new Error('implausible file count');
    const rel = Boolean(flags & 2);
    const out = new Map();
    // Read the directory in one go (entries are path + 40 bytes; paths are short).
    const d = this.read(dirStart + 4, Math.min(this.size - dirStart - 4, count * 512 + 4096));
    let p = 0;
    for (let i = 0; i < count; i++) {
      const n = d.readUInt32LE(p); p += 4;
      if (n > 4096) throw new Error('bad path length');
      const name = d.toString('utf8', p, p + n).replace(/\0+$/, '').replace(/^res:\/\//, ''); p += n;
      const off = Number(d.readBigUInt64LE(p));
      const size = Number(d.readBigUInt64LE(p + 8));
      p += 16 + 16 + 4;                                  // offset, size, md5, flags
      out.set(name, [(rel ? base + fileBase : fileBase) + off, size]);
    }
    return out;
  }

  /** Find the pack holding the game data. */
  open() {
    for (const base of this.findMagic().reverse()) {
      try {
        const dir = this.readDirectory(base);
        if (dir.has(WANTED[0])) { this.dir = dir; return this; }
      } catch { /* not a pack header */ }
    }
    throw new Error(`Could not find ${WANTED[0]} inside ${this.file}`);
  }
}

export function exePath(gameDir) {
  let st;
  try { st = fs.statSync(gameDir); } catch { throw new Error(`Game folder not found: ${gameDir}`); }
  const exe = st.isDirectory() ? path.join(gameDir, 'Melvor2.exe') : gameDir;
  if (!fs.existsSync(exe)) throw new Error(`Melvor2.exe not found in ${gameDir}`);
  return exe;
}

// ----------------------------------------------------------------- textures
/** The res:// path of the imported resource from a .import file's text, or null. */
export function importTarget(text) {
  const m = /^path(?:\.[a-z0-9_]+)?="res:\/\/([^"]+\.ctex)"/m.exec(text);
  return m ? m[1] : null;
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** Encode raw 8-bit pixels (channels 1..4) as PNG. */
export function encodePng(width, height, channels, pixels) {
  const colorType = { 1: 0, 2: 4, 3: 2, 4: 6 }[channels];
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

// Godot Image formats stored uncompressed: L8, LA8, R8, RG8, RGB8, RGBA8 -> channel count.
const RAW_FORMATS = { 0: 1, 1: 2, 2: 1, 3: 2, 4: 3, 5: 4 };

/** Decode a Godot 4 CompressedTexture2D (.ctex): {ext: 'webp'|'png', data} or {skip: reason}. */
export function decodeCtex(b) {
  if (b.length < 56 || b.toString('latin1', 0, 4) !== 'GST2') return { skip: 'not a GST2 texture' };
  // header: magic, version, width, height, flags, mipmap limit, 3 reserved; then the image:
  // data format (0 image, 1 PNG, 2 WebP, 3 Basis), u16 width, u16 height, mipmaps, image format, data
  const dataFormat = b.readUInt32LE(36);
  const w = b.readUInt16LE(40);
  const h = b.readUInt16LE(42);
  const imgFormat = b.readUInt32LE(48);
  if (dataFormat === 1 || dataFormat === 2) {
    const size = b.readUInt32LE(52);
    const data = b.subarray(56, 56 + size);
    if (data.length !== size) return { skip: 'truncated' };
    const isPng = data[0] === 0x89 && data.toString('latin1', 1, 4) === 'PNG';
    const isWebp = data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP';
    if (isPng) return { ext: 'png', data };
    if (isWebp) return { ext: 'webp', data };
    return { skip: 'unknown embedded image' };
  }
  if (dataFormat === 0 && imgFormat in RAW_FORMATS) {
    const ch = RAW_FORMATS[imgFormat];
    const px = b.subarray(52, 52 + w * h * ch);
    if (px.length !== w * h * ch) return { skip: 'truncated' };
    return { ext: 'png', data: encodePng(w, h, ch, px) };
  }
  return { skip: dataFormat === 3 ? 'basis' : 'vram' };
}

// ----------------------------------------------------------------- icon list
/** [[resPath, kind]] for every icon-like image referenced by the game data, priority kinds first. */
export function iconReferences(data) {
  const seen = new Map();   // resPath -> rank
  const visit = (o, kind, rank) => {
    if (Array.isArray(o)) { for (const x of o) visit(x, kind, rank); return; }
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string') {
        if (ICON_KEYS.has(k) && IMAGE_RE.test(v)) {
          const prev = seen.get(v);
          if (prev === undefined || rank < prev[0]) seen.set(v, [rank, kind]);
        }
      } else visit(v, kind, rank);
    }
  };
  for (const [kind, objs] of Object.entries(data.Objects || {})) {
    const i = ICON_PRIORITY.indexOf(kind);
    visit(objs, kind, i < 0 ? ICON_PRIORITY.length : i);
  }
  visit(data.EntityConfig || {}, 'EntityConfig', ICON_PRIORITY.length + 1);
  return [...seen.entries()].sort((a, b) => a[1][0] - b[1][0]).map(([p, [, kind]]) => [p, kind]);
}

function baseName(resPath) {
  return resPath.split('/').pop().replace(/\.[^.]+$/, '');
}

/** Extract icons: returns {icons, skipped, missing, index, paths}. */
function extractIcons(pack, data, iconsDir) {
  fs.mkdirSync(iconsDir, { recursive: true });
  const index = {};      // IconName -> file
  const paths = {};      // res path -> file
  let skipped = 0;
  let missing = 0;
  const cache = new Map();   // res path -> file (or null)

  const extractOne = (resPath, name) => {
    if (cache.has(resPath)) return cache.get(resPath);
    const rel = resPath.replace(/^res:\/\//, '');
    let file = null;
    const imp = pack.file_(rel + '.import');
    const target = imp ? importTarget(imp.toString('utf8')) : null;
    if (!target || !pack.dir.has(target)) {
      missing++;
    } else {
      const res = decodeCtex(pack.file_(target));
      if (res.skip) skipped++;
      else {
        file = `${name}.${res.ext}`;
        fs.writeFileSync(path.join(iconsDir, file), res.data);
      }
    }
    cache.set(resPath, file);
    return file;
  };

  const claim = (resPath) => {
    let name = baseName(resPath);
    if (index[name] && paths[resPath] === undefined) {
      // Name taken by a different image: prefix the parent folder (Assets/Skills/Mining/Stone.png -> Mining_Stone).
      const parts = resPath.replace(/^res:\/\//, '').split('/');
      name = `${parts[parts.length - 2] || 'x'}_${name}`;
    }
    const file = extractOne(resPath, name);
    if (file) {
      paths[resPath] = file;
      if (!index[name]) index[name] = file;
    }
    return file;
  };

  for (const [resPath] of iconReferences(data)) claim(resPath);

  // Skill icons by skill id (Assets/Icons/<Skill>.png; Defence only ships as Defence_64).
  for (const skill of [...SKILLS, ...COMBAT_SKILLS]) {
    if (index[skill]) continue;
    for (const cand of [`Assets/Icons/${skill}.png`, `Assets/Icons/${skill}_64.png`, `Assets/${skill}_32.png`]) {
      if (!pack.dir.has(cand + '.import')) continue;
      const file = claim('res://' + cand);
      if (file) { index[skill] = file; break; }
    }
  }
  // Other UI icons from Assets/Icons (Bank, Shop, Completion, Mastery, ...), if not taken.
  for (const name of pack.dir.keys()) {
    const m = /^(Assets\/Icons\/[^/]+\.(png|svg))\.import$/.exec(name);
    if (m && !index[baseName(m[1])]) claim('res://' + m[1]);
  }

  fs.writeFileSync(path.join(iconsDir, 'index.json'), JSON.stringify(index, null, 0), 'utf8');
  fs.writeFileSync(path.join(iconsDir, 'paths.json'), JSON.stringify(paths, null, 0), 'utf8');
  return { icons: new Set(Object.values(paths)).size, skipped, missing, index, paths };
}

/** application/config/version from project.binary, or null. */
function gameVersion(pack) {
  try {
    const b = pack.file_('project.binary');
    if (!b) return null;
    const key = Buffer.from('application/config/version');
    const i = b.indexOf(key);
    if (i < 0) return null;
    let p = i + key.length;
    p += 4;                                   // value length
    const type = b.readUInt32LE(p) & 0xffff; p += 4;
    if (type !== 4) return null;              // Variant::STRING
    const n = b.readUInt32LE(p); p += 4;
    return b.toString('utf8', p, p + n);
  } catch { return null; }
}

/** Extract MelvorBase.json, en_GB.po and icons into outDir. Returns {files, icons, skipped, missing, game_version}. */
export async function extractAll(gameDir = DEFAULT_GAME_DIR, outDir = GAMEDATA_DIR) {
  const exe = exePath(gameDir);
  fs.mkdirSync(outDir, { recursive: true });
  const pack = new Pack(exe).open();
  try {
    const files = [];
    for (const name of WANTED) {
      const b = pack.file_(name);
      if (!b) continue;
      const target = path.join(outDir, path.basename(name));
      fs.writeFileSync(target, b);
      files.push(target);
    }
    const data = JSON.parse(fs.readFileSync(path.join(outDir, 'MelvorBase.json'), 'utf8'));
    const res = extractIcons(pack, data, path.join(outDir, 'icons'));
    return { files, icons: res.icons, skipped: res.skipped, missing: res.missing, game_version: gameVersion(pack) };
  } finally {
    pack.close();
  }
}

// ------------------------------------------------------------------- CLI
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [gameDir = DEFAULT_GAME_DIR, outDir = GAMEDATA_DIR] = process.argv.slice(2);
  const t0 = Date.now();
  extractAll(gameDir, outDir).then((r) => {
    for (const f of r.files) console.log(`wrote ${f}`);
    console.log(`icons: ${r.icons} written, ${r.skipped} skipped (VRAM-compressed), ${r.missing} not in the pack`);
    if (r.game_version) console.log(`game version ${r.game_version}`);
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
