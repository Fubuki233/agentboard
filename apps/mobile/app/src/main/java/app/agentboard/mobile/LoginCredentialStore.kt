package app.agentboard.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

private const val MAX_LOGIN_USERNAME_LENGTH = 128
private const val MAX_LOGIN_PASSWORD_LENGTH = 1024

internal data class LoginCredentials(
  val username: String,
  val password: String,
)

internal fun validatedLoginCredentials(username: String, password: String): LoginCredentials? {
  if (username.isEmpty() || password.isEmpty()) return null
  if (
    username.length > MAX_LOGIN_USERNAME_LENGTH ||
    password.length > MAX_LOGIN_PASSWORD_LENGTH
  ) return null
  return LoginCredentials(username, password)
}

internal class LoginCredentialStore(context: Context) {
  private val preferences = context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

  fun read(): String? {
    val encodedIv = preferences.getString(IV_KEY, null) ?: return null
    val encodedCiphertext = preferences.getString(CIPHERTEXT_KEY, null) ?: return null
    return try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(
        Cipher.DECRYPT_MODE,
        getOrCreateKey(),
        GCMParameterSpec(GCM_TAG_LENGTH_BITS, Base64.decode(encodedIv, Base64.NO_WRAP)),
      )
      val plaintext = cipher.doFinal(Base64.decode(encodedCiphertext, Base64.NO_WRAP))
        .toString(Charsets.UTF_8)
      val json = JSONObject(plaintext)
      val credentials = validatedLoginCredentials(
        json.optString("username"),
        json.optString("password"),
      ) ?: return null
      JSONObject()
        .put("username", credentials.username)
        .put("password", credentials.password)
        .toString()
    } catch (_: Exception) {
      clear()
      null
    }
  }

  fun save(username: String, password: String): Boolean {
    val credentials = validatedLoginCredentials(username, password) ?: return false
    return try {
      val plaintext = JSONObject()
        .put("username", credentials.username)
        .put("password", credentials.password)
        .toString()
        .toByteArray(Charsets.UTF_8)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
      val ciphertext = cipher.doFinal(plaintext)
      preferences.edit()
        .putString(IV_KEY, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
        .putString(CIPHERTEXT_KEY, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
        .apply()
      true
    } catch (_: Exception) {
      clear()
      false
    }
  }

  fun clear() {
    preferences.edit().remove(IV_KEY).remove(CIPHERTEXT_KEY).apply()
  }

  private fun getOrCreateKey(): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    generator.init(
      KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setUserAuthenticationRequired(false)
        .build(),
    )
    return generator.generateKey()
  }

  companion object {
    private const val PREFERENCES_NAME = "agentboard_login"
    private const val IV_KEY = "iv"
    private const val CIPHERTEXT_KEY = "ciphertext"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "agentboard_login_credentials"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_LENGTH_BITS = 128
  }
}
