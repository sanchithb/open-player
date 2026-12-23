#!/usr/bin/env node
// Prints the intermediate values that the seeded and bucketed vectors rely on, computed from the spec
// formulas directly (no @openplayer/core), so reviewers can re-derive expected values by hand:
//   node conformance/scripts/derive.mjs
//   - the reference test generator of §S1 for seed 42 (next() and rand()),
//   - the layout arithmetic of the overlay vectors (§S7.8 with the fixed text metrics of §S19.2),
//   - the 32 random tops of overlay.layout.grid-and-fallback.001 and why each is rejected,
//   - the stable buckets and experiment assignment of config.overrides.matching.001 (§S1, §S4.4).
import { createHash } from "node:crypto";

// §S1 reference test generator, written from the spec text.
function generator(seed) {
  const s = [];
  let x = seed >>> 0;
  for (let i = 0; i < 4; i++) {
    x = (x + 0x9e3779b9) >>> 0;
    let z = x;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    s.push((z ^ (z >>> 16)) >>> 0);
  }
  if (s.every((w) => w === 0)) s[0] = 1;
  const rotl = (v, k) => ((v << k) | (v >>> (32 - k))) >>> 0;
  const next = () => {
    const r = Math.imul(rotl(Math.imul(s[1], 5) >>> 0, 7), 9) >>> 0;
    const t = (s[1] << 9) >>> 0;
    s[2] = (s[2] ^ s[0]) >>> 0; s[3] = (s[3] ^ s[1]) >>> 0; s[1] = (s[1] ^ s[2]) >>> 0; s[0] = (s[0] ^ s[3]) >>> 0;
    s[2] = (s[2] ^ t) >>> 0; s[3] = rotl(s[3], 11);
    return r;
  };
  return { next, rand: () => (next() >>> 8) / 16777216 };
}

const g = generator(42);
const first = [g.next(), g.next(), g.next()];
console.log("§S1 seed 42 next():", first.map((v) => "0x" + v.toString(16).toUpperCase().padStart(8, "0")).join(", "), "(check values 0xA91E1CAC, 0x207B36E9, 0x1C987FFA)");
const r = (() => { const h = generator(42); return Array.from({ length: 70 }, () => h.rand()); })();
console.log("seed 42 rand() #1–#8:", r.slice(0, 8).join(", "));

// Fixed text metrics (§S19.2) for 12 code points at a 1080-px anchor box.
const font = 0.032 * 1080, pad = 0.004 * 1080;
const box = { w: 12 * 0.6 * font + 2 * pad, h: 1.2 * font + 2 * pad };
console.log(`box: font ${font} px, w = 12 × 0.6 × ${font} + 2 × ${pad} = ${box.w}, h = 1.2 × ${font} + 2 × ${pad} = ${box.h}`);
const R = { x: 1920 * 0.05, y: 1080 * 0.05, w: 1920 * 0.9, h: 1080 * 0.9 };
console.log(`R = shrink(1920 × 1080, 0.90) = (${R.x}, ${R.y}, ${R.w}, ${R.h}); x range ${R.w - box.w}, y range ${R.h - box.h}`);
const at = (i, j) => ({ x: R.x + r[i - 1] * (R.w - box.w), y: R.y + r[j - 1] * (R.h - box.h) });
for (const [i, j, label] of [[1, 2, "draws 1, 2"], [3, 4, "draws 3, 4"], [4, 5, "draws 4, 5"], [5, 6, "draws 5, 6"]]) {
  const p = at(i, j);
  console.log(`${label}: x = ${p.x.toFixed(6)} (${(p.x / 1920).toFixed(6)}), y = ${p.y.toFixed(6)} (${(p.y / 1080).toFixed(6)})`);
}

// overlay.layout.grid-and-fallback.001: free band between the protected regions.
const top = 0.8138 * 1080, bottom = 0.8612 * 1080;
console.log(`\ngrid-and-fallback band: [${top}, ${bottom}]; a random top y fits only if ${top} ≤ y ≤ ${bottom - box.h}`);
let fits = 0;
for (let a = 1; a <= 32; a++) {
  const y = R.y + r[2 * a] * (R.h - box.h); // attempt a uses draws #2a and #2a+1 (x, y) after the grid draw #1
  const ok = y >= top && y + box.h <= bottom;
  if (ok) fits++;
  console.log(`  attempt ${String(a).padStart(2)}: draw #${2 * a + 1} y = ${y.toFixed(3)} → ${ok ? "FITS" : "rejected"}`);
}
console.log(`  attempts that fit: ${fits}; fallback draw #66 = ${r[65]} → cell index ${Math.floor(r[65] * 4)} of 4`);

// config.overrides.matching.001: stable buckets (§S1) and the experiment.
console.log("");
for (const key of ["conformance-device-0001:rollout-a", "conformance-device-0001:rollout-b", "conformance-device-0001:abr-v2"]) {
  const d = createHash("sha256").update(key, "utf8").digest();
  const w = d.readUInt32BE(0);
  console.log(`sha256("${key}")[0..4] = 0x${d.subarray(0, 4).toString("hex")} = ${w}; mod 100 = ${w % 100}`);
}
