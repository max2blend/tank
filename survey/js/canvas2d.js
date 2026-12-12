/* TankSurvey 2D Floorplan Editor (High-FPS Canvas, 1-hand touch, Lock Pan) */
(function (global) {
  'use strict';

  function createCanvas2D(canvas, callbacks) {
    const ctx = canvas.getContext('2d');
    const state = {
      project: null,
      tool: 'wall',        // 'wall' | 'select' | 'door' | 'window' | 'column'
      snapDeg: 90,         // 90 | 45 | 0
      panLocked: false,
      scale: 0.06,         // px per mm
      offsetX: 60,
      offsetY: 80,
      chainNodeId: null,   // active start node when drawing wall chain
      selected: null,      // { type: 'wall'|'opening'|'column', id }
      pointers: new Map(),
      dragging: false,
      dragMoved: false,
      lastPanX: 0,
      lastPanY: 0,
      pinchDist: 0,
      pinchScale: 0.06,
      previewPt: null      // world { x, y } while dragging new wall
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
        state.offsetY = rect.height * 0.25;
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
      const pad = 70;
      const availW = Math.max(rect.width - pad * 2 - 40, 120);
      const availH = Math.max(rect.height - pad * 2 - 60, 120);
      state.scale = Math.min(availW / spanX, availH / spanY, 0.2);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      state.offsetX = rect.width / 2 - cx * state.scale - 16;
      state.offsetY = rect.height / 2 - cy * state.scale - 12;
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

    function hitTest(sx, sy) {
      const p = state.project;
      if (!p) return null;
      const tolPx = 22;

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

      if (state.tool === 'select') {
        const hit = hitTest(sx, sy);
        state.selected = hit ? { type: hit.type, id: hit.id } : null;
        if (hit && hit.type === 'wall') {
          const wall = p.walls.find((w) => w.id === hit.id);
          if (wall) state.chainNodeId = wall.b;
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
            const n = { id: global.TankModel.uid('n'), x: Math.round(wPt.x / 50) * 50, y: Math.round(wPt.y / 50) * 50 };
            p.nodes.push(n);
            state.chainNodeId = n.id;
          }
          callbacks.onMutated();
          callbacks.onToast('Đã đặt điểm gốc. Chạm điểm tiếp theo để vẽ tường (hoặc bấm Bắn Laser).');
          render();
          return;
        }

        const fromNode = global.TankModel.getNode(p, state.chainNodeId);
        const nearTarget = global.TankModel.findNearbyNode(p, wPt.x, wPt.y, snapRad);
        let dest = nearTarget ? { x: nearTarget.x, y: nearTarget.y } : global.TankModel.snapPoint(fromNode, wPt.x, wPt.y, state.snapDeg);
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
      } else if (state.pointers.size === 2) {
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
        if (state.dragMoved) {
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
        if (!state.dragMoved) {
          handleTap(x, y);
        }
        state.dragging = false;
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

    function drawGrid(w, h) {
      const stepMm = state.scale < 0.03 ? 2000 : state.scale < 0.08 ? 1000 : 500;
      const stepPx = stepMm * state.scale;
      const startX = ((state.offsetX % stepPx) + stepPx) % stepPx;
      const startY = ((state.offsetY % stepPx) + stepPx) % stepPx;

      ctx.strokeStyle = '#131d2b';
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

      // Origin crosshair
      const o = worldToScreen(0, 0);
      ctx.strokeStyle = '#1e3a5f';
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

      ctx.fillStyle = '#070b11';
      ctx.fillRect(0, 0, w, h);
      drawGrid(w, h);

      const p = state.project;
      if (!p) return;

      // 1. Rooms fill & area labels
      const rooms = global.TankModel.computeRooms(p);
      for (const r of rooms) {
        const pts = r.node_ids.map((id) => global.TankModel.getNode(p, id)).filter(Boolean);
        if (pts.length < 3) continue;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.09)';
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          const sp = worldToScreen(pt.x, pt.y);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.closePath();
        ctx.fill();

        const sc = worldToScreen(r.centroid.x, r.centroid.y);
        ctx.fillStyle = '#7dd3fc';
        ctx.font = '700 13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(r.area_m2 + ' m²', sc.x, sc.y);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '11px sans-serif';
        ctx.fillText(r.name, sc.x, sc.y - 16);
      }

      // 2. Walls
      for (const wall of p.walls) {
        const ep = global.TankModel.wallEndpoints(p, wall);
        if (!ep) continue;
        const sa = worldToScreen(ep.a.x, ep.a.y);
        const sb = worldToScreen(ep.b.x, ep.b.y);
        const isSel = state.selected && state.selected.type === 'wall' && state.selected.id === wall.id;
        const thickPx = Math.max(4, (wall.thickness_mm || 110) * state.scale);

        ctx.lineCap = 'round';
        ctx.lineWidth = thickPx;
        ctx.strokeStyle = isSel ? '#38bdf8' : '#cbd5e1';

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
        ctx.fillStyle = isSel ? '#0369a1' : 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(mx - tw / 2, my - 10, tw, 18);
        ctx.strokeStyle = isSel ? '#38bdf8' : '#334155';
        ctx.lineWidth = 1;
        ctx.strokeRect(mx - tw / 2, my - 10, tw, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.fillText(labelText, mx, my + 3);
      }

      // 3. Openings (Doors & Windows)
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
        ctx.strokeStyle = op.type === 'door' ? (isSel ? '#fbbf24' : '#f59e0b') : (isSel ? '#22d3ee' : '#06b6d4');
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }

      // 4. Columns
      for (const c of p.columns) {
        const sc = worldToScreen(c.x, c.y);
        const pw = Math.max(10, c.w_mm * state.scale);
        const pd = Math.max(10, c.d_mm * state.scale);
        const isSel = state.selected && state.selected.type === 'column' && state.selected.id === c.id;
        ctx.fillStyle = isSel ? '#ef4444' : '#94a3b8';
        ctx.fillRect(sc.x - pw / 2, sc.y - pd / 2, pw, pd);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = isSel ? 2 : 1;
        ctx.strokeRect(sc.x - pw / 2, sc.y - pd / 2, pw, pd);
      }

      // 5. Nodes & Active Chain Anchor
      for (const n of p.nodes) {
        const sn = worldToScreen(n.x, n.y);
        const isChain = state.tool === 'wall' && n.id === state.chainNodeId;
        ctx.beginPath();
        ctx.arc(sn.x, sn.y, isChain ? 7 : 4, 0, Math.PI * 2);
        ctx.fillStyle = isChain ? '#ff2d55' : '#38bdf8';
        ctx.fill();
        if (isChain) {
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
    }

    return {
      state,
      resize,
      render,
      fitView,
      setProject(proj) {
        state.project = proj;
        state.selected = null;
        state.chainNodeId = proj.nodes.length ? proj.nodes[proj.nodes.length - 1].id : null;
        fitView();
      },
      setTool(tool) {
        state.tool = tool;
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
