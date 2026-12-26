package dev.openplayer.engine.media3

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import dev.openplayer.core.engine.EngineErrorMapping
import dev.openplayer.core.errors.MapContext
import dev.openplayer.core.errors.MapInput
import java.net.SocketTimeoutException

/**
 * Media3 error mapping (§S13.2, the `media3` rows of schemas/errors/platform-mappings.json): a [PlaybackException]
 * becomes the namespaced platform code `media3:<errorCode>` with the HTTP status of the failed request and the
 * context the rows use (request type, online state); the shared table (EngineServices.mapError, common rules first)
 * gives the OpenPlayer code.
 *
 * Exact rules:
 *  - platformCode: `media3:<PlaybackException.errorCode>`, except that IO_NETWORK_CONNECTION_FAILED (2001) whose cause
 *    chain holds a [SocketTimeoutException] is IO_NETWORK_CONNECTION_TIMEOUT (2002, → 1003): Media3's OkHttpDataSource
 *    wraps OkHttp's failure (IOException → ExecutionException → SocketTimeoutException), which hides the timeout from
 *    HttpDataSourceException.createForIOException ([timeoutAware] corrects the exception itself in the engine's data
 *    sources; this rule covers data sources that do not go through it).
 *  - httpStatus: the response code of the first [HttpDataSource.InvalidResponseCodeException] in the cause chain.
 *  - requestType: the type of the last failed load whose URI is the failed request's URI (AnalyticsListener.onLoadError:
 *    C.DATA_TYPE_MANIFEST → manifest, MEDIA_INITIALIZATION → init, MEDIA → segment, DRM → license, other → other);
 *    when the failed request is not known, "manifest" while no manifest was loaded yet (the source itself failed).
 *  - online: the platform's DeviceService.online() (ConnectivityManager on Android), when known.
 *  - fatal: every onPlayerError leaves ExoPlayer in STATE_IDLE, so the engine reports it fatal (§S3 rule 7), except
 *    BEHIND_LIVE_WINDOW (2007, recoverable), which the engine handles itself by re-preparing at the live edge and
 *    reports as a warning.
 */
@OptIn(UnstableApi::class)
public object Media3Errors {
    public const val SOURCE: String = "media3"

    /** Request type of a Media3 load (C.DATA_TYPE_*) as a §S5 request type. */
    public fun requestTypeOf(dataType: Int): String = when (dataType) {
        C.DATA_TYPE_MANIFEST -> "manifest"
        C.DATA_TYPE_MEDIA_INITIALIZATION -> "init"
        C.DATA_TYPE_MEDIA, C.DATA_TYPE_MEDIA_PROGRESSIVE_LIVE -> "segment"
        C.DATA_TYPE_DRM -> "license"
        else -> "other"
    }

    /** The first HTTP error of the cause chain, or null. */
    public fun httpError(e: Throwable?): HttpDataSource.InvalidResponseCodeException? {
        var c: Throwable? = e
        var depth = 0
        while (c != null && depth < 16) {
            if (c is HttpDataSource.InvalidResponseCodeException) return c
            c = c.cause
            depth++
        }
        return null
    }

    /** The first HTTP data-source failure of the cause chain (its DataSpec names the failed request), or null. */
    public fun httpFailure(e: Throwable?): HttpDataSource.HttpDataSourceException? {
        var c: Throwable? = e
        var depth = 0
        while (c != null && depth < 16) {
            if (c is HttpDataSource.HttpDataSourceException) return c
            c = c.cause
            depth++
        }
        return null
    }

    /** The first [SocketTimeoutException] of the cause chain (a connect or read timeout), or null. */
    public fun timeoutOf(e: Throwable?): SocketTimeoutException? {
        var c: Throwable? = e
        var depth = 0
        while (c != null && depth < 16) {
            if (c is SocketTimeoutException) return c
            c = c.cause
            depth++
        }
        return null
    }

    /** The error code of a playback error with a hidden timeout corrected (see the object rules). */
    public fun errorCodeOf(e: PlaybackException): Int =
        if (e.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED && timeoutOf(e) != null) PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT else e.errorCode

    /**
     * An HTTP data-source failure with a hidden timeout reported as IO_NETWORK_CONNECTION_TIMEOUT (the exception
     * unchanged otherwise): OkHttpDataSource.open() wraps OkHttp's SocketTimeoutException in an IOException, so Media3
     * classifies it as IO_NETWORK_CONNECTION_FAILED.
     */
    public fun timeoutAware(e: HttpDataSource.HttpDataSourceException): HttpDataSource.HttpDataSourceException {
        if (e.reason != PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED || e is HttpDataSource.InvalidResponseCodeException) return e
        val timeout = timeoutOf(e) ?: return e
        return HttpDataSource.HttpDataSourceException(timeout, e.dataSpec, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT, e.type)
    }

    /** The §S13.2 mapping input of a playback error (reasonHeader: the X-OpenPlayer-Reason response header). */
    public fun inputOf(e: PlaybackException, requestType: String?, online: Boolean?): MapInput {
        val http = httpError(e)
        val reason = http?.headerFields?.entries?.firstOrNull { it.key.equals("X-OpenPlayer-Reason", ignoreCase = true) }?.value?.firstOrNull()
        return MapInput(
            source = SOURCE,
            platformCode = "$SOURCE:${errorCodeOf(e)}",
            httpStatus = http?.responseCode,
            context = MapContext(requestType = requestType, fatal = e.errorCode != PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW, online = online, reasonHeader = reason),
        )
    }

    /** The mapping, or the source's fallback (3003, recoverable) when the table does not know the source. */
    public fun codeOf(mapping: EngineErrorMapping?): Int = mapping?.code ?: 3003

    /** Developer message of a playback error (never shown to end users). */
    public fun messageOf(e: PlaybackException): String {
        val http = httpError(e)
        val base = "${PlaybackException.getErrorCodeName(errorCodeOf(e))}: ${e.message ?: "playback error"}"
        return if (http != null) "$base (HTTP ${http.responseCode} ${http.dataSpec.uri})" else base
    }
}
