package dev.openplayer.engine.media3

import android.os.Handler
import android.os.Looper
import dev.openplayer.core.clock.PlayerLoop
import kotlinx.coroutines.yield
import kotlin.coroutines.CoroutineContext

/**
 * A [PlayerLoop] on an Android [Looper] (§S2.3 threading: main-thread API): the player's coroutines, timers and engine
 * callbacks run on the looper's thread, which is also the Media3 application looper, so the engine calls ExoPlayer on
 * the thread it was built on. Production uses the main looper.
 *
 * [settle] (conformance harness only) yields until the looper's queue holds no message that is due now
 * (MessageQueue.isIdle, API 23+); delayed messages (timers) do not count.
 */
public class LooperPlayerLoop(public val looper: Looper = Looper.getMainLooper()) : PlayerLoop() {
    private val handler = Handler(looper)

    override val isLoopThread: Boolean get() = Looper.myLooper() === looper

    override fun dispatch(context: CoroutineContext, block: Runnable) {
        handler.post(block)
    }

    override fun execute(command: Runnable) {
        handler.post(command)
    }

    override suspend fun settle() {
        var rounds = 0
        do {
            yield()
            rounds++
        } while (!looper.queue.isIdle && rounds < 100_000)
    }
}
