package dev.openplayer.conformance.agent

import dev.openplayer.core.config.ConfigSchema
import dev.openplayer.core.config.SchemaRegistry
import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.PlatformErrorMapper
import dev.openplayer.core.player.CoreResources
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.util.JsonUtil
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

/**
 * Loads the machine-readable contracts the agent works from (port of conformance/agents/stub-node/src/resources.ts):
 * the JSON Schemas (layer 1, keyed arrays and x-apply of config.schema.json), the error catalogue, the platform
 * error mappings and the compliance profiles. Every file is optional: a missing file is reported once on stderr
 * and the agent degrades instead of failing. The JVM agent has no JSON Schema validator (see the G1.2 report),
 * so configuration layers are not validated (§S4.2 step f is skipped, as in the TS reference without Ajv).
 */
public class AgentResources(public val repoRoot: File, public val schemasDir: File, public val core: CoreResources, public val problems: List<String>) {
    public companion object {
        private fun walk(dir: File, out: MutableList<File> = mutableListOf()): MutableList<File> {
            val children = dir.listFiles() ?: return out
            for (f in children.sortedBy { it.name }) {
                if (f.isDirectory) {
                    if (f.name == "examples" || f.name == "node_modules") continue
                    walk(f, out)
                } else out.add(f)
            }
            return out
        }

        private fun readJson(f: File): JsonElement = JsonUtil.parse(f.readText(Charsets.UTF_8))

        public fun load(schemasDir: File): AgentResources {
            val problems = mutableListOf<String>()
            val repoRoot = schemasDir.absoluteFile.parentFile
            val docs = mutableListOf<JsonElement>()
            for (f in walk(schemasDir).filter { it.name.endsWith(".schema.json") }) {
                try {
                    val d = readJson(f)
                    if (d is JsonObject && (d["\$id"] as? JsonPrimitive)?.isString == true) docs.add(d)
                } catch (e: Exception) {
                    problems.add("${f.path}: ${e.message}")
                }
            }
            val registry = SchemaRegistry(docs)
            if (!registry.has(ConfigSchema.CONFIG_SCHEMA_ID)) {
                problems.add("schemas/config.schema.json not found: layer 1 defaults are empty and x-apply uses the §S4.6 fallback table")
            }
            problems.add("no JSON Schema validator in the JVM agent: configuration layers are not validated (§S4.2 step f)")

            val catFile = File(schemasDir, "errors/catalogue.json")
            val catalogue = if (catFile.exists()) ErrorCatalogue.fromDocument(readJson(catFile)) else {
                problems.add("schemas/errors/catalogue.json not found: using the built-in subset of §S13.3")
                ErrorCatalogue()
            }
            val mapFile = File(schemasDir, "errors/platform-mappings.json")
            val mapper = if (mapFile.exists()) PlatformErrorMapper.fromDocument(readJson(mapFile)) else {
                problems.add("schemas/errors/platform-mappings.json not found: errors.map has no sources")
                PlatformErrorMapper(emptyList(), emptyList(), emptyList())
            }
            val profiles = LinkedHashMap<String, ComplianceProfile>()
            for (f in walk(File(schemasDir, "profiles"))) {
                if (!f.name.endsWith(".json") || f.name.endsWith(".schema.json")) continue
                try {
                    val d = readJson(f) as? JsonObject ?: continue
                    ComplianceProfile.fromJson(d)?.let { profiles[it.id] = it }
                } catch (e: Exception) {
                    problems.add("${f.path}: ${e.message}")
                }
            }
            val core = CoreResources(registry, null, catalogue, mapper, profiles)
            return AgentResources(repoRoot, schemasDir, core, problems)
        }
    }
}
