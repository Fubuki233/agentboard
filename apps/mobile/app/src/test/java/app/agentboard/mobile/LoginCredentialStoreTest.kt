package app.agentboard.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LoginCredentialStoreTest {
  @Test
  fun acceptsBoundedLoginCredentials() {
    assertEquals(
      LoginCredentials("agentboard", "secret"),
      validatedLoginCredentials("agentboard", "secret"),
    )
  }

  @Test
  fun rejectsEmptyOrOversizedLoginCredentials() {
    assertNull(validatedLoginCredentials("", "secret"))
    assertNull(validatedLoginCredentials("agentboard", ""))
    assertNull(validatedLoginCredentials("u".repeat(129), "secret"))
    assertNull(validatedLoginCredentials("agentboard", "p".repeat(1025)))
  }
}
