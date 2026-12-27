import { describe, expect, it } from "vitest";
import {
  QR_ALPHANUMERIC, encodeQr, qrAlignmentPositions, qrBlockLayout, qrCodewords, qrDataCodewords, qrFormatBits, qrPenalty, qrSelectMode,
  qrTotalCodewords, qrVersionBits, type QrEcc, type QrMode, type QrSymbol,
} from "../src/overlay/qr.js";

// ---------------------------------------------------------------- reference data (ISO/IEC 18004), kept apart from the encoder

/** Table 7: data codewords per version (index 1–40) at L, M, Q, H. */
const DATA_CODEWORDS: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 0, 0],
  [19, 16, 13, 9], [34, 28, 22, 16], [55, 44, 34, 26], [80, 64, 48, 36], [108, 86, 62, 46], [136, 108, 76, 60], [156, 124, 88, 66],
  [194, 154, 110, 86], [232, 182, 132, 100], [274, 216, 154, 122], [324, 254, 180, 140], [370, 290, 206, 158], [428, 334, 244, 180],
  [461, 365, 261, 197], [523, 415, 295, 223], [589, 453, 325, 253], [647, 507, 367, 283], [721, 563, 397, 313], [795, 627, 445, 341],
  [861, 669, 485, 385], [932, 714, 512, 406], [1006, 782, 568, 442], [1094, 860, 614, 464], [1174, 914, 664, 514], [1276, 1000, 718, 538],
  [1370, 1062, 754, 596], [1468, 1128, 808, 628], [1531, 1193, 871, 661], [1631, 1267, 911, 701], [1735, 1373, 985, 745],
  [1843, 1455, 1033, 793], [1955, 1541, 1115, 845], [2071, 1631, 1171, 901], [2191, 1725, 1231, 961], [2306, 1812, 1286, 986],
  [2434, 1914, 1354, 1054], [2566, 1992, 1426, 1096], [2702, 2102, 1502, 1142], [2812, 2216, 1582, 1222], [2956, 2334, 1666, 1276],
];

/** Total codewords per version (index 1–40). */
const TOTAL_CODEWORDS = [
  0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466, 532, 581, 655, 733, 815, 901, 991, 1085, 1156, 1258, 1364, 1474, 1588, 1706,
  1828, 1921, 2051, 2185, 2323, 2465, 2611, 2761, 2876, 3034, 3196, 3362, 3532, 3706,
];

/** Remainder bits per version. */
const remainderBits = (v: number): number => (v === 1 ? 0 : v <= 6 ? 7 : v <= 13 ? 0 : v <= 20 ? 3 : v <= 27 ? 4 : v <= 34 ? 3 : 0);

/** Annex E: alignment pattern centre coordinates. */
const ALIGNMENT: readonly (readonly number[])[] = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62],
  [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
  [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102], [6, 28, 54, 80, 106], [6, 32, 58, 84, 110], [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118], [6, 26, 50, 74, 98, 122], [6, 30, 54, 78, 102, 126], [6, 26, 52, 78, 104, 130], [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138], [6, 30, 58, 86, 114, 142], [6, 34, 62, 90, 118, 146], [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154], [6, 28, 54, 80, 106, 132, 158], [6, 32, 58, 84, 110, 136, 162], [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

const LEVELS: readonly QrEcc[] = ["l", "m", "q", "h"];
const LEVEL_INDEX: Record<QrEcc, number> = { l: 0, m: 1, q: 2, h: 3 };
const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).toUpperCase().padStart(2, "0")).join(" ");

// ---------------------------------------------------------------- an independent decoder

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}
const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);

function bchValid(value: number, dataBits: number, eccBits: number, generator: number): boolean {
  const total = dataBits + eccBits;
  let rem = value;
  for (let i = total - 1; i >= eccBits; i--) if ((rem >>> i) & 1) rem ^= generator << (i - eccBits);
  return rem === 0;
}

const MASK_FNS: ReadonlyArray<(row: number, col: number) => boolean> = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
];

interface Decoded {
  text: string;
  version: number;
  ecc: QrEcc;
  mask: number;
  mode: QrMode;
  dataModules: number;
}

