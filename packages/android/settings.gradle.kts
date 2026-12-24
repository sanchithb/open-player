// OpenPlayer Android/JVM build (plan.md §9: Gradle Kotlin DSL multi-module).
// Modules: :schema (types generated from schemas/, G0.7); :core (Kotlin port of the platform-neutral reference
// core, G1.2); :conformance-agent-jvm (JVM conformance agent over the harness protocol, G1.2). Android modules
// (Media3 engine, app agent) are added by the ANDROID track.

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
include(":conformance-agent-jvm")
