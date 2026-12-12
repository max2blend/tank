/* TankSurvey v1.1+ Module: sensor-guard.js
 * Auto-level HUD (28px), magnetic interference detection, auto tilt compensation,
 * 300ms Stability Gate, and sensorMeta builder.
 */
(function (global) {
  'use strict';

  const STABILITY_WINDOW_MS = 300;
  const MAX_BUFFER_MS = 1000;
  const JITTER_DEG_THRESHOLD = 1.5;     // max pitch/roll swing inside 300ms
  const GYRO_RATE_THRESHOLD = 18.0;     // deg/s angular rate threshold
  const MAG_SPIKE_DEG = 18.0;           // sudden yaw jump without matching gyro
  const MAG_HOLD_MS = 5000;

  const state = {
    pitchDeg: 0,
    rollDeg: 0,
    yawDeg: 0,
    gyroRateDps: 0,
    magInterference: false,
    magUntilMs: 0,
    samples: [], // { ts, pitchDeg, rollDeg, yawDeg, gyroRateDps }
    listeners: []
  };

  function round1(v) {
    return Math.round((Number(v) || 0) * 10) / 10;
  }

  function angleDiffDeg(a, b) {
    let d = ((a - b + 540) % 360) - 180;
    if (d < -180) d += 360;
    return d;
  }

  function emit() {
    const snap = getSnapshot();
    for (const fn of state.listeners) {
      try { fn(snap); } catch (_) {}
    }
  }

  function pruneSamples(nowMs) {
    const cutoff = nowMs - MAX_BUFFER_MS;
    while (state.samples.length > 0 && state.samples[0].ts < cutoff) {
      state.samples.shift();
    }
  }

  function pushSample(sample) {
    if (!sample) return;
    const nowMs = typeof sample.ts === 'number' ? sample.ts : Date.now();
    const pitchDeg = typeof sample.pitchDeg === 'number' ? round1(sample.pitchDeg) : state.pitchDeg;
    const rollDeg = typeof sample.rollDeg === 'number' ? round1(sample.rollDeg) : state.rollDeg;
    const yawDeg = typeof sample.yawDeg === 'number' ? round1(sample.yawDeg) : state.yawDeg;
    const gyroRateDps = typeof sample.gyroRateDps === 'number' ? Math.abs(sample.gyroRateDps) : state.gyroRateDps;

    const prev = state.samples.length ? state.samples[state.samples.length - 1] : null;
    if (typeof sample.magInterference === 'boolean') {
      state.magInterference = sample.magInterference;
      state.magUntilMs = sample.magInterference ? nowMs + MAG_HOLD_MS : 0;
    } else if (prev) {
      const dt = Math.max(1, nowMs - prev.ts);
      if (dt <= 300) {
        const dyaw = Math.abs(angleDiffDeg(yawDeg, prev.yawDeg));
        const dpitch = Math.abs(pitchDeg - prev.pitchDeg);
        const droll = Math.abs(rollDeg - prev.rollDeg);
        const expectedYawFromGyro = (gyroRateDps * dt) / 1000;
        // Sudden magnetometer heading jump not backed by gyro rotation or phone tilt
        if (dyaw >= MAG_SPIKE_DEG && expectedYawFromGyro < dyaw * 0.35 && dpitch < 4 && droll < 4) {
          state.magInterference = true;
          state.magUntilMs = nowMs + MAG_HOLD_MS;
        }
      }
    }

    if (state.magInterference && state.magUntilMs > 0 && nowMs > state.magUntilMs) {
      state.magInterference = false;
      state.magUntilMs = 0;
    }

    state.pitchDeg = pitchDeg;
    state.rollDeg = rollDeg;
    state.yawDeg = yawDeg;
    state.gyroRateDps = round1(gyroRateDps);

    state.samples.push({ ts: nowMs, pitchDeg, rollDeg, yawDeg, gyroRateDps: state.gyroRateDps });
    pruneSamples(nowMs);
    emit();
  }

  function pushGyroRate(rateDps, nowMs) {
    const ts = typeof nowMs === 'number' ? nowMs : Date.now();
    state.gyroRateDps = round1(Math.abs(rateDps || 0));
    state.samples.push({
      ts,
      pitchDeg: state.pitchDeg,
      rollDeg: state.rollDeg,
      yawDeg: state.yawDeg,
      gyroRateDps: state.gyroRateDps
    });
    pruneSamples(ts);
  }

  // Level status for Auto-Level HUD dot:
  // green: |P| <= 2 & |R| <= 2
  // red:   |R| > 5 || |P| > 45
  // yellow: otherwise (2-15 deg and up to 45 deg when |R| <= 5)
  function getLevelStatus(pitchDeg, rollDeg) {
    const p = Math.abs(typeof pitchDeg === 'number' ? pitchDeg : state.pitchDeg);
    const r = Math.abs(typeof rollDeg === 'number' ? rollDeg : state.rollDeg);
    if (r > 5 || p > 45) return 'red';
    if (p <= 2 && r <= 2) return 'green';
    return 'yellow';
  }

  // Stability Gate over the 300ms window before & at shot commit
  function checkStability(nowMs) {
    const tNow = typeof nowMs === 'number' ? nowMs : Date.now();
    const winStart = tNow - STABILITY_WINDOW_MS;
    const recent = state.samples.filter((s) => s.ts >= winStart && s.ts <= tNow);
    if (recent.length < 2) {
      return {
        stable: state.gyroRateDps < GYRO_RATE_THRESHOLD,
        jitterDeg: 0,
        maxGyroDps: state.gyroRateDps
      };
    }
    let minP = Infinity, maxP = -Infinity;
    let minR = Infinity, maxR = -Infinity;
    let maxGyro = 0;
    for (const s of recent) {
      if (s.pitchDeg < minP) minP = s.pitchDeg;
      if (s.pitchDeg > maxP) maxP = s.pitchDeg;
      if (s.rollDeg < minR) minR = s.rollDeg;
      if (s.rollDeg > maxR) maxR = s.rollDeg;
      if (s.gyroRateDps > maxGyro) maxGyro = s.gyroRateDps;
    }
    const jitterDeg = round1(Math.max(maxP - minP, maxR - minR));
    const stable = jitterDeg < JITTER_DEG_THRESHOLD && maxGyro < GYRO_RATE_THRESHOLD;
    return { stable, jitterDeg, maxGyroDps: round1(maxGyro) };
  }

  function formatModeTag(activePhase, measureMode) {
    if (measureMode === 'min_scan') return 'MIN-SCAN';
    if (measureMode === 'pythagoras') return 'PYTH';
    if (activePhase === 'ceiling' || measureMode === 'ceiling') return 'V-CEIL';
    return 'H-COMP';
  }

  /**
   * Evaluate a laser/manual shot:
   * - Applies auto tilt compensation based on activePhase ('draw'|'check'|'ceiling')
   * - Runs 300ms Stability Gate
   * - Produces sensorMeta object for attaching to wall / diagonal
   */
  function evaluateShot(rawMm, opts) {
    const o = opts || {};
    const raw = Math.round(Number(rawMm) || 0);
    const activePhase = o.activePhase || 'draw'; // 'draw' | 'check' | 'ceiling'
    const measureMode = o.measureMode || 'single';
    const isManual = Boolean(o.isManual);
    const pitchDeg = round1(typeof o.pitchDeg === 'number' ? o.pitchDeg : state.pitchDeg);
    const rollDeg = round1(typeof o.rollDeg === 'number' ? o.rollDeg : state.rollDeg);
    const nowMs = typeof o.nowMs === 'number' ? o.nowMs : Date.now();
    const magInterference = typeof o.magInterference === 'boolean'
      ? o.magInterference
      : (state.magInterference && (state.magUntilMs === 0 || nowMs <= state.magUntilMs));

    const stability = checkStability(nowMs);
    let correctedMm = raw;
    let mode = 'horiz_comp';

    if (isManual) {
      mode = 'manual';
      correctedMm = raw;
    } else if (measureMode === 'min_scan') {
      mode = 'min_scan';
      correctedMm = raw;
    } else if (measureMode === 'pythagoras') {
      mode = 'pythagoras';
      correctedMm = raw;
    } else if (activePhase === 'ceiling' || measureMode === 'ceiling') {
      mode = 'vert_ceil';
      // Support both conventions: pitch near 90° (vertical) or pitch near 0° (tilt from vertical)
      const absP = Math.abs(pitchDeg);
      const tiltFromVertDeg = absP > 45 ? Math.abs(90 - absP) : absP;
      const cosV = Math.max(0.1, Math.cos((tiltFromVertDeg * Math.PI) / 180));
      correctedMm = Math.round(raw * cosV);
    } else {
      // draw / check -> automatic horizontal projection L_raw * cos(pitch)
      mode = 'horiz_comp';
      const cosH = Math.max(0.1, Math.abs(Math.cos((pitchDeg * Math.PI) / 180)));
      correctedMm = Math.round(raw * cosH);
    }

    let quality = 'ok';
    if (isManual) {
      quality = 'manual';
    } else if (measureMode === 'min_scan') {
      quality = 'ok';
    } else if (Math.abs(rollDeg) > 3 || Math.abs(pitchDeg) > 25 || !stability.stable) {
      quality = 'warn';
    }

    const sensorMeta = {
      raw_mm: raw,
      corrected_mm: correctedMm,
      pitch_deg: pitchDeg,
      roll_deg: rollDeg,
      mode,
      quality,
      magInterference: Boolean(magInterference)
    };

    return {
      correctedMm,
      sensorMeta,
      levelStatus: getLevelStatus(pitchDeg, rollDeg),
      stability
    };
  }

  function getSnapshot(nowMs) {
    const t = typeof nowMs === 'number'
      ? nowMs
      : (state.samples.length ? state.samples[state.samples.length - 1].ts : Date.now());
    const magActive = state.magInterference && (state.magUntilMs === 0 || t <= state.magUntilMs);
    return {
      pitchDeg: state.pitchDeg,
      rollDeg: state.rollDeg,
      yawDeg: state.yawDeg,
      gyroRateDps: state.gyroRateDps,
      levelStatus: getLevelStatus(state.pitchDeg, state.rollDeg),
      magInterference: magActive
    };
  }

  function setMagInterference(flag, durationMs) {
    state.magInterference = Boolean(flag);
    state.magUntilMs = flag ? Date.now() + (durationMs || MAG_HOLD_MS) : 0;
    emit();
  }

  function reset() {
    state.pitchDeg = 0;
    state.rollDeg = 0;
    state.yawDeg = 0;
    state.gyroRateDps = 0;
    state.magInterference = false;
    state.magUntilMs = 0;
    state.samples = [];
  }

  function onUpdate(fn) {
    if (typeof fn === 'function') state.listeners.push(fn);
  }

  function attachBrowserSensors() {
    if (typeof window === 'undefined') return;
    if (global.TankBridge && typeof global.TankBridge.on === 'function') {
      global.TankBridge.on('imu', (st) => {
        pushSample({
          pitchDeg: st.pitchDeg,
          rollDeg: st.rollDeg,
          yawDeg: st.yawDeg,
          gyroRateDps: st.gyroRateDps,
          magInterference: st.magInterference
        });
      });
    }
    if ('DeviceMotionEvent' in window) {
      window.addEventListener('devicemotion', (e) => {
        const rr = e.rotationRate;
        if (rr && (typeof rr.alpha === 'number' || typeof rr.beta === 'number' || typeof rr.gamma === 'number')) {
          const mag = Math.hypot(rr.alpha || 0, rr.beta || 0, rr.gamma || 0);
          pushGyroRate(mag);
        }
      });
    }
  }

  // Render helper for the 28px Top Sensor Strip
  function renderHudStrip(els, bridgeState, activePhase, measureMode) {
    if (!els) return;
    const snap = getSnapshot();
    const isOnline = Boolean(
      bridgeState && ((bridgeState.isNative && bridgeState.a11yConnected) || bridgeState.bleConnected)
    );
    const modeTag = formatModeTag(activePhase, measureMode);

    if (els.bridgeEl) {
      els.bridgeEl.textContent = (isOnline ? '🟢 TANK-LASER' : '🔴 OFFLINE') + ' · ' + modeTag;
      els.bridgeEl.className = 'sg-chip ' + (isOnline ? 'online' : 'offline');
    }
    if (els.levelEl) {
      const pSign = snap.pitchDeg >= 0 ? '+' : '';
      const rSign = snap.rollDeg >= 0 ? '+' : '';
      els.levelEl.innerHTML =
        `<span class="sg-dot ${snap.levelStatus}"></span>` +
        `P: ${pSign}${snap.pitchDeg.toFixed(1)}° | R: ${rSign}${snap.rollDeg.toFixed(1)}°`;
      els.levelEl.className = 'sg-level ' + snap.levelStatus;
    }
    if (els.magEl) {
      els.magEl.classList.toggle('hidden', !snap.magInterference);
    }
  }

  attachBrowserSensors();

  global.TankSensorGuard = {
    state,
    pushSample,
    pushGyroRate,
    getLevelStatus,
    checkStability,
    formatModeTag,
    evaluateShot,
    getSnapshot,
    setMagInterference,
    reset,
    onUpdate,
    renderHudStrip
  };
})(typeof window !== 'undefined' ? window : globalThis);
