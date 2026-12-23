// Reproduces the quicktype evaluation of tools/schema-tools/README.md ("Why not quicktype"):
// runs quicktype-core (pinned in pnpm-lock.yaml) on the bundled root schemas of a manifest in the
// four target languages and writes the output next to nothing else, for side-by-side comparison
// with the in-repo generator. Not used to produce committed code.
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { bundleSchema } from "./bundle.mjs";
import { loadProject } from "./codegen.mjs";

const require = createRequire(import.meta.url);

/** quicktype input preparation: what a quicktype pipeline would have to do in any case. */
function prepare(node) {
  if (Array.isArray(node)) return node.map(prepare);
  if (node === null || typeof node !== "object") return node;
  if (node["x-codegen"] === "json") return {};
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "format") continue; // date-time -> Date/OffsetDateTime is lossy
    out[k] = k === "const" || k === "enum" || k === "default" ? v : prepare(v);
  }
  return out;
}

export async function quicktypeCompare({ manifest, outDir, repoRoot }) {
  const { quicktype, InputData, JSONSchemaInput, FetchingJSONSchemaStore } = require("quicktype-core");
  const { set, ir } = await loadProject(manifest, repoRoot);
  const langs = [
    ["typescript", "ts", { "just-types": "true" }],
    ["kotlin", "kt", { framework: "kotlinx", package: "dev.openplayer.schema.quicktype" }],
    ["swift", "swift", { "access-level": "public" }],
    ["c++", "hpp", { namespace: "openplayer::schema::quicktype", "code-format": "with-struct", "include-location": "global-include" }],
  ];
  for (const r of ir.roots.filter((x) => x.rootType)) {
    const schema = prepare(bundleSchema(set, r.name));
    for (const [lang, ext, opts] of langs) {
      const input = new JSONSchemaInput(new FetchingJSONSchemaStore());
      await input.addSource({ name: r.rootType, schema: JSON.stringify(schema) });
      const inputData = new InputData();
      inputData.addInput(input);
      const res = await quicktype({ inputData, lang, rendererOptions: opts });
      const file = path.join(outDir, lang === "c++" ? "cpp" : lang, `${r.name}.${ext}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, res.lines.join("\n") + "\n");
      console.log(`${path.relative(repoRoot, file)}: ${res.lines.length} lines`);
    }
  }
}
