// Swift emitter (Codable). Structs use synthesized Codable except where JSON fidelity needs
// explicit code: members that are required but nullable (written as null, never dropped),
// objects that keep extra members, empty objects, and unions.
import { declsBySchema, docLines, headerLine, lineComment, resolveAlias, schemaRelOf } from "./emit-common.mjs";
import { SWIFT_KEYWORDS, lowerCamel, noLeadingDigit, sanitizeIdentifier, uniqueIdentifiers, upperCamel } from "./naming.mjs";

const sString = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\u0000-\u001f]/g, (c) => `\\u{${c.charCodeAt(0).toString(16)}}`)}"`;
// Names with a special meaning after a dot (or that clash with protocol members) get a "_" suffix
// instead of backticks; other keywords are escaped with backticks.
const SWIFT_SUFFIXED = new Set(["self", "Self", "init", "deinit", "subscript", "super", "Type", "Protocol", "Any", "hashValue"]);
const ident = (id) => (SWIFT_KEYWORDS.has(id) ? `\`${id}\`` : id);
const safeId = (id) => (SWIFT_SUFFIXED.has(id) ? `${id}_` : id);
const UNION_CASE = { boolean: "bool", integer: "integer", number: "number", string: "string", array: "array", object: "object" };
const PROTOCOLS = "Codable, Hashable, Sendable";

