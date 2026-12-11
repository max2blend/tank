package com.max2blend.tankprobe

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class DirectLaserTester(private val context: Context) {

    companion object {
        const val CLASS_NAME = "com.agui.server.AServiceManager"
        const val SYS_LASER_MODE = "/sys/bus/platform/drivers/laser_ranging/laser_ranging_mode"
        const val IOCTL_CMD_LASER = 550
        const val SERIAL_OPEN_LIGHT = 0
        const val SERIAL_START_MEASURE = 1
        const val SERIAL_TRIGGER_READ = 2
        const val SERIAL_CLOSE_SLEEP = 5
        const val SERIAL_STOP_MEASURE = 7
        const val BASE_OFFSET_TANK3_MM = 180
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)

    @Volatile
    private var laserPoweredByUs: Boolean = false

    @Volatile
    private var aguiClass: Class<*>? = null

    @Volatile
    private var aguiService: Any? = null

    private var mIoctl: Method? = null
    private var mSendSerial: Method? = null
    private var mReadSerial: Method? = null
    private var mReadSysFile: Method? = null

    @Volatile
    var classFound: Boolean = false
        private set

    @Volatile
    var serviceBound: Boolean = false
        private set

    @Volatile
    var serviceName: String? = null
        private set

    @Volatile
    var lastSysMode: String? = null
        private set

    @Volatile
    var lastError: String? = null
        private set

    @Volatile
    var lastMeasurement: JSONObject? = null
        private set

    private val methodsFound = CopyOnWriteArrayList<String>()
    private val logs = CopyOnWriteArrayList<String>()

    private fun addLog(msg: String) {
        if (logs.size >= 40) {
            logs.removeAt(0)
        }
        logs.add(msg)
    }

    private fun unwrapError(t: Throwable): String {
        val cause = if (t is InvocationTargetException && t.targetException != null) {
            t.targetException
        } else {
            t
        }
        return "${cause.javaClass.simpleName}: ${cause.message ?: "(no message)"}"
    }

    private fun ensureBound(): Boolean {
        if (aguiService != null && mIoctl != null && mSendSerial != null && mReadSerial != null) {
            return true
        }
        methodsFound.clear()
        return try {
            val cls = Class.forName(CLASS_NAME)
            aguiClass = cls
            classFound = true
            serviceName = try {
                context.getSystemServiceName(cls)
            } catch (_: Throwable) {
                null
            }
            val svc = context.getSystemService(cls)
            aguiService = svc
            serviceBound = (svc != null)

            cls.declaredMethods.forEach { m ->
                val sig = "${m.name}(${m.parameterTypes.joinToString(",") { it.simpleName }}):${m.returnType.simpleName}"
                if (m.name.contains("Ioctl", ignoreCase = true) ||
                    m.name.contains("Serial", ignoreCase = true) ||
                    m.name.contains("SysFile", ignoreCase = true) ||
                    m.name.contains("Laser", ignoreCase = true)
                ) {
                    methodsFound.add(sig)
                }
            }

            mIoctl = cls.getMethod(
                "SendMessageToIoctl",
                Int::class.javaPrimitiveType,
                Int::class.javaPrimitiveType,
                Int::class.javaPrimitiveType,
                Int::class.javaPrimitiveType
            )
            mSendSerial = cls.getMethod("sendCommandToSerial", Int::class.javaPrimitiveType)
            mReadSerial = cls.getMethod("readDataFromSerial")
            mReadSysFile = try {
                cls.getMethod("readSysFile", String::class.java)
            } catch (_: Throwable) {
                null
            }

            if (svc == null) {
                lastError = "Class found, nhung getSystemService(AServiceManager) tra ve null (serviceName=$serviceName)"
                addLog("WARN: $lastError")
                false
            } else {
                lastError = null
                addLog("OK: Bound $CLASS_NAME (serviceName=${serviceName ?: "unknown"})")
                true
            }
        } catch (t: Throwable) {
            lastError = unwrapError(t)
            addLog("ERR bind: $lastError")
            false
        }
    }

    private fun readPowerModeSync(): Int? {
        val svc = aguiService ?: return null
        val m = mReadSysFile ?: return null
        return try {
            val raw = m.invoke(svc, SYS_LASER_MODE) as? String
            val cleaned = raw?.replace(Regex("\\s+"), "")
            lastSysMode = cleaned
            addLog("readSysFile(mode) = '${cleaned ?: "null"}'")
            cleaned?.toIntOrNull()
        } catch (t: Throwable) {
            val err = unwrapError(t)
            lastError = err
            addLog("ERR readSysFile: $err")
            null
        }
    }

    private fun ioctlPowerSync(enable: Boolean): Int {
        val svc = aguiService ?: throw IllegalStateException("AServiceManager chua duoc bind")
        val m = mIoctl ?: throw IllegalStateException("Khong co ham SendMessageToIoctl")
        val cmd = if (enable) 1 else 0
        val ret = (m.invoke(svc, IOCTL_CMD_LASER, 0, cmd, 0) as? Int) ?: -1
        addLog("SendMessageToIoctl(550, 0, $cmd, 0) -> $ret")
        return ret
    }

    private fun sendSerialSync(cmd: Int) {
        val svc = aguiService ?: throw IllegalStateException("AServiceManager chua duoc bind")
        val m = mSendSerial ?: throw IllegalStateException("Khong co ham sendCommandToSerial")
        m.invoke(svc, cmd)
        addLog("sendCommandToSerial($cmd) OK")
    }

    private fun readSerialSync(): String? {
        val svc = aguiService ?: throw IllegalStateException("AServiceManager chua duoc bind")
        val m = mReadSerial ?: throw IllegalStateException("Khong co ham readDataFromSerial")
        return m.invoke(svc) as? String
    }

    fun probeService(onDone: (String) -> Unit) {
        if (!busy.compareAndSet(false, true)) {
            onDone("Dang chay lenh khac, vui long doi...")
            return
        }
        executor.execute {
            try {
                addLog("--- Kiem tra AServiceManager ---")
                val ok = ensureBound()
                if (ok) {
                    val mode = readPowerModeSync()
                    onDone("OK! Bound AServiceManager | laser_mode=${mode ?: "?"} | methods=${methodsFound.size}")
                } else {
                    onDone("KHONG GOI DUOC: ${lastError ?: "Unknown"}")
                }
            } finally {
                busy.set(false)
            }
        }
    }

    fun aimLaser(onDone: (String) -> Unit) {
        if (!busy.compareAndSet(false, true)) {
            onDone("Dang chay lenh khac, vui long doi...")
            return
        }
        executor.execute {
            try {
                addLog("--- Bat tia do (Aim) ---")
                if (!ensureBound()) {
                    onDone("Loi bind: ${lastError ?: "Unknown"}")
                    return@execute
                }
                val mode = readPowerModeSync()
                if (mode != 1) {
                    ioctlPowerSync(true)
                    laserPoweredByUs = true
                    Thread.sleep(200)
                }
                sendSerialSync(SERIAL_OPEN_LIGHT)
                laserPoweredByUs = true
                onDone("Da gui lenh bat tia do (ioctl 550->1, serial 0). Kiem tra dinh may!")
            } catch (t: Throwable) {
                lastError = unwrapError(t)
                addLog("ERR aim: $lastError")
                onDone("Loi bat tia do: $lastError")
            } finally {
                busy.set(false)
            }
        }
    }

    fun measureOnce(onProgress: (String) -> Unit, onDone: (String) -> Unit) {
        if (!busy.compareAndSet(false, true)) {
            onDone("Dang chay lenh khac, vui long doi...")
            return
        }
        executor.execute {
            val t0 = System.currentTimeMillis()
            try {
                addLog("--- Ban do 1 phat (0.000m) ---")
                if (!ensureBound()) {
                    onDone("Loi bind: ${lastError ?: "Unknown"}")
                    return@execute
                }
                onProgress("Dang bat nguon & tia do...")
                val mode = readPowerModeSync()
                if (mode != 1) {
                    ioctlPowerSync(true)
                    laserPoweredByUs = true
                    Thread.sleep(200)
                }
                sendSerialSync(SERIAL_OPEN_LIGHT)
                laserPoweredByUs = true
                Thread.sleep(300)

                onProgress("Dang ban tia do...")
                sendSerialSync(SERIAL_START_MEASURE)
                Thread.sleep(500)

                var validDistM: Float? = null
                var lastRaw: String? = null
                var attempts = 0
                for (i in 1..20) {
                    attempts = i
                    sendSerialSync(SERIAL_TRIGGER_READ)
                    Thread.sleep(100)
                    val raw = readSerialSync()
                    lastRaw = raw
                    addLog("poll #$i -> '${raw ?: "null"}'")
                    val v = raw?.trim()?.toFloatOrNull()
                    if (v != null) {
                        if (v == -1000f || v <= -999f) {
                            break
                        }
                        if (v > 0f && v <= 500f) {
                            validDistM = v
                            break
                        }
                    }
                }

                try {
                    sendSerialSync(SERIAL_STOP_MEASURE)
                } catch (_: Throwable) {
                }

                val elapsed = System.currentTimeMillis() - t0
                val resultObj = JSONObject().apply {
                    put("ts", System.currentTimeMillis())
                    put("elapsedMs", elapsed)
                    put("attempts", attempts)
                    put("rawLast", lastRaw ?: JSONObject.NULL)
                    if (validDistM != null) {
                        val mm = Math.round(validDistM * 1000.0)
                        put("success", true)
                        put("distanceMeters", validDistM.toDouble())
                        put("distanceMm", mm)
                        put("distanceFromBottomMm", mm + BASE_OFFSET_TANK3_MM)
                    } else {
                        put("success", false)
                    }
                }
                lastMeasurement = resultObj

                if (validDistM != null) {
                    val mm = Math.round(validDistM * 1000.0)
                    val mStr = String.format(Locale.US, "%.3f", validDistM)
                    onDone("THANH CONG! Do duoc: $mStr m ($mm mm) | +than may: ${mm + BASE_OFFSET_TANK3_MM} mm (${elapsed}ms)")
                } else {
                    onDone("Chua ra so hop le (raw='$lastRaw', $attempts lan, ${elapsed}ms)")
                }
            } catch (t: Throwable) {
                lastError = unwrapError(t)
                addLog("ERR measure: $lastError")
                onDone("Loi ban do: $lastError")
            } finally {
                busy.set(false)
            }
        }
    }

    fun powerOff(onDone: ((String) -> Unit)? = null) {
        if (!busy.compareAndSet(false, true)) {
            onDone?.invoke("Dang chay lenh khac, vui long doi...")
            return
        }
        executor.execute {
            try {
                addLog("--- Tat nguon Laser ---")
                if (!ensureBound()) {
                    onDone?.invoke("Loi bind: ${lastError ?: "Unknown"}")
                    return@execute
                }
                try {
                    sendSerialSync(SERIAL_STOP_MEASURE)
                } catch (_: Throwable) {
                }
                try {
                    sendSerialSync(SERIAL_CLOSE_SLEEP)
                } catch (_: Throwable) {
                }
                ioctlPowerSync(false)
                laserPoweredByUs = false
                readPowerModeSync()
                onDone?.invoke("Da tat nguon Laser (serial 7, 5 + ioctl 550->0)")
            } catch (t: Throwable) {
                lastError = unwrapError(t)
                addLog("ERR powerOff: $lastError")
                onDone?.invoke("Loi tat nguon: $lastError")
            } finally {
                busy.set(false)
            }
        }
    }

    fun safePowerOffIfActive() {
        if (laserPoweredByUs) {
            powerOff(null)
        }
    }

    fun summaryText(): String {
        val sb = StringBuilder()
        sb.appendLine("AServiceManager: classFound=$classFound | serviceBound=$serviceBound | mode=${lastSysMode ?: "?"}")
        lastMeasurement?.let { m ->
            if (m.optBoolean("success", false)) {
                val dist = String.format(Locale.US, "%.3f", m.optDouble("distanceMeters", 0.0))
                sb.appendLine("KQ DO NGAM: $dist m (${m.optLong("distanceMm")} mm) | ${m.optLong("elapsedMs")} ms")
            } else {
                sb.appendLine("KQ DO NGAM: chua co so (raw=${m.optString("rawLast")}, ${m.optInt("attempts")} lan)")
            }
        }
        lastError?.let { sb.appendLine("Loi gan nhat: $it") }
        if (logs.isNotEmpty()) {
            sb.appendLine("Log gan nhat:")
            logs.takeLast(6).forEach { sb.appendLine("  $it") }
        } else {
            sb.appendLine("Bam 'Kiem tra Service' hoac 'Ban do 1 phat' de test Tang 1.")
        }
        return sb.toString().trim()
    }

    fun toJson(): JSONObject {
        return JSONObject().apply {
            put("className", CLASS_NAME)
            put("classFound", classFound)
            put("serviceBound", serviceBound)
            put("serviceName", serviceName ?: JSONObject.NULL)
            put("methodsFound", JSONArray(methodsFound.toList()))
            put("lastSysMode", lastSysMode ?: JSONObject.NULL)
            put("lastError", lastError ?: JSONObject.NULL)
            put("lastMeasurement", lastMeasurement ?: JSONObject.NULL)
            put("logs", JSONArray(logs.toList()))
        }
    }
}
