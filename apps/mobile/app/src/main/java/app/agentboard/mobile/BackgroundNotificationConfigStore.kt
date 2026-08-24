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

internal data class BackgroundNotificationConfig(
  val serverUrl: String,
  val systemUser: String,
  val cookie: String,
  val cursor: Long?,
)

internal fun validatedBackgroundNotificationConfig(
  serverUrl: String,
  systemUser: String,
  cookie: String,
  cursor: Long? = null,
): BackgroundNotificationConfig? {
  val normalizedServerUrl = normalizeServerUrl(serverUrl) ?: return null
  val normalizedSystemUser = systemUser.trim()
  if (normalizedSystemUser.isEmpty() || normalizedSystemUser.length > MAX_SYSTEM_USER_LENGTH) {
    return null
  }
  if (cookie.length > MAX_COOKIE_LENGTH || (cursor != null && cursor < 0)) return null
  return BackgroundNotificationConfig(
    serverUrl = normalizedServerUrl,
    systemUser = normalizedSystemUser,
    cookie = cookie,
    cursor = cursor,
  )
}

internal fun parseBackgroundNotificationConfig(rawValue: String): BackgroundNotificationConfig? = try {
  val json = JSONObject(rawValue)
  validatedBackgroundNotificationConfig(
    serverUrl = json.optString("serverUrl"),
    systemUser = json.optString("systemUser"),
    cookie = json.optString("cookie"),
    cursor = if (json.has("cursor") && !json.isNull("cursor")) json.optLong("cursor", -1) else null,
  )
} catch (_: Exception) {
  null
}

internal class BackgroundNotificationConfigStore(context: Context) {
  private val preferences = context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

  fun read(): BackgroundNotificationConfig? {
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
      parseBackgroundNotificationConfig(plaintext) ?: run {
        clear()
        null
      }
    } catch (_: Exception) {
      clear()
      null
    }
  }

  fun save(config: BackgroundNotificationConfig): Boolean = try {
    val plaintext = JSONObject()
      .put("serverUrl", config.serverUrl)
      .put("systemUser", config.systemUser)
      .put("cookie", config.cookie)
      .put("cursor", config.cursor)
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
    private const val PREFERENCES_NAME = "agentboard_background_notifications"
    private const val IV_KEY = "iv"
    private const val CIPHERTEXT_KEY = "ciphertext"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "agentboard_background_notifications"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_LENGTH_BITS = 128
  }
}

private const val MAX_SYSTEM_USER_LENGTH = 128
private const val MAX_COOKIE_LENGTH = 8_192