export function emitSwift(ir, target, meta) {
  const ns = target.namespace ?? null;
  const files = new Map();
  const sType = (t) => {
    switch (t.k) {
      case "string": return "String";
      case "integer": return "Int";
      case "number": return "Double";
      case "boolean": return "Bool";
      case "json": return "JSONValue";
      case "jsonObject": return "[String: JSONValue]";
      case "ref": return t.name;
      case "array": return `[${sType(t.items)}]`;
      case "map": return `[String: ${sType(t.values)}]`;
      case "nullable": return `${sType(t.inner)}?`;
      default: throw new Error(`swift: unknown type ${t.k}`);
    }
  };
  const isNullable = (t) => t.k === "nullable" || resolveAlias(ir, t)?.k === "nullable";
  const withoutNull = (t) => (t.k === "nullable" ? t.inner : t);
  const doc = (lines, indent = "") => lineComment(lines, indent);

  function emitObject(d, out) {
    const ids = uniqueIdentifiers(d.properties.map((p) => p.jsonName), (n) => safeId(noLeadingDigit(lowerCamel(n))), (n) => safeId(sanitizeIdentifier(n)), new Set(d.additional ? ["additionalProperties"] : []));
    const fields = d.properties.map((p, i) => {
      const nullable = isNullable(p.type);
      const optional = !p.required || nullable;
      const type = optional && !nullable ? `${sType(p.type)}?` : sType(p.type);
      return { p, id: ids[i], type, optional, requiredNullable: p.required && nullable };
    });
    const extraType = d.additional ? sType(d.additional) : null;
    const custom = !!d.additional || d.properties.length === 0;
    const needsEncode = custom || fields.some((f) => f.requiredNullable);
    out.push(...doc(docLines(d.doc)));
    out.push(`public struct ${d.name}: ${PROTOCOLS} {`);
    for (const f of fields) {
      out.push(...doc(docLines(f.p.doc), "    "));
      out.push(`    public var ${ident(f.id)}: ${f.type}`);
    }
    if (extraType) {
      out.push("    /// Members that the schema does not declare, kept verbatim (keys are the JSON names).");
      out.push(`    public var additionalProperties: [String: ${extraType}]`);
    }
    out.push("");
    const params = fields.map((f) => `${ident(f.id)}: ${f.type}${f.optional && !f.p.required ? " = nil" : ""}`);
    if (extraType) params.push(`additionalProperties: [String: ${extraType}] = [:]`);
    out.push(`    public init(${params.join(", ")}) {`);
    for (const f of fields) out.push(`        self.${ident(f.id)} = ${ident(f.id)}`);
    if (extraType) out.push("        self.additionalProperties = additionalProperties");
    out.push("    }");
    if (!custom) {
      out.push("");
      out.push("    private enum CodingKeys: String, CodingKey {");
      for (const f of fields) out.push(`        case ${ident(f.id)}${f.id === f.p.jsonName ? "" : ` = ${sString(f.p.jsonName)}`}`);
      out.push("    }");
      if (needsEncode) {
        out.push("");
        out.push("    public func encode(to encoder: any Encoder) throws {");
        out.push("        var container = encoder.container(keyedBy: CodingKeys.self)");
        for (const f of fields) out.push(`        ${encodeLine(f, `.${ident(f.id)}`)}`);
        out.push("    }");
      }
    } else {
      const key = (f) => `AnyCodingKey(${sString(f.p.jsonName)})`;
      if (fields.length && extraType) {
        out.push("");
        out.push(`    private static let knownKeys: Set<String> = [${fields.map((f) => sString(f.p.jsonName)).join(", ")}]`);
      }
      out.push("");
      out.push("    public init(from decoder: any Decoder) throws {");
      out.push(fields.length || extraType ? "        let container = try decoder.container(keyedBy: AnyCodingKey.self)" : "        _ = try decoder.container(keyedBy: AnyCodingKey.self)");
      for (const f of fields) {
        const base = sType(withoutNull(f.p.type));
        if (f.requiredNullable) out.push(`        self.${ident(f.id)} = try container.decodeNil(forKey: ${key(f)}) ? nil : container.decode(${base}.self, forKey: ${key(f)})`);
        else if (f.p.required) out.push(`        self.${ident(f.id)} = try container.decode(${base}.self, forKey: ${key(f)})`);
        else out.push(`        self.${ident(f.id)} = try container.decodeIfPresent(${base}.self, forKey: ${key(f)})`);
      }
      if (extraType) {
        out.push(`        var extra: [String: ${extraType}] = [:]`);
        out.push(`        for key in container.allKeys${fields.length ? " where !Self.knownKeys.contains(key.stringValue)" : ""} {`);
        out.push(`            extra[key.stringValue] = try container.decode(${extraType}.self, forKey: key)`);
        out.push("        }");
        out.push("        self.additionalProperties = extra");
      }
      out.push("    }");
      out.push("");
      out.push("    public func encode(to encoder: any Encoder) throws {");
      out.push(`        ${fields.length || extraType ? "var" : "_ ="} container = encoder.container(keyedBy: AnyCodingKey.self)`.replace("_ = container =", "_ ="));
      for (const f of fields) out.push(`        ${encodeLine(f, key(f))}`);
      if (extraType) {
        out.push("        for (key, value) in additionalProperties {");
        out.push("            try container.encode(value, forKey: AnyCodingKey(key))");
        out.push("        }");
      }
      out.push("    }");
    }
    out.push("}");
  }

  function encodeLine(f, key) {
    const v = `self.${ident(f.id)}`;
    if (f.requiredNullable) return `if let value = ${v} { try container.encode(value, forKey: ${key}) } else { try container.encodeNil(forKey: ${key}) }`;
    if (f.optional) return `try container.encodeIfPresent(${v}, forKey: ${key})`;
    return `try container.encode(${v}, forKey: ${key})`;
  }

  function emitEnum(d, out) {
    const lines = docLines(d.doc);
    out.push(...doc(lines));
    out.push(`public enum ${d.name}: String, ${PROTOCOLS}, CaseIterable {`);
    const ids = uniqueIdentifiers(d.values.map((v) => v.value), (v) => safeId(noLeadingDigit(lowerCamel(v))), (v) => safeId(sanitizeIdentifier(v)));
    d.values.forEach((v, i) => {
      out.push(...doc(v.doc?.description ? [v.doc.description] : [], "    "));
      out.push(`    case ${ident(ids[i])} = ${sString(v.value)}`);
    });
    out.push("}");
  }

  function emitUnion(d, out) {
    const lines = docLines(d.doc);
    if (d.tag) {
      if (lines.length) lines.push("");
      lines.push(`Tagged union: the member "${d.tag}" selects the variant.`);
    }
    out.push(...doc(lines));
    out.push(`public enum ${d.name}: ${PROTOCOLS} {`);
    const caseIds = d.tag
      ? uniqueIdentifiers(d.members.map((m) => m.tagValue), (v) => safeId(noLeadingDigit(lowerCamel(v))), (v) => safeId(sanitizeIdentifier(v)))
      : d.members.map((m) => UNION_CASE[m.label] ?? noLeadingDigit(lowerCamel(m.label)));
    d.members.forEach((m, i) => out.push(`    case ${ident(caseIds[i])}(${sType(m.type)})`));
    out.push("");
    out.push("    public init(from decoder: any Decoder) throws {");
    if (d.tag) {
      out.push("        let container = try decoder.container(keyedBy: AnyCodingKey.self)");
      out.push(`        let tag = try container.decode(String.self, forKey: AnyCodingKey(${sString(d.tag)}))`);
      out.push("        switch tag {");
      d.members.forEach((m, i) => out.push(`        case ${sString(m.tagValue)}: self = .${ident(caseIds[i])}(try ${sType(m.type)}(from: decoder))`));
      out.push(`        default: throw DecodingError.dataCorruptedError(forKey: AnyCodingKey(${sString(d.tag)}), in: container, debugDescription: "${d.name}: unknown ${d.tag} \\(tag)")`);
      out.push("        }");
    } else {
      out.push("        let kind = try JSONKind.of(decoder)");
      out.push("        switch kind {");
      d.members.forEach((m, i) => {
        out.push(`        case ${m.kinds.map((k) => `.${k === "boolean" ? "bool" : k}`).join(", ")}: self = .${ident(caseIds[i])}(try ${sType(m.type)}(from: decoder))`);
      });
      out.push(`        default: throw DecodingError.dataCorrupted(DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "${d.name}: unexpected JSON \\(kind)"))`);
      out.push("        }");
    }
    out.push("    }");
    out.push("");
    out.push("    public func encode(to encoder: any Encoder) throws {");
    out.push("        switch self {");
    d.members.forEach((m, i) => {
      if (d.tag) out.push(`        case .${ident(caseIds[i])}(let value): try value.encode(to: encoder)`);
      else out.push(`        case .${ident(caseIds[i])}(let value): var container = encoder.singleValueContainer(); try container.encode(value)`);
    });
    out.push("        }");
    out.push("    }");
    out.push("}");
  }

  function emitAlias(d, out) {
    out.push(...doc(docLines(d.doc)));
    out.push(`public typealias ${d.name} = ${sType(d.target)}`);
  }

  const wrap = (body) => {
    if (!ns) return body;
    return [`extension ${ns} {`, ...body.map((l) => (l ? `    ${l}` : l)), "}"];
  };
  const fileHeader = (rel) => [`// ${headerLine(rel)}`, "// swiftlint:disable all", ""];

  for (const [schema, decls] of declsBySchema(ir)) {
    const out = [];
    for (const d of decls) {
      if (d.kind === "object") emitObject(d, out);
      else if (d.kind === "enum") emitEnum(d, out);
      else if (d.kind === "union") emitUnion(d, out);
      else if (d.kind === "alias") emitAlias(d, out);
      out.push("");
    }
    while (out.length && out[out.length - 1] === "") out.pop();
    files.set(`${target.outDir}/${upperCamel(schema)}.swift`, [...fileHeader(schemaRelOf(ir, schema)), ...wrap(out), ""].join("\n"));
  }

  const support = [...supportBody()];
  const registry = [
    "/// Root types of the generated schemas, by schema $id.",
    "public enum SchemaRegistry {",
    "    /// Root type of each schema that has one, keyed by the schema's $id.",
    "    public static var rootTypes: [String: any Codable.Type] {",
    "        [",
    ...ir.roots.filter((r) => r.rootType).map((r) => `            ${sString(r.id)}: ${r.rootType}.self,`),
    "        ]",
    "    }",
    "}",
  ];
  const supportFile = [...fileHeader(meta.manifestRel), ...(ns ? [`/// Namespace of the types generated from ${meta.manifestRel}.`, `public enum ${ns} {}`, ""] : []), ...wrap([...support, "", ...registry]), ""];
  files.set(`${target.outDir}/JSONValue.swift`, supportFile.join("\n"));
  return files;
}

