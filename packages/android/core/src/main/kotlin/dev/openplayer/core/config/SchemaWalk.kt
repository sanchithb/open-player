package dev.openplayer.core.config

import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Pointer
import dev.openplayer.core.util.isTrue
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Reads the annotations of the configuration schema (schemas/config.schema.json) that drive the config module:
 * `default` values (layer 1, §S4.2), `x-keyed` arrays (merged by id, §S4.2) and `x-apply` classes (§S4.6).
 * Port of packages/js/core/src/config/schema-walk.ts; the schema documents are supplied by the caller.
 */
public class SchemaRegistry(documents: Iterable<JsonElement> = emptyList()) {
    private val docs = LinkedHashMap<String, JsonObject>()

    init {
        for (d in documents) add(d)
    }

    public fun add(doc: JsonElement) {
        val id = ((doc as? JsonObject)?.get("\$id") as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: throw IllegalArgumentException("schema document without \$id")
        docs[id] = doc
    }

    public fun has(id: String): Boolean = docs.containsKey(id)

    public fun get(id: String): JsonObject? = docs[id]

    public val ids: Set<String> get() = docs.keys

    /** Resolves `ref` relative to the document `baseId`: the target node and the id of its document. */
    public fun resolve(ref: String, baseId: String): Pair<JsonElement, String>? {
        val hash = ref.indexOf('#')
        val uri = if (hash >= 0) ref.substring(0, hash) else ref
        val fragment = if (hash >= 0) ref.substring(hash + 1) else ""
        val docId = if (uri.isEmpty()) baseId else uri
        val doc = docs[docId] ?: return null
        var cur: JsonElement? = doc
        for (t in Pointer.parse(Encoding.decodeUriComponent(fragment))) {
            if (cur !is JsonObject) return null
            cur = cur[t]
        }
        if (cur == null) return null
        return cur to docId
    }
}

public enum class ApplyClass(public val wire: String) {
    HOT("hot"), NEXT_LOAD("next-load"), RESTART("restart");

    public companion object {
        public fun of(v: String?): ApplyClass? = entries.firstOrNull { it.wire == v }
    }
}

public object SchemaWalk {
    /** One schema location: a node plus the id of the document it belongs to (needed for relative refs). */
    private class Located(val node: JsonObject, val docId: String)

