package dev.openplayer.core.policy

import dev.openplayer.core.util.Pointer
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonEquals
import dev.openplayer.core.util.jsonNum
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Guard language interpreter (§S18.0 "Guard language", Appendix C5; port of packages/js/core/src/policy/guards.ts).
 *
 * Expressions are JSON: literals; {"ptr": p} reads the target document (missing → undefined, here Kotlin null);
 * {"exists": p}; arithmetic add, sub, mul, min, max; comparisons eq, ne (deep JSON equality) and lt, lte, gt,
 * gte (numbers only); logic and, or, not; sets in, contains, subset; count. Any operand that is undefined or of
 * the wrong type makes a comparison false, so a guard over a missing or mistyped value fails closed.
 * Exact rules: an operator object has exactly one member; arithmetic yields undefined on a non-number operand
 * (sub is a left fold, at least one operand); and/or/not accept only booleans (a non-boolean makes the result
 * false); a rule passes only when it evaluates to true; an evaluation error fails the guard.
 */
public class GuardEvaluationException(message: String) : Exception(message)

public data class Guard(
    val id: String,
    val target: String,
    val rule: JsonElement?,
    val whenExpr: JsonElement? = null,
    val platforms: List<String>? = null,
    val message: String? = null,
) {
    public companion object {
        public fun fromJson(o: JsonObject): Guard? {
            val id = o["id"].asString() ?: return null
            val target = o["target"].asString() ?: return null
            return Guard(
                id = id,
                target = target,
                rule = o["rule"],
                whenExpr = o["when"],
                platforms = o["platforms"].asArray()?.mapNotNull { it.asString() },
                message = o["message"].asString(),
            )
        }
    }
}

/** A compliance profile as far as the config and policy modules need it (§S18.0). */
public data class ComplianceProfile(
    val id: String,
    val version: String? = null,
    val platforms: List<String>? = null,
    val preset: JsonObject? = null,
    val locks: List<String> = emptyList(),
    val guards: List<Guard> = emptyList(),
    val raw: JsonObject? = null,
) {
    public companion object {
        public fun fromJson(o: JsonObject): ComplianceProfile? {
            val id = o["id"].asString() ?: return null
            return ComplianceProfile(
                id = id,
                version = o["version"].asString(),
                platforms = o["platforms"].asArray()?.mapNotNull { it.asString() },
                preset = o["preset"] as? JsonObject,
                locks = o["locks"].asArray()?.mapNotNull { it.asString() } ?: emptyList(),
                guards = o["guards"].asArray()?.mapNotNull { (it as? JsonObject)?.let(Guard::fromJson) } ?: emptyList(),
                raw = o,
            )
        }
    }
}

public data class GuardResult(
    val guardId: String,
    val profileId: String,
    val target: String,
    /** false when the guard does not apply (platforms or when). */
    val applies: Boolean,
    val passed: Boolean,
    val message: String,
    val error: String? = null,
)

public object Guards {
    private val OPERATORS = setOf(
        "ptr", "exists", "add", "sub", "mul", "min", "max", "eq", "ne", "lt", "lte", "gt", "gte",
        "and", "or", "not", "in", "contains", "subset", "count",
    )

    private val TRUE = JsonPrimitive(true)
    private val FALSE = JsonPrimitive(false)
    private fun bool(b: Boolean): JsonElement = if (b) TRUE else FALSE

    private fun num(v: JsonElement?): Double? = v.asNumber()?.takeIf { it.isFinite() }

