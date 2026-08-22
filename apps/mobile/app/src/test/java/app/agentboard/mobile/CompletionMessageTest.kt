package app.agentboard.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CompletionMessageTest {
  @Test
  fun parsesAndSanitizesCompletionMessage() {
    val parsed = parseCompletionMessage(
      """{"type":"agentboard:completion","payload":{"sessionId":"session-1","title":" Done ","body":" Summary "}}""",
    )

    assertEquals(
      CompletionMessage("Done", "Summary", "session-1"),
      parsed,
    )
  }

  @Test
  fun rejectsUntrustedOrIncompleteMessages() {
    assertNull(parseCompletionMessage("not-json"))
    assertNull(parseCompletionMessage("""{"type":"other","payload":{"title":"Done","body":"Summary"}}"""))
    assertNull(parseCompletionMessage("""{"type":"agentboard:completion","payload":{"title":"","body":"Summary"}}"""))
  }

  @Test
  fun rejectsOversizedMessages() {
    assertNull(parseCompletionMessage("x".repeat(8_193)))
  }
}
