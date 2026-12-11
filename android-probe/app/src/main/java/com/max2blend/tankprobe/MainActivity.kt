package com.max2blend.tankprobe

import android.app.AlertDialog
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.KeyEvent
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private var candidates: List<LaserCandidate> = emptyList()
    private var selectedCandidate: LaserCandidate? = null
    private var lastExtractedApk: ExtractedApkResult? = null
    private var devProbeJson: JSONObject = JSONObject()
    private var imuResultJson: JSONObject? = null
    private lateinit var imuProbe: ImuProbe
    private lateinit var directLaserTester: DirectLaserTester

    private lateinit var tvStatusHeader: TextView
    private lateinit var tvDirectLaserLog: TextView
    private lateinit var tvCandidateInfo: TextView
    private lateinit var tvUiStats: TextView
    private lateinit var tvKeyImuLog: TextView
    private lateinit var tvExportInfo: TextView
    private lateinit var btnShareApk: Button
    private lateinit var btnSampleImu: Button

    private val customKeyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val action = intent?.action ?: return
            val extrasObj = JSONObject()
            intent.extras?.keySet()?.forEach { k ->
                extrasObj.put(k, intent.extras?.get(k)?.toString() ?: "")
            }
            ProbeStore.addBroadcastEvent(JSONObject().apply {
                put("action", action)
                put("extras", extrasObj)
                put("ts", System.currentTimeMillis())
            })
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        imuProbe = ImuProbe(this)
        directLaserTester = DirectLaserTester(this)
        buildUi()
        registerOemKeyBroadcasts()
        ProbeStore.onUpdateListener = { runOnUiThread { refreshDynamicViews() } }
        runInitialScan()
    }

    override fun onResume() {
        super.onResume()
        refreshDynamicViews()
    }

    override fun onPause() {
        directLaserTester.safePowerOffIfActive()
        super.onPause()
    }

    override fun onDestroy() {
        ProbeStore.onUpdateListener = null
        try {
            unregisterReceiver(customKeyReceiver)
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN || event.action == KeyEvent.ACTION_UP) {
            ProbeStore.addKeyEvent(JSONObject().apply {
                put("source", "MainActivity")
                put("action", if (event.action == KeyEvent.ACTION_DOWN) "DOWN" else "UP")
                put("keyCode", event.keyCode)
                put("keyName", KeyEvent.keyCodeToString(event.keyCode))
                put("scanCode", event.scanCode)
                put("repeatCount", event.repeatCount)
                put("ts", System.currentTimeMillis())
            })
        }
        return super.dispatchKeyEvent(event)
    }

    private fun registerOemKeyBroadcasts() {
        val actions = listOf(
            "android.intent.action.PTT.down",
            "android.intent.action.PTT.up",
            "com.unihertz.action.CUSTOM_KEY_DOWN",
            "com.unihertz.action.CUSTOM_KEY_UP",
            "com.unihertz.action.PTT_DOWN",
            "com.unihertz.action.PTT_UP",
            "com.android.action.CUSTOM_KEY",
            "com.android.action.PTT_KEY",
            "android.intent.action.CAMERA_BUTTON",
            "com.mediatek.action.CUSTOM_KEY"
        )
        val filter = IntentFilter()
        actions.forEach { filter.addAction(it) }
        try {
            ContextCompat.registerReceiver(this, customKeyReceiver, filter, ContextCompat.RECEIVER_EXPORTED)
        } catch (_: Exception) {
        }
    }

    private fun runInitialScan() {
        candidates = LaserAppScanner.scanCandidates(this)
        selectedCandidate = candidates.firstOrNull()
        ProbeStore.targetPackage = selectedCandidate?.packageName
        devProbeJson = LaserAppScanner.probeDevNodes()
        refreshAllViews()
    }

    private fun buildUi() {
        val rootScroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0B1017"))
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(14)
            setPadding(pad, dp(18), pad, dp(28))
        }
        rootScroll.addView(container)

        val title = TextView(this).apply {
            text = "8849 TankProbe v1.1 (Lop 2 + Test Tang 1)"
            textSize = 20f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#F1F5F9"))
        }
        container.addView(title)

        tvStatusHeader = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, dp(4), 0, dp(12))
        }
        container.addView(tvStatusHeader)

        // Card 0: Direct Laser Hardware Test (AServiceManager)
        val card0 = makeCard("0. TEST GOI NGAM LASER (AServiceManager)")
        val hint0 = TextView(this).apply {
            text = "Chot chan Tang 1: goi thang com.agui.server.AServiceManager (ioctl 550 + serial 0/1/2/7/5) khong can mo app hang. Neu tia do bat va ra so 0.000m -> lam chu 100% phan cung!"
            textSize = 12.5f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, 0, 0, dp(8))
        }
        card0.addView(hint0)

        tvDirectLaserLog = makeMonoText()
        card0.addView(tvDirectLaserLog)

        val row0a = makeBtnRow()
        row0a.addView(makeButton("Kiem tra Service", "#0EA5E9") {
            directLaserTester.probeService { msg ->
                runOnUiThread {
                    refreshDynamicViews()
                    toast(msg)
                }
            }
        })
        row0a.addView(makeButton("Bat tia do (Aim)", "#F59E0B") {
            directLaserTester.aimLaser { msg ->
                runOnUiThread {
                    refreshDynamicViews()
                    toast(msg)
                }
            }
        })
        card0.addView(row0a)

        val row0b = makeBtnRow()
        row0b.addView(makeButton("Ban do 1 phat (0.000m)", "#10B981") {
            directLaserTester.measureOnce(
                onProgress = { status ->
                    runOnUiThread {
                        tvDirectLaserLog.text = "$status\n${directLaserTester.summaryText()}"
                    }
                },
                onDone = { msg ->
                    runOnUiThread {
                        refreshDynamicViews()
                        toast(msg)
                    }
                }
            )
        })
        row0b.addView(makeButton("Tat nguon Laser", "#EF4444") {
            directLaserTester.powerOff { msg ->
                runOnUiThread {
                    refreshDynamicViews()
                    toast(msg)
                }
            }
        })
        card0.addView(row0b)
        container.addView(card0)

        // Card 1: Laser App Scanner & APK Extractor
        val card1 = makeCard("1. App May do khoang cach (Ke thua & Trich APK)")
        tvCandidateInfo = makeMonoText()
        card1.addView(tvCandidateInfo)

        val row1a = makeBtnRow()
        row1a.addView(makeButton("Quet lai", "#1E293B") { runInitialScan(); toast("Da quet lai") })
        row1a.addView(makeButton("Chon app khac", "#1E293B") { openAppPicker() })
        card1.addView(row1a)

        val row1b = makeBtnRow()
        row1b.addView(makeButton("Trich xuat APK goc", "#0EA5E9") { doExtractApk() })
        btnShareApk = makeButton("Chia se APK", "#10B981") { doShareApk() }.apply { isEnabled = false; alpha = 0.5f }
        row1b.addView(btnShareApk)
        card1.addView(row1b)
        container.addView(card1)

        // Card 2: Accessibility UI & Mode Mapper
        val card2 = makeCard("2. Chup cay UI & Che do do (Ke thua app goc)")
        val hint2 = TextView(this).apply {
            text = "Bat Accessibility -> bam 'Mo app do & Chup UI' -> bam thu BAT DAU DO va cac che do do (don, lien tuc, dien tich, Pythagoras, moc dau/day) roi quay lai day."
            textSize = 12.5f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, 0, 0, dp(8))
        }
        card2.addView(hint2)

        tvUiStats = makeMonoText()
        card2.addView(tvUiStats)

        val row2a = makeBtnRow()
        row2a.addView(makeButton("Bat Accessibility", "#F59E0B") {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        })
        row2a.addView(makeButton("Mo app do & Chup UI", "#0EA5E9") { launchSelectedLaserApp() })
        card2.addView(row2a)

        val row2b = makeBtnRow()
        row2b.addView(makeButton("Xoa mau UI", "#334155") {
            ProbeStore.clearUiCapture()
            toast("Da xoa mau UI")
        })
        card2.addView(row2b)
        container.addView(card2)

        // Card 3: Hardware Side Keys & Native IMU
        val card3 = makeCard("3. Nut cung ben hong & IMU goc (100Hz)")
        val hint3 = TextView(this).apply {
            text = "Bam thu 2 nut cung ben hong + phim Am luong (se tu bat ca khi dang o app do neu da bat Accessibility). Giu yen may roi bam Do IMU 3 giay."
            textSize = 12.5f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, 0, 0, dp(8))
        }
        card3.addView(hint3)

        val row3 = makeBtnRow()
        btnSampleImu = makeButton("Do IMU 3 giay (giu yen)", "#0EA5E9") { doSampleImu() }
        row3.addView(btnSampleImu)
        row3.addView(makeButton("Xoa log nut", "#334155") {
            ProbeStore.clearKeys()
            toast("Da xoa log nut")
        })
        card3.addView(row3)

        tvKeyImuLog = makeMonoText()
        card3.addView(tvKeyImuLog)
        container.addView(card3)

        // Card 4: Export JSON
        val card4 = makeCard("4. Xuat bao cao JSON (Lop 2)")
        tvExportInfo = makeMonoText()
        card4.addView(tvExportInfo)

        val row4a = makeBtnRow()
        row4a.addView(makeButton("Copy JSON (1 cham)", "#10B981") { doCopyJson() })
        row4a.addView(makeButton("Luu Download", "#0EA5E9") { doSaveJson() })
        card4.addView(row4a)

        val row4b = makeBtnRow()
        row4b.addView(makeButton("Chia se JSON (Zalo/Drive)", "#6366F1") { doShareJson() })
        card4.addView(row4b)
        container.addView(card4)

        setContentView(rootScroll)
    }

    private fun openAppPicker() {
        val apps = LaserAppScanner.listLaunchableApps(this)
        if (apps.isEmpty()) {
            toast("Khong tim thay danh sach app")
            return
        }
        val labels = apps.map { "${it.first}\n(${it.second})" }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("Chon app May do khoang cach")
            .setItems(labels) { _, which ->
                val pkg = apps[which].second
                val inspected = LaserAppScanner.inspectSinglePackage(this, pkg)
                if (inspected != null) {
                    selectedCandidate = inspected
                    ProbeStore.targetPackage = inspected.packageName
                    refreshAllViews()
                    toast("Da chon: ${inspected.label}")
                }
            }
            .setNegativeButton("Huy", null)
            .show()
    }

    private fun doExtractApk() {
        val target = selectedCandidate
        if (target == null) {
            toast("Chua chon app đo laser nao")
            return
        }
        try {
            val res = LaserAppScanner.extractApk(this, target)
            lastExtractedApk = res
            btnShareApk.isEnabled = true
            btnShareApk.alpha = 1.0f
            refreshAllViews()
            toast("Da trich APK -> ${res.downloadLocation}")
        } catch (e: Exception) {
            toast("Loi trich APK: ${e.message}")
        }
    }

    private fun doShareApk() {
        val apk = lastExtractedApk
        if (apk == null || !apk.cacheFile.exists()) {
            toast("Hay bam Trich xuat APK goc truoc")
            return
        }
        shareFile(apk.cacheFile, "application/vnd.android.package-archive", "Chia se APK goc ${apk.packageName}")
    }

    private fun launchSelectedLaserApp() {
        val target = selectedCandidate
        if (target == null) {
            toast("Hay chon app May do khoang cach o Muc 1 truoc")
            return
        }
        ProbeStore.targetPackage = target.packageName
        ProbeStore.captureEnabled = true
        val launchIntent = packageManager.getLaunchIntentForPackage(target.packageName)
        if (launchIntent == null) {
            toast("Khong mo duoc app ${target.packageName}")
            return
        }
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launchIntent)
    }

    private fun doSampleImu() {
        btnSampleImu.isEnabled = false
        btnSampleImu.text = "Dang do IMU 3s..."
        imuProbe.sample3Seconds { res ->
            imuResultJson = res
            btnSampleImu.isEnabled = true
            btnSampleImu.text = "Do IMU 3 giay (giu yen)"
            refreshDynamicViews()
            toast("Da do xong IMU 3 giay")
        }
    }

    private fun buildFullReportJson(): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        val candArr = JSONArray()
        candidates.take(15).forEach { candArr.put(it.detailJson) }

        val root = JSONObject().apply {
            put("schema", "tank-native-probe/1.1")
            put("capturedAt", sdf.format(Date()))
            put("directLaserTest", directLaserTester.toJson())
            put("device", JSONObject().apply {
                put("manufacturer", Build.MANUFACTURER)
                put("brand", Build.BRAND)
                put("model", Build.MODEL)
                put("device", Build.DEVICE)
                put("product", Build.PRODUCT)
                put("hardware", Build.HARDWARE)
                put("board", Build.BOARD)
                put("androidRelease", Build.VERSION.RELEASE)
                put("sdkInt", Build.VERSION.SDK_INT)
                put("fingerprint", Build.FINGERPRINT)
            })
            put("selectedLaserApp", selectedCandidate?.detailJson ?: JSONObject.NULL)
            put("extractedApk", lastExtractedApk?.let {
                JSONObject().apply {
                    put("packageName", it.packageName)
                    put("downloadLocation", it.downloadLocation)
                    put("sizeBytes", it.sizeBytes)
                }
            } ?: JSONObject.NULL)
            put("laserAppCandidates", candArr)
            put("devNodes", devProbeJson)
            put("imuNative3s", imuResultJson ?: JSONObject.NULL)
            put("accessibilityAndKeys", ProbeStore.toJson())
        }
        return root.toString(2)
    }

    private fun doCopyJson() {
        val json = buildFullReportJson()
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("tank-native-probe", json))
        toast("Da copy JSON (${json.length} ky tu)")
        refreshDynamicViews()
    }

    private fun doSaveJson() {
        try {
            val json = buildFullReportJson()
            val name = "tank-native-probe-${SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())}.json"
            val (_, loc) = LaserAppScanner.saveTextToDownloads(this, name, json)
            toast("Da luu -> $loc")
        } catch (e: Exception) {
            toast("Loi luu JSON: ${e.message}")
        }
    }

    private fun doShareJson() {
        try {
            val json = buildFullReportJson()
            val name = "tank-native-probe.json"
            val (file, _) = LaserAppScanner.saveTextToDownloads(this, name, json)
            shareFile(file, "application/json", "Chia se bao cao TankProbe JSON")
        } catch (e: Exception) {
            toast("Loi chia se JSON: ${e.message}")
        }
    }

    private fun shareFile(file: File, mime: String, chooserTitle: String) {
        val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(intent, chooserTitle))
    }

    private fun refreshAllViews() {
        val sel = selectedCandidate
        val sb = StringBuilder()
        if (sel != null) {
            val sizeMb = String.format(Locale.US, "%.2f MB", sel.apkSizeBytes / (1024.0 * 1024.0))
            val libs = sel.detailJson.optJSONArray("nativeLibs")?.length() ?: 0
            val acts = sel.detailJson.optJSONArray("activities")?.length() ?: 0
            val svcs = sel.detailJson.optJSONArray("services")?.length() ?: 0
            sb.appendLine("Dang chon: ${sel.label}")
            sb.appendLine("Package: ${sel.packageName}")
            sb.appendLine("Version: ${sel.versionName} | System: ${sel.isSystemApp} | Size: $sizeMb")
            sb.appendLine("Components: $acts activities, $svcs services, $libs .so libs")
            lastExtractedApk?.let {
                sb.appendLine("APK da trich: ${it.downloadLocation}")
            }
        } else {
            sb.appendLine("Chua tu dong khop app do laser. Bam 'Chon app khac' de chon thu cong.")
        }
        sb.appendLine("Ung vien tim thay: ${candidates.size} | SELinux: ${devProbeJson.optString("selinux", "?")}")
        tvCandidateInfo.text = sb.toString().trim()
        refreshDynamicViews()
    }

    private fun refreshDynamicViews() {
        val accState = if (ProbeStore.serviceConnected) "DA BAT" else "CHUA BAT"
        tvStatusHeader.text = "${Build.MANUFACTURER} ${Build.MODEL} | Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}) | Accessibility: $accState"
        tvDirectLaserLog.text = directLaserTester.summaryText()

        val uiSb = StringBuilder()
        uiSb.appendLine("AccessibilityService: $accState | Target: ${ProbeStore.targetPackage ?: "Tat ca"}")
        uiSb.appendLine("Man hinh UI da chup: ${ProbeStore.uiSnapshots.size}")
        uiSb.appendLine("Nut da bam trong app do: ${ProbeStore.clickedNodes.size}")
        uiSb.appendLine("So do (0.000) da bat: ${ProbeStore.numericReadings.size}")
        ProbeStore.numericReadings.lastOrNull()?.let { last ->
            uiSb.appendLine("So moi nhat: '${last.optString("text")}' (id=${last.optString("id")})")
        }
        tvUiStats.text = uiSb.toString().trim()

        val keySb = StringBuilder()
        keySb.appendLine("KeyEvent da bat: ${ProbeStore.keyEvents.size} | Broadcast OEM: ${ProbeStore.broadcastEvents.size}")
        ProbeStore.keyEvents.takeLast(5).forEach { k ->
            keySb.appendLine("  [${k.optString("source")}] ${k.optString("action")} code=${k.optInt("keyCode")} (${k.optString("keyName")}) scan=${k.optInt("scanCode")}")
        }
        imuResultJson?.let { imu ->
            keySb.appendLine("IMU 3s: accel=${imu.optDouble("accelHz")}Hz, gyro=${imu.optDouble("gyroHz")}Hz, rot=${imu.optDouble("rotHz")}Hz")
            val orient = imu.optJSONObject("orientationDeg")
            val pitch = orient?.optJSONObject("pitch")
            val roll = orient?.optJSONObject("roll")
            keySb.appendLine("  pitch=${pitch?.opt("mean")} (std=${pitch?.opt("std")}), roll=${roll?.opt("mean")} (std=${roll?.opt("std")})")
        } ?: keySb.appendLine("IMU 3s: chua do")
        tvKeyImuLog.text = keySb.toString().trim()

        tvExportInfo.text = "San sang xuat JSON gom thong tin app đo, /dev, cay UI ke thua, so do live, nut cung va IMU."
    }

    private fun makeCard(heading: String): LinearLayout {
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val bg = GradientDrawable().apply {
                setColor(Color.parseColor("#131C28"))
                cornerRadius = dp(12).toFloat()
                setStroke(dp(1), Color.parseColor("#243244"))
            }
            background = bg
            val pad = dp(12)
            setPadding(pad, pad, pad, pad)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                bottomMargin = dp(12)
            }
            addView(TextView(this@MainActivity).apply {
                text = heading
                textSize = 15.5f
                setTypeface(null, Typeface.BOLD)
                setTextColor(Color.parseColor("#E2E8F0"))
                setPadding(0, 0, 0, dp(8))
            })
        }
    }

    private fun makeMonoText(): TextView {
        return TextView(this).apply {
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#CBD5E1"))
            val bg = GradientDrawable().apply {
                setColor(Color.parseColor("#0A0F16"))
                cornerRadius = dp(8).toFloat()
                setStroke(dp(1), Color.parseColor("#1E293B"))
            }
            background = bg
            val pad = dp(10)
            setPadding(pad, pad, pad, pad)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                bottomMargin = dp(8)
            }
        }
    }

    private fun makeBtnRow(): LinearLayout {
        return LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                bottomMargin = dp(6)
            }
        }
    }

    private fun makeButton(label: String, hexColor: String, onClick: () -> Unit): Button {
        return Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 13f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            val bg = GradientDrawable().apply {
                setColor(Color.parseColor(hexColor))
                cornerRadius = dp(8).toFloat()
            }
            background = bg
            setPadding(dp(10), dp(10), dp(10), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                0,
                LinearLayout.LayoutParams.WRAP_CONTENT,
                1f
            ).apply {
                marginEnd = dp(6)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }
}
