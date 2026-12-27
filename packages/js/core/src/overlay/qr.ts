/**
 * QR Code encoder (ISO/IEC 18004, model 2, versions 1–40) for `qr` overlays (§S7.10: "QR: generated locally
 * (ISO/IEC 18004, ECC L/M/Q/H, quiet zone ≥ 2 modules)"). Platform-neutral, no dependencies: it returns the module
 * matrix; renderers draw it with the overlay's quiet zone and colours.
 *
 * Normative choices (proposed spec text, WEB-3), so every platform draws the same symbol for the same data:
 *  - One segment. Mode: numeric when every character is 0–9 (the empty string counts as numeric); alphanumeric when
 *    every character is one of the 45 characters 0–9, A–Z, space, $ % * + - . / :; otherwise byte mode with the
 *    UTF-8 bytes of the string (lone surrogates become U+FFFD) and no ECI designator.
 *  - Version: the smallest version in [minVersion, maxVersion] (default 1–40) whose data capacity at the requested
 *    error-correction level holds the segment; the level is never raised. Data that fits no version → null (the
 *    overlay is rejected with 6004, §S7.4).
 *  - Bit stream: mode indicator (numeric 0001, alphanumeric 0010, byte 0100), character count (numeric 10/12/14,
 *    alphanumeric 9/11/13, byte 8/16/16 bits for versions 1–9/10–26/27–40), data (numeric: 10 bits per 3 digits, 7
 *    for 2, 4 for 1; alphanumeric: 11 bits per pair as 45·a + b, 6 for a last single character; byte: 8 bits each);
 *    a terminator of up to four 0 bits; 0 bits to the next byte boundary; pad codewords 0xEC, 0x11 alternately up to
 *    the capacity.
 *  - Error correction: Reed-Solomon over GF(256) with the primitive polynomial x⁸ + x⁴ + x³ + x² + 1 (0x11D), the
 *    generator polynomial with roots α⁰ … α^(n−1) (α = 2), n EC codewords per block. Blocks and their sizes follow the
 *    standard's table: the data codewords are split in order into the blocks, short blocks first (long blocks carry
 *    one more data codeword); the final sequence interleaves the data codewords of all blocks column by column, then
 *    the EC codewords likewise; remainder bits are 0 (light before masking).
 *  - Placement: finder patterns with separators, timing patterns on row and column 6, alignment patterns at the
 *    standard positions (except where they would overlap a finder), the dark module at (x 8, y 4·V + 9), format
 *    information in both copies, version information (BCH(18,6), generator 0x1F25) in both copies for versions ≥ 7;
 *    data bits in the standard two-column zig-zag from the bottom-right, skipping column 6 and every function module.
 *  - Mask: the pattern 0–7 whose masked symbol, including that mask's format information, has the lowest penalty
 *    score; ties go to the lowest mask number; `opts.mask` forces a pattern. Penalty (the standard's rules N1–N4):
 *    every run of ≥ 5 same-coloured modules in a row or column scores 3 + (run − 5); every 2×2 block of one colour
 *    scores 3; every 1:1:3:1:1 dark:light:dark:light:dark pattern with a light run of at least 4 module widths on
 *    one side and at least 1 on the other scores 40, the area outside the symbol counting as light; the dark
 *    proportion scores 10·k for the smallest k ≥ 0 with 50 − 5(k + 1) < 100·dark/total < 50 + 5(k + 1).
 *  - Format information: the 2 level bits (L 01, M 00, Q 11, H 10) and the 3 mask bits, extended with BCH(15,5)
 *    (generator 0x537) and XORed with 0x5412.
 *
 * Coordinates: x is the column, y the row, (0, 0) the top-left module; `modules` is row-major, 1 = dark.
 */
import { utf8Encode } from "../util/encoding.js";

export type QrEcc = "l" | "m" | "q" | "h";
export type QrMode = "numeric" | "alphanumeric" | "byte";

export interface QrSymbol {
  /** 1..40. */
  version: number;
  ecc: QrEcc;
  mode: QrMode;
  /** 0..7. */
  mask: number;
  /** 17 + 4 × version modules per side (no quiet zone). */
  size: number;
  /** Row-major, size × size, 1 = dark. */
  modules: Uint8Array;
  /** True for a dark module; coordinates outside the symbol (the quiet zone) are light. */
  get(x: number, y: number): boolean;
}