/** Decodes a symbol: checks every function pattern, the format and version information, RS syndromes and padding. */
function decode(sym: QrSymbol): Decoded {
  const size = sym.size;
  const version = (size - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 40) throw new Error(`size ${size} is not a QR size`);
  const dark = (x: number, y: number): boolean => sym.modules[y * size + x] === 1;
  expect(sym.modules.length).toBe(size * size);
  const fn = new Uint8Array(size * size);
  const mark = (x: number, y: number): void => {
    fn[y * size + x] = 1;
  };

  // Finder patterns (7×7) with their separators (8×8 regions).
  for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        if (dark(ox + dx, oy + dy) !== (ring !== 2)) throw new Error(`finder at (${ox},${oy}) wrong at (${dx},${dy})`);
      }
    }
  }
  for (const [x0, y0] of [[0, 0], [size - 8, 0], [0, size - 8]] as const) {
    for (let dy = 0; dy < 8; dy++) for (let dx = 0; dx < 8; dx++) mark(x0 + dx, y0 + dy);
  }
  for (let i = 0; i < 8; i++) {
    for (const [x, y] of [[7, i], [i, 7], [size - 8, i], [size - 1 - i, 7], [7, size - 1 - i], [i, size - 8]] as const) {
      if (dark(x, y)) throw new Error(`separator module (${x},${y}) is dark`);
    }
  }
  // Timing patterns.
  for (let i = 0; i < size; i++) {
    mark(6, i);
    mark(i, 6);
  }
  for (let i = 8; i < size - 8; i++) {
    if (dark(i, 6) !== (i % 2 === 0) || dark(6, i) !== (i % 2 === 0)) throw new Error(`timing pattern wrong at ${i}`);
  }
  // Alignment patterns.
  const pos = ALIGNMENT[version]!;
  for (let a = 0; a < pos.length; a++) {
    for (let b = 0; b < pos.length; b++) {
      const last = pos.length - 1;
      if ((a === 0 && b === 0) || (a === 0 && b === last) || (a === last && b === 0)) continue;
      const cx = pos[a]!;
      const cy = pos[b]!;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          mark(cx + dx, cy + dy);
          if (dark(cx + dx, cy + dy) !== (Math.max(Math.abs(dx), Math.abs(dy)) !== 1)) throw new Error(`alignment at (${cx},${cy}) wrong`);
        }
      }
    }
  }
  // Format areas and the dark module.
  for (let i = 0; i < 9; i++) {
    mark(8, i);
    mark(i, 8);
  }
  for (let i = 0; i < 8; i++) {
    mark(size - 1 - i, 8);
    mark(8, size - 1 - i);
  }
  if (!dark(8, size - 8)) throw new Error("dark module is light");

  // Format information: two copies, bit 0 is the last of the 15 bits.
  let f1 = 0;
  let f2 = 0;
  const bit = (x: number, y: number): number => (dark(x, y) ? 1 : 0);
  for (let i = 0; i <= 5; i++) f1 |= bit(8, i) << i;
  f1 |= bit(8, 7) << 6;
  f1 |= bit(8, 8) << 7;
  f1 |= bit(7, 8) << 8;
  for (let i = 9; i < 15; i++) f1 |= bit(14 - i, 8) << i;
  for (let i = 0; i < 8; i++) f2 |= bit(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) f2 |= bit(8, size - 15 + i) << i;
  if (f1 !== f2) throw new Error(`format copies differ: ${f1.toString(2)} vs ${f2.toString(2)}`);
  const format = f1 ^ 0x5412;
  if (!bchValid(format, 5, 10, 0x537)) throw new Error(`format information ${format.toString(2)} fails BCH(15,5)`);
  const ecc = (["m", "l", "h", "q"] as const)[format >>> 13]!;
  const mask = (format >>> 10) & 7;

  // Version information.
  if (version >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      v1 |= bit(a, b) << i;
      v2 |= bit(b, a) << i;
      mark(a, b);
      mark(b, a);
    }
    if (v1 !== v2) throw new Error("version copies differ");
    if (!bchValid(v1, 6, 12, 0x1f25)) throw new Error(`version information ${v1.toString(2)} fails BCH(18,6)`);
    if (v1 >>> 12 !== version) throw new Error(`version information says ${v1 >>> 12}, size says ${version}`);
  }

  // Data modules in zig-zag order, unmasked.
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = upward ? size - 1 - vert : vert;
        if (fn[y * size + x]) continue;
        bits.push((dark(x, y) ? 1 : 0) ^ (MASK_FNS[mask]!(y, x) ? 1 : 0));
      }
    }
  }
  const total = TOTAL_CODEWORDS[version]!;
  if (bits.length !== total * 8 + remainderBits(version)) throw new Error(`v${version}: ${bits.length} data modules, ${total * 8 + remainderBits(version)} expected`);
  for (let i = total * 8; i < bits.length; i++) if (bits[i] !== 0) throw new Error("a remainder bit is dark after unmasking");
  const codewords = new Uint8Array(total);
  for (let i = 0; i < total * 8; i++) codewords[i >>> 3]! |= bits[i]! << (7 - (i & 7));

  // De-interleave and check the Reed-Solomon syndromes of every block.
  const { blocks: nb, ecPerBlock } = qrBlockLayout(version, ecc);
  const dataTotal = DATA_CODEWORDS[version]![LEVEL_INDEX[ecc]]!;
  if (total - nb * ecPerBlock !== dataTotal) throw new Error("block table disagrees with Table 7");
  const shortCount = nb - (total % nb);
  const shortData = Math.floor(total / nb) - ecPerBlock;
  const blocks: number[][] = [];
  for (let b = 0; b < nb; b++) blocks.push([]);
  let k = 0;
  for (let i = 0; i <= shortData; i++) for (let b = 0; b < nb; b++) if (i < shortData || b >= shortCount) blocks[b]!.push(codewords[k++]!);
  for (let i = 0; i < ecPerBlock; i++) for (let b = 0; b < nb; b++) blocks[b]!.push(codewords[k++]!);
  if (k !== total) throw new Error("de-interleaving consumed the wrong number of codewords");
  const data: number[] = [];
  blocks.forEach((block, b) => {
    for (let r = 0; r < ecPerBlock; r++) {
      let s = 0;
      for (const c of block) s = gfMul(s, EXP[r]!) ^ c;
      if (s !== 0) throw new Error(`block ${b}: syndrome ${r} is ${s}`);
    }
    data.push(...block.slice(0, block.length - ecPerBlock));
  });
  if (data.length !== dataTotal) throw new Error("data codeword count mismatch");

  // Bit stream: one segment, terminator, padding.
  const stream: number[] = [];
  for (const c of data) for (let i = 7; i >= 0; i--) stream.push((c >>> i) & 1);
  let p = 0;
  const read = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | stream[p++]!;
    return v;
  };
  const modeBits = read(4);
  const mode: QrMode = modeBits === 1 ? "numeric" : modeBits === 2 ? "alphanumeric" : modeBits === 4 ? "byte" : (() => {
    throw new Error(`unexpected mode indicator ${modeBits}`);
  })();
  const cls = version <= 9 ? 0 : version <= 26 ? 1 : 2;
  const count = read(mode === "numeric" ? [10, 12, 14][cls]! : mode === "alphanumeric" ? [9, 11, 13][cls]! : [8, 16, 16][cls]!);
  let text = "";
  if (mode === "numeric") {
    for (let left = count; left > 0; left -= 3) {
      const n = Math.min(3, left);
      text += String(read(n * 3 + 1)).padStart(n, "0");
    }
  } else if (mode === "alphanumeric") {
    let left = count;
    for (; left >= 2; left -= 2) {
      const v = read(11);
      text += QR_ALPHANUMERIC[Math.floor(v / 45)]! + QR_ALPHANUMERIC[v % 45]!;
    }
    if (left === 1) text += QR_ALPHANUMERIC[read(6)]!;
  } else {
    const bytes = new Uint8Array(count);
    for (let i = 0; i < count; i++) bytes[i] = read(8);
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  // Terminator (up to 4 zero bits) and zero bits to the byte boundary, then 0xEC/0x11 pad codewords.
  const capacity = dataTotal * 8;
  const term = Math.min(4, capacity - p);
  for (let i = 0; i < term; i++) if (read(1) !== 0) throw new Error("terminator bit is 1");
  while (p % 8 !== 0) if (read(1) !== 0) throw new Error("bit padding is 1");
  for (let pad = 0xec; p < capacity; pad = pad === 0xec ? 0x11 : 0xec) {
    const v = read(8);
    if (v !== pad) throw new Error(`pad codeword ${v.toString(16)} instead of ${pad.toString(16)}`);
  }
  return { text, version, ecc, mask, mode, dataModules: bits.length };
}

