package dev.openplayer.core.util

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * JSON helpers over kotlinx.serialization [JsonElement] with the semantics of packages/js/core/src/util/json.ts:
 * plain-object test, deep equality with JSON semantics, RFC 6901 JSON Pointers and RFC 8785 canonical JSON.
 *
 * Convention used by the whole core: a Kotlin `null` JsonElement means "undefined" (absent member), while
 * [JsonNull] is the JSON value null.
 */
public object JsonUtil {
    /** Lenient-enough parser for documents read from disk or the wire. */
    public val json: Json = Json { isLenient = false; allowSpecialFloatingPointValues = false }

    public fun parse(text: String): JsonElement = json.parseToJsonElement(text)

    public fun stringify(e: JsonElement): String = e.toString()
}

public val EMPTY_OBJECT: JsonObject = JsonObject(emptyMap())
public val EMPTY_ARRAY: JsonArray = JsonArray(emptyList())

/** JSON number with the ECMAScript spelling; non-finite numbers become null (as JSON.stringify does). */
public fun jsonNum(d: Double): JsonElement = if (d.isFinite()) JsonPrimitive(JsNum(d)) else JsonNull

public fun jsonNum(n: Int): JsonElement = JsonPrimitive(n)

public fun jsonNum(n: Long): JsonElement = JsonPrimitive(n)

public fun jsonStr(s: String?): JsonElement = if (s == null) JsonNull else JsonPrimitive(s)

public fun jsonBool(b: Boolean): JsonElement = JsonPrimitive(b)

/** Builds a JsonObject; members whose value is Kotlin null (undefined) are dropped. */
public fun jsonObjectOf(vararg members: Pair<String, JsonElement?>): JsonObject {
    val m = LinkedHashMap<String, JsonElement>()
    for ((k, v) in members) if (v != null) m[k] = v
    return JsonObject(m)
}

public fun jsonArrayOf(items: List<JsonElement>): JsonArray = JsonArray(items)

public fun stringArray(items: List<String>): JsonArray = JsonArray(items.map { JsonPrimitive(it) })

// ---------------------------------------------------------------- type tests (JavaScript typeof semantics)

public fun JsonElement?.isObject(): Boolean = this is JsonObject

public fun JsonElement?.asObject(): JsonObject? = this as? JsonObject

public fun JsonElement?.asArray(): JsonArray? = this as? JsonArray