/** The codewords of one symbol before placement (exported for tests and tools). */
export interface QrCodewords {
  mode: QrMode;
  version: number;
  ecc: QrEcc;
  /** Data codewords, terminator and padding included (the data capacity of the version and level). */
  data: Uint8Array;
  /** Per block, in block order (short blocks first): its data codewords and its EC codewords. */
  blocks: Array<{ data: Uint8Array; ec: Uint8Array }>;
  /** EC codewords of every block, concatenated in block order. */
  ec: Uint8Array;
  /** Final interleaved sequence placed in the symbol. */
  interleaved: Uint8Array;
}

export const QR_ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const ECC_LEVELS: readonly QrEcc[] = ["l", "m", "q", "h"];
const ECC_ORDINAL: Readonly<Record<QrEcc, number>> = { l: 0, m: 1, q: 2, h: 3 };
/** Level bits of the format information (ISO/IEC 18004 Table 12). */
const ECC_FORMAT_BITS: Readonly<Record<QrEcc, number>> = { l: 1, m: 0, q: 3, h: 2 };

/** EC codewords per block, by level (L, M, Q, H) then version (index 0 unused). */
const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
];

/** Number of error-correction blocks, by level (L, M, Q, H) then version (index 0 unused). */
const NUM_ERROR_CORRECTION_BLOCKS: readonly (readonly number[])[] = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
];

const MODE_INDICATOR: Readonly<Record<QrMode, number>> = { numeric: 0b0001, alphanumeric: 0b0010, byte: 0b0100 };

function checkVersion(version: number): void {
  if (!Number.isInteger(version) || version < 1 || version > 40) throw new RangeError(`QR version must be an integer 1–40, got ${String(version)}`);
}

function checkEcc(ecc: QrEcc): void {
  if (!ECC_LEVELS.includes(ecc)) throw new RangeError(`QR error-correction level must be l, m, q or h, got ${String(ecc)}`);
}

/** Modules available for data and EC codewords (remainder bits included) in a version. */
export function qrRawDataModules(version: number): number {
  checkVersion(version);
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

/** Total codewords (data + EC) of a version. */
export function qrTotalCodewords(version: number): number {
  return Math.floor(qrRawDataModules(version) / 8);
}

/** Data codewords of a version at a level (its capacity before terminator and padding). */
export function qrDataCodewords(version: number, ecc: QrEcc): number {
  checkEcc(ecc);
  const o = ECC_ORDINAL[ecc];
  return qrTotalCodewords(version) - ECC_CODEWORDS_PER_BLOCK[o]![version]! * NUM_ERROR_CORRECTION_BLOCKS[o]![version]!;
}

/** Block structure of a version and level: number of blocks and EC codewords per block. */
export function qrBlockLayout(version: number, ecc: QrEcc): { blocks: number; ecPerBlock: number } {
  checkVersion(version);
  checkEcc(ecc);
  const o = ECC_ORDINAL[ecc];
  return { blocks: NUM_ERROR_CORRECTION_BLOCKS[o]![version]!, ecPerBlock: ECC_CODEWORDS_PER_BLOCK[o]![version]! };
}

/** Centre coordinates (both axes) of the alignment patterns of a version, ascending; [] for version 1. */
export function qrAlignmentPositions(version: number): number[] {
  checkVersion(version);
  if (version === 1) return [];
  const numAlign = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + numAlign * 3 + 5) / (numAlign * 4 - 4)) * 2;
  const size = version * 4 + 17;
  const result = [6];
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
  return result;
}

