#!/usr/bin/env node
// Prints the DTCG 2025.10 colour object for #RRGGBB or #RRGGBBAA, ready to paste into
// schemas/tokens/openplayer.tokens.json.
//   pnpm --filter @openplayer/design-tokens color "#3D7EFF80"

import { parseHex, toDtcg } from "./color.mjs";
import { formatJson } from "./json-format.mjs";

const arg = process.argv[2];
if (!arg) {
  console.error('usage: color "#RRGGBB[AA]"');
  process.exit(2);
}
try {
  process.stdout.write(formatJson(toDtcg(parseHex(arg))));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
