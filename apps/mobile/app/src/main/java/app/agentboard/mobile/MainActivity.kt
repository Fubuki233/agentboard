package app.agentboard.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.URLUtil
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import java.util.concurrent.Executors

class MainActivity : Activity() {
  private val configuredServerUrls by lazy {
    parseServerUrls(BuildConfig.DEFAULT_SERVER_URLS, BuildConfig.DEFAULT_SERVER_URL)
  }
  private val serverSelectionExecutor = Executors.newSingleThreadExecutor()
  private var webView: WebView? = null
  private var activeServerUrl: String? = null
  private var selectionGeneration = 0
  private var pendingDownload: WebDownload? = null
  private var pendingFileChooser: ValueCallback<Array<Uri>>? = null
  private var requestedBackgroundNotifications: Pair<Boolean, String>? = null
  private var waitingForNotificationPermission = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    createCompletionNotificationChannel(this)
    requestNotificationPermission()

    if (configuredServerUrls.isNotEmpty()) selectConfiguredServer() else showSetup()
  }

  override fun onDestroy() {
    selectionGeneration += 1
    serverSelectionExecutor.shutdownNow()
    destroyWebView()
    super.onDestroy()
  }

  override fun onPause() {
    webView?.onPause()
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    if (
      waitingForNotificationPermission &&
      (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
    ) {
      requestedBackgroundNotifications?.let { (enabled, systemUser) ->
        configureBackgroundNotifications(enabled, systemUser)
      }
    }
    val browser = webView ?: return
    browser.onResume()
    browser.post {
      if (!isFinishing && !isDestroyed && webView === browser) {
        browser.evaluateJavascript(
          "window.dispatchEvent(new Event('agentboard:native-resume'))",
          null,
        )
      }
    }
  }

  @Deprecated("Handled for the minimum supported Android versions")
  @Suppress("DEPRECATION")
  override fun onBackPressed() {
    val browser = webView
    if (browser?.canGoBack() == true) browser.goBack() else super.onBackPressed()
  }

  private fun requestNotificationPermission() {
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATION_PERMISSION_REQUEST)
    }
  }

  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray,
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == NOTIFICATION_PERMISSION_REQUEST) {
      if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
        waitingForNotificationPermission = false
        requestedBackgroundNotifications?.let { (enabled, systemUser) ->
          configureBackgroundNotifications(enabled, systemUser)
        }
      }
      return
    }
    if (requestCode != STORAGE_PERMISSION_REQUEST) return
    val download = pendingDownload
    pendingDownload = null
    if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED && download != null) {
      enqueueDownload(download)
    } else {
      Toast.makeText(this, R.string.storage_permission_required, Toast.LENGTH_LONG).show()
    }
  }

  @Deprecated("Handled for the minimum supported Android versions")
  @Suppress("DEPRECATION")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode == FILE_CHOOSER_REQUEST) {
      val callback = pendingFileChooser
      pendingFileChooser = null
      callback?.onReceiveValue(
        WebChromeClient.FileChooserParams.parseResult(resultCode, data),
      )
      return
    }
    super.onActivityResult(requestCode, resultCode, data)
  }

  private fun showSetup(messageRes: Int = R.string.server_not_configured) {
    selectionGeneration += 1
    activeServerUrl = null
    destroyWebView()

    val content = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(24), dp(24), dp(24), dp(24))
      setBackgroundColor(BACKGROUND)
    }
    content.addView(TextView(this).apply {
      text = getString(R.string.server_title)
      textSize = 24f
      setTextColor(TEXT_PRIMARY)
      setTypeface(typeface, android.graphics.Typeface.BOLD)
    }, matchWidth(wrapHeight()).withBottomMargin(dp(10)))
    content.addView(TextView(this).apply {
      text = getString(messageRes)
      textSize = 14f
      setTextColor(TEXT_SECONDARY)
    }, matchWidth(wrapHeight()).withBottomMargin(dp(18)))
    if (configuredServerUrls.isNotEmpty()) {
      content.addView(Button(this).apply {
        text = getString(R.string.retry)
        isAllCaps = false
        textSize = 15f
        setTextColor(Color.WHITE)
        background = roundedBackground(BLUE, BLUE, 6f)
        setOnClickListener { selectConfiguredServer() }
      }, matchWidth(fixedHeight(48)))
    }
    setRootContent(content)
  }

  private fun selectConfiguredServer() {
    if (configuredServerUrls.isEmpty()) {
      showSetup()
      return
    }

    val generation = ++selectionGeneration
    activeServerUrl = null
    destroyWebView()
    showSelectingServer()
    serverSelectionExecutor.execute {
      val selected = selectFastestServer(configuredServerUrls)
      runOnUiThread {
        if (isFinishing || isDestroyed || generation != selectionGeneration) return@runOnUiThread
        if (selected == null) {
          showSetup(R.string.no_server_available)
        } else {
          showBrowser(selected)
        }
      }
    }
  }

  private fun showSelectingServer() {
    val content = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(dp(24), dp(24), dp(24), dp(24))
      setBackgroundColor(BACKGROUND)
    }
    content.addView(ProgressBar(this), wrapWidth(wrapHeight()))
    setRootContent(content)
  }

  @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
  private fun showBrowser(serverUrl: String) {
    selectionGeneration += 1
    activeServerUrl = serverUrl
    destroyWebView()
    val root = browserRoot()
    val browser = WebView(this).apply {
      setBackgroundColor(BACKGROUND)
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.setSupportMultipleWindows(false)
      settings.userAgentString = "${settings.userAgentString} AgentboardAndroid/${BuildConfig.VERSION_NAME}"
      CookieManager.getInstance().setAcceptCookie(true)
      CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
      addJavascriptInterface(
        CompletionNotificationBridge(
          this@MainActivity,
          configuredServerUrls,
          ::configureBackgroundNotifications,
        ),
        "ReactNativeWebView",
      )
      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
          val target = request.url.toString()
          val configuredTarget = configuredServerUrls.firstOrNull { hasSameOrigin(target, it) }
          if (configuredTarget != null) {
            activeServerUrl = configuredTarget
            return false
          }
          return !hasSameOrigin(target, activeServerUrl ?: serverUrl)
        }

        override fun onReceivedError(
          view: WebView,
          request: WebResourceRequest,
          error: WebResourceError,
        ) {
          if (request.isForMainFrame) showLoadError(activeServerUrl ?: serverUrl)
        }

        override fun onReceivedHttpError(
          view: WebView,
          request: WebResourceRequest,
          errorResponse: WebResourceResponse,
        ) {
          if (request.isForMainFrame && errorResponse.statusCode >= 500) {
            showLoadError(activeServerUrl ?: serverUrl)
          }
        }
      }
      webChromeClient = object : WebChromeClient() {
        override fun onShowFileChooser(
          webView: WebView,
          filePathCallback: ValueCallback<Array<Uri>>,
          fileChooserParams: FileChooserParams,
        ): Boolean {
          pendingFileChooser?.onReceiveValue(null)
          pendingFileChooser = filePathCallback
          return try {
            @Suppress("DEPRECATION")
            startActivityForResult(fileChooserParams.createIntent(), FILE_CHOOSER_REQUEST)
            true
          } catch (_: Exception) {
            pendingFileChooser = null
            filePathCallback.onReceiveValue(null)
            Toast.makeText(
              this@MainActivity,
              R.string.file_chooser_failed,
              Toast.LENGTH_LONG,
            ).show()
            true
          }
        }
      }
      if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
      setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
        val download = WebDownload(
          url = url.orEmpty(),
          userAgent = userAgent.orEmpty(),
          contentDisposition = contentDisposition.orEmpty(),
          mimeType = mimeType.orEmpty(),
        )
        if (configuredServerUrls.none { hasSameOrigin(download.url, it) }) {
          Toast.makeText(this@MainActivity, R.string.download_failed, Toast.LENGTH_LONG).show()
        } else if (
          Build.VERSION.SDK_INT <= Build.VERSION_CODES.P &&
          checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED
        ) {
          pendingDownload = download
          requestPermissions(
            arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE),
            STORAGE_PERMISSION_REQUEST,
          )
        } else {
          enqueueDownload(download)
        }
      }
      loadUrl(serverUrl)
    }
    webView = browser
    root.addView(browser, weightedHeight(1f))
    setRootContent(root)
  }

  private fun showLoadError(serverUrl: String) {
    if (activeServerUrl != serverUrl) return
    runOnUiThread {
      destroyWebView()
      val root = browserRoot()
      val error = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setPadding(dp(24), dp(24), dp(24), dp(24))
        setBackgroundColor(BACKGROUND)
      }
      error.addView(TextView(this).apply {
        text = getString(R.string.load_failed)
        textSize = 14f
        gravity = Gravity.CENTER
        setTextColor(ERROR)
      }, matchWidth(wrapHeight()).withBottomMargin(dp(18)))
      error.addView(Button(this).apply {
        text = getString(R.string.retry)
        isAllCaps = false
        setTextColor(Color.WHITE)
        background = roundedBackground(BLUE, BLUE, 6f)
        setOnClickListener { showBrowser(serverUrl) }
      }, matchWidth(fixedHeight(48)))
      root.addView(error, weightedHeight(1f))
      setRootContent(root)
    }
  }

  private fun configureBackgroundNotifications(enabled: Boolean, systemUser: String) {
    requestedBackgroundNotifications = enabled to systemUser
    runOnUiThread {
      if (!enabled) {
        waitingForNotificationPermission = false
        CompletionNotificationService.disable(this)
        return@runOnUiThread
      }
      if (
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
      ) {
        waitingForNotificationPermission = true
        return@runOnUiThread
      }
      waitingForNotificationPermission = false
      val serverUrl = activeServerUrl ?: return@runOnUiThread
      val cookie = CookieManager.getInstance().getCookie(serverUrl).orEmpty()
      CompletionNotificationService.configure(this, serverUrl, systemUser, cookie)
    }
  }

  private fun browserRoot(): LinearLayout {
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(BACKGROUND)
    }
  }

  private fun destroyWebView() {
    pendingFileChooser?.onReceiveValue(null)
    pendingFileChooser = null
    webView?.apply {
      stopLoading()
      removeJavascriptInterface("ReactNativeWebView")
      (parent as? ViewGroup)?.removeView(this)
      destroy()
    }
    webView = null
  }

  private fun enqueueDownload(download: WebDownload) {
    try {
      val uri = Uri.parse(download.url)
      if (uri.scheme != "http" && uri.scheme != "https") throw IllegalArgumentException()
      val fileName = URLUtil.guessFileName(
        download.url,
        download.contentDisposition,
        download.mimeType,
      )
      val request = DownloadManager.Request(uri)
        .setTitle(fileName)
        .setMimeType(download.mimeType.ifBlank { "application/octet-stream" })
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
        .setAllowedOverMetered(true)
        .setAllowedOverRoaming(false)
      if (download.userAgent.isNotBlank()) request.addRequestHeader("User-Agent", download.userAgent)
      CookieManager.getInstance().getCookie(download.url)?.takeIf { it.isNotBlank() }?.let {
        request.addRequestHeader("Cookie", it)
      }
      getSystemService(DownloadManager::class.java).enqueue(request)
      Toast.makeText(this, R.string.download_started, Toast.LENGTH_SHORT).show()
    } catch (_: Exception) {
      Toast.makeText(this, R.string.download_failed, Toast.LENGTH_LONG).show()
    }
  }

  private fun setRootContent(root: View) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      val initialLeft = root.paddingLeft
      val initialTop = root.paddingTop
      val initialRight = root.paddingRight
      val initialBottom = root.paddingBottom
      root.setOnApplyWindowInsetsListener { view, windowInsets ->
        val systemBars = windowInsets.getInsets(WindowInsets.Type.systemBars())
        view.setPadding(
          initialLeft + systemBars.left,
          initialTop + systemBars.top,
          initialRight + systemBars.right,
          initialBottom + systemBars.bottom,
        )
        windowInsets
      }
    }
    setContentView(root)
  }

  private fun roundedBackground(fill: Int, stroke: Int, radius: Float) = GradientDrawable().apply {
    setColor(fill)
    setStroke(dp(1), stroke)
    cornerRadius = dp(radius.toInt()).toFloat()
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
  private fun matchWidth(height: Int) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height)
  private fun wrapWidth(height: Int) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, height)
  private fun fixedHeight(value: Int) = dp(value)
  private fun wrapHeight() = ViewGroup.LayoutParams.WRAP_CONTENT
  private fun weightedHeight(weight: Float) = LinearLayout.LayoutParams(
    ViewGroup.LayoutParams.MATCH_PARENT,
    0,
    weight,
  )
  private fun LinearLayout.LayoutParams.withBottomMargin(value: Int) = apply { bottomMargin = value }

  companion object {
    private const val NOTIFICATION_PERMISSION_REQUEST = 1001
    private const val STORAGE_PERMISSION_REQUEST = 1002
    private const val FILE_CHOOSER_REQUEST = 1003
    private val BACKGROUND = Color.rgb(15, 23, 42)
    private val TEXT_PRIMARY = Color.rgb(248, 250, 252)
    private val TEXT_SECONDARY = Color.rgb(148, 163, 184)
    private val BLUE = Color.rgb(37, 99, 235)
    private val ERROR = Color.rgb(252, 165, 165)
  }
}

private data class WebDownload(
  val url: String,
  val userAgent: String,
  val contentDisposition: String,
  val mimeType: String,
)
