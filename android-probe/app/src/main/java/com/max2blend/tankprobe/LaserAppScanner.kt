package com.max2blend.tankprobe

import android.content.ContentValues
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.Locale

data class LaserCandidate(
    val packageName: String,
    val label: String,
    val score: Int,
    val isSystemApp: Boolean,
    val versionName: String,
    val sourceDir: String,
    val apkSizeBytes: Long,
    val detailJson: JSONObject
)

data class ExtractedApkResult(
    val packageName: String,
    val cacheFile: File,
    val downloadLocation: String,
    val sizeBytes: Long
)

object LaserAppScanner {
    private val strongKeywords = listOf(
        "laser", "range", "distance", "rangefinder", "khoang", "khoảng", "thước", "thuoc", "测距", "激光"
    )
    private val mediumKeywords = listOf(
        "measure", "ruler", "toolbag", "toolbox", "toolkit", "unihertz", "8849", "tank", "agm", "outdoor"
    )

    private fun getAllPackages(pm: PackageManager): List<PackageInfo> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getInstalledPackages(PackageManager.PackageInfoFlags.of(0L))
        } else {
            @Suppress("DEPRECATION")
            pm.getInstalledPackages(0)
        }
    }

    private fun getDetailedPackage(pm: PackageManager, pkg: String): PackageInfo? {
        val flags = (
            PackageManager.GET_ACTIVITIES or
                PackageManager.GET_SERVICES or
                PackageManager.GET_RECEIVERS or
                PackageManager.GET_PROVIDERS or
                PackageManager.GET_PERMISSIONS
            ).toLong()
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(flags))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(pkg, flags.toInt())
            }
        } catch (_: Exception) {
            null
        }
    }

    fun scanCandidates(context: Context): List<LaserCandidate> {
        val pm = context.packageManager
        val all = getAllPackages(pm)
        val out = mutableListOf<LaserCandidate>()

        for (pi in all) {
            val appInfo = pi.applicationInfo ?: continue
            val pkg = pi.packageName ?: continue
            if (pkg == context.packageName) continue

            val label = try {
                pm.getApplicationLabel(appInfo).toString()
            } catch (_: Exception) {
                pkg
            }

            val haystack = "$pkg $label".lowercase(Locale.ROOT)
            var score = 0
            for (kw in strongKeywords) {
                if (haystack.contains(kw)) score += 10
            }
            for (kw in mediumKeywords) {
                if (haystack.contains(kw)) score += 3
            }

            val isSys = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            if (score > 0 && isSys) score += 2

            if (score > 0) {
                val detailed = getDetailedPackage(pm, pkg) ?: pi
                out.add(buildCandidate(detailed, label, score))
            }
        }

        return out.sortedWith(compareByDescending<LaserCandidate> { it.score }.thenBy { it.label })
    }

    fun inspectSinglePackage(context: Context, packageName: String): LaserCandidate? {
        val pm = context.packageManager
        val detailed = getDetailedPackage(pm, packageName) ?: return null
        val appInfo = detailed.applicationInfo ?: return null
        val label = try {
            pm.getApplicationLabel(appInfo).toString()
        } catch (_: Exception) {
            packageName
        }
        return buildCandidate(detailed, label, 100)
    }

    fun listLaunchableApps(context: Context): List<Pair<String, String>> {
        val pm = context.packageManager
        val all = getAllPackages(pm)
        return all.mapNotNull { pi ->
            val appInfo = pi.applicationInfo ?: return@mapNotNull null
            val pkg = pi.packageName ?: return@mapNotNull null
            if (pm.getLaunchIntentForPackage(pkg) == null) return@mapNotNull null
            val label = try {
                pm.getApplicationLabel(appInfo).toString()
            } catch (_: Exception) {
                pkg
            }
            label to pkg
        }.sortedBy { it.first.lowercase(Locale.ROOT) }
    }

    private fun buildCandidate(pi: PackageInfo, label: String, score: Int): LaserCandidate {
        val appInfo = pi.applicationInfo!!
        val isSys = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
        val src = appInfo.sourceDir ?: ""
        val apkSize = if (src.isNotEmpty()) File(src).length() else 0L
        val vName = pi.versionName ?: ""
        val vCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pi.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            pi.versionCode.toLong()
        }

        val nativeLibs = JSONArray()
        val nativeDir = appInfo.nativeLibraryDir
        if (!nativeDir.isNullOrEmpty()) {
            File(nativeDir).listFiles()?.sortedBy { it.name }?.forEach { f ->
                nativeLibs.put(f.name)
            }
        }

        val activities = JSONArray()
        pi.activities?.forEach { a ->
            activities.put(JSONObject().apply {
                put("name", a.name)
                put("exported", a.exported)
                if (!a.permission.isNullOrEmpty()) put("permission", a.permission)
            })
        }

        val services = JSONArray()
        pi.services?.forEach { s ->
            services.put(JSONObject().apply {
                put("name", s.name)
                put("exported", s.exported)
                if (!s.permission.isNullOrEmpty()) put("permission", s.permission)
            })
        }

        val receivers = JSONArray()
        pi.receivers?.forEach { r ->
            receivers.put(JSONObject().apply {
                put("name", r.name)
                put("exported", r.exported)
                if (!r.permission.isNullOrEmpty()) put("permission", r.permission)
            })
        }

        val providers = JSONArray()
        pi.providers?.forEach { p ->
            providers.put(JSONObject().apply {
                put("name", p.name)
                put("authority", p.authority ?: "")
                put("exported", p.exported)
            })
        }

        val permissions = JSONArray()
        pi.requestedPermissions?.forEach { permissions.put(it) }

        val detail = JSONObject().apply {
            put("packageName", pi.packageName)
            put("label", label)
            put("score", score)
            put("isSystemApp", isSys)
            put("versionName", vName)
            put("versionCode", vCode)
            put("sourceDir", src)
            put("apkSizeBytes", apkSize)
            put("nativeLibraryDir", nativeDir ?: "")
            put("nativeLibs", nativeLibs)
            put("activities", activities)
            put("services", services)
            put("receivers", receivers)
            put("providers", providers)
            put("requestedPermissions", permissions)
        }

        return LaserCandidate(
            packageName = pi.packageName,
            label = label,
            score = score,
            isSystemApp = isSys,
            versionName = vName,
            sourceDir = src,
            apkSizeBytes = apkSize,
            detailJson = detail
        )
    }

    fun extractApk(context: Context, candidate: LaserCandidate): ExtractedApkResult {
        val srcFile = File(candidate.sourceDir)
        require(srcFile.exists() && srcFile.canRead()) {
            "Khong doc duoc file APK goc: ${candidate.sourceDir}"
        }

        val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }
        val safeName = candidate.packageName.replace(Regex("[^a-zA-Z0-9._-]"), "_") + ".apk"
        val cacheFile = File(exportDir, safeName)
        FileInputStream(srcFile).use { input ->
            FileOutputStream(cacheFile).use { output ->
                input.copyTo(output)
            }
        }

        val downloadLocation = saveFileToDownloads(
            context = context,
            fileName = safeName,
            mimeType = "application/vnd.android.package-archive",
            sourceFile = cacheFile
        )

        return ExtractedApkResult(
            packageName = candidate.packageName,
            cacheFile = cacheFile,
            downloadLocation = downloadLocation,
            sizeBytes = cacheFile.length()
        )
    }

    fun saveTextToDownloads(context: Context, fileName: String, text: String): Pair<File, String> {
        val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }
        val cacheFile = File(exportDir, fileName)
        cacheFile.writeText(text, Charsets.UTF_8)
        val downloadLocation = saveFileToDownloads(
            context = context,
            fileName = fileName,
            mimeType = "application/json",
            sourceFile = cacheFile
        )
        return cacheFile to downloadLocation
    }

    private fun saveFileToDownloads(
        context: Context,
        fileName: String,
        mimeType: String,
        sourceFile: File
    ): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/TankProbe")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            if (uri != null) {
                resolver.openOutputStream(uri)?.use { out ->
                    FileInputStream(sourceFile).use { input ->
                        input.copyTo(out)
                    }
                }
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                return "Download/TankProbe/$fileName"
            }
        }

        val fallbackDir = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "TankProbe").apply {
            mkdirs()
        }
        val dest = File(fallbackDir, fileName)
        sourceFile.copyTo(dest, overwrite = true)
        return dest.absolutePath
    }

    fun probeDevNodes(): JSONObject {
        val interestingPrefixes = listOf("tty", "laser", "vl53", "tof", "i2c", "range", "ir", "gpio", "spidev")
        val nodes = JSONArray()
        var listError: String? = null
        try {
            val devDir = File("/dev")
            val files = devDir.listFiles()
            if (files != null) {
                files.filter { f ->
                    val n = f.name.lowercase(Locale.ROOT)
                    interestingPrefixes.any { n.startsWith(it) || n.contains("laser") || n.contains("range") }
                }.sortedBy { it.name }.take(80).forEach { f ->
                    nodes.put(JSONObject().apply {
                        put("path", f.absolutePath)
                        put("canRead", f.canRead())
                        put("canWrite", f.canWrite())
                    })
                }
            } else {
                listError = "/dev listFiles() returned null (SELinux restricted)"
            }
        } catch (e: Exception) {
            listError = e.message ?: e.javaClass.simpleName
        }

        val selinux = try {
            val proc = Runtime.getRuntime().exec(arrayOf("getenforce"))
            proc.inputStream.bufferedReader().readText().trim().ifEmpty { "unknown" }
        } catch (e: Exception) {
            "unavailable (${e.javaClass.simpleName})"
        }

        return JSONObject().apply {
            put("selinux", selinux)
            put("listError", listError ?: JSONObject.NULL)
            put("nodes", nodes)
        }
    }
}
