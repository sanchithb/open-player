// :conformance-agent-jvm — JVM conformance agent (G1.2, ANDROID-1, plan.md §S19.2). Connects to the conformance runner
// over WebSocket (java.net.http) and answers the harness protocol (schemas/conformance/harness-protocol.schema.json)
// with the shared harness (:conformance-harness) over the :core player facade, its scripted engine and its mocked
// network service. kind "reference", platform "android" (see conformance/capabilities/jvm-reference.json).
//
//   sh ./gradlew :conformance-agent-jvm:run --args="--runner ws://127.0.0.1:7711/agent"
//   sh ./gradlew :conformance-agent-jvm:installDist   (then build/install/conformance-agent-jvm/bin/…)
plugins {
    alias(libs.plugins.kotlin.jvm)
    application
}

kotlin {
    jvmToolchain(17)
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    implementation(project(":conformance-harness"))

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
}

val repoRoot: File = rootDir.resolve("../..").canonicalFile

application {
    mainClass.set("dev.openplayer.conformance.agent.MainKt")
    applicationName = "conformance-agent-jvm"
}

tasks.named<JavaExec>("run") {
    workingDir = repoRoot
    systemProperty("openplayer.repoRoot", repoRoot.path)
}

tasks.test {
    useJUnitPlatform()
    systemProperty("openplayer.repoRoot", repoRoot.path)
    testLogging {
        events("failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
