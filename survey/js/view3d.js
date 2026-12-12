/* TankSurvey Offline 3D Perspective Orbit Viewer (Zero CDN, 60 FPS on Mali-G610) */
(function (global) {
  'use strict';

  function createView3D(canvas) {
    const ctx = canvas.getContext('2d');
    const state = {
      project: null,
      yaw: 0.65,
      pitch: 0.58,
      dist: 9500,
      targetX: 2000,
      targetY: 1800,
      targetZ: 1200,
      pointers: new Map(),
      lastX: 0,
      lastY: 0,
      pinchDist: 0,
      pinchBase: 9500
    };

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      render();
    }

    function resetCamera() {
      const p = state.project;
      state.yaw = 0.65;
      state.pitch = 0.58;
      if (p && p.nodes.length > 0) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const n of p.nodes) {
          if (n.x < minX) minX = n.x;
          if (n.x > maxX) maxX = n.x;
          if (n.y < minY) minY = n.y;
          if (n.y > maxY) maxY = n.y;
        }
        state.targetX = (minX + maxX) / 2;
        state.targetY = (minY + maxY) / 2;
        state.targetZ = (p.default_wall_height_mm || 2800) * 0.45;
        state.dist = Math.max(5500, Math.hypot(maxX - minX, maxY - minY) * 1.75);
      } else {
        state.targetX = 2000;
        state.targetY = 1800;
        state.targetZ = 1200;
        state.dist = 9500;
      }
      render();
    }

    function project(x, y, z, w, h) {
      // Translate relative to target
      const rx = x - state.targetX;
      const ry = y - state.targetY;
      const rz = z - state.targetZ;

      // Rotate around Z (yaw)
      const cy = Math.cos(state.yaw);
      const sy = Math.sin(state.yaw);
      const x1 = rx * cy - ry * sy;
      const y1 = rx * sy + ry * cy;
      const z1 = rz;

      // Rotate around X (pitch)
      const cp = Math.cos(state.pitch);
      const sp = Math.sin(state.pitch);
      const y2 = y1 * cp - z1 * sp;
      const z2 = y1 * sp + z1 * cp;

      const depth = state.dist - y2;
      if (depth < 200) return null;
      const fov = Math.min(w, h) * 1.15;
      return {
        sx: w / 2 + (x1 * fov) / depth,
        sy: h / 2 - (z2 * fov) / depth,
        depth
      };
    }

    function render() {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (!w || !h) return;

      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#09111d');
      grad.addColorStop(1, '#04070c');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const p = state.project;
      if (!p) return;

      // Floor grid
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.lineWidth = 1;
      const gMin = -2000, gMax = 8000, gStep = 1000;
      ctx.beginPath();
      for (let gx = gMin; gx <= gMax; gx += gStep) {
        const a = project(gx, gMin, 0, w, h);
        const b = project(gx, gMax, 0, w, h);
        if (a && b) { ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); }
      }
      for (let gy = gMin; gy <= gMax; gy += gStep) {
        const a = project(gMin, gy, 0, w, h);
        const b = project(gMax, gy, 0, w, h);
        if (a && b) { ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); }
      }
      ctx.stroke();

      const quads = [];

      // Room floors
      const rooms = global.TankModel.computeRooms(p);
      for (const r of rooms) {
        const pts = r.node_ids.map((id) => global.TankModel.getNode(p, id)).filter(Boolean);
        const projPts = pts.map((pt) => project(pt.x, pt.y, 0, w, h));
        if (projPts.every(Boolean)) {
          const avgD = projPts.reduce((s, q) => s + q.depth, 0) / projPts.length;
          quads.push({
            pts: projPts,
            depth: avgD + 500,
            fill: 'rgba(14, 116, 144, 0.22)',
            stroke: 'rgba(56, 189, 248, 0.35)'
          });
        }
      }

      // Walls as 3D quads
      for (const wall of p.walls) {
        const ep = global.TankModel.wallEndpoints(p, wall);
        if (!ep) continue;
        const wh = wall.height_mm || p.default_wall_height_mm || 2800;
        const hasPhoto = p.photos.some((ph) => ph.wall_id === wall.id);
        const p1 = project(ep.a.x, ep.a.y, 0, w, h);
        const p2 = project(ep.b.x, ep.b.y, 0, w, h);
        const p3 = project(ep.b.x, ep.b.y, wh, w, h);
        const p4 = project(ep.a.x, ep.a.y, wh, w, h);
        if (p1 && p2 && p3 && p4) {
          const avgD = (p1.depth + p2.depth + p3.depth + p4.depth) / 4;
          const ang = Math.atan2(ep.b.y - ep.a.y, ep.b.x - ep.a.x);
          const shade = Math.round(52 + Math.abs(Math.cos(ang + 0.6)) * 38);
          quads.push({
            pts: [p1, p2, p3, p4],
            depth: avgD,
            fill: hasPhoto ? `rgba(34, 197, 94, 0.45)` : `rgba(${shade}, ${shade + 22}, ${shade + 48}, 0.78)`,
            stroke: hasPhoto ? '#4ade80' : '#94a3b8'
          });
        }

        // Openings on wall
        const ops = p.openings.filter((o) => o.wall_id === wall.id);
        const len = global.TankModel.wallLengthMm(p, wall) || 1;
        for (const op of ops) {
          const t1 = op.offset_mm / len;
          const t2 = Math.min(1, (op.offset_mm + op.width_mm) / len);
          const x1 = ep.a.x + (ep.b.x - ep.a.x) * t1;
          const y1 = ep.a.y + (ep.b.y - ep.a.y) * t1;
          const x2 = ep.a.x + (ep.b.x - ep.a.x) * t2;
          const y2 = ep.a.y + (ep.b.y - ep.a.y) * t2;
          const z1 = op.sill_mm || 0;
          const z2 = z1 + (op.height_mm || 2100);
          const q1 = project(x1, y1, z1, w, h);
          const q2 = project(x2, y2, z1, w, h);
          const q3 = project(x2, y2, z2, w, h);
          const q4 = project(x1, y1, z2, w, h);
          if (q1 && q2 && q3 && q4) {
            const avgD = (q1.depth + q2.depth + q3.depth + q4.depth) / 4 - 20;
            quads.push({
              pts: [q1, q2, q3, q4],
              depth: avgD,
              fill: op.type === 'door' ? 'rgba(245, 158, 11, 0.72)' : 'rgba(6, 182, 212, 0.65)',
              stroke: '#f8fafc'
            });
          }
        }
      }

      // Columns
      for (const c of p.columns) {
        const hw = (c.w_mm || 220) / 2;
        const hd = (c.d_mm || 220) / 2;
        const ch = c.height_mm || p.default_wall_height_mm || 2800;
        const corners = [
          [c.x - hw, c.y - hd],
          [c.x + hw, c.y - hd],
          [c.x + hw, c.y + hd],
          [c.x - hw, c.y + hd]
        ];
        for (let i = 0; i < 4; i++) {
          const a = corners[i];
          const b = corners[(i + 1) % 4];
          const p1 = project(a[0], a[1], 0, w, h);
          const p2 = project(b[0], b[1], 0, w, h);
          const p3 = project(b[0], b[1], ch, w, h);
          const p4 = project(a[0], a[1], ch, w, h);
          if (p1 && p2 && p3 && p4) {
            quads.push({
              pts: [p1, p2, p3, p4],
              depth: (p1.depth + p2.depth + p3.depth + p4.depth) / 4,
              fill: 'rgba(239, 68, 68, 0.75)',
              stroke: '#fecaca'
            });
          }
        }
      }

      // Painter's algorithm (far to near)
      quads.sort((a, b) => b.depth - a.depth);
      for (const q of quads) {
        ctx.beginPath();
        q.pts.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.sx, pt.sy);
          else ctx.lineTo(pt.sx, pt.sy);
        });
        ctx.closePath();
        ctx.fillStyle = q.fill;
        ctx.fill();
        ctx.strokeStyle = q.stroke;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (state.pointers.size === 1) {
        state.lastX = e.clientX;
        state.lastY = e.clientY;
      } else if (state.pointers.size === 2) {
        const pts = Array.from(state.pointers.values());
        state.pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        state.pinchBase = state.dist;
      }
    }, { passive: false });

    canvas.addEventListener('pointermove', (e) => {
      if (!state.pointers.has(e.pointerId)) return;
      e.preventDefault();
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (state.pointers.size === 2) {
        const pts = Array.from(state.pointers.values());
        const d = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        if (state.pinchDist > 10) {
          state.dist = Math.max(2500, Math.min(28000, state.pinchBase * (state.pinchDist / d)));
          render();
        }
      } else if (state.pointers.size === 1) {
        const dx = e.clientX - state.lastX;
        const dy = e.clientY - state.lastY;
        state.yaw += dx * 0.008;
        state.pitch = Math.max(0.1, Math.min(1.45, state.pitch + dy * 0.008));
        state.lastX = e.clientX;
        state.lastY = e.clientY;
        render();
      }
    }, { passive: false });

    const onUp = (e) => state.pointers.delete(e.pointerId);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    return {
      resize,
      render,
      resetCamera,
      setProject(proj) {
        state.project = proj;
        resetCamera();
      }
    };
  }

  global.TankView3D = { create: createView3D };
})(window);
