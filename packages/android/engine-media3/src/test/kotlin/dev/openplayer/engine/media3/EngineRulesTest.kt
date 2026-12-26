package dev.openplayer.engine.media3

import android.os.Handler
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.upstream.BandwidthMeter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Engine rules that need no ExoPlayer instance: the start estimate of the bandwidth meter and the first-frame gate. */
@OptIn(UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
class EngineRulesTest {
    private class FakeMeter(var estimate: Long) : BandwidthMeter {
        val listeners = mutableListOf<BandwidthMeter.EventListener>()
        override fun getBitrateEstimate(): Long = estimate
        override fun getTransferListener(): TransferListener? = null
        override fun addEventListener(eventHandler: Handler, eventListener: BandwidthMeter.EventListener) {
            listeners.add(eventListener)
        }
        override fun removeEventListener(eventListener: BandwidthMeter.EventListener) {
            listeners.remove(eventListener)
        }
        fun sample(elapsedMs: Int, bytes: Long) = listeners.toList().forEach { it.onBandwidthSample(elapsedMs, bytes, estimate) }
    }

    @Test
    fun `startBitrateKbps stands in for the estimate until the load has measured 2 s or 512 KiB`() {
        val inner = FakeMeter(1_500_000)
        val meter = OpBandwidthMeter(inner)
        meter.attach(Handler(android.os.Looper.getMainLooper()))
        assertEquals(1_500_000, meter.bitrateEstimate)
        meter.beginLoad(8000.0)
        assertEquals(8_000_000, meter.bitrateEstimate)
        assertTrue(meter.usingStartEstimate)
        inner.sample(900, 100_000)
        inner.sample(900, 100_000)
        assertEquals(8_000_000, meter.bitrateEstimate)
        inner.sample(200, 10_000)
        assertFalse(meter.usingStartEstimate)
        assertEquals(1_500_000, meter.bitrateEstimate)
        // By bytes: 512 KiB end the start estimate as well.
        meter.beginLoad(300.0)
        assertEquals(300_000, meter.bitrateEstimate)
        inner.sample(100, 512 * 1024)
        assertEquals(1_500_000, meter.bitrateEstimate)
        // auto: the measured (or Media3's default) estimate at once.
        meter.beginLoad(null)
        assertFalse(meter.usingStartEstimate)
        assertEquals(1_500_000, meter.bitrateEstimate)
        meter.detach()
        assertTrue(inner.listeners.isEmpty())
    }

    @Test
    fun `firstframe once per load, when a frame was rendered and the player plays`() {
        // ExoPlayer renders the first frame while still buffering: firstframe waits for playback.
        val a = FirstFrameGate()
        assertFalse(a.onRendered(isPlaying = false))
        assertTrue(a.onPlaying())
        assertFalse(a.onPlaying())
        assertFalse(a.onRendered(isPlaying = true))
        // Playing first (audio leads), the frame follows.
        val b = FirstFrameGate()
        assertFalse(b.onPlaying())
        assertTrue(b.onRendered(isPlaying = true))
        assertFalse(b.onRendered(isPlaying = true))
    }
}
