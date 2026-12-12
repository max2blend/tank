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

    private val timeoutRunnable = Runnable {
        if (phase != Phase.IDLE) {
            phase = Phase.IDLE
            LaserBridgeBus.emitStatus("timeout", "Hết thời gian chờ số đo (8s). Hãy kiểm tra tia laser và thử lại.")
            bringTankSurveyToFront()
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
            requestedMode = mode
            phase = Phase.LAUNCHING
            baselineDistText = ""
            baselineHistoryText = ""
            clickedStartAtMs = 0L

            val launchIntent = packageManager.getLaunchIntentForPackage(AGUI_PKG)
            if (launchIntent == null) {
                phase = Phase.IDLE
                LaserBridgeBus.emitStatus("error", "Không tìm thấy app Máy đo khoảng cách (com.agui.laserranging)")
                return@post
            }
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            startActivity(launchIntent)
            handler.postDelayed(timeoutRunnable, 8500L)

            // Also poll once after 350ms in case window was already warm and didn't fire state changed
            handler.postDelayed({ tryClickStartIfLaunching() }, 350L)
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

    private fun tryClickStartIfLaunching() {
        if (phase != Phase.LAUNCHING) return
        val root = rootInActiveWindow ?: return
        try {
            if (root.packageName?.toString() != AGUI_PKG) return

            // Ensure distance mode button if requested
            val modeId = when (requestedMode) {
                "area" -> ID_MODE_AREA
                "volume" -> ID_MODE_VOL
                "pythagorean" -> ID_MODE_PYTH
                else -> ID_MODE_DIST
            }
            val modeNode = root.findAccessibilityNodeInfosByViewId(modeId).firstOrNull()
            if (modeNode != null && requestedMode != "distance") {
                modeNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }

            baselineDistText = readNodeText(root, ID_DIST_TEXT)
            baselineHistoryText = readNodeText(root, ID_HISTORY)

            val startBtn = root.findAccessibilityNodeInfosByViewId(ID_START_BTN).firstOrNull()
            if (startBtn != null) {
                val ok = startBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                if (ok) {
                    phase = Phase.WAITING_READING
                    clickedStartAtMs = System.currentTimeMillis()
                    // Safety poll at 2.7s in case final text update didn't trigger event
                    handler.postDelayed({ if (phase == Phase.WAITING_READING) checkNewReading() }, 2700L)
                }
            }
        } finally {
            root.recycle()
        }
    }

    private fun checkNewReading() {
        if (phase != Phase.WAITING_READING) return
        // Ignore transient noise during first 450ms after clicking start
        if (System.currentTimeMillis() - clickedStartAtMs < 450L) return

        val root = rootInActiveWindow ?: return
        try {
            if (root.packageName?.toString() != AGUI_PKG) return

            val curDist = readNodeText(root, ID_DIST_TEXT)
            val curHist = readNodeText(root, ID_HISTORY)

            val distChanged = curDist.isNotEmpty() && curDist != baselineDistText && curDist != "0.000" && curDist != "0.000 m"
            val histChanged = curHist.isNotEmpty() && curHist != baselineHistoryText

            if (distChanged || histChanged) {
                val parsedMm = parseMetersToMm(curDist) ?: parseMetersToMm(curHist)
                if (parsedMm != null && parsedMm > 20) {
                    phase = Phase.IDLE
                    handler.removeCallbacks(timeoutRunnable)
                    LaserBridgeBus.emitReading(parsedMm, curDist.ifEmpty { curHist }, requestedMode)
                    handler.postDelayed({ bringTankSurveyToFront() }, 120L)
                }
            }
        } finally {
            root.recycle()
        }
    }

    private fun readNodeText(root: AccessibilityNodeInfo, viewId: String): String {
        val list = root.findAccessibilityNodeInfosByViewId(viewId)
        if (list.isNullOrEmpty()) return ""
        return list.firstOrNull()?.text?.toString()?.trim() ?: ""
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
