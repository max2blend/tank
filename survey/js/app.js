/* TankSurvey Main Controller v1.1 (Field Light Default, 8-Way Compass + TurnAngle, Diagonal Solver, Auto-Close, Sloped Ceiling) */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const THEME_KEY = 'tanksurvey_theme_v1';

  let projects = [];
  let project = null;
  let undoStack = [];
  let activeTab = '2d';
  let currentTheme = 'light';
  let extraBaseOffsetMm = 0; // 0 or 180 (Tank 3 body length)
  let pendingMultiShot = null; // { mode: 'min_scan'|'pythagoras', firstMm: number }
  let camStream = null;
  let torchOn = false;

  // 1-Hand Slanted Wall Compass State
  let compassDirDeg = 0;       // 0, 45, 90, 135, 180, 225, 270, 315
  let turnAngleDeg = 0;        // -22 .. +22
  let customHeadingDeg = null; // if user enters an explicit free angle (0..360)

  const canvas2d = window.TankCanvas2D.create($('canvas2d'), {
    onBeforeMutate: pushUndo,
    onMutated: () => {
      persistProject();
      updateRoomStats();
      updateExportSummary();
      updateDockContext();
    },
    onSelectionChange: (sel) => {
      renderInspector(sel);
      updateDockContext();
    },
    onDiagPickChange: () => {
      updateDockContext();
    },
    onToast: showToast
  });

  const view3d = window.TankView3D.create($('canvas3d'));

  function getActivePhase() {
    if (canvas2d.state.tool === 'diagonal') return 'check';
    if (canvas2d.state.tool === 'ceiling' || $('laserMeasureMode').value === 'ceiling') return 'ceiling';
    return 'draw';
  }

  function updateSensorStrip() {
    if (!window.TankSensorGuard) return;
    window.TankSensorGuard.renderHudStrip(
      {
        bridgeEl: $('sgBridgeBadge'),
        levelEl: $('sgAutoLevel'),
        magEl: $('sgMagWarn')
      },
      window.TankBridge ? window.TankBridge.state : null,
      getActivePhase(),
      $('laserMeasureMode') ? $('laserMeasureMode').value : 'single'
    );
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function applyTheme(theme) {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', currentTheme);
    const meta = $('metaThemeColor');
    if (meta) meta.setAttribute('content', currentTheme === 'dark' ? '#0a0f16' : '#f8fafc');
    $('btnToggleTheme').textContent = currentTheme === 'dark' ? '☀️' : '🌙';
    $('btnToggleTheme').title = currentTheme === 'dark' ? 'Chuyển sang giao diện Sáng công trường' : 'Chuyển sang giao diện Tối';
    try { localStorage.setItem(THEME_KEY, currentTheme); } catch (_) {}
    canvas2d.setTheme(currentTheme);
    view3d.setTheme(currentTheme);
  }

  function getEffectiveHeadingDeg() {
    if (typeof customHeadingDeg === 'number' && Number.isFinite(customHeadingDeg)) {
      return window.TankModel.normalizeDeg360(customHeadingDeg);
    }
    return window.TankModel.normalizeDeg360(compassDirDeg + turnAngleDeg);
  }

  function syncCompassUI() {
    const eff = getEffectiveHeadingDeg();
    $('btnCustomHeading').textContent = eff.toFixed(1) + '°';
    $('rngTurnAngle').value = String(turnAngleDeg);
    $('turnOffsetText').textContent = customHeadingDeg !== null
      ? 'Góc tự do'
      : `Lệch: ${turnAngleDeg >= 0 ? '+' : ''}${turnAngleDeg.toFixed(1)}°`;

    document.querySelectorAll('.cmp-btn[data-dir]').forEach((b) => {
      const dir = parseFloat(b.dataset.dir);
      b.classList.toggle('active', customHeadingDeg === null && dir === compassDirDeg);
    });

    canvas2d.setAimHeadingDeg(eff);
    updateDockContext();
  }

  function pushUndo() {
    if (!project) return;
    undoStack.push(JSON.stringify(project));
    if (undoStack.length > 35) undoStack.shift();
  }

  function persistProject() {
    if (!project) return;
    project.updated_at = new Date().toISOString();
    const idx = projects.findIndex((p) => p.id === project.id);
    if (idx >= 0) projects[idx] = project;
    else projects.unshift(project);
    window.TankModel.saveAllProjects(projects);
    window.TankModel.setActiveProjectId(project.id);
  }

  function loadInitialProject() {
    projects = window.TankModel.loadAllProjects();
    if (projects.length === 0) {
      const demo = window.TankModel.createDemoRoom('Phòng mẫu 8849 Tank 3');
      projects = [demo];
      window.TankModel.saveAllProjects(projects);
      window.TankModel.setActiveProjectId(demo.id);
    }
    const activeId = window.TankModel.getActiveProjectId();
    project = projects.find((p) => p.id === activeId) || projects[0];
    setActiveProject(project);
  }

  function setActiveProject(p) {
    project = window.TankModel.ensureProjectIntegrity(p);
    undoStack = [];
    window.TankModel.setActiveProjectId(project.id);
    $('projectNameDisplay').textContent = project.name;
    $('inpProjectName').value = project.name;
    $('inpDefaultHeight').value = project.default_wall_height_mm || 2800;
    $('inpDefaultThickness').value = project.default_wall_thickness_mm || 110;
    canvas2d.setProject(project);
    view3d.setProject(project);
    renderInspector(null);
    updateRoomStats();
    renderPhotos();
    updateExportSummary();
    syncCompassUI();
  }

  function updateRoomStats() {
    if (!project) return;
    const rooms = window.TankModel.computeRooms(project);
    const totalArea = rooms.reduce((s, r) => s + r.area_m2, 0).toFixed(2);
    const diagCount = (project.diagonals || []).length;
    $('roomStatsPill').textContent = `${project.walls.length} tường • ${totalArea} m²` + (diagCount ? ` • ${diagCount} chéo` : '');
  }

  function updateDockContext() {
    if (!project) return;
    const txtEl = $('dockContextText');
    const actEl = $('dockContextActions');
    actEl.innerHTML = '';

    const tool = canvas2d.state.tool;
    const diags = project.diagonals || [];
    const tri = (window.TankTriSolver && typeof window.TankTriSolver.analyze === 'function')
      ? window.TankTriSolver.analyze(project)
      : null;

    function appendRigidityBadge() {
      if (!tri || !tri.rigidity) return;
      const b = document.createElement('span');
      b.className = 'rigidity-badge ' + tri.rigidity.status;
      b.textContent = tri.rigidity.badge;
      actEl.appendChild(b);
    }

    if (tool === 'diagonal') {
      appendRigidityBadge();
      if (canvas2d.state.diagPair) {
        const nA = window.TankModel.getNode(project, canvas2d.state.diagPair.a);
        const nB = window.TankModel.getNode(project, canvas2d.state.diagPair.b);
        txtEl.textContent = `Đang đo ${nA ? nA.label : '?'}↔${nB ? nB.label : '?'}: bấm ĐO hoặc Nhập`;
      } else if (canvas2d.state.diagPickA) {
        const nA = window.TankModel.getNode(project, canvas2d.state.diagPickA);
        txtEl.textContent = `Đã chọn ${nA ? nA.label : '?'} -> chạm đỉnh thứ 2`;
      } else if (tri && tri.rigidity.status === 'error') {
        const suspects = (tri.rigidity.suspectEdges || []).map((s) => `${s.label}(P:${s.pitch_deg}° R:${s.roll_deg}°)`).join(', ');
        txtEl.textContent = `Δ=${tri.rigidity.maxDelta_mm}mm >30mm • Bắn lại: ${suspects || 'cạnh nghi ngờ'}`;
      } else if (diags.length === 0) {
        txtEl.textContent = tri && tri.nextSuggestion
          ? `Chạm 2 đỉnh (gợi ý ${tri.nextSuggestion.labelA}↔${tri.nextSuggestion.labelB})`
          : 'Kiểm chéo: chạm 2 đỉnh (A, C...) rồi bấm ĐO';
      } else {
        txtEl.textContent = `${diags.length} chéo` + (tri && tri.rigidity.maxDelta_mm ? ` • Δmax ${tri.rigidity.maxDelta_mm}mm` : '');
      }

      if (tri && tri.nextSuggestion && !canvas2d.state.diagPair && !canvas2d.state.diagPickA) {
        const sug = tri.nextSuggestion;
        const btnSug = document.createElement('button');
        btnSug.type = 'button';
        btnSug.className = 'btn-xs';
        btnSug.textContent = `Gợi ý ${sug.labelA}↔${sug.labelB}`;
        btnSug.onclick = () => {
          canvas2d.state.diagPair = { a: sug.a, b: sug.b };
          canvas2d.state.diagPickA = null;
          canvas2d.render();
          updateDockContext();
          showToast(`Đã chọn cặp gợi ý ${sug.labelA}↔${sug.labelB}. Bấm ĐO hoặc Nhập.`);
        };
        actEl.appendChild(btnSug);
      }

      for (const d of diags) {
        const nA = window.TankModel.getNode(project, d.a);
        const nB = window.TankModel.getNode(project, d.b);
        if (!nA || !nB) continue;
        const delta = window.TankModel.diagonalDeltaMm(project, d);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'diag-chip' + (Math.abs(delta) > 15 ? ' bad' : '');
        chip.textContent = `${nA.label}↔${nB.label} ${d.measured_mm} Δ${delta >= 0 ? '+' : ''}${delta} ✕`;
        chip.title = 'Chạm để xóa đường chéo này';
        chip.onclick = () => {
          pushUndo();
          project.diagonals = project.diagonals.filter((x) => x.id !== d.id);
          persistProject();
          canvas2d.render();
          updateRoomStats();
          updateDockContext();
          showToast(`Đã xóa đường chéo ${nA.label}↔${nB.label}`);
        };
        actEl.appendChild(chip);
      }

      if (diags.length > 0 && (!tri || (tri.rigidity.status !== 'error' && tri.rigidity.status !== 'invalid'))) {
        const btnSolve = document.createElement('button');
        btnSolve.type = 'button';
        btnSolve.className = 'btn-xs primary';
        btnSolve.textContent = 'Cân chỉnh';
        btnSolve.onclick = runDiagonalSolver;
        actEl.appendChild(btnSolve);
      }
      return;
    }

    if (tool === 'ceiling') {
      const sel = canvas2d.state.selected;
      if (sel && sel.type === 'node') {
        const n = window.TankModel.getNode(project, sel.id);
        txtEl.textContent = `Trần xéo đỉnh ${n ? n.label : ''}: hướng laser lên trần rồi bấm ĐO`;
      } else {
        txtEl.textContent = 'Trần xéo: chạm 1 đỉnh (A, B, C...) để đo cao độ trần';
      }
      return;
    }

    if (tool === 'select') {
      appendRigidityBadge();
      txtEl.textContent = 'Chạm tường để sửa dài/góc • Kéo đỉnh để chỉnh tự do';
      return;
    }

    // Default wall drawing context
    appendRigidityBadge();
    const openChain = window.TankModel.findOpenWallChain(project);
    if (openChain) {
      const startN = openChain.nodes[0];
      const endN = openChain.nodes[openChain.nodes.length - 1];
      const gapMm = Math.round(Math.hypot(endN.x - startN.x, endN.y - startN.y));
      txtEl.textContent = `Chuỗi hở ${openChain.walls.length} tường • Hở ${gapMm} mm`;
      const btnClose = document.createElement('button');
      btnClose.type = 'button';
      btnClose.className = 'btn-xs ok';
      btnClose.textContent = 'Khép kín';
      btnClose.onclick = runAutoClose;
      actEl.appendChild(btnClose);
    } else if (project.closure_info && typeof project.closure_info.misclosure_mm === 'number') {
      const ci = project.closure_info;
      txtEl.textContent = `KHÉP KÍN · lệch ${ci.misclosure_mm} mm chia ${ci.edge_count} góc · max ${ci.max_rot_deg}°`;
    } else {
      txtEl.textContent = `Hướng ngắm ${getEffectiveHeadingDeg().toFixed(1)}° • Bấm ĐO dựng tường`;
    }

    if (diags.length > 0 && (!tri || (tri.rigidity.status !== 'error' && tri.rigidity.status !== 'invalid'))) {
      const btnSolve = document.createElement('button');
      btnSolve.type = 'button';
      btnSolve.className = 'btn-xs primary';
      btnSolve.textContent = `Cân chỉnh (${diags.length})`;
      btnSolve.onclick = runDiagonalSolver;
      actEl.appendChild(btnSolve);
    }
  }

  function runDiagonalSolver() {
    if (!project) return;
    pushUndo();
    const res = (window.TankTriSolver && typeof window.TankTriSolver.solveWeighted === 'function')
      ? window.TankTriSolver.solveWeighted(project)
      : window.TankModel.solveDiagonals(project);
    if (!res.ok) {
      undoStack.pop();
      showToast(res.reason || 'Không cân chỉnh được');
      updateDockContext();
      return;
    }
    persistProject();
    canvas2d.render();
    if (activeTab === '3d') view3d.render();
    updateRoomStats();
    updateExportSummary();
    updateDockContext();
    const badge = res.analysis && res.analysis.rigidity ? ` [${res.analysis.rigidity.badge}]` : '';
    showToast(`Đã cân chỉnh 3 cạnh${badge}: sai số chéo ≤ ${res.maxDiagErrMm} mm`);
  }

  function runAutoClose() {
    if (!project) return;
    pushUndo();
    const res = window.TankModel.autoClosePolygon(project);
    if (!res.ok) {
      undoStack.pop();
      showToast(res.reason || 'Chưa đủ tường hở để khép kín');
      return;
    }
    canvas2d.state.chainNodeId = res.mergedIntoNodeId;
    canvas2d.setSelected(null);
    persistProject();
    canvas2d.fitView();
    if (activeTab === '3d') view3d.render();
    renderInspector(null);
    updateRoomStats();
    updateExportSummary();
    updateDockContext();
    showToast(`KHÉP KÍN: lệch ${res.misclosureMm} mm chia ${res.edgeCount} góc (max ${res.maxRotDeg}°)`);
  }

  function updateExportSummary() {
    if (!project) return;
    const rooms = window.TankModel.computeRooms(project);
    const totalArea = rooms.reduce((s, r) => s + r.area_m2, 0).toFixed(2);
    const totalLenM = (project.walls.reduce((s, w) => s + window.TankModel.wallLengthMm(project, w), 0) / 1000).toFixed(2);
    const slopedCount = project.nodes.filter((n) => n.ceiling_mode && n.ceiling_mode !== 'default' && typeof n.ceiling_mm === 'number').length;
    $('exportSummaryGrid').innerHTML = `
      <div class="summary-item"><small>Số tường / Cửa</small><strong>${project.walls.length} / ${project.openings.length}</strong></div>
      <div class="summary-item"><small>Tổng diện tích</small><strong>${totalArea} m²</strong></div>
      <div class="summary-item"><small>Tổng dài tường</small><strong>${totalLenM} m</strong></div>
      <div class="summary-item"><small>Chéo / Trần xéo</small><strong>${(project.diagonals || []).length} / ${slopedCount} đỉnh</strong></div>
    `;
  }

  function updateHwStatusUI() {
    const st = window.TankBridge.state;
    const dot = $('bridgeDot');
    const txt = $('bridgeStatusText');
    const banner = $('nativeA11yBanner');

    if (st.isNative) {
      if (st.a11yConnected) {
        dot.className = 'brand-dot online';
        txt.textContent = 'Tank 3 Native • Laser Bridge Sẵn sàng';
        banner.classList.add('hidden');
      } else {
        dot.className = 'brand-dot';
        txt.textContent = 'Tank 3 Native • Cần bật Accessibility';
        banner.classList.remove('hidden');
      }
    } else if (st.bleConnected) {
      dot.className = 'brand-dot online';
      txt.textContent = 'BLE: ' + st.bleDeviceName;
      banner.classList.add('hidden');
    } else {
      dot.className = 'brand-dot';
      txt.textContent = 'Chế độ Web (Nhập tay / BLE)';
      banner.classList.add('hidden');
    }

    $('hwStatusList').innerHTML = `
      <div class="kv-row"><span>Môi trường chạy</span><strong>${st.isNative ? 'TankSurvey.apk (Native)' : 'Trình duyệt Web'}</strong></div>
      <div class="kv-row"><span>Laser Bridge (Tầng 2)</span><strong>${st.a11yConnected ? 'ĐÃ KẾT NỐI' : 'Chưa bật'}</strong></div>
      <div class="kv-row"><span>Thước BLE dự phòng</span><strong>${st.bleConnected ? st.bleDeviceName : 'Chưa nối'}</strong></div>
      <div class="kv-row"><span>Phím cứng Tank 3</span><strong>Vol+ Bắn laser • Vol- Chụp ảnh</strong></div>
    `;
    updateSensorStrip();
  }

  function renderInspector(sel) {
    const bar = $('inspectorBar');
    const fields = $('inspectorFields');
    if (!sel || !project) {
      bar.classList.add('hidden');
      $('photoTargetBadge').textContent = 'Chưa chọn tường';
      return;
    }

    if (sel.type === 'node') {
      const node = window.TankModel.getNode(project, sel.id);
      if (!node) { bar.classList.add('hidden'); return; }
      const mode = node.ceiling_mode || 'default';
      const curH = window.TankModel.getNodeCeilingMm(project, node, project.default_wall_height_mm || 2800);
      $('inspectorTitle').textContent = `Đỉnh ${node.label || ''} (Trần xéo / Cao độ)`;
      $('btnInspPhoto').classList.add('hidden');
      $('btnInspDelete').classList.add('hidden');
      fields.innerHTML = `
        <label>Chế độ trần tại đỉnh
          <select id="fNodeCeilMode">
            <option value="default" ${mode === 'default' ? 'selected' : ''}>Mặc định phòng</option>
            <option value="flat" ${mode === 'flat' ? 'selected' : ''}>Thẳng</option>
            <option value="step" ${mode === 'step' ? 'selected' : ''}>Giật cấp</option>
            <option value="slope" ${mode === 'slope' ? 'selected' : ''}>Xéo (mái nghiêng)</option>
          </select>
        </label>
        <label>Cao độ trần (mm)
          <input type="number" id="fNodeCeilMm" value="${curH}" min="300" max="15000" step="10" ${mode === 'default' ? 'disabled' : ''} />
        </label>
        <div class="inspector-span2 btn-row">
          <button type="button" class="primary btn-xs" id="btnMeasureNodeCeil">🔴 Bắn laser đo trần đỉnh ${node.label}</button>
        </div>
      `;
      $('fNodeCeilMode').onchange = (e) => {
        pushUndo();
        node.ceiling_mode = e.target.value;
        if (node.ceiling_mode === 'default') {
          node.ceiling_mm = null;
        } else if (!node.ceiling_mm) {
          node.ceiling_mm = project.default_wall_height_mm || 2800;
        }
        persistProject();
        renderInspector(sel);
        canvas2d.render();
        if (activeTab === '3d') view3d.render();
        updateExportSummary();
      };
      $('fNodeCeilMm').onchange = (e) => {
        const v = parseInt(e.target.value, 10);
        if (v >= 300) {
          pushUndo();
          node.ceiling_mm = v;
          if (node.ceiling_mode === 'default') node.ceiling_mode = 'slope';
          persistProject();
          canvas2d.render();
          if (activeTab === '3d') view3d.render();
          updateExportSummary();
        }
      };
      $('btnMeasureNodeCeil').onclick = () => {
        $('laserMeasureMode').value = 'ceiling';
        triggerLaserAction();
      };
      bar.classList.remove('hidden');
      return;
    }

    $('btnInspDelete').classList.remove('hidden');

    if (sel.type === 'wall') {
      const wall = project.walls.find((w) => w.id === sel.id);
      if (!wall) { bar.classList.add('hidden'); return; }
      const len = window.TankModel.wallLengthMm(project, wall);
      const ang = window.TankModel.wallAngleDeg(project, wall);
      $('inspectorTitle').textContent = `Tường ${wall.label || ''} (${len} mm • ${ang.toFixed(1)}°)`;
      $('photoTargetBadge').textContent = `Tường ${wall.label || wall.id}`;
      $('btnInspPhoto').classList.remove('hidden');
      const sm = wall.sensorMeta;
      const smHtml = sm
        ? `<div class="inspector-span2 hint" style="margin:0;">Cảm biến: ${sm.raw_mm}→${sm.corrected_mm}mm • P:${sm.pitch_deg}° R:${sm.roll_deg}° [${sm.quality}]${sm.magInterference ? ' 🧭!' : ''}</div>`
        : '';
      fields.innerHTML = `
        <label>Chiều dài (mm)<input type="number" id="fWallLen" value="${len}" min="50" step="10" /></label>
        <label>Góc tường (°)<input type="number" id="fWallAng" value="${ang}" step="0.5" /></label>
        <label>Cao trần (mm)<input type="number" id="fWallH" value="${wall.height_mm || 2800}" min="300" step="10" /></label>
        <label>Độ dày (mm)<input type="number" id="fWallT" value="${wall.thickness_mm || 110}" min="20" step="10" /></label>
        <label class="inspector-span2">Độ cong sagitta (mm, 0 = thẳng)<input type="number" id="fWallSag" value="${wall.sagitta_mm || 0}" step="20" /></label>
        ${smHtml}
      `;
      $('fWallLen').onchange = (e) => {
        const v = parseInt(e.target.value, 10);
        if (v >= 50) {
          pushUndo();
          window.TankModel.setWallLengthMm(project, wall.id, v);
          persistProject();
          canvas2d.render();
          renderInspector(sel);
          updateRoomStats();
          updateExportSummary();
        }
      };
      $('fWallAng').onchange = (e) => {
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v)) {
          pushUndo();
          window.TankModel.setWallAngleDeg(project, wall.id, v);
          persistProject();
          canvas2d.render();
          renderInspector(sel);
          updateRoomStats();
          updateExportSummary();
        }
      };
      $('fWallH').onchange = (e) => {
        const v = parseInt(e.target.value, 10);
        if (v >= 300) { pushUndo(); wall.height_mm = v; persistProject(); if (activeTab === '3d') view3d.render(); }
      };
      $('fWallT').onchange = (e) => {
        const v = parseInt(e.target.value, 10);
        if (v >= 20) { pushUndo(); wall.thickness_mm = v; persistProject(); canvas2d.render(); }
      };
      $('fWallSag').onchange = (e) => {
        const v = parseInt(e.target.value, 10) || 0;
        pushUndo(); wall.sagitta_mm = v; persistProject(); canvas2d.render();
      };
      bar.classList.remove('hidden');
      return;
    }

    if (sel.type === 'opening') {
      const op = project.openings.find((o) => o.id === sel.id);
      if (!op) { bar.classList.add('hidden'); return; }
      $('inspectorTitle').textContent = op.type === 'door' ? 'Cửa đi' : 'Cửa sổ';
      $('btnInspPhoto').classList.add('hidden');
      fields.innerHTML = `
        <label>Cách mép (mm)<input type="number" id="fOpOff" value="${op.offset_mm}" min="0" step="10" /></label>
        <label>Rộng cửa (mm)<input type="number" id="fOpW" value="${op.width_mm}" min="200" step="10" /></label>
        <label>Cao cửa (mm)<input type="number" id="fOpH" value="${op.height_mm}" min="200" step="10" /></label>
        <label>Bậu cửa (mm)<input type="number" id="fOpSill" value="${op.sill_mm || 0}" min="0" step="10" /></label>
      `;
      $('fOpOff').onchange = (e) => { pushUndo(); op.offset_mm = Math.max(0, parseInt(e.target.value, 10) || 0); persistProject(); canvas2d.render(); };
      $('fOpW').onchange = (e) => { pushUndo(); op.width_mm = Math.max(200, parseInt(e.target.value, 10) || 900); persistProject(); canvas2d.render(); };
      $('fOpH').onchange = (e) => { pushUndo(); op.height_mm = Math.max(200, parseInt(e.target.value, 10) || 2100); persistProject(); };
      $('fOpSill').onchange = (e) => { pushUndo(); op.sill_mm = Math.max(0, parseInt(e.target.value, 10) || 0); persistProject(); };
      bar.classList.remove('hidden');
      return;
    }

    if (sel.type === 'column') {
      const col = project.columns.find((c) => c.id === sel.id);
      if (!col) { bar.classList.add('hidden'); return; }
      $('inspectorTitle').textContent = 'Cột kết cấu';
      $('btnInspPhoto').classList.add('hidden');
      fields.innerHTML = `
        <label>Rộng W (mm)<input type="number" id="fColW" value="${col.w_mm}" min="50" step="10" /></label>
        <label>Sâu D (mm)<input type="number" id="fColD" value="${col.d_mm}" min="50" step="10" /></label>
        <label>Cao H (mm)<input type="number" id="fColH" value="${col.height_mm || 2800}" min="300" step="10" /></label>
      `;
      $('fColW').onchange = (e) => { pushUndo(); col.w_mm = Math.max(50, parseInt(e.target.value, 10) || 220); persistProject(); canvas2d.render(); };
      $('fColD').onchange = (e) => { pushUndo(); col.d_mm = Math.max(50, parseInt(e.target.value, 10) || 220); persistProject(); canvas2d.render(); };
      $('fColH').onchange = (e) => { pushUndo(); col.height_mm = Math.max(300, parseInt(e.target.value, 10) || 2800); persistProject(); };
      bar.classList.remove('hidden');
    }
  }

  function applyMeasuredDistanceMm(rawMm, meta) {
    if (!project || !rawMm || rawMm < 20) return;
    const mode = $('laserMeasureMode').value;
    const isManual = Boolean(meta && meta.source === 'manual');
    const pitchDeg = (meta && typeof meta.pitchDeg === 'number') ? meta.pitchDeg : window.TankBridge.state.pitchDeg;
    const rollDeg = (meta && typeof meta.rollDeg === 'number') ? meta.rollDeg : window.TankBridge.state.rollDeg;
    const adjustedRaw = Math.round(rawMm + extraBaseOffsetMm);
    const activePhase = getActivePhase();

    // Multi-shot modes (Min Scan / Pythagoras 2-point)
    if (mode === 'min_scan' || mode === 'pythagoras') {
      if (!pendingMultiShot || pendingMultiShot.mode !== mode) {
        pendingMultiShot = { mode, firstMm: adjustedRaw };
        $('hudDistVal').innerHTML = `${(adjustedRaw / 1000).toFixed(3)} <small>m (#1)</small>`;
        showToast(mode === 'min_scan'
          ? `Quét Min phát 1: ${adjustedRaw} mm. Bắn phát 2 để chốt Min!`
          : `Pythagoras cạnh huyền: ${adjustedRaw} mm. Bắn cạnh đáy để tính chiều cao!`);
        return;
      }
      const first = pendingMultiShot.firstMm;
      pendingMultiShot = null;
      let resultMm = adjustedRaw;
      if (mode === 'min_scan') {
        resultMm = Math.min(first, adjustedRaw);
        showToast(`Đã chốt Quét Min: ${resultMm} mm (từ ${first} & ${adjustedRaw})`);
      } else {
        const hyp = Math.max(first, adjustedRaw);
        const base = Math.min(first, adjustedRaw);
        resultMm = Math.round(Math.sqrt(Math.max(0, hyp * hyp - base * base)));
        showToast(`Pythagoras = ${resultMm} mm (huyền ${hyp}, đáy ${base})`);
      }
      const shotMulti = window.TankSensorGuard
        ? window.TankSensorGuard.evaluateShot(resultMm, { activePhase, measureMode: mode, isManual, pitchDeg, rollDeg })
        : { correctedMm: resultMm, sensorMeta: null };
      commitFinalDistanceMm(shotMulti.correctedMm, activePhase === 'check' ? 'diagonal' : activePhase === 'ceiling' ? 'ceiling' : 'wall', shotMulti.sensorMeta);
      return;
    }

    pendingMultiShot = null;
    const shot = window.TankSensorGuard
      ? window.TankSensorGuard.evaluateShot(adjustedRaw, { activePhase, measureMode: mode, isManual, pitchDeg, rollDeg })
      : { correctedMm: adjustedRaw, sensorMeta: null };
    const finalMm = shot.correctedMm;

    if (!isManual && finalMm !== adjustedRaw) {
      showToast(`Bù nghiêng P:${pitchDeg.toFixed(1)}°: ${adjustedRaw} → ${finalMm} mm [${shot.sensorMeta ? shot.sensorMeta.quality : 'ok'}]`);
    }

    if (canvas2d.state.tool === 'diagonal' && canvas2d.state.diagPair) {
      commitFinalDistanceMm(finalMm, 'diagonal', shot.sensorMeta);
    } else if (mode === 'ceiling' || canvas2d.state.tool === 'ceiling') {
      commitFinalDistanceMm(finalMm, 'ceiling', shot.sensorMeta);
    } else {
      commitFinalDistanceMm(finalMm, 'wall', shot.sensorMeta);
    }
  }

  function commitFinalDistanceMm(distMm, targetKind, sensorMeta) {
    $('hudDistVal').innerHTML = `${(distMm / 1000).toFixed(3)} <small>m</small>`;
    if (!project || distMm < 20) return;

    // 1. Diagonal measurement (with 3-Edge Triangle Inequality Guard)
    if (targetKind === 'diagonal' && canvas2d.state.diagPair) {
      const pair = canvas2d.state.diagPair;
      if (window.TankTriSolver && typeof window.TankTriSolver.validateNewDiagonal === 'function') {
        const chk = window.TankTriSolver.validateNewDiagonal(project, pair.a, pair.b, distMm);
        if (!chk.valid) {
          showToast(chk.reason || 'TAM GIÁC BẤT HỢP LỆ (a+b ≤ c) — hãy bắn lại!');
          return;
        }
      }
      pushUndo();
      const res = window.TankModel.addOrUpdateDiagonal(project, pair.a, pair.b, distMm, sensorMeta);
      canvas2d.state.diagPair = null;
      if (res) {
        const nA = window.TankModel.getNode(project, pair.a);
        const nB = window.TankModel.getNode(project, pair.b);
        persistProject();
        canvas2d.render();
        updateRoomStats();
        updateExportSummary();
        updateDockContext();
        const tri = window.TankTriSolver ? window.TankTriSolver.analyze(project) : null;
        if (tri && tri.rigidity.status === 'error') {
          const top = (tri.rigidity.suspectEdges || []).map((s) => s.label).join(', ');
          showToast(`SAI SỐ LỚN (Δ=${tri.rigidity.maxDelta_mm}mm) — bắn lại: ${top}`);
        } else {
          const badge = tri ? ` [${tri.rigidity.badge}]` : '';
          showToast(`Chéo ${nA.label}↔${nB.label} = ${distMm} mm (Δ${res.deltaMm >= 0 ? '+' : ''}${res.deltaMm} mm)${badge}`);
        }
      }
      return;
    }

    // 2. Ceiling height (per-node sloped ceiling or wall / room default)
    if (targetKind === 'ceiling') {
      pushUndo();
      const sel = canvas2d.state.selected;
      if (sel && sel.type === 'node') {
        const node = window.TankModel.getNode(project, sel.id);
        if (node) {
          node.ceiling_mm = distMm;
          if (!node.ceiling_mode || node.ceiling_mode === 'default') node.ceiling_mode = 'slope';
          showToast(`Trần xéo đỉnh ${node.label}: ${distMm} mm`);
        }
      } else if (sel && sel.type === 'wall') {
        const w = project.walls.find((x) => x.id === sel.id);
        if (w) w.height_mm = distMm;
        showToast(`Đã cập nhật chiều cao tường: ${distMm} mm`);
      } else {
        project.default_wall_height_mm = distMm;
        for (const w of project.walls) w.height_mm = distMm;
        $('inpDefaultHeight').value = distMm;
        showToast(`Đã cập nhật cao độ trần toàn phòng: ${distMm} mm`);
      }
      persistProject();
      canvas2d.render();
      renderInspector(canvas2d.state.selected);
      updateExportSummary();
      if (activeTab === '3d') view3d.render();
      return;
    }

    // 3. Edit selected wall length (when in select mode or wall explicitly selected)
    const sel = canvas2d.state.selected;
    if (sel && sel.type === 'wall') {
      pushUndo();
      window.TankModel.setWallLengthMm(project, sel.id, distMm);
      const wObj = project.walls.find((x) => x.id === sel.id);
      if (wObj && sensorMeta) wObj.sensorMeta = sensorMeta;
      persistProject();
      canvas2d.render();
      renderInspector(sel);
      updateRoomStats();
      updateExportSummary();
      updateDockContext();
      showToast(`Đã gán chiều dài tường: ${distMm} mm`);
      return;
    }

    // 4. Append new wall along 8-way compass + turnAngle heading
    pushUndo();
    let startNode = canvas2d.state.chainNodeId ? window.TankModel.getNode(project, canvas2d.state.chainNodeId) : null;
    if (!startNode) {
      startNode = { id: window.TankModel.uid('n'), x: 0, y: 0, ceiling_mode: 'default', ceiling_mm: null };
      project.nodes.push(startNode);
      window.TankModel.ensureProjectIntegrity(project);
    }
    const headingDeg = getEffectiveHeadingDeg();
    const headingRad = (headingDeg * Math.PI) / 180;
    const tx = Math.round(startNode.x + Math.cos(headingRad) * distMm);
    const ty = Math.round(startNode.y + Math.sin(headingRad) * distMm);
    const res = window.TankModel.addWallSegment(project, startNode.id, tx, ty, 120, distMm, sensorMeta);
    if (res) {
      canvas2d.state.chainNodeId = res.endNode.id;
      // Keep selection cleared in wall chain mode so next laser shot continues immediately
      canvas2d.setSelected(null);
      renderInspector(null);
      persistProject();
      updateRoomStats();
      updateExportSummary();
      updateDockContext();
      canvas2d.fitView();
      showToast(`Tường ${res.wall.label}: ${distMm} mm @ ${headingDeg.toFixed(1)}°`);
    }
  }

  function triggerLaserAction() {
    const btn = $('btnFireLaser');
    const st = window.TankBridge.state;
    if (st.isNative && !st.a11yConnected) {
      showToast('Chưa bật quyền TankSurvey - Laser Bridge trong Hỗ trợ tiếp cận (Accessibility).');
      $('nativeA11yBanner').classList.remove('hidden');
      return;
    }
    const res = window.TankBridge.triggerLaser('distance');
    if (res.started) {
      btn.classList.add('busy');
      btn.textContent = '⏳ ĐANG ĐO';
      $('bridgeDot').className = 'brand-dot firing';
      showToast('Đang kích cụm laser 8849 Tank 3...');
      setTimeout(() => {
        btn.classList.remove('busy');
        btn.textContent = '🔴 ĐO';
        updateHwStatusUI();
      }, 9000);
    } else {
      showToast('Chế độ Web không gọi được laser phần cứng - mở nhập tay (cài TankSurvey.apk để bắn tia)');
      openManualModal();
    }
  }

  function openManualModal() {
    const titleEl = $('manualModalTitle');
    if (canvas2d.state.tool === 'diagonal' && canvas2d.state.diagPair) {
      const nA = window.TankModel.getNode(project, canvas2d.state.diagPair.a);
      const nB = window.TankModel.getNode(project, canvas2d.state.diagPair.b);
      titleEl.textContent = `Nhập đường chéo ${nA ? nA.label : ''}↔${nB ? nB.label : ''}`;
    } else if (canvas2d.state.tool === 'ceiling' || $('laserMeasureMode').value === 'ceiling') {
      titleEl.textContent = 'Nhập cao độ trần (mm hoặc m)';
    } else {
      titleEl.textContent = `Nhập chiều dài tường @ ${getEffectiveHeadingDeg().toFixed(1)}°`;
    }
    $('inpManualDist').value = '';
    $('manualModal').classList.remove('hidden');
    setTimeout(() => $('inpManualDist').focus(), 80);
  }

  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.view-pane').forEach((p) => p.classList.remove('active'));
    const is2d = tab === '2d';
    $('dockControls2d').classList.toggle('hidden', !is2d);
    $('dockContextBar').classList.toggle('hidden', !is2d);

    if (tab === '2d') {
      $('pane2d').classList.add('active');
      canvas2d.resize();
    } else if (tab === '3d') {
      $('pane3d').classList.add('active');
      view3d.setProject(project);
      view3d.resize();
    } else if (tab === 'photos') {
      $('panePhotos').classList.add('active');
      renderPhotos();
    } else if (tab === 'export') {
      $('paneExport').classList.add('active');
      updateExportSummary();
      updateHwStatusUI();
    }
  }

  // Camera & Wall Photos
  async function startCamera() {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false
      });
      const v = $('camVideo');
      v.srcObject = camStream;
      v.hidden = false;
      $('camEmpty').hidden = true;
      $('btnSnapPhoto').disabled = false;
      $('btnCloseCam').disabled = false;
      const track = camStream.getVideoTracks()[0];
      const caps = track && track.getCapabilities ? track.getCapabilities() : {};
      $('btnTorch').disabled = !caps.torch;
      showToast('Đã mở Camera sau');
    } catch (err) {
      showToast('Không mở được camera: ' + err.message);
    }
  }

  function stopCamera() {
    if (camStream) {
      camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
    }
    torchOn = false;
    $('camVideo').hidden = true;
    $('camEmpty').hidden = false;
    $('btnSnapPhoto').disabled = true;
    $('btnTorch').disabled = true;
    $('btnCloseCam').disabled = true;
  }

  async function toggleTorch() {
    if (!camStream) return;
    const track = camStream.getVideoTracks()[0];
    if (!track || !track.applyConstraints) return;
    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      $('btnTorch').textContent = torchOn ? 'Tắt đèn pin' : 'Đèn pin';
    } catch (_) {
      showToast('Thiết bị không bật được đèn pin');
    }
  }

  function snapPhoto() {
    const v = $('camVideo');
    if (!camStream || !v.videoWidth) return;
    const c = document.createElement('canvas');
    const maxW = 960;
    const scale = Math.min(1, maxW / v.videoWidth);
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.78);
    const sel = canvas2d.state.selected;
    const wallId = (sel && sel.type === 'wall') ? sel.id : (project.walls[project.walls.length - 1]?.id || null);
    pushUndo();
    project.photos.unshift({
      id: window.TankModel.uid('ph'),
      wall_id: wallId,
      dataUrl,
      ts: new Date().toISOString(),
      note: wallId ? ('Gắn tường ' + (project.walls.find((w) => w.id === wallId)?.label || '')) : 'Ảnh chung'
    });
    persistProject();
    renderPhotos();
    updateExportSummary();
    showToast('Đã chụp và lưu ảnh hiện trạng!');
  }

  function renderPhotos() {
    if (!project) return;
    $('photoCount').textContent = String(project.photos.length);
    const grid = $('photoGrid');
    if (project.photos.length === 0) {
      grid.innerHTML = '<div class="hint" style="grid-column:1/-1;">Chưa có ảnh nào.</div>';
      return;
    }
    grid.innerHTML = project.photos.map((ph) => `
      <div class="photo-card">
        <img src="${ph.dataUrl}" alt="${ph.note}" />
        <div class="photo-card-foot">
          <span>${ph.note || 'Ảnh'}</span>
          <button type="button" class="btn-xs danger" data-del-photo="${ph.id}">Xóa</button>
        </div>
      </div>
    `).join('');
    grid.querySelectorAll('[data-del-photo]').forEach((btn) => {
      btn.onclick = () => {
        pushUndo();
        project.photos = project.photos.filter((x) => x.id !== btn.dataset.delPhoto);
        persistProject();
        renderPhotos();
        updateExportSummary();
      };
    });
  }

  function openProjectsModal() {
    const list = $('projectList');
    list.innerHTML = projects.map((p) => `
      <div class="project-row ${p.id === project.id ? 'current' : ''}">
        <div class="project-row-info" data-open-proj="${p.id}">
          <strong>${p.name}</strong>
          <small>${p.walls.length} tường • ${(p.diagonals || []).length} chéo • ${p.photos.length} ảnh</small>
        </div>
        <button type="button" class="btn-xs danger" data-del-proj="${p.id}">Xóa</button>
      </div>
    `).join('');
    list.querySelectorAll('[data-open-proj]').forEach((el) => {
      el.onclick = () => {
        const found = projects.find((x) => x.id === el.dataset.openProj);
        if (found) setActiveProject(found);
        $('projectsModal').classList.add('hidden');
      };
    });
    list.querySelectorAll('[data-del-proj]').forEach((btn) => {
      btn.onclick = () => {
        if (projects.length <= 1) {
          showToast('Cần giữ lại ít nhất 1 dự án');
          return;
        }
        projects = projects.filter((x) => x.id !== btn.dataset.delProj);
        window.TankModel.saveAllProjects(projects);
        if (project.id === btn.dataset.delProj) setActiveProject(projects[0]);
        openProjectsModal();
      };
    });
    $('projectsModal').classList.remove('hidden');
  }

  // Event Wiring
  $('btnToggleTheme').onclick = () => {
    applyTheme(currentTheme === 'light' ? 'dark' : 'light');
    showToast(currentTheme === 'light' ? 'Giao diện Sáng công trường' : 'Giao diện Tối trong nhà');
  };

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      canvas2d.setTool(btn.dataset.tool);
      if (btn.dataset.tool === 'diagonal') {
        showToast('Chạm 2 đỉnh (A, C...) rồi bấm ĐO để đo đường chéo');
      } else if (btn.dataset.tool === 'ceiling') {
        showToast('Chạm 1 đỉnh để đặt cao độ trần xéo');
      }
      updateDockContext();
      updateSensorStrip();
    };
  });

  $('laserMeasureMode').onchange = () => updateSensorStrip();
  if ($('sgMagWarn')) {
    $('sgMagWarn').onclick = () => showToast('Nhiễu từ trường - ưu tiên khóa góc bằng đường chéo 3 cạnh');
  }

  // Compass 8-way + TurnAngle (-22°..+22°) + Custom Heading
  document.querySelectorAll('.cmp-btn[data-dir]').forEach((btn) => {
    btn.onclick = () => {
      compassDirDeg = parseFloat(btn.dataset.dir);
      customHeadingDeg = null;
      syncCompassUI();
    };
  });

  $('btnCompassReset').onclick = () => {
    turnAngleDeg = 0;
    customHeadingDeg = null;
    syncCompassUI();
    showToast('Đã đặt góc lệch về 0.0°');
  };

  $('rngTurnAngle').oninput = (e) => {
    turnAngleDeg = parseFloat(e.target.value) || 0;
    customHeadingDeg = null;
    syncCompassUI();
  };

  $('btnTurnMinus').onclick = () => {
    turnAngleDeg = Math.max(-22, Math.round((turnAngleDeg - 1) * 10) / 10);
    customHeadingDeg = null;
    syncCompassUI();
  };

  $('btnTurnPlus').onclick = () => {
    turnAngleDeg = Math.min(22, Math.round((turnAngleDeg + 1) * 10) / 10);
    customHeadingDeg = null;
    syncCompassUI();
  };

  $('btnCustomHeading').onclick = () => {
    $('inpCustomHeading').value = String(getEffectiveHeadingDeg());
    $('headingModal').classList.remove('hidden');
    setTimeout(() => $('inpCustomHeading').focus(), 80);
  };
  $('btnHeadingCancel').onclick = () => $('headingModal').classList.add('hidden');
  $('btnHeadingApply').onclick = () => {
    const v = parseFloat($('inpCustomHeading').value);
    if (!Number.isFinite(v)) { showToast('Nhập góc hợp lệ (0 - 360)'); return; }
    customHeadingDeg = window.TankModel.normalizeDeg360(v);
    $('headingModal').classList.add('hidden');
    syncCompassUI();
    showToast(`Đã đặt hướng tường xéo: ${customHeadingDeg.toFixed(1)}°`);
  };

  $('btnAutoCloseDock').onclick = runAutoClose;

  $('btnCycleSnap').onclick = () => {
    const next = canvas2d.state.snapDeg === 90 ? 45 : canvas2d.state.snapDeg === 45 ? 0 : 90;
    canvas2d.setSnapDeg(next);
    $('snapLabel').textContent = next === 0 ? 'Tự do' : next + '°';
    showToast('Bắt góc chạm tay: ' + (next === 0 ? 'Tự do' : next + '°'));
  };

  $('btnFit2d').onclick = () => canvas2d.fitView();
  $('btnReset3d').onclick = () => view3d.resetCamera();

  $('btnLockPan').onclick = () => {
    canvas2d.state.panLocked = !canvas2d.state.panLocked;
    $('btnLockPan').classList.toggle('locked', canvas2d.state.panLocked);
    $('btnLockPan').textContent = canvas2d.state.panLocked ? '🔒' : '🔓';
    window.TankBridge.setPanLockNative(canvas2d.state.panLocked);
    showToast(canvas2d.state.panLocked ? 'Đã GHIM màn hình (chống vuốt thoát)' : 'Đã mở ghim màn hình');
  };

  $('btnUndo').onclick = () => {
    if (undoStack.length === 0) { showToast('Không còn bước hoàn tác'); return; }
    const prev = window.TankModel.ensureProjectIntegrity(JSON.parse(undoStack.pop()));
    project = prev;
    persistProject();
    canvas2d.setProject(project);
    renderInspector(null);
    updateRoomStats();
    updateExportSummary();
    updateDockContext();
    showToast('Đã hoàn tác');
  };

  $('btnToggleBase').onclick = () => {
    extraBaseOffsetMm = extraBaseOffsetMm === 0 ? 180 : 0;
    $('btnToggleBase').textContent = extraBaseOffsetMm === 0 ? 'Mốc +0' : 'Mốc +180';
    $('hudBaseOffset').textContent = extraBaseOffsetMm === 0 ? 'Bù thêm: 0 mm' : 'Bù thêm: +180 mm';
    showToast(extraBaseOffsetMm === 180 ? 'Đã bật bù thêm +180 mm (thân máy Tank 3)' : 'Đã tắt bù thêm (dùng mốc mặc định của app đo)');
  };

  $('btnBleConnect').onclick = async () => {
    try {
      const name = await window.TankBridge.connectBle();
      updateHwStatusUI();
      showToast('Đã kết nối BLE: ' + name);
    } catch (err) {
      showToast(err.message || 'Không kết nối được BLE');
    }
  };

  $('btnFireLaser').onclick = triggerLaserAction;
  $('btnManualInput').onclick = openManualModal;
  $('btnOpenA11y').onclick = () => window.TankBridge.openAccessibilitySettings();

  $('btnManualCancel').onclick = () => $('manualModal').classList.add('hidden');
  document.querySelectorAll('.chip[data-mm]').forEach((c) => {
    c.onclick = () => { $('inpManualDist').value = c.dataset.mm; };
  });
  $('btnManualApply').onclick = () => {
    const raw = $('inpManualDist').value.trim().replace(',', '.');
    const val = parseFloat(raw);
    if (!val || val <= 0) { showToast('Nhập số đo hợp lệ'); return; }
    const mm = raw.includes('.') ? Math.round(val * 1000) : Math.round(val);
    $('manualModal').classList.add('hidden');
    applyMeasuredDistanceMm(mm, { source: 'manual' });
  };

  // Inspector actions
  $('btnInspClose').onclick = () => { canvas2d.setSelected(null); renderInspector(null); };
  $('btnInspPhoto').onclick = () => switchTab('photos');
  $('btnInspDelete').onclick = () => {
    const sel = canvas2d.state.selected;
    if (!sel || !project) return;
    pushUndo();
    if (sel.type === 'wall') {
      project.walls = project.walls.filter((w) => w.id !== sel.id);
      project.openings = project.openings.filter((o) => o.wall_id !== sel.id);
      window.TankModel.pruneOrphanNodes(project);
    } else if (sel.type === 'opening') {
      project.openings = project.openings.filter((o) => o.id !== sel.id);
    } else if (sel.type === 'column') {
      project.columns = project.columns.filter((c) => c.id !== sel.id);
    }
    canvas2d.setSelected(null);
    renderInspector(null);
    persistProject();
    canvas2d.render();
    updateRoomStats();
    updateExportSummary();
    updateDockContext();
    showToast('Đã xóa đối tượng');
  };

  // Camera buttons
  $('btnOpenCam').onclick = startCamera;
  $('btnCloseCam').onclick = stopCamera;
  $('btnTorch').onclick = toggleTorch;
  $('btnSnapPhoto').onclick = snapPhoto;

  // Projects modal
  $('btnProjects').onclick = openProjectsModal;
  $('btnProjectsClose').onclick = () => $('projectsModal').classList.add('hidden');
  $('btnNewProject').onclick = () => {
    const p = window.TankModel.createEmptyProject('Khảo sát ' + (projects.length + 1));
    projects.unshift(p);
    window.TankModel.saveAllProjects(projects);
    setActiveProject(p);
    $('projectsModal').classList.add('hidden');
    showToast('Đã tạo dự án trống mới');
  };

  // Export & Project settings
  $('inpProjectName').onchange = (e) => {
    project.name = e.target.value.trim() || 'Khảo sát mới';
    $('projectNameDisplay').textContent = project.name;
    persistProject();
  };
  $('inpDefaultHeight').onchange = (e) => {
    project.default_wall_height_mm = Math.max(500, parseInt(e.target.value, 10) || 2800);
    persistProject();
  };
  $('inpDefaultThickness').onchange = (e) => {
    project.default_wall_thickness_mm = Math.max(20, parseInt(e.target.value, 10) || 110);
    persistProject();
  };

  $('btnExportJson').onclick = () => {
    const data = window.TankExport.buildSurveyJsonV17(project);
    const fname = window.TankExport.sanitizeFilename(project.name) + '_survey.json';
    const res = window.TankExport.deliverFile(fname, 'application/json', JSON.stringify(data, null, 2));
    showToast(res.ok ? `Đã xuất ${fname}` : 'Lỗi xuất JSON: ' + res.detail);
  };

  $('btnExportDxf').onclick = () => {
    const dxf = window.TankExport.buildDxf(project);
    const fname = window.TankExport.sanitizeFilename(project.name) + '.dxf';
    const res = window.TankExport.deliverFile(fname, 'application/dxf', dxf);
    showToast(res.ok ? `Đã xuất ${fname}` : 'Lỗi xuất DXF: ' + res.detail);
  };

  $('btnImportJson').onclick = () => $('fileImportJson').click();
  $('fileImportJson').onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.walls)) {
          throw new Error('Không đúng cấu trúc survey.json');
        }
        const imported = window.TankModel.createEmptyProject(parsed.project?.name || file.name.replace(/\.json$/i, ''));
        const ceilingsMap = parsed.ceilings || {};
        imported.nodes = parsed.nodes.map((n) => {
          const cObj = ceilingsMap[n.id];
          return {
            id: n.id,
            label: n.label || '',
            x: n.x_mm ?? n.x ?? 0,
            y: n.y_mm ?? n.y ?? 0,
            ceiling_mode: n.ceiling_mode || (cObj ? cObj.mode : 'default') || 'default',
            ceiling_mm: n.ceiling_mm ?? (cObj ? cObj.height_mm : null) ?? null
          };
        });
        imported.walls = parsed.walls.map((w) => {
          const item = {
            id: w.id, a: w.a, b: w.b,
            thickness_mm: w.thickness_mm || 110,
            height_mm: w.height_mm || 2800,
            sagitta_mm: w.sagitta_mm || 0,
            measured_mm: w.measured_mm || w.length_mm || undefined,
            label: w.label || ''
          };
          if (w.sensorMeta) item.sensorMeta = w.sensorMeta;
          return item;
        });
        imported.diagonals = Array.isArray(parsed.diagonals) ? parsed.diagonals.map((d) => {
          const item = {
            id: d.id || window.TankModel.uid('d'),
            a: d.a, b: d.b,
            measured_mm: d.measured_mm
          };
          if (d.sensorMeta) item.sensorMeta = d.sensorMeta;
          return item;
        }) : [];
        imported.closure_info = parsed.closure_info || null;
        imported.openings = Array.isArray(parsed.openings) ? parsed.openings : [];
        imported.columns = Array.isArray(parsed.columns) ? parsed.columns : [];
        window.TankModel.ensureProjectIntegrity(imported);
        projects.unshift(imported);
        window.TankModel.saveAllProjects(projects);
        setActiveProject(imported);
        switchTab('2d');
        showToast('Đã nhập file survey.json thành công');
      } catch (err) {
        showToast('Lỗi đọc file: ' + err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  $('btnLoadDemo').onclick = () => {
    pushUndo();
    const demo = window.TankModel.createDemoRoom(project.name);
    demo.id = project.id;
    project = demo;
    persistProject();
    setActiveProject(project);
    switchTab('2d');
    showToast('Đã nạp phòng mẫu 4.2m x 3.6m');
  };

  $('btnClearCanvas').onclick = () => {
    pushUndo();
    project.nodes = [];
    project.walls = [];
    project.openings = [];
    project.columns = [];
    project.diagonals = [];
    project.closure_info = null;
    project.photos = [];
    persistProject();
    setActiveProject(project);
    switchTab('2d');
    showToast('Đã xóa trắng bản vẽ');
  };

  // Bridge subscriptions (Native Laser / IMU / Hardware Keys)
  window.TankBridge.on('reading', (payload) => {
    const btn = $('btnFireLaser');
    btn.classList.remove('busy');
    btn.textContent = '🔴 ĐO';
    updateHwStatusUI();
    applyMeasuredDistanceMm(payload.distanceMm, payload);
  });

  window.TankBridge.on('imu', (st) => {
    const cosVal = Math.abs(Math.cos((st.pitchDeg * Math.PI) / 180));
    $('hudImuPitch').textContent = `Nghiêng: ${st.pitchDeg.toFixed(1)}°`;
    $('hudCosFactor').textContent = `cos: ${cosVal.toFixed(3)}`;
    if (window.TankSensorGuard) {
      window.TankSensorGuard.pushSample({
        pitchDeg: st.pitchDeg,
        rollDeg: st.rollDeg,
        yawDeg: st.yawDeg
      });
    }
    updateSensorStrip();
  });

  if (window.TankSensorGuard && typeof window.TankSensorGuard.onUpdate === 'function') {
    window.TankSensorGuard.onUpdate(updateSensorStrip);
  }

  window.TankBridge.on('status', (st) => {
    updateHwStatusUI();
    if (st.state === 'error' || st.state === 'timeout') {
      const btn = $('btnFireLaser');
      btn.classList.remove('busy');
      btn.textContent = '🔴 ĐO';
      if (st.message) showToast(st.message);
    }
  });

  window.TankBridge.on('hwKey', (ev) => {
    if (ev.keyCode === 24) { // VOLUME_UP -> Fire Laser
      triggerLaserAction();
    } else if (ev.keyCode === 25) { // VOLUME_DOWN -> Quick Photo
      if (activeTab !== 'photos') {
        switchTab('photos');
        startCamera();
      } else if (camStream) {
        snapPhoto();
      } else {
        startCamera();
      }
    }
  });

  window.addEventListener('resize', () => {
    if (activeTab === '2d') canvas2d.resize();
    if (activeTab === '3d') view3d.resize();
  });

  // Boot (Light Field Theme default)
  let savedTheme = 'light';
  try { savedTheme = localStorage.getItem(THEME_KEY) || 'light'; } catch (_) {}
  applyTheme(savedTheme);
  $('hudBaseOffset').textContent = 'Bù thêm: 0 mm';
  $('btnToggleBase').textContent = 'Mốc +0';
  loadInitialProject();
  updateHwStatusUI();
  setTimeout(() => canvas2d.resize(), 60);
})();
