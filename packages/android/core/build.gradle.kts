// :core — Kotlin port of the platform-neutral reference core (G1.2): the same modules as packages/js/core
// (reference generator, stable buckets, key chains, configuration layers, locks, guards, overrides, macros,
// state machine, virtual clock, overlay layout and scheduler, errors), plus the player composition the
// conformance agents drive. A plain Kotlin/JVM library without Android dependencies, so the Android modules
// (Media3 engine, app agent) can depend on it unchanged.
plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
    `java-library`
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    api(project(":schema"))
    api(libs.kotlinx.serialization.json)
    api(libs.kotlinx.coroutines.core)

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
}

// Unit tests read the contracts (schemas/, the TS core's test fixtures) straight from the repository.
val repoRoot: File = rootDir.resolve("../..").canonicalFile

tasks.test {
    useJUnitPlatform()
    systemProperty("openplayer.repoRoot", repoRoot.path)
    inputs.dir(repoRoot.resolve("schemas")).withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("schemas")
    testLogging {
        events("failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
