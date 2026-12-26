package dev.openplayer.conformance.android

import android.content.Context
import android.content.res.AssetManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.view.SurfaceView
import android.view.ViewGroup
import android.widget.FrameLayout
import dev.openplayer.conformance.harness.AgentPlatform
import dev.openplayer.conformance.harness.HarnessView
import dev.openplayer.conformance.harness.ProductDisplay
import dev.openplayer.conformance.harness.ResourceTree
import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.overlay.Size
import dev.openplayer.core.platform.CryptoService
import dev.openplayer.core.platform.DeviceInfo
import dev.openplayer.core.platform.HttpException
import dev.openplayer.core.platform.HttpRequest
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.platform.JdkCrypto
import dev.openplayer.core.testing.MockHttp
import dev.openplayer.engine.media3.Media3Engine
import dev.openplayer.engine.media3.Media3EngineFactory
import dev.openplayer.engine.media3.Media3Options
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.roundToInt

/**
 * The Android product agent's platform (§S19.2): platform android, family android, the device's model and OS; product
 * engine Media3 (real media, §S19.3) next to the harness's scripted engine; the §S5 flags of the Media3 engine; a
 * SurfaceView per real-media player inside the activity's container. [verbose] attaches Media3's EventLogger (logcat
 * tag EventLogger) to every player.
 */
class AndroidPlatform(private val context: Context, private val container: FrameLayout, private val verbose: Boolean = false) : AgentPlatform {
    override val kind: String = "product"
    override val packageName: String = PACKAGE
    override val version: String = VERSION
    override val model: String = "${Build.MANUFACTURER} ${Build.MODEL}"
    override val osVersion: String = "android-${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"
    override val device: DeviceInfo = DeviceInfo(
        platform = "android",
        family = "android",
        formFactor = "mobile",
        deviceClass = "mid",
        os = "android",
        osVersion = Build.VERSION.RELEASE,
        model = Build.MODEL,
        manufacturer = Build.MANUFACTURER,
        locale = Locale.getDefault().toLanguageTag(),
        timezone = TimeZone.getDefault().id,
        devicePixelRatio = context.resources.displayMetrics.density.toDouble(),
        runtime = "android-${Build.VERSION.SDK_INT}",
    )
    override val productEngines: List<String> = listOf(Media3Engine.ID)
    override val productCapabilities: List<String> = listOf(
        "realMedia", "format:dash", "format:hls", "format:progressive",
        "engineFormat:media3.dash", "engineFormat:media3.hls", "engineFormat:media3.progressive",
    ) + Media3Engine.CAPABILITIES.names()
    override val crypto: CryptoService = JdkCrypto()

    override fun engines(engine: String?): List<EngineFactory> = listOf(Media3EngineFactory(context, Media3Options(eventLogger = verbose)))

    override suspend fun productDisplay(view: HarnessView): ProductDisplay = AndroidDisplay(container, view)

    override fun online(): Boolean? = isOnline(context)

    companion object {
        /** The product package this agent proves (plan.md §9: dev.openplayer:openplayer-android). */
        const val PACKAGE: String = "dev.openplayer:openplayer-android"
        const val VERSION: String = "0.0.0"
    }
}

/**
 * The view of a real-media player: a FrameLayout of the harness view size (logical pixels = dp) holding a SurfaceView
 * (ANDROID-1: "Surface. Always SurfaceView"). view.resize sets the new size and reports it (the requested logical size).
 * A view larger than the screen is laid out scaled down to fit it, keeping its aspect ratio: the reported (logical)
 * size is unchanged, but the surface the video is rendered into stays within the screen — the default 1920×1080 view
 * would otherwise be a 5040×2835-pixel surface at density 2.625, which an emulator composes in software.
 */
class AndroidDisplay(private val container: FrameLayout, view: HarnessView) : ProductDisplay {
    private val density = container.resources.displayMetrics.density
    private val frame = FrameLayout(container.context)
    private val surface = SurfaceView(container.context)
    private var size = Size(view.width, view.height)
    private val listeners = CopyOnWriteArrayList<(Size) -> Unit>()

    init {
        frame.addView(surface, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        container.addView(frame, layoutFor(view.width, view.height))
    }

    /** Layout of a logical size: dp → pixels, scaled down to fit the screen. */
    private fun layoutFor(width: Double, height: Double): FrameLayout.LayoutParams {
        val metrics = container.resources.displayMetrics
        val w = width * density
        val h = height * density
        val scale = minOf(1.0, metrics.widthPixels / w, metrics.heightPixels / h).takeIf { it.isFinite() && it > 0 } ?: 1.0
        return FrameLayout.LayoutParams((w * scale).roundToInt().coerceAtLeast(1), (h * scale).roundToInt().coerceAtLeast(1))
    }

    override fun mediaView(): Any = surface

    override fun viewSize(): Size = size

    override fun onViewResize(cb: (Size) -> Unit): () -> Unit {
        listeners.add(cb)
        return { listeners.remove(cb) }
    }

    override val overlayScopes: List<String> = listOf("player", "app")

    override suspend fun resizeView(width: Double, height: Double) {
        frame.layoutParams = layoutFor(width, height)
        frame.requestLayout()
        size = Size(width, height)
        for (cb in listeners) cb(size)
    }

    override fun release() {
        container.removeView(frame)
    }
}

/** schemas/ in the APK assets. */
class AssetTree(private val assets: AssetManager, private val root: String) : ResourceTree {
    private fun full(path: String): String = if (path.isEmpty()) root else "$root/$path"

    override fun list(dir: String): List<String> = assets.list(full(dir))?.sorted() ?: emptyList()

    override fun isDirectory(path: String): Boolean = assets.list(full(path))?.isNotEmpty() == true

    override fun read(path: String): String? = try {
        assets.open(full(path)).use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (_: IOException) {
        null
    }
}

/**
 * The agent's network service: `net.mock` routes; a request no route answers goes to the real network when it is for the
 * media server (licence and key requests of real-media vectors), otherwise it fails with a network error. Every request
 * is captured. Engine requests (Media3's OkHttp data sources) do not use it; the runner sees them in the server's log.
 */
class MediaHttp(private val origins: List<String>, private val client: OkHttpClient) : MockHttp() {
    override suspend fun passThrough(req: HttpRequest): HttpResponse? {
        if (origins.none { req.url.startsWith(it) }) return null
        return withContext(Dispatchers.IO) {
            val builder = Request.Builder().url(req.url)
            for ((k, v) in req.headers) builder.header(k, v)
            val body = req.body
            builder.method(req.method, if (body != null || req.method == "POST" || req.method == "PUT") (body ?: ByteArray(0)).toRequestBody() else null)
            try {
                client.newCall(builder.build()).execute().use { r ->
                    val headers = LinkedHashMap<String, String>()
                    for (name in r.headers.names()) headers[name.lowercase()] = r.headers(name).joinToString(", ")
                    HttpResponse(r.code, r.request.url.toString(), headers, r.body?.bytes() ?: ByteArray(0))
                }
            } catch (e: IOException) {
                throw HttpException("network", "${req.method} ${req.url}: ${e.message}")
            }
        }
    }
}

/** Online state for the error context of §S13.2 (media3 2001 → 1001 when offline). */
fun isOnline(context: Context): Boolean? = try {
    val cm = context.getSystemService(ConnectivityManager::class.java)
    val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
    caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
} catch (_: SecurityException) {
    null
}
