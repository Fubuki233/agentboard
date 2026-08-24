package app.agentboard.mobile

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

internal class CompletionNotificationBridge(
  private val activity: Activity,
  private val serverAddresses: List<String>,
  private val configureBackgroundNotifications: (Boolean, String) -> Unit,
) {
  private val loginCredentialStore = LoginCredentialStore(activity)

  @JavascriptInterface
  fun getServerAddresses(): String = JSONArray(serverAddresses).toString()

  @JavascriptInterface
  fun getSavedLogin(): String = loginCredentialStore.read().orEmpty()

  @JavascriptInterface
  fun saveLogin(username: String, password: String): Boolean =
    loginCredentialStore.save(username, password)

  @JavascriptInterface
  fun clearSavedLogin() = loginCredentialStore.clear()

  @JavascriptInterface
  fun configureCompletionNotifications(enabled: Boolean, systemUser: String) {
    if (systemUser.length > MAX_SYSTEM_USER_LENGTH) return
    configureBackgroundNotifications(enabled, systemUser.trim())
  }

  @JavascriptInterface
  fun postMessage(rawMessage: String) {
    val message = parseCompletionMessage(rawMessage) ?: return

    activity.runOnUiThread {
      showCompletionNotification(
        activity,
        message.title,
        message.body,
        message.sessionId,
      )
    }
  }
}

internal data class CompletionMessage(
  val title: String,
  val body: String,
  val sessionId: String,
)

internal fun parseCompletionMessage(rawMessage: String): CompletionMessage? {
  if (rawMessage.length > MAX_MESSAGE_LENGTH) return null
  val payload = try {
    val message = JSONObject(rawMessage)
    if (message.optString("type") != COMPLETION_MESSAGE_TYPE) return null
    message.optJSONObject("payload") ?: return null
  } catch (_: Exception) {
    return null
  }

  val title = payload.optString("title").trim().take(MAX_TITLE_LENGTH)
  val body = payload.optString("body").trim().take(MAX_BODY_LENGTH)
  val sessionId = payload.optString("sessionId").take(MAX_SESSION_ID_LENGTH)
  if (title.isEmpty() || body.isEmpty()) return null
  return CompletionMessage(title, body, sessionId)
}

internal fun createCompletionNotificationChannel(context: Context) {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
  val manager = context.getSystemService(NotificationManager::class.java)
  val channel = NotificationChannel(
    COMPLETION_CHANNEL_ID,
    context.getString(R.string.notification_channel_name),
    NotificationManager.IMPORTANCE_HIGH,
  ).apply {
    description = context.getString(R.string.notification_channel_description)
    enableVibration(true)
  }
  manager.createNotificationChannel(channel)
}

internal fun showCompletionNotification(
  context: Context,
  title: String,
  body: String,
  sessionId: String,
  notificationKey: String = "$sessionId:${System.currentTimeMillis()}",
) {
  if (
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
    context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
  ) return

  val intent = Intent(context, MainActivity::class.java).apply {
    flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    putExtra("sessionId", sessionId)
  }
  val pendingIntent = PendingIntent.getActivity(
    context,
    sessionId.hashCode(),
    intent,
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )
  val notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    Notification.Builder(context, COMPLETION_CHANNEL_ID)
  } else {
    @Suppress("DEPRECATION")
    Notification.Builder(context)
  }.setSmallIcon(R.drawable.ic_notification)
    .setContentTitle(title)
    .setContentText(body)
    .setStyle(Notification.BigTextStyle().bigText(body))
    .setContentIntent(pendingIntent)
    .setAutoCancel(true)
    .build()

  context.getSystemService(NotificationManager::class.java)
    .notify(notificationKey.hashCode(), notification)
}

private const val COMPLETION_CHANNEL_ID = "agent-completions"
private const val COMPLETION_MESSAGE_TYPE = "agentboard:completion"
private const val MAX_MESSAGE_LENGTH = 8_192
private const val MAX_TITLE_LENGTH = 120
private const val MAX_BODY_LENGTH = 500
private const val MAX_SESSION_ID_LENGTH = 200
private const val MAX_SYSTEM_USER_LENGTH = 128
