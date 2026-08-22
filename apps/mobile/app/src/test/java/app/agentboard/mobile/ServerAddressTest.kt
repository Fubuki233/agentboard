package app.agentboard.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerAddressTest {
  @Test
  fun normalizesServerUrl() {
    assertEquals(
      "https://agentboard.example.com:4040/path",
      normalizeServerUrl(" https://agentboard.example.com:4040/path/?token=ignored#section "),
    )
  }

  @Test
  fun rejectsUnsupportedOrIncompleteAddresses() {
    assertNull(normalizeServerUrl("javascript:alert(1)"))
    assertNull(normalizeServerUrl("agentboard.example.com"))
    assertNull(normalizeServerUrl("https:///missing-host"))
  }

  @Test
  fun comparesOriginsWithDefaultPorts() {
    assertTrue(hasSameOrigin("https://example.com/settings", "https://example.com"))
    assertTrue(hasSameOrigin("https://example.com:443/settings", "https://example.com"))
    assertFalse(hasSameOrigin("https://other.example.com", "https://example.com"))
    assertFalse(hasSameOrigin("http://example.com", "https://example.com"))
  }
}
