// Identifier rules shared by the generators (tools/schema-tools/README.md, "Naming").
// JSON names are never changed on the wire; only the generated identifiers follow these rules.

/** Splits a JSON name or enum value into words: separators, camel humps and acronyms. */
export function words(raw) {
  const out = [];
  for (const token of String(raw).split(/[^A-Za-z0-9]+/)) {
    if (!token) continue;
    const spaced = token
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
    for (const w of spaced.split(" ")) if (w) out.push(w);
  }
  return out;
}

const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const capWord = (w) => (/^[A-Z0-9]+$/.test(w) ? cap(w.toLowerCase()) : cap(w));

/** Joins words; two digit-adjacent words keep an underscore so "1.4" does not become "14". */
function join(parts) {
  let s = "";
  for (const p of parts) {
    if (s && /[0-9]$/.test(s) && /^[0-9]/.test(p)) s += "_";
    s += p;
  }
  return s;
}

/** lowerCamelCase. A name that already is lowerCamelCase is kept verbatim ("maxMemoryMB"). */
export function lowerCamel(raw) {
  if (/^[a-z][A-Za-z0-9]*$/.test(raw)) return raw;
  const ws = words(raw);
  if (!ws.length) return "";
  return join([ws[0].toLowerCase(), ...ws.slice(1).map(capWord)]);
}

/** UpperCamelCase. A name that already is camelCase only gets its first letter upper-cased. */
export function upperCamel(raw) {
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(raw)) return cap(raw);
  return join(words(raw).map(capWord));
}

export const snake = (raw) => words(raw).map((w) => w.toLowerCase()).join("_");
export const upperSnake = (raw) => snake(raw).toUpperCase();

/** Prefixes "_" when an identifier would start with a digit; returns "_" for an empty one. */
export const noLeadingDigit = (id) => (id === "" ? "_" : /^[0-9]/.test(id) ? `_${id}` : id);

export const isJsIdentifier = (s) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);

// ---------------------------------------------------------------------------------------------
// Reserved words. Hard keywords make a member unusable as written; the emitters escape them.

export const KOTLIN_HARD_KEYWORDS = new Set([
  "as", "break", "class", "continue", "do", "else", "false", "for", "fun", "if", "in", "interface", "is",
  "null", "object", "package", "return", "super", "this", "throw", "true", "try", "typealias", "typeof",
  "val", "var", "when", "while",
]);

export const SWIFT_KEYWORDS = new Set([
  "associatedtype", "class", "deinit", "enum", "extension", "fileprivate", "func", "import", "init", "inout",
  "internal", "let", "open", "operator", "private", "precedencegroup", "protocol", "public", "rethrows",
  "static", "struct", "subscript", "typealias", "var", "break", "case", "catch", "continue", "default",
  "defer", "do", "else", "fallthrough", "for", "guard", "if", "in", "repeat", "return", "throw", "switch",
  "where", "while", "Any", "as", "await", "false", "is", "nil", "self", "Self", "super", "throws", "true",
  "try", "Type", "Protocol", "some", "any", "async", "consume", "copy", "borrowing", "consuming", "discard",
  "each", "macro", "package", "isolated", "nonisolated",
]);

export const CPP_KEYWORDS = new Set([
  "alignas", "alignof", "and", "and_eq", "asm", "auto", "bitand", "bitor", "bool", "break", "case", "catch",
  "char", "char8_t", "char16_t", "char32_t", "class", "compl", "concept", "const", "consteval", "constexpr",
  "constinit", "const_cast", "continue", "co_await", "co_return", "co_yield", "decltype", "default", "delete",
  "do", "double", "dynamic_cast", "else", "enum", "explicit", "export", "extern", "false", "float", "for",
  "friend", "goto", "if", "import", "inline", "int", "long", "module", "mutable", "namespace", "new",
  "noexcept", "not", "not_eq", "nullptr", "operator", "or", "or_eq", "private", "protected", "public",
  "register", "reinterpret_cast", "requires", "return", "short", "signed", "sizeof", "static",
  "static_assert", "static_cast", "struct", "switch", "template", "this", "thread_local", "throw", "true",
  "try", "typedef", "typeid", "typename", "union", "unsigned", "using", "virtual", "void", "volatile",
  "wchar_t", "while", "xor", "xor_eq", "final", "override",
  // Common macros of C/POSIX/Windows headers that break identifiers in practice.
  "errno", "assert", "min", "max", "major", "minor", "linux", "unix", "stdin", "stdout", "stderr",
  "TRUE", "FALSE", "NULL", "EOF", "DELETE", "ERROR", "IN", "OUT", "OPTIONAL", "VOID",
]);

/**
 * Type names that would shadow or collide with standard types in at least one target language.
 * A schema title (or derived name) in this list is a generation error: choose another title or map
 * the name with "typeNames" in the codegen manifest.
 */
export const FORBIDDEN_TYPE_NAMES = new Set([
  // Kotlin / JVM
  "Any", "Unit", "Nothing", "String", "Int", "Long", "Double", "Float", "Boolean", "Char", "Byte", "Short",
  "Number", "Array", "List", "Map", "Set", "Pair", "Triple", "Result", "Error", "Exception", "Throwable",
  "Comparable", "Enum", "Annotation", "Deprecated", "Serializable", "Transient", "Json", "JsonElement",
  "JsonObject", "JsonArray", "JsonPrimitive", "JsonNull", "KSerializer",
  // Swift
  "Bool", "Character", "Dictionary", "Optional", "Data", "Date", "URL", "UUID", "Codable", "Decodable",
  "Encodable", "Decoder", "Encoder", "CodingKey", "Hashable", "Equatable", "Sendable", "Never", "Void",
  "Type", "Protocol", "Self", "AnyObject", "Range", "Sequence", "Collection", "Identifiable",
  // Names used by the generated support code
  "JsonValue", "JSONValue", "JSONObject", "AnyCodingKey", "SchemaRegistry", "RootType", "JsonKind",
]);

export function assertValidTypeName(name, where) {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) {
    throw new Error(`${where}: type name "${name}" is not PascalCase ([A-Z][A-Za-z0-9]*). Fix the schema title or map it with "typeNames" in the codegen manifest.`);
  }
  if (FORBIDDEN_TYPE_NAMES.has(name)) {
    throw new Error(`${where}: type name "${name}" collides with a standard or support type in a target language. Choose another title or map it with "typeNames" in the codegen manifest.`);
  }
}

/**
 * Assigns unique identifiers to the members of one type. `idiomatic(jsonName)` gives the preferred
 * identifier; on a collision the later member keeps its JSON name verbatim (sanitised), and only if
 * that still collides gets a numeric suffix. Returns identifiers in input order.
 */
export function uniqueIdentifiers(jsonNames, idiomatic, sanitize, reserved = new Set()) {
  const used = new Set(reserved);
  return jsonNames.map((n) => {
    let id = idiomatic(n);
    if (used.has(id)) id = sanitize(n);
    if (used.has(id)) {
      let i = 2;
      while (used.has(`${id}_${i}`)) i++;
      id = `${id}_${i}`;
    }
    used.add(id);
    return id;
  });
}

/** Replaces every character that is not [A-Za-z0-9_] with "_" and avoids a leading digit. */
export const sanitizeIdentifier = (raw) => noLeadingDigit(String(raw).replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+(?=[A-Za-z])/, ""));
