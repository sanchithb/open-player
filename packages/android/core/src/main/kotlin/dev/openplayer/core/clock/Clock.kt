package dev.openplayer.core.clock

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.yield
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.resume

/**
 * Clocks (§S1 interval measurement, §S19.2 "Virtual clock"; port of packages/js/core/src/clock/virtual-clock.ts).
 *
 * The core never reads a platform clock: it receives a [Clock]. Production wraps the platform's monotonic clock
 * and timers ([RealClock]); the conformance harness uses [VirtualClock], whose time moves only with advance().
 */
public interface Clock {
    /** Monotonic milliseconds (arbitrary origin). */
    public fun now(): Double

    /** Wall-clock epoch milliseconds. */
    public fun wallNow(): Double

    /** Runs `fn` after `delayMs` (a non-finite or negative delay counts as 0). */
    public fun setTimer(delayMs: Double, fn: () -> Unit): Int

    public fun clearTimer(handle: Int)
}

/** Suspends until `ms` have passed on this clock (virtual time under the harness). */
public suspend fun Clock.sleep(ms: Double) {
    suspendCancellableCoroutine { cont ->
        val h = setTimer(ms) { if (cont.isActive) cont.resume(Unit) }
        cont.invokeOnCancellation { clearTimer(h) }
    }
}

/** Thrown by [raceTimeout] when the timer wins. */
public class ClockTimeoutException(message: String) : Exception(message)

/**
 * `Promise.race([work, timer])` on a [Clock]: runs `block` and fails with [ClockTimeoutException] when `ms`
 * pass first. The block runs undispatched (synchronously until it first suspends), like a JavaScript async call.
 */
public suspend fun <T> raceTimeout(clock: Clock, scope: CoroutineScope, ms: Double, message: String, block: suspend () -> T): T {
    val result = CompletableDeferred<T>()
    val job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        try {
            result.complete(block())
        } catch (e: Throwable) {
            result.completeExceptionally(e)
        }
    }
    val h = clock.setTimer(ms) { result.completeExceptionally(ClockTimeoutException(message)) }
    try {
        return result.await()
    } finally {
        clock.clearTimer(h)
        job.cancel()
    }
}

/**
 * Virtual clock: advance(ms) fires every timer due in (now, now + ms] in time order; timers due at the same
 * instant fire in scheduling order; a timer scheduled by a callback fires in the same call when it falls inside
 * the span. While a callback runs, now() equals that timer's due time.
 */
public class VirtualClock(private val wallStartMs: Double, monoStart: Double = 0.0) : Clock {
    private var mono: Double = monoStart
    private val monoOrigin = monoStart

    private class Timer(val id: Int, val due: Double, val seq: Long, val fn: () -> Unit)

    private val timers = LinkedHashMap<Int, Timer>()
    private var nextId = 1
    private var seq = 0L

    override fun now(): Double = mono

    override fun wallNow(): Double = wallStartMs + (mono - monoOrigin)

    override fun setTimer(delayMs: Double, fn: () -> Unit): Int {
        val id = nextId++
        val delay = if (delayMs.isFinite() && delayMs > 0) delayMs else 0.0
        timers[id] = Timer(id, mono + delay, seq++, fn)
        return id
    }

    override fun clearTimer(handle: Int) {
        timers.remove(handle)
    }

    /** Number of pending timers. */
    public val pending: Int get() = timers.size

    private fun nextDue(limit: Double): Timer? {
        var best: Timer? = null
        for (t in timers.values) {
            if (t.due > limit) continue
            if (best == null || t.due < best.due || (t.due == best.due && t.seq < best.seq)) best = t
        }
        return best
    }

    /** Synchronous advance: callbacks run back to back. */
    public fun advance(ms: Double) {
        require(ms >= 0) { "advance needs a non-negative duration" }
        val target = mono + ms
        while (true) {
            val t = nextDue(target) ?: break
            timers.remove(t.id)
            mono = t.due
            t.fn()
        }
        mono = target
    }

