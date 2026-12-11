package com.max2blend.tankprobe

import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

object ProbeStore {
    @Volatile
    var serviceConnected: Boolean = false

    @Volatile
    var captureEnabled: Boolean = true

    @Volatile
    var targetPackage: String? = null

    val uiSnapshots = CopyOnWriteArrayList<JSONObject>()
    val numericReadings = CopyOnWriteArrayList<JSONObject>()
    val clickedNodes = CopyOnWriteArrayList<JSONObject>()
    val keyEvents = CopyOnWriteArrayList<JSONObject>()
    val broadcastEvents = CopyOnWriteArrayList<JSONObject>()

    private val seenSignatures = HashSet<String>()
    private val lock = Any()

    @Volatile
    var onUpdateListener: (() -> Unit)? = null

    fun notifyUpdated() {
        onUpdateListener?.invoke()
    }

    fun addUiSnapshot(signature: String, snapshot: JSONObject) {
        synchronized(lock) {
            if (seenSignatures.contains(signature)) return
            if (uiSnapshots.size >= 15) return
            seenSignatures.add(signature)
            uiSnapshots.add(snapshot)
        }
        notifyUpdated()
    }

    fun addNumericReading(entry: JSONObject) {
        synchronized(lock) {
            if (numericReadings.size >= 40) {
                numericReadings.removeAt(0)
            }
            val last = numericReadings.lastOrNull()
            if (last != null &&
                last.optString("id") == entry.optString("id") &&
                last.optString("text") == entry.optString("text")
            ) {
                return
            }
            numericReadings.add(entry)
        }
        notifyUpdated()
    }

    fun addClickedNode(entry: JSONObject) {
        synchronized(lock) {
            if (clickedNodes.size >= 30) {
                clickedNodes.removeAt(0)
            }
            clickedNodes.add(entry)
        }
        notifyUpdated()
    }

    fun addKeyEvent(entry: JSONObject) {
        synchronized(lock) {
            if (keyEvents.size >= 60) {
                keyEvents.removeAt(0)
            }
            keyEvents.add(entry)
        }
        notifyUpdated()
    }

    fun addBroadcastEvent(entry: JSONObject) {
        synchronized(lock) {
            if (broadcastEvents.size >= 30) {
                broadcastEvents.removeAt(0)
            }
            broadcastEvents.add(entry)
        }
        notifyUpdated()
    }

    fun clearUiCapture() {
        synchronized(lock) {
            seenSignatures.clear()
            uiSnapshots.clear()
            numericReadings.clear()
            clickedNodes.clear()
        }
        notifyUpdated()
    }

    fun clearKeys() {
        synchronized(lock) {
            keyEvents.clear()
            broadcastEvents.clear()
        }
        notifyUpdated()
    }

    fun toJson(): JSONObject {
        return JSONObject().apply {
            put("serviceConnected", serviceConnected)
            put("captureEnabled", captureEnabled)
            put("targetPackage", targetPackage ?: JSONObject.NULL)
            put("uiSnapshots", JSONArray(uiSnapshots.toList()))
            put("numericReadings", JSONArray(numericReadings.toList()))
            put("clickedNodes", JSONArray(clickedNodes.toList()))
            put("keyEvents", JSONArray(keyEvents.toList()))
            put("broadcastEvents", JSONArray(broadcastEvents.toList()))
        }
    }
}