    /** Evaluates an expression against a target document; Kotlin null is "undefined". */
    public fun evaluate(expr: JsonElement?, doc: JsonElement?): JsonElement? {
        if (expr == null) throw GuardEvaluationException("unsupported expression")
        if (expr is JsonNull || expr is JsonPrimitive) return expr
        if (expr is JsonArray) return JsonArray(expr.map { evaluate(it, doc) ?: JsonNull })
        val o = expr as JsonObject
        val keys = o.keys.toList()
        if (keys.size != 1 || keys[0] !in OPERATORS) throw GuardEvaluationException("unknown operator object {${keys.joinToString(",")}}")
        val op = keys[0]
        val arg = o[op]
        fun list(): List<JsonElement?> {
            if (arg !is JsonArray) throw GuardEvaluationException("operator $op needs an array operand")
            return arg.map { evaluate(it, doc) }
        }
        fun pair(v: List<JsonElement?>): Pair<JsonElement?, JsonElement?> {
            if (v.size != 2) throw GuardEvaluationException("$op needs exactly two operands")
            return v[0] to v[1]
        }
        when (op) {
            "ptr" -> {
                val p = arg.asString() ?: throw GuardEvaluationException("ptr needs a JSON Pointer string")
                return Pointer.get(doc, p)
            }
            "exists" -> {
                val p = arg.asString() ?: throw GuardEvaluationException("exists needs a JSON Pointer string")
                return bool(Pointer.get(doc, p) != null)
            }
            "add", "sub", "mul", "min", "max" -> {
                val v = list()
                val nums = v.map { num(it) }
                if (v.isEmpty() || nums.any { it == null }) return null
                val n = nums.map { it!! }
                return jsonNum(
                    when (op) {
                        "add" -> n.fold(0.0) { a, b -> a + b }
                        "mul" -> n.fold(1.0) { a, b -> a * b }
                        "sub" -> n.drop(1).fold(n[0]) { a, b -> a - b }
                        "min" -> n.minOrNull()!!
                        else -> n.maxOrNull()!!
                    },
                )
            }
            "eq", "ne" -> {
                val (a, b) = pair(list())
                if (a == null || b == null) return FALSE
                return bool(if (op == "eq") jsonEquals(a, b) else !jsonEquals(a, b))
            }
            "lt", "lte", "gt", "gte" -> {
                val (a, b) = pair(list())
                val x = num(a) ?: return FALSE
                val y = num(b) ?: return FALSE
                return bool(
                    when (op) {
                        "lt" -> x < y
                        "lte" -> x <= y
                        "gt" -> x > y
                        else -> x >= y
                    },
                )
            }
            "and", "or" -> {
                if (arg !is JsonArray) throw GuardEvaluationException("$op needs an array operand")
                for (a in arg) {
                    val v = evaluate(a, doc).asBoolean() ?: return FALSE
                    if (op == "and" && !v) return FALSE
                    if (op == "or" && v) return TRUE
                }
                return bool(op == "and")
            }
            "not" -> {
                val operand = if (arg is JsonArray && arg.size == 1) arg[0] else arg
                val v = evaluate(operand, doc).asBoolean() ?: return FALSE
                return bool(!v)
            }
            "in" -> {
                val (value, arr) = pair(list())
                return bool(value != null && arr is JsonArray && arr.any { jsonEquals(it, value) })
            }
            "contains" -> {
                val (arr, value) = pair(list())
                return bool(value != null && arr is JsonArray && arr.any { jsonEquals(it, value) })
            }
            "subset" -> {
                val (a, b) = pair(list())
                return bool(a is JsonArray && b is JsonArray && a.all { x -> b.any { y -> jsonEquals(x, y) } })
            }
            "count" -> {
                val v = list()
                if (v.size != 1) throw GuardEvaluationException("count needs exactly one operand")
                val a = v[0]
                return if (a is JsonArray) JsonPrimitive(a.size) else null
            }
        }
        throw GuardEvaluationException("unknown operator $op")
    }

    /** Evaluates one guard; a guard that does not apply passes. */
    public fun evaluateGuard(guard: Guard, profileId: String, doc: JsonElement?, platform: String): GuardResult {
        val message = guard.message ?: guard.id
        if (!guard.platforms.isNullOrEmpty() && platform !in guard.platforms) {
            return GuardResult(guard.id, profileId, guard.target, applies = false, passed = true, message = message)
        }
        return try {
            if (guard.whenExpr != null && evaluate(guard.whenExpr, doc).asBoolean() != true) {
                GuardResult(guard.id, profileId, guard.target, applies = false, passed = true, message = message)
            } else {
                GuardResult(guard.id, profileId, guard.target, applies = true, passed = evaluate(guard.rule, doc).asBoolean() == true, message = message)
            }
        } catch (e: Exception) {
            GuardResult(guard.id, profileId, guard.target, applies = true, passed = false, message = message, error = e.message ?: e.toString())
        }
    }

    /** Every guard of `target` of every profile, in profile order then guard order. */
    public fun evaluateProfiles(profiles: List<ComplianceProfile>, target: String, doc: JsonElement?, platform: String): List<GuardResult> {
        val out = mutableListOf<GuardResult>()
        for (p in profiles) for (g in p.guards) if (g.target == target) out.add(evaluateGuard(g, p.id, doc, platform))
        return out
    }
}