/** A deterministic string of `n` UTF-8 bytes (ASCII, two-, three- and four-byte characters). */
function byteString(n: number, seed: number): string {
  const pieces = ["a", "Z", "7", "/", "é", "ß", "€", "世", "😀", "~", " "];
  let s = "";
  let bytes = 0;
  let x = seed >>> 0;
  while (bytes < n) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    let piece = pieces[(x >>> 16) % pieces.length]!;
    let len = new TextEncoder().encode(piece).length;
    if (bytes + len > n) {
      piece = "q";
      len = 1;
    }
    s += piece;
    bytes += len;
  }
  return s;
}

/** Largest byte-mode payload of a version and level. */
function maxBytes(version: number, ecc: QrEcc): number {
  const countBits = version <= 9 ? 8 : 16;
  return Math.floor((qrDataCodewords(version, ecc) * 8 - 4 - countBits) / 8);
}

// ---------------------------------------------------------------- tests

describe("QR tables (ISO/IEC 18004)", () => {
  it("total and data codewords match Table 7 for every version and level", () => {
    for (let v = 1; v <= 40; v++) {
      expect(qrTotalCodewords(v)).toBe(TOTAL_CODEWORDS[v]);
      for (const e of LEVELS) expect(qrDataCodewords(v, e)).toBe(DATA_CODEWORDS[v]![LEVEL_INDEX[e]]);
    }
  });

  it("alignment positions match Annex E", () => {
    for (let v = 1; v <= 40; v++) expect(qrAlignmentPositions(v)).toEqual(ALIGNMENT[v]);
  });

  it("format information bits match the standard's table", () => {
    const bits = (e: QrEcc, m: number): string => qrFormatBits(e, m).toString(2).padStart(15, "0");
    const table: Record<QrEcc, string[]> = {
      l: ["111011111000100", "111001011110011", "111110110101010", "111100010011101", "110011000101111", "110001100011000", "110110001000001", "110100101110110"],
      m: ["101010000010010", "101000100100101", "101111001111100", "101101101001011", "100010111111001", "100000011001110", "100111110010111", "100101010100000"],
      q: ["011010101011111", "011000001101000", "011111100110001", "011101000000110", "010010010110100", "010000110000011", "010111011011010", "010101111101101"],
      h: ["001011010001001", "001001110111110", "001110011100111", "001100111010000", "000011101100010", "000001001010101", "000110100001100", "000100000111011"],
    };
    for (const e of LEVELS) for (let m = 0; m < 8; m++) expect(bits(e, m), `${e}/${m}`).toBe(table[e][m]);
    for (const e of LEVELS) for (let m = 0; m < 8; m++) expect(bchValid(qrFormatBits(e, m) ^ 0x5412, 5, 10, 0x537)).toBe(true);
  });

  it("version information bits match the standard's table", () => {
    const bits = (v: number): string => qrVersionBits(v).toString(2).padStart(18, "0");
    expect(bits(7)).toBe("000111110010010100");
    expect(bits(8)).toBe("001000010110111100");
    expect(bits(40)).toBe("101000110001101001");
    for (let v = 7; v <= 40; v++) expect(bchValid(qrVersionBits(v), 6, 12, 0x1f25)).toBe(true);
  });
});

