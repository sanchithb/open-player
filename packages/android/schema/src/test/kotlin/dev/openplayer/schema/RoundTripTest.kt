package dev.openplayer.schema

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assertions.fail
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.assertThrows
import java.io.File
import dev.openplayer.schema.fixtures.KitchenSink as FixtureKitchenSink
import dev.openplayer.schema.fixtures.MarkerStyle as FixtureMarkerStyle
import dev.openplayer.schema.fixtures.SchemaRegistry as FixtureRegistry
import dev.openplayer.schema.generated.SchemaRegistry as GeneratedRegistry

/**
 * Schema round-trip tests (G0.7): every valid example (`<dir>/examples/<name>/<file>.json`) and every
 * data file that names an OpenPlayer schema in "$schema" is decoded into the generated root type,
 * encoded again and compared with the original under [JsonComparison]'s rule.
 */
class RoundTripTest {
    /** The default configuration: unknown members are errors and null members are written. */
    private val json = Json

    @TestFactory
    fun realSchemas(): List<DynamicTest> = cases(dir("openplayer.schemasDir"), GeneratedRegistry.rootSerializers)

    @TestFactory
    fun fixtureSchemas(): List<DynamicTest> = cases(dir("openplayer.fixturesDir"), FixtureRegistry.rootSerializers)

    @Test
    fun fixturesCoverEveryRootType() {
        val covered = documents(dir("openplayer.fixturesDir")).map { it.second }.toSet()
        assertEquals(FixtureRegistry.rootSerializers.keys, covered, "every fixture root type has at least one example")
    }

    @Test
    fun requiredNullableMemberIsWrittenAsNull() {
        val text = json.encodeToString(FixtureMarkerStyle.serializer(), FixtureMarkerStyle(icon = null, color = "#FFFFFF"))
        assertEquals("""{"icon":null,"color":"#FFFFFF"}""", text)
    }

    @Test
    fun unknownEnumValueIsRejected() {
        assertThrows<SerializationException> {
            val decoded = json.decodeFromString(FixtureKitchenSink.serializer(), """{"version":1,"id":"x","kind":"Forced-Message"}""")
            fail("unexpectedly decoded: $decoded")
        }
    }

    @Test
    fun unknownMemberOfClosedObjectIsRejected() {
        assertThrows<SerializationException> {
            val decoded = json.decodeFromString(FixtureKitchenSink.serializer(), """{"version":1,"id":"x","kind":"osd","notInSchema":true}""")
            fail("unexpectedly decoded: $decoded")
        }
    }

    @Test
    fun comparisonRuleCatchesLossAndIgnoresNulls() {
        val a = Json.parseToJsonElement("""{"a":1,"b":null,"c":[1,null],"d":{"e":1.0}}""")
        assertNull(JsonComparison.firstDifference(a, Json.parseToJsonElement("""{"c":[1.0,null],"a":1,"d":{"e":1}}""")))
        assertEquals("/d/e: member lost by the round trip (was 1.0)", JsonComparison.firstDifference(a, Json.parseToJsonElement("""{"a":1,"c":[1,null],"d":{}}""")))
        assertTrue(JsonComparison.firstDifference(a, Json.parseToJsonElement("""{"a":1,"c":[1],"d":{"e":1}}""")) != null)
        assertTrue(JsonComparison.firstDifference(a, Json.parseToJsonElement("""{"a":"1","c":[1,null],"d":{"e":1}}""")) != null)
    }

    private fun dir(property: String): File =
        File(requireNotNull(System.getProperty(property)) { "system property $property is not set (run the tests through Gradle)" })

    /** (file, schema id) of every round-trip input below [root]. */
    private fun documents(root: File): List<Pair<File, String>> {
        if (!root.isDirectory) return emptyList()
        val out = mutableListOf<Pair<File, String>>()
        root.resolve("examples").listFiles()?.filter { it.isDirectory }?.sortedBy { it.name }?.forEach { schemaDir ->
            schemaDir.listFiles { f -> f.isFile && f.name.endsWith(".json") }?.sortedBy { it.name }?.forEach {
                out += it to "$ID_PREFIX${schemaDir.name}/v1.json"
            }
        }
        root.walkTopDown()
            .onEnter { d -> d == root || (d.name != "examples" && d.name != "node_modules" && !(d.name == "tokens" && d.parentFile == root)) }
            .filter { it.isFile && it.name.endsWith(".json") && !it.name.endsWith(".schema.json") }
            .sortedBy { it.path }
            .forEach { file ->
                val schema = (Json.parseToJsonElement(file.readText()) as? JsonObject)?.get("\$schema") as? JsonPrimitive
                if (schema != null && schema.isString && schema.content.startsWith(ID_PREFIX)) out += file to schema.content
            }
        return out
    }

    private fun cases(root: File, registry: Map<String, KSerializer<*>>): List<DynamicTest> =
        documents(root).mapNotNull { (file, id) ->
            @Suppress("UNCHECKED_CAST")
            val serializer = registry[id] as KSerializer<Any?>? ?: return@mapNotNull null
            DynamicTest.dynamicTest(file.relativeTo(root).invariantSeparatorsPath) {
                val text = file.readText()
                val original: JsonElement = Json.parseToJsonElement(text)
                val decoded = json.decodeFromString(serializer, text)
                val encoded = json.encodeToJsonElement(serializer, decoded)
                val difference = JsonComparison.firstDifference(original, encoded)
                assertNull(difference) { "${file.path}: $difference" }
            }
        }

    private companion object {
        const val ID_PREFIX = "https://openplayer.dev/schemas/"
    }
}
