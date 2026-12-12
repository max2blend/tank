/* TankSurvey 2D Floorplan Editor v1.1 (Field Light/Dark, Slanted Aim Ray, Diagonal Check, Vertex Drag, Corner Angles, Sloped Ceiling Tags) */
(function (global) {
  'use strict';

  const PALETTES = {
    light: {
      bg: '#f8fafc',
      grid: '#e2e8f0',
      origin: '#94a3b8',
      roomFill: 'rgba(2, 132, 199, 0.08)',
      roomArea: '#0369a1',
      roomName: '#475569',
      wall: '#0f172a',
      wallSel: '#0284c7',
      labelBg: 'rgba(255, 255, 255, 0.94)',
      labelBgSel: '#0284c7',
      labelBorder: '#cbd5e1',
      labelBorderSel: '#0369a1',
      labelText: '#0f172a',
      labelTextSel: '#ffffff',
      angleNormal: '#64748b',
      angleSkew: '#d97706',
      diagOk: '#16a34a',
      diagWarn: '#dc2626',
      diagPending: '#7c3aed',
      nodeFill: '#0284c7',
      nodeStroke: '#ffffff',
      nodeChain: '#dc2626',
      nodeSel: '#f59e0b',
      nodeLabel: '#0f172a',
      aimRay: 'rgba(220, 38, 38, 0.78)',
      colFill: '#475569',
      colSel: '#dc2626',
      colStroke: '#ffffff',
      ceilTagBg: '#7c3aed',
      ceilTagText: '#ffffff'
    },
    dark: {
      bg: '#070b11',
      grid: '#131d2b',
      origin: '#1e3a5f',
      roomFill: 'rgba(56, 189, 248, 0.09)',
      roomArea: '#7dd3fc',
      roomName: '#94a3b8',
      wall: '#cbd5e1',
      wallSel: '#38bdf8',
      labelBg: 'rgba(15, 23, 42, 0.92)',
      labelBgSel: '#0369a1',
      labelBorder: '#334155',
      labelBorderSel: '#38bdf8',
      labelText: '#f8fafc',
      labelTextSel: '#ffffff',
      angleNormal: '#94a3b8',
      angleSkew: '#fbbf24',
      diagOk: '#4ade80',
      diagWarn: '#f87171',
      diagPending: '#c084fc',
      nodeFill: '#38bdf8',
      nodeStroke: '#0f172a',
      nodeChain: '#ff2d55',
      nodeSel: '#fbbf24',
      nodeLabel: '#e2e8f0',
      aimRay: 'rgba(255, 45, 85, 0.82)',
      colFill: '#94a3b8',
      colSel: '#ef4444',
      colStroke: '#ffffff',
      ceilTagBg: '#9333ea',
      ceilTagText: '#ffffff'
    }
  };

  function createCanvas2D(canvas, callbacks) {
    const ctx = canvas.getContext('2d');
    const state = {
      project: null,
      theme: 'light',       // 'light' | 'dark'
      tool: 'wall',         // 'wall' | 'select' | 'diagonal' | 'ceiling' | 'door' | 'window' | 'column'
      snapDeg: 90,          // 90 | 45 | 0
      panLocked: false,
      aimHeadingDeg: 0,     // compass 8-way + turnAngle
      scale: 0.06,          // px per mm
      offsetX: 60,
      offsetY: 80,
      chainNodeId: null,
      selected: null,       // { type: 'wall'|'opening'|'column'|'node', id }
      diagPickA: null,      // nodeId when picking diagonal
      diagPair: null,       // { a: nodeId, b: nodeId } active pair awaiting laser
      pointers: new Map(),
      dragging: false,
      draggingNodeId: null,
      dragNodePushedUndo: false,
      dragMoved: false,
      lastPanX: 0,
      lastPanY: 0,
      pinchDist: 0,
      pinchScale: 0.06
    };

    function pal() {
      return PALETTES[state.theme === 'dark' ? 'dark' : 'light'];
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      render();
    }

    function worldToScreen(wx, wy) {
      return {
        x: wx * state.scale + state.offsetX,
        y: wy * state.scale + state.offsetY
      };
    }

    function screenToWorld(sx, sy) {
      return {
        x: (sx - state.offsetX) / state.scale,
        y: (sy - state.offsetY) / state.scale
      };
    }

    function fitView() {
      const p = state.project;
      const rect = canvas.getBoundingClientRect();
      if (!p || !rect.width || !rect.height) return;
      if (p.nodes.length === 0 && p.columns.length === 0) {
        state.scale = 0.055;
        state.offsetX = rect.width * 0.2;
        state.offsetY = rect.height * 0.28;
        render();
        return;
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of p.nodes) {
        if (n.x < minX) minX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.x > maxX) maxX = n.x;
        if (n.y > maxY) maxY = n.y;
      }
      for (const c of p.columns) {
        if (c.x < minX) minX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.x > maxX) maxX = c.x;
        if (c.y > maxY) maxY = c.y;
      }
      const spanX = Math.max(maxX - minX, 1500);
      const spanY = Math.max(maxY - minY, 1500);
      const pad = 64;
      const availW = Math.max(rect.width - pad * 2 - 44, 120);
      const availH = Math.max(rect.height - pad * 2 - 50, 120);
      state.scale = Math.min(availW / spanX, availH / spanY, 0.22);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      state.offsetX = rect.width / 2 - cx * state.scale - 18;
      state.offsetY = rect.height / 2 - cy * state.scale - 6;
      render();
    }

    function distPointToSeg(px, py, x1, y1, x2, y2) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const l2 = dx * dx + dy * dy;
      if (l2 === 0) return { dist: Math.hypot(px - x1, py - y1), t: 0 };
      let t = ((px - x1) * dx + (py - y1) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      const projX = x1 + t * dx;
      const projY = y1 + t * dy;
      return { dist: Math.hypot(px - projX, py - projY), t };
    }

    function hitTestNode(sx, sy, tolPx) {
      const p = state.project;
      if (!p) return null;
      const tol = tolPx || 24;
      let best = null;
      let bestD = tol;
      for (const n of p.nodes) {
        const sn = worldToScreen(n.x, n.y);
        const d = Math.hypot(sx - sn.x, sy - sn.y);
        if (d < bestD) {
          bestD = d;
          best = n;
        }
      }
      return best;
    }

    function hitTest(sx, sy) {
      const p = state.project;
      if (!p) return null;
      const tolPx = 22;

      // 0. Nodes first when selecting/editing vertices
      const hitNode = hitTestNode(sx, sy, 20);
      if (hitNode && (state.tool === 'select' || state.tool === 'ceiling' || state.tool === 'diagonal')) {
        return { type: 'node', id: hitNode.id };
      }

      // 1. Columns
      for (const c of p.columns) {
        const sc = worldToScreen(c.x, c.y);
        const hw = Math.max((c.w_mm * state.scale) / 2, 14);
        const hd = Math.max((c.d_mm * state.scale) / 2, 14);
        if (Math.abs(sx - sc.x) <= hw && Math.abs(sy - sc.y) <= hd) {
          return { type: 'column', id: c.id };
        }
      }

      // 2. Openings
      for (const op of p.openings) {
        const w = p.walls.find((x) => x.id === op.wall_id);
        if (!w) continue;
        const ep = global.TankModel.wallEndpoints(p, w);
        if (!ep) continue;
        const len = global.TankModel.wallLengthMm(p, w) || 1;
        const tMid = (op.offset_mm + op.width_mm / 2) / len;
        const mx = ep.a.x + (ep.b.x - ep.a.x) * tMid;
        const my = ep.a.y + (ep.b.y - ep.a.y) * tMid;
        const sc = worldToScreen(mx, my);
        if (Math.hypot(sx - sc.x, sy - sc.y) <= 20) {
          return { type: 'opening', id: op.id };
        }
      }

      // 3. Walls
      let bestWall = null;
      let bestDist = tolPx;
      for (const w of p.walls) {
        const ep = global.TankModel.wallEndpoints(p, w);
        if (!ep) continue;
        const sa = worldToScreen(ep.a.x, ep.a.y);
        const sb = worldToScreen(ep.b.x, ep.b.y);
        const res = distPointToSeg(sx, sy, sa.x, sa.y, sb.x, sb.y);
        if (res.dist < bestDist) {
          bestDist = res.dist;
          bestWall = { type: 'wall', id: w.id, t: res.t };
        }
      }
      return bestWall;
    }

    function handleTap(sx, sy) {
      const p = state.project;
      if (!p) return;
      const wPt = screenToWorld(sx, sy);

      // Diagonal check picking tool
      if (state.tool === 'diagonal') {
        const node = hitTestNode(sx, sy, 28);
        if (!node) {
          callbacks.onToast('Chạm vào 2 đỉnh (A, B, C...) để chọn đường chéo cần đo.');
          return;
        }
        if (!state.diagPickA) {
          state.diagPickA = node.id;
          state.diagPair = null;
          callbacks.onDiagPickChange && callbacks.onDiagPickChange(state.diagPickA, null);
          callbacks.onToast(`Đã chọn đỉnh ${node.label}. Chạm đỉnh thứ 2 để đo đường chéo.`);
          render();
          return;
        }
        if (state.diagPickA === node.id) {
          state.diagPickA = null;
          state.diagPair = null;
          callbacks.onDiagPickChange && callbacks.onDiagPickChange(null, null);
          render();
          return;
        }
        const nA = global.TankModel.getNode(p, state.diagPickA);
        state.diagPair = { a: state.diagPickA, b: node.id };
        state.diagPickA = null;
        callbacks.onDiagPickChange && callbacks.onDiagPickChange(null, state.diagPair);
        callbacks.onToast(`Đường chéo ${nA ? nA.label : '?'}↔${node.label}: Bấm BẮN LASER hoặc nhập số đo.`);
        render();
        return;
      }

      // Sloped ceiling node picking tool
      if (state.tool === 'ceiling') {
        const node = hitTestNode(sx, sy, 28);
        if (!node) {
          callbacks.onToast('Chạm vào một đỉnh (A, B, C...) để gán cao độ trần xéo.');
          return;
        }
        state.selected = { type: 'node', id: node.id };
        callbacks.onSelectionChange(state.selected);
        render();
        return;
      }

      if (state.tool === 'select') {
        const hit = hitTest(sx, sy);
        state.selected = hit ? { type: hit.type, id: hit.id } : null;
        if (hit && hit.type === 'wall') {
          const wall = p.walls.find((w) => w.id === hit.id);
          if (wall) state.chainNodeId = wall.b;
        } else if (hit && hit.type === 'node') {
          state.chainNodeId = hit.id;
        }
        callbacks.onSelectionChange(state.selected);
        render();
        return;
      }

      if (state.tool === 'column') {
        callbacks.onBeforeMutate();
        const col = {
          id: global.TankModel.uid('c'),
          x: Math.round(wPt.x / 50) * 50,
          y: Math.round(wPt.y / 50) * 50,
          w_mm: 220,
          d_mm: 220,
          height_mm: p.default_wall_height_mm || 2800,
          rot_deg: 0
        };
        p.columns.push(col);
        state.selected = { type: 'column', id: col.id };
        callbacks.onMutated();
        callbacks.onSelectionChange(state.selected);
        render();
        return;
      }

      if (state.tool === 'door' || state.tool === 'window') {
        const hit = hitTest(sx, sy);
        if (!hit || hit.type !== 'wall') {
          callbacks.onToast('Chạm trực tiếp vào một đoạn tường để đặt ' + (state.tool === 'door' ? 'cửa đi' : 'cửa sổ'));
          return;
        }
        const wall = p.walls.find((w) => w.id === hit.id);
        const len = global.TankModel.wallLengthMm(p, wall);
        const width = state.tool === 'door' ? Math.min(900, Math.max(600, len - 200)) : Math.min(1400, Math.max(600, len - 200));
        const offset = Math.max(0, Math.min(Math.round(hit.t * len - width / 2), Math.max(0, len - width)));
        callbacks.onBeforeMutate();
        const op = {
          id: global.TankModel.uid('o'),
          wall_id: wall.id,
          type: state.tool,
          offset_mm: offset,
          width_mm: width,
          height_mm: state.tool === 'door' ? 2200 : 1400,
          sill_mm: state.tool === 'door' ? 0 : 900
        };
        p.openings.push(op);
        state.selected = { type: 'opening', id: op.id };
        callbacks.onMutated();
        callbacks.onSelectionChange(state.selected);
        render();
        return;
      }

      // Tool: 'wall' (Chain drawing)
      if (state.tool === 'wall') {
        const snapRad = Math.max(180, 18 / state.scale);
        if (!state.chainNodeId || !global.TankModel.getNode(p, state.chainNodeId)) {
          callbacks.onBeforeMutate();
          const near = global.TankModel.findNearbyNode(p, wPt.x, wPt.y, snapRad);
          if (near) {
            state.chainNodeId = near.id;
          } else {
            const n = {
              id: global.TankModel.uid('n'),
              x: Math.round(wPt.x / 50) * 50,
              y: Math.round(wPt.y / 50) * 50,
              ceiling_mode: 'default',
              ceiling_mm: null
            };
            p.nodes.push(n);
            global.TankModel.ensureProjectIntegrity(p);
            state.chainNodeId = n.id;
          }
          callbacks.onMutated();
          callbacks.onToast('Đã đặt điểm gốc. Chọn hướng la bàn rồi bấm ĐO (hoặc chạm điểm kế tiếp).');
          render();
          return;
        }

        const fromNode = global.TankModel.getNode(p, state.chainNodeId);
        const nearTarget = global.TankModel.findNearbyNode(p, wPt.x, wPt.y, snapRad);
        const dest = nearTarget ? { x: nearTarget.x, y: nearTarget.y } : global.TankModel.snapPoint(fromNode, wPt.x, wPt.y, state.snapDeg);
        if (Math.hypot(dest.x - fromNode.x, dest.y - fromNode.y) < 120) {
          return;
        }
        callbacks.onBeforeMutate();
        const res = global.TankModel.addWallSegment(p, fromNode.id, dest.x, dest.y, snapRad);
        if (res) {
          state.chainNodeId = res.endNode.id;
          state.selected = { type: 'wall', id: res.wall.id };
          callbacks.onMutated();
          callbacks.onSelectionChange(state.selected);
          render();
        }
      }
    }

    function onPointerDown(e) {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      state.pointers.set(e.pointerId, { x, y });

      if (state.pointers.size === 1) {
        state.dragging = true;
        state.dragMoved = false;
        state.lastPanX = x;
        state.lastPanY = y;
        state.draggingNodeId = null;
        state.dragNodePushedUndo = false;

        // Allow free vertex drag in 'select' mode when grabbing a node
        if (state.tool === 'select') {
          const hitN = hitTestNode(x, y, 22);
          if (hitN) {
            state.draggingNodeId = hitN.id;
          }
        }
      } else if (state.pointers.size === 2) {
        state.draggingNodeId = null;
        const pts = Array.from(state.pointers.values());
        state.pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        state.pinchScale = state.scale;
        state.dragMoved = true;
      }
    }

    function onPointerMove(e) {
      if (!state.pointers.has(e.pointerId)) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      state.pointers.set(e.pointerId, { x, y });

      if (state.pointers.size === 2) {
        const pts = Array.from(state.pointers.values());
        const d = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        if (state.pinchDist > 10) {
          const cx = (pts[0].x + pts[1].x) / 2;
          const cy = (pts[0].y + pts[1].y) / 2;
          const before = screenToWorld(cx, cy);
          const nextScale = Math.max(0.015, Math.min(0.4, state.pinchScale * (d / state.pinchDist)));
          state.scale = nextScale;
          state.offsetX = cx - before.x * state.scale;
          state.offsetY = cy - before.y * state.scale;
          render();
        }
        return;
      }

      if (state.dragging && state.pointers.size === 1) {
        const dx = x - state.lastPanX;
        const dy = y - state.lastPanY;
        if (Math.hypot(dx, dy) > 5) state.dragMoved = true;

        if (state.dragMoved && state.draggingNodeId && state.project) {
          const node = global.TankModel.getNode(state.project, state.draggingNodeId);
          if (node) {
            if (!state.dragNodePushedUndo) {
              callbacks.onBeforeMutate();
              state.dragNodePushedUndo = true;
            }
            const wPt = screenToWorld(x, y);
            node.x = Math.round(wPt.x / 10) * 10;
            node.y = Math.round(wPt.y / 10) * 10;
            state.lastPanX = x;
            state.lastPanY = y;
            render();
          }
          return;
        }

        if (state.dragMoved && !state.panLocked) {
          state.offsetX += dx;
          state.offsetY += dy;
          state.lastPanX = x;
          state.lastPanY = y;
          render();
        }
      }
    }

    function onPointerUp(e) {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      state.pointers.delete(e.pointerId);
      if (state.pointers.size === 0) {
        if (state.draggingNodeId && state.dragNodePushedUndo) {
          callbacks.onMutated();
          callbacks.onSelectionChange({ type: 'node', id: state.draggingNodeId });
        } else if (!state.dragMoved) {
          handleTap(x, y);
        }
        state.dragging = false;
        state.draggingNodeId = null;
        state.dragNodePushedUndo = false;
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown, { passive: false });
    canvas.addEventListener('pointermove', onPointerMove, { passive: false });
    canvas.addEventListener('pointerup', onPointerUp, { passive: false });
    canvas.addEventListener('pointercancel', onPointerUp, { passive: false });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const before = screenToWorld(cx, cy);
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      state.scale = Math.max(0.015, Math.min(0.4, state.scale * factor));
      state.offsetX = cx - before.x * state.scale;
      state.offsetY = cy - before.y * state.scale;
      render();
    }, { passive: false });

    function drawGrid(w, h, c) {
      const stepMm = state.scale < 0.03 ? 2000 : state.scale < 0.08 ? 1000 : 500;
      const stepPx = stepMm * state.scale;
      const startX = ((state.offsetX % stepPx) + stepPx) % stepPx;
      const startY = ((state.offsetY % stepPx) + stepPx) % stepPx;

      ctx.strokeStyle = c.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = startX; x < w; x += stepPx) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let y = startY; y < h; y += stepPx) {
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      const o = worldToScreen(0, 0);
      ctx.strokeStyle = c.origin;
      ctx.beginPath();
      ctx.moveTo(o.x - 10, o.y); ctx.lineTo(o.x + 10, o.y);
      ctx.moveTo(o.x, o.y - 10); ctx.lineTo(o.x, o.y + 10);
      ctx.stroke();
    }

    function render() {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (!w || !h) return;
      const c = pal();

      ctx.fillStyle = c.bg;
      ctx.fillRect(0, 0, w, h);
      drawGrid(w, h, c);

      const p = state.project;
      if (!p) return;

      // 1. Rooms fill & area labels
      const rooms = global.TankModel.computeRooms(p);
      const triAnalysis = (global.TankTriSolver && typeof global.TankTriSolver.analyze === 'function')
        ? global.TankTriSolver.analyze(p)
        : null;

      for (const r of rooms) {
        const pts = r.node_ids.map((id) => global.TankModel.getNode(p, id)).filter(Boolean);
        if (pts.length < 3) continue;
        ctx.fillStyle = c.roomFill;
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          const sp = worldToScreen(pt.x, pt.y);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.closePath();
        ctx.fill();

        const sc = worldToScreen(r.centroid.x, r.centroid.y);
        ctx.fillStyle = c.roomArea;
        ctx.font = '700 13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(r.area_m2 + ' m²', sc.x, sc.y);
        ctx.fillStyle = c.roomName;
        ctx.font = '11px sans-serif';
        ctx.fillText(r.name, sc.x, sc.y - 16);
      }

      // 1b. 3-Edge Triangle Fill Overlay in Check Mode (opacity 12%)
      if (state.tool === 'diagonal' && triAnalysis && triAnalysis.triangles.length > 0) {
        const trisToFill = (triAnalysis.lockTriangles && triAnalysis.lockTriangles.length > 0)
          ? triAnalysis.lockTriangles
          : triAnalysis.triangles;
        ctx.save();
        for (const tri of trisToFill) {
          const pts = tri.node_ids.map((nid) => global.TankModel.getNode(p, nid)).filter(Boolean);
          if (pts.length !== 3) continue;
          let fillCol = 'rgba(2, 132, 199, 0.12)'; // blue: locked
          if (!tri.valid || tri.status === 'invalid' || tri.status === 'error') {
            fillCol = 'rgba(220, 38, 38, 0.12)'; // red: invalid / >30mm
          } else if (tri.status === 'verified') {
            fillCol = 'rgba(22, 163, 74, 0.12)'; // green: verified
          } else if (tri.status === 'minor_warn') {
            fillCol = 'rgba(217, 119, 6, 0.12)'; // amber: minor_warn
          }
          ctx.fillStyle = fillCol;
          ctx.beginPath();
          const s0 = worldToScreen(pts[0].x, pts[0].y);
          const s1 = worldToScreen(pts[1].x, pts[1].y);
          const s2 = worldToScreen(pts[2].x, pts[2].y);
          ctx.moveTo(s0.x, s0.y);
          ctx.lineTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // 2. Diagonals (measured & active pending pair)
      ctx.save();
      for (const dg of p.diagonals || []) {
        const nA = global.TankModel.getNode(p, dg.a);
        const nB = global.TankModel.getNode(p, dg.b);
        if (!nA || !nB) continue;
        const sa = worldToScreen(nA.x, nA.y);
        const sb = worldToScreen(nB.x, nB.y);
        const delta = global.TankModel.diagonalDeltaMm(p, dg);
        const bad = Math.abs(delta) > 20;
        const col = bad ? c.diagWarn : c.diagOk;

        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();

        const mx = (sa.x + sb.x) / 2;
        const my = (sa.y + sb.y) / 2;
        const txt = `${nA.label}↔${nB.label} ${dg.measured_mm} (Δ${delta >= 0 ? '+' : ''}${delta})`;
        ctx.setLineDash([]);
        ctx.font = '700 10px ui-monospace, monospace';
        const tw = ctx.measureText(txt).width + 10;
        ctx.fillStyle = c.labelBg;
        ctx.fillRect(mx - tw / 2, my - 9, tw, 17);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(mx - tw / 2, my - 9, tw, 17);
        ctx.fillStyle = col;
        ctx.textAlign = 'center';
        ctx.fillText(txt, mx, my + 3);
      }

      if (state.tool === 'diagonal' && state.diagPair) {
        const nA = global.TankModel.getNode(p, state.diagPair.a);
        const nB = global.TankModel.getNode(p, state.diagPair.b);
        if (nA && nB) {
          const sa = worldToScreen(nA.x, nA.y);
          const sb = worldToScreen(nB.x, nB.y);
          ctx.strokeStyle = c.diagPending;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
          ctx.stroke();
        }
      } else if (state.tool === 'diagonal' && !state.diagPickA && triAnalysis && triAnalysis.nextSuggestion) {
        const sug = triAnalysis.nextSuggestion;
        const nA = global.TankModel.getNode(p, sug.a);
        const nB = global.TankModel.getNode(p, sug.b);
        if (nA && nB) {
          const sa = worldToScreen(nA.x, nA.y);
          const sb = worldToScreen(nB.x, nB.y);
          ctx.strokeStyle = c.diagPending;
          ctx.globalAlpha = 0.65;
          ctx.lineWidth = 1.6;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.setLineDash([]);
          const mx = (sa.x + sb.x) / 2;
          const my = (sa.y + sb.y) / 2;
          const txt = `Gợi ý ${sug.labelA}↔${sug.labelB}`;
          ctx.font = '700 10px sans-serif';
          const tw = ctx.measureText(txt).width + 10;
          ctx.fillStyle = c.labelBg;
          ctx.fillRect(mx - tw / 2, my - 9, tw, 17);
          ctx.strokeStyle = c.diagPending;
          ctx.lineWidth = 1;
          ctx.strokeRect(mx - tw / 2, my - 9, tw, 17);
          ctx.fillStyle = c.diagPending;
          ctx.textAlign = 'center';
          ctx.fillText(txt, mx, my + 3);
        }
      }
      ctx.restore();

      // 3. Compass Aim Ray (when drawing walls with compass heading)
      if (state.tool === 'wall' && state.chainNodeId) {
        const anchor = global.TankModel.getNode(p, state.chainNodeId);
        if (anchor) {
          const sa = worldToScreen(anchor.x, anchor.y);
          const rad = (state.aimHeadingDeg * Math.PI) / 180;
          const rayLen = 110;
          const ex = sa.x + Math.cos(rad) * rayLen;
          const ey = sa.y + Math.sin(rad) * rayLen;
          ctx.save();
          ctx.strokeStyle = c.aimRay;
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          // Arrow tip
          ctx.setLineDash([]);
          ctx.fillStyle = c.aimRay;
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(ex - Math.cos(rad - 0.45) * 10, ey - Math.sin(rad - 0.45) * 10);
          ctx.lineTo(ex - Math.cos(rad + 0.45) * 10, ey - Math.sin(rad + 0.45) * 10);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }

      // 4. Walls (highlight quality:'warn' or suspect edges during minor_warn/error)
      const suspectIds = new Set(
        (triAnalysis && triAnalysis.rigidity && Array.isArray(triAnalysis.rigidity.suspectEdges))
          ? triAnalysis.rigidity.suspectEdges.map((s) => s.id)
          : []
      );
      const showWarnHighlight = Boolean(
        triAnalysis && triAnalysis.rigidity &&
        (triAnalysis.rigidity.status === 'minor_warn' || triAnalysis.rigidity.status === 'error')
      );

      for (const wall of p.walls) {
        const ep = global.TankModel.wallEndpoints(p, wall);
        if (!ep) continue;
        const sa = worldToScreen(ep.a.x, ep.a.y);
        const sb = worldToScreen(ep.b.x, ep.b.y);
        const isSel = state.selected && state.selected.type === 'wall' && state.selected.id === wall.id;
        const isWarnWall = showWarnHighlight && ((wall.sensorMeta && wall.sensorMeta.quality === 'warn') || suspectIds.has(wall.id));
        const thickPx = Math.max(4, (wall.thickness_mm || 110) * state.scale);

        ctx.lineCap = 'round';
        ctx.lineWidth = isWarnWall ? thickPx + 2 : thickPx;
        ctx.strokeStyle = isSel ? c.wallSel : isWarnWall ? (triAnalysis.rigidity.status === 'error' ? c.diagWarn : c.angleSkew) : c.wall;

        ctx.beginPath();
        if (wall.sagitta_mm && Math.abs(wall.sagitta_mm) >= 5) {
          const arc = global.TankModel.computeCurvedArc(ep.a, ep.b, wall.sagitta_mm);
          if (arc) {
            const sc = worldToScreen(arc.cx, arc.cy);
            ctx.arc(sc.x, sc.y, arc.r * state.scale, arc.a1, arc.a2, arc.anticlockwise);
          } else {
            ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y);
          }
        } else {
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
        }
        ctx.stroke();

        // Dimension label
        const lenMm = global.TankModel.wallLengthMm(p, wall);
        const mx = (sa.x + sb.x) / 2;
        const my = (sa.y + sb.y) / 2;
        const photoCount = p.photos.filter((ph) => ph.wall_id === wall.id).length;
        const labelText = (lenMm / 1000).toFixed(3) + 'm' + (photoCount > 0 ? ' 📷' : '');

        ctx.font = '700 11px ui-monospace, monospace';
        const tw = ctx.measureText(labelText).width + 10;
        ctx.fillStyle = isSel ? c.labelBgSel : c.labelBg;
        ctx.fillRect(mx - tw / 2, my - 10, tw, 18);
        ctx.strokeStyle = isSel ? c.labelBorderSel : c.labelBorder;
        ctx.lineWidth = 1;
        ctx.strokeRect(mx - tw / 2, my - 10, tw, 18);
        ctx.fillStyle = isSel ? c.labelTextSel : c.labelText;
        ctx.textAlign = 'center';
        ctx.fillText(labelText, mx, my + 3);
      }

      // 5. Interior corner angles (deg) - prefer 3-edge triangle angles when locked
      const angles = (triAnalysis && triAnalysis.vertexAngles && triAnalysis.vertexAngles.length)
        ? triAnalysis.vertexAngles
        : global.TankModel.nodeInteriorAngles(p);
      ctx.font = '700 10px ui-monospace, monospace';
      ctx.textAlign = 'center';
      for (const ag of angles) {
        const sn = worldToScreen(ag.x, ag.y);
        const lx = sn.x + ag.bisectorX * 26;
        const ly = sn.y + ag.bisectorY * 26;
        const isSkew = Math.abs(ag.deg - 90) > 0.6;
        ctx.fillStyle = isSkew ? c.angleSkew : c.angleNormal;
        ctx.fillText(ag.deg.toFixed(1) + '°', lx, ly + 3);
      }

      // 6. Openings (Doors & Windows)
      for (const op of p.openings) {
        const wall = p.walls.find((w) => w.id === op.wall_id);
        if (!wall) continue;
        const ep = global.TankModel.wallEndpoints(p, wall);
        if (!ep) continue;
        const len = global.TankModel.wallLengthMm(p, wall) || 1;
        const t1 = op.offset_mm / len;
        const t2 = Math.min(1, (op.offset_mm + op.width_mm) / len);
        const p1 = worldToScreen(ep.a.x + (ep.b.x - ep.a.x) * t1, ep.a.y + (ep.b.y - ep.a.y) * t1);
        const p2 = worldToScreen(ep.a.x + (ep.b.x - ep.a.x) * t2, ep.a.y + (ep.b.y - ep.a.y) * t2);
        const isSel = state.selected && state.selected.type === 'opening' && state.selected.id === op.id;

        ctx.lineCap = 'butt';
        ctx.lineWidth = Math.max(6, (wall.thickness_mm || 110) * state.scale + 2);
        ctx.strokeStyle = op.type === 'door' ? (isSel ? '#d97706' : '#f59e0b') : (isSel ? '#0891b2' : '#06b6d4');
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }

      // 7. Columns
      for (const col of p.columns) {
        const sc = worldToScreen(col.x, col.y);
        const pw = Math.max(10, col.w_mm * state.scale);
        const pd = Math.max(10, col.d_mm * state.scale);
        const isSel = state.selected && state.selected.type === 'column' && state.selected.id === col.id;
        ctx.fillStyle = isSel ? c.colSel : c.colFill;
        ctx.fillRect(sc.x - pw / 2, sc.y - pd / 2, pw, pd);
        ctx.strokeStyle = c.colStroke;
        ctx.lineWidth = isSel ? 2 : 1;
        ctx.strokeRect(sc.x - pw / 2, sc.y - pd / 2, pw, pd);
      }

      // 8. Nodes, vertex labels (A, B, C...) & sloped ceiling height badge
      for (const n of p.nodes) {
        const sn = worldToScreen(n.x, n.y);
        const isChain = state.tool === 'wall' && n.id === state.chainNodeId;
        const isSelNode = state.selected && state.selected.type === 'node' && state.selected.id === n.id;
        const isDiagPick = state.tool === 'diagonal' && (
          n.id === state.diagPickA ||
          (state.diagPair && (n.id === state.diagPair.a || n.id === state.diagPair.b))
        );
        const r = (isChain || isSelNode || isDiagPick) ? 7.5 : 5;
        ctx.beginPath();
        ctx.arc(sn.x, sn.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isDiagPick ? c.diagPending : isSelNode ? c.nodeSel : isChain ? c.nodeChain : c.nodeFill;
        ctx.fill();
        ctx.strokeStyle = c.nodeStroke;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Vertex letter
        if (n.label) {
          ctx.font = '800 11px sans-serif';
          ctx.fillStyle = c.nodeLabel;
          ctx.textAlign = 'center';
          ctx.fillText(n.label, sn.x, sn.y - 11);
        }

        // Sloped/custom ceiling height badge
        if (n.ceiling_mode && n.ceiling_mode !== 'default' && typeof n.ceiling_mm === 'number') {
          const tag = 'Z ' + (n.ceiling_mm / 1000).toFixed(2) + 'm';
          ctx.font = '700 9px ui-monospace, monospace';
          const tw = ctx.measureText(tag).width + 8;
          ctx.fillStyle = c.ceilTagBg;
          ctx.fillRect(sn.x - tw / 2, sn.y + 10, tw, 14);
          ctx.fillStyle = c.ceilTagText;
          ctx.textAlign = 'center';
          ctx.fillText(tag, sn.x, sn.y + 20);
        }
      }
    }

    return {
      state,
      resize,
      render,
      fitView,
      setTheme(theme) {
        state.theme = theme === 'dark' ? 'dark' : 'light';
        render();
      },
      setAimHeadingDeg(deg) {
        state.aimHeadingDeg = global.TankModel.normalizeDeg360(deg);
        render();
      },
      setProject(proj) {
        state.project = proj;
        state.selected = null;
        state.diagPickA = null;
        state.diagPair = null;
        state.chainNodeId = proj.nodes.length ? proj.nodes[proj.nodes.length - 1].id : null;
        fitView();
      },
      setTool(tool) {
        state.tool = tool;
        if (tool !== 'diagonal') {
          state.diagPickA = null;
          state.diagPair = null;
        }
        render();
      },
      setSnapDeg(deg) {
        state.snapDeg = deg;
      },
      setSelected(sel) {
        state.selected = sel;
        render();
      }
    };
  }

  global.TankCanvas2D = { create: createCanvas2D };
})(window);
