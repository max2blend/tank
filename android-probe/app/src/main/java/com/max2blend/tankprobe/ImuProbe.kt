package com.max2blend.tankprobe

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import kotlin.math.pow
import kotlin.math.sqrt

class ImuProbe(context: Context) {
    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val handler = Handler(Looper.getMainLooper())

    fun sample3Seconds(onDone: (JSONObject) -> Unit) {
        val accelSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        val gyroSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
        val rotSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)

        val ax = mutableListOf<Double>()
        val ay = mutableListOf<Double>()
        val az = mutableListOf<Double>()
        val gx = mutableListOf<Double>()
        val gy = mutableListOf<Double>()
        val gz = mutableListOf<Double>()
        val pitchDeg = mutableListOf<Double>()
        val rollDeg = mutableListOf<Double>()
        val azimuthDeg = mutableListOf<Double>()

        val rotMatrix = FloatArray(9)
        val orient = FloatArray(3)
        val startNs = System.nanoTime()

        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
                when (event.sensor.type) {
                    Sensor.TYPE_ACCELEROMETER -> {
                        ax.add(event.values[0].toDouble())
                        ay.add(event.values[1].toDouble())
                        az.add(event.values[2].toDouble())
                    }
                    Sensor.TYPE_GYROSCOPE -> {
                        gx.add(event.values[0].toDouble())
                        gy.add(event.values[1].toDouble())
                        gz.add(event.values[2].toDouble())
                    }
                    Sensor.TYPE_ROTATION_VECTOR -> {
                        SensorManager.getRotationMatrixFromVector(rotMatrix, event.values)
                        SensorManager.getOrientation(rotMatrix, orient)
                        azimuthDeg.add(Math.toDegrees(orient[0].toDouble()))
                        pitchDeg.add(Math.toDegrees(orient[1].toDouble()))
                        rollDeg.add(Math.toDegrees(orient[2].toDouble()))
                    }
                }
            }

            override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
        }

        accelSensor?.let { sensorManager.registerListener(listener, it, SensorManager.SENSOR_DELAY_GAME) }
        gyroSensor?.let { sensorManager.registerListener(listener, it, SensorManager.SENSOR_DELAY_GAME) }
        rotSensor?.let { sensorManager.registerListener(listener, it, SensorManager.SENSOR_DELAY_GAME) }

        handler.postDelayed({
            sensorManager.unregisterListener(listener)
            val elapsedSec = ((System.nanoTime() - startNs) / 1_000_000_000.0).coerceAtLeast(0.1)

            val result = JSONObject().apply {
                put("durationSec", round3(elapsedSec))
                put("accelSamples", ax.size)
                put("accelHz", round2(ax.size / elapsedSec))
                put("gyroSamples", gx.size)
                put("gyroHz", round2(gx.size / elapsedSec))
                put("rotSamples", pitchDeg.size)
                put("rotHz", round2(pitchDeg.size / elapsedSec))
                put("accel", JSONObject().apply {
                    put("ax", stats(ax))
                    put("ay", stats(ay))
                    put("az", stats(az))
                })
                put("gyro", JSONObject().apply {
                    put("gx", stats(gx))
                    put("gy", stats(gy))
                    put("gz", stats(gz))
                })
                put("orientationDeg", JSONObject().apply {
                    put("azimuth", stats(azimuthDeg))
                    put("pitch", stats(pitchDeg))
                    put("roll", stats(rollDeg))
                })
            }
            onDone(result)
        }, 3000L)
    }

    private fun stats(values: List<Double>): JSONObject {
        if (values.isEmpty()) {
            return JSONObject().apply {
                put("mean", JSONObject.NULL)
                put("std", JSONObject.NULL)
            }
        }
        val mean = values.average()
        val variance = values.fold(0.0) { acc, v -> acc + (v - mean).pow(2) } / values.size
        return JSONObject().apply {
            put("mean", round4(mean))
            put("std", round4(sqrt(variance)))
        }
    }

    private fun round2(v: Double) = kotlin.math.round(v * 100.0) / 100.0
    private fun round3(v: Double) = kotlin.math.round(v * 1000.0) / 1000.0
    private fun round4(v: Double) = kotlin.math.round(v * 10000.0) / 10000.0
}
