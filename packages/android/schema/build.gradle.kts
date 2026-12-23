// :schema — Kotlin types generated from schemas/*.schema.json (G0.7). A plain Kotlin/JVM library so
// that Android modules, JVM tools and tests can all depend on it.
// Sources in src/main/kotlin/dev/openplayer/schema/generated are GENERATED: regenerate them with
//   node tools/schema-tools/src/cli.mjs generate
plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
    `java-library`
}

kotlin {
    jvmToolchain(17)
    explicitApi()
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    api(libs.kotlinx.serialization.json)

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
}

// The round-trip tests read the JSON examples and data files straight from the repository.
val repoRoot: File = rootDir.resolve("../..").canonicalFile
val schemasDir: File = repoRoot.resolve("schemas")
val fixturesDir: File = repoRoot.resolve("tools/schema-tools/test/fixtures/schemas")

tasks.test {
    useJUnitPlatform()
    systemProperty("openplayer.schemasDir", schemasDir.path)
    systemProperty("openplayer.fixturesDir", fixturesDir.path)
    inputs.dir(schemasDir).withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("schemas")
    inputs.dir(fixturesDir).withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("fixtures")
    testLogging {
        events("failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
