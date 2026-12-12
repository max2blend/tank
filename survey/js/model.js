/* TankSurvey Data Model & Geometry Engine (jSurvey v1.7 mm compatible) */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'tanksurvey_projects_v1';
  const ACTIVE_ID_KEY = 'tanksurvey_active_id_v1';

  function uid(prefix) {
    return prefix + '_' + Math.random().toString(36).slice(2, 9);
  }

  function createEmptyProject(name) {
    const now = new Date().toISOString();
    return {
      id: uid('proj'),
      schema_version: '1.7',
      unit: 'mm',
      name: name || 'Khảo sát mới',
      created_at: now,
      updated_at: now,
      default_wall_height_mm: 2800,
      default_wall_thickness_mm: 110,
      nodes: [],      // { id, x, y } in mm
      walls: [],      // { id, a, b, thickness_mm, height_mm, sagitta_mm, label }
      openings: [],   // { id, wall_id, type: 'door'|'window', offset_mm, width_mm, height_mm, sill_mm }
      columns: [],    // { id, x, y, w_mm, d_mm, height_mm, rot_deg }
      photos: []      // { id, wall_id, dataUrl, ts, note }
    };
  }

  function createDemoRoom(name) {
    const p = createEmptyProject(name || 'Phòng mẫu 4.2m x 3.6m');
    const n1 = { id: uid('n'), x: 0, y: 0 };
    const n2 = { id: uid('n'), x: 4200, y: 0 };
    const n3 = { id: uid('n'), x: 4200, y: 3600 };
    const n4 = { id: uid('n'), x: 0, y: 3600 };
    p.nodes.push(n1, n2, n3, n4);
    const w1 = { id: uid('w'), a: n1.id, b: n2.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T1' };
    const w2 = { id: uid('w'), a: n2.id, b: n3.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T2' };
    const w3 = { id: uid('w'), a: n3.id, b: n4.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T3' };
    const w4 = { id: uid('w'), a: n4.id, b: n1.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T4' };
    p.walls.push(w1, w2, w3, w4);
    p.openings.push(
      { id: uid('o'), wall_id: w1.id, type: 'door', offset_mm: 600, width_mm: 900, height_mm: 2200, sill_mm: 0 },
      { id: uid('o'), wall_id: w2.id, type: 'window', offset_mm: 1000, width_mm: 1500, height_mm: 1400, sill_mm: 900 }
    );
    p.columns.push({ id: uid('c'), x: 4200, y: 0, w_mm: 220, d_mm: 220, height_mm: 2800, rot_deg: 0 });
    return p;
  }

  function getNode(project, id) {
    return project.nodes.find((n) => n.id === id) || null;
  }

  function wallEndpoints(project, wall) {
    const a = getNode(project, wall.a);
    const b = getNode(project, wall.b);
    if (!a || !b) return null;
    return { a, b };
  }

  function wallLengthMm(project, wall) {
    const ep = wallEndpoints(project, wall);
    if (!ep) return 0;
    return Math.round(Math.hypot(ep.b.x - ep.a.x, ep.b.y - ep.a.y));
  }

  function wallAngleRad(project, wall) {
    const ep = wallEndpoints(project, wall);
    if (!ep) return 0;
    return Math.atan2(ep.b.y - ep.a.y, ep.b.x - ep.a.x);
  }

  function snapPoint(fromNode, rawX, rawY, snapModeDeg) {
    const dx = rawX - fromNode.x;
    const dy = rawY - fromNode.y;
    const len = Math.hypot(dx, dy);
    if (len < 10) return { x: Math.round(rawX), y: Math.round(rawY) };
    if (!snapModeDeg || snapModeDeg <= 0) {
      return { x: Math.round(rawX), y: Math.round(rawY) };
    }
    const step = (snapModeDeg * Math.PI) / 180;
    const ang = Math.atan2(dy, dx);
    const snapped = Math.round(ang / step) * step;
    return {
      x: Math.round(fromNode.x + Math.cos(snapped) * len),
      y: Math.round(fromNode.y + Math.sin(snapped) * len)
    };
  }

  function findNearbyNode(project, x, y, radiusMm) {
    let best = null;
    let bestD = radiusMm;
    for (const n of project.nodes) {
      const d = Math.hypot(n.x - x, n.y - y);
      if (d <= bestD) {
        bestD = d;
        best = n;
      }
    }
    return best;
  }

  function setWallLengthMm(project, wallId, newLenMm) {
    const wall = project.walls.find((w) => w.id === wallId);
    if (!wall || newLenMm < 20) return false;
    const ep = wallEndpoints(project, wall);
    if (!ep) return false;
    const curLen = Math.hypot(ep.b.x - ep.a.x, ep.b.y - ep.a.y);
    const ang = curLen > 1 ? Math.atan2(ep.b.y - ep.a.y, ep.b.x - ep.a.x) : 0;
    ep.b.x = Math.round(ep.a.x + Math.cos(ang) * newLenMm);
    ep.b.y = Math.round(ep.a.y + Math.sin(ang) * newLenMm);
    project.updated_at = new Date().toISOString();
    return true;
  }

  function addWallSegment(project, fromNodeId, toX, toY, snapRadiusMm) {
    let a = getNode(project, fromNodeId);
    if (!a) return null;
    let b = findNearbyNode(project, toX, toY, snapRadiusMm || 220);
    if (b && b.id === a.id) return null;
    if (!b) {
      b = { id: uid('n'), x: Math.round(toX), y: Math.round(toY) };
      project.nodes.push(b);
    }
    const wall = {
      id: uid('w'),
      a: a.id,
      b: b.id,
      thickness_mm: project.default_wall_thickness_mm || 110,
      height_mm: project.default_wall_height_mm || 2800,
      sagitta_mm: 0,
      label: 'T' + (project.walls.length + 1)
    };
    project.walls.push(wall);
    project.updated_at = new Date().toISOString();
    return { wall, endNode: b };
  }

  function computeCurvedArc(a, b, sagittaMm) {
    if (!sagittaMm || Math.abs(sagittaMm) < 5) return null;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const chord = Math.hypot(dx, dy);
    if (chord < 20) return null;
    const h = Math.abs(sagittaMm);
    const r = (chord * chord) / (8 * h) + h / 2;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const nx = -dy / chord;
    const ny = dx / chord;
    const sign = sagittaMm >= 0 ? 1 : -1;
    const dCenter = r - h;
    const cx = mx - sign * nx * dCenter;
    const cy = my - sign * ny * dCenter;
    const a1 = Math.atan2(a.y - cy, a.x - cx);
    const a2 = Math.atan2(b.y - cy, b.x - cx);
    const midPt = { x: mx + sign * nx * h, y: my + sign * ny * h };
    return { cx, cy, r, a1, a2, anticlockwise: sign < 0, midPt };
  }

  // Detect simple closed polygon rooms via DFS on wall graph (for area calculation)
  function computeRooms(project) {
    if (project.walls.length < 3) return [];
    const adj = new Map();
    for (const n of project.nodes) adj.set(n.id, []);
    for (const w of project.walls) {
      if (adj.has(w.a) && adj.has(w.b)) {
        adj.get(w.a).push(w.b);
        adj.get(w.b).push(w.a);
      }
    }

    // Simple planar cycle extraction using largest/unique simple loops
    const seenKeys = new Set();
    const rooms = [];
    const maxDepth = 16;

    function canonicalKey(cycle) {
      const ids = cycle.slice();
      let minIdx = 0;
      for (let i = 1; i < ids.length; i++) {
        if (ids[i] < ids[minIdx]) minIdx = i;
      }
      const rot1 = ids.slice(minIdx).concat(ids.slice(0, minIdx));
      const rev = ids.slice().reverse();
      let minRev = 0;
      for (let i = 1; i < rev.length; i++) {
        if (rev[i] < rev[minRev]) minRev = i;
      }
      const rot2 = rev.slice(minRev).concat(rev.slice(0, minRev));
      const s1 = rot1.join('|');
      const s2 = rot2.join('|');
      return s1 < s2 ? s1 : s2;
    }

    for (const startNode of project.nodes) {
      const stack = [{ id: startNode.id, path: [startNode.id] }];
      while (stack.length) {
        const cur = stack.pop();
        if (cur.path.length > maxDepth) continue;
        const neighbors = adj.get(cur.id) || [];
        for (const nb of neighbors) {
          if (nb === startNode.id && cur.path.length >= 3) {
            const key = canonicalKey(cur.path);
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              const pts = cur.path.map((nid) => getNode(project, nid)).filter(Boolean);
              const areaMm2 = polygonAreaMm2(pts);
              if (areaMm2 > 10000) {
                const perimMm = polygonPerimeterMm(pts);
                const centroid = polygonCentroid(pts);
                rooms.push({
                  id: 'room_' + (rooms.length + 1),
                  name: 'Phòng ' + (rooms.length + 1),
                  node_ids: cur.path.slice(),
                  area_m2: +(areaMm2 / 1e6).toFixed(2),
                  perimeter_m: +(perimMm / 1000).toFixed(2),
                  centroid
                });
              }
            }
          } else if (!cur.path.includes(nb) && nb > startNode.id) {
            stack.push({ id: nb, path: cur.path.concat(nb) });
          }
        }
      }
    }
    return rooms;
  }

  function polygonAreaMm2(pts) {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i];
      const p2 = pts[(i + 1) % pts.length];
      sum += p1.x * p2.y - p2.x * p1.y;
    }
    return Math.abs(sum) / 2;
  }

  function polygonPerimeterMm(pts) {
    let p = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i];
      const p2 = pts[(i + 1) % pts.length];
      p += Math.hypot(p2.x - p1.x, p2.y - p1.y);
    }
    return p;
  }

  function polygonCentroid(pts) {
    let x = 0;
    let y = 0;
    for (const p of pts) {
      x += p.x;
      y += p.y;
    }
    return { x: x / pts.length, y: y / pts.length };
  }

  function pruneOrphanNodes(project) {
    const used = new Set();
    for (const w of project.walls) {
      used.add(w.a);
      used.add(w.b);
    }
    project.nodes = project.nodes.filter((n) => used.has(n.id));
  }

  function loadAllProjects() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveAllProjects(list) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      return true;
    } catch (_) {
      return false;
    }
  }

  function getActiveProjectId() {
    return localStorage.getItem(ACTIVE_ID_KEY) || '';
  }

  function setActiveProjectId(id) {
    localStorage.setItem(ACTIVE_ID_KEY, id);
  }

  global.TankModel = {
    uid,
    createEmptyProject,
    createDemoRoom,
    getNode,
    wallEndpoints,
    wallLengthMm,
    wallAngleRad,
    snapPoint,
    findNearbyNode,
    setWallLengthMm,
    addWallSegment,
    computeCurvedArc,
    computeRooms,
    pruneOrphanNodes,
    loadAllProjects,
    saveAllProjects,
    getActiveProjectId,
    setActiveProjectId
  };
})(window);
