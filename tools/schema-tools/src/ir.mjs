// Builds the language-neutral intermediate representation (IR) that every emitter consumes.
// Rules (documented in tools/schema-tools/README.md, "Schema to IR mapping"):
//  - every schema root (unless disabled in the manifest) and every $defs entry is a named type;
//    its name is the manifest override, else its title, else the PascalCase $defs key / schema name;
//  - inline objects, enums and unions are named <Parent><Property> (array items add "Item", map
//    values "Value", union branches "Enum"/"Object", tagged variants the tag value);
//  - validation-only keywords (pattern, minimum, format, if/then/else, not, ...) do not affect types.
import { resolveRef, escapePointer } from "./schema-set.mjs";
import { assertValidTypeName, upperCamel } from "./naming.mjs";

export const T = {
  string: (literals) => (literals ? { k: "string", literals } : { k: "string" }),
  integer: (literals) => (literals ? { k: "integer", literals } : { k: "integer" }),
  number: (literals) => (literals ? { k: "number", literals } : { k: "number" }),
  boolean: (literals) => (literals ? { k: "boolean", literals } : { k: "boolean" }),
  json: () => ({ k: "json" }),
  jsonObject: () => ({ k: "jsonObject" }),
  ref: (name) => ({ k: "ref", name }),
  array: (items) => ({ k: "array", items }),
  map: (values) => ({ k: "map", values }),
  nullable: (inner) => (inner.k === "nullable" || inner.k === "json" ? inner : { k: "nullable", inner }),
};

const KINDS = ["null", "boolean", "integer", "number", "string", "array", "object"];
const ANY = new Set(KINDS);
const OBJECT_KEYWORDS = ["properties", "additionalProperties", "patternProperties", "unevaluatedProperties", "propertyNames", "required", "minProperties", "maxProperties"];
const ARRAY_KEYWORDS = ["items", "prefixItems", "minItems", "maxItems", "uniqueItems", "contains"];
const TYPE_KEYWORDS = ["type", "enum", "const", "$ref", "oneOf", "anyOf", "allOf", ...OBJECT_KEYWORDS, ...ARRAY_KEYWORDS, "x-codegen"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const kindOfValue = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : typeof v === "boolean" ? "boolean" : typeof v === "string" ? "string" : Number.isInteger(v) ? "integer" : "number");
const typeList = (node) => (node.type === undefined ? null : Array.isArray(node.type) ? node.type : [node.type]);
const isAnySchema = (node) => node === true || (isObj(node) && !TYPE_KEYWORDS.some((k) => k in node));

export function docOf(node) {
  if (!isObj(node)) return {};
  const d = {};
  if (typeof node.description === "string") d.description = node.description;
  if (node["x-spec"] !== undefined) d.spec = node["x-spec"];
  if (node["x-unit"] !== undefined) d.unit = node["x-unit"];
  if ("default" in node) d.default = node.default;
  if (node["x-deprecated"] !== undefined) d.deprecated = node["x-deprecated"];
  if (node["x-since"] !== undefined) d.since = node["x-since"];
  return d;
}

/**
 * @param set   result of loadSchemaSet
 * @param opts  { schemas: { <name>: { root?: boolean, rootName?: string, skip?: boolean } }, typeNames: { <name>: <name> } }
 */
