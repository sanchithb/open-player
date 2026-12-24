package dev.openplayer.conformance.agent

import dev.openplayer.core.clock.EventLoop
import dev.openplayer.core.errors.MapContext
import dev.openplayer.core.errors.MapInput
import dev.openplayer.core.errors.ErrorRuntime
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.player.CreateParams
import dev.openplayer.core.player.DeviceInfo
import dev.openplayer.core.player.EngineFactory
import dev.openplayer.core.player.HarnessOptions
import dev.openplayer.core.player.HarnessTokenProvider
import dev.openplayer.core.player.HarnessView
import dev.openplayer.core.player.NotSupportedException
import dev.openplayer.core.player.PlayerServices
import dev.openplayer.core.player.ReferencePlayer
import dev.openplayer.core.player.UnknownMethodException
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Ids
import dev.openplayer.core.util.JsonUtil
import dev.openplayer.core.util.Time
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import dev.openplayer.core.util.section
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

/** JSON-RPC error codes of the harness protocol (§S19.2, conformance/README.md "How an agent connects"). */
public object Rpc {
    public const val PARSE: Int = -32700
    public const val INVALID_REQUEST: Int = -32600
    public const val METHOD_NOT_FOUND: Int = -32601
    public const val INVALID_PARAMS: Int = -32602
    public const val INTERNAL: Int = -32603
    public const val PLAYER_ERROR: Int = -32000
    public const val NO_PLAYER: Int = -32001
    public const val PLAYER_EXISTS: Int = -32002
    public const val CAPABILITY_MISSING: Int = -32003
    public const val UNKNOWN_API_METHOD: Int = -32004
    public const val NOT_SUPPORTED: Int = -32005
    public const val TIMEOUT: Int = -32006
}

public class RpcException(public val code: Int, message: String, public val data: JsonElement? = null) : Exception(message)

/**
 * Harness protocol server side (§S19.2, schemas/conformance/harness-protocol.schema.json; port of the Node stub's
 * agent.ts): answers the runner's JSON-RPC requests on one connection with a [ReferencePlayer].
 *
 * Every request is handled on the agent's [EventLoop]; notifications caused by a request are sent before its
 * response (the handler flushes the player first).
 */
