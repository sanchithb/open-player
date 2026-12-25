package dev.openplayer.engine.media3

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.PlatformErrorMapper
import dev.openplayer.core.util.JsonUtil
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.io.IOException

/**
 * §S13.2 for Media3: every `media3` row of schemas/errors/platform-mappings.json (and the common rules before them) as
 * the engine evaluates them — PlaybackException → MapInput (platform code, HTTP status of the failed request, request
 * type, online state) → the shared table.
 */
@OptIn(UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
class Media3ErrorsTest {
    private val repoRoot: File = System.getProperty("openplayer.repoRoot")?.let { File(it) }
        ?: generateSequence(File(".").absoluteFile) { it.parentFile }.first { File(it, "schemas").isDirectory }
    private val mapper = PlatformErrorMapper.fromDocument(JsonUtil.parse(File(repoRoot, "schemas/errors/platform-mappings.json").readText()))
    private val catalogue = ErrorCatalogue.fromDocument(JsonUtil.parse(File(repoRoot, "schemas/errors/catalogue.json").readText()))

    private fun http(status: Int, uri: String = "https://cdn.example.com/a.mpd", headers: Map<String, List<String>> = emptyMap()): HttpDataSource.InvalidResponseCodeException =
        HttpDataSource.InvalidResponseCodeException(status, "status $status", null, headers, DataSpec(Uri.parse(uri)), ByteArray(0))

    private fun code(errorCode: Int, cause: Throwable? = null, requestType: String? = null, online: Boolean? = true): Int? {
        val e = PlaybackException("test", cause, errorCode)
        val input = Media3Errors.inputOf(e, requestType, online)
        assertEquals("media3:$errorCode", input.platformCode)
        return mapper.resolve(input).code
    }

    @Test
    fun `network rows`() {
        assertEquals(1001, code(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, online = false))
        assertEquals(1002, code(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, online = true))
        assertEquals(1003, code(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT))
        assertEquals(1002, code(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, http(503), "segment"))
        assertEquals(2009, code(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, http(404), "manifest"))
        assertEquals(2009, code(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, http(410), "manifest"))
        assertEquals(1002, code(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, http(404), "segment"))
        // Common rules first: HTTP 451, or 403 with X-OpenPlayer-Reason: geo, is geo-blocking whatever the source row.
        assertEquals(1008, code(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, http(451), "segment"))
        assertEquals(1008, code(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, http(403, headers = mapOf("x-openplayer-reason" to listOf("Geo"))), "segment"))
        assertEquals(1002, code(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, http(403), "segment"))
    }

    @Test
    fun `manifest, decoder, audio and DRM rows`() {
        assertEquals(2007, code(PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW))
        assertEquals(2001, code(PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED))
        assertEquals(3004, code(PlaybackException.ERROR_CODE_DECODER_INIT_FAILED))
        assertEquals(3001, code(PlaybackException.ERROR_CODE_DECODING_FAILED))
        assertEquals(3002, code(PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES))
        assertEquals(3007, code(PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED))
        assertEquals(4001, code(PlaybackException.ERROR_CODE_DRM_SCHEME_UNSUPPORTED))
        assertEquals(4007, code(PlaybackException.ERROR_CODE_DRM_PROVISIONING_FAILED))
        assertEquals(4004, code(PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED, http(403, "https://license.example.com/"), "license"))
        assertEquals(4003, code(PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED, http(502, "https://license.example.com/"), "license"))
        assertEquals(4003, code(PlaybackException.ERROR_CODE_DRM_LICENSE_ACQUISITION_FAILED, IOException("reset"), "license"))
        assertEquals(4010, code(PlaybackException.ERROR_CODE_DRM_DISALLOWED_OPERATION))
        assertEquals(4012, code(PlaybackException.ERROR_CODE_DRM_SYSTEM_ERROR))
        assertEquals(4008, code(PlaybackException.ERROR_CODE_DRM_DEVICE_REVOKED))
        assertEquals(4011, code(PlaybackException.ERROR_CODE_DRM_LICENSE_EXPIRED))
    }

    @Test
    fun `codes without a row fall back to 3003`() {
        assertEquals(3003, code(PlaybackException.ERROR_CODE_UNSPECIFIED))
        assertEquals(3003, code(PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED))
        val r = mapper.resolve(Media3Errors.inputOf(PlaybackException("x", null, PlaybackException.ERROR_CODE_REMOTE_ERROR), null, null))
        assertEquals("fallback", r.via)
    }

    @Test
    fun `mapped errors carry the catalogue name and the manifest escalation`() {
        val e = PlaybackException("timeout", null, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
        val out = mapper.map(Media3Errors.inputOf(e, "manifest", true), catalogue)
        assertEquals("REQUEST_TIMEOUT", out.error!!.name)
        assertEquals("fatal", out.error!!.severity)
        assertEquals("media3:2002", out.error!!.platformCode)
    }

    @Test
    fun `HTTP status and request types`() {
        val e = PlaybackException("bad", IOException("wrapped", http(404)), PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS)
        assertEquals(404, Media3Errors.inputOf(e, "manifest", null).httpStatus)
        assertNull(Media3Errors.inputOf(PlaybackException("x", null, 1000), null, null).httpStatus)
        assertEquals("manifest", Media3Errors.requestTypeOf(androidx.media3.common.C.DATA_TYPE_MANIFEST))
        assertEquals("init", Media3Errors.requestTypeOf(androidx.media3.common.C.DATA_TYPE_MEDIA_INITIALIZATION))
        assertEquals("segment", Media3Errors.requestTypeOf(androidx.media3.common.C.DATA_TYPE_MEDIA))
        assertEquals("license", Media3Errors.requestTypeOf(androidx.media3.common.C.DATA_TYPE_DRM))
        assertEquals("other", Media3Errors.requestTypeOf(androidx.media3.common.C.DATA_TYPE_TIME_SYNCHRONIZATION))
    }
}
