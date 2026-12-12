package com.max2blend.tanksurvey

import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

data class LaserReadingEvent(
    val distanceMm: Int,
    val rawText: String,
    val pitchDeg: Double,
    val yawDeg: Double,
    val mode: String,
    val timestamp: Long = System.currentTimeMillis()
)

data class ImuSnapshot(
    val pitchDeg: Double = 0.0,
    val rollDeg: Double = 0.0,
    val yawDeg: Double = 0.0
)

object LaserBridgeBus {
    val serviceConnected = AtomicBoolean(false)
    val latestImu = AtomicReference(ImuSnapshot())

    @Volatile
    var onReading: ((LaserReadingEvent) -> Unit)? = null

    @Volatile
    var onStatus: ((String, String) -> Unit)? = null

    @Volatile
    var triggerHandler: ((String) -> Unit)? = null

    fun emitReading(distanceMm: Int, rawText: String, mode: String) {
        val imu = latestImu.get()
        val ev = LaserReadingEvent(
            distanceMm = distanceMm,
            rawText = rawText,
            pitchDeg = imu.pitchDeg,
            yawDeg = imu.yawDeg,
            mode = mode
        )
        onReading?.invoke(ev)
    }

    fun emitStatus(state: String, message: String) {
        onStatus?.invoke(state, message)
    }

    fun requestMeasure(mode: String): Boolean {
        val handler = triggerHandler ?: return false
        handler.invoke(mode)
        return true
    }
}
