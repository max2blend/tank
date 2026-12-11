package com.max2blend.tankprobe

import android.content.Context
import android.os.Build
import android.os.IBinder
import org.json.JSONArray
import org.json.JSONObject
import org.lsposed.hiddenapibypass.HiddenApiBypass
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class DirectLaserTester(private val context: Context) {

    companion object {
        const val CLASS_NAME = "com.agui.server.AServiceManager"
        const val SERVICE_KEY = "AService"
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
    var hiddenApiBypassOk: Boolean = false
        private set

    @Volatile
    var hiddenApiBypassError: String? = null
        private set

    @Volatile
    var classFound: Boolean = false
        private set

    @Volatile
    var serviceBound: Boolean = false
        private set

    @Volatile
    var bindStrategy: String? = null
        private set

    @Volatile
    var serviceName: String? = null
        private set

    @Volatile
    var rawBinderFound: Boolean = false
        private set

    @Volatile
    var binderDescriptor: String? = null
        private set

    @Volatile
    var binderPingOk: Boolean = false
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

    private val constructorsFound = CopyOnWriteArrayList<String>()
    private val methodsFound = CopyOnWriteArrayList<String>()
    private val matchingSystemServices = CopyOnWriteArrayList<String>()
    private val logs = CopyOnWriteArrayList<String>()

    private fun addLog(msg: String) {
        if (logs.size >= 60) {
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

    private fun applyHiddenApiBypass() {
        if (hiddenApiBypassOk) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            hiddenApiBypassOk = true
            return
        }
        try {
            val ok = HiddenApiBypass.addHiddenApiExemptions("L")
            hiddenApiBypassOk = ok
            addLog("HiddenApiBypass.addHiddenApiExemptions('L') -> $ok")
        } catch (t: Throwable) {
            hiddenApiBypassError = unwrapError(t)
            addLog("ERR HiddenApiBypass: $hiddenApiBypassError")
        }
    }

    private fun resolveMethodsOn(targetClass: Class<*>): Boolean {
        val allMethods = mutableListOf<Method>()
        try {
            allMethods.addAll(targetClass.declaredMethods)
        } catch (_: Throwable) {
        }
        try {
            allMethods.addAll(targetClass.methods)
        } catch (_: Throwable) {
        }

        fun findMethod(name: String, vararg paramTypes: Class<*>): Method? {
            return try {
                targetClass.getDeclaredMethod(name, *paramTypes).apply { isAccessible = true }
            } catch (_: Throwable) {
                try {
                    targetClass.getMethod(name, *paramTypes).apply { isAccessible = true }
                } catch (_: Throwable) {
                    allMethods.firstOrNull { m ->
                        m.name == name && m.parameterTypes.size == paramTypes.size &&
                            m.parameterTypes.indices.all { idx -> m.parameterTypes[idx] == paramTypes[idx] }
                    }?.apply { isAccessible = true }
                }
            }
        }

        mIoctl = findMethod(
            "SendMessageToIoctl",
            Int::class.javaPrimitiveType!!,
            Int::class.javaPrimitiveType!!,
            Int::class.javaPrimitiveType!!,
            Int::class.javaPrimitiveType!!
        )
        mSendSerial = findMethod("sendCommandToSerial", Int::class.javaPrimitiveType!!)
        mReadSerial = findMethod("readDataFromSerial")
        mReadSysFile = findMethod("readSysFile", String::class.java)

        return mIoctl != null && mSendSerial != null && mReadSerial != null
    }

    private fun inspectServiceManagerBinder(): Pair<Any?, String?> {
        matchingSystemServices.clear()
        return try {
            val smClass = Class.forName("android.os.ServiceManager")
            try {
                val listMethod = smClass.getDeclaredMethod("listServices").apply { isAccessible = true }
                val services = listMethod.invoke(null) as? Array<*>
                if (services != null) {
                    services.mapNotNull { it?.toString() }
                        .filter { name ->
                            name.contains("AService", ignoreCase = true) ||
                                name.contains("agui", ignoreCase = true) ||
                                name.contains("laser", ignoreCase = true) ||
                                name.contains("serial", ignoreCase = true)
                        }
                        .forEach { matchingSystemServices.add(it) }
                    addLog("ServiceManager.listServices total=${services.size}, matched=${matchingSystemServices.size}")
                }
            } catch (t: Throwable) {
                addLog("listServices err: ${unwrapError(t)}")
            }

            val getServiceMethod = smClass.getDeclaredMethod("getService", String::class.java)
                .apply { isAccessible = true }
            val keyToUse = serviceName ?: SERVICE_KEY
            val binder = getServiceMethod.invoke(null, keyToUse) as? IBinder
            if (binder == null) {
                rawBinderFound = false
                binderDescriptor = null
                binderPingOk = false
                addLog("ServiceManager.getService('$keyToUse') -> null")
                return Pair(null, null)
            }

            rawBinderFound = true
            binderDescriptor = try {
                binder.interfaceDescriptor
            } catch (t: Throwable) {
                "ERR: ${unwrapError(t)}"
            }
            binderPingOk = try {
                binder.pingBinder()
            } catch (_: Throwable) {
                false
            }
            addLog("RAW BINDER FOUND! desc=$binderDescriptor ping=$binderPingOk")

            val candidateStubs = mutableListOf<String>()
            binderDescriptor?.takeIf { it.isNotBlank() && !it.startsWith("ERR:") }?.let {
                candidateStubs.add("$it\$Stub")
            }
            candidateStubs.add("com.agui.server.IAService\$Stub")
            candidateStubs.add("com.agui.server.IAServiceManager\$Stub")

            for (stubName in candidateStubs.distinct()) {
                try {
                    val stubCls = Class.forName(stubName)
                    val asInterface = stubCls.getDeclaredMethod("asInterface", IBinder::class.java)
                        .apply { isAccessible = true }
                    val proxy = asInterface.invoke(null, binder)
                    if (proxy != null) {
                        addLog("Stub.asInterface($stubName) -> OK (${proxy.javaClass.name})")
                        return Pair(proxy, "ServiceManager+Stub($stubName)")
                    }
                } catch (t: Throwable) {
                    addLog("Stub $stubName failed: ${unwrapError(t)}")
                }
            }

            Pair(null, null)
        } catch (t: Throwable) {
            addLog("ServiceManager probe err: ${unwrapError(t)}")
            Pair(null, null)
        }
    }

    private fun ensureBound(): Boolean {
        if (aguiService != null && mIoctl != null && mSendSerial != null && mReadSerial != null) {
            return true
        }
        applyHiddenApiBypass()
        methodsFound.clear()
        constructorsFound.clear()

        return try {
            val cls = Class.forName(CLASS_NAME)
            aguiClass = cls
            classFound = true

            serviceName = try {
                context.getSystemServiceName(cls)
            } catch (_: Throwable) {
                SERVICE_KEY
            }

            try {
                cls.declaredConstructors.forEach { c ->
                    val sig = "${c.name}(${c.parameterTypes.joinToString(",") { it.simpleName }})"
                    constructorsFound.add(sig)
                }
            } catch (t: Throwable) {
                addLog("ERR declaredConstructors: ${unwrapError(t)}")
            }

            try {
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
                if (methodsFound.isEmpty()) {
                    cls.declaredMethods.take(25).forEach { m ->
                        val sig = "${m.name}(${m.parameterTypes.joinToString(",") { it.simpleName }}):${m.returnType.simpleName}"
                        methodsFound.add(sig)
                    }
                }
                addLog("AServiceManager declaredMethods=${cls.declaredMethods.size}, logged=${methodsFound.size}")
            } catch (t: Throwable) {
                addLog("ERR declaredMethods: ${unwrapError(t)}")
            }

            // Path A: Context.getSystemService(Class)
            var svc: Any? = try {
                context.getSystemService(cls)
            } catch (t: Throwable) {
                addLog("Path A getSystemService(Class) err: ${unwrapError(t)}")
                null
            }
            if (svc != null) {
                bindStrategy = "Context.getSystemService(Class)"
                addLog("Path A OK: $bindStrategy")
            }

            // Path B: Context.getSystemService("AService")
            if (svc == null) {
                val key = serviceName ?: SERVICE_KEY
                svc = try {
                    context.getSystemService(key)
                } catch (t: Throwable) {
                    addLog("Path B getSystemService('$key') err: ${unwrapError(t)}")
                    null
                }
                if (svc != null) {
                    bindStrategy = "Context.getSystemService('$key')"
                    addLog("Path B OK: $bindStrategy")
                } else {
                    addLog("Path B getSystemService('$key') -> null")
                }
            }

            // Path C: ServiceManager.getService("AService") + AIDL Stub
            if (svc == null) {
                val (proxy, strategy) = inspectServiceManagerBinder()
                if (proxy != null) {
                    // Try wrapping in AServiceManager constructor first if available, else use proxy directly
                    var wrapped: Any? = null
                    for (ctor in cls.declaredConstructors) {
                        try {
                            ctor.isAccessible = true
                            val p = ctor.parameterTypes
                            wrapped = when {
                                p.size == 1 && p[0].isInstance(proxy) -> ctor.newInstance(proxy)
                                p.size == 2 && p[0].isAssignableFrom(Context::class.java) && p[1].isInstance(proxy) ->
                                    ctor.newInstance(context.applicationContext, proxy)
                                p.size == 2 && p[0].isInstance(proxy) && p[1].isAssignableFrom(Context::class.java) ->
                                    ctor.newInstance(proxy, context.applicationContext)
                                else -> null
                            }
                            if (wrapped != null) {
                                bindStrategy = "$strategy -> AServiceManager ctor"
                                addLog("Path C wrapped AServiceManager OK")
                                break
                            }
                        } catch (t: Throwable) {
                            addLog("ctor wrap err: ${unwrapError(t)}")
                        }
                    }
                    if (wrapped != null) {
                        svc = wrapped
                    } else {
                        svc = proxy
                        bindStrategy = strategy
                    }
                }
            }

            aguiService = svc
            serviceBound = (svc != null)

            if (svc == null) {
                resolveMethodsOn(cls)
                lastError = "HiddenApiBypass=$hiddenApiBypassOk, methods=${methodsFound.size}, nhung ca 3 duong bind AService deu null (rawBinderFound=$rawBinderFound)"
                addLog("WARN: $lastError")
                false
            } else {
                val okMethods = resolveMethodsOn(svc.javaClass) || resolveMethodsOn(cls)
                if (!okMethods) {
                    lastError = "Bind OK ($bindStrategy) nhung thieu method laser (ioctl=${mIoctl != null}, send=${mSendSerial != null}, read=${mReadSerial != null})"
                    addLog("WARN: $lastError")
                    false
                } else {
                    lastError = null
                    addLog("READY! Bound via $bindStrategy | methods OK")
                    true
                }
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
                addLog("--- Kiem tra AService (HiddenApiBypass) ---")
                val ok = ensureBound()
                if (ok) {
                    val mode = readPowerModeSync()
                    onDone("OK! Bound ($bindStrategy) | mode=${mode ?: "?"} | methods=${methodsFound.size}")
                } else {
                    onDone("KHONG BIND DUOC: ${lastError ?: "Unknown"}")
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
        sb.appendLine("HiddenAPI=$hiddenApiBypassOk | classFound=$classFound | bound=$serviceBound | rawBinder=$rawBinderFound")
        bindStrategy?.let { sb.appendLine("Duong bind: $it | mode=${lastSysMode ?: "?"}") }
        if (binderDescriptor != null) {
            sb.appendLine("Binder: $binderDescriptor (ping=$binderPingOk)")
        }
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
            logs.takeLast(7).forEach { sb.appendLine("  $it") }
        } else {
            sb.appendLine("Bam 'Kiem tra Service' hoac 'Ban do 1 phat' de test v1.2.")
        }
        return sb.toString().trim()
    }

    fun toJson(): JSONObject {
        return JSONObject().apply {
            put("className", CLASS_NAME)
            put("hiddenApiBypassOk", hiddenApiBypassOk)
            put("hiddenApiBypassError", hiddenApiBypassError ?: JSONObject.NULL)
            put("classFound", classFound)
            put("serviceBound", serviceBound)
            put("bindStrategy", bindStrategy ?: JSONObject.NULL)
            put("serviceName", serviceName ?: JSONObject.NULL)
            put("rawBinderFound", rawBinderFound)
            put("binderDescriptor", binderDescriptor ?: JSONObject.NULL)
            put("binderPingOk", binderPingOk)
            put("matchingSystemServices", JSONArray(matchingSystemServices.toList()))
            put("constructorsFound", JSONArray(constructorsFound.toList()))
            put("methodsFound", JSONArray(methodsFound.toList()))
            put("lastSysMode", lastSysMode ?: JSONObject.NULL)
            put("lastError", lastError ?: JSONObject.NULL)
            put("lastMeasurement", lastMeasurement ?: JSONObject.NULL)
            put("logs", JSONArray(logs.toList()))
        }
    }
}
