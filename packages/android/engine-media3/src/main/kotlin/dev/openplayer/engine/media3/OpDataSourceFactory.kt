package dev.openplayer.engine.media3

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import dev.openplayer.core.engine.NetRequest
import dev.openplayer.core.engine.RequestFilter
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.section
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import java.io.FileNotFoundException
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/**
 * Classifies a request of the current load as `manifest` or `segment` (§S5 request types) from its URI: the load URL and
 * playlist/manifest paths (.m3u8, .m3u, .mpd) are manifests, everything else is a segment. A DataSource sees only the
 * DataSpec, which does not say whether a chunk is an init segment, so init segments are reported as `segment`.
 */
public class RequestClassifier(private val manifestUrl: String) {
    public fun typeOf(uri: Uri): String {
        val s = uri.toString()
        if (s == manifestUrl) return "manifest"
        val path = (uri.path ?: "").lowercase()
        return if (path.endsWith(".m3u8") || path.endsWith(".m3u") || path.endsWith(".mpd")) "manifest" else "segment"
    }
}

/**
 * The OpenPlayer DataSource stack of a load (ANDROID-1 "OpDataSourceFactory"):
 * `ResolvingDataSource` (request filter: streaming.requestHeaders, Source.headers and streaming.urlTokens added by the
 * player's RequestFilter, §S5 networkHooks) → `DefaultDataSource` (file:, content:, asset: and data: URIs) → an HTTP data
 * source per request type over one OkHttp connection pool, so manifest and segment requests get their own
 * streaming.retry.timeoutMs.
 *
 * The filter is a suspend function of the player; it runs on the player's thread ([playerDispatcher]) while the loader
 * thread waits (at most [filterTimeoutMs]; on timeout the request goes out unfiltered).
 */
@OptIn(UnstableApi::class)
public class OpDataSourceFactory(
    context: Context,
    baseClient: OkHttpClient,
    retry: JsonObject,
    private val classifier: RequestClassifier,
    /** Headers expanded at load() (engines without filters); empty when [filter] adds them per request. */
    private val staticHeaders: Map<String, String>,
    private val filter: RequestFilter?,
    private val playerDispatcher: CoroutineDispatcher,
    userAgent: String?,
    private val filterTimeoutMs: Long = 10_000,
) : DataSource.Factory {
    private val manifestHttp: HttpDataSource.Factory
    private val segmentHttp: HttpDataSource.Factory
    private val base: DataSource.Factory

    init {
        val timeouts = retry.section("timeoutMs")
        fun client(ms: Long): OkHttpClient = baseClient.newBuilder()
            .connectTimeout(ms, TimeUnit.MILLISECONDS)
            .readTimeout(ms, TimeUnit.MILLISECONDS)
            .writeTimeout(ms, TimeUnit.MILLISECONDS)
            .build()
        manifestHttp = OkHttpDataSource.Factory(client((timeouts["manifest"].asNumber() ?: 10000.0).toLong())).setUserAgent(userAgent)
        segmentHttp = OkHttpDataSource.Factory(client((timeouts["segment"].asNumber() ?: 15000.0).toLong())).setUserAgent(userAgent)
        base = DefaultDataSource.Factory(context, DataSource.Factory { SwitchingHttpDataSource(manifestHttp.createDataSource(), segmentHttp.createDataSource(), classifier) })
    }

    override fun createDataSource(): DataSource = ResolvingDataSource(base.createDataSource(), Resolver())

    private inner class Resolver : ResolvingDataSource.Resolver {
        override fun resolveDataSpec(dataSpec: DataSpec): DataSpec {
            val scheme = dataSpec.uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") return dataSpec
            val headers = LinkedHashMap<String, String>()
            headers.putAll(staticHeaders)
            headers.putAll(dataSpec.httpRequestHeaders)
            val f = filter
            if (f == null) return if (staticHeaders.isEmpty()) dataSpec else dataSpec.buildUpon().setHttpRequestHeaders(headers).build()
            val req = NetRequest(type = classifier.typeOf(dataSpec.uri), url = dataSpec.uri.toString(), method = dataSpec.httpMethodString, headers = headers)
            val out = runBlocking {
                withTimeoutOrNull(filterTimeoutMs) { withContext(playerDispatcher) { f.filter(req) } }
            } ?: req
            return dataSpec.buildUpon().setUri(Uri.parse(out.url)).setHttpRequestHeaders(out.headers).build()
        }
    }
}

