package dev.openplayer.conformance.agent

import dev.openplayer.core.clock.EventLoop
import kotlinx.serialization.json.JsonObject
import java.io.File
import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.CountDownLatch
import kotlin.system.exitProcess

/**
 * conformance-agent-jvm — JVM conformance agent (§S19.2).
 *
 *   conformance-agent-jvm --runner ws://127.0.0.1:7711/agent [--schemas <dir>] [--once] [--verbose]
 *
 * Connects to the runner as a WebSocket client (java.net.http), answers the harness protocol with the :core
 * reference modules, and reconnects with a 1 s → 10 s backoff when the connection drops (unless --once).
 */
public fun main(args: Array<String>) {
    fun arg(name: String): String? {
        val i = args.indexOf(name)
        return if (i >= 0 && i + 1 < args.size) args[i + 1] else null
    }
    val flags = args.toSet()
    if ("--help" in flags) {
        println("usage: conformance-agent-jvm --runner ws://127.0.0.1:7700/agent [--schemas <dir>] [--once] [--verbose]")
        return
    }
    val runnerUrl = arg("--runner") ?: System.getenv("OP_RUNNER_URL") ?: "ws://localhost:7700/agent"
    val repoRoot = File(System.getProperty("openplayer.repoRoot") ?: findRepoRoot())
    val schemasDir = File(arg("--schemas") ?: File(repoRoot, "schemas").path).absoluteFile
    val once = "--once" in flags
    val verbose = "--verbose" in flags

    val resources = AgentResources.load(schemasDir)
    for (p in resources.problems) System.err.println("[agent] warning: $p")

    val client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build()
    var backoff = 1000L
    while (true) {
        val closed = CountDownLatch(1)
        val connected = try {
            connect(client, runnerUrl, resources, verbose) { closed.countDown() }
        } catch (e: Exception) {
            if (verbose) System.err.println("[agent] ${e.message}")
            null
        }
        if (connected != null) {
            backoff = 1000L
            System.err.println("[agent] connected to $runnerUrl")
            closed.await()
            if (once) {
                System.err.println("[agent] connection closed")
                exitProcess(0)
            }
        } else if (once) {
            System.err.println("[agent] cannot connect to $runnerUrl")
            exitProcess(2)
        }
        Thread.sleep(backoff)
        backoff = minOf(backoff * 2, 10000L)
    }
}

/** The repository root: the nearest ancestor of the working directory that contains schemas/ and conformance/. */
private fun findRepoRoot(): String {
    var dir: File? = File(".").absoluteFile
    while (dir != null) {
        if (File(dir, "schemas").isDirectory && File(dir, "conformance").isDirectory) return dir.path
        dir = dir.parentFile
    }
    return File(".").absolutePath
}

private fun connect(client: HttpClient, url: String, resources: AgentResources, verbose: Boolean, onClose: () -> Unit): WebSocket {
    val loop = EventLoop("openplayer-agent")
    loop.onFailure { t ->
        System.err.println("[agent] internal failure: $t")
        if (verbose) t.printStackTrace()
    }
    val sender = Sender()
    val agent = HarnessAgent(resources, { m -> sender.send(m) }, loop, verbose)
    val listener = object : WebSocket.Listener {
        private val buffer = StringBuilder()

        override fun onOpen(webSocket: WebSocket) {
            sender.attach(webSocket)
            webSocket.request(1)
        }

        override fun onText(webSocket: WebSocket, data: CharSequence, last: Boolean): CompletionStage<*>? {
            buffer.append(data)
            if (last) {
                val text = buffer.toString()
                buffer.setLength(0)
                loop.execute { agent.receive(text) }
            }
            webSocket.request(1)
            return null
        }

        override fun onClose(webSocket: WebSocket, statusCode: Int, reason: String): CompletionStage<*>? {
            onClose()
            return null
        }

        override fun onError(webSocket: WebSocket, error: Throwable) {
            if (verbose) System.err.println("[agent] ${error.message}")
            onClose()
        }
    }
    return client.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(10)).buildAsync(URI.create(url), listener).join()
}

/** Serialises outgoing frames: java.net.http.WebSocket allows one pending sendText at a time. */
private class Sender {
    private var ws: WebSocket? = null
    private var tail: CompletableFuture<*> = CompletableFuture.completedFuture(null)

    @Synchronized
    fun attach(webSocket: WebSocket) {
        ws = webSocket
    }

    @Synchronized
    fun send(message: JsonObject) {
        val socket = ws ?: return
        val text = message.toString()
        tail = tail.handle { _, _ -> null }.thenCompose { socket.sendText(text, true) }
    }
}