    /** Advance that awaits `settle()` after each callback (and once before returning), §S19.2. */
    public suspend fun advanceAsync(ms: Double, settle: suspend () -> Unit) {
        require(ms >= 0) { "advance needs a non-negative duration" }
        val target = mono + ms
        settle()
        while (true) {
            val t = nextDue(target) ?: break
            timers.remove(t.id)
            mono = t.due
            t.fn()
            settle()
        }
        mono = target
        settle()
    }
}

/**
 * The single thread a player runs on (§S2.3 threading): the dispatcher of its coroutines and the executor of its
 * timers and engine callbacks. [EventLoop] is a plain-JVM implementation; Android packages use a Looper-backed one
 * (the main looper in production, so the player shares the Media3 application looper).
 */
public abstract class PlayerLoop : CoroutineDispatcher(), Executor {
    /** True on the loop's own thread. */
    public abstract val isLoopThread: Boolean

    /**
     * The analogue of awaiting `setImmediate` in the TypeScript reference: returns once every task queued so far,
     * and every task those tasks queued, has run (timers that are not yet due excepted). Call it from a coroutine
     * running on this loop. Used by the conformance harness to send notifications before responses.
     */
    public abstract suspend fun settle()
}

/**
 * A single-threaded event loop used as the coroutine dispatcher of a player: every player callback, timer and
 * continuation runs on its thread, one after the other, like the JavaScript event loop the reference was
 * written for. [settle] is the analogue of awaiting `setImmediate`: it returns once every task queued so far,
 * and every task those tasks queued, has run.
 */
public class EventLoop(name: String = "openplayer-loop") : PlayerLoop() {
    private val queue = LinkedBlockingDeque<Runnable>()
    private val thread: Thread = Thread({ loop() }, name).apply {
        isDaemon = true
        start()
    }

    @Volatile private var failureHandler: (Throwable) -> Unit = { it.printStackTrace() }

    public fun onFailure(handler: (Throwable) -> Unit) {
        failureHandler = handler
    }

    override fun dispatch(context: CoroutineContext, block: Runnable) {
        queue.add(block)
    }

    override fun execute(command: Runnable) {
        queue.add(command)
    }

    override val isLoopThread: Boolean get() = Thread.currentThread() === thread

    /** Tasks waiting to run. */
    public fun pending(): Int = queue.size

    private fun loop() {
        while (true) {
            val r = try {
                queue.take()
            } catch (_: InterruptedException) {
                return
            }
            try {
                r.run()
            } catch (t: Throwable) {
                failureHandler(t)
            }
        }
    }

    /** Lets every queued task (and what it queues) run; must be called from a coroutine on this loop. */
    override suspend fun settle() {
        var rounds = 0
        do {
            yield()
            rounds++
        } while (queue.isNotEmpty() && rounds < 100_000)
    }
}

/** Real clock: monotonic time from System.nanoTime, timers fire on the given executor (the player's loop). */
public class RealClock(private val executor: Executor) : Clock {
    private val t0 = System.nanoTime()
    private val handles = ConcurrentHashMap<Int, ScheduledFuture<*>>()
    private val next = AtomicInteger(1)

    override fun now(): Double = (System.nanoTime() - t0) / 1e6

    override fun wallNow(): Double = System.currentTimeMillis().toDouble()

    override fun setTimer(delayMs: Double, fn: () -> Unit): Int {
        val id = next.getAndIncrement()
        val micros = if (delayMs.isFinite() && delayMs > 0) (delayMs * 1000).toLong() else 0L
        handles[id] = scheduler.schedule({
            executor.execute { if (handles.remove(id) != null) fn() }
        }, micros, TimeUnit.MICROSECONDS)
        return id
    }

    override fun clearTimer(handle: Int) {
        handles.remove(handle)?.cancel(false)
    }

    /** Cancels every pending timer of this clock. */
    public fun cancelAll() {
        for (h in handles.keys.toList()) clearTimer(h)
    }

    private companion object {
        /** One daemon timer thread shared by every real clock; callbacks hop to the clock's executor. */
        val scheduler: ScheduledThreadPoolExecutor = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "openplayer-timer").apply { isDaemon = true } }
            .apply { removeOnCancelPolicy = true }
    }
}
