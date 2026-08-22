package app.agentboard.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerSelectorTest {
  @Test
  fun usesMobileSafeDefaultProbeTimeout() {
    var observedTimeoutMs: Int? = null

    selectFastestServer(
      listOf("https://agentboard.example"),
      probe = { _, timeoutMs ->
        observedTimeoutMs = timeoutMs
        1L
      },
    )

    assertEquals(8_000, observedTimeoutMs)
  }

  @Test
  fun selectsTheFastestReachableServer() {
    val selected = selectFastestServer(
      listOf("http://lan:4040", "https://tailscale.example", "https://offline.example"),
      probe = { url, _ ->
        when (url) {
          "http://lan:4040" -> 25L
          "https://tailscale.example" -> 80L
          else -> null
        }
      },
    )

    assertEquals("http://lan:4040", selected)
  }

  @Test
  fun returnsNullWhenNoServerIsReachable() {
    assertNull(
      selectFastestServer(
        listOf("https://offline.example"),
        probe = { _, _ -> null },
      ),
    )
  }
}
