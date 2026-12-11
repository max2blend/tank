package com.max2blend.tankprobe

import android.accessibilityservice.AccessibilityService
import android.graphics.Rect
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

class TankProbeAccessibilityService : AccessibilityService() {

    private val numericRegex = Regex("""\d+[.,]\d{2,4}""")
    private val ignoredPackages = setOf(
        "com.max2blend.tankprobe",
        "com.android.systemui",
        "com.android.launcher3",
        "com.google.android.apps.nexuslauncher"
    )

    override fun onServiceConnected() {
        super.onServiceConnected()
        ProbeStore.serviceConnected = true
        ProbeStore.notifyUpdated()
    }

    override fun onDestroy() {
        ProbeStore.serviceConnected = false
        ProbeStore.notifyUpdated()
        super.onDestroy()
    }

    override fun onInterrupt() = Unit

    override fun onKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN || event.action == KeyEvent.ACTION_UP) {
            ProbeStore.addKeyEvent(JSONObject().apply {
                put("source", "AccessibilityService")
                put("action", if (event.action == KeyEvent.ACTION_DOWN) "DOWN" else "UP")
                put("keyCode", event.keyCode)
                put("keyName", KeyEvent.keyCodeToString(event.keyCode))
                put("scanCode", event.scanCode)
                put("repeatCount", event.repeatCount)
                put("ts", System.currentTimeMillis())
            })
        }
        return false
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null || !ProbeStore.captureEnabled) return
        val pkg = event.packageName?.toString() ?: return
        if (ignoredPackages.contains(pkg)) return

        val target = ProbeStore.targetPackage
        if (!target.isNullOrEmpty() && pkg != target) return

        if (event.eventType == AccessibilityEvent.TYPE_VIEW_CLICKED) {
            val src = event.source
            val rect = Rect()
            src?.getBoundsInScreen(rect)
            ProbeStore.addClickedNode(JSONObject().apply {
                put("pkg", pkg)
                put("id", src?.viewIdResourceName ?: "")
                put("cls", src?.className?.toString() ?: event.className?.toString() ?: "")
                put("text", src?.text?.toString() ?: event.text?.joinToString(" ") ?: "")
                put("desc", src?.contentDescription?.toString() ?: event.contentDescription?.toString() ?: "")
                put("bounds", "${rect.left},${rect.top},${rect.right},${rect.bottom}")
                put("ts", System.currentTimeMillis())
            })
            src?.recycle()
        }

        val root = rootInActiveWindow ?: return
        try {
            val nodes = JSONArray()
            val sigParts = mutableListOf<String>()
            dumpNode(root, 0, pkg, nodes, sigParts)

            val signature = "$pkg|${event.className ?: ""}|${sigParts.take(25).joinToString("|")}"
            val snapshot = JSONObject().apply {
                put("pkg", pkg)
                put("eventType", AccessibilityEvent.eventTypeToString(event.eventType))
                put("windowClass", event.className?.toString() ?: "")
                put("ts", System.currentTimeMillis())
                put("nodeCount", nodes.length())
                put("nodes", nodes)
            }
            ProbeStore.addUiSnapshot(signature, snapshot)
        } finally {
            root.recycle()
        }
    }

    private fun dumpNode(
        node: AccessibilityNodeInfo,
        depth: Int,
        pkg: String,
        out: JSONArray,
        sigParts: MutableList<String>
    ) {
        if (out.length() >= 140 || depth > 14) return

        val id = node.viewIdResourceName ?: ""
        val cls = node.className?.toString()?.substringAfterLast('.') ?: ""
        val text = node.text?.toString()?.trim() ?: ""
        val desc = node.contentDescription?.toString()?.trim() ?: ""
        val clickable = node.isClickable
        val checkable = node.isCheckable
        val checked = node.isChecked
        val selected = node.isSelected
        val rect = Rect()
        node.getBoundsInScreen(rect)

        val meaningful = id.isNotEmpty() || text.isNotEmpty() || desc.isNotEmpty() || clickable || checkable
        if (meaningful) {
            val item = JSONObject().apply {
                put("d", depth)
                if (id.isNotEmpty()) put("id", id)
                put("cls", cls)
                if (text.isNotEmpty()) put("text", text)
                if (desc.isNotEmpty()) put("desc", desc)
                if (clickable) put("clickable", true)
                if (checkable) put("checkable", true)
                if (checked) put("checked", true)
                if (selected) put("selected", true)
                put("bounds", "${rect.left},${rect.top},${rect.right},${rect.bottom}")
            }
            out.put(item)
            if (id.isNotEmpty() || clickable) {
                sigParts.add("$cls:$id:${if (clickable) "C" else ""}")
            }

            if (text.isNotEmpty() && numericRegex.containsMatchIn(text)) {
                ProbeStore.addNumericReading(JSONObject().apply {
                    put("pkg", pkg)
                    put("id", id)
                    put("cls", cls)
                    put("text", text)
                    put("bounds", "${rect.left},${rect.top},${rect.right},${rect.bottom}")
                    put("ts", System.currentTimeMillis())
                })
            }
        }

        val count = node.childCount
        for (i in 0 until count) {
            val child = node.getChild(i) ?: continue
            try {
                dumpNode(child, depth + 1, pkg, out, sigParts)
            } finally {
                child.recycle()
            }
        }
    }
}