    private fun expand(reg: SchemaRegistry, node: JsonElement?, docId: String, depth: Int = 0): List<Located> {
        if (node !is JsonObject || depth > 32) return emptyList()
        val out = mutableListOf(Located(node, docId))
        val ref = (node["\$ref"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (ref != null) {
            val r = reg.resolve(ref, docId)
            if (r != null) out.addAll(expand(reg, r.first, r.second, depth + 1))
        }
        val allOf = node["allOf"]
        if (allOf is JsonArray) for (m in allOf) out.addAll(expand(reg, m, docId, depth + 1))
        return out
    }

    private fun withBranches(reg: SchemaRegistry, locs: List<Located>, depth: Int = 0): List<Located> {
        if (depth > 4) return locs
        val out = locs.toMutableList()
        for (l in locs) {
            for (key in listOf("oneOf", "anyOf")) {
                val list = l.node[key] as? JsonArray ?: continue
                for (b in list) out.addAll(withBranches(reg, expand(reg, b, l.docId), depth + 1))
            }
        }
        return out
    }

    private val INDEX = Regex("^(0|[1-9][0-9]*)$")
    private val regexCache = HashMap<String, Regex?>()

    private fun patternMatches(p: String, token: String): Boolean {
        val re = synchronized(regexCache) { regexCache.getOrPut(p) { runCatching { Regex(p) }.getOrNull() } } ?: return false
        return re.containsMatchIn(token)
    }

    private fun children(reg: SchemaRegistry, locs: List<Located>, token: String, branches: Boolean): List<Located> {
        val out = mutableListOf<Located>()
        for (l in if (branches) withBranches(reg, locs) else locs) {
            val n = l.node
            val props = n["properties"] as? JsonObject
            if (token != "*" && props != null && props[token] != null) {
                out.addAll(expand(reg, props[token], l.docId))
                continue
            }
            val pp = n["patternProperties"] as? JsonObject
            if (pp != null) {
                for ((p, s) in pp) if (token == "*" || patternMatches(p, token)) out.addAll(expand(reg, s, l.docId))
            }
            val ap = n["additionalProperties"]
            if (ap is JsonObject) out.addAll(expand(reg, ap, l.docId))
            val items = n["items"]
            if (items is JsonObject && (token == "*" || INDEX.matches(token))) out.addAll(expand(reg, items, l.docId))
        }
        return out
    }

    private fun rootLocs(reg: SchemaRegistry, rootId: String): List<Located> {
        val root = reg.get(rootId) ?: throw IllegalStateException("schema $rootId is not registered")
        return expand(reg, root, rootId)
    }

    /**
     * The layer-1 document from `default` annotations with the semantics of validators that fill defaults (Ajv
     * useDefaults): starting from {}, a missing property whose own schema (the subschema under `properties`, not
     * a $ref target) carries `default` receives a copy of it; then the defaults of the properties of every object
     * that now exists are filled the same way, following $ref and allOf (not oneOf/anyOf). An object property
     * without its own `default` is not created, even when its members have defaults.
     */
    public fun extractDefaults(reg: SchemaRegistry, rootId: String): JsonObject =
        fill(reg, JsonObject(emptyMap()), rootLocs(reg, rootId), 0)

    private fun fill(reg: SchemaRegistry, obj: JsonObject, locs: List<Located>, depth: Int): JsonObject {
        if (depth > 24) return obj
        val out = LinkedHashMap(obj)
        val props = LinkedHashMap<String, MutableList<Located>>()
        for (l in locs) {
            val properties = l.node["properties"] as? JsonObject ?: continue
            for ((name, sub) in properties) {
                if (out[name] == null && sub is JsonObject && sub["default"] != null) out[name] = sub["default"]!!
                props.getOrPut(name) { mutableListOf() }.addAll(expand(reg, sub, l.docId))
            }
        }
        for ((name, subLocs) in props) {
            val v = out[name]
            if (v is JsonObject) out[name] = fill(reg, v, subLocs, depth + 1)
        }
        return JsonObject(out)
    }

    /** Pointer templates ("*" = any array element or map key) of arrays annotated `x-keyed: true` (§S4.2). */
    public fun collectKeyedPaths(reg: SchemaRegistry, rootId: String): Set<String> {
        val found = LinkedHashSet<String>()
        val seen = HashSet<String>()
        fun walk(locs: List<Located>, path: List<String>, depth: Int) {
            if (depth > 16 || locs.isEmpty()) return
            val sig = path.joinToString("\u0000")
            if (!seen.add(sig)) return
            val all = withBranches(reg, locs)
            val names = LinkedHashSet<String>()
            var wild = false
            for (l in all) {
                if (l.node["x-keyed"].isTrue()) found.add(Pointer.format(path))
                (l.node["properties"] as? JsonObject)?.keys?.let { names.addAll(it) }
                if (l.node["additionalProperties"] is JsonObject || l.node["items"] is JsonObject || l.node["patternProperties"] is JsonObject) wild = true
            }
            for (k in names) walk(children(reg, locs, k, true), path + k, depth + 1)
            if (wild) walk(children(reg, locs, "*", true), path + "*", depth + 1)
        }
        walk(rootLocs(reg, rootId), emptyList(), 0)
        return found
    }

    /**
     * x-apply class of the value at `pointer` (§S4.6): the nearest x-apply annotation on the path from the root.
     * Members unknown to the schema inherit from their nearest known ancestor; null when nothing is annotated.
     */
    public fun applyClassAt(reg: SchemaRegistry, rootId: String, pointer: String): ApplyClass? {
        var locs = rootLocs(reg, rootId)
        var found: ApplyClass? = null
        fun pick(ls: List<Located>) {
            for (l in withBranches(reg, ls)) {
                val a = ApplyClass.of((l.node["x-apply"] as? JsonPrimitive)?.takeIf { it.isString }?.content)
                if (a != null) {
                    found = a
                    return
                }
            }
        }
        pick(locs)
        for (token in Pointer.parse(pointer)) {
            val next = children(reg, locs, token, true)
            if (next.isEmpty()) break
            locs = next
            pick(locs)
        }
        return found
    }

    /** Keyed arrays named by the spec (§S4.2); used when no schema is available. */
    public val SPEC_KEYED_PATHS: List<String> = listOf(
        "/analytics/sinks",
        "/overrides",
        "/plugins",
        "/ads/schedule/breaks",
        "/security/trustedKeys",
    )
}