/** The string value when this is a JSON string, else null. */
public fun JsonElement?.asString(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/** The number when this is a JSON number (typeof === "number"), else null. */
public fun JsonElement?.asNumber(): Double? {
    val p = this as? JsonPrimitive ?: return null
    if (p.isString || p is JsonNull) return null
    if (p.content == "true" || p.content == "false") return null
    return p.content.toDoubleOrNull()
}

/** The boolean when this is a JSON boolean, else null. */
public fun JsonElement?.asBoolean(): Boolean? {
    val p = this as? JsonPrimitive ?: return null
    if (p.isString || p is JsonNull) return null
    return p.booleanOrNull
}

public fun JsonElement?.isNumber(): Boolean = asNumber() != null

public fun JsonElement?.isTrue(): Boolean = asBoolean() == true

/** `obj[key]` as an object, or an empty object (the TS `isPlainObject(x) ? x : {}` idiom). */
public fun JsonObject.section(key: String): JsonObject = this[key] as? JsonObject ?: EMPTY_OBJECT

// ---------------------------------------------------------------- equality

/** Deep equality with JSON semantics: arrays ordered, member order irrelevant, numbers compared numerically. */
public fun jsonEquals(a: JsonElement?, b: JsonElement?): Boolean {
    if (a == null || b == null) return a == null && b == null
    if (a is JsonNull || b is JsonNull) return a is JsonNull && b is JsonNull
    if (a is JsonArray) {
        if (b !is JsonArray || a.size != b.size) return false
        for (i in a.indices) if (!jsonEquals(a[i], b[i])) return false
        return true
    }
    if (a is JsonObject) {
        if (b !is JsonObject || a.size != b.size) return false
        for ((k, v) in a) if (!b.containsKey(k) || !jsonEquals(v, b[k])) return false
        return true
    }
    if (b is JsonArray || b is JsonObject) return false
    val pa = a as JsonPrimitive
    val pb = b as JsonPrimitive
    if (pa.isString || pb.isString) return pa.isString && pb.isString && pa.content == pb.content
    val na = a.asNumber()
    val nb = b.asNumber()
    if (na != null || nb != null) return na != null && nb != null && na == nb
    return pa.content == pb.content
}

// ---------------------------------------------------------------- JSON Pointer (RFC 6901)

public object Pointer {
    public fun escape(token: String): String = token.replace("~", "~0").replace("/", "~1")

    public fun unescape(token: String): String = token.replace("~1", "/").replace("~0", "~")

    /** Splits a JSON Pointer into unescaped reference tokens. "" → []. */
    public fun parse(pointer: String): List<String> {
        if (pointer.isEmpty()) return emptyList()
        require(pointer.startsWith("/")) { "invalid JSON Pointer: $pointer" }
        return pointer.substring(1).split("/").map { unescape(it) }
    }

    public fun format(tokens: List<String>): String = tokens.joinToString("") { "/" + escape(it) }

    private val INDEX = Regex("^(0|[1-9][0-9]*)$")

    /** Value at a pointer, or null (undefined) when any step is missing. */
    public fun get(doc: JsonElement?, pointer: String): JsonElement? = get(doc, parse(pointer))

    public fun get(doc: JsonElement?, tokens: List<String>): JsonElement? {
        var cur: JsonElement? = doc
        for (t in tokens) {
            cur = when (cur) {
                is JsonArray -> if (!INDEX.matches(t)) return null else cur.getOrNull(t.toInt())
                is JsonObject -> if (!cur.containsKey(t)) return null else cur[t]
                else -> return null
            }
        }
        return cur
    }

    /** Returns a copy of `doc` with `value` set at `pointer`, creating intermediate objects. */
    public fun set(doc: JsonObject, pointer: String, value: JsonElement): JsonObject {
        val tokens = parse(pointer)
        require(tokens.isNotEmpty()) { "cannot set the document root" }
        return setIn(doc, tokens, 0, value) as JsonObject
    }

    private fun setIn(cur: JsonElement?, tokens: List<String>, i: Int, value: JsonElement): JsonElement {
        val t = tokens[i]
        val last = i == tokens.size - 1
        if (cur is JsonArray) {
            val idx = t.toInt()
            val list = cur.toMutableList()
            while (list.size <= idx) list.add(JsonNull)
            list[idx] = if (last) value else setIn(list[idx].takeIf { it is JsonObject || it is JsonArray }, tokens, i + 1, value)
            return JsonArray(list)
        }
        val map = LinkedHashMap(cur as? JsonObject ?: EMPTY_OBJECT)
        map[t] = if (last) value else setIn(map[t].takeIf { it is JsonObject || it is JsonArray }, tokens, i + 1, value)
        return JsonObject(map)
    }

    /** True when `ancestor` equals `pointer` or is a prefix of it at a token boundary. */
    public fun covers(ancestor: String, pointer: String): Boolean =
        ancestor.isEmpty() || pointer == ancestor || pointer.startsWith("$ancestor/")
}

// ---------------------------------------------------------------- JCS (RFC 8785)

public object Jcs {
    /** RFC 8785 canonical JSON: members sorted by UTF-16 code units, ES number serialisation, no whitespace. */
    public fun canonicalize(value: JsonElement): String {
        val sb = StringBuilder()
        write(value, sb)
        return sb.toString()
    }

    private fun write(v: JsonElement, sb: StringBuilder) {
        when (v) {
            is JsonNull -> sb.append("null")
            is JsonObject -> {
                sb.append('{')
                var first = true
                for (k in v.keys.sorted()) {
                    if (!first) sb.append(',')
                    first = false
                    quote(k, sb)
                    sb.append(':')
                    write(v.getValue(k), sb)
                }
                sb.append('}')
            }
            is JsonArray -> {
                sb.append('[')
                v.forEachIndexed { i, x ->
                    if (i > 0) sb.append(',')
                    write(x, sb)
                }
                sb.append(']')
            }
            is JsonPrimitive -> {
                if (v.isString) quote(v.content, sb)
                else {
                    val b = v.asBoolean()
                    if (b != null) sb.append(if (b) "true" else "false")
                    else {
                        val n = v.asNumber() ?: throw IllegalArgumentException("JCS: unsupported literal ${v.content}")
                        require(n.isFinite()) { "JCS: non-finite number" }
                        sb.append(JsNumber.toString(n))
                    }
                }
            }
        }
    }

    /** JSON.stringify string quoting (ES2019 well-formed: lone surrogates escaped). */
    public fun quote(s: String, sb: StringBuilder) {
        sb.append('"')
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c == '"' -> sb.append("\\\"")
                c == '\\' -> sb.append("\\\\")
                c == '\b' -> sb.append("\\b")
                c == '\u000C' -> sb.append("\\f")
                c == '\n' -> sb.append("\\n")
                c == '\r' -> sb.append("\\r")
                c == '\t' -> sb.append("\\t")
                c < ' ' -> sb.append(String.format("\\u%04x", c.code))
                Character.isHighSurrogate(c) -> {
                    if (i + 1 < s.length && Character.isLowSurrogate(s[i + 1])) {
                        sb.append(c).append(s[i + 1])
                        i++
                    } else sb.append(String.format("\\u%04x", c.code))
                }
                Character.isLowSurrogate(c) -> sb.append(String.format("\\u%04x", c.code))
                else -> sb.append(c)
            }
            i++
        }
        sb.append('"')
    }
}
