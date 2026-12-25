package dev.openplayer.conformance.harness

import dev.openplayer.core.config.ConfigSchema
import dev.openplayer.core.config.SchemaRegistry
import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.PlatformErrorMapper
import dev.openplayer.core.player.PlayerResources
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.util.JsonUtil
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

/** A read-only tree of files (the repository's schemas/ on the JVM, APK assets on Android). Paths use "/". */
public interface ResourceTree {
    /** Names of the entries of a directory ("" = the root), or an empty list when it does not exist. */
    public fun list(dir: String): List<String>
    public fun isDirectory(path: String): Boolean

    /** UTF-8 text of a file, or null when it does not exist. */
    public fun read(path: String): String?
}

/** A [ResourceTree] over a directory of the file system. */
public class FileTree(public val root: File) : ResourceTree {
    private fun file(path: String): File = if (path.isEmpty()) root else File(root, path)
    override fun list(dir: String): List<String> = file(dir).list()?.sorted() ?: emptyList()
    override fun isDirectory(path: String): Boolean = file(path).isDirectory
    override fun read(path: String): String? = file(path).takeIf { it.isFile }?.readText(Charsets.UTF_8)
}

/**
 * Loads the machine-readable contracts an agent works from (port of conformance/agents/stub-node/src/resources.ts):
 * the JSON Schemas (layer 1, keyed arrays and x-apply of config.schema.json), the error catalogue, the platform error
 * mappings and the compliance profiles. Every file is optional: a missing file is reported once and the agent
 * degrades instead of failing. The Kotlin agents have no JSON Schema validator, so configuration layers are not
 * validated (§S4.2 step f is skipped, as in the TS reference without Ajv).
 */
public class AgentResources(public val player: PlayerResources, public val problems: List<String>) {
    public val mapper: PlatformErrorMapper get() = player.mappings
    public val catalogue: ErrorCatalogue get() = player.catalogue

    public companion object {
        private fun walk(tree: ResourceTree, dir: String, out: MutableList<String> = mutableListOf()): MutableList<String> {
            for (name in tree.list(dir)) {
                val p = if (dir.isEmpty()) name else "$dir/$name"
                if (tree.isDirectory(p)) {
                    if (name == "examples" || name == "node_modules") continue
                    walk(tree, p, out)
                } else out.add(p)
            }
            return out
        }

        /** Loads schemas/ from [tree] (its root is the schemas directory). */
        public fun load(tree: ResourceTree, loadBundle: (suspend (String) -> String?)? = null): AgentResources {
            val problems = mutableListOf<String>()
            fun readJson(p: String): JsonElement? = tree.read(p)?.let { JsonUtil.parse(it) }
            val docs = mutableListOf<JsonElement>()
            for (f in walk(tree, "").filter { it.endsWith(".schema.json") }) {
                try {
                    val d = readJson(f)
                    if (d is JsonObject && (d["\$id"] as? JsonPrimitive)?.isString == true) docs.add(d)
                } catch (e: Exception) {
                    problems.add("$f: ${e.message}")
                }
            }
            val registry = SchemaRegistry(docs)
            if (!registry.has(ConfigSchema.CONFIG_SCHEMA_ID)) {
                problems.add("schemas/config.schema.json not found: layer 1 defaults are empty and x-apply uses the §S4.6 fallback table")
            }
            problems.add("no JSON Schema validator in the Kotlin agents: configuration layers are not validated (§S4.2 step f)")
            val catalogue = readJson("errors/catalogue.json")?.let { ErrorCatalogue.fromDocument(it) } ?: run {
                problems.add("schemas/errors/catalogue.json not found: using the built-in subset of §S13.3")
                ErrorCatalogue()
            }
            val mapper = readJson("errors/platform-mappings.json")?.let { PlatformErrorMapper.fromDocument(it) } ?: run {
                problems.add("schemas/errors/platform-mappings.json not found: errors.map has no sources")
                PlatformErrorMapper(emptyList(), emptyList(), emptyList())
            }
            val profiles = LinkedHashMap<String, ComplianceProfile>()
            for (f in walk(tree, "profiles")) {
                if (!f.endsWith(".json") || f.endsWith(".schema.json")) continue
                try {
                    val d = readJson(f) as? JsonObject ?: continue
                    ComplianceProfile.fromJson(d)?.let { profiles[it.id] = it }
                } catch (e: Exception) {
                    problems.add("$f: ${e.message}")
                }
            }
            val player = PlayerResources(catalogue = catalogue, mappings = mapper, schemas = registry, validator = null, profiles = profiles, loadBundle = loadBundle)
            // Layer 1 is derived once per process, not during the first create() of a vector.
            if (player.configSchema.defaults.isEmpty() && registry.has(ConfigSchema.CONFIG_SCHEMA_ID)) problems.add("config.schema.json yields no defaults (layer 1 empty)")
            return AgentResources(player, problems)
        }
    }
}