export function buildIR(set, opts = {}) {
  const schemaOpts = opts.schemas ?? {};
  const renames = opts.typeNames ?? {};
  const decls = new Map(); // name -> decl (insertion order = declaration order)
  const nodeNames = new Map(); // "<id>#<pointer>" -> name
  const warnings = [];
  const roots = [];
  const warn = (entry, pointer, message) => warnings.push(`${entry.rel}#${pointer}: ${message}`);
  const keyOf = (entry, pointer) => `${entry.id}#${pointer}`;

  const isRootGenerated = (entry) => !(schemaOpts[entry.name]?.skip) && schemaOpts[entry.name]?.root !== false;
  const namedLocation = (entry, pointer) => {
    if (pointer === "") return isRootGenerated(entry) ? "root" : null;
    const m = /^\/\$defs\/([^/]+)$/.exec(pointer);
    return m ? "def" : null;
  };
  const defaultName = (entry, pointer, node) => {
    if (pointer === "") return schemaOpts[entry.name]?.rootName ?? (typeof node.title === "string" ? node.title : upperCamel(entry.name));
    if (typeof node?.title === "string") return node.title;
    const key = pointer.split("/").pop().replace(/~1/g, "/").replace(/~0/g, "~");
    return upperCamel(key);
  };

  function claimName(entry, pointer, wanted) {
    const name = renames[wanted] ?? wanted;
    assertValidTypeName(name, `${entry.rel}#${pointer}`);
    const existing = decls.get(name);
    if (existing) {
      throw new Error(`${entry.rel}#${pointer}: type name "${name}" is already used by ${existing.source}. Titles must be unique across all schemas (schemas/README.md rule 5); give one of them another title or map it with "typeNames" in the codegen manifest.`);
    }
    return name;
  }

  /** Declares (once) the named type for a node and returns its name. */
  function declare(entry, pointer, node, wantedName, build) {
    const key = keyOf(entry, pointer);
    if (nodeNames.has(key)) return nodeNames.get(key);
    const name = claimName(entry, pointer, wantedName);
    nodeNames.set(key, name);
    decls.set(name, { name, kind: "pending", home: entry.name, source: `${entry.rel}#${pointer}` });
    const decl = build(name);
    decls.set(name, { name, home: entry.name, source: `${entry.rel}#${pointer}`, doc: docOf(node), ...decl });
    return name;
  }

  /** Named type for a schema root or $defs entry. */
  function declareNamed(entry, pointer, node) {
    const key = keyOf(entry, pointer);
    if (nodeNames.has(key)) return nodeNames.get(key);
    return declare(entry, pointer, node, defaultName(entry, pointer, node), (name) => {
      const s = shape(entry, pointer, node, name);
      if (s.type) return { kind: "alias", target: s.type };
      if (s.nullable) warn(entry, pointer, "a named type that also allows null: uses of it are not nullable; allow null at the use sites instead");
      return s.decl(name);
    });
  }

  // -------------------------------------------------------------------------------------------
  // Kind analysis (which JSON kinds a schema accepts), used for unions and discriminators.

  function kindsOf(entry, node, seen = new Set()) {
    if (node === true || node === undefined) return new Set(ANY);
    if (node === false) return new Set();
    if (!isObj(node)) return new Set(ANY);
    if (node["x-codegen"] === "json") return new Set(ANY);
    if (node.$ref !== undefined) {
      const t = resolveRef(set, node.$ref, entry.id);
      const k = keyOf(t.entry, t.pointer);
      if (seen.has(k)) return new Set(ANY);
      seen.add(k);
      return kindsOf(t.entry, t.node, seen);
    }
    if ("const" in node) return new Set([kindOfValue(node.const)]);
    if (Array.isArray(node.enum)) return new Set(node.enum.map(kindOfValue));
    const tl = typeList(node);
    if (tl) return new Set(tl);
    if ((node.oneOf || node.anyOf) && !node.properties) {
      const out = new Set();
      for (const b of node.oneOf ?? node.anyOf) for (const k of kindsOf(entry, b, seen)) out.add(k);
      return out;
    }
    if (node.allOf) {
      for (const p of node.allOf) {
        const k = kindsOf(entry, p, seen);
        if (k.size !== ANY.size) return k;
      }
    }
    if (OBJECT_KEYWORDS.some((k) => k in node)) return new Set(["object"]);
    if (ARRAY_KEYWORDS.some((k) => k in node)) return new Set(["array"]);
    return new Set(ANY);
  }

  /** Follows a chain of pure $ref nodes. */
  function deref(entry, pointer, node) {
    let guard = 0;
    while (isObj(node) && node.$ref !== undefined && guard++ < 64) {
      const t = resolveRef(set, node.$ref, entry.id);
      if (namedLocation(t.entry, t.pointer)) return { entry: t.entry, pointer: t.pointer, node: t.node, named: true };
      ({ entry, pointer, node } = t);
    }
    return { entry, pointer, node, named: false };
  }

  // -------------------------------------------------------------------------------------------
  // Objects (allOf is flattened into one member list)

  function objectShape(entry, pointer, node) {
    const parts = [];
    const visit = (e, p, n, depth) => {
      if (depth > 32) throw new Error(`${e.rel}#${p}: allOf nesting too deep`);
      if (isObj(n) && n.$ref !== undefined) {
        const t = resolveRef(set, n.$ref, e.id);
        visit(t.entry, t.pointer, t.node, depth + 1);
        return;
      }
      if (!isObj(n)) return;
      parts.push({ entry: e, pointer: p, node: n, named: !!namedLocation(e, p) && p !== pointer });
      (n.allOf ?? []).forEach((sub, i) => visit(e, `${p}/allOf/${i}`, sub, depth + 1));
    };
    visit(entry, pointer, node, 0);
    const props = new Map();
    const required = new Set();
    let hasPattern = false;
    const extraSchemas = [];
    let anyClosed = false;
    for (const part of parts) {
      const n = part.node;
      for (const [name, sub] of Object.entries(n.properties ?? {})) {
        const cand = { name, entry: part.entry, pointer: `${part.pointer}/properties/${escapePointer(name)}`, node: sub, owner: part };
        const prev = props.get(name);
        const specific = (s) => isObj(s) && ("const" in s || Array.isArray(s.enum));
        if (!prev || specific(sub) || !specific(prev.node)) props.set(name, prev ? { ...cand, doc: prev.doc } : cand);
        if (prev && !isAnySchema(prev.node) && !isAnySchema(sub) && !specific(sub) && !specific(prev.node)) {
          const a = [...kindsOf(prev.entry, prev.node)].join("|");
          const b = [...kindsOf(part.entry, sub)].join("|");
          if (a !== b) warn(part.entry, cand.pointer, `member "${name}" is declared twice in allOf with different types (${a} vs ${b}); the later declaration wins`);
        }
      }
      for (const r of n.required ?? []) required.add(r);
      if (isObj(n.patternProperties) && Object.keys(n.patternProperties).length) {
        hasPattern = true;
        for (const [pat, sub] of Object.entries(n.patternProperties)) extraSchemas.push({ entry: part.entry, pointer: `${part.pointer}/patternProperties/${escapePointer(pat)}`, node: sub, pattern: pat });
      }
      if (n.additionalProperties === false && part.node !== node) anyClosed = true;
    }
    // Closedness: unevaluatedProperties on the node wins, then its additionalProperties, then the parts.
    let addl;
    if (node.unevaluatedProperties !== undefined) addl = node.unevaluatedProperties;
    else if (node.additionalProperties !== undefined) addl = node.additionalProperties;
    else addl = anyClosed ? false : undefined;
    if (isObj(addl) && !isAnySchema(addl)) {
      const key = node.unevaluatedProperties !== undefined ? "unevaluatedProperties" : "additionalProperties";
      extraSchemas.unshift({ entry, pointer: `${pointer}/${key}`, node: addl });
    }
    let extras; // undefined = no extra members
    if (addl === false) extras = hasPattern ? extraSchemas : undefined;
    else if (addl === true || addl === undefined || isAnySchema(addl)) extras = "any";
    else extras = extraSchemas;
    if (addl === false && !hasPattern) for (const r of required) if (!props.has(r)) warn(entry, pointer, `required member "${r}" has no schema in properties of a closed object; it is not generated`);
    return { props: [...props.values()], required, extras, hasProperties: parts.some((p) => isObj(p.node.properties)) };
  }

  function buildObject(entry, pointer, node, name, sh) {
    const properties = sh.props.map((p) => {
      let hintBase = name;
      if (p.owner.named) hintBase = declareNamed(p.owner.entry, p.owner.pointer, p.owner.node);
      const type = typeOf(p.entry, p.pointer, p.node, hintBase + upperCamel(p.name));
      return { jsonName: p.name, type, required: sh.required.has(p.name), doc: docOf(p.node) };
    });
    let additional = null;
    let additionalKeyPrefix = null;
    if (sh.extras === "any") additional = T.json();
    else if (Array.isArray(sh.extras) && sh.extras.length) {
      additional = unionOfSchemas(entry, pointer, sh.extras, `${name}Extra`);
      if (sh.extras.length === 1 && sh.extras[0].pattern) {
        const m = /^\^([A-Za-z0-9_-]+)(.?)/.exec(sh.extras[0].pattern);
        if (m && !["?", "*", "{", "|", ")"].includes(m[2]) && !sh.extras[0].pattern.includes("|")) additionalKeyPrefix = m[1];
      }
    }
    return { kind: "object", properties, additional, additionalKeyPrefix };
  }

  /** Type of a value that matches one of several schemas (pattern/additional members). */
  function unionOfSchemas(entry, pointer, list, hint) {
    if (list.length === 1) return typeOf(list[0].entry, list[0].pointer, list[0].node, hint);
    const types = list.map((x) => typeOf(x.entry, x.pointer, x.node, hint));
    const first = JSON.stringify(types[0]);
    if (types.every((t) => JSON.stringify(t) === first)) return types[0];
    warn(entry, pointer, "extra members match schemas of different types; they are generated as raw JSON");
    return T.json();
  }

  // -------------------------------------------------------------------------------------------
  // Unions

  function branchInfo(entry, pointer, node) {
    const d = deref(entry, pointer, node);
    const kinds = kindsOf(entry, node);
    const nodeForInfo = d.node;
    const info = { entry, pointer, node, target: d, kinds };
    if (isObj(nodeForInfo)) {
      if ("const" in nodeForInfo && typeof nodeForInfo.const === "string") info.stringConst = [nodeForInfo.const];
      if (Array.isArray(nodeForInfo.enum) && nodeForInfo.enum.every((v) => typeof v === "string" || v === null)) info.stringEnum = nodeForInfo.enum.filter((v) => v !== null);
      if (Array.isArray(nodeForInfo.enum) && nodeForInfo.enum.some((v) => typeof v !== "string" && v !== null)) info.mixedEnum = nodeForInfo.enum;
    }
    return info;
  }

  function findDiscriminator(infos) {
    const shapes = infos.map((i) => objectShape(i.target.entry, i.target.pointer, i.target.node));
    const constOf = (sh, prop) => {
      const p = sh.props.find((x) => x.name === prop);
      if (!p || !sh.required.has(prop)) return null;
      const d = deref(p.entry, p.pointer, p.node).node;
      if (!isObj(d)) return null;
      if (typeof d.const === "string") return d.const;
      if (Array.isArray(d.enum) && d.enum.length === 1 && typeof d.enum[0] === "string") return d.enum[0];
      return null;
    };
    for (const p of shapes[0].props) {
      const values = shapes.map((sh) => constOf(sh, p.name));
      if (values.every((v) => v !== null) && new Set(values).size === values.length) return { property: p.name, values };
    }
    return null;
  }

  /** Union of branch schemas (oneOf/anyOf). Returns { type } or { decl }. */
  function unionShape(entry, pointer, branches, name, ownerNode) {
    const infos = branches.map((b) => branchInfo(b.entry, b.pointer, b.node));
    let nullable = false;
    const rest = [];
    for (const i of infos) {
      if (i.kinds.has("null")) {
        nullable = true;
        if (i.kinds.size === 1) continue;
      }
      rest.push(i);
    }
    const kindsNoNull = (i) => new Set([...i.kinds].filter((k) => k !== "null"));
    if (rest.some((i) => kindsNoNull(i).size >= ANY.size - 1)) {
      return { type: T.json() };
    }
    const wrap = (t) => (nullable ? T.nullable(t) : t);
    if (rest.length === 0) return { type: T.json() };
    if (rest.length === 1) {
      const only = rest[0];
      const t = typeOf(only.entry, only.pointer, stripNull(only.node), name);
      return { type: wrap(t) };
    }
    const allObjects = rest.every((i) => { const k = kindsNoNull(i); return k.size === 1 && k.has("object"); });
    if (allObjects) {
      const disc = findDiscriminator(rest);
      if (!disc) {
        warn(entry, pointer, "oneOf/anyOf of objects without a common const discriminator member; generated as a raw JSON object");
        return { type: wrap(T.jsonObject()) };
      }
      const build = (unionName) => {
        const members = rest.map((i, idx) => {
          const tag = disc.values[idx];
          let t;
          if (i.target.named) t = T.ref(declareNamed(i.target.entry, i.target.pointer, i.target.node));
          else t = T.ref(declareInlineObject(i.target.entry, i.target.pointer, i.target.node, `${unionName}${upperCamel(tag)}`));
          return { label: tag, kinds: ["object"], type: t, tagValue: tag };
        });
        return { kind: "union", tag: disc.property, members };
      };
      return { decl: build, nullable };
    }
    // Untagged union: group the branches by JSON kind.
    const groups = new Map(); // label -> { kinds, infos }
    const multi = [];
    for (const i of rest) {
      const k = [...kindsNoNull(i)];
      if (k.length === 1 || (k.length === 2 && k.includes("integer") && k.includes("number"))) {
        const label = k.includes("number") ? "number" : k[0];
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(i);
      } else multi.push(i);
    }
    if (groups.has("integer") && groups.has("number")) {
      groups.get("number").push(...groups.get("integer"));
      groups.delete("integer");
    }
    // A multi-kind branch (for example a reference to another union) is a member of its own.
    const taken = new Set([...groups.keys()].flatMap((l) => (l === "number" ? ["number", "integer"] : [l])));
    for (const m of multi) {
      for (const k of kindsNoNull(m)) {
        if (taken.has(k)) {
          warn(entry, pointer, "union members overlap in JSON kind; generated as raw JSON");
          return { type: T.json() };
        }
        taken.add(k);
      }
    }
    const order = [];
    for (const i of rest) {
      const label = multi.includes(i) ? i : [...groups.entries()].find(([, list]) => list.includes(i))?.[0];
      if (!order.includes(label)) order.push(label);
    }
    if (order.length === 1 && typeof order[0] === "string") {
      return { type: wrap(groupType(entry, pointer, order[0], groups.get(order[0]), name, ownerNode)) };
    }
    const build = (unionName) => ({
      kind: "union",
      tag: null,
      members: order.map((g) => {
        if (typeof g !== "string") {
          const t = typeOf(g.entry, g.pointer, g.node, `${unionName}Member`);
          return { label: t.k === "ref" ? t.name : "value", kinds: [...kindsNoNull(g)], type: t };
        }
        const kinds = g === "number" ? ["integer", "number"] : [g];
        return { label: g, kinds, type: groupType(entry, pointer, g, groups.get(g), `${unionName}${g === "string" ? "Enum" : upperCamel(g)}`, ownerNode) };
      }),
    });
    return { decl: build, nullable };
  }

  /** The member type for branches of one JSON kind. */
  function groupType(entry, pointer, label, list, hint, ownerNode) {
    if (list.length === 1) {
      const i = list[0];
      if (i.mixedEnum) return primitiveFromEnum(entry, pointer, label, i.mixedEnum, hint);
      return typeOf(i.entry, i.pointer, stripNull(i.node), hint);
    }
    if (label === "string") {
      const allEnumish = list.every((i) => i.stringConst || i.stringEnum || (i.mixedEnum && true));
      if (allEnumish) {
        const values = [];
        let usedEnum = false;
        for (const i of list) {
          const vs = i.stringConst ?? i.stringEnum ?? i.mixedEnum.filter((v) => typeof v === "string");
          if (!i.stringConst) usedEnum = true;
          for (const v of vs) if (!values.includes(v)) values.push(v);
        }
        if (!usedEnum) return T.string(values);
        return T.ref(declare(entry, `${pointer}#string`, {}, hint, () => ({ kind: "enum", values: values.map((v) => ({ value: v, doc: {} })) })));
      }
      return T.string();
    }
    if (label === "boolean") return T.boolean();
    if (label === "number") return list.every((i) => [...i.kinds].every((k) => k === "integer" || k === "null")) ? T.integer() : T.number();
    if (label === "integer") return T.integer();
    if (label === "array") {
      const types = list.map((i) => typeOf(i.entry, i.pointer, stripNull(i.node), hint));
      const first = JSON.stringify(types[0]);
      if (types.every((t) => JSON.stringify(t) === first)) return types[0];
      warn(entry, pointer, "several array branches in one union; generated as an array of raw JSON");
      return T.array(T.json());
    }
    warn(entry, pointer, "several object branches mixed with other kinds; the object member is generated as a raw JSON object");
    return T.jsonObject();
  }

  /** Mixed-type enum branch (e.g. enum [true, false, "auto"]) restricted to one kind. */
  function primitiveFromEnum(entry, pointer, label, values, hint) {
    const vs = values.filter((v) => kindOfValue(v) === label || (label === "number" && kindOfValue(v) === "integer"));
    if (label === "string") return T.ref(declare(entry, `${pointer}#string`, {}, hint, () => ({ kind: "enum", values: vs.map((v) => ({ value: v, doc: {} })) })));
    if (label === "boolean") return T.boolean();
    if (label === "integer") return T.integer(vs);
    if (label === "number") return T.number(vs);
    return T.json();
  }

  /** A copy of the schema without the null alternative of "type" (for nullable unions). */
  function stripNull(node) {
    if (!isObj(node)) return node;
    const tl = typeList(node);
    if (tl && tl.includes("null") && tl.length > 1) {
      const rest = tl.filter((t) => t !== "null");
      return { ...node, type: rest.length === 1 ? rest[0] : rest };
    }
    if (Array.isArray(node.enum) && node.enum.includes(null)) return { ...node, enum: node.enum.filter((v) => v !== null) };
    return node;
  }

  function declareInlineObject(entry, pointer, node, name) {
    return declare(entry, pointer, node, name, (n) => {
      const sh = objectShape(entry, pointer, node);
      return buildObject(entry, pointer, node, n, sh);
    });
  }

  // -------------------------------------------------------------------------------------------
  // Shapes

  /**
   * Analyses a schema node. Returns { type } for a type that needs no declaration of its own, or
   * { decl } with the declaration body (for named locations and inline objects/enums/unions).
   */
  function shape(entry, pointer, node, name) {
    if (node === true || node === undefined) return { type: T.json() };
    if (node === false) {
      warn(entry, pointer, "schema false never validates; generated as raw JSON");
      return { type: T.json() };
    }
    if (!isObj(node)) throw new Error(`${entry.rel}#${pointer}: a schema must be an object or a boolean`);
    if (node["x-codegen"] !== undefined) {
      if (node["x-codegen"] !== "json") throw new Error(`${entry.rel}#${pointer}: unknown x-codegen value ${JSON.stringify(node["x-codegen"])} (supported: "json")`);
      const tl = typeList(node);
      const objectOnly = tl && tl.filter((t) => t !== "null").length === 1 && tl.includes("object");
      const t = objectOnly ? T.jsonObject() : T.json();
      return { type: tl?.includes("null") ? T.nullable(t) : t };
    }
    if (node.$ref !== undefined) {
      const t = resolveRef(set, node.$ref, entry.id);
      const targetKinds = kindsOf(t.entry, t.node);
      const extra = Object.keys(node).filter((k) => TYPE_KEYWORDS.includes(k) && k !== "$ref" && !(k === "type" && typeList(node).every((x) => targetKinds.has(x) || (x === "number" && targetKinds.has("integer")))) && !(k === "required" || k === "minItems" || k === "maxItems" || k === "minProperties" || k === "maxProperties" || k === "uniqueItems" || k === "propertyNames"));
      if (extra.length) warn(entry, pointer, `keywords next to $ref (${extra.join(", ")}) are ignored by code generation`);
      if (namedLocation(t.entry, t.pointer)) return { type: T.ref(declareNamed(t.entry, t.pointer, t.node)) };
      return { type: typeOf(t.entry, t.pointer, t.node, name) };
    }
    const tl = typeList(node);
    // Unions: oneOf/anyOf without own members, several types, or an enum of mixed types.
    if ((node.oneOf || node.anyOf) && !node.properties) {
      const key = node.oneOf ? "oneOf" : "anyOf";
      // Branches without their own type keywords inherit "type" from this node (JSON Schema
      // evaluates both): { "type": "string", "anyOf": [{ "enum": [...] }, { "pattern": "..." }] }.
      const inherit = (b) => (tl && isObj(b) && b.type === undefined && b.$ref === undefined && !("const" in b) && !Array.isArray(b.enum) && !b.oneOf && !b.anyOf && !b.allOf ? { ...b, type: node.type } : b);
      const branches = node[key].map((b, i) => ({ entry, pointer: `${pointer}/${key}/${i}`, node: inherit(b) }));
      if (tl) {
        const allowed = new Set(tl.flatMap((x) => (x === "number" ? ["number", "integer"] : [x])));
        for (const b of branches) {
          const k = [...kindsOf(entry, b.node)].filter((x) => x !== "null");
          if (k.length < KINDS.length - 1 && !k.every((x) => allowed.has(x))) warn(entry, b.pointer, `branch accepts JSON kinds (${k.join(", ")}) that "type" next to ${key} excludes; code generation uses the branch as written`);
        }
      }
      return withNullable(unionShape(entry, pointer, branches, name, node));
    }
    if (Array.isArray(node.enum)) {
      const kinds = new Set(node.enum.map(kindOfValue));
      const nullable = kinds.has("null");
      kinds.delete("null");
      if (kinds.size === 1 && kinds.has("string")) {
        const values = node.enum.filter((v) => v !== null);
        const ed = isObj(node["x-enum-descriptions"]) ? node["x-enum-descriptions"] : {};
        return { decl: () => ({ kind: "enum", values: values.map((v) => ({ value: v, doc: ed[v] ? { description: ed[v] } : {} })) }), nullable };
      }
      if (kinds.size <= 1) {
        const k = [...kinds][0] ?? "null";
        const vs = node.enum.filter((v) => v !== null);
        const t = k === "boolean" ? T.boolean() : k === "integer" ? T.integer(vs) : k === "number" ? T.number(vs) : T.json();
        return { type: nullable ? T.nullable(t) : t };
      }
      // Mixed kinds: one union branch per kind.
      const synthetic = [...kinds].map((k) => ({ entry, pointer: `${pointer}#enum-${k}`, node: { enum: node.enum.filter((v) => kindOfValue(v) === k || (k === "number" && kindOfValue(v) === "integer")) } }));
      if (nullable) synthetic.push({ entry, pointer: `${pointer}#enum-null`, node: { type: "null" } });
      const us = unionShape(entry, pointer, synthetic, name, node);
      return withNullable(us);
    }
    if ("const" in node) {
      const v = node.const;
      const k = kindOfValue(v);
      if (k === "string") return { type: T.string([v]) };
      if (k === "integer") return { type: T.integer([v]) };
      if (k === "number") return { type: T.number([v]) };
      if (k === "boolean") return { type: T.boolean([v]) };
      return { type: T.json() };
    }
    if (tl && tl.filter((t) => t !== "null").length > 1) {
      const strip = { ...node, title: undefined, description: undefined };
      const branches = tl.filter((t) => t !== "null").map((t) => ({ entry, pointer: `${pointer}#type-${t}`, node: { ...strip, type: t } }));
      if (tl.includes("null")) branches.push({ entry, pointer: `${pointer}#type-null`, node: { type: "null" } });
      return withNullable(unionShape(entry, pointer, branches, name, node));
    }
    const nullable = !!tl?.includes("null");
    const base = tl ? tl.filter((t) => t !== "null")[0] : null;
    const kind = base ?? (node.allOf ? guessAllOfKind(entry, node) : null) ?? implicitKind(node);
    const wrap = (r) => (nullable ? (r.type ? { type: T.nullable(r.type) } : { ...r, nullable: true }) : r);
    switch (kind) {
      case "string": return wrap({ type: T.string() });
      case "integer": return wrap({ type: T.integer() });
      case "number": return wrap({ type: T.number() });
      case "boolean": return wrap({ type: T.boolean() });
      case "null": return { type: T.json() };
      case "array": return wrap({ type: arrayType(entry, pointer, node, name) });
      case "object": return wrap(objectOrMap(entry, pointer, node, name));
      default:
        return { type: T.json() };
    }
  }

  function guessAllOfKind(entry, node) {
    const k = kindsOf(entry, node);
    if (k.size === 1) return [...k][0];
    return null;
  }

  function implicitKind(node) {
    if (OBJECT_KEYWORDS.some((k) => k in node)) return "object";
    if (ARRAY_KEYWORDS.some((k) => k in node)) return "array";
    return null;
  }

  function withNullable(us) {
    if (us.type) return us;
    return { decl: us.decl, nullable: us.nullable };
  }

  function arrayType(entry, pointer, node, name) {
    const hint = `${name}Item`;
    if (Array.isArray(node.prefixItems)) {
      const list = node.prefixItems.map((s, i) => ({ entry, pointer: `${pointer}/prefixItems/${i}`, node: s }));
      if (isObj(node.items) || node.items === true) list.push({ entry, pointer: `${pointer}/items`, node: node.items });
      return T.array(unionOfSchemas(entry, pointer, list, hint));
    }
    if (node.items === undefined || node.items === true) return T.array(T.json());
    return T.array(typeOf(entry, `${pointer}/items`, node.items, hint));
  }

  function objectOrMap(entry, pointer, node, name) {
    const sh = objectShape(entry, pointer, node);
    const closedEmpty = sh.extras === undefined;
    if (sh.props.length > 0 || (closedEmpty && (sh.hasProperties || !node.allOf))) {
      return { decl: () => buildObject(entry, pointer, node, name, sh) };
    }
    if (sh.extras === "any") return { type: T.jsonObject() };
    return { type: T.map(unionOfSchemas(entry, pointer, sh.extras, `${name}Value`)) };
  }

  /** Type at a use site. Inline objects, enums and unions are declared under `hint`. */
  function typeOf(entry, pointer, node, hint) {
    if (isObj(node) && node.$ref === undefined && typeof node.title === "string" && !namedLocation(entry, pointer) && node["x-codegen"] === undefined) {
      return T.ref(declareNamed2(entry, pointer, node, node.title));
    }
    const key = keyOf(entry, pointer);
    if (nodeNames.has(key)) return T.ref(nodeNames.get(key));
    if (namedLocation(entry, pointer)) return T.ref(declareNamed(entry, pointer, node));
    const s = shape(entry, pointer, node, hint);
    if (s.type) return s.type;
    const name = declare(entry, pointer, node, hint, s.decl);
    return s.nullable ? T.nullable(T.ref(name)) : T.ref(name);
  }

  /** Inline node that carries its own title. */
  function declareNamed2(entry, pointer, node, title) {
    const key = keyOf(entry, pointer);
    if (nodeNames.has(key)) return nodeNames.get(key);
    const s = shape(entry, pointer, node, title);
    if (s.type) return declare(entry, pointer, node, title, () => ({ kind: "alias", target: s.type }));
    const name = declare(entry, pointer, node, title, s.decl);
    if (s.nullable) warn(entry, pointer, "a titled inline schema that allows null is generated as a nullable reference");
    return name;
  }

  // -------------------------------------------------------------------------------------------

  for (const entry of set.schemas) {
    if (schemaOpts[entry.name]?.skip) continue;
    const doc = entry.doc;
    if (!isObj(doc)) continue;
    let rootName = null;
    if (isRootGenerated(entry)) {
      const name = declareNamed(entry, "", doc);
      rootName = name;
    }
    for (const key of Object.keys(doc.$defs ?? {})) {
      declareNamed(entry, `/$defs/${escapePointer(key)}`, doc.$defs[key]);
    }
    roots.push({ name: entry.name, id: entry.id, rel: entry.rel, rootType: rootName });
  }

  // Unions a declaration belongs to as a tagged variant (Kotlin sealed interfaces need it).
  for (const d of decls.values()) {
    if (d.kind === "union" && d.tag) {
      for (const m of d.members) {
        const v = decls.get(m.type.name);
        if (!v || v.kind !== "object") throw new Error(`${d.source}: tagged union member ${m.type.name} is not an object`);
        (v.variantOf ??= []).push(d.name);
      }
    }
  }
  return { decls, roots, warnings, schemas: set.schemas.filter((s) => !schemaOpts[s.name]?.skip).map((s) => ({ name: s.name, id: s.id, rel: s.rel })) };
}

/** Names of the declarations a type references directly. */
export function refsOf(t, out = new Set()) {
  if (!t) return out;
  if (t.k === "ref") out.add(t.name);
  if (t.k === "array") refsOf(t.items, out);
  if (t.k === "map") refsOf(t.values, out);
  if (t.k === "nullable") refsOf(t.inner, out);
  return out;
}

export function declRefs(d) {
  const out = new Set();
  if (d.kind === "object") {
    for (const p of d.properties) refsOf(p.type, out);
    refsOf(d.additional, out);
  } else if (d.kind === "union") for (const m of d.members) refsOf(m.type, out);
  else if (d.kind === "alias") refsOf(d.target, out);
  return out;
}

export function usesType(ir, predicate) {
  const hit = (t) => !!t && (predicate(t) || (t.k === "array" && hit(t.items)) || (t.k === "map" && hit(t.values)) || (t.k === "nullable" && hit(t.inner)));
  for (const d of ir.decls.values()) {
    if (d.kind === "object" && (d.properties.some((p) => hit(p.type)) || hit(d.additional))) return true;
    if (d.kind === "union" && d.members.some((m) => hit(m.type))) return true;
    if (d.kind === "alias" && hit(d.target)) return true;
  }
  return false;
}