describe("QR codewords", () => {
  it("HELLO WORLD at 1-Q and 1-M: data and error-correction codewords", () => {
    // Data codewords 32 91 11 120 209 114 220 77 67 64 236 17 236 (decimal) = 20 5B 0B … (hex) at 1-Q.
    const q = qrCodewords("HELLO WORLD", "q", 1)!;
    expect(q.mode).toBe("alphanumeric");
    expect(hex(q.data)).toBe("20 5B 0B 78 D1 72 DC 4D 43 40 EC 11 EC");
    expect(q.ec.length).toBe(13);
    expect(q.blocks.length).toBe(1);
    expect(hex(q.interleaved)).toBe(`${hex(q.data)} ${hex(q.ec)}`);
    // The same message at 1-M: three more pad codewords and the ten EC codewords 196 35 39 119 235 215 231 226 93 23.
    const m = qrCodewords("HELLO WORLD", "m", 1)!;
    expect(hex(m.data)).toBe("20 5B 0B 78 D1 72 DC 4D 43 40 EC 11 EC 11 EC 11");
    expect(hex(m.ec)).toBe("C4 23 27 77 EB D7 E7 E2 5D 17");
    // Every block of both is a Reed-Solomon codeword (zero syndromes with the test's own GF(256) tables).
    for (const cw of [q, m]) {
      for (const b of cw.blocks) {
        const all = [...b.data, ...b.ec];
        for (let r = 0; r < b.ec.length; r++) {
          let s = 0;
          for (const c of all) s = gfMul(s, EXP[r]!) ^ c;
          expect(s).toBe(0);
        }
      }
    }
  });

  it("splits into short and long blocks and interleaves (5-Q: 2 × 15 + 2 × 16 data codewords)", () => {
    const cw = qrCodewords("0123456789".repeat(10), "q", 5)!;
    expect(cw.blocks.map((b) => b.data.length)).toEqual([15, 15, 16, 16]);
    expect(cw.blocks.every((b) => b.ec.length === 18)).toBe(true);
    expect(cw.interleaved.length).toBe(134);
    expect(cw.interleaved[0]).toBe(cw.blocks[0]!.data[0]);
    expect(cw.interleaved[1]).toBe(cw.blocks[1]!.data[0]);
    expect(cw.interleaved[60]).toBe(cw.blocks[2]!.data[15]);
    expect(cw.interleaved[61]).toBe(cw.blocks[3]!.data[15]);
    expect(cw.interleaved[62]).toBe(cw.blocks[0]!.ec[0]);
  });

  it("returns null when the data does not fit the version", () => {
    // 1-H holds 9 data codewords (72 bits): HELLO needs 41 bits, HELLO WORLD 74.
    expect(qrCodewords("HELLO", "h", 1)).not.toBeNull();
    expect(qrCodewords("HELLO WORLD", "h", 1)).toBeNull();
    expect(encodeQr("HELLO WORLD", "h")!.version).toBe(2);
  });
});