/**
 * Delegates to the manifest or the segment HTTP data source by request type. A connect or read timeout of open() is
 * reported as IO_NETWORK_CONNECTION_TIMEOUT ([Media3Errors.timeoutAware]): OkHttpDataSource hides it behind
 * IO_NETWORK_CONNECTION_FAILED, which would map a timeout to 1002 instead of 1003 (§S13.2, §S13.3).
 */
@OptIn(UnstableApi::class)
internal class SwitchingHttpDataSource(
    private val manifest: DataSource,
    private val segment: DataSource,
    private val classifier: RequestClassifier,
) : DataSource {
    private var current: DataSource? = null

    override fun addTransferListener(transferListener: TransferListener) {
        manifest.addTransferListener(transferListener)
        segment.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        val d = if (classifier.typeOf(dataSpec.uri) == "manifest") manifest else segment
        current = d
        try {
            return d.open(dataSpec)
        } catch (e: HttpDataSource.HttpDataSourceException) {
            throw Media3Errors.timeoutAware(e)
        }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int = current?.read(buffer, offset, length) ?: C.RESULT_END_OF_INPUT

    override fun getUri(): Uri? = current?.uri

    override fun getResponseHeaders(): Map<String, List<String>> = current?.responseHeaders ?: emptyMap()

    override fun close() {
        val d = current
        current = null
        d?.close()
    }
}

/**
 * Retries of manifest and segment requests by streaming.retry (config.schema.json ConfigStreamingRetry): network errors,
 * timeouts, 408, 429 and 5xx are retried; any other status fails at once (a manifest 404 or 410 then maps to 2009). The
 * delay before retry n (from 0) is min(maxDelayMs, baseDelayMs·2ⁿ) × U(0.8, 1.2); Retry-After (≤ 30 s) wins when
 * present. After maxAttempts attempts (the first included) the error is fatal. Track fallback (HLS playlist exclusion)
 * is Media3's default.
 */
@OptIn(UnstableApi::class)
public class OpLoadErrorPolicy(retry: JsonObject, private val random: Random = Random.Default) : DefaultLoadErrorHandlingPolicy() {
    private class Policy(val maxAttempts: Int, val baseDelayMs: Double, val maxDelayMs: Double)

    private fun policy(o: JsonObject, attempts: Int, base: Double, max: Double): Policy =
        Policy(maxOf(1, (o["maxAttempts"].asNumber() ?: attempts.toDouble()).toInt()), o["baseDelayMs"].asNumber() ?: base, o["maxDelayMs"].asNumber() ?: max)

    private val manifest = policy(retry.section("manifest"), 4, 500.0, 8000.0)
    private val segment = policy(retry.section("segment"), 4, 250.0, 4000.0)

    private fun policyFor(dataType: Int): Policy = if (dataType == C.DATA_TYPE_MANIFEST) manifest else segment

    /** Whether an error of a request may be retried (see the class rules). */
    public fun retriable(e: IOException): Boolean {
        val http = Media3Errors.httpError(e)
        if (http != null) return http.responseCode == 408 || http.responseCode == 429 || http.responseCode >= 500
        if (e is FileNotFoundException) return false
        if (e is androidx.media3.common.ParserException) return false
        return true
    }

    override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        val p = policyFor(loadErrorInfo.mediaLoadData.dataType)
        val e = loadErrorInfo.exception
        if (!retriable(e) || loadErrorInfo.errorCount >= p.maxAttempts) return C.TIME_UNSET
        val n = loadErrorInfo.errorCount - 1
        val retryAfter = Media3Errors.httpError(e)?.headerFields?.entries?.firstOrNull { it.key.equals("Retry-After", ignoreCase = true) }?.value?.firstOrNull()?.trim()?.toDoubleOrNull()
        if (retryAfter != null && retryAfter >= 0 && retryAfter <= 30) return (retryAfter * 1000).toLong()
        val delay = minOf(p.maxDelayMs, p.baseDelayMs * Math.pow(2.0, n.toDouble())) * (0.8 + 0.4 * random.nextDouble())
        return delay.toLong()
    }

    override fun getMinimumLoadableRetryCount(dataType: Int): Int = policyFor(dataType).maxAttempts
}