function supportBody() {
  return `/// Any JSON value. Used for schemas marked x-codegen "json", open objects and extension members.
/// Integers that fit in Int64 decode as .integer, other numbers as .number.
public enum JSONValue: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    case integer(Int64)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int64.self) {
            self = .integer(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .integer(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }
}

/// Coding key for any member name (extra members, discriminators).
struct AnyCodingKey: CodingKey, Hashable, Sendable {
    var stringValue: String
    var intValue: Int?

    init(_ string: String) {
        self.stringValue = string
        self.intValue = nil
    }

    init?(stringValue: String) {
        self.init(stringValue)
    }

    init?(intValue: Int) {
        self.stringValue = String(intValue)
        self.intValue = intValue
    }
}

/// JSON kind of the value a decoder is positioned on (used by the generated unions).
enum JSONKind: Sendable, CustomStringConvertible {
    case null, bool, integer, number, string, array, object

    var description: String {
        switch self {
        case .null: return "null"
        case .bool: return "boolean"
        case .integer: return "integer"
        case .number: return "number"
        case .string: return "string"
        case .array: return "array"
        case .object: return "object"
        }
    }

    static func of(_ decoder: any Decoder) throws -> JSONKind {
        if (try? decoder.container(keyedBy: AnyCodingKey.self)) != nil { return .object }
        if (try? decoder.unkeyedContainer()) != nil { return .array }
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { return .null }
        if (try? container.decode(Bool.self)) != nil { return .bool }
        if (try? container.decode(Int64.self)) != nil { return .integer }
        if (try? container.decode(Double.self)) != nil { return .number }
        if (try? container.decode(String.self)) != nil { return .string }
        throw DecodingError.dataCorrupted(DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Not a JSON value"))
    }
}`.split("\n");
}
