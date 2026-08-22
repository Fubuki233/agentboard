package app.agentboard.mobile

import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal fun selectFastestServer(
  candidates: List<String>,
  timeoutMs: Int = SERVER_PROBE_TIMEOUT_MS,
  probe: (String, Int) -> Long? = ::probeServer,
): String? {
  if (candidates.isEmpty()) return null

  val executor = Executors.newFixedThreadPool(candidates.size)
  return try {
    val tasks = candidates.map { serverUrl ->
      Callable {
        probe(serverUrl, timeoutMs)?.let { latency -> ServerLatency(serverUrl, latency) }
      }
    }
    executor.invokeAll(tasks, timeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .mapNotNull { future ->
        if (future.isCancelled) null else runCatching { future.get() }.getOrNull()
      }
      .minByOrNull(ServerLatency::latencyNanos)
      ?.serverUrl
  } finally {
    executor.shutdownNow()
  }
}

private fun probeServer(serverUrl: String, timeoutMs: Int): Long? {
  val connection = URL("${serverUrl.trimEnd('/')}/api/health").openConnection() as HttpURLConnection
  return try {
    connection.requestMethod = "GET"
    connection.instanceFollowRedirects = false
    connection.connectTimeout = timeoutMs
    connection.readTimeout = timeoutMs
    connection.setRequestProperty("Accept", "application/json")
    val started = System.nanoTime()
    if (connection.responseCode == HttpURLConnection.HTTP_OK) {
      System.nanoTime() - started
    } else {
      null
    }
  } catch (_: Exception) {
    null
  } finally {
    connection.disconnect()
  }
}

private data class ServerLatency(
  val serverUrl: String,
  val latencyNanos: Long,
)

// Leave room for mobile DNS, TLS, and reverse-proxy latency before declaring
// an otherwise healthy public endpoint unavailable.
internal const val SERVER_PROBE_TIMEOUT_MS = 8_000
