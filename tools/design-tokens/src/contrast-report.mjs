#!/usr/bin/env node
// Prints the WCAG contrast table of every built-in theme (spec §S15.8).
//   pnpm --filter @openplayer/design-tokens contrast
// Exit code 1 when a required pair fails outside the documented known deviations.

import { evaluate, report } from "./contrast.mjs";
import { loadModel } from "./model.mjs";

const rows = evaluate(loadModel());
console.log(report(rows));
const failures = rows.filter((r) => r.required && !r.ok && !r.deviation);
if (failures.length) {
  console.error(`\n${failures.length} required pair(s) below the minimum.`);
  process.exit(1);
}