/** The 15 format-information bits (after the 0x5412 mask) for a level and mask pattern; bit 14 is the first. */
export function qrFormatBits(ecc: QrEcc, mask: number): number {
  checkEcc(ecc);
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new RangeError(`QR mask must be 0–7, got ${String(mask)}`);
  const data = (ECC_FORMAT_BITS[ecc] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
}

/** The 18 version-information bits of a version ≥ 7; bit 17 is the first. */
export function qrVersionBits(version: number): number {
  checkVersion(version);
  if (version < 7) throw new RangeError("version information exists only for versions 7–40");
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | (rem & 0xfff);
}

/** Mode chosen for a string (see the header). */
export function qrSelectMode(data: string): QrMode {
  if (/^[0-9]*$/.test(data)) return "numeric";
  for (const c of data) if (!QR_ALPHANUMERIC.includes(c)) return "byte";
  return "alphanumeric";
}

// ---------------------------------------------------------------- bit stream

class BitBuffer {
  readonly bits: number[] = [];
  append(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }
}

interface Segment {
  mode: QrMode;
  /** Characters (numeric, alphanumeric) or bytes (byte). */
  count: number;
  /** Data bits after the character count. */
  bits: number[];
}

function makeSegment(data: string): Segment {
  const mode = qrSelectMode(data);
  const bb = new BitBuffer();
  if (mode === "numeric") {
    for (let i = 0; i < data.length; i += 3) {
      const group = data.slice(i, i + 3);
      bb.append(Number(group), group.length * 3 + 1);
    }
    return { mode, count: data.length, bits: bb.bits };
  }
  if (mode === "alphanumeric") {
    let i = 0;
    for (; i + 1 < data.length; i += 2) bb.append(QR_ALPHANUMERIC.indexOf(data[i]!) * 45 + QR_ALPHANUMERIC.indexOf(data[i + 1]!), 11);
    if (i < data.length) bb.append(QR_ALPHANUMERIC.indexOf(data[i]!), 6);
    return { mode, count: data.length, bits: bb.bits };
  }
  const bytes = utf8Encode(data);
  for (const b of bytes) bb.append(b, 8);
  return { mode, count: bytes.length, bits: bb.bits };
}

function countBits(mode: QrMode, version: number): number {
  const i = version <= 9 ? 0 : version <= 26 ? 1 : 2;
  const table = mode === "numeric" ? [10, 12, 14] : mode === "alphanumeric" ? [9, 11, 13] : [8, 16, 16];
  return table[i]!;
}

/** Bits the segment needs in a version, or Infinity when its count does not fit the count field. */
function segmentBits(seg: Segment, version: number): number {
  const cb = countBits(seg.mode, version);
  if (seg.count >= 2 ** cb) return Infinity;
  return 4 + cb + seg.bits.length;
}

// ---------------------------------------------------------------- Reed-Solomon over GF(256), 0x11D

function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

/** Generator polynomial (x − α⁰)(x − α¹)…(x − α^(degree−1)) without its leading 1, highest power first. */
function rsDivisor(degree: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < degree - 1; i++) result.push(0);
  result.push(1);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j]!, root);
      if (j + 1 < result.length) result[j]! ^= result[j + 1]!;
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function rsRemainder(data: Uint8Array, divisor: readonly number[]): Uint8Array {
  const result = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    for (let i = 0; i < divisor.length; i++) result[i]! ^= gfMultiply(divisor[i]!, factor);
  }
  return Uint8Array.from(result);
}

// ---------------------------------------------------------------- codewords

function buildCodewords(seg: Segment, version: number, ecc: QrEcc): QrCodewords | null {
  const capacityBits = qrDataCodewords(version, ecc) * 8;
  const needed = segmentBits(seg, version);
  if (needed > capacityBits) return null;
  const bb = new BitBuffer();
  bb.append(MODE_INDICATOR[seg.mode], 4);
  bb.append(seg.count, countBits(seg.mode, version));
  bb.bits.push(...seg.bits);
  bb.append(0, Math.min(4, capacityBits - bb.bits.length));
  bb.append(0, (8 - (bb.bits.length % 8)) % 8);
  for (let pad = 0xec; bb.bits.length < capacityBits; pad ^= 0xec ^ 0x11) bb.append(pad, 8);
  const data = new Uint8Array(capacityBits / 8);
  for (let i = 0; i < bb.bits.length; i++) data[i >>> 3]! |= bb.bits[i]! << (7 - (i & 7));

  const { blocks: numBlocks, ecPerBlock } = qrBlockLayout(version, ecc);
  const rawCodewords = qrTotalCodewords(version);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);
  const divisor = rsDivisor(ecPerBlock);
  const blocks: Array<{ data: Uint8Array; ec: Uint8Array }> = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const len = shortBlockLen - ecPerBlock + (i < numShortBlocks ? 0 : 1);
    const dat = data.slice(k, k + len);
    k += len;
    blocks.push({ data: dat, ec: rsRemainder(dat, divisor) });
  }
  const interleaved: number[] = [];
  const maxData = shortBlockLen - ecPerBlock + 1;
  for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.data.length) interleaved.push(b.data[i]!);
  for (let i = 0; i < ecPerBlock; i++) for (const b of blocks) interleaved.push(b.ec[i]!);
  const ec = new Uint8Array(numBlocks * ecPerBlock);
  blocks.forEach((b, i) => ec.set(b.ec, i * ecPerBlock));
  return { mode: seg.mode, version, ecc, data, blocks, ec, interleaved: Uint8Array.from(interleaved) };
}

