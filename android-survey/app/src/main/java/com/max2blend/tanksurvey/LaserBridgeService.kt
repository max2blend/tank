package com.max2blend.tanksurvey

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import kotlin.math.roundToInt

class LaserBridgeService : AccessibilityService() {

    companion object {
        const val AGUI_PKG = "com.agui.laserranging"
        const val ID_START_BTN = "com.agui.laserranging:id/start_button_id"
        const val ID_DIST_TEXT = "com.agui.laserranging:id/distance_measure_id"
        const val ID_HISTORY = "com.agui.laserranging:id/history_scrollview_id"
        const val ID_MODE_DIST = "com.agui.laserranging:id/distance_button_id"
        const val ID_MODE_AREA = "com.agui.laserranging:id/area_button_id"
        const val ID_MODE_VOL = "com.agui.laserranging:id/volume_button_id"
        const val ID_MODE_PYTH = "com.agui.laserranging:id/pythagorean_button_id"
    }

    private enum class Phase {
        IDLE, LAUNCHING, WAITING_READING
    }

    private val handler = Handler(Looper.getMainLooper())
    private val numberRegex = Regex("""(\d+[.,]\d{2,4})""")

    private var phase = Phase.IDLE
    private var requestedMode = "distance"
    private var baselineDistText = ""
    private var baselineHistoryText = ""
    private var clickedStartAtMs = 0L
    private var startClickCount = 0
    private var launchPollAttempts = 0
    private var lastObservedDist = ""

    private val timeoutRunnable = Runnable {
        if (phase != Phase.IDLE) {
            val stuckPhase = phase.name
            phase = Phase.IDLE
            handler.removeCallbacks(launchPollRunnable)
            handler.removeCallbacks(readingPollRunnable)
            val detail = if (stuckPhase == "LAUNCHING") {
                "Hết thời gian mở/tìm nút ĐO trong app Máy đo khoảng cách (8.5s)."
            } else {
                "Hết thời gian chờ số đo (8.5s, đọc gần nhất='$lastObservedDist'). Hãy kiểm tra tia laser và thử lại."
            }
            LaserBridgeBus.emitStatus("timeout", detail)
            bringTankSurveyToFront()
        }
    }

    private val launchPollRunnable = object : Runnable {
        override fun run() {
            if (phase != Phase.LAUNCHING) return
            launchPollAttempts++
            tryClickStartIfLaunching()
            if (phase == Phase.LAUNCHING && launchPollAttempts < 24) {
                handler.postDelayed(this, 250L)
            }
        }
    }

