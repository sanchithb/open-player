package dev.openplayer.conformance.agent

import dev.openplayer.core.player.EngineAdapter
import dev.openplayer.core.player.EngineContext
import dev.openplayer.core.state.RecoveryStep
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The harness's scripted engine (§S19.2 "Scripted engine"): records the commands it receives (load, play,
 * pause, seek, recover, unload) and plays nothing. The events it "produces" are the HarnessEngineEvents the
 * runner injects with engine.emit, fed to ReferencePlayer.handleEngineEvents.
 */
public class ScriptedEngine(private val ctx: EngineContext) : EngineAdapter {
    public data class Command(val cmd: String, val args: List<JsonElement>, val generation: Int, val mono: Double)

    override val id: String = "scripted"

    public val commands: MutableList<Command> = mutableListOf()

    private fun record(cmd: String, args: List<JsonElement>) {
        val c = Command(cmd, args, ctx.generation(), ctx.clock().now())
        commands.add(c)
        ctx.log("scripted engine ← $cmd", jsonObjectOf("args" to JsonArray(args), "generation" to JsonPrimitive(c.generation)))
    }

    override fun load(source: JsonObject, startPosition: Double?, generation: Int) {
        record("load", listOf(source, startPosition?.let { jsonNum(it) } ?: JsonNull, JsonPrimitive(generation)))
    }

    override fun play(): Unit = record("play", emptyList())

    override fun pause(): Unit = record("pause", emptyList())

    override fun seek(position: Double, mode: String): Unit = record("seek", listOf(jsonNum(position), JsonPrimitive(mode)))

    override fun recover(step: RecoveryStep, attempt: Int): Unit = record("recover", listOf(JsonPrimitive(step.wire), JsonPrimitive(attempt)))

    override fun unload(): Unit = record("unload", emptyList())
}
