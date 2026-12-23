import { describe, expect, it } from "vitest";
import { ReferenceGenerator, RecordingRandom } from "../src/random/reference-generator.js";

describe("reference test generator (§S1)", () => {
  it("produces the §S1 check values for seed 42: next()", () => {
    const g = new ReferenceGenerator(42);
    expect(g.next()).toBe(0xa91e1cac);
    expect(g.next()).toBe(0x207b36e9);
    expect(g.next()).toBe(0x1c987ffa);
  });

  it("produces the §S1 check values for seed 42: rand()", () => {
    const g = new ReferenceGenerator(42);
    expect(g.rand()).toBe(0.6606156826019287);
    expect(g.rand()).toBe(0.12688004970550537);
    expect(g.rand()).toBe(0.11170190572738647);
  });

  it("rand() equals (next() >>> 8) / 2^24 exactly", () => {
    const a = new ReferenceGenerator(7);
    const b = new ReferenceGenerator(7);
    for (let i = 0; i < 1000; i++) {
      const r = a.rand();
      expect(r).toBe((b.next() >>> 8) / 16777216);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThan(1);
      expect(Math.fround(r)).toBe(r); // exact in float32
    }
  });

  it("seeds the state with the splitmix-style finaliser (hand-computed for seed 0)", () => {
    // x = 0x9E3779B9; z = x ^ (x >>> 16) = 0x9E37 27 8E? computed step by step with 32-bit arithmetic:
    const mix = (x: number): number => {
      let z = x >>> 0;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      return (z ^ (z >>> 16)) >>> 0;
    };
    const g = new ReferenceGenerator(0);
    const x1 = 0x9e3779b9;
    const x2 = (x1 + 0x9e3779b9) >>> 0;
    const x3 = (x2 + 0x9e3779b9) >>> 0;
    const x4 = (x3 + 0x9e3779b9) >>> 0;
    expect(g.state()).toEqual([mix(x1), mix(x2), mix(x3), mix(x4)]);
  });

  it("is deterministic per seed and differs between seeds", () => {
    const seq = (s: number): number[] => {
      const g = new ReferenceGenerator(s);
      return Array.from({ length: 8 }, () => g.next());
    };
    expect(seq(123)).toEqual(seq(123));
    expect(seq(123)).not.toEqual(seq(124));
  });

  it("accepts the full uint32 range and rejects anything else", () => {
    expect(() => new ReferenceGenerator(0xffffffff)).not.toThrow();
    expect(() => new ReferenceGenerator(-1)).toThrow(RangeError);
    expect(() => new ReferenceGenerator(2 ** 32)).toThrow(RangeError);
    expect(() => new ReferenceGenerator(1.5)).toThrow(RangeError);
  });

  it("RecordingRandom records draws in order", () => {
    const r = new RecordingRandom(new ReferenceGenerator(42));
    r.rand();
    r.rand();
    expect(r.drawn).toEqual([0.6606156826019287, 0.12688004970550537]);
  });
});
