package dev.openplayer.schema

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.math.BigInteger

/**
 * Round-trip comparison rule (tools/schema-tools/README.md, "Round-trip tests"), identical in the
 * TypeScript, Kotlin, Swift and C++ tests:
 *  - object members compare by name, in any order; a member whose value is null counts as absent
 *    (on both sides, at every depth);
 *  - arrays compare element by element, in order, with the same length (null elements are values);
 *  - two integer literals (no fraction, no exponent) compare exactly; any other pair of numbers
 *    compares as IEEE 754 doubles, so 1 equals 1.0 and 1e-7 equals 1.0E-7;
 *  - strings and booleans compare exactly; different JSON kinds never compare equal.
 */
object JsonComparison {
    /** Null if the documents are equal under the rule, else a JSON pointer and the difference. */
    fun firstDifference(expected: JsonElement, actual: JsonElement, path: String = ""): String? {
        if (expected is JsonObject && actual is JsonObject) {
            for (key in (expected.keys + actual.keys).toSortedSet()) {
                val e = expected[key]?.takeUnless { it is JsonNull }
                val a = actual[key]?.takeUnless { it is JsonNull }
                val at = "$path/" + key.replace("~", "~0").replace("/", "~1")
                when {
                    e == null && a == null -> continue
                    e == null -> return "$at: member added by the round trip: $a"
                    a == null -> return "$at: member lost by the round trip (was $e)"
                    else -> firstDifference(e, a, at)?.let { return it }
                }
            }
            return null
        }
        if (expected is JsonArray && actual is JsonArray) {
            if (expected.size != actual.size) return "$path: array length ${expected.size} became ${actual.size}"
            for (i in expected.indices) firstDifference(expected[i], actual[i], "$path/$i")?.let { return it }
            return null
        }
        if (expected is JsonNull || actual is JsonNull) {
            return if (expected is JsonNull && actual is JsonNull) null else "$path: $expected became $actual"
        }
        if (expected is JsonPrimitive && actual is JsonPrimitive) {
            if (expected.isString || actual.isString) {
                return if (expected.isString && actual.isString && expected.content == actual.content) null else "$path: $expected became $actual"
            }
            val e = expected.content
            val a = actual.content
            val eBool = e == "true" || e == "false"
            val aBool = a == "true" || a == "false"
            if (eBool || aBool) return if (e == a) null else "$path: $e became $a"
            val equal = if (isIntegerLiteral(e) && isIntegerLiteral(a)) BigInteger(e) == BigInteger(a) else e.toDouble() == a.toDouble()
            return if (equal) null else "$path: number $e became $a"
        }
        return "$path: $expected became $actual"
    }

    private fun isIntegerLiteral(s: String): Boolean = s.none { it == '.' || it == 'e' || it == 'E' }
}