/**
 * The codewords `data` would have in `version` at level `ecc` (mode selection, bit stream, blocks, EC, interleaving),
 * or null when it does not fit that version.
 */
export function qrCodewords(data: string, ecc: QrEcc, version: number): QrCodewords | null {
  checkVersion(version);
  checkEcc(ecc);
  return buildCodewords(makeSegment(data), version, ecc);
}

// ---------------------------------------------------------------- placement

const MASKS: ReadonlyArray<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

class Matrix {
  readonly modules: Uint8Array;
  readonly isFunction: Uint8Array;
  constructor(readonly size: number) {
    this.modules = new Uint8Array(size * size);
    this.isFunction = new Uint8Array(size * size);
  }
  setFunction(x: number, y: number, dark: boolean): void {
    const i = y * this.size + x;
    this.modules[i] = dark ? 1 : 0;
    this.isFunction[i] = 1;
  }
}

function drawFinder(m: Matrix, cx: number, cy: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || x >= m.size || y < 0 || y >= m.size) continue;
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      m.setFunction(x, y, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignment(m: Matrix, cx: number, cy: number): void {
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) m.setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
}

function drawFormat(m: Matrix, ecc: QrEcc, mask: number): void {
  const bits = qrFormatBits(ecc, mask);
  const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
  const s = m.size;
  for (let i = 0; i <= 5; i++) m.setFunction(8, i, bit(i));
  m.setFunction(8, 7, bit(6));
  m.setFunction(8, 8, bit(7));
  m.setFunction(7, 8, bit(8));
  for (let i = 9; i < 15; i++) m.setFunction(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) m.setFunction(s - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) m.setFunction(8, s - 15 + i, bit(i));
  m.setFunction(8, s - 8, true); // the dark module
}

function drawVersion(m: Matrix, version: number): void {
  if (version < 7) return;
  const bits = qrVersionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0;
    const a = m.size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    m.setFunction(a, b, dark);
    m.setFunction(b, a, dark);
  }
}

function drawFunctionPatterns(m: Matrix, version: number, ecc: QrEcc): void {
  for (let i = 0; i < m.size; i++) {
    m.setFunction(6, i, i % 2 === 0);
    m.setFunction(i, 6, i % 2 === 0);
  }
  drawFinder(m, 3, 3);
  drawFinder(m, m.size - 4, 3);
  drawFinder(m, 3, m.size - 4);
  const pos = qrAlignmentPositions(version);
  const n = pos.length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
      drawAlignment(m, pos[i]!, pos[j]!);
    }
  }
  drawFormat(m, ecc, 0); // reserves the format areas; rewritten with the chosen mask
  drawVersion(m, version);
}

function drawCodewords(m: Matrix, data: Uint8Array): void {
  const s = m.size;
  let i = 0;
  for (let right = s - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < s; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = upward ? s - 1 - vert : vert;
        const k = y * s + x;
        if (m.isFunction[k] || i >= data.length * 8) continue;
        m.modules[k] = (data[i >>> 3]! >>> (7 - (i & 7))) & 1;
        i++;
      }
    }
  }
}

function applyMask(m: Matrix, mask: number): void {
  const f = MASKS[mask]!;
  const s = m.size;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const k = y * s + x;
      if (!m.isFunction[k] && f(x, y)) m.modules[k]! ^= 1;
    }
  }
}

