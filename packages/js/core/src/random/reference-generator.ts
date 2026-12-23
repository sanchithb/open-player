/**
 * Reference test generator (§S1 "Reference test generator", Appendix C2).
 *
 * Seeding: x ← seed; for i in 0..3: x ← (x + 0x9E3779B9) mod 2³²; z ← x;
 *   z ← ((z ⊕ (z ≫ 16)) × 0x85EBCA6B) mod 2³²; z ← ((z ⊕ (z ≫ 13)) × 0xC2B2AE35) mod 2³²;
 *   s[i] ← z ⊕ (z ≫ 16); if all four words are 0, s[0] ← 1.
 * next() is xoshiro128**; rand() = (next() ≫ 8) / 2²⁴, a float in [0, 1) that is exact in float32 and float64.
 *
 * Conformance agents and unit tests inject a seed; production builds never accept one and use the
 * platform CSPRNG instead (see {@link RandomSource}). One generator instance exists per player and every
 * consumer draws from it in the order its section defines (§S7.7 rule 12, §S7.8).
 */

/** Source of uniformly distributed floats in [0, 1). */
export interface RandomSource {
  rand(): number;
}

const rotl = (v: number, k: number): number => ((v << k) | (v >>> (32 - k))) >>> 0;

export class ReferenceGenerator implements RandomSource {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;
  /** Number of next() calls made so far (diagnostics only). */
  draws = 0;

  constructor(seed: number) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError(`seed must be an unsigned 32-bit integer, got ${String(seed)}`);
    }
    const s: number[] = [];
    let x = seed >>> 0;
    for (let i = 0; i < 4; i++) {
      x = (x + 0x9e3779b9) >>> 0;
      let z = x;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      s.push((z ^ (z >>> 16)) >>> 0);
    }
    this.s0 = s[0] ?? 0;
    this.s1 = s[1] ?? 0;
    this.s2 = s[2] ?? 0;
    this.s3 = s[3] ?? 0;
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 1;
  }

  /** xoshiro128** step: returns an unsigned 32-bit integer. */
  next(): number {
    const r = Math.imul(rotl(Math.imul(this.s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (this.s1 << 9) >>> 0;
    this.s2 = (this.s2 ^ this.s0) >>> 0;
    this.s3 = (this.s3 ^ this.s1) >>> 0;
    this.s1 = (this.s1 ^ this.s2) >>> 0;
    this.s0 = (this.s0 ^ this.s3) >>> 0;
    this.s2 = (this.s2 ^ t) >>> 0;
    this.s3 = rotl(this.s3, 11);
    this.draws++;
    return r;
  }

  /** (next() ≫ 8) / 2²⁴: a float in [0, 1). */
  rand(): number {
    return (this.next() >>> 8) / 16777216;
  }

  /** The internal state words (for tests and diagnostics). */
  state(): [number, number, number, number] {
    return [this.s0, this.s1, this.s2, this.s3];
  }
}

/** A RandomSource backed by an injected CSPRNG (production): 24 random bits per draw, same range as rand(). */
export class CsprngRandom implements RandomSource {
  constructor(private readonly randomBytes: (n: number) => Uint8Array) {}
  rand(): number {
    const b = this.randomBytes(3);
    return (((b[0] ?? 0) << 16) | ((b[1] ?? 0) << 8) | (b[2] ?? 0)) / 16777216;
  }
}

/** A RandomSource that records every draw, so tests and proofs can show which values were consumed. */
export class RecordingRandom implements RandomSource {
  readonly drawn: number[] = [];
  constructor(private readonly inner: RandomSource) {}
  rand(): number {
    const v = this.inner.rand();
    this.drawn.push(v);
    return v;
  }
}
