// :conformance-harness — the harness side of the conformance protocol (§S19.2, schemas/conformance/harness-protocol.schema.json)
// shared by the JVM reference agent (:conformance-agent-jvm, java.net.http WebSockets) and the Android product agent
// (:conformance-agent-android, OkHttp WebSockets): JSON-RPC dispatch, player creation with the harness hooks, the
// mapping of `player.call` names onto the Kotlin API (§S2.3) and the loading of schemas/ (layer 1, error catalogue,
// platform mappings, profiles) from a file tree or Android assets. Plain Kotlin/JVM, no Android dependencies.
plugins {
    alias(libs.plugins.kotlin.jvm)
    `java-library`
}

kotlin {
    jvmToolchain(17)
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    api(project(":core"))

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
}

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