// ---------------------------------------------------------------- penalty (N1–N4)

const N1 = 3;
const N2 = 3;
const N3 = 40;
const N4 = 10;

/** Penalty score of a finished symbol (see the header); exported for tests. */
export function qrPenalty(modules: Uint8Array, size: number): number {
  let result = 0;
  const addHistory = (run: number, h: number[]): void => {
    if (h[0] === 0) run += size; // light border before the line
    h.pop();
    h.unshift(run);
  };
  const countPatterns = (h: number[]): number => {
    const n = h[1]!;
    const core = n > 0 && h[2] === n && h[3] === n * 3 && h[4] === n && h[5] === n;
    return (core && h[0]! >= n * 4 && h[6]! >= n ? 1 : 0) + (core && h[6]! >= n * 4 && h[0]! >= n ? 1 : 0);
  };
  const terminate = (color: number, run: number, h: number[]): number => {
    if (color) {
      addHistory(run, h);
      run = 0;
    }
    run += size; // light border after the line
    addHistory(run, h);
    return countPatterns(h);
  };
  const line = (at: (i: number) => number): void => {
    let runColor = 0;
    let run = 0;
    const h = [0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < size; i++) {
      const c = at(i);
      if (c === runColor) {
        run++;
        if (run === 5) result += N1;
        else if (run > 5) result++;
      } else {
        addHistory(run, h);
        if (!runColor) result += countPatterns(h) * N3;
        runColor = c;
        run = 1;
      }
    }
    result += terminate(runColor, run, h) * N3;
  };
  for (let y = 0; y < size; y++) line((x) => modules[y * size + x]!);
  for (let x = 0; x < size; x++) line((y) => modules[y * size + x]!);
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y * size + x];
      if (c === modules[y * size + x + 1] && c === modules[(y + 1) * size + x] && c === modules[(y + 1) * size + x + 1]) result += N2;
    }
  }
  let dark = 0;
  for (const c of modules) dark += c;
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  result += k * N4;
  return result;
}

// ---------------------------------------------------------------- encoder

/**
 * Encodes `data` as a QR symbol at level `ecc` (see the header for every choice). Returns null when the data does
 * not fit `maxVersion` (default 40) at that level. Throws RangeError for an invalid level, version range or mask.
 */
export function encodeQr(data: string, ecc: QrEcc, opts: { minVersion?: number; maxVersion?: number; mask?: number } = {}): QrSymbol | null {
  checkEcc(ecc);
  const minVersion = opts.minVersion ?? 1;
  const maxVersion = opts.maxVersion ?? 40;
  checkVersion(minVersion);
  checkVersion(maxVersion);
  if (minVersion > maxVersion) throw new RangeError(`QR minVersion ${minVersion} is above maxVersion ${maxVersion}`);
  if (opts.mask !== undefined && (!Number.isInteger(opts.mask) || opts.mask < 0 || opts.mask > 7)) throw new RangeError(`QR mask must be 0–7, got ${String(opts.mask)}`);
  const seg = makeSegment(data);
  let cw: QrCodewords | null = null;
  for (let v = minVersion; v <= maxVersion && !cw; v++) cw = buildCodewords(seg, v, ecc);
  if (!cw) return null;
  const version = cw.version;
  const m = new Matrix(version * 4 + 17);
  drawFunctionPatterns(m, version, ecc);
  drawCodewords(m, cw.interleaved);
  let mask = opts.mask ?? -1;
  if (mask < 0) {
    let best = Infinity;
    for (let candidate = 0; candidate < 8; candidate++) {
      applyMask(m, candidate);
      drawFormat(m, ecc, candidate);
      const p = qrPenalty(m.modules, m.size);
      if (p < best) {
        best = p;
        mask = candidate;
      }
      applyMask(m, candidate); // XOR again: undo
    }
  }
  applyMask(m, mask);
  drawFormat(m, ecc, mask);
  const size = m.size;
  const modules = m.modules;
  return {
    version,
    ecc,
    mode: cw.mode,
    mask,
    size,
    modules,
    get: (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size && modules[y * size + x] === 1,
  };
}
