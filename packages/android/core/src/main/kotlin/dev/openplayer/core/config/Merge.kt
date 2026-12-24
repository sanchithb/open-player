package dev.openplayer.core.config

import dev.openplayer.core.util.Pointer
import dev.openplayer.core.util.isTrue
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Layer merge rules (§S4.2; port of packages/js/core/src/config/merge.ts):
 *  - objects deep-merge;
 *  - scalars (null included) and arrays replace;
 *  - arrays documented as keyed (x-keyed) merge by element `id`: an element whose id exists in the lower layer
 *    is deep-merged into it (keeping its position), a new id is appended in layer order, and
 *    `{ "id": "x", "$delete": true }` removes the entry (a no-op when absent). `$delete` members never appear in
 *    a merged result; elements without a string id are appended.
 * Inputs are immutable JsonElements, so nothing is ever mutated.
 */
public class KeyedPaths(templates: Iterable<String>) {
    private val templates: List<List<String>> = templates.map { if (it.isEmpty()) emptyList() else it.substring(1).split("/") }

    public fun matches(path: List<String>): Boolean =
        templates.any { t -> t.size == path.size && t.indices.all { i -> t[i] == "*" || t[i] == path[i] } }
}

public object Merge {
    private fun mergeValue(base: JsonElement?, over: JsonElement?, path: List<String>, keyed: KeyedPaths): JsonElement? {
        if (over == null) return base
        if (over is JsonObject) {
            val out = LinkedHashMap<String, JsonElement>(if (base is JsonObject) base else emptyMap())
            for ((k, v) in over) {
                val merged = mergeValue(out[k], v, path + k, keyed)
                if (merged != null) out[k] = merged
            }
            return JsonObject(out)
        }
        if (over is JsonArray) {
            if (keyed.matches(path)) return mergeKeyed(base as? JsonArray ?: JsonArray(emptyList()), over, path, keyed)
            return over
        }
        return over
    }

    private fun idOf(e: JsonElement?): String? = ((e as? JsonObject)?.get("id") as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun mergeKeyed(base: JsonArray, over: JsonArray, path: List<String>, keyed: KeyedPaths): JsonArray {
        val out = base.toMutableList()
        val elementPath = path + "*"
        for (el in over) {
            val id = idOf(el)
            if (el !is JsonObject || id == null) {
                mergeValue(null, el, elementPath, keyed)?.let { out.add(it) }
                continue
            }
            val idx = out.indexOfFirst { it is JsonObject && idOf(it) == id }
            if (el["\$delete"].isTrue()) {
                if (idx >= 0) out.removeAt(idx)
                continue
            }
            val rest = JsonObject(el.filterKeys { it != "\$delete" })
            if (idx >= 0) out[idx] = mergeValue(out[idx], rest, elementPath, keyed)!!
            else out.add(mergeValue(null, rest, elementPath, keyed)!!)
        }
        return JsonArray(out)
    }

    /** Merges `layer` over `base` and returns a new document. */
    public fun mergeLayer(base: JsonObject, layer: JsonObject, keyed: KeyedPaths): JsonObject =
        mergeValue(base, layer, emptyList(), keyed) as JsonObject

    /** Merges the layers left to right (lowest precedence first). */
    public fun mergeAll(layers: List<JsonObject?>, keyed: KeyedPaths): JsonObject {
        var out = JsonObject(emptyMap())
        for (l in layers) if (l != null) out = mergeLayer(out, l, keyed)
        return out
    }

    /** Normalises one layer on its own (drops $delete entries of keyed arrays). */
    public fun normaliseLayer(layer: JsonObject, keyed: KeyedPaths): JsonObject = mergeLayer(JsonObject(emptyMap()), layer, keyed)
}

/**
 * Locks (§S4.2; port of packages/js/core/src/config/locks.ts): JSON Pointers in security.lockedKeys, plus the
 * keys locked by active compliance profiles, cannot be changed by layers 8–9 or an unsigned remote layer (6).
 * /compliance/profiles, /compliance/strict and /security/lockedKeys are always locked. Attempts are ignored
 * with warning 7006 CONFIG_KEY_LOCKED.
 *
 * Filtering rule: the layer is walked member by member. A member whose pointer equals or lies below a lock is
 * dropped. A member whose pointer lies above a lock is recursed into when its value is an object; any other
 * value would replace the locked subtree and is dropped. Violations are reported per leaf: a dropped object
 * reports every leaf below it (an empty object reports nothing), any other dropped value its own pointer.
 */
public object Locks {
    public val ALWAYS_LOCKED: List<String> = listOf("/compliance/profiles", "/compliance/strict", "/security/lockedKeys")

    public data class Violation(val pointer: String, val lock: String)

    public data class Stripped(val layer: JsonObject, val violations: List<Violation>)

    public fun strip(layer: JsonObject, locks: List<String>): Stripped {
        val violations = mutableListOf<Violation>()
        fun walk(obj: JsonObject, base: String): JsonObject {
            val out = LinkedHashMap<String, JsonElement>()
            for ((k, v) in obj) {
                val p = "$base/${Pointer.escape(k)}"
                val covering = locks.firstOrNull { Pointer.covers(it, p) }
                if (covering != null) {
                    val leaves = if (v is JsonObject) leafPointers(v, p) else listOf(p)
                    for (leaf in leaves) violations.add(Violation(leaf, covering))
                    continue
                }
                val below = locks.firstOrNull { Pointer.covers(p, it) }
                if (below != null) {
                    if (v is JsonObject) {
                        val sub = walk(v, p)
                        if (sub.isNotEmpty() || v.isEmpty()) out[k] = sub
                    } else violations.add(Violation(p, below))
                    continue
                }
                out[k] = v
            }
            return JsonObject(out)
        }
        val out = walk(layer, "")
        // §S1: lists built from JSON member names are in JCS member-name order (UTF-16 code units).
        return Stripped(out, violations.sortedBy { it.pointer })
    }

    private fun leafPointers(obj: JsonObject, base: String): List<String> {
        val out = mutableListOf<String>()
        for ((k, v) in obj) {
            val p = "$base/${Pointer.escape(k)}"
            if (v is JsonObject) out.addAll(leafPointers(v, p)) else out.add(p)
        }
        return out
    }

    /** Union of lock pointers, de-duplicated, in a stable order. */
    public fun collect(vararg lists: List<JsonElement?>?): List<String> {
        val out = mutableListOf<String>()
        for (list in lists) {
            if (list == null) continue
            for (p in list) {
                val s = (p as? JsonPrimitive)?.takeIf { it.isString }?.content ?: continue
                if (s !in out) out.add(s)
            }
        }
        return out
    }

    public fun collectStrings(vararg lists: List<String>): List<String> {
        val out = mutableListOf<String>()
        for (list in lists) for (s in list) if (s !in out) out.add(s)
        return out
    }
}
