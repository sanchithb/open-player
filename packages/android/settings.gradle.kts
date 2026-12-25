// OpenPlayer Android/JVM build (plan.md §9: Gradle Kotlin DSL multi-module).
// JVM modules: :schema (types generated from schemas/, G0.7); :core (Kotlin port of the platform-neutral core and the
// player facade, G1.2 and ANDROID-1); :conformance-harness (the harness side of the conformance protocol shared by the
// agents); :conformance-agent-jvm (JVM reference agent, G1.2).
// Android modules (ANDROID-1): :engine-media3 (the Media3 engine adapter) and :conformance-agent-android (the Android
// product agent). They are included when an Android SDK is found (local.properties sdk.dir, ANDROID_HOME or
// ANDROID_SDK_ROOT), so JVM-only machines keep building the JVM modules; -Popenplayer.android=false excludes them.

pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        mavenCentral()
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
    }
}

rootProject.name = "openplayer-android"

include(":schema")
include(":core")
include(":conformance-harness")
include(":conformance-agent-jvm")

val androidEnabled: Boolean = run {
    if (providers.gradleProperty("openplayer.android").orNull == "false") return@run false
    val props = java.util.Properties()
    val local = settingsDir.resolve("local.properties")
    if (local.isFile) local.inputStream().use { props.load(it) }
    val sdk = props.getProperty("sdk.dir") ?: providers.environmentVariable("ANDROID_HOME").orNull ?: providers.environmentVariable("ANDROID_SDK_ROOT").orNull
    sdk != null && File(sdk).isDirectory
}

if (androidEnabled) {
    include(":engine-media3")
    include(":conformance-agent-android")
} else {
    logger.lifecycle("openplayer: no Android SDK found (local.properties sdk.dir, ANDROID_HOME, ANDROID_SDK_ROOT): building the JVM modules only")
}
