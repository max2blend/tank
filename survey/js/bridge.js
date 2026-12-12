/* TankSurvey Hardware Bridge: Native Android (TankSurvey.apk) + BLE GATT fallback + Camera */
(function (global) {
  'use strict';

  const listeners = {
    reading: [],
    imu: [],
    status: [],
    hwKey: []
  };

  const bridgeState = {
    isNative: false,
    a11yConnected: false,
    bleConnected: false,
    bleDeviceName: '',
    pitchDeg: 0,
    rollDeg: 0,
    yawDeg: 0
  };

  function emit(kind, payload) {
    for (const fn of listeners[kind] || []) {
      try { fn(payload); } catch (_) {}
    }
  }

  function detectNative() {
    bridgeState.isNative = Boolean(global.TankNative && typeof global.TankNative.triggerLaser === 'function');
    if (bridgeState.isNative) {
      try {
        bridgeState.a11yConnected = Boolean(global.TankNative.isAccessibilityConnected());
      } catch (_) {}
    }
    return bridgeState.isNative;
  }

  // Public API called by Kotlin WebView evaluateJavascript
  global.TankBridge = {
    state: bridgeState,
    on(kind, fn) {
      if (listeners[kind]) listeners[kind].push(fn);
    },
    onLaserReading(payload) {
      if (!payload || typeof payload.distanceMm !== 'number') return;
      if (navigator.vibrate) navigator.vibrate(40);
      emit('reading', payload);
    },
    onImuUpdate(payload) {
      if (!payload) return;
      if (typeof payload.pitchDeg === 'number') bridgeState.pitchDeg = payload.pitchDeg;
      if (typeof payload.rollDeg === 'number') bridgeState.rollDeg = payload.rollDeg;
      if (typeof payload.yawDeg === 'number') bridgeState.yawDeg = payload.yawDeg;
      emit('imu', bridgeState);
    },
    onLaserStatus(payload) {
      if (payload && typeof payload.a11yConnected === 'boolean') {
        bridgeState.a11yConnected = payload.a11yConnected;
      }
      emit('status', payload || {});
    },
    onHardwareKey(payload) {
      emit('hwKey', payload || {});
    },
    triggerLaser(aguiMode) {
      detectNative();
      if (bridgeState.isNative) {
        try {
          global.TankNative.triggerLaser(aguiMode || 'distance');
          return { started: true, via: 'native' };
        } catch (err) {
          return { started: false, via: 'native', error: String(err) };
        }
      }
      return { started: false, via: 'web' };
    },
    openAccessibilitySettings() {
      if (global.TankNative && typeof global.TankNative.openAccessibilitySettings === 'function') {
        global.TankNative.openAccessibilitySettings();
      }
    },
    setPanLockNative(locked) {
      if (global.TankNative && typeof global.TankNative.setPanLocked === 'function') {
        try { global.TankNative.setPanLocked(Boolean(locked)); } catch (_) {}
      }
    },
    // Optional Web Bluetooth fallback (Leica DISTO / Bosch GLM / Generic UART)
    async connectBle() {
      if (!navigator.bluetooth) {
        throw new Error('Trình duyệt không hỗ trợ Web Bluetooth');
      }
      const LEICA_SVC = '3ab10100-f831-4395-b29d-570977d5bf94';
      const LEICA_DIST = '3ab10101-f831-4395-b29d-570977d5bf94';
      const UART_SVC = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [LEICA_SVC, UART_SVC, 0xffe0, 0xfff0, 0xffb0]
      });
      const server = await device.gatt.connect();
      bridgeState.bleConnected = true;
      bridgeState.bleDeviceName = device.name || 'Thước BLE';
      emit('status', { state: 'ble_connected', message: 'Đã nối BLE: ' + bridgeState.bleDeviceName });

      device.addEventListener('gattserverdisconnected', () => {
        bridgeState.bleConnected = false;
        emit('status', { state: 'ble_disconnected', message: 'Mất kết nối BLE' });
      });

      // Try Leica DISTO first
      try {
        const svc = await server.getPrimaryService(LEICA_SVC);
        const ch = await svc.getCharacteristic(LEICA_DIST);
        await ch.startNotifications();
        ch.addEventListener('characteristicvaluechanged', (ev) => {
          const dv = ev.target.value;
          if (dv && dv.byteLength >= 4) {
            const meters = dv.getFloat32(0, true);
            if (meters > 0.01 && meters < 200) {
              global.TankBridge.onLaserReading({
                distanceMm: Math.round(meters * 1000),
                rawDistanceMm: Math.round(meters * 1000),
                pitchDeg: bridgeState.pitchDeg,
                yawDeg: bridgeState.yawDeg,
                source: 'ble_leica',
                timestamp: Date.now()
              });
            }
          }
        });
        return bridgeState.bleDeviceName;
      } catch (_) {}

      // Generic ASCII BLE-UART fallback
      for (const svcId of [UART_SVC, 0xffe0, 0xfff0, 0xffb0]) {
        try {
          const svc = await server.getPrimaryService(svcId);
          const chars = await svc.getCharacteristics();
          for (const ch of chars) {
            if (ch.properties.notify || ch.properties.indicate) {
              await ch.startNotifications();
              ch.addEventListener('characteristicvaluechanged', (ev) => {
                const text = new TextDecoder().decode(ev.target.value);
                const m = text.match(/(\d+[.,]\d{2,4})/);
                if (m) {
                  const meters = parseFloat(m[1].replace(',', '.'));
                  if (meters > 0.01 && meters < 200) {
                    global.TankBridge.onLaserReading({
                      distanceMm: Math.round(meters * 1000),
                      rawDistanceMm: Math.round(meters * 1000),
                      pitchDeg: bridgeState.pitchDeg,
                      yawDeg: bridgeState.yawDeg,
                      source: 'ble_uart',
                      timestamp: Date.now()
                    });
                  }
                }
              });
            }
          }
          return bridgeState.bleDeviceName;
        } catch (_) {}
      }
      return bridgeState.bleDeviceName;
    }
  };

  // Web DeviceOrientation fallback when running in Chrome (not Native APK)
  if (typeof window !== 'undefined' && 'DeviceOrientationEvent' in window) {
    window.addEventListener('deviceorientation', (e) => {
      if (bridgeState.isNative) return;
      if (typeof e.beta === 'number') {
        bridgeState.pitchDeg = +(e.beta).toFixed(1);
        bridgeState.rollDeg = +(e.gamma || 0).toFixed(1);
        bridgeState.yawDeg = +(e.alpha || 0).toFixed(1);
        emit('imu', bridgeState);
      }
    });
  }

  detectNative();
})(window);
