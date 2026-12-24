package dev.openplayer.core

import dev.openplayer.core.util.JsonUtil
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.io.File

/** Test helpers: the repository root (system property set by Gradle) and JSON literals. */
object TestSupport {
    val repoRoot: File by lazy {
        System.getProperty("openplayer.repoRoot")?.let { File(it) }
            ?: generateSequence(File(".").absoluteFile) { it.parentFile }.first { File(it, "schemas").isDirectory && File(it, "conformance").isDirectory }
    }

    fun file(rel: String): File = File(repoRoot, rel)

    fun readJson(rel: String): JsonElement = JsonUtil.parse(file(rel).readText(Charsets.UTF_8))
}

/** Parses a JSON literal written with single quotes for readability. */
fun j(text: String): JsonElement = JsonUtil.parse(text.replace('\'', '"'))

fun jo(text: String): JsonObject = j(text) as JsonObject
