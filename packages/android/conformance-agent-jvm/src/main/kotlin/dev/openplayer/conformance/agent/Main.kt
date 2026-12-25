package dev.openplayer.conformance.agent

import dev.openplayer.conformance.harness.AgentPlatform
import dev.openplayer.conformance.harness.AgentResources
import dev.openplayer.conformance.harness.FileTree
import dev.openplayer.conformance.harness.HarnessAgent
import dev.openplayer.core.clock.EventLoop
import dev.openplayer.core.platform.CryptoService
import dev.openplayer.core.platform.DeviceInfo
import dev.openplayer.core.platform.JdkCrypto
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
 * The JVM reference agent's platform (§S19.2): platform android, family android (the Kotlin package family), form factor
 * mobile; a JVM is not an Android device, so os and model say so. Scripted engine only (no product engines).
 */
public class JvmPlatform(private val bundleDir: File? = null) : AgentPlatform {
    override val kind: String = "reference"
    override val packageName: String = AGENT_PACKAGE
    override val version: String = AGENT_VERSION
    override val model: String = DEVICE.model ?: "jvm-reference"
    override val osVersion: String = "jvm-" + DEVICE.osVersion
    override val device: DeviceInfo = DEVICE
    override val productEngines: List<String> = emptyList()
    override val productCapabilities: List<String> = emptyList()
    override val crypto: CryptoService = JdkCrypto()

    override fun bundle(path: String): String? = bundleDir?.let { File(it, path) }?.takeIf { it.isFile }?.readText(Charsets.UTF_8)

    public companion object {
        /** Package coordinate reported by agent.hello; selects conformance/capabilities/jvm-reference.json. */
        public const val AGENT_PACKAGE: String = "dev.openplayer:conformance-agent-jvm"
        public const val AGENT_VERSION: String = "0.0.0"

        public val DEVICE: DeviceInfo = DeviceInfo(
            platform = "android",
            family = "android",
            formFactor = "mobile",
            deviceClass = "mid",
            os = "jvm",
            osVersion = System.getProperty("java.version") ?: "0",
            model = "jvm-reference",
            manufacturer = "OpenPlayer",
            locale = "en-US",
            timezone = "UTC",
            runtime = "jvm-" + (System.getProperty("java.version") ?: "0"),
        )
    }
}

/**
 * conformance-agent-jvm — JVM conformance agent (§S19.2).
 *
 *   conformance-agent-jvm --runner ws://127.0.0.1:7711/agent [--schemas <dir>] [--once] [--verbose]
 *
 * Connects to the runner as a WebSocket client (java.net.http), answers the harness protocol with the shared harness
 * (:conformance-harness) over the :core player facade, and reconnects with a 1 s → 10 s backoff when the connection
 * drops (unless --once).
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

    val platform = JvmPlatform(File(schemasDir.parentFile, "conformance/bundle"))
    val resources = AgentResources.load(FileTree(schemasDir)) { rel -> platform.bundle(rel) }
    for (p in resources.problems) System.err.println("[agent] warning: $p")

    val client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build()
    var backoff = 1000L
    while (true) {
        val closed = CountDownLatch(1)
        val connected = try {
            connect(client, runnerUrl, resources, platform, verbose) { closed.countDown() }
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

private fun connect(client: HttpClient, url: String, resources: AgentResources, platform: JvmPlatform, verbose: Boolean, onClose: () -> Unit): WebSocket {
    val loop = EventLoop("openplayer-agent")
    loop.onFailure { t ->
        System.err.println("[agent] internal failure: $t")
        if (verbose) t.printStackTrace()
    }
    val sender = Sender()
    val agent = HarnessAgent(resources, { m -> sender.send(m) }, loop, platform, verbose)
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
