package app.agentboard.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BackgroundNotificationTest {
  @Test
  fun validatesAndParsesEncryptedConfigurationPayload() {
    val expected = BackgroundNotificationConfig(
      serverUrl = "https://agentboard.example.com/console",
      systemUser = "alice",
      cookie = "agentboard_session=secret",
      cursor = 42,
    )

    assertEquals(
      expected,
      parseBackgroundNotificationConfig(
        """{"serverUrl":"https://agentboard.example.com/console/","systemUser":" alice ","cookie":"agentboard_session=secret","cursor":42}""",
      ),
    )
    assertNull(validatedBackgroundNotificationConfig("javascript:alert(1)", "alice", ""))
    assertNull(validatedBackgroundNotificationConfig("https://example.com", "", ""))
    assertNull(validatedBackgroundNotificationConfig("https://example.com", "alice", "x".repeat(8_193)))
  }

  @Test
  fun buildsSubpathAwareLongPollUrl() {
    val config = BackgroundNotificationConfig(
      serverUrl = "https://agentboard.example.com/console",
      systemUser = "mobile user",
      cookie = "",
      cursor = 17,
    )

    assertEquals(
      "https://agentboard.example.com/console/api/notifications/completion/events?systemUser=mobile+user&after=17",
      completionEventsUrl(config),
    )
  }

  @Test
  fun parsesBoundedCompletionFeed() {
    assertEquals(
      BackgroundCompletionFeed(
        cursor = 9,
        events = listOf(
          BackgroundCompletionEvent(
            id = 9,
            sessionId = "agentboard:@1",
            title = "Done",
            body = "Background delivery works.",
          ),
        ),
      ),
      parseBackgroundCompletionFeed(
        """{"cursor":9,"events":[{"id":9,"sessionId":"agentboard:@1","title":" Done ","body":" Background delivery works. "}]}""",
      ),
    )
    assertNull(parseBackgroundCompletionFeed("""{"cursor":-1,"events":[]}"""))
    assertNull(parseBackgroundCompletionFeed("""{"cursor":1,"events":[{"id":1}]}"""))
  }
}
