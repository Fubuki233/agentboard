package app.agentboard.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import java.util.concurrent.Executors

class MainActivity : Activity() {
  private val configuredServerUrls by lazy {
    parseServerUrls(BuildConfig.DEFAULT_SERVER_URLS, BuildConfig.DEFAULT_SERVER_URL)
  }
  private val serverSelectionExecutor = Executors.newSingleThreadExecutor()
  private var webView: WebView? = null
  private var activeServerUrl: String? = null
  private var selectionGeneration = 0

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
    content.addView(ProgressBar(this), wrapWidth(wrapHeight()).withBottomMargin(dp(18)))
    content.addView(TextView(this).apply {
      text = getString(R.string.selecting_fastest_server)
      textSize = 16f
      gravity = Gravity.CENTER
      setTextColor(TEXT_PRIMARY)
    }, matchWidth(wrapHeight()).withBottomMargin(dp(8)))
    content.addView(TextView(this).apply {
      text = resources.getQuantityString(
        R.plurals.server_candidates,
        configuredServerUrls.size,
        configuredServerUrls.size,
      )
      textSize = 12f
      gravity = Gravity.CENTER
      setTextColor(TEXT_SECONDARY)
    }, matchWidth(wrapHeight()))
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
        CompletionNotificationBridge(this@MainActivity, configuredServerUrls),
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
      if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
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

  private fun browserRoot(): LinearLayout {
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(BACKGROUND)
    }
  }

  private fun destroyWebView() {
    webView?.apply {
      stopLoading()
      removeJavascriptInterface("ReactNativeWebView")
      (parent as? ViewGroup)?.removeView(this)
      destroy()
    }
    webView = null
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
    private val BACKGROUND = Color.rgb(15, 23, 42)
    private val TEXT_PRIMARY = Color.rgb(248, 250, 252)
    private val TEXT_SECONDARY = Color.rgb(148, 163, 184)
    private val BLUE = Color.rgb(37, 99, 235)
    private val ERROR = Color.rgb(252, 165, 165)
  }
}
