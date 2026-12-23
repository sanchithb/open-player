// Kotlin emitter (kotlinx.serialization). Plain objects and enums use the serialization compiler
// plugin; unions, and objects that keep extra members, get a generated KSerializer that works on
// JsonElement (these types can only be (de)serialized with kotlinx.serialization.json.Json).
import { blockComment, declsBySchema, docLines, headerLine, resolveAlias, schemaRelOf } from "./emit-common.mjs";
import { KOTLIN_HARD_KEYWORDS, lowerCamel, noLeadingDigit, sanitizeIdentifier, uniqueIdentifiers, upperCamel, upperSnake } from "./naming.mjs";

const kString = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\u0000-\u001f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
const ident = (id) => (KOTLIN_HARD_KEYWORDS.has(id) ? `\`${id}\`` : id);
const UNION_CLASS = { boolean: "BooleanValue", integer: "IntegerValue", number: "NumberValue", string: "StringValue", array: "ArrayValue", object: "ObjectValue" };
const KIND_CONST = { null: "NULL", boolean: "BOOLEAN", integer: "INTEGER", number: "NUMBER", string: "STRING", array: "ARRAY", object: "OBJECT" };

export function emitKotlin(ir, target, meta) {
  const pkg = target.package;
  const files = new Map();
  const needsCustom = (d) => d.kind === "object" && !!d.additional;
  const serializerName = (d) => `${d.name}Serializer`;
  for (const d of ir.decls.values()) {
    if ((d.kind === "union" || needsCustom(d)) && ir.decls.has(serializerName(d))) {
      throw new Error(`${d.source}: generated serializer name ${serializerName(d)} collides with a type of the same name`);
    }
  }

  const kType = (t) => {
    switch (t.k) {
      case "string": return "String";
      case "integer": return "Long";
      case "number": return "Double";
      case "boolean": return "Boolean";
      case "json": return "JsonElement";
      case "jsonObject": return "JsonObject";
      case "ref": return t.name;
      case "array": return `List<${kType(t.items)}>`;
      case "map": return `Map<String, ${kType(t.values)}>`;
      case "nullable": return `${kType(t.inner)}?`;
      default: throw new Error(`kotlin: unknown type ${t.k}`);
    }
  };
  /** Serializer expression for a type (explicit, no reflection). */
  const kSer = (t) => {
    switch (t.k) {
      case "string": return "String.serializer()";
      case "integer": return "Long.serializer()";
      case "number": return "Double.serializer()";
      case "boolean": return "Boolean.serializer()";
      case "json": return "JsonElement.serializer()";
      case "jsonObject": return "JsonObject.serializer()";
      case "array": return `ListSerializer(${kSer(t.items)})`;
      case "map": return `MapSerializer(String.serializer(), ${kSer(t.values)})`;
      case "nullable": return `${kSer(t.inner)}.nullable`;
      case "ref": {
        const d = ir.decls.get(t.name);
        if (d.kind === "alias") return kSer(d.target);
        if (d.kind === "union" || needsCustom(d)) return serializerName(d);
        return `${d.name}.serializer()`;
      }
      default: throw new Error(`kotlin: unknown type ${t.k}`);
    }
  };
  const isNullable = (t) => t.k === "nullable" || resolveAlias(ir, t)?.k === "nullable";

  const kdoc = (lines, indent = "") => blockComment(lines, indent, [], { nested: true });

  const propIds = (d) => uniqueIdentifiers(
    d.properties.map((p) => p.jsonName),
    (n) => noLeadingDigit(lowerCamel(n)),
    (n) => sanitizeIdentifier(n),
    new Set(d.additional ? ["additionalProperties"] : []),
  );

  /**
   * JVM getter names must be unique within a class and must not be getClass(): "type" and "Type"
   * both compile to getType(). Returns, per member, the @get:JvmName to use or null.
   */
  function jvmGetterNames(ids) {
    const taken = new Set(["getClass"]);
    const getter = (id) => (/^is[^a-z]/.test(id) ? id : `get${id.charAt(0).toUpperCase()}${id.slice(1)}`);
    return ids.map((id) => {
      let g = getter(id);
      if (!taken.has(g)) { taken.add(g); return null; }
      while (taken.has(g)) g += "_";
      taken.add(g);
      return g;
    });
  }

  function emitObject(d, out) {
    const ids = propIds(d);
    const jvmNames = jvmGetterNames(ids);
    const supers = (d.variantOf ?? []).join(", ");
    const custom = needsCustom(d);
    out.push(...kdoc(docLines(d.doc)));
    out.push(custom ? `@Serializable(with = ${serializerName(d)}::class)` : "@Serializable");
    if (d.properties.length === 0 && !custom) {
      out.push(`public class ${d.name}${supers ? ` : ${supers}` : ""} {`);
      out.push(`    override fun equals(other: Any?): Boolean = other is ${d.name}`);
      out.push(`    override fun hashCode(): Int = ${kString(d.name)}.hashCode()`);
      out.push(`    override fun toString(): String = ${kString(`${d.name}()`)}`);
      out.push("}");
      return;
    }
    out.push(`public data class ${d.name}(`);
    d.properties.forEach((p, i) => {
      out.push(...kdoc(docLines(p.doc), "    "));
      if (!custom && ids[i] !== p.jsonName) out.push(`    @SerialName(${kString(p.jsonName)})`);
      if (jvmNames[i]) out.push(`    @get:JvmName(${kString(jvmNames[i])})`);
      const nullable = isNullable(p.type);
      const type = p.required ? kType(p.type) : nullable ? kType(p.type) : `${kType(p.type)}?`;
      const def = p.required ? "" : " = null";
      out.push(`    public val ${ident(ids[i])}: ${type}${def},`);
    });
    if (custom) {
      out.push(`    /** Members that the schema does not declare, kept verbatim (keys are the JSON names). */`);
      out.push(`    public val additionalProperties: Map<String, ${kType(d.additional)}> = emptyMap(),`);
    }
    out.push(`)${supers ? ` : ${supers}` : ""}`);
    if (custom) emitObjectSerializer(d, ids, out);
  }

  function emitObjectSerializer(d, ids, out) {
    const name = d.name;
    out.push("");
    out.push(`/** Serializer of [${name}]: declared members plus the extra members in additionalProperties. */`);
    out.push(`public object ${serializerName(d)} : KSerializer<${name}> {`);
    out.push(`    private val known: Set<String> = setOf(${d.properties.map((p) => kString(p.jsonName)).join(", ")})`);
    out.push(`    override val descriptor: SerialDescriptor = buildClassSerialDescriptor(${kString(`${pkg}.${name}`)})`);
    out.push("");
    out.push(`    override fun deserialize(decoder: Decoder): ${name} {`);
    out.push(`        val input = decoder.asJsonDecoder(${kString(name)})`);
    out.push(`        val obj = input.decodeJsonElement().asJsonObject(${kString(name)})`);
    out.push(`        val json = input.json`);
    out.push(`        return ${name}(`);
    d.properties.forEach((p, i) => {
      const base = p.type.k === "nullable" ? p.type.inner : p.type;
      const ser = kSer(base);
      let call;
      if (p.required && isNullable(p.type)) call = `obj.decodeRequiredNullable(json, ${kString(p.jsonName)}, ${ser}, ${kString(name)})`;
      else if (p.required) call = `obj.decodeRequired(json, ${kString(p.jsonName)}, ${ser}, ${kString(name)})`;
      else call = `obj.decodeOptional(json, ${kString(p.jsonName)}, ${ser})`;
      out.push(`            ${ident(ids[i])} = ${call},`);
    });
    out.push(`            additionalProperties = obj.extraMembers(known) { json.decodeFromJsonElement(${kSer(d.additional)}, it) },`);
    out.push("        )");
    out.push("    }");
    out.push("");
    out.push(`    override fun serialize(encoder: Encoder, value: ${name}) {`);
    out.push(`        val output = encoder.asJsonEncoder(${kString(name)})`);
    out.push(`        val json = output.json`);
    out.push("        output.encodeJsonElement(buildJsonObject {");
    d.properties.forEach((p, i) => {
      const base = p.type.k === "nullable" ? p.type.inner : p.type;
      const ser = kSer(base);
      const v = `value.${ident(ids[i])}`;
      if (p.required && !isNullable(p.type)) out.push(`            put(${kString(p.jsonName)}, json.encodeToJsonElement(${ser}, ${v}))`);
      else if (p.required) out.push(`            put(${kString(p.jsonName)}, ${v}?.let { json.encodeToJsonElement(${ser}, it) } ?: JsonNull)`);
      else out.push(`            ${v}?.let { put(${kString(p.jsonName)}, json.encodeToJsonElement(${ser}, it)) }`);
    });
    out.push(`            for ((key, member) in value.additionalProperties) put(key, json.encodeToJsonElement(${kSer(d.additional)}, member))`);
    out.push("        })");
    out.push("    }");
    out.push("}");
  }

  function emitEnum(d, out) {
    const lines = docLines(d.doc);
    out.push(...kdoc(lines));
    out.push("@Serializable");
    out.push(`public enum class ${d.name}(public val value: String) {`);
    const ids = uniqueIdentifiers(d.values.map((v) => v.value), (v) => noLeadingDigit(upperSnake(v)), (v) => sanitizeIdentifier(v).toUpperCase());
    d.values.forEach((v, i) => {
      out.push(...kdoc(v.doc?.description ? [v.doc.description] : [], "    "));
      out.push(`    @SerialName(${kString(v.value)})`);
      out.push(`    ${ident(ids[i])}(${kString(v.value)})${i === d.values.length - 1 ? ";" : ","}`);
    });
    out.push("}");
  }

  function emitUnion(d, out) {
    const lines = docLines(d.doc);
    if (d.tag) {
      if (lines.length) lines.push("");
      lines.push(`Tagged union: the member "${d.tag}" selects the variant; every variant implements this interface.`);
    }
    out.push(...kdoc(lines));
    out.push(`@Serializable(with = ${serializerName(d)}::class)`);
    if (d.tag) {
      out.push(`public sealed interface ${d.name}`);
    } else {
      out.push(`public sealed interface ${d.name} {`);
      for (const m of d.members) {
        const cls = memberClass(m);
        out.push(`    /** The JSON ${m.kinds.join(" or ")} alternative. */`);
        out.push(`    public data class ${cls}(public val value: ${kType(m.type)}) : ${d.name}`);
      }
      out.push("}");
    }
    out.push("");
    out.push(`/** Serializer of [${d.name}]. */`);
    out.push(`public object ${serializerName(d)} : KSerializer<${d.name}> {`);
    out.push(`    override val descriptor: SerialDescriptor = buildClassSerialDescriptor(${kString(`${pkg}.${d.name}`)})`);
    out.push("");
    out.push(`    override fun deserialize(decoder: Decoder): ${d.name} {`);
    out.push(`        val input = decoder.asJsonDecoder(${kString(d.name)})`);
    out.push("        val element = input.decodeJsonElement()");
    if (d.tag) {
      out.push(`        return when (val tag = element.discriminator(${kString(d.tag)}, ${kString(d.name)})) {`);
      for (const m of d.members) out.push(`            ${kString(m.tagValue)} -> input.json.decodeFromJsonElement(${kSer(m.type)}, element)`);
      out.push(`            else -> throw SerializationException(${kString(`${d.name}: unknown ${d.tag} `)} + tag)`);
      out.push("        }");
    } else {
      out.push("        return when (element.jsonKind()) {");
      for (const m of d.members) {
        const kinds = m.kinds.map((k) => `JsonKind.${KIND_CONST[k]}`).join(", ");
        out.push(`            ${kinds} -> ${d.name}.${memberClass(m)}(input.json.decodeFromJsonElement(${kSer(m.type)}, element))`);
      }
      out.push(`            else -> throw SerializationException(${kString(`${d.name}: unexpected JSON `)} + element.jsonKind())`);
      out.push("        }");
    }
    out.push("    }");
    out.push("");
    out.push(`    override fun serialize(encoder: Encoder, value: ${d.name}) {`);
    out.push("        when (value) {");
    for (const m of d.members) {
      if (d.tag) out.push(`            is ${m.type.name} -> encoder.encodeSerializableValue(${kSer(m.type)}, value)`);
      else out.push(`            is ${d.name}.${memberClass(m)} -> encoder.encodeSerializableValue(${kSer(m.type)}, value.value)`);
    }
    out.push("        }");
    out.push("    }");
    out.push("}");
  }

  const memberClass = (m) => UNION_CLASS[m.label] ?? `${upperCamel(m.label)}Value`;

  function emitAlias(d, out) {
    out.push(...kdoc(docLines(d.doc)));
    out.push(`public typealias ${d.name} = ${kType(d.target)}`);
  }

  const IMPORTS = [
    ["kotlinx.serialization.KSerializer", /\bKSerializer\b/],
    ["kotlinx.serialization.SerialName", /@SerialName\b/],
    ["kotlinx.serialization.Serializable", /@Serializable\b/],
    ["kotlinx.serialization.SerializationException", /\bSerializationException\b/],
    ["kotlinx.serialization.builtins.ListSerializer", /\bListSerializer\(/],
    ["kotlinx.serialization.builtins.MapSerializer", /\bMapSerializer\(/],
    ["kotlinx.serialization.builtins.nullable", /\.nullable\b/],
    ["kotlinx.serialization.builtins.serializer", /\b(String|Long|Double|Boolean)\.serializer\(\)/],
    ["kotlinx.serialization.descriptors.SerialDescriptor", /\bSerialDescriptor\b/],
    ["kotlinx.serialization.descriptors.buildClassSerialDescriptor", /\bbuildClassSerialDescriptor\(/],
    ["kotlinx.serialization.encoding.Decoder", /\bDecoder\b/],
    ["kotlinx.serialization.encoding.Encoder", /\bEncoder\b/],
    ["kotlinx.serialization.json.JsonElement", /\bJsonElement\b/],
    ["kotlinx.serialization.json.JsonNull", /\bJsonNull\b/],
    ["kotlinx.serialization.json.JsonObject", /\bJsonObject\b/],
    ["kotlinx.serialization.json.buildJsonObject", /\bbuildJsonObject\b/],
  ];
  const importsFor = (body) => IMPORTS.filter(([, re]) => re.test(body)).map(([imp]) => `import ${imp}`);

  for (const [schema, decls] of declsBySchema(ir)) {
    const out = [];
    for (const d of decls) {
      if (d.kind === "object") emitObject(d, out);
      else if (d.kind === "enum") emitEnum(d, out);
      else if (d.kind === "union") emitUnion(d, out);
      else if (d.kind === "alias") emitAlias(d, out);
      out.push("");
    }
    const body = out.join("\n");
    const text = [`// ${headerLine(schemaRelOf(ir, schema))}`, "", `package ${pkg}`, "", ...importsFor(body), "", body].join("\n").replace(/\n+$/, "\n");
    files.set(`${target.outDir}/${upperCamel(schema)}.kt`, text);
  }
  files.set(`${target.outDir}/JsonSupport.kt`, supportFile(pkg, headerLine(meta.manifestRel)));
  files.set(`${target.outDir}/SchemaRegistry.kt`, registryFile(ir, pkg, headerLine(meta.manifestRel), kSer));
  return files;
}

function supportFile(pkg, header) {
  return `// ${header}

package ${pkg}

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** JSON kind of a value, used by the generated union serializers. */
internal enum class JsonKind { NULL, BOOLEAN, INTEGER, NUMBER, STRING, ARRAY, OBJECT }

internal fun JsonElement.jsonKind(): JsonKind = when (this) {
    is JsonNull -> JsonKind.NULL
    is JsonObject -> JsonKind.OBJECT
    is JsonArray -> JsonKind.ARRAY
    is JsonPrimitive -> when {
        isString -> JsonKind.STRING
        content == "true" || content == "false" -> JsonKind.BOOLEAN
        content.any { it == '.' || it == 'e' || it == 'E' } -> JsonKind.NUMBER
        else -> JsonKind.INTEGER
    }
}

internal fun Decoder.asJsonDecoder(type: String): JsonDecoder =
    this as? JsonDecoder ?: throw SerializationException("$type can only be decoded from JSON (kotlinx.serialization.json.Json)")

internal fun Encoder.asJsonEncoder(type: String): JsonEncoder =
    this as? JsonEncoder ?: throw SerializationException("$type can only be encoded to JSON (kotlinx.serialization.json.Json)")

internal fun JsonElement.asJsonObject(type: String): JsonObject =
    this as? JsonObject ?: throw SerializationException("$type: expected a JSON object, found $this")

/** Value of the string member that selects the variant of a tagged union. */
internal fun JsonElement.discriminator(property: String, type: String): String {
    val member = asJsonObject(type)[property] ?: throw SerializationException("$type: member \\"$property\\" is missing")
    if (member !is JsonPrimitive || !member.isString) throw SerializationException("$type: member \\"$property\\" must be a string")
    return member.content
}

internal fun <T> JsonObject.decodeRequired(json: Json, name: String, serializer: KSerializer<T>, type: String): T {
    val member = this[name] ?: throw SerializationException("$type: required member \\"$name\\" is missing")
    return json.decodeFromJsonElement(serializer, member)
}

internal fun <T : Any> JsonObject.decodeRequiredNullable(json: Json, name: String, serializer: KSerializer<T>, type: String): T? {
    val member = this[name] ?: throw SerializationException("$type: required member \\"$name\\" is missing")
    return if (member is JsonNull) null else json.decodeFromJsonElement(serializer, member)
}

internal fun <T : Any> JsonObject.decodeOptional(json: Json, name: String, serializer: KSerializer<T>): T? {
    val member = this[name] ?: return null
    return if (member is JsonNull) null else json.decodeFromJsonElement(serializer, member)
}

internal inline fun <T> JsonObject.extraMembers(known: Set<String>, decode: (JsonElement) -> T): Map<String, T> {
    val out = LinkedHashMap<String, T>()
    for ((key, member) in this) if (key !in known) out[key] = decode(member)
    return out
}
`;
}

function registryFile(ir, pkg, header, kSer) {
  const rows = ir.roots.filter((r) => r.rootType).map((r) => `        ${kString(r.id)} to ${kSer({ k: "ref", name: r.rootType })},`);
  return `// ${header}

package ${pkg}

import kotlinx.serialization.KSerializer

/** Root types of the generated schemas, by schema $id. */
public object SchemaRegistry {
    /** Serializer of the root type of each schema that has one, keyed by the schema's $id. */
    public val rootSerializers: Map<String, KSerializer<*>> = mapOf(
${rows.join("\n")}
    )
}
`;
}
