// :conformance-agent-android — the Android product conformance agent (ANDROID-1, plan.md §S19.2): an app that embeds
// :core, :engine-media3 and the shared harness (:conformance-harness) and connects to the conformance runner with
// OkHttp WebSockets (ws://10.0.2.2:<port>/agent from an emulator, or adb reverse). Scripted vectors run on the scripted
// engine; real-media vectors (§S19.3) on Media3 in a SurfaceView. kind "product", package
// dev.openplayer:openplayer-android (conformance/capabilities/android-media3.json).
//
//   ./gradlew :conformance-agent-android:assembleDebug
//   adb install -r conformance-agent-android/build/outputs/apk/debug/conformance-agent-android-debug.apk
//   adb shell am start -n dev.openplayer.conformance.android/.AgentActivity -e runner ws://10.0.2.2:7700/agent -e media http://10.0.2.2:8700
plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "dev.openplayer.conformance.android"
    compileSdk = libs.versions.android.compileSdk.get().toInt()
    buildToolsVersion = libs.versions.android.buildTools.get()

    defaultConfig {
        applicationId = "dev.openplayer.conformance.android"
        minSdk = libs.versions.android.minSdk.get().toInt()
        targetSdk = libs.versions.android.targetSdk.get().toInt()
        versionCode = 1
        versionName = "0.0.0"
    }

    compileOptions {
        // :core uses java.time (API 26+); minSdk 24 desugars it.
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources {
            excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/versions/9/previous-compilation-data.bin")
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
    implementation(project(":conformance-harness"))
    implementation(project(":engine-media3"))
    implementation(libs.okhttp)
    implementation(libs.kotlinx.coroutines.android)
    coreLibraryDesugaring(libs.desugar.jdk.libs)
}

/** Copies the contracts the agent loads (schemas/: JSON Schemas, error catalogue and mappings, profiles) into the APK assets. */
abstract class AgentAssets : DefaultTask() {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val schemas: DirectoryProperty

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @get:Inject
    abstract val fs: FileSystemOperations

    @TaskAction
    fun copy() {
        fs.sync {
            from(schemas) {
                include("**/*.schema.json", "errors/catalogue.json", "errors/platform-mappings.json", "profiles/*.json")
                exclude("**/examples/**")
            }
            into(outputDir.dir("schemas"))
        }
    }
}

val agentAssets = tasks.register<AgentAssets>("agentAssets") {
    schemas.set(rootDir.resolve("../../schemas"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(agentAssets, AgentAssets::outputDir)
    }
}
