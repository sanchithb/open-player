package dev.openplayer.engine.media3

import android.os.Handler
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.upstream.BandwidthMeter

/**
 * The bandwidth meter of the Media3 engine (§S5.1 ABR, streaming.abr.startBitrateKbps): Media3's meter ([inner], by
 * default the process-wide DefaultBandwidthMeter, so `auto` starts from the estimate of earlier sessions, else from
 * Media3's network-type default) with a start estimate per load.
 *
 * Exact rules:
 *  - [beginLoad] with a number: from then on the meter reports that bitrate (kbps × 1000) until the load has measured
 *    what Media3 needs for its own first estimate — [ESTIMATE_MS] of transfer time or [ESTIMATE_BYTES] transferred,
 *    summed over the bandwidth samples taken since [beginLoad] — and then the measured estimate. `auto` (null)
 *    reports the measured estimate at once.
 *  - Everything else (time to first byte, the transfer listener the data sources report to, the sample listeners
 *    such as ExoPlayer's analytics) is [inner]'s, so the `bandwidth` events report measurements only.
 *  - Samples reach the meter through [onSample], which [attach] registers on [inner] with the player's handler.
 */
@OptIn(UnstableApi::class)
public class OpBandwidthMeter(private val inner: BandwidthMeter) : BandwidthMeter {
    @Volatile
    private var start: Long = 0
    private var measuredMs = 0L
    private var measuredBytes = 0L
    private val sampler = BandwidthMeter.EventListener { elapsedMs, bytesTransferred, _ -> onSample(elapsedMs, bytesTransferred) }

    /** Receives [inner]'s samples on [handler]'s thread (the player's). */
    public fun attach(handler: Handler) {
        inner.addEventListener(handler, sampler)
    }

    public fun detach() {
        inner.removeEventListener(sampler)
    }

    /** A new load: the start estimate is [startBitrateKbps] (null: `auto`). */
    @Synchronized
    public fun beginLoad(startBitrateKbps: Double?) {
        start = startBitrateKbps?.takeIf { it.isFinite() && it > 0 }?.let { minOf(Long.MAX_VALUE.toDouble(), it * 1000).toLong() } ?: 0
        measuredMs = 0
        measuredBytes = 0
    }

    /** One bandwidth sample of [inner]. */
    @Synchronized
    public fun onSample(elapsedMs: Int, bytesTransferred: Long) {
        if (start == 0L) return
        measuredMs += elapsedMs
        measuredBytes += bytesTransferred
        if (measuredMs >= ESTIMATE_MS || measuredBytes >= ESTIMATE_BYTES) start = 0
    }

    /** True while the start estimate of the load stands in for a measurement. */
    public val usingStartEstimate: Boolean get() = start > 0

    override fun getBitrateEstimate(): Long = start.takeIf { it > 0 } ?: inner.bitrateEstimate

    override fun getTimeToFirstByteEstimateUs(): Long = inner.timeToFirstByteEstimateUs

    override fun getTransferListener(): TransferListener? = inner.transferListener

    override fun addEventListener(eventHandler: Handler, eventListener: BandwidthMeter.EventListener) {
        inner.addEventListener(eventHandler, eventListener)
    }

    override fun removeEventListener(eventListener: BandwidthMeter.EventListener) {
        inner.removeEventListener(eventListener)
    }

    public companion object {
        /** DefaultBandwidthMeter's ELAPSED_MILLIS_FOR_ESTIMATE. */
        public const val ESTIMATE_MS: Long = 2000

        /** DefaultBandwidthMeter's BYTES_TRANSFERRED_FOR_ESTIMATE. */
        public const val ESTIMATE_BYTES: Long = 512 * 1024
    }
}
