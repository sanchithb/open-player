// C++20 emitter (nlohmann/json). Header-only: aggregates with to_json/from_json found by ADL.
// Unions are a struct holding a std::variant (one alternative per JSON kind, or per tag value),
// so two unions with the same alternatives stay distinct types.
import { declsBySchema, docLines, headerLine, lineComment, resolveAlias, schemaRelOf, topoSort } from "./emit-common.mjs";
import { CPP_KEYWORDS, noLeadingDigit, sanitizeIdentifier, snake, uniqueIdentifiers, upperCamel } from "./naming.mjs";

const cString = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\u0000-\u001f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`)}"`;
const memberId = (id) => (CPP_KEYWORDS.has(id) ? `${id}_` : id);
const KIND_TEST = { boolean: "j.is_boolean()", integer: "j.is_number_integer()", number: "j.is_number()", string: "j.is_string()", array: "j.is_array()", object: "j.is_object()" };
const RESERVED_FILES = new Set(["schema_support", "schema_registry", "schemas"]);

export function emitCpp(ir, target, meta) {
  const ns = target.namespace;
  const inc = target.includePrefix;
  const files = new Map();
  if (ir.decls.has("DecodeError")) throw new Error(`type name DecodeError is reserved by the C++ support code`);

  const cType = (t) => {
    switch (t.k) {
      case "string": return "std::string";
      case "integer": return "std::int64_t";
      case "number": return "double";
      case "boolean": return "bool";
      case "json":
      case "jsonObject": return "nlohmann::json";
      case "ref": return t.name;
      case "array": return `std::vector<${cType(t.items)}>`;
      case "map": return `std::map<std::string, ${cType(t.values)}>`;
      case "nullable": return `std::optional<${cType(t.inner)}>`;
      default: throw new Error(`cpp: unknown type ${t.k}`);
    }
  };
  const isNullable = (t) => t.k === "nullable" || resolveAlias(ir, t)?.k === "nullable";
  const withoutNull = (t) => (t.k === "nullable" ? t.inner : t);
  const doc = (lines, indent = "") => lineComment(lines, indent);
  const fileOf = (schema) => snake(schema);
  for (const s of ir.schemas) if (RESERVED_FILES.has(fileOf(s.name))) throw new Error(`schema name ${s.name} collides with the generated C++ support header ${fileOf(s.name)}.hpp`);

  /**
   * Declarations that must be complete before the type `self` can hold a value of type t. Vector element types
   * count too: the standard allows std::vector<Incomplete> as a member, but clang with libstdc++ 15 (C++20, constexpr
   * vector) instantiates the vector's members where the holder's definition ends and rejects an element type that is
   * still incomplete there, so element types are declared first. The one exception is a vector of the holder itself
   * (a tree node's children): the holder is complete where its own definition ends. Recursion is therefore supported
   * only as a type holding a vector of itself; anything else is a cycle that topoSort reports.
   */
  const strongDeps = (t, self, out = new Set(), inArray = false) => {
    if (!t) return out;
    if (t.k === "ref") {
      if (!(inArray && t.name === self)) out.add(t.name);
      return out;
    }
    if (t.k === "array") return strongDeps(t.items, self, out, true);
    if (t.k === "map") return strongDeps(t.values, self, out, false);
    if (t.k === "nullable") return strongDeps(t.inner, self, out, inArray);
    return out;
  };
  const declDeps = (d) => {
    const out = new Set();
    if (d.kind === "object") {
      for (const p of d.properties) strongDeps(p.type, d.name, out);
      strongDeps(d.additional, d.name, out);
    } else if (d.kind === "union") for (const m of d.members) strongDeps(m.type, d.name, out);
    else if (d.kind === "alias") strongDeps(d.target, d.name, out);
    return out;
  };

  const memberIds = (d) => uniqueIdentifiers(
    d.properties.map((p) => p.jsonName),
    (n) => memberId(noLeadingDigit(snake(n))),
    (n) => memberId(sanitizeIdentifier(n)),
    new Set(d.additional ? ["additional_properties"] : []),
  );

  function emitObject(d, out) {
    const ids = memberIds(d);
    out.push(...doc(docLines(d.doc)));
    out.push(`struct ${d.name} {`);
    d.properties.forEach((p, i) => {
      out.push(...doc(docLines(p.doc), "    "));
      const optional = !p.required && !isNullable(p.type);
      const type = optional ? `std::optional<${cType(p.type)}>` : cType(p.type);
      const init = optional || isNullable(p.type) ? "" : "{}";
      out.push(`    ${type} ${ids[i]}${init};`);
    });
    if (d.additional) {
      out.push("    /// Members that the schema does not declare, kept verbatim (keys are the JSON names).");
      out.push(`    std::map<std::string, ${cType(d.additional)}> additional_properties;`);
    }
    if (d.properties.length || d.additional) out.push("");
    out.push(`    bool operator==(const ${d.name}&) const = default;`);
    out.push("};");
  }

  function defineObject(d, out) {
    const ids = memberIds(d);
    const empty = !d.properties.length && !d.additional;
    out.push(`inline void to_json(nlohmann::json& j, const ${d.name}& ${empty ? "/*x*/" : "x"}) {`);
    out.push("    j = nlohmann::json::object();");
    d.properties.forEach((p, i) => {
      const key = cString(p.jsonName);
      if (p.required) out.push(`    j[${key}] = detail::write(x.${ids[i]});`);
      else out.push(`    if (x.${ids[i]}) j[${key}] = detail::write(*x.${ids[i]});`);
    });
    if (d.additional) out.push("    for (const auto& [key, value] : x.additional_properties) j[key] = detail::write(value);");
    out.push("}");
    out.push("");
    out.push(`inline void from_json(const nlohmann::json& j, ${d.name}& ${empty ? "/*x*/" : "x"}) {`);
    out.push(`    detail::expect_object(j, ${cString(d.name)});`);
    d.properties.forEach((p, i) => {
      const key = cString(p.jsonName);
      const base = cType(withoutNull(p.type));
      if (p.required && isNullable(p.type)) out.push(`    x.${ids[i]} = detail::read_required_nullable<${base}>(j, ${key}, ${cString(d.name)});`);
      else if (p.required) out.push(`    x.${ids[i]} = detail::read_required<${base}>(j, ${key}, ${cString(d.name)});`);
      else out.push(`    x.${ids[i]} = detail::read_optional<${base}>(j, ${key});`);
    });
    if (d.additional) {
      const known = d.properties.map((p) => cString(p.jsonName));
      out.push(`    static constexpr std::array<std::string_view, ${known.length}> known{${known.join(", ")}};`);
      out.push("    x.additional_properties.clear();");
      out.push("    for (auto it = j.begin(); it != j.end(); ++it) {");
      out.push("        if (std::find(known.begin(), known.end(), it.key()) == known.end()) {");
      out.push(`            x.additional_properties.emplace(it.key(), detail::read<${cType(d.additional)}>(it.value()));`);
      out.push("        }");
      out.push("    }");
    }
    out.push("}");
  }

  const enumIds = (d) => uniqueIdentifiers(d.values.map((v) => v.value), (v) => `k${upperCamel(v) || "Empty"}`, (v) => `k${sanitizeIdentifier(v)}`);

  function emitEnum(d, out) {
    const ids = enumIds(d);
    out.push(...doc(docLines(d.doc)));
    out.push(`enum class ${d.name} {`);
    d.values.forEach((v, i) => {
      const vd = v.doc?.description ? ` ///< ${v.doc.description}` : "";
      out.push(`    ${ids[i]},${vd}`);
    });
    out.push("};");
  }

  function defineEnum(d, out) {
    const ids = enumIds(d);
    out.push(`/// JSON text of a ${d.name} value.`);
    out.push(`inline std::string_view to_string(${d.name} value) noexcept {`);
    out.push("    switch (value) {");
    d.values.forEach((v, i) => out.push(`    case ${d.name}::${ids[i]}: return ${cString(v.value)};`));
    out.push("    }");
    out.push("    return {};");
    out.push("}");
    out.push("");
    out.push(`inline void to_json(nlohmann::json& j, const ${d.name}& x) {`);
    out.push("    j = std::string(to_string(x));");
    out.push("}");
    out.push("");
    out.push(`inline void from_json(const nlohmann::json& j, ${d.name}& x) {`);
    out.push(`    const std::string& text = detail::expect_string(j, ${cString(d.name)});`);
    d.values.forEach((v, i) => out.push(`    if (text == ${cString(v.value)}) { x = ${d.name}::${ids[i]}; return; }`));
    out.push(`    detail::fail(${cString(d.name)}, "unknown value \\"" + text + "\\"");`);
    out.push("}");
  }

  function emitUnion(d, out) {
    const lines = docLines(d.doc);
    if (d.tag) {
      if (lines.length) lines.push("");
      lines.push(`Tagged union: the member "${d.tag}" selects the variant.`);
    } else {
      if (lines.length) lines.push("");
      lines.push(`Alternatives by JSON kind: ${d.members.map((m) => `${m.kinds.join("/")} -> ${cType(m.type)}`).join("; ")}.`);
    }
    out.push(...doc(lines));
    out.push(`struct ${d.name} {`);
    out.push(`    std::variant<${d.members.map((m) => cType(m.type)).join(", ")}> value;`);
    out.push("");
    out.push(`    bool operator==(const ${d.name}&) const = default;`);
    out.push("};");
  }

  function defineUnion(d, out) {
    out.push(`inline void to_json(nlohmann::json& j, const ${d.name}& x) {`);
    out.push("    std::visit([&j](const auto& value) { j = detail::write(value); }, x.value);");
    out.push("}");
    out.push("");
    out.push(`inline void from_json(const nlohmann::json& j, ${d.name}& x) {`);
    if (d.tag) {
      out.push(`    const std::string tag = detail::discriminator(j, ${cString(d.tag)}, ${cString(d.name)});`);
      d.members.forEach((m, i) => out.push(`    if (tag == ${cString(m.tagValue)}) { x.value.emplace<${i}>(detail::read<${cType(m.type)}>(j)); return; }`));
      out.push(`    detail::fail(${cString(d.name)}, "unknown ${d.tag} \\"" + tag + "\\"");`);
    } else {
      d.members.forEach((m, i) => {
        const test = m.kinds.includes("number") ? KIND_TEST.number : m.kinds.map((k) => KIND_TEST[k]).join(" || ");
        out.push(`    if (${test}) { x.value.emplace<${i}>(detail::read<${cType(m.type)}>(j)); return; }`);
      });
      out.push(`    detail::fail(${cString(d.name)}, std::string("unexpected JSON ") + j.type_name());`);
    }
    out.push("}");
  }

  function emitAlias(d, out) {
    out.push(...doc(docLines(d.doc)));
    out.push(`using ${d.name} = ${cType(d.target)};`);
  }

  const bySchema = declsBySchema(ir);
  for (const [schema, decls] of bySchema) {
    const ordered = topoSort(decls, (d) => [...declDeps(d)].filter((n) => ir.decls.get(n).home === schema), `C++ declaration order in ${schemaRelOf(ir, schema)}`);
    const foreign = new Set();
    for (const d of decls) for (const n of declDeps(d)) if (ir.decls.get(n).home !== schema) foreign.add(ir.decls.get(n).home);
    for (const d of decls) {
      const refs = new Set();
      const walk = (t) => { if (!t) return; if (t.k === "ref") refs.add(t.name); if (t.k === "array") walk(t.items); if (t.k === "map") walk(t.values); if (t.k === "nullable") walk(t.inner); };
      if (d.kind === "object") { d.properties.forEach((p) => walk(p.type)); walk(d.additional); }
      if (d.kind === "union") d.members.forEach((m) => walk(m.type));
      if (d.kind === "alias") walk(d.target);
      for (const n of refs) if (ir.decls.get(n).home !== schema) foreign.add(ir.decls.get(n).home);
    }
    const structs = decls.filter((d) => d.kind === "object" || d.kind === "union");
    const out = [];
    out.push(`// ${headerLine(schemaRelOf(ir, schema))}`);
    out.push("#pragma once");
    out.push("");
    out.push(`#include "${inc}/schema_support.hpp"`);
    for (const h of [...foreign].sort()) out.push(`#include "${inc}/${fileOf(h)}.hpp"`);
    out.push("");
    out.push(`namespace ${ns} {`);
    out.push("");
    if (structs.length) {
      for (const d of structs) out.push(`struct ${d.name};`);
      out.push("");
    }
    for (const d of ordered) {
      if (d.kind === "object") emitObject(d, out);
      else if (d.kind === "enum") emitEnum(d, out);
      else if (d.kind === "union") emitUnion(d, out);
      else if (d.kind === "alias") emitAlias(d, out);
      out.push("");
    }
    const withFns = decls.filter((d) => d.kind !== "alias");
    for (const d of withFns) {
      out.push(`void to_json(nlohmann::json& j, const ${d.name}& x);`);
      out.push(`void from_json(const nlohmann::json& j, ${d.name}& x);`);
    }
    if (withFns.length) out.push("");
    for (const d of withFns) {
      if (d.kind === "object") defineObject(d, out);
      else if (d.kind === "enum") defineEnum(d, out);
      else if (d.kind === "union") defineUnion(d, out);
      out.push("");
    }
    out.push(`}  // namespace ${ns}`);
    files.set(`${target.outDir}/${fileOf(schema)}.hpp`, out.join("\n") + "\n");
  }

  const header = headerLine(meta.manifestRel);
  files.set(`${target.outDir}/schema_support.hpp`, supportHeader(ns, header));
  const registry = [
    `// ${header}`,
    "#pragma once",
    "",
    ...[...bySchema.keys()].map((s) => `#include "${inc}/${fileOf(s)}.hpp"`),
    "",
    "#include <string_view>",
    "#include <type_traits>",
    "",
    `namespace ${ns} {`,
    "",
    "/// Calls f(std::type_identity<T>{}, schema_id, type_name) for the root type T of every schema that has one.",
    "template <class F>",
    "void for_each_root_type(F&& f) {",
    ...ir.roots.filter((r) => r.rootType).map((r) => `    f(std::type_identity<${r.rootType}>{}, std::string_view{${cString(r.id)}}, std::string_view{${cString(r.rootType)}});`),
    "}",
    "",
    `}  // namespace ${ns}`,
    "",
  ];
  if (!ir.roots.some((r) => r.rootType)) registry.splice(registry.indexOf("void for_each_root_type(F&& f) {") + 1, 0, "    (void)f;");
  files.set(`${target.outDir}/schema_registry.hpp`, registry.join("\n"));
  files.set(`${target.outDir}/schemas.hpp`, [`// ${header}`, "#pragma once", "", "// Every generated header, plus for_each_root_type.", `#include "${inc}/schema_registry.hpp"`, ""].join("\n"));
  return files;
}