    private val readingPollRunnable = object : Runnable {
        override fun run() {
            if (phase != Phase.WAITING_READING) return
            checkNewReading()
            if (phase == Phase.WAITING_READING) {
                val elapsed = System.currentTimeMillis() - clickedStartAtMs
                // If 1st tap only turned on red aim dot (no reading after 1.8s), click start once more
                if (startClickCount == 1 && elapsed >= 1800L) {
                    trySecondStartClick()
                }
                handler.postDelayed(this, 280L)
            }
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        LaserBridgeBus.serviceConnected.set(true)
        LaserBridgeBus.triggerHandler = { mode -> startMeasureSequence(mode) }
        LaserBridgeBus.emitStatus("connected", "Laser Bridge đã kết nối")
    }

    override fun onDestroy() {
        LaserBridgeBus.serviceConnected.set(false)
        LaserBridgeBus.triggerHandler = null
        LaserBridgeBus.emitStatus("disconnected", "Laser Bridge đã ngắt")
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    override fun onInterrupt() = Unit

    private fun startMeasureSequence(mode: String) {
        handler.post {
            handler.removeCallbacks(timeoutRunnable)
            handler.removeCallbacks(launchPollRunnable)
            handler.removeCallbacks(readingPollRunnable)
            requestedMode = mode
            phase = Phase.LAUNCHING
            baselineDistText = ""
            baselineHistoryText = ""
            lastObservedDist = ""
            clickedStartAtMs = 0L
            startClickCount = 0
            launchPollAttempts = 0

            handler.postDelayed(timeoutRunnable, 8500L)
            // Poll every 250ms while com.agui.laserranging opens (warm or cold start)
            handler.postDelayed(launchPollRunnable, 250L)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null || phase == Phase.IDLE) return
        val pkg = event.packageName?.toString() ?: return
        if (pkg != AGUI_PKG) return

        when (phase) {
            Phase.LAUNCHING -> tryClickStartIfLaunching()
            Phase.WAITING_READING -> checkNewReading()
            Phase.IDLE -> Unit
        }
    }

    private fun getAguiRoot(): AccessibilityNodeInfo? {
        val active = rootInActiveWindow
        if (active != null && active.packageName?.toString() == AGUI_PKG) {
            return active
        }
        active?.recycle()
        for (w in windows) {
            val r = w.root ?: continue
            if (r.packageName?.toString() == AGUI_PKG) {
                return r
            }
            r.recycle()
        }
        return null
    }

    private fun dismissWarningDialogIfPresent(root: AccessibilityNodeInfo): Boolean {
        val okIds = listOf("android:id/button1", "$AGUI_PKG:id/ok_button", "$AGUI_PKG:id/confirm_button")
        for (id in okIds) {
            val btn = root.findAccessibilityNodeInfosByViewId(id).firstOrNull()
            if (btn != null && clickNodeOrParent(btn)) {
                return true
            }
        }
        return false
    }

    private fun clickNodeOrParent(node: AccessibilityNodeInfo): Boolean {
        var cur: AccessibilityNodeInfo? = node
        var depth = 0
        while (cur != null && depth < 4) {
            if (cur.isClickable && cur.isEnabled) {
                if (cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
            }
            cur = cur.parent
            depth++
        }
        return node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    }

    private fun tryClickStartIfLaunching() {
        if (phase != Phase.LAUNCHING) return
        val root = getAguiRoot() ?: return
        try {
            if (dismissWarningDialogIfPresent(root)) {
                return
            }

            // Ensure requested mode button if not default distance
            val modeId = when (requestedMode) {
                "area" -> ID_MODE_AREA
                "volume" -> ID_MODE_VOL
                "pythagorean" -> ID_MODE_PYTH
                else -> ID_MODE_DIST
            }
            val modeNode = root.findAccessibilityNodeInfosByViewId(modeId).firstOrNull()
            if (modeNode != null && requestedMode != "distance") {
                clickNodeOrParent(modeNode)
            }

            baselineDistText = readNodeTextRecursive(root, ID_DIST_TEXT)
            baselineHistoryText = readNodeTextRecursive(root, ID_HISTORY)

            val startBtn = root.findAccessibilityNodeInfosByViewId(ID_START_BTN).firstOrNull()
            if (startBtn != null) {
                val ok = clickNodeOrParent(startBtn)
                if (ok) {
                    phase = Phase.WAITING_READING
                    startClickCount = 1
                    clickedStartAtMs = System.currentTimeMillis()
                    handler.removeCallbacks(launchPollRunnable)
                    handler.postDelayed(readingPollRunnable, 450L)
                }
            }
        } finally {
            root.recycle()
        }
    }

    private fun trySecondStartClick() {
        val root = getAguiRoot() ?: return
        try {
            val startBtn = root.findAccessibilityNodeInfosByViewId(ID_START_BTN).firstOrNull()
            if (startBtn != null && clickNodeOrParent(startBtn)) {
                startClickCount = 2
            }
        } finally {
            root.recycle()
        }
    }

    private fun checkNewReading() {
        if (phase != Phase.WAITING_READING) return
        // Ignore transient noise during first 400ms after clicking start
        if (System.currentTimeMillis() - clickedStartAtMs < 400L) return

        val root = getAguiRoot() ?: return
        try {
            val curDist = readNodeTextRecursive(root, ID_DIST_TEXT)
            val curHist = readNodeTextRecursive(root, ID_HISTORY)
            if (curDist.isNotEmpty()) lastObservedDist = curDist

            val distChanged = curDist.isNotEmpty() && curDist != baselineDistText && curDist != "0.000" && curDist != "0.000 m"
            val histChanged = curHist.isNotEmpty() && curHist != baselineHistoryText

            if (distChanged || histChanged) {
                val parsedMm = parseMetersToMm(curDist) ?: parseMetersToMm(curHist)
                if (parsedMm != null && parsedMm > 20) {
                    phase = Phase.IDLE
                    handler.removeCallbacks(timeoutRunnable)
                    handler.removeCallbacks(launchPollRunnable)
                    handler.removeCallbacks(readingPollRunnable)
                    LaserBridgeBus.emitReading(parsedMm, curDist.ifEmpty { curHist }, requestedMode)
                    handler.postDelayed({ bringTankSurveyToFront() }, 120L)
                }
            }
        } finally {
            root.recycle()
        }
    }

    private fun readNodeTextRecursive(root: AccessibilityNodeInfo, viewId: String): String {
        val list = root.findAccessibilityNodeInfosByViewId(viewId)
        if (list.isNullOrEmpty()) return ""
        val sb = StringBuilder()
        fun collect(n: AccessibilityNodeInfo?) {
            if (n == null) return
            val t = n.text?.toString()?.trim()
            if (!t.isNullOrEmpty()) {
                if (sb.isNotEmpty()) sb.append(' ')
                sb.append(t)
            }
            for (i in 0 until n.childCount) {
                collect(n.getChild(i))
            }
        }
        collect(list.firstOrNull())
        return sb.toString().trim()
    }

    private fun parseMetersToMm(text: String): Int? {
        val m = numberRegex.find(text) ?: return null
        val meters = m.groupValues[1].replace(',', '.').toDoubleOrNull() ?: return null
        if (meters <= 0.01 || meters > 100.0) return null
        return (meters * 1000.0).roundToInt()
    }

    private fun bringTankSurveyToFront() {
        val intent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        startActivity(intent)
    }
}
