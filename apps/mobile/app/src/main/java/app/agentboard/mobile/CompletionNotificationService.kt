package app.agentboard.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors
import org.json.JSONObject

internal data class BackgroundCompletionEvent(
  val id: Long,
  val sessionId: String,
  val title: String,
  val body: String,
)

internal data class BackgroundCompletionFeed(
  val cursor: Long,
  val events: List<BackgroundCompletionEvent>,
)

internal fun completionEventsUrl(config: BackgroundNotificationConfig): String {
  val query = buildString {
    append("systemUser=")
    append(URLEncoder.encode(config.systemUser, StandardCharsets.UTF_8.name()))
    config.cursor?.let {
      append("&after=")
      append(it)
    }
  }
  return "${config.serverUrl.trimEnd('/')}/api/notifications/completion/events?$query"
}

internal fun parseBackgroundCompletionFeed(rawValue: String): BackgroundCompletionFeed? {
  if (rawValue.length > MAX_FEED_LENGTH) return null
  return try {
    val json = JSONObject(rawValue)
    val cursor = json.optLong("cursor", -1)
    if (cursor < 0) return null
    val rawEvents = json.optJSONArray("events") ?: return null
    if (rawEvents.length() > MAX_EVENTS_PER_FEED) return null
    val events = buildList {
      for (index in 0 until rawEvents.length()) {
        val event = rawEvents.optJSONObject(index) ?: return null
        val id = event.optLong("id", -1)
        val sessionId = event.optString("sessionId").take(MAX_SESSION_ID_LENGTH)
        val title = event.optString("title").trim().take(MAX_TITLE_LENGTH)
        val body = event.optString("body").trim().take(MAX_BODY_LENGTH)
        if (id < 0 || sessionId.isEmpty() || title.isEmpty() || body.isEmpty()) return null
        add(BackgroundCompletionEvent(id, sessionId, title, body))
      }
    }
    BackgroundCompletionFeed(cursor, events)
  } catch (_: Exception) {
    null
  }
}

class CompletionNotificationService : Service() {
  private val executor = Executors.newSingleThreadExecutor()
  private lateinit var configStore: BackgroundNotificationConfigStore
  @Volatile private var generation = 0
  @Volatile private var activeConnection: HttpURLConnection? = null

  override fun onCreate() {
    super.onCreate()
    configStore = BackgroundNotificationConfigStore(this)
    createCompletionNotificationChannel(this)
    createBackgroundNotificationChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    startForeground(FOREGROUND_NOTIFICATION_ID, buildForegroundNotification())
    val config = configStore.read()
    if (config == null) {
      stopSelf()
      return START_NOT_STICKY
    }

    val currentGeneration = ++generation
    activeConnection?.disconnect()
    executor.execute { poll(config, currentGeneration) }
    return START_STICKY
  }

  override fun onDestroy() {
    generation += 1
    activeConnection?.disconnect()
    activeConnection = null
    executor.shutdownNow()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun poll(initialConfig: BackgroundNotificationConfig, expectedGeneration: Int) {
    var config = initialConfig
    var retryDelayMs = MIN_RETRY_DELAY_MS
    while (expectedGeneration == generation && !Thread.currentThread().isInterrupted) {
      var connection: HttpURLConnection? = null
      try {
        connection = URI(completionEventsUrl(config)).toURL().openConnection() as HttpURLConnection
        activeConnection = connection
        connection.requestMethod = "GET"
        connection.instanceFollowRedirects = false
        connection.connectTimeout = CONNECT_TIMEOUT_MS
        connection.readTimeout = READ_TIMEOUT_MS
        connection.setRequestProperty("Accept", "application/json")
        if (config.cookie.isNotBlank()) connection.setRequestProperty("Cookie", config.cookie)

        if (connection.responseCode != HttpURLConnection.HTTP_OK) {
          throw IllegalStateException("Completion feed returned ${connection.responseCode}")
        }
        val feed = parseBackgroundCompletionFeed(readResponse(connection))
          ?: throw IllegalStateException("Invalid completion feed")
        config = config.copy(cursor = feed.cursor)
        for (event in feed.events) {
          showCompletionNotification(
            this,
            event.title,
            event.body,
            event.sessionId,
            "${config.serverUrl}:${config.systemUser}:${event.id}",
          )
        }
        configStore.save(config)
        retryDelayMs = MIN_RETRY_DELAY_MS
      } catch (_: Exception) {
        if (expectedGeneration != generation || Thread.currentThread().isInterrupted) break
        try {
          Thread.sleep(retryDelayMs)
        } catch (_: InterruptedException) {
          Thread.currentThread().interrupt()
          break
        }
        retryDelayMs = (retryDelayMs * 2).coerceAtMost(MAX_RETRY_DELAY_MS)
      } finally {
        connection?.disconnect()
        if (activeConnection === connection) activeConnection = null
      }
    }
  }

  private fun readResponse(connection: HttpURLConnection): String {
    val builder = StringBuilder()
    connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
      val buffer = CharArray(4_096)
      while (true) {
        val count = reader.read(buffer)
        if (count < 0) break
        builder.append(buffer, 0, count)
        if (builder.length > MAX_FEED_LENGTH) throw IllegalStateException("Completion feed is too large")
      }
    }
    return builder.toString()
  }

  private fun createBackgroundNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(
      BACKGROUND_CHANNEL_ID,
      getString(R.string.background_notification_channel_name),
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = getString(R.string.background_notification_channel_description)
      setShowBadge(false)
    }
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
  }

  private fun buildForegroundNotification(): Notification {
    val intent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val pendingIntent = PendingIntent.getActivity(
      this,
      FOREGROUND_NOTIFICATION_ID,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, BACKGROUND_CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    return builder
      .setSmallIcon(R.drawable.ic_notification)
      .setContentTitle(getString(R.string.background_notification_title))
      .setContentText(getString(R.string.background_notification_body))
      .setContentIntent(pendingIntent)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build()
  }

  companion object {
    fun configure(
      context: Context,
      serverUrl: String,
      systemUser: String,
      cookie: String,
    ): Boolean {
      val incoming = validatedBackgroundNotificationConfig(serverUrl, systemUser, cookie)
        ?: return false
      val store = BackgroundNotificationConfigStore(context)
      val existing = store.read()
      val config = incoming.copy(
        cursor = existing?.cursor?.takeIf {
          existing.serverUrl == incoming.serverUrl && existing.systemUser == incoming.systemUser
        },
      )
      if (!store.save(config)) return false
      val intent = Intent(context, CompletionNotificationService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
      return true
    }

    fun disable(context: Context) {
      BackgroundNotificationConfigStore(context).clear()
      context.stopService(Intent(context, CompletionNotificationService::class.java))
    }
  }
}

private const val BACKGROUND_CHANNEL_ID = "agentboard-background-notifications"
private const val FOREGROUND_NOTIFICATION_ID = 10_071
private const val CONNECT_TIMEOUT_MS = 15_000
private const val READ_TIMEOUT_MS = 35_000
private const val MIN_RETRY_DELAY_MS = 1_000L
private const val MAX_RETRY_DELAY_MS = 30_000L
private const val MAX_FEED_LENGTH = 64 * 1024
private const val MAX_EVENTS_PER_FEED = 100
private const val MAX_TITLE_LENGTH = 120
private const val MAX_BODY_LENGTH = 500
private const val MAX_SESSION_ID_LENGTH = 200