public class HarnessAgent(
    private val resources: AgentResources,
    private val send: (JsonObject) -> Unit,
    private val loop: EventLoop,
    private val verbose: Boolean = false,
) {
    private var player: ReferencePlayer? = null
    private val http = MockHttp()
    private var subscribed: Set<String>? = null
    private var eventSeq = 0
    private val analytics = mutableListOf<JsonObject>()
    private val logs = mutableListOf<JsonObject>()
    private var logSeq = 0
    private val scope = CoroutineScope(loop + SupervisorJob())

    public val capabilities: List<String> = listOf(
        "scriptedEngine", "virtualClock", "seededRandom", "fixedTextMetrics", "netMock", "overlayRects", "stateCapture",
        "analyticsCapture", "logCapture", "viewResize", "tokenProviders", "platformDefaults", "profileInjection",
    ) + resources.core.mapper.sourceIds().map { "errorMapping:$it" }

    // ------------------------------------------------------------------ transport

    /** Handles one text frame; call on the event loop. */
    public fun receive(raw: String) {
        scope.launch(start = CoroutineStart.UNDISPATCHED) { handle(raw) }
    }

    public suspend fun handle(raw: String) {
        val msg: JsonElement = try {
            JsonUtil.parse(raw)
        } catch (_: Exception) {
            send(jsonObjectOf("jsonrpc" to JsonPrimitive("2.0"), "id" to JsonNull, "error" to jsonObjectOf("code" to JsonPrimitive(Rpc.PARSE), "message" to JsonPrimitive("parse error"))))
            return
        }
        val obj = msg as? JsonObject
        val idEl = obj?.get("id")?.takeIf { it is JsonPrimitive && it !is JsonNull && (it.isString || it.asNumber() != null) }
        if (obj == null || obj["jsonrpc"].asString() != "2.0" || obj["method"].asString() == null) {
            send(jsonObjectOf("jsonrpc" to JsonPrimitive("2.0"), "id" to (idEl ?: JsonNull), "error" to jsonObjectOf("code" to JsonPrimitive(Rpc.INVALID_REQUEST), "message" to JsonPrimitive("invalid request"))))
            return
        }
        val method = obj["method"].asString()!!
        val params = obj["params"] as? JsonObject ?: JsonObject(emptyMap())
        try {
            val result = dispatch(method, params)
            if (idEl != null) send(jsonObjectOf("jsonrpc" to JsonPrimitive("2.0"), "id" to idEl, "result" to result))
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (idEl == null) return
            val err = toRpcError(e)
            if (verbose || err.code == Rpc.INTERNAL) System.err.println("[agent] $method → ${err.code} ${err.message}")
            val error = jsonObjectOf("code" to JsonPrimitive(err.code), "message" to JsonPrimitive(err.message ?: "error"), "data" to err.data)
            send(jsonObjectOf("jsonrpc" to JsonPrimitive("2.0"), "id" to idEl, "error" to error))
        }
    }

    private fun toRpcError(e: Throwable): RpcException = when (e) {
        is RpcException -> e
        is OpenPlayerException -> RpcException(Rpc.PLAYER_ERROR, "${e.code} ${e.name}: ${e.message}", e.toJson())
        is NotSupportedException -> RpcException(Rpc.NOT_SUPPORTED, e.message ?: "not supported")
        is UnknownMethodException -> RpcException(Rpc.UNKNOWN_API_METHOD, e.message ?: "unknown method", jsonObjectOf("method" to JsonPrimitive(e.method)))
        else -> RpcException(Rpc.INTERNAL, e.message ?: e.toString())
    }

    private fun notify(method: String, params: JsonObject) {
        send(jsonObjectOf("jsonrpc" to JsonPrimitive("2.0"), "method" to JsonPrimitive(method), "params" to params))
    }

    // ------------------------------------------------------------------ services given to the player

    private fun emitEvent(type: String, data: JsonObject) {
        val subs = subscribed
        if (subs != null && ("*" in subs || type in subs)) {
            val clock = player?.clock
            notify(
                "event",
                jsonObjectOf(
                    "type" to JsonPrimitive(type),
                    "data" to data,
                    "seq" to JsonPrimitive(++eventSeq),
                    "mono" to jsonNum(clock?.now() ?: 0.0),
                    "wall" to JsonPrimitive(Time.isoMs(clock?.wallNow() ?: System.currentTimeMillis().toDouble())),
                ),
            )
        }
        if (verbose) System.err.println("[agent] event $type $data")
    }

    private fun log(level: String, cat: String, msg: String, data: JsonObject?) {
        val clock = player?.clock
        logs.add(
            jsonObjectOf(
                "ts" to JsonPrimitive(Time.isoMs(clock?.wallNow() ?: System.currentTimeMillis().toDouble())),
                "mono_ms" to jsonNum(clock?.now() ?: 0.0),
                "level" to JsonPrimitive(level),
                "cat" to JsonPrimitive(cat),
                "msg" to JsonPrimitive(msg),
                "seq" to JsonPrimitive(++logSeq),
                "session_id" to JsonNull,
                "data" to data,
            ),
        )
    }

    private fun requirePlayer(): ReferencePlayer = player ?: throw RpcException(Rpc.NO_PLAYER, "no player: call player.create first")

    // ------------------------------------------------------------------ methods

    private suspend fun dispatch(method: String, p: JsonObject): JsonElement {
        when (method) {
            "agent.hello" -> return jsonObjectOf(
                "kind" to JsonPrimitive("reference"),
                "package" to JsonPrimitive(AGENT_PACKAGE),
                "version" to JsonPrimitive(AGENT_VERSION),
                "specVersion" to JsonPrimitive(SPEC_VERSION),
                "platform" to JsonPrimitive(DEVICE.platform),
                "family" to JsonPrimitive(DEVICE.family),
                "formFactor" to JsonPrimitive(DEVICE.formFactor),
                "model" to JsonPrimitive(DEVICE.model),
                "osVersion" to JsonPrimitive("jvm-" + DEVICE.osVersion),
                "engines" to JsonArray(listOf(JsonPrimitive("scripted"))),
                "capabilities" to JsonArray(capabilities.map { JsonPrimitive(it) }),
            )
            "player.create" -> return create(p)
            "player.destroy" -> {
                val pl = player
                if (pl != null) {
                    pl.destroy()
                    pl.flush()
                    pl.release()
                }
                player = null
                return EMPTY
            }
            "player.call" -> return call(p)
            "events.subscribe" -> {
                val types = p["types"].asArray()
                if (types == null || types.isEmpty()) throw RpcException(Rpc.INVALID_PARAMS, "types must be a non-empty array")
                subscribed = types.map { (it as? JsonPrimitive)?.content ?: it.toString() }.toSet()
                return EMPTY
            }
            "capture.analytics" -> {
                val records = JsonArray(analytics.toList())
                if (p["clear"].asBoolean() == true) analytics.clear()
                return jsonObjectOf("records" to records)
            }
            "capture.logs" -> {
                val records = JsonArray(logs.toList())
                if (p["clear"].asBoolean() == true) logs.clear()
                return jsonObjectOf("records" to records)
            }
            "capture.requests" -> {
                val requests = JsonArray(http.captured.map { it.toJson() })
                if (p["clear"].asBoolean() == true) http.captured.clear()
                return jsonObjectOf("requests" to requests)
            }
            "capture.state" -> return player?.snapshot() ?: jsonObjectOf(
                "state" to JsonPrimitive("idle"), "context" to JsonPrimitive("content"), "isStarting" to JsonPrimitive(false),
                "position" to JsonPrimitive(0), "generation" to JsonPrimitive(0),
            )
            "overlay.rects" -> return jsonObjectOf("rects" to JsonArray(player?.rects() ?: emptyList()))
            "clock.advance" -> {
                val pl = requirePlayer()
                val virtual = pl.virtual ?: throw RpcException(Rpc.NOT_SUPPORTED, "clock.advance needs harness.clock virtual")
                val ms = p["ms"].asNumber() ?: Double.NaN
                if (!(ms >= 0)) throw RpcException(Rpc.INVALID_PARAMS, "ms must be ≥ 0")
                virtual.advanceAsync(ms) {
                    loop.settle()
                    pl.flush()
                }
                pl.flush()
                return jsonObjectOf("mono" to jsonNum(pl.clock.now()), "wall" to JsonPrimitive(Time.isoMs(pl.clock.wallNow())))
            }
            "engine.emit" -> {
                val pl = requirePlayer()
                val events = p["events"].asArray() ?: throw RpcException(Rpc.INVALID_PARAMS, "events must be an array")
                val (accepted, discarded) = pl.handleEngineEvents(events.filterIsInstance<JsonObject>())
                pl.flush()
                return jsonObjectOf("accepted" to JsonPrimitive(accepted), "discarded" to JsonPrimitive(discarded))
            }
            "view.resize" -> {
                val pl = requirePlayer()
                pl.resize(p["width"].asNumber() ?: Double.NaN, p["height"].asNumber() ?: Double.NaN)
                pl.flush()
                return EMPTY
            }
            "net.mock" -> {
                val routes = p["routes"].asArray() ?: throw RpcException(Rpc.INVALID_PARAMS, "routes must be an array")
                try {
                    http.addRoutes(routes, p["replace"].asBoolean() == true)
                } catch (e: IllegalArgumentException) {
                    throw RpcException(Rpc.INVALID_PARAMS, e.message ?: "invalid routes")
                }
                return EMPTY
            }
            "errors.map" -> return mapError(p)
            "reset" -> {
                player?.let {
                    try {
                        it.destroy()
                    } catch (_: Exception) {
                    }
                    it.flush()
                    it.release()
                }
                player = null
                http.reset()
                analytics.clear()
                logs.clear()
                subscribed = null
                return EMPTY
            }
            else -> throw RpcException(Rpc.METHOD_NOT_FOUND, "method not found: $method", jsonObjectOf("method" to JsonPrimitive(method)))
        }
    }

    private fun mapError(p: JsonObject): JsonElement {
        val source = p["source"].asString()
        val platformCode = p["platformCode"].asString()
        if (source == null || platformCode == null) throw RpcException(Rpc.INVALID_PARAMS, "source and platformCode are required")
        if ("errorMapping:$source" !in capabilities) {
            throw RpcException(Rpc.CAPABILITY_MISSING, "errorMapping:$source is not supported", jsonObjectOf("capability" to JsonPrimitive("errorMapping:$source")))
        }
        val c = p["context"] as? JsonObject
        val input = MapInput(
            source = source,
            platformCode = platformCode,
            httpStatus = p["httpStatus"].asNumber()?.toInt(),
            context = c?.let {
                MapContext(it["requestType"].asString(), it["fatal"].asBoolean(), it["online"].asBoolean(), it["codecSupported"].asBoolean(), it["reasonHeader"].asString())
            },
        )
        val wall = player?.clock?.wallNow() ?: System.currentTimeMillis().toDouble()
        val out = resources.core.mapper.map(input, resources.core.catalogue, ErrorRuntime(ts = Time.isoMs(wall), sessionId = null, supportSuffix = null, position = null))
        if (out.via == "unknown-source" || out.via == "namespace-mismatch") throw RpcException(Rpc.INVALID_PARAMS, "${out.via}: $source / $platformCode")
        return jsonObjectOf(
            "error" to (out.error?.toJson() ?: JsonNull),
            "via" to JsonPrimitive(out.via),
            "rule" to (out.rule?.id?.let { JsonPrimitive(it) } ?: JsonNull),
        )
    }

    private fun harnessOptions(h: JsonObject): HarnessOptions {
        val view = h["view"] as? JsonObject
        return HarnessOptions(
            seed = h["seed"].asNumber()?.let {
                if (it != Math.floor(it) || it < 0 || it > 4294967295.0) throw RpcException(Rpc.INVALID_PARAMS, "seed must be an unsigned 32-bit integer")
                it.toLong()
            },
            clock = h["clock"].asString() ?: "real",
            now = h["now"].asString(),
            deviceId = h["deviceId"].asString(),
            view = view?.let { HarnessView(it["width"].asNumber() ?: 1920.0, it["height"].asNumber() ?: 1080.0, it["scaling"].asString() ?: "contain") },
            fixedTextMetrics = h["fixedTextMetrics"].asBoolean() == true,
            engine = h["engine"].asString(),
            platformDefaults = h["platformDefaults"] as? JsonObject,
            tokenProviders = (h["tokenProviders"] as? JsonObject)?.mapNotNull { (name, def) ->
                val d = def as? JsonObject ?: return@mapNotNull null
                name to HarnessTokenProvider(d["value"].asString(), d["error"]?.let { e -> e.asString() ?: (e as? JsonPrimitive)?.content ?: e.toString() }, d["delayMs"].asNumber())
            }?.toMap() ?: emptyMap(),
            profiles = h["profiles"].asArray()?.mapNotNull { (it as? JsonObject)?.let(ComplianceProfile::fromJson) } ?: emptyList(),
        )
    }

    private suspend fun create(p: JsonObject): JsonElement {
        if (player != null) throw RpcException(Rpc.PLAYER_EXISTS, "a player exists: call player.destroy first")
        val config = p["config"] as? JsonObject ?: throw RpcException(Rpc.INVALID_PARAMS, "config must be an object")
        val h = p.section("harness")
        val engineReq = h["engine"]
        if (engineReq != null && engineReq.asString() != "scripted") {
            throw RpcException(Rpc.CAPABILITY_MISSING, "engine ${(engineReq as? JsonPrimitive)?.content ?: engineReq} is not available", jsonObjectOf("capability" to JsonPrimitive("scriptedEngine")))
        }
        val params = CreateParams(
            config = config,
            configOverrides = p["configOverrides"] as? JsonObject,
            host = p["host"] as? JsonObject,
            harness = harnessOptions(h),
        )
        val bundleDir = File(resources.repoRoot, "conformance/bundle")
        val services = PlayerServices(
            resources = resources.core,
            http = http,
            engine = EngineFactory { ctx -> ScriptedEngine(ctx) },
            emit = { type, data -> emitEvent(type, data) },
            log = { level, cat, msg, data -> log(level, cat, msg, data) },
            analytics = { sink, purpose, event -> analytics.add(jsonObjectOf("sink" to JsonPrimitive(sink), "purpose" to JsonPrimitive(purpose), "event" to event)) },
            readBundle = { rel -> File(bundleDir, rel).takeIf { it.isFile }?.readText(Charsets.UTF_8) },
            platformDefaults = JsonObject(emptyMap()),
            device = DEVICE,
            loop = loop,
            packageVersion = AGENT_VERSION,
            specVersion = SPEC_VERSION,
        )
        val pl = ReferencePlayer.create(params, services)
        player = pl
        pl.flush()
        return jsonObjectOf("playerId" to JsonPrimitive(pl.id), "state" to JsonPrimitive(pl.state))
    }

    private suspend fun call(p: JsonObject): JsonElement {
        val pl = requirePlayer()
        val method = p["method"].asString() ?: throw RpcException(Rpc.INVALID_PARAMS, "method must be a string")
        val args = p["args"].asArray() ?: JsonArray(emptyList())
        if (p["await"].asBoolean() == false) {
            val callId = p["callId"].asString() ?: "call-${Encoding.hex(Ids.randomBytes(4))}"
            // Runs synchronously until the call first suspends, like a JavaScript async call.
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    val value = pl.call(method, args)
                    notify("call.settled", jsonObjectOf("callId" to JsonPrimitive(callId), "status" to JsonPrimitive("fulfilled"), "value" to value))
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    val err = toRpcError(e)
                    val error = if (err.code == Rpc.PLAYER_ERROR && err.data is JsonObject) err.data else harnessError(err.message ?: "error", pl)
                    notify("call.settled", jsonObjectOf("callId" to JsonPrimitive(callId), "status" to JsonPrimitive("rejected"), "error" to error))
                }
            }
            pl.flush()
            return jsonObjectOf("status" to JsonPrimitive("pending"), "callId" to JsonPrimitive(callId))
        }
        val value = pl.call(method, args)
        pl.flush()
        return jsonObjectOf("status" to JsonPrimitive("fulfilled"), "value" to value)
    }

    /** Error object for a deferred call that failed in the harness rather than in the player. */
    private fun harnessError(message: String, pl: ReferencePlayer): JsonObject = jsonObjectOf(
        "code" to JsonPrimitive(9999), "name" to JsonPrimitive("HARNESS_ERROR"), "category" to JsonPrimitive("platform"),
        "severity" to JsonPrimitive("warning"), "message" to JsonPrimitive(message), "retryable" to JsonPrimitive(false),
        "attempts" to JsonPrimitive(0), "sessionId" to JsonNull, "position" to JsonNull,
        "ts" to JsonPrimitive(Time.isoMs(pl.clock.wallNow())), "supportCode" to JsonPrimitive("OP-9999"), "userMessageKey" to JsonPrimitive("error.generic"),
    )

    public companion object {
        /** Package coordinate reported by agent.hello; selects conformance/capabilities/jvm-reference.json. */
        public const val AGENT_PACKAGE: String = "dev.openplayer:conformance-agent-jvm"
        public const val AGENT_VERSION: String = "0.0.0"
        public const val SPEC_VERSION: String = "1.0"

        /**
         * The device this reference agent emulates: platform android, family android (the Kotlin package family),
         * form factor mobile. A JVM is not an Android device, so os/model say so.
         */
        public val DEVICE: DeviceInfo = DeviceInfo(
            platform = "android",
            family = "android",
            formFactor = "mobile",
            deviceClass = "mid",
            model = "jvm-reference",
            manufacturer = "OpenPlayer",
            os = "jvm",
            osVersion = System.getProperty("java.version") ?: "0",
        )

        private val EMPTY = JsonObject(emptyMap())
    }
}
