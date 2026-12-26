package dev.openplayer.conformance.android

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import dev.openplayer.conformance.harness.AgentResources
import dev.openplayer.conformance.harness.HarnessAgent
import dev.openplayer.engine.media3.LooperPlayerLoop
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

/**
 * The Android conformance agent (§S19.2): connects to the runner with an OkHttp WebSocket and answers the harness
 * protocol with the shared harness (:conformance-harness) over the :core player facade, on the main thread (the
 * player's thread and Media3's application looper, as in an app). Reconnects with a 1 s → 10 s backoff.
 *
 * Intent extras: `runner` (default ws://10.0.2.2:7700/agent: the emulator's host loopback; with `adb reverse tcp:7700
 * tcp:7700` use ws://127.0.0.1:7700/agent), `media` (comma-separated origins of the local media server whose requests
 * from the player's network service go to the real network; default http://10.0.2.2:8700 and http://127.0.0.1:8700),
 * `verbose` (true: log every event and log record, and attach Media3's EventLogger to every player).
 */
class AgentActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private val loop = LooperPlayerLoop(Looper.getMainLooper())
    private val scope = CoroutineScope(loop + SupervisorJob())
    private val client = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).pingInterval(20, TimeUnit.SECONDS).build()
    private lateinit var container: FrameLayout
    private lateinit var status: TextView
    private var socket: WebSocket? = null
    private var agent: HarnessAgent? = null
    private var resources: AgentResources? = null
    private var backoffMs = 1000L
    private var stopped = false
    private var runner = DEFAULT_RUNNER
    private var origins = DEFAULT_MEDIA
    private var verbose = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        runner = intent.getStringExtra("runner") ?: DEFAULT_RUNNER
        origins = intent.getStringExtra("media")?.split(",")?.map { it.trim().trimEnd('/') }?.filter { it.isNotEmpty() } ?: DEFAULT_MEDIA
        verbose = intent.getStringExtra("verbose") == "true"
        val root = FrameLayout(this)
        root.setBackgroundColor(Color.BLACK)
        container = FrameLayout(this)
        root.addView(container, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        status = TextView(this)
        status.setTextColor(Color.WHITE)
        root.addView(status, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START))
        setContentView(root)
        setStatus("loading schemas")
        Thread {
            val r = AgentResources.load(AssetTree(assets, "schemas"))
            for (p in r.problems) Log.w(TAG, p)
            main.post {
                resources = r
                connect()
            }
        }.start()
    }

    private fun setStatus(text: String) {
        status.text = "OpenPlayer conformance agent — $text"
        Log.i(TAG, text)
    }

    private fun connect() {
        if (stopped) return
        val r = resources ?: return
        setStatus("connecting to $runner")
        val platform = AndroidPlatform(this, container, verbose)
        val http = MediaHttp(origins, client)
        var current: WebSocket? = null
        val a = HarnessAgent(r, { m -> send(current, m) }, loop, platform, verbose, { Log.i(TAG, it) }, http)
        agent = a
        current = client.newWebSocket(
            Request.Builder().url(runner).build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    main.post {
                        backoffMs = 1000L
                        setStatus("connected to $runner")
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    main.post { a.receive(text) }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = closed(a, "closed ($code)")

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = closed(a, "connection failed: ${t.message}")
            },
        )
        socket = current
    }

    private fun send(ws: WebSocket?, message: JsonObject) {
        ws?.send(message.toString())
    }

    private fun closed(a: HarnessAgent, why: String) {
        main.post {
            scope.launch(start = CoroutineStart.UNDISPATCHED) { a.shutdown() }
            if (agent === a) agent = null
            setStatus("$why; reconnecting in ${backoffMs / 1000} s")
            val delay = backoffMs
            backoffMs = minOf(backoffMs * 2, 10_000L)
            main.postDelayed({ connect() }, delay)
        }
    }

    override fun onDestroy() {
        stopped = true
        socket?.close(1000, "agent stopped")
        agent?.let { a -> scope.launch(start = CoroutineStart.UNDISPATCHED) { a.shutdown() } }
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "OpenPlayerAgent"
        const val DEFAULT_RUNNER: String = "ws://10.0.2.2:7700/agent"
        val DEFAULT_MEDIA: List<String> = listOf("http://10.0.2.2:8700", "http://127.0.0.1:8700")
    }
}