function supportHeader(ns, header) {
  return `// ${header}
#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

#include <nlohmann/json.hpp>

namespace ${ns} {

/// Thrown by from_json when a document does not have the shape of the generated type.
/// (Value constraints such as patterns and ranges are checked by the JSON Schema validator, not here.)
struct DecodeError : std::runtime_error {
    using std::runtime_error::runtime_error;
};

namespace detail {

template <class T>
struct is_optional : std::false_type {};
template <class T>
struct is_optional<std::optional<T>> : std::true_type {};
template <class T>
struct is_vector : std::false_type {};
template <class T, class A>
struct is_vector<std::vector<T, A>> : std::true_type {};
template <class T>
struct is_string_map : std::false_type {};
template <class T, class C, class A>
struct is_string_map<std::map<std::string, T, C, A>> : std::true_type {};

[[noreturn]] inline void fail(std::string_view type, const std::string& what) {
    throw DecodeError(std::string(type) + ": " + what);
}

inline void expect_object(const nlohmann::json& j, std::string_view type) {
    if (!j.is_object()) fail(type, std::string("expected a JSON object, found ") + j.type_name());
}

inline const std::string& expect_string(const nlohmann::json& j, std::string_view type) {
    if (!j.is_string()) fail(type, std::string("expected a JSON string, found ") + j.type_name());
    return j.get_ref<const std::string&>();
}

/// Decodes a value; generated types are decoded with their from_json (found by ADL).
template <class T>
T read(const nlohmann::json& j) {
    if constexpr (std::is_same_v<T, nlohmann::json>) {
        return j;
    } else if constexpr (std::is_same_v<T, std::string>) {
        return expect_string(j, "string");
    } else if constexpr (std::is_same_v<T, bool>) {
        if (!j.is_boolean()) fail("boolean", std::string("expected a JSON boolean, found ") + j.type_name());
        return j.get<bool>();
    } else if constexpr (std::is_same_v<T, std::int64_t>) {
        if (!j.is_number_integer()) fail("integer", std::string("expected a JSON integer, found ") + j.type_name());
        return j.get<std::int64_t>();
    } else if constexpr (std::is_same_v<T, double>) {
        if (!j.is_number()) fail("number", std::string("expected a JSON number, found ") + j.type_name());
        return j.get<double>();
    } else if constexpr (is_optional<T>::value) {
        if (j.is_null()) return T{};
        return T{read<typename T::value_type>(j)};
    } else if constexpr (is_vector<T>::value) {
        if (!j.is_array()) fail("array", std::string("expected a JSON array, found ") + j.type_name());
        T out;
        out.reserve(j.size());
        for (const auto& element : j) out.push_back(read<typename T::value_type>(element));
        return out;
    } else if constexpr (is_string_map<T>::value) {
        expect_object(j, "map");
        T out;
        for (auto it = j.begin(); it != j.end(); ++it) out.emplace(it.key(), read<typename T::mapped_type>(it.value()));
        return out;
    } else {
        T out{};
        from_json(j, out);
        return out;
    }
}

/// Encodes a value; generated types are encoded with their to_json (found by ADL).
template <class T>
nlohmann::json write(const T& value) {
    if constexpr (std::is_same_v<T, nlohmann::json>) {
        return value;
    } else if constexpr (std::is_same_v<T, std::string> || std::is_same_v<T, bool> || std::is_same_v<T, std::int64_t> || std::is_same_v<T, double>) {
        return nlohmann::json(value);
    } else if constexpr (is_optional<T>::value) {
        if (!value) return nlohmann::json(nullptr);
        return write(*value);
    } else if constexpr (is_vector<T>::value) {
        nlohmann::json out = nlohmann::json::array();
        for (const auto& element : value) out.push_back(write<typename T::value_type>(element));
        return out;
    } else if constexpr (is_string_map<T>::value) {
        nlohmann::json out = nlohmann::json::object();
        for (const auto& [key, element] : value) out[key] = write(element);
        return out;
    } else {
        nlohmann::json out;
        to_json(out, value);
        return out;
    }
}

template <class T>
T read_required(const nlohmann::json& j, const char* key, std::string_view type) {
    const auto it = j.find(key);
    if (it == j.end()) fail(type, std::string("required member \\"") + key + "\\" is missing");
    return read<T>(*it);
}

template <class T>
std::optional<T> read_required_nullable(const nlohmann::json& j, const char* key, std::string_view type) {
    const auto it = j.find(key);
    if (it == j.end()) fail(type, std::string("required member \\"") + key + "\\" is missing");
    if (it->is_null()) return std::nullopt;
    return read<T>(*it);
}

template <class T>
std::optional<T> read_optional(const nlohmann::json& j, const char* key) {
    const auto it = j.find(key);
    if (it == j.end() || it->is_null()) return std::nullopt;
    return read<T>(*it);
}

/// Value of the string member that selects the variant of a tagged union.
inline std::string discriminator(const nlohmann::json& j, const char* key, std::string_view type) {
    expect_object(j, type);
    const auto it = j.find(key);
    if (it == j.end()) fail(type, std::string("member \\"") + key + "\\" is missing");
    if (!it->is_string()) fail(type, std::string("member \\"") + key + "\\" must be a string");
    return it->get<std::string>();
}

}  // namespace detail
}  // namespace ${ns}
`;
}
