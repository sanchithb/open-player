// Bundler: one self-contained JSON Schema per root. Every definition reached through a reference
// to another schema file is copied into the root's $defs under a stable key "<schema>.<path>"
// (for example "common.Length"), and the reference is rewritten to "#/$defs/<key>". References
// are resolved against the local $id index only; nothing is fetched from the network.
import { escapePointer, resolveRef } from "./schema-set.mjs";

const unescape = (s) => s.replace(/~1/g, "/").replace(/~0/g, "~");
const LITERAL_KEYWORDS = new Set(["const", "enum", "default", "examples"]);

export function bundleSchema(set, name) {
  const root = set.byName.get(name);
  if (!root) throw new Error(`no schema named ${name}`);
  const imported = new Map(); // key -> rewritten definition (null while being rewritten)
  const keyFor = (entry, pointer) => {
    if (pointer === "") return entry.name;
    const segs = pointer.split("/").slice(1).map(unescape);
    if (segs[0] === "$defs") segs.shift();
    return `${entry.name}.${segs.join(".")}`;
  };
  const rewrite = (node, entry) => {
    if (Array.isArray(node)) return node.map((n) => rewrite(n, entry));
    if (node === null || typeof node !== "object") return node;
    const copy = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string") {
        const t = resolveRef(set, v, entry.id);
        if (t.entry === root) {
          copy.$ref = `#${t.pointer}`;
        } else {
          const key = keyFor(t.entry, t.pointer);
          if (!imported.has(key)) {
            imported.set(key, null);
            imported.set(key, rewrite(t.node, t.entry));
          }
          copy.$ref = `#/$defs/${escapePointer(key)}`;
        }
      } else if (LITERAL_KEYWORDS.has(k)) {
        copy[k] = structuredClone(v);
      } else {
        copy[k] = rewrite(v, entry);
      }
    }
    return copy;
  };
  const bundled = rewrite(root.doc, root);
  bundled.$defs = bundled.$defs ?? {};
  for (const [key, def] of imported) {
    if (key in bundled.$defs) throw new Error(`${root.rel}: $defs key ${key} already exists; cannot bundle`);
    bundled.$defs[key] = def;
  }
  return bundled;
}
