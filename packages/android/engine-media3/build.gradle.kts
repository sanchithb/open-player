// :engine-media3 — the Media3 (ExoPlayer) engine adapter of the ANDROID track (ANDROID-1, plan.md §S5, Part V ANDROID):
// implements the Kotlin engine contract of :core (dev.openplayer.core.engine) on AndroidX Media3 ExoPlayer —
// DefaultMediaSourceFactory over an OpenPlayer DataSource stack (OkHttp, ResolvingDataSource request filter, per-type
// timeouts and retries), Player.Listener/AnalyticsListener → normalised §S5 events, MetadataOutput (emsg/EventStream,
// ID3, SCTE-35) and HLS EXT-X-DATERANGE → `metadata`, track mapping and selection, ABR caps through
// TrackSelectionParameters, errors through the `media3` rows of schemas/errors/platform-mappings.json (§S13.2).
// SurfaceView only. Android library (AGP built-in Kotlin); unit tests on the JVM with Robolectric.
plugins {
    alias(libs.plugins.android.library)
}

android {
    namespace = "dev.openplayer.engine.media3"
    compileSdk = libs.versions.android.compileSdk.get().toInt()
    buildToolsVersion = libs.versions.android.buildTools.get()

    defaultConfig {
        minSdk = libs.versions.android.minSdk.get().toInt()
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all { test ->
                test.systemProperty("openplayer.repoRoot", rootDir.resolve("../..").canonicalFile.path)
            }
        }
    }
}

kotlin {
    jvmToolchain(17)
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    api(project(":core"))
    api(libs.media3.exoplayer)
    implementation(libs.media3.exoplayer.dash)
    implementation(libs.media3.exoplayer.hls)
    implementation(libs.media3.datasource.okhttp)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.coroutines.android)

    testImplementation(libs.junit4)
    testImplementation(libs.robolectric)
}