describe("encodeQr", () => {
  it("selects numeric, alphanumeric and byte modes", () => {
    expect(qrSelectMode("01234567")).toBe("numeric");
    expect(qrSelectMode("")).toBe("numeric");
    expect(qrSelectMode("HELLO WORLD")).toBe("alphanumeric");
    expect(qrSelectMode("HTTPS://EXAMPLE.COM/A-B")).toBe("alphanumeric");
    expect(qrSelectMode("hello")).toBe("byte");
    expect(qrSelectMode("https://example.com/?q=1")).toBe("byte");
    expect(qrSelectMode("Grüße")).toBe("byte");
    expect(encodeQr("01234567", "m")!.mode).toBe("numeric");
    expect(encodeQr("HELLO WORLD", "q")!.mode).toBe("alphanumeric");
    expect(encodeQr("https://openplayer.dev/q?s=1", "m")!.mode).toBe("byte");
  });

  it("chooses the smallest version that fits", () => {
    expect(encodeQr("01234567", "m")!.version).toBe(1);
    expect(encodeQr("HELLO WORLD", "q")!.version).toBe(1);
    expect(encodeQr("a".repeat(14), "m")!.version).toBe(1);
    expect(encodeQr("a".repeat(15), "m")!.version).toBe(2);
    expect(encodeQr("a".repeat(14), "m", { minVersion: 5 })!.version).toBe(5);
    expect(encodeQr("a".repeat(15), "m", { maxVersion: 1 })).toBeNull();
    expect(encodeQr("01234567", "m")!.size).toBe(21);
  });

  it("capacity boundaries of version 40-L", () => {
    expect(encodeQr("a".repeat(2953), "l")!.version).toBe(40);
    expect(encodeQr("a".repeat(2954), "l")).toBeNull();
    expect(encodeQr("7".repeat(7089), "l")!.version).toBe(40);
    expect(encodeQr("7".repeat(7090), "l")).toBeNull();
    expect(encodeQr("A".repeat(4296), "l")!.version).toBe(40);
    expect(encodeQr("A".repeat(4297), "l")).toBeNull();
    expect(encodeQr("a".repeat(1273), "h")!.version).toBe(40);
    expect(encodeQr("a".repeat(1274), "h")).toBeNull();
  });

  it("round-trips through an independent decoder at every version and level", () => {
    const seen = new Set<number>();
    for (const e of LEVELS) {
      for (let v = 1; v <= 40; v++) {
        const text = byteString(maxBytes(v, e), v * 31 + LEVEL_INDEX[e]);
        const sym = encodeQr(text, e)!;
        expect(sym.version, `byte payload sized for ${v}-${e}`).toBe(v);
        const d = decode(sym);
        expect(d.text).toBe(text);
        expect(d.ecc).toBe(e);
        expect(d.mask).toBe(sym.mask);
        expect(d.mode).toBe("byte");
        seen.add(v);
      }
    }
    expect(seen.size).toBe(40);
  }, 120000);

  it("round-trips numeric and alphanumeric segments of several lengths", () => {
    const digits = (n: number): string => Array.from({ length: n }, (_, i) => String((i * 7 + 3) % 10)).join("");
    const alnum = (n: number): string => Array.from({ length: n }, (_, i) => QR_ALPHANUMERIC[(i * 11 + 10) % 45]!).join("");
    for (const e of LEVELS) {
      for (const n of [1, 2, 3, 4, 5, 41, 100, 541, 1000, 3057]) {
        const s = digits(n);
        const sym = encodeQr(s, e);
        if (!sym) continue;
        const d = decode(sym);
        expect(d.mode).toBe("numeric");
        expect(d.text).toBe(s);
      }
      for (const n of [1, 2, 3, 25, 154, 777, 1852]) {
        const s = alnum(n);
        const sym = encodeQr(s, e);
        if (!sym) continue;
        const d = decode(sym);
        expect(d.mode).toBe("alphanumeric");
        expect(d.text).toBe(s);
      }
    }
    const utf = "Grüße, 世界 😀 — ${session.id}";
    expect(decode(encodeQr(utf, "h")!).text).toBe(utf);
    expect(decode(encodeQr("", "l")!).text).toBe("");
  });

  it("is deterministic and picks the mask with the lowest penalty (ties to the lowest number)", () => {
    const a = encodeQr("https://openplayer.dev/session/ABCDEF", "m")!;
    const b = encodeQr("https://openplayer.dev/session/ABCDEF", "m")!;
    expect([...a.modules]).toEqual([...b.modules]);
    expect(a.mask).toBe(b.mask);
    const penalties = Array.from({ length: 8 }, (_, m) => {
      const s = encodeQr("https://openplayer.dev/session/ABCDEF", "m", { mask: m })!;
      expect(s.mask).toBe(m);
      expect(decode(s).mask).toBe(m);
      return qrPenalty(s.modules, s.size);
    });
    const best = Math.min(...penalties);
    expect(a.mask).toBe(penalties.indexOf(best));
    expect(qrPenalty(a.modules, a.size)).toBe(best);
  });

  it("forced masks change the modules, not the decoded data", () => {
    const masks = new Set<string>();
    for (let m = 0; m < 8; m++) {
      const s = encodeQr("HELLO WORLD", "q", { mask: m })!;
      masks.add(s.modules.join(""));
      expect(decode(s).text).toBe("HELLO WORLD");
    }
    expect(masks.size).toBe(8);
  });

  it("get() reads the matrix and treats the quiet zone as light", () => {
    const s = encodeQr("HELLO WORLD", "q")!;
    expect(s.get(0, 0)).toBe(true);
    expect(s.get(7, 0)).toBe(false);
    expect(s.get(-1, 0)).toBe(false);
    expect(s.get(s.size, 0)).toBe(false);
    expect(s.get(8, s.size - 8)).toBe(true);
  });

  it("rejects invalid options", () => {
    expect(() => encodeQr("x", "z" as QrEcc)).toThrow(RangeError);
    expect(() => encodeQr("x", "m", { mask: 8 })).toThrow(RangeError);
    expect(() => encodeQr("x", "m", { minVersion: 0 })).toThrow(RangeError);
    expect(() => encodeQr("x", "m", { minVersion: 10, maxVersion: 9 })).toThrow(RangeError);
  });
});
