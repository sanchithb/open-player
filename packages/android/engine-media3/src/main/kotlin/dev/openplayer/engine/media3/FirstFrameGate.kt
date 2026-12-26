package dev.openplayer.engine.media3

/**
 * When the Media3 engine reports `firstframe` (§S5; §S3 "startup ends at the engine's firstframe"): once per load, when
 * a frame has been rendered (Player.Listener.onRenderedFirstFrame) and the player is playing (isPlaying), whichever
 * comes second. ExoPlayer renders the first frame as soon as it is decoded — while still buffering for playback
 * (STATE_BUFFERING) or paused in STATE_READY — so reporting it then would end startup while the position cannot
 * advance yet: the state machine would enter `playing` and its stall watchdog would turn the rest of the startup
 * buffering into a rebuffer. Later onRenderedFirstFrame calls (after seeks and recoveries) are not first frames.
 */
public class FirstFrameGate {
    private var rendered = false
    private var sent = false

    /** onRenderedFirstFrame; true when `firstframe` is due now. */
    public fun onRendered(isPlaying: Boolean): Boolean {
        rendered = true
        return due(isPlaying)
    }

    /** isPlaying became true; true when `firstframe` is due now. */
    public fun onPlaying(): Boolean = due(true)

    private fun due(isPlaying: Boolean): Boolean {
        if (sent || !rendered || !isPlaying) return false
        sent = true
        return true
    }
}
