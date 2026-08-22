package app.agentboard.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import java.util.concurrent.Executors

class MainActivity : Activity() {
  private val preferences by lazy { getSharedPreferences(PREFERENCES_NAME, MODE_PRIVATE) }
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

    val stored = normalizeServerUrl(preferences.getString(SERVER_URL_KEY, null).orEmpty())
    val manualSelection = if (preferences.contains(MANUAL_SERVER_KEY)) {
      preferences.getBoolean(MANUAL_SERVER_KEY, false)
    } else {
      stored != null
    }
    when {
      manualSelection && stored != null -> showBrowser(stored)
      configuredServerUrls.isNotEmpty() -> selectConfiguredServer()
      else -> showSetup()
    }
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

  private fun showSetup(previousValue: String = configuredServerUrls.firstOrNull().orEmpty()) {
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
      text = getString(R.string.server_prompt)
      textSize = 14f
      setTextColor(TEXT_SECONDARY)
    }, matchWidth(wrapHeight()).withBottomMargin(dp(14)))

    val input = EditText(this).apply {
      setText(previousValue)
      hint = getString(R.string.server_placeholder)
      setHintTextColor(TEXT_MUTED)
      setTextColor(TEXT_PRIMARY)
      setSingleLine(true)
      inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
      imeOptions = EditorInfo.IME_ACTION_GO
      setPadding(dp(14), 0, dp(14), 0)
      background = roundedBackground(SURFACE, BORDER, 6f)
    }
    content.addView(input, matchWidth(fixedHeight(50)).withBottomMargin(dp(14)))

    val connect = Button(this).apply {
      text = getString(R.string.connect)
      isAllCaps = false
      textSize = 15f
      setTextColor(Color.WHITE)
      background = roundedBackground(BLUE, BLUE, 6f)
      setOnClickListener { connect(input) }
    }
    input.setOnEditorActionListener { _, actionId, _ ->
      if (actionId == EditorInfo.IME_ACTION_GO) {
        connect(input)
        true
      } else {
        false
      }
    }
    content.addView(connect, matchWidth(fixedHeight(48)))
    if (configuredServerUrls.size > 1) {
      content.addView(Button(this).apply {
        text = getString(R.string.select_automatically)
        isAllCaps = false
        textSize = 14f
        setTextColor(BLUE_LIGHT)
        setBackgroundColor(Color.TRANSPARENT)
        setOnClickListener { selectConfiguredServer() }
      }, matchWidth(fixedHeight(48)).withTopMargin(dp(8)))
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
          showSetup()
          AlertDialog.Builder(this)
            .setTitle(R.string.server_title)
            .setMessage(R.string.no_server_available)
            .setPositiveButton(android.R.string.ok, null)
            .show()
        } else {
          preferences.edit()
            .putString(SERVER_URL_KEY, selected)
            .putBoolean(MANUAL_SERVER_KEY, false)
            .apply()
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

  private fun connect(input: EditText) {
    val normalized = normalizeServerUrl(input.text.toString())
    if (normalized == null) {
      AlertDialog.Builder(this)
        .setTitle(R.string.server_title)
        .setMessage(R.string.invalid_server)
        .setPositiveButton(android.R.string.ok, null)
        .show()
      return
    }
    preferences.edit()
      .putString(SERVER_URL_KEY, normalized)
      .putBoolean(MANUAL_SERVER_KEY, true)
      .apply()
    (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
      .hideSoftInputFromWindow(input.windowToken, 0)
    showBrowser(normalized)
  }

  @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
  private fun showBrowser(serverUrl: String) {
    selectionGeneration += 1
    activeServerUrl = serverUrl
    destroyWebView()
    val root = browserRoot(serverUrl)
    val browser = WebView(this).apply {
      setBackgroundColor(BACKGROUND)
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.setSupportMultipleWindows(false)
      settings.userAgentString = "${settings.userAgentString} AgentboardAndroid/${BuildConfig.VERSION_NAME}"
      CookieManager.getInstance().setAcceptCookie(true)
      CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
      addJavascriptInterface(CompletionNotificationBridge(this@MainActivity), "ReactNativeWebView")
      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
          return !hasSameOrigin(request.url.toString(), serverUrl)
        }

        override fun onReceivedError(
          view: WebView,
          request: WebResourceRequest,
          error: WebResourceError,
        ) {
          if (request.isForMainFrame) showLoadError(serverUrl)
        }

        override fun onReceivedHttpError(
          view: WebView,
          request: WebResourceRequest,
          errorResponse: WebResourceResponse,
        ) {
          if (request.isForMainFrame && errorResponse.statusCode >= 500) showLoadError(serverUrl)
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
      val root = browserRoot(serverUrl)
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

  private fun browserRoot(serverUrl: String): LinearLayout {
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(BACKGROUND)
      addView(LinearLayout(this@MainActivity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(12), 0, dp(8), 0)
        setBackgroundColor(BACKGROUND)
        addView(TextView(this@MainActivity).apply {
          text = serverUrl
          textSize = 11f
          maxLines = 1
          setTextColor(TEXT_SECONDARY)
        }, weightedWidth(1f, matchHeight()))
        addView(Button(this@MainActivity).apply {
          text = getString(R.string.change_server)
          isAllCaps = false
          textSize = 12f
          setTextColor(BLUE_LIGHT)
          setBackgroundColor(Color.TRANSPARENT)
          minWidth = 0
          minimumWidth = 0
          setPadding(dp(10), 0, dp(4), 0)
          setOnClickListener { showSetup(serverUrl) }
        }, wrapWidth(matchHeight()))
      }, matchWidth(fixedHeight(42)))
      addView(View(this@MainActivity).apply { setBackgroundColor(BORDER) }, matchWidth(fixedHeight(1)))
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
  private fun matchHeight() = ViewGroup.LayoutParams.MATCH_PARENT
  private fun weightedHeight(weight: Float) = LinearLayout.LayoutParams(
    ViewGroup.LayoutParams.MATCH_PARENT,
    0,
    weight,
  )
  private fun weightedWidth(weight: Float, height: Int) = LinearLayout.LayoutParams(0, height, weight)
  private fun LinearLayout.LayoutParams.withBottomMargin(value: Int) = apply { bottomMargin = value }
  private fun LinearLayout.LayoutParams.withTopMargin(value: Int) = apply { topMargin = value }

  companion object {
    private const val PREFERENCES_NAME = "agentboard-mobile"
    private const val SERVER_URL_KEY = "agentboard.server-url"
    private const val MANUAL_SERVER_KEY = "agentboard.manual-server"
    private const val NOTIFICATION_PERMISSION_REQUEST = 1001
    private val BACKGROUND = Color.rgb(15, 23, 42)
    private val SURFACE = Color.rgb(17, 24, 39)
    private val BORDER = Color.rgb(51, 65, 85)
    private val TEXT_PRIMARY = Color.rgb(248, 250, 252)
    private val TEXT_SECONDARY = Color.rgb(148, 163, 184)
    private val TEXT_MUTED = Color.rgb(100, 116, 139)
    private val BLUE = Color.rgb(37, 99, 235)
    private val BLUE_LIGHT = Color.rgb(96, 165, 250)
    private val ERROR = Color.rgb(252, 165, 165)
  }
}
