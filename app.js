(() => {
  "use strict";

  const report = {
    schema: "tank-web-probe/1.0",
    capturedAt: new Date().toISOString(),
    url: location.href,
    device: {},
    imu: {
      supportedOrientation: "DeviceOrientationEvent" in window,
      supportedMotion: "DeviceMotionEvent" in window,
      permissionState: "unknown",
      samples5s: null,
      liveLast: null
    },
    webgl: {
      supported: false,
      version: null,
      vendor: null,
      renderer: null,
      unmaskedVendor: null,
      unmaskedRenderer: null,
      maxTextureSize: null,
      benchmarks: []
    },
    camera: {
      supported: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
      devices: [],
      activeTrackSettings: null,
      activeTrackCapabilities: null,
      snapTest: null,
      error: null
    },
    input: {
      panLocked: false,
      touchSummary: {
        gestures: 0,
        maxSimultaneousPointers: 0,
        leftEdgeSwipesCompleted: 0,
        interruptedByVisibilityOrBlur: 0,
        lastGesture: null
      },
      hardwareKeys: []
    }
  };

  const $ = (id) => document.getElementById(id);
  let toastTimer = null;

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function setBadge(id, text, cls) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = "badge" + (cls ? " " + cls : "");
  }

  function renderKvGrid(containerId, items) {
    const el = $(containerId);
    if (!el) return;
    el.innerHTML = "";
    for (const [k, v] of items) {
      const box = document.createElement("div");
      box.className = "kv";
      const ke = document.createElement("div");
      ke.className = "k";
      ke.textContent = k;
      const ve = document.createElement("div");
      ve.className = "v";
      ve.textContent = v === undefined || v === null || v === "" ? "--" : String(v);
      box.appendChild(ke);
      box.appendChild(ve);
      el.appendChild(box);
    }
  }

  function round(n, digits = 3) {
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
    const p = 10 ** digits;
    return Math.round(n * p) / p;
  }

  function statsOf(arr) {
    const clean = arr.filter((v) => typeof v === "number" && Number.isFinite(v));
    if (!clean.length) return null;
    const n = clean.length;
    let sum = 0;
    let min = clean[0];
    let max = clean[0];
    for (const x of clean) {
      sum += x;
      if (x < min) min = x;
      if (x > max) max = x;
    }
    const mean = sum / n;
    let varSum = 0;
    for (const x of clean) {
      const d = x - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / n);
    return {
      n,
      mean: round(mean, 4),
      std: round(std, 4),
      min: round(min, 4),
      max: round(max, 4),
      range: round(max - min, 4)
    };
  }

  function updateExportView() {
    report.capturedAt = new Date().toISOString();
    const checks = [
      ["Device", !!report.device.userAgent],
      ["IMU 5s", !!report.imu.samples5s],
      ["WebGL", report.webgl.benchmarks.length > 0],
      ["Camera", report.camera.devices.length > 0 || !!report.camera.activeTrackSettings],
      ["Touch/Keys", report.input.touchSummary.gestures > 0 || report.input.hardwareKeys.length > 0]
    ];
    const cl = $("exportChecklist");
    cl.innerHTML = "";
    for (const [label, done] of checks) {
      const span = document.createElement("span");
      span.className = "badge " + (done ? "ok" : "warn");
      span.textContent = (done ? "[OK] " : "[Chua] ") + label;
      cl.appendChild(span);
    }
    $("jsonPreview").textContent = JSON.stringify(report, null, 2);
  }

  // ==================== 1. DEVICE & SCREEN ====================
  async function collectDevice() {
    const safeStyle = getComputedStyle($("safeProbe"));
    const safeInsets = {
      top: safeStyle.paddingTop,
      right: safeStyle.paddingRight,
      bottom: safeStyle.paddingBottom,
      left: safeStyle.paddingLeft
    };

    let uaHigh = null;
    if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
      try {
        uaHigh = await navigator.userAgentData.getHighEntropyValues([
          "model",
          "platform",
          "platformVersion",
          "architecture",
          "bitness",
          "fullVersionList"
        ]);
      } catch (e) {
        uaHigh = { error: e.message };
      }
    }

    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const vv = window.visualViewport;
    const standalone = window.matchMedia("(display-mode: standalone)").matches || !!navigator.standalone;

    report.device = {
      isSecureContext: window.isSecureContext,
      userAgent: navigator.userAgent,
      uaData: uaHigh,
      language: navigator.language,
      screen: {
        width: screen.width,
        height: screen.height,
        availWidth: screen.availWidth,
        availHeight: screen.availHeight,
        colorDepth: screen.colorDepth,
        orientation: screen.orientation ? `${screen.orientation.type} (${screen.orientation.angle}deg)` : null
      },
      viewport: {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
        visualWidth: vv ? round(vv.width, 1) : null,
        visualHeight: vv ? round(vv.height, 1) : null,
        visualScale: vv ? round(vv.scale, 3) : null
      },
      safeInsets,
      hardware: {
        cores: navigator.hardwareConcurrency || null,
        memoryGB: navigator.deviceMemory || null,
        maxTouchPoints: navigator.maxTouchPoints || 0
      },
      capabilities: {
        standalonePWA: standalone,
        webBluetooth: "bluetooth" in navigator,
        vibrate: typeof navigator.vibrate === "function",
        wakeLock: "wakeLock" in navigator,
        webShare: typeof navigator.share === "function",
        clipboard: !!(navigator.clipboard && navigator.clipboard.writeText),
        fullscreen: !!document.documentElement.requestFullscreen
      },
      connection: conn ? { effectiveType: conn.effectiveType, downlink: conn.downlink, rtt: conn.rtt } : null
    };

    setBadge(
      "pillHttps",
      window.isSecureContext ? "HTTPS: OK" : "HTTPS: Khong (IMU/Cam bi chan)",
      window.isSecureContext ? "ok" : "err"
    );

    const modelText = (uaHigh && uaHigh.model) ? `${uaHigh.model} (${uaHigh.platform} ${uaHigh.platformVersion || ""})` : "Xem UserAgent";
    renderKvGrid("deviceGrid", [
      ["Model / OS", modelText],
      ["Man hinh (CSS / DPR)", `${window.innerWidth}x${window.innerHeight} @ ${window.devicePixelRatio}x`],
      ["Screen goc", `${screen.width}x${screen.height} (${report.device.screen.orientation || "?"})`],
      ["Safe-area (T/R/B/L)", `${safeInsets.top} / ${safeInsets.right} / ${safeInsets.bottom} / ${safeInsets.left}`],
      ["CPU / RAM / Touch", `${navigator.hardwareConcurrency || "?"} core | ${navigator.deviceMemory || "?"} GB | ${navigator.maxTouchPoints} diem`],
      ["BLE / Rung / Share", `${report.device.capabilities.webBluetooth ? "Co" : "Khong"} / ${report.device.capabilities.vibrate ? "Co" : "Khong"} / ${report.device.capabilities.webShare ? "Co" : "Khong"}`],
      ["Che do PWA", standalone ? "Standalone (da cai)" : "Trinh duyet thuong"],
      ["User-Agent", navigator.userAgent]
    ]);
    updateExportView();
  }

  $("btnRefreshDevice").addEventListener("click", () => {
    collectDevice();
    showToast("Da cap nhat thong so thiet bi");
  });

  $("btnVibrate").addEventListener("click", () => {
    if (typeof navigator.vibrate === "function") {
      const ok = navigator.vibrate(30);
      showToast(ok ? "Da rung 30ms" : "Trinh duyet tu choi rung");
    } else {
      showToast("Khong ho tro navigator.vibrate");
    }
  });

  $("btnFullscreen").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        showToast("Da bat Fullscreen");
      } else {
        await document.exitFullscreen();
        showToast("Da thoat Fullscreen");
      }
      setTimeout(collectDevice, 250);
    } catch (e) {
      showToast("Fullscreen loi: " + e.message);
    }
  });

  // ==================== 2. IMU PROBE ====================
  let imuActive = false;
  let sampling = false;
  let sampleStartTs = 0;
  let sampleTimer = null;
  let sampleBuf = null;
  const imuLive = {
    orientCount: 0,
    motionCount: 0,
    alpha: null,
    beta: null,
    gamma: null,
    absolute: null,
    ax: null,
    ay: null,
    az: null,
    gx: null,
    gy: null,
    gz: null,
    interval: null
  };

  function onDeviceOrientation(ev) {
    imuLive.orientCount++;
    imuLive.alpha = ev.alpha;
    imuLive.beta = ev.beta;
    imuLive.gamma = ev.gamma;
    imuLive.absolute = ev.absolute;
    if (sampling && sampleBuf) {
      sampleBuf.orient.push({
        t: performance.now() - sampleStartTs,
        a: ev.alpha,
        b: ev.beta,
        g: ev.gamma
      });
    }
    renderImuLive();
  }

  function onDeviceMotion(ev) {
    imuLive.motionCount++;
    const ag = ev.accelerationIncludingGravity || {};
    const rr = ev.rotationRate || {};
    imuLive.ax = ag.x;
    imuLive.ay = ag.y;
    imuLive.az = ag.z;
    imuLive.gx = rr.alpha;
    imuLive.gy = rr.beta;
    imuLive.gz = rr.gamma;
    imuLive.interval = ev.interval;
    if (sampling && sampleBuf) {
      sampleBuf.motion.push({
        t: performance.now() - sampleStartTs,
        ax: ag.x,
        ay: ag.y,
        az: ag.z,
        gx: rr.alpha,
        gy: rr.beta,
        gz: rr.gamma
      });
    }
  }

  let lastImuPaint = 0;
  function renderImuLive() {
    const now = performance.now();
    if (now - lastImuPaint < 80) return;
    lastImuPaint = now;

    renderKvGrid("imuLiveGrid", [
      ["Orientation (alpha/beta/gamma)", `${round(imuLive.alpha, 1)} / ${round(imuLive.beta, 1)} / ${round(imuLive.gamma, 1)}`],
      ["Accel+G (X/Y/Z m/s2)", `${round(imuLive.ax, 2)} / ${round(imuLive.ay, 2)} / ${round(imuLive.az, 2)}`],
      ["Gyro (a/b/g deg/s)", `${round(imuLive.gx, 2)} / ${round(imuLive.gy, 2)} / ${round(imuLive.gz, 2)}`],
      ["Su kien / Interval", `O:${imuLive.orientCount} M:${imuLive.motionCount} (${round(imuLive.interval, 1)}ms)`]
    ]);

    const beta = typeof imuLive.beta === "number" ? imuLive.beta : 0;
    const clamped = Math.max(-45, Math.min(45, beta - 90));
    const pct = 50 + (clamped / 45) * 46;
    $("tiltDot").style.left = `${pct}%`;

    const pitchFromHoriz = typeof imuLive.beta === "number" ? imuLive.beta - 90 : null;
    const cosVal = pitchFromHoriz !== null ? Math.cos((pitchFromHoriz * Math.PI) / 180) : null;
    $("imuHorizonInfo").textContent =
      `Goc nghieng (beta): ${round(imuLive.beta, 2)} deg | Pitch uoc tinh: ${round(pitchFromHoriz, 2)} deg | cos(pitch): ${round(cosVal, 4)}`;

    report.imu.liveLast = {
      alpha: round(imuLive.alpha, 3),
      beta: round(imuLive.beta, 3),
      gamma: round(imuLive.gamma, 3),
      absolute: imuLive.absolute,
      ax: round(imuLive.ax, 3),
      ay: round(imuLive.ay, 3),
      az: round(imuLive.az, 3)
    };
  }

  async function startImu() {
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
        const p = await DeviceOrientationEvent.requestPermission();
        report.imu.permissionState = p;
        if (p !== "granted") {
          showToast("Khong duoc cap quyen IMU");
          return;
        }
      } else {
        report.imu.permissionState = "auto-granted-or-android";
      }
      if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") {
        await DeviceMotionEvent.requestPermission();
      }
      window.addEventListener("deviceorientation", onDeviceOrientation);
      window.addEventListener("devicemotion", onDeviceMotion);
      imuActive = true;
      $("btnStartImu").disabled = true;
      $("btnSampleImu").disabled = false;
      $("btnStopImu").disabled = false;
      setBadge("stImu", "Dang doc live", "ok");
      setBadge("pillImu", "IMU: Live", "ok");
      showToast("Da bat cam bien IMU");
    } catch (e) {
      report.imu.permissionState = "error: " + e.message;
      setBadge("stImu", "Loi IMU", "err");
      showToast("Loi bat IMU: " + e.message);
    }
  }

  function stopImu() {
    window.removeEventListener("deviceorientation", onDeviceOrientation);
    window.removeEventListener("devicemotion", onDeviceMotion);
    imuActive = false;
    sampling = false;
    clearInterval(sampleTimer);
    $("btnStartImu").disabled = false;
    $("btnSampleImu").disabled = true;
    $("btnStopImu").disabled = true;
    setBadge("stImu", "Da dung", "");
  }

  function startImu5sSample() {
    if (!imuActive || sampling) return;
    sampling = true;
    sampleStartTs = performance.now();
    sampleBuf = { orient: [], motion: [] };
    $("btnSampleImu").disabled = true;
    $("imuProgress").style.width = "0%";
    $("imuSampleLog").textContent = "Dang ghi mau 5 giay... Hay giu yen 8849 Tank!";
    setBadge("stImu", "Dang ghi 5s...", "warn");

    const DURATION = 5000;
    sampleTimer = setInterval(() => {
      const elapsed = performance.now() - sampleStartTs;
      const pct = Math.min(100, (elapsed / DURATION) * 100);
      $("imuProgress").style.width = `${pct}%`;
      if (elapsed >= DURATION) {
        clearInterval(sampleTimer);
        finishImu5sSample(elapsed);
      }
    }, 80);
  }

  function finishImu5sSample(durationMs) {
    sampling = false;
    $("btnSampleImu").disabled = !imuActive;
    $("imuProgress").style.width = "100%";

    const o = sampleBuf.orient;
    const m = sampleBuf.motion;
    const durSec = durationMs / 1000;

    const axS = statsOf(m.map((x) => x.ax));
    const ayS = statsOf(m.map((x) => x.ay));
    const azS = statsOf(m.map((x) => x.az));

    let dominantAxis = "unknown";
    if (axS && ayS && azS) {
      const pairs = [
        ["X", axS.mean],
        ["Y", ayS.mean],
        ["Z", azS.mean]
      ].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
      dominantAxis = `${pairs[0][1] >= 0 ? "+" : "-"}${pairs[0][0]} (${pairs[0][1]} m/s2)`;
    }

    const summary = {
      posture: $("imuPosture").value,
      durationMs: round(durationMs, 1),
      orientationHz: round(o.length / durSec, 2),
      motionHz: round(m.length / durSec, 2),
      dominantGravityAxis: dominantAxis,
      orientation: {
        alpha: statsOf(o.map((x) => x.a)),
        beta: statsOf(o.map((x) => x.b)),
        gamma: statsOf(o.map((x) => x.g))
      },
      accelIncludingGravity: {
        x: axS,
        y: ayS,
        z: azS
      },
      gyro: {
        alpha: statsOf(m.map((x) => x.gx)),
        beta: statsOf(m.map((x) => x.gy)),
        gamma: statsOf(m.map((x) => x.gz))
      }
    };

    report.imu.samples5s = summary;
    const ok = o.length > 10 || m.length > 10;
    setBadge("stImu", ok ? "Da ghi 5s" : "Khong co du lieu", ok ? "ok" : "err");
    setBadge("pillImu", ok ? `IMU: ${summary.motionHz}Hz` : "IMU: 0Hz", ok ? "ok" : "err");

    $("imuSampleLog").textContent =
      `Tu the: ${summary.posture}\n` +
      `Tan so: Orientation ${summary.orientationHz} Hz (${o.length} mau) | Motion ${summary.motionHz} Hz (${m.length} mau)\n` +
      `Truc trong luc chinh: ${summary.dominantGravityAxis}\n` +
      `Nhieu Beta (std): ${summary.orientation.beta ? summary.orientation.beta.std + " deg" : "--"} | ` +
      `Gamma (std): ${summary.orientation.gamma ? summary.orientation.gamma.std + " deg" : "--"}\n` +
      `Accel mean (X/Y/Z): ${axS ? axS.mean : "--"} / ${ayS ? ayS.mean : "--"} / ${azS ? azS.mean : "--"}`;

    updateExportView();
    showToast("Da ghi xong mau IMU 5 giay");
  }

  $("btnStartImu").addEventListener("click", startImu);
  $("btnStopImu").addEventListener("click", stopImu);
  $("btnSampleImu").addEventListener("click", startImu5sSample);

  // ==================== 3. WEBGL BENCHMARK ====================
  let glCtx = null;
  let glProgram = null;
  let glRunning = false;

  function initWebGLInfo() {
    const canvas = $("glCanvas");
    const gl = canvas.getContext("webgl2", { antialias: true }) || canvas.getContext("webgl", { antialias: true });
    if (!gl) {
      report.webgl.supported = false;
      setBadge("stGl", "Khong ho tro", "err");
      setBadge("pillGl", "WebGL: Loi", "err");
      renderKvGrid("glGrid", [["WebGL", "Khong khoi tao duoc context"]]);
      return null;
    }
    glCtx = gl;
    const isGl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    report.webgl.supported = true;
    report.webgl.version = isGl2 ? "WebGL2" : "WebGL1";
    report.webgl.vendor = gl.getParameter(gl.VENDOR);
    report.webgl.renderer = gl.getParameter(gl.RENDERER);
    report.webgl.unmaskedVendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null;
    report.webgl.unmaskedRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null;
    report.webgl.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);

    setBadge("pillGl", report.webgl.version, "ok");
    renderKvGrid("glGrid", [
      ["Phien ban", report.webgl.version],
      ["GPU Renderer", report.webgl.unmaskedRenderer || report.webgl.renderer],
      ["GPU Vendor", report.webgl.unmaskedVendor || report.webgl.vendor],
      ["Max Texture", `${report.webgl.maxTextureSize} px`]
    ]);

    const vsSrc = `
      attribute vec3 aPos;
      attribute vec3 aCol;
      uniform float uAngle;
      varying vec3 vCol;
      void main() {
        float c = cos(uAngle);
        float s = sin(uAngle);
        vec3 p = vec3(aPos.x * c - aPos.z * s, aPos.y, aPos.x * s + aPos.z * c);
        p.z -= 2.8;
        float invZ = 1.6 / max(0.3, -p.z);
        gl_Position = vec4(p.x * invZ, p.y * invZ * 1.4, (p.z + 2.8) * 0.1, 1.0);
        vCol = aCol;
      }
    `;
    const fsSrc = `
      precision mediump float;
      varying vec3 vCol;
      void main() {
        gl_FragColor = vec4(vCol, 1.0);
      }
    `;
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    glProgram = prog;
    gl.enable(gl.DEPTH_TEST);
    updateExportView();
    return gl;
  }

  function buildTriangleMesh(triCount) {
    const pos = new Float32Array(triCount * 9);
    const col = new Float32Array(triCount * 9);
    for (let i = 0; i < triCount; i++) {
      const a = (i / triCount) * Math.PI * 24;
      const r = 0.25 + ((i * 73) % 100) / 110;
      const cx = Math.cos(a) * r;
      const cy = (((i * 29) % 100) / 50 - 1) * 0.75;
      const cz = Math.sin(a) * r;
      const s = 0.06;
      const base = i * 9;
      pos[base] = cx;
      pos[base + 1] = cy + s;
      pos[base + 2] = cz;
      pos[base + 3] = cx - s;
      pos[base + 4] = cy - s;
      pos[base + 5] = cz + s * 0.5;
      pos[base + 6] = cx + s;
      pos[base + 7] = cy - s;
      pos[base + 8] = cz - s * 0.5;

      const cr = 0.2 + ((i * 17) % 80) / 100;
      const cg = 0.45 + ((i * 31) % 55) / 100;
      const cb = 0.7;
      for (let v = 0; v < 3; v++) {
        col[base + v * 3] = cr;
        col[base + v * 3 + 1] = cg;
        col[base + v * 3 + 2] = cb;
      }
    }
    return { pos, col };
  }

  function runSingleGlStage(triCount, durationMs) {
    return new Promise((resolve) => {
      const gl = glCtx;
      const { pos, col } = buildTriangleMesh(triCount);
      const posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);

      const colBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);

      gl.useProgram(glProgram);
      const aPos = gl.getAttribLocation(glProgram, "aPos");
      const aCol = gl.getAttribLocation(glProgram, "aCol");
      const uAngle = gl.getUniformLocation(glProgram, "uAngle");

      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.enableVertexAttribArray(aCol);
      gl.vertexAttribPointer(aCol, 3, gl.FLOAT, false, 0, 0);

      const frameTimes = [];
      let startTs = performance.now();
      let lastTs = startTs;

      function tick(now) {
        const dt = now - lastTs;
        lastTs = now;
        if (dt > 0 && dt < 500) frameTimes.push(dt);

        gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
        gl.clearColor(0.03, 0.05, 0.08, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1f(uAngle, (now - startTs) * 0.0014);
        gl.drawArrays(gl.TRIANGLES, 0, triCount * 3);

        if (now - startTs < durationMs) {
          requestAnimationFrame(tick);
        } else {
          gl.deleteBuffer(posBuf);
          gl.deleteBuffer(colBuf);
          const sorted = [...frameTimes].sort((a, b) => b - a);
          const avgMs = frameTimes.reduce((a, b) => a + b, 0) / Math.max(1, frameTimes.length);
          const p99Ms = sorted[Math.floor(sorted.length * 0.01)] || avgMs;
          resolve({
            triangles: triCount,
            frames: frameTimes.length,
            avgFps: round(1000 / avgMs, 1),
            onePercentLowFps: round(1000 / p99Ms, 1),
            avgFrameMs: round(avgMs, 2)
          });
        }
      }
      requestAnimationFrame(tick);
    });
  }

  $("btnRunGl").addEventListener("click", async () => {
    if (glRunning || !glCtx) return;
    glRunning = true;
    $("btnRunGl").disabled = true;
    report.webgl.benchmarks = [];
    setBadge("stGl", "Dang chay...", "warn");

    const stages = [1000, 3000, 5000];
    for (const tri of stages) {
      $("btnRunGl").textContent = `Dang do ${tri} tam giac...`;
      const res = await runSingleGlStage(tri, 2500);
      report.webgl.benchmarks.push(res);
    }

    const items = [
      ["Phien ban", report.webgl.version],
      ["GPU Renderer", report.webgl.unmaskedRenderer || report.webgl.renderer]
    ];
    for (const b of report.webgl.benchmarks) {
      items.push([`${b.triangles} tam giac`, `${b.avgFps} FPS (1% low: ${b.onePercentLowFps} FPS)`]);
    }
    renderKvGrid("glGrid", items);
    const last = report.webgl.benchmarks[report.webgl.benchmarks.length - 1];
    setBadge("stGl", `Xong (${last.avgFps} FPS @ 5k)`, "ok");
    setBadge("pillGl", `WebGL: ${last.avgFps} FPS`, "ok");
    $("btnRunGl").textContent = "Chay lai Benchmark 3D";
    $("btnRunGl").disabled = false;
    glRunning = false;
    updateExportView();
    showToast("Da hoan thanh WebGL Benchmark");
  });

  // ==================== 4. CAMERA PROBE ====================
  let camStream = null;

  async function startCamera() {
    if (!report.camera.supported) {
      setBadge("stCam", "Khong ho tro", "err");
      showToast("Trinh duyet khong ho tro getUserMedia");
      return;
    }
    try {
      setBadge("stCam", "Dang mo...", "warn");
      camStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });

      const video = $("camVideo");
      video.srcObject = camStream;
      video.hidden = false;
      $("camPlaceholder").hidden = true;

      const track = camStream.getVideoTracks()[0];
      report.camera.activeTrackSettings = track.getSettings ? track.getSettings() : null;
      report.camera.activeTrackCapabilities = track.getCapabilities ? track.getCapabilities() : null;

      const devs = await navigator.mediaDevices.enumerateDevices();
      report.camera.devices = devs
        .filter((d) => d.kind === "videoinput")
        .map((d, idx) => ({
          index: idx,
          label: d.label || `camera_${idx}`,
          deviceIdPrefix: d.deviceId ? d.deviceId.slice(0, 8) : ""
        }));
      report.camera.error = null;

      $("btnStartCam").disabled = true;
      $("btnSnapCam").disabled = false;
      $("btnStopCam").disabled = false;
      setBadge("stCam", `OK (${report.camera.devices.length} cam)`, "ok");
      setBadge("pillCam", `Cam: ${report.camera.devices.length}`, "ok");

      const s = report.camera.activeTrackSettings || {};
      $("camLog").textContent =
        `Dang mo: ${track.label || "Rear Camera"} (${s.width || "?"}x${s.height || "?"} @ ${round(s.frameRate, 1) || "?"}fps)\n` +
        `Danh sach videoinput (${report.camera.devices.length}):\n` +
        report.camera.devices.map((d) => `- [${d.index}] ${d.label}`).join("\n");

      updateExportView();
    } catch (e) {
      report.camera.error = `${e.name}: ${e.message}`;
      setBadge("stCam", "Loi Camera", "err");
      setBadge("pillCam", "Cam: Loi", "err");
      $("camLog").textContent = `Loi mo camera: ${e.name} - ${e.message}`;
      updateExportView();
    }
  }

  function snapCamera() {
    const video = $("camVideo");
    if (!camStream || !video.videoWidth) return;
    const t0 = performance.now();
    const c = document.createElement("canvas");
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext("2d").drawImage(video, 0, 0);
    const dataUrl = c.toDataURL("image/jpeg", 0.82);
    const latencyMs = round(performance.now() - t0, 1);
    const sizeKB = round((dataUrl.length * 3) / 4 / 1024, 1);
    report.camera.snapTest = {
      width: c.width,
      height: c.height,
      latencyMs,
      jpegSizeKB: sizeKB
    };
    $("camLog").textContent += `\n[Chup thu] ${c.width}x${c.height} | ${sizeKB} KB | ${latencyMs} ms`;
    updateExportView();
    showToast(`Chup thu xong (${latencyMs} ms)`);
  }

  function stopCamera() {
    if (camStream) {
      camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
    }
    $("camVideo").srcObject = null;
    $("camVideo").hidden = true;
    $("camPlaceholder").hidden = false;
    $("btnStartCam").disabled = false;
    $("btnSnapCam").disabled = true;
    $("btnStopCam").disabled = true;
  }

  $("btnStartCam").addEventListener("click", startCamera);
  $("btnSnapCam").addEventListener("click", snapCamera);
  $("btnStopCam").addEventListener("click", stopCamera);

  // ==================== 5. TOUCH, EDGE SWIPE & HARDWARE KEYS ====================
  const activePointers = new Map();
  let panStart = null;
  const inputLines = [];

  function appendInputLog(line) {
    const ts = new Date().toLocaleTimeString("vi-VN", { hour12: false });
    inputLines.unshift(`[${ts}] ${line}`);
    if (inputLines.length > 40) inputLines.length = 40;
    $("inputLog").textContent = inputLines.join("\n");
    setBadge("stInput", `Da ghi (${report.input.hardwareKeys.length} phim / ${report.input.touchSummary.gestures} vuot)`, "ok");
    updateExportView();
  }

  const touchPad = $("touchPad");

  touchPad.addEventListener("pointerdown", (e) => {
    if (report.input.panLocked) e.preventDefault();
    touchPad.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size > report.input.touchSummary.maxSimultaneousPointers) {
      report.input.touchSummary.maxSimultaneousPointers = activePointers.size;
    }
    if (activePointers.size === 1) {
      panStart = {
        x: e.clientX,
        y: e.clientY,
        t: performance.now(),
        fromLeftEdge: e.clientX < 48
      };
    }
    $("touchPadStatus").textContent = `Dang cham ${activePointers.size} ngon (X=${Math.round(e.clientX)}, Y=${Math.round(e.clientY)})`;
  });

  touchPad.addEventListener("pointermove", (e) => {
    if (!activePointers.has(e.pointerId)) return;
    if (report.input.panLocked) e.preventDefault();
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (panStart) {
      const dx = Math.round(e.clientX - panStart.x);
      const dy = Math.round(e.clientY - panStart.y);
      $("touchPadStatus").textContent = `Keo dx=${dx}px, dy=${dy}px (${activePointers.size} ngon)`;
    }
  });

  function endPointer(e, cancelled) {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);
    if (panStart && activePointers.size === 0) {
      const dx = Math.round(e.clientX - panStart.x);
      const dy = Math.round(e.clientY - panStart.y);
      const dt = Math.round(performance.now() - panStart.t);
      report.input.touchSummary.gestures++;
      if (panStart.fromLeftEdge && dx > 50 && !cancelled) {
        report.input.touchSummary.leftEdgeSwipesCompleted++;
      }
      report.input.touchSummary.lastGesture = {
        dx,
        dy,
        dtMs: dt,
        fromLeftEdge: panStart.fromLeftEdge,
        cancelled,
        panLocked: report.input.panLocked
      };
      appendInputLog(
        `TOUCH ${cancelled ? "BI NGAT" : "OK"}: dx=${dx}px dy=${dy}px (${dt}ms) | mepTrai=${panStart.fromLeftEdge} | ghim=${report.input.panLocked}`
      );
      panStart = null;
    }
  }

  touchPad.addEventListener("pointerup", (e) => endPointer(e, false));
  touchPad.addEventListener("pointercancel", (e) => endPointer(e, true));

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && panStart) {
      report.input.touchSummary.interruptedByVisibilityOrBlur++;
      appendInputLog("CANH BAO: Trinh duyet bi an/thoat giua chung khi dang vuot!");
    }
  });

  $("btnLockPad").addEventListener("click", () => {
    report.input.panLocked = !report.input.panLocked;
    touchPad.classList.toggle("locked", report.input.panLocked);
    document.body.style.overscrollBehaviorX = report.input.panLocked ? "none" : "auto";
    $("btnLockPad").textContent = report.input.panLocked
      ? "Tat Ghim man hinh (Dang GHIM)"
      : "Bat Ghim man hinh (Lock Pan)";
    $("btnLockPad").classList.toggle("ok", report.input.panLocked);
    showToast(report.input.panLocked ? "Da bat Ghim man hinh" : "Da tat Ghim man hinh");
    updateExportView();
  });

  $("btnFocusKey").addEventListener("click", () => {
    $("keyTrap").focus();
    showToast("San sang bat phim cung - hay bam 2 nut ben hong");
  });

  $("btnClearInput").addEventListener("click", () => {
    inputLines.length = 0;
    report.input.hardwareKeys = [];
    $("inputLog").textContent = "Da xoa log.";
    updateExportView();
  });

  function onHardwareKey(e) {
    const entry = {
      type: e.type,
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      location: e.location,
      repeat: e.repeat,
      timeStamp: round(e.timeStamp, 1)
    };
    report.input.hardwareKeys.push(entry);
    if (report.input.hardwareKeys.length > 60) {
      report.input.hardwareKeys.shift();
    }
    appendInputLog(`KEY ${e.type}: key="${e.key}" code="${e.code}" keyCode=${e.keyCode}`);
  }

  window.addEventListener("keydown", onHardwareKey);
  window.addEventListener("keyup", onHardwareKey);

  // ==================== 6. EXPORT JSON ====================
  function getJsonString() {
    report.capturedAt = new Date().toISOString();
    return JSON.stringify(report, null, 2);
  }

  $("btnDownloadJson").addEventListener("click", () => {
    const json = getJsonString();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tank-web-probe-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Da tai file tank-web-probe.json");
  });

  $("btnCopyJson").addEventListener("click", async () => {
    const json = getJsonString();
    try {
      await navigator.clipboard.writeText(json);
      showToast("Da copy JSON vao clipboard");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = json;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast("Da copy JSON (fallback)");
    }
  });

  $("btnShareJson").addEventListener("click", async () => {
    const json = getJsonString();
    if (!navigator.share) {
      showToast("Trinh duyet khong ho tro Web Share, hay dung Tai hoac Copy");
      return;
    }
    try {
      const file = new File([json], "tank-web-probe.json", { type: "application/json" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: "8849 Tank Web Probe", files: [file] });
      } else {
        await navigator.share({ title: "8849 Tank Web Probe", text: json });
      }
      showToast("Da mo chia se");
    } catch (e) {
      if (e.name !== "AbortError") showToast("Loi chia se: " + e.message);
    }
  });

  // Boot
  collectDevice();
  initWebGLInfo();
  window.addEventListener("resize", () => collectDevice());
  window.addEventListener("orientationchange", () => setTimeout(collectDevice, 250));
})();
