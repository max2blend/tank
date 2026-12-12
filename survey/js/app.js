/* TankSurvey Main Controller */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let projects = [];
  let project = null;
  let undoStack = [];
  let activeTab = '2d';
  let extraBaseOffsetMm = 0; // 0 or 180 (Tank 3 body length)
  let pendingMultiShot = null; // { mode: 'min_scan'|'pythagoras', firstMm: number }
  let camStream = null;
  let torchOn = false;

  const canvas2d = window.TankCanvas2D.create($('canvas2d'), {
    onBeforeMutate: pushUndo,
    onMutated: () => {
      persistProject();
      updateRoomStats();
      updateExportSummary();
    },
    onSelectionChange: renderInspector,
    onToast: showToast
  });

  const view3d = window.TankView3D.create($('canvas3d'));

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function pushUndo() {
    if (!project) return;
    undoStack.push(JSON.stringify(project));
    if (undoStack.length > 30) undoStack.shift();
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
    project = p;
    undoStack = [];
    window.TankModel.setActiveProjectId(p.id);
    $('projectNameDisplay').textContent = p.name;
    $('inpProjectName').value = p.name;
    $('inpDefaultHeight').value = p.default_wall_height_mm || 2800;
    $('inpDefaultThickness').value = p.default_wall_thickness_mm || 110;
    canvas2d.setProject(p);
    view3d.setProject(p);
    renderInspector(null);
    updateRoomStats();
    renderPhotos();
    updateExportSummary();
  }

  function updateRoomStats() {
    if (!project) return;
    const rooms = window.TankModel.computeRooms(project);
    const totalArea = rooms.reduce((s, r) => s + r.area_m2, 0).toFixed(2);
    $('roomStatsPill').textContent = `${project.walls.length} tường • ${totalArea} m²`;
  }

  function updateExportSummary() {
    if (!project) return;
    const rooms = window.TankModel.computeRooms(project);
    const totalArea = rooms.reduce((s, r) => s + r.area_m2, 0).toFixed(2);
    const totalLenM = (project.walls.reduce((s, w) => s + window.TankModel.wallLengthMm(project, w), 0) / 1000).toFixed(2);
    $('exportSummaryGrid').innerHTML = `
      <div class="summary-item"><small>Số tường / Cửa</small><strong>${project.walls.length} / ${project.openings.length}</strong></div>
      <div class="summary-item"><small>Tổng diện tích</small><strong>${totalArea} m²</strong></div>
      <div class="summary-item"><small>Tổng dài tường</small><strong>${totalLenM} m</strong></div>
      <div class="summary-item"><small>Ảnh hiện trạng</small><strong>${project.photos.length} ảnh</strong></div>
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
  }

  function renderInspector(sel) {
    const bar = $('inspectorBar');
    const fields = $('inspectorFields');
    if (!sel || !project) {
      bar.classList.add('hidden');
      $('photoTargetBadge').textContent = 'Chưa chọn tường';
      return;
    }

    if (sel.type === 'wall') {
      const wall = project.walls.find((w) => w.id === sel.id);
      if (!wall) { bar.classList.add('hidden'); return; }
      const len = window.TankModel.wallLengthMm(project, wall);
      $('inspectorTitle').textContent = `Tường ${wall.label || ''} (${len} mm)`;
      $('photoTargetBadge').textContent = `Tường ${wall.label || wall.id}`;
      $('btnInspPhoto').classList.remove('hidden');
      fields.innerHTML = `
        <label>Chiều dài (mm)<input type="number" id="fWallLen" value="${len}" min="50" step="10" /></label>
        <label>Cao trần (mm)<input type="number" id="fWallH" value="${wall.height_mm || 2800}" min="300" step="10" /></label>
        <label>Độ dày (mm)<input type="number" id="fWallT" value="${wall.thickness_mm || 110}" min="20" step="10" /></label>
        <label>Độ cong sagitta (mm)<input type="number" id="fWallSag" value="${wall.sagitta_mm || 0}" step="20" /></label>
      `;
      $('fWallLen').onchange = (e) => {
        const v = parseInt(e.target.value, 10);
        if (v >= 50) {
          pushUndo();
          window.TankModel.setWallLengthMm(project, wall.id, v);
          persistProject();
          canvas2d.render();
          updateRoomStats();
          updateExportSummary();
        }
      };
      $('fWallH').onchange = (e) => {
        const v = parseInt(e.target.value, 10);
        if (v >= 300) { pushUndo(); wall.height_mm = v; persistProject(); }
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
    const pitchDeg = (meta && typeof meta.pitchDeg === 'number') ? meta.pitchDeg : window.TankBridge.state.pitchDeg;
    const adjustedRaw = Math.round(rawMm + extraBaseOffsetMm);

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
      commitFinalDistanceMm(resultMm, 'wall');
      return;
    }

    pendingMultiShot = null;
    let finalMm = adjustedRaw;
    if (mode === 'tilt_horiz') {
      const cosVal = Math.max(0.1, Math.abs(Math.cos((pitchDeg * Math.PI) / 180)));
      finalMm = Math.round(adjustedRaw * cosVal);
      showToast(`Bù góc ${pitchDeg.toFixed(1)}°: ${adjustedRaw} -> ${finalMm} mm`);
    }

    if (mode === 'ceiling') {
      commitFinalDistanceMm(finalMm, 'ceiling');
    } else {
      commitFinalDistanceMm(finalMm, 'wall');
    }
  }

  function commitFinalDistanceMm(distMm, targetKind) {
    $('hudDistVal').innerHTML = `${(distMm / 1000).toFixed(3)} <small>m</small>`;
    if (!project || distMm < 20) return;

    if (targetKind === 'ceiling') {
      pushUndo();
      const sel = canvas2d.state.selected;
      if (sel && sel.type === 'wall') {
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
      renderInspector(canvas2d.state.selected);
      if (activeTab === '3d') view3d.render();
      return;
    }

    const sel = canvas2d.state.selected;
    if (sel && sel.type === 'wall') {
      pushUndo();
      window.TankModel.setWallLengthMm(project, sel.id, distMm);
      persistProject();
      canvas2d.render();
      renderInspector(sel);
      updateRoomStats();
      updateExportSummary();
      showToast(`Đã gán chiều dài tường: ${distMm} mm`);
      return;
    }

    // No wall selected -> append new wall from chainNodeId (or origin)
    pushUndo();
    let startNode = canvas2d.state.chainNodeId ? window.TankModel.getNode(project, canvas2d.state.chainNodeId) : null;
    if (!startNode) {
      startNode = { id: window.TankModel.uid('n'), x: 0, y: 0 };
      project.nodes.push(startNode);
    }
    // Use 90-degree clockwise turn from last wall if available, else +X
    let heading = 0;
    if (project.walls.length > 0) {
      const lastW = project.walls[project.walls.length - 1];
      heading = window.TankModel.wallAngleRad(project, lastW) + Math.PI / 2;
    }
    const tx = Math.round(startNode.x + Math.cos(heading) * distMm);
    const ty = Math.round(startNode.y + Math.sin(heading) * distMm);
    const res = window.TankModel.addWallSegment(project, startNode.id, tx, ty, 120);
    if (res) {
      canvas2d.state.chainNodeId = res.endNode.id;
      canvas2d.setSelected({ type: 'wall', id: res.wall.id });
      persistProject();
      renderInspector(canvas2d.state.selected);
      updateRoomStats();
      updateExportSummary();
      canvas2d.fitView();
      showToast(`Đã dựng tường ${res.wall.label}: ${distMm} mm`);
    }
  }

  function triggerLaserAction() {
    const btn = $('btnFireLaser');
    const res = window.TankBridge.triggerLaser('distance');
    if (res.started) {
      btn.classList.add('busy');
      btn.textContent = '⏳ ĐANG ĐO...';
      $('bridgeDot').className = 'brand-dot firing';
      showToast('Đang kích cụm laser 8849 Tank 3...');
      setTimeout(() => {
        btn.classList.remove('busy');
        btn.textContent = '🔴 BẮN LASER';
        updateHwStatusUI();
      }, 8500);
    } else {
      // Web mode -> open quick manual / simulator modal
      openManualModal();
    }
  }

  function openManualModal() {
    $('inpManualDist').value = '';
    $('manualModal').classList.remove('hidden');
    setTimeout(() => $('inpManualDist').focus(), 80);
  }

  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.view-pane').forEach((p) => p.classList.remove('active'));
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
          <small>${p.walls.length} tường • ${p.photos.length} ảnh</small>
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
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      canvas2d.setTool(btn.dataset.tool);
    };
  });

  $('btnCycleSnap').onclick = () => {
    const next = canvas2d.state.snapDeg === 90 ? 45 : canvas2d.state.snapDeg === 45 ? 0 : 90;
    canvas2d.setSnapDeg(next);
    $('snapLabel').textContent = next === 0 ? 'Tự do' : next + '°';
    showToast('Bắt góc: ' + (next === 0 ? 'Tự do' : next + '°'));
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
    const prev = JSON.parse(undoStack.pop());
    project = prev;
    persistProject();
    canvas2d.setProject(project);
    renderInspector(null);
    updateRoomStats();
    updateExportSummary();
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
        imported.nodes = parsed.nodes.map((n) => ({ id: n.id, x: n.x_mm ?? n.x ?? 0, y: n.y_mm ?? n.y ?? 0 }));
        imported.walls = parsed.walls.map((w) => ({
          id: w.id, a: w.a, b: w.b,
          thickness_mm: w.thickness_mm || 110,
          height_mm: w.height_mm || 2800,
          sagitta_mm: w.sagitta_mm || 0,
          label: w.label || ''
        }));
        imported.openings = Array.isArray(parsed.openings) ? parsed.openings : [];
        imported.columns = Array.isArray(parsed.columns) ? parsed.columns : [];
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
    btn.textContent = '🔴 BẮN LASER';
    updateHwStatusUI();
    applyMeasuredDistanceMm(payload.distanceMm, payload);
  });

  window.TankBridge.on('imu', (st) => {
    const cosVal = Math.abs(Math.cos((st.pitchDeg * Math.PI) / 180));
    $('hudImuPitch').textContent = `Nghiêng: ${st.pitchDeg.toFixed(1)}°`;
    $('hudCosFactor').textContent = `cos: ${cosVal.toFixed(3)}`;
  });

  window.TankBridge.on('status', (st) => {
    updateHwStatusUI();
    if (st.state === 'error' || st.state === 'timeout') {
      const btn = $('btnFireLaser');
      btn.classList.remove('busy');
      btn.textContent = '🔴 BẮN LASER';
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

  // Boot
  $('hudBaseOffset').textContent = 'Bù thêm: 0 mm';
  $('btnToggleBase').textContent = 'Mốc +0';
  loadInitialProject();
  updateHwStatusUI();
  setTimeout(() => canvas2d.resize(), 60);
})();
