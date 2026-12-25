// Root build: plugin versions come from gradle/libs.versions.toml; each module applies what it needs. The Android
// modules (Android Gradle Plugin, built-in Kotlin) are included by settings.gradle.kts only when an Android SDK is found.
plugins {
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.android.application) apply false
}
