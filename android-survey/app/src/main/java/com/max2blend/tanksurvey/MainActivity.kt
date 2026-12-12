package com.max2blend.tanksurvey

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var imuManager: ImuSensorManager
    private var panLocked = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        webView = WebView(this)
        setContentView(webView)

        requestRuntimePermissions()

        val ws: WebSettings = webView.settings
        ws.javaScriptEnabled = true
        ws.domStorageEnabled = true
        ws.databaseEnabled = true
        ws.allowFileAccess = true
        ws.allowFileAccessFromFileURLs = true
        ws.allowUniversalAccessFromFileURLs = true
        ws.mediaPlaybackRequiresUserGesture = false

        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                pushStatusToJs("ready", "TankSurvey Native Ready")
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                runOnUiThread {
                    request?.grant(request.resources)
                }
            }
        }

        webView.addJavascriptInterface(TankNativeBridge(), "TankNative")
        webView.loadUrl("file:///android_asset/survey/index.html")

        imuManager = ImuSensorManager(this) { snap ->
            runOnUiThread {
                val js = "window.TankBridge && window.TankBridge.onImuUpdate({pitchDeg:${snap.pitchDeg},rollDeg:${snap.rollDeg},yawDeg:${snap.yawDeg}});"
                webView.evaluateJavascript(js, null)
            }
        }

        LaserBridgeBus.onReading = { ev ->
            runOnUiThread {
                vibrateMs(55)
                val obj = JSONObject().apply {
                    put("distanceMm", ev.distanceMm)
                    put("rawDistanceMm", ev.distanceMm)
                    put("rawText", ev.rawText)
                    put("pitchDeg", ev.pitchDeg)
                    put("yawDeg", ev.yawDeg)
                    put("mode", ev.mode)
                    put("source", "tank3_a11y")
                    put("timestamp", ev.timestamp)
                }
                webView.evaluateJavascript("window.TankBridge && window.TankBridge.onLaserReading($obj);", null)
            }
        }

        LaserBridgeBus.onStatus = { state, msg ->
            runOnUiThread {
                pushStatusToJs(state, msg)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        imuManager.start()
        pushStatusToJs("resume", "")
    }

    override fun onPause() {
        imuManager.stop()
        super.onPause()
    }

    override fun onDestroy() {
        LaserBridgeBus.onReading = null
        LaserBridgeBus.onStatus = null
        super.onDestroy()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP || event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
                vibrateMs(25)
                val js = "window.TankBridge && window.TankBridge.onHardwareKey({keyCode:${event.keyCode},action:'DOWN'});"
                webView.evaluateJavascript(js, null)
                return true
            }
        }
        if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP || event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun pushStatusToJs(state: String, message: String) {
        val obj = JSONObject().apply {
            put("state", state)
            put("message", message)
            put("a11yConnected", LaserBridgeBus.serviceConnected.get())
        }
        webView.evaluateJavascript("window.TankBridge && window.TankBridge.onLaserStatus($obj);", null)
    }

    private fun updateSystemGestureExclusion() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            webView.post {
                if (panLocked) {
                    val h = webView.height
                    val w = webView.width
                    val edge = (48 * resources.displayMetrics.density).toInt()
                    webView.systemGestureExclusionRects = listOf(
                        Rect(0, 0, edge, h),
                        Rect(w - edge, 0, w, h)
                    )
                } else {
                    webView.systemGestureExclusionRects = emptyList()
                }
            }
        }
    }

    private fun requestRuntimePermissions() {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.CAMERA)
        }
        if (needed.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toTypedArray(), 101)
        }
    }

    @Suppress("DEPRECATION")
    private fun vibrateMs(ms: Long) {
        try {
            val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                v.vibrate(ms)
            }
        } catch (_: Exception) {
        }
    }

    inner class TankNativeBridge {
        @JavascriptInterface
        fun isAccessibilityConnected(): Boolean {
            return LaserBridgeBus.serviceConnected.get()
        }

        @JavascriptInterface
        fun openAccessibilitySettings() {
            runOnUiThread {
                val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
            }
        }

        @JavascriptInterface
        fun triggerLaser(mode: String) {
            runOnUiThread {
                if (!LaserBridgeBus.serviceConnected.get()) {
                    pushStatusToJs("error", "Hãy bật quyền TankSurvey - Laser Bridge trong Cài đặt Hỗ trợ tiếp cận trước.")
                    return@runOnUiThread
                }
                vibrateMs(25)
                val ok = LaserBridgeBus.requestMeasure(mode)
                if (!ok) {
                    pushStatusToJs("error", "Laser Bridge chưa sẵn sàng.")
                    return@runOnUiThread
                }
                // Launch com.agui.laserranging from foreground Activity to avoid Android 13 BAL blocks
                val launchIntent = packageManager.getLaunchIntentForPackage(LaserBridgeService.AGUI_PKG)
                if (launchIntent != null) {
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                    try {
                        startActivity(launchIntent)
                    } catch (e: Exception) {
                        pushStatusToJs("error", "Không mở được app Máy đo khoảng cách: ${e.message}")
                    }
                } else {
                    pushStatusToJs("error", "Không tìm thấy app Máy đo khoảng cách (com.agui.laserranging).")
                }
            }
        }

        @JavascriptInterface
        fun setPanLocked(locked: Boolean) {
            panLocked = locked
            updateSystemGestureExclusion()
        }

        @JavascriptInterface
        fun saveAndShareFile(filename: String, mime: String, content: String): String {
            return try {
                val dir = File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    "TankSurvey"
                )
                if (!dir.exists()) dir.mkdirs()
                val outFile = File(dir, filename)
                outFile.writeText(content, Charsets.UTF_8)

                runOnUiThread {
                    val uri = FileProvider.getUriForFile(
                        this@MainActivity,
                        "${applicationContext.packageName}.fileprovider",
                        outFile
                    )
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = mime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(Intent.createChooser(shareIntent, "Chia sẻ $filename"))
                }
                outFile.absolutePath
            } catch (e: Exception) {
                "ERROR: ${e.message}"
            }
        }
    }
}
