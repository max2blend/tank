package com.max2blend.tanksurvey

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.sqrt

class ImuSensorManager(
    context: Context,
    private val onImuUpdate: (ImuSnapshot) -> Unit
) : SensorEventListener {

    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val rotSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    private val accelSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)

    private var smoothPitch = 0.0
    private var smoothRoll = 0.0
    private var smoothYaw = 0.0
    private var initialized = false
    private var lastEmitMs = 0L

    private val rotMatrix = FloatArray(9)
    private val orientAngles = FloatArray(3)

    fun start() {
        if (rotSensor != null) {
            sensorManager.registerListener(this, rotSensor, SensorManager.SENSOR_DELAY_GAME)
        } else if (accelSensor != null) {
            sensorManager.registerListener(this, accelSensor, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    fun stop() {
        sensorManager.unregisterListener(this)
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event == null) return
        var pitchDeg = smoothPitch
        var rollDeg = smoothRoll
        var yawDeg = smoothYaw

        if (event.sensor.type == Sensor.TYPE_ROTATION_VECTOR) {
            SensorManager.getRotationMatrixFromVector(rotMatrix, event.values)
            SensorManager.getOrientation(rotMatrix, orientAngles)
            // On 8849 Tank 3, +Y points out the top (laser direction):
            // flat horizontal = pitch ~0 deg, vertical pointing at ceiling = pitch ~90 deg.
            yawDeg = Math.toDegrees(orientAngles[0].toDouble())
            pitchDeg = Math.toDegrees(-orientAngles[1].toDouble())
            rollDeg = Math.toDegrees(orientAngles[2].toDouble())
        } else if (event.sensor.type == Sensor.TYPE_ACCELEROMETER) {
            val ax = event.values[0].toDouble()
            val ay = event.values[1].toDouble()
            val az = event.values[2].toDouble()
            val norm = sqrt(ax * ax + ay * ay + az * az).coerceAtLeast(0.001)
            pitchDeg = Math.toDegrees(asin((ay / norm).coerceIn(-1.0, 1.0)))
            rollDeg = Math.toDegrees(atan2(-ax, az))
        }

        val alpha = 0.22
        if (!initialized) {
            smoothPitch = pitchDeg
            smoothRoll = rollDeg
            smoothYaw = yawDeg
            initialized = true
        } else {
            smoothPitch += alpha * (pitchDeg - smoothPitch)
            smoothRoll += alpha * (rollDeg - smoothRoll)
            smoothYaw += alpha * (yawDeg - smoothYaw)
        }

        val snap = ImuSnapshot(
            pitchDeg = Math.round(smoothPitch * 10.0) / 10.0,
            rollDeg = Math.round(smoothRoll * 10.0) / 10.0,
            yawDeg = Math.round(smoothYaw * 10.0) / 10.0
        )
        LaserBridgeBus.latestImu.set(snap)

        val now = System.currentTimeMillis()
        if (now - lastEmitMs >= 70L) { // ~14 Hz UI throttle
            lastEmitMs = now
            onImuUpdate(snap)
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
}
