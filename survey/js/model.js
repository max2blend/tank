/* TankSurvey Data Model & Geometry Engine v1.1 (jSurvey v1.7 mm compatible + Slanted Wall Solver + Sloped Ceiling) */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'tanksurvey_projects_v1';
  const ACTIVE_ID_KEY = 'tanksurvey_active_id_v1';

  function uid(prefix) {
    return prefix + '_' + Math.random().toString(36).slice(2, 9);
  }

  function indexToNodeLabel(idx) {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (idx < 26) return letters[idx];
    return letters[idx % 26] + Math.floor(idx / 26);
  }

  function normalizeDeg360(deg) {
    let d = deg % 360;
    if (d < 0) d += 360;
    return Math.round(d * 10) / 10;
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
      nodes: [],      // { id, x, y, label, ceiling_mm?, ceiling_mode?: 'default'|'flat'|'step'|'slope' }
      walls: [],      // { id, a, b, thickness_mm, height_mm, sagitta_mm, label, measured_mm? }
      openings: [],   // { id, wall_id, type: 'door'|'window', offset_mm, width_mm, height_mm, sill_mm }
      columns: [],    // { id, x, y, w_mm, d_mm, height_mm, rot_deg }
      diagonals: [],  // { id, a, b, measured_mm }
      closure_info: null,
      photos: []      // { id, wall_id, dataUrl, ts, note }
    };
  }

  function ensureProjectIntegrity(project) {
    if (!project) return project;
    if (!Array.isArray(project.nodes)) project.nodes = [];
    if (!Array.isArray(project.walls)) project.walls = [];
    if (!Array.isArray(project.openings)) project.openings = [];
    if (!Array.isArray(project.columns)) project.columns = [];
    if (!Array.isArray(project.diagonals)) project.diagonals = [];
    if (!Array.isArray(project.photos)) project.photos = [];
    if (typeof project.default_wall_height_mm !== 'number') project.default_wall_height_mm = 2800;
    if (typeof project.default_wall_thickness_mm !== 'number') project.default_wall_thickness_mm = 110;

    const usedLabels = new Set();
    for (const n of project.nodes) {
      if (n.label) usedLabels.add(n.label);
      if (!n.ceiling_mode) n.ceiling_mode = (typeof n.ceiling_mm === 'number' && n.ceiling_mm > 0) ? 'slope' : 'default';
    }
    let nextIdx = 0;
    for (const n of project.nodes) {
      if (!n.label) {
        let lbl = indexToNodeLabel(nextIdx++);
        while (usedLabels.has(lbl)) lbl = indexToNodeLabel(nextIdx++);
        n.label = lbl;
        usedLabels.add(lbl);
      }
    }
    return project;
  }

  function createDemoRoom(name) {
    const p = createEmptyProject(name || 'Phòng mẫu 4.2m x 3.6m');
    const n1 = { id: uid('n'), x: 0, y: 0, label: 'A', ceiling_mode: 'default', ceiling_mm: null };
    const n2 = { id: uid('n'), x: 4200, y: 0, label: 'B', ceiling_mode: 'default', ceiling_mm: null };
    const n3 = { id: uid('n'), x: 4200, y: 3600, label: 'C', ceiling_mode: 'default', ceiling_mm: null };
    const n4 = { id: uid('n'), x: 0, y: 3600, label: 'D', ceiling_mode: 'default', ceiling_mm: null };
    p.nodes.push(n1, n2, n3, n4);
    const w1 = { id: uid('w'), a: n1.id, b: n2.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T1', measured_mm: 4200 };
    const w2 = { id: uid('w'), a: n2.id, b: n3.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T2', measured_mm: 3600 };
    const w3 = { id: uid('w'), a: n3.id, b: n4.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T3', measured_mm: 4200 };
    const w4 = { id: uid('w'), a: n4.id, b: n1.id, thickness_mm: 110, height_mm: 2800, sagitta_mm: 0, label: 'T4', measured_mm: 3600 };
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

  function wallAngleDeg(project, wall) {
    const rad = wallAngleRad(project, wall);
    return normalizeDeg360((rad * 180) / Math.PI);
  }

  function getNodeCeilingMm(project, node, fallbackHeightMm) {
    if (node && node.ceiling_mode && node.ceiling_mode !== 'default' && typeof node.ceiling_mm === 'number' && node.ceiling_mm >= 300) {
      return node.ceiling_mm;
    }
    return fallbackHeightMm || (project && project.default_wall_height_mm) || 2800;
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
    wall.measured_mm = Math.round(newLenMm);
    project.updated_at = new Date().toISOString();
    return true;
  }

  function setWallAngleDeg(project, wallId, newAngleDeg) {
    const wall = project.walls.find((w) => w.id === wallId);
    if (!wall || !Number.isFinite(newAngleDeg)) return false;
    const ep = wallEndpoints(project, wall);
    if (!ep) return false;
    const curLen = Math.hypot(ep.b.x - ep.a.x, ep.b.y - ep.a.y);
    if (curLen < 20) return false;
    const rad = (newAngleDeg * Math.PI) / 180;
    ep.b.x = Math.round(ep.a.x + Math.cos(rad) * curLen);
    ep.b.y = Math.round(ep.a.y + Math.sin(rad) * curLen);
    project.updated_at = new Date().toISOString();
    return true;
  }

  function nextNodeLabel(project) {
    const used = new Set(project.nodes.map((n) => n.label).filter(Boolean));
    let idx = 0;
    while (used.has(indexToNodeLabel(idx))) idx++;
    return indexToNodeLabel(idx);
  }

  function addWallSegment(project, fromNodeId, toX, toY, snapRadiusMm, explicitMeasuredMm, sensorMeta) {
    ensureProjectIntegrity(project);
    const a = getNode(project, fromNodeId);
    if (!a) return null;
    let b = findNearbyNode(project, toX, toY, snapRadiusMm || 220);
    if (b && b.id === a.id) return null;
    if (!b) {
      b = {
        id: uid('n'),
        x: Math.round(toX),
        y: Math.round(toY),
        label: nextNodeLabel(project),
        ceiling_mode: 'default',
        ceiling_mm: null
      };
      project.nodes.push(b);
    }
    const geomLen = Math.round(Math.hypot(b.x - a.x, b.y - a.y));
    const wall = {
      id: uid('w'),
      a: a.id,
      b: b.id,
      thickness_mm: project.default_wall_thickness_mm || 110,
      height_mm: project.default_wall_height_mm || 2800,
      sagitta_mm: 0,
      label: 'T' + (project.walls.length + 1),
      measured_mm: (typeof explicitMeasuredMm === 'number' && explicitMeasuredMm >= 20) ? Math.round(explicitMeasuredMm) : geomLen
    };
    if (sensorMeta) wall.sensorMeta = sensorMeta;
    project.walls.push(wall);
    project.updated_at = new Date().toISOString();
    return { wall, endNode: b };
  }

  // Diagonal check management
  function diagonalCurrentMm(project, diag) {
    const a = getNode(project, diag.a);
    const b = getNode(project, diag.b);
    if (!a || !b) return 0;
    return Math.round(Math.hypot(b.x - a.x, b.y - a.y));
  }

  function diagonalDeltaMm(project, diag) {
    const cur = diagonalCurrentMm(project, diag);
    return Math.round(cur - (diag.measured_mm || 0));
  }

  function addOrUpdateDiagonal(project, nodeIdA, nodeIdB, measuredMm, sensorMeta) {
    ensureProjectIntegrity(project);
    if (!nodeIdA || !nodeIdB || nodeIdA === nodeIdB || !measuredMm || measuredMm < 20) return null;
    const existing = project.diagonals.find((d) =>
      (d.a === nodeIdA && d.b === nodeIdB) || (d.a === nodeIdB && d.b === nodeIdA)
    );
    let diag = existing;
    if (diag) {
      diag.measured_mm = Math.round(measuredMm);
      if (sensorMeta) diag.sensorMeta = sensorMeta;
    } else {
      diag = { id: uid('d'), a: nodeIdA, b: nodeIdB, measured_mm: Math.round(measuredMm) };
      if (sensorMeta) diag.sensorMeta = sensorMeta;
      project.diagonals.push(diag);
    }
    project.updated_at = new Date().toISOString();
    return {
      diagonal: diag,
      currentMm: diagonalCurrentMm(project, diag),
      deltaMm: diagonalDeltaMm(project, diag)
    };
  }

  // Slanted-wall / room distortion solver (jSurvey U() equivalent: 200-iter distance relaxation)
  function solveDiagonals(project, options) {
    ensureProjectIntegrity(project);
    const opts = options || {};
    const iterations = opts.iterations || 200;
    const wEdge = opts.edgeWeight || 0.5;
    const wDiag = opts.diagWeight || 0.25;

    if (project.nodes.length < 3 || project.walls.length < 2 || project.diagonals.length === 0) {
      return { ok: false, reason: 'Cần ít nhất 1 đường chéo đã đo để cân chỉnh.' };
    }

    const pos = new Map();
    for (const n of project.nodes) {
      pos.set(n.id, { x: n.x, y: n.y });
    }

    const wallConstraints = [];
    for (const w of project.walls) {
      const pa = pos.get(w.a);
      const pb = pos.get(w.b);
      if (!pa || !pb) continue;
      const target = (typeof w.measured_mm === 'number' && w.measured_mm >= 20)
        ? w.measured_mm
        : Math.hypot(pb.x - pa.x, pb.y - pa.y);
      wallConstraints.push({ a: w.a, b: w.b, target });
    }

    const diagConstraints = [];
    for (const d of project.diagonals) {
      if (pos.has(d.a) && pos.has(d.b) && d.measured_mm >= 20) {
        diagConstraints.push({ a: d.a, b: d.b, target: d.measured_mm });
      }
    }

    if (diagConstraints.length === 0) {
      return { ok: false, reason: 'Không có đường chéo hợp lệ.' };
    }

    // Anchor node & first wall orientation so the whole floorplan does not drift or spin
    const anchorWall = project.walls[0];
    const anchorAId = anchorWall.a;
    const anchorBId = anchorWall.b;
    const origA = { x: pos.get(anchorAId).x, y: pos.get(anchorAId).y };
    const origB = { x: pos.get(anchorBId).x, y: pos.get(anchorBId).y };
    const origAng = Math.atan2(origB.y - origA.y, origB.x - origA.x);

    function relaxPair(idA, idB, targetLen, weight) {
      const pa = pos.get(idA);
      const pb = pos.get(idB);
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1e-6) return;
      const diff = (dist - targetLen) / dist;
      const corrX = dx * 0.5 * weight * diff;
      const corrY = dy * 0.5 * weight * diff;
      pa.x += corrX;
      pa.y += corrY;
      pb.x -= corrX;
      pb.y -= corrY;
    }

    for (let iter = 0; iter < iterations; iter++) {
      for (const wc of wallConstraints) {
        relaxPair(wc.a, wc.b, wc.target, wEdge);
      }
      for (const dc of diagConstraints) {
        relaxPair(dc.a, dc.b, dc.target, wDiag);
      }
      // Rigidly re-align anchorA to origA and anchorWall direction to origAng
      const curA = pos.get(anchorAId);
      const curB = pos.get(anchorBId);
      const curAng = Math.atan2(curB.y - curA.y, curB.x - curA.x);
      const dAng = origAng - curAng;
      const cosA = Math.cos(dAng);
      const sinA = Math.sin(dAng);
      const ax = curA.x;
      const ay = curA.y;
      for (const p of pos.values()) {
        const rx = p.x - ax;
        const ry = p.y - ay;
        p.x = origA.x + rx * cosA - ry * sinA;
        p.y = origA.y + rx * sinA + ry * cosA;
      }
    }

    // Write back rounded coordinates
    let adjustedNodes = 0;
    for (const n of project.nodes) {
      const np = pos.get(n.id);
      if (np) {
        const nx = Math.round(np.x);
        const ny = Math.round(np.y);
        if (nx !== n.x || ny !== n.y) adjustedNodes++;
        n.x = nx;
        n.y = ny;
      }
    }

    let maxWallErrMm = 0;
    for (const wc of wallConstraints) {
      const a = getNode(project, wc.a);
      const b = getNode(project, wc.b);
      const err = Math.abs(Math.round(Math.hypot(b.x - a.x, b.y - a.y) - wc.target));
      if (err > maxWallErrMm) maxWallErrMm = err;
    }

    let maxDiagErrMm = 0;
    for (const d of project.diagonals) {
      const err = Math.abs(diagonalDeltaMm(project, d));
      if (err > maxDiagErrMm) maxDiagErrMm = err;
    }

    project.closure_info = Object.assign({}, project.closure_info || {}, {
      solved_at: new Date().toISOString(),
      max_wall_err_mm: maxWallErrMm,
      max_diag_delta_mm: maxDiagErrMm
    });
    project.updated_at = new Date().toISOString();

    return {
      ok: true,
      iterations,
      adjustedNodes,
      maxWallErrMm,
      maxDiagErrMm
    };
  }

  // Find open wall chain (degree-1 start to degree-1 end) for auto-closing polygon
  function findOpenWallChain(project) {
    if (project.walls.length < 3) return null;
    const adj = new Map();
    for (const n of project.nodes) adj.set(n.id, []);
    for (const w of project.walls) {
      if (adj.has(w.a) && adj.has(w.b)) {
        adj.get(w.a).push({ wall: w, to: w.b });
        adj.get(w.b).push({ wall: w, to: w.a });
      }
    }
    const endpoints = project.nodes.filter((n) => (adj.get(n.id) || []).length === 1);
    if (endpoints.length < 2) return null;

    // Walk from the earliest endpoint in project.nodes order
    const start = endpoints[0];
    const chainNodes = [start];
    const chainWalls = [];
    const visitedWalls = new Set();
    let cur = start;

    while (true) {
      const edges = (adj.get(cur.id) || []).filter((e) => !visitedWalls.has(e.wall.id));
      if (edges.length === 0) break;
      const next = edges[0];
      visitedWalls.add(next.wall.id);
      chainWalls.push(next.wall);
      const nextNode = getNode(project, next.to);
      if (!nextNode) break;
      chainNodes.push(nextNode);
      cur = nextNode;
      if ((adj.get(cur.id) || []).length !== 2) break;
    }

    if (chainWalls.length < 3) return null;
    return { nodes: chainNodes, walls: chainWalls };
  }

  // Auto-close open polygon & distribute misclosure angle across edges (jSurvey H() equivalent)
  function autoClosePolygon(project) {
    ensureProjectIntegrity(project);
    const chain = findOpenWallChain(project);
    if (!chain) {
      return { ok: false, reason: 'Không tìm thấy chuỗi tường hở (>= 3 tường) để khép kín.' };
    }

    const nodes = chain.nodes;
    const walls = chain.walls;
    const startNode = nodes[0];
    const endNode = nodes[nodes.length - 1];
    const misclosureMm = Math.round(Math.hypot(endNode.x - startNode.x, endNode.y - startNode.y));

    const lengths = [];
    const origAngles = [];
    let totalLen = 0;
    for (let i = 0; i < walls.length; i++) {
      const nA = nodes[i];
      const nB = nodes[i + 1];
      const w = walls[i];
      const geomLen = Math.hypot(nB.x - nA.x, nB.y - nA.y);
      const len = (typeof w.measured_mm === 'number' && w.measured_mm >= 20) ? w.measured_mm : geomLen;
      lengths.push(len);
      origAngles.push(Math.atan2(nB.y - nA.y, nB.x - nA.x));
      totalLen += len;
    }

    if (totalLen < 50) {
      return { ok: false, reason: 'Tổng chiều dài chuỗi quá nhỏ.' };
    }

    // 4-pass iterative closure: distribute vector gap proportionally, then project edge lengths back
    const pts = nodes.map((n) => ({ x: n.x, y: n.y }));
    const m = walls.length;
    for (let pass = 0; pass < 4; pass++) {
      const gapX = pts[m].x - pts[0].x;
      const gapY = pts[m].y - pts[0].y;
      let acc = 0;
      for (let i = 1; i <= m; i++) {
        acc += lengths[i - 1];
        const frac = acc / totalLen;
        pts[i].x -= gapX * frac;
        pts[i].y -= gapY * frac;
      }
      // Restore measured lengths along updated directions (except pinning start)
      if (pass < 3) {
        const dirs = [];
        for (let i = 0; i < m; i++) {
          dirs.push(Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x));
        }
        for (let i = 0; i < m; i++) {
          pts[i + 1].x = pts[i].x + Math.cos(dirs[i]) * lengths[i];
          pts[i + 1].y = pts[i].y + Math.sin(dirs[i]) * lengths[i];
        }
      }
    }

    // Snap final endpoint exactly to startNode
    pts[m].x = pts[0].x;
    pts[m].y = pts[0].y;

    let maxRotDeg = 0;
    for (let i = 0; i < m; i++) {
      const newAng = Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x);
      let diff = newAng - origAngles[i];
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const deg = Math.abs((diff * 180) / Math.PI);
      if (deg > maxRotDeg) maxRotDeg = deg;
    }
    maxRotDeg = Math.round(maxRotDeg * 10) / 10;

    // Apply adjusted coordinates to interior nodes
    for (let i = 1; i < m; i++) {
      nodes[i].x = Math.round(pts[i].x);
      nodes[i].y = Math.round(pts[i].y);
    }

    // Merge endNode into startNode
    const endId = endNode.id;
    const startId = startNode.id;
    for (const w of project.walls) {
      if (w.a === endId) w.a = startId;
      if (w.b === endId) w.b = startId;
    }
    for (const d of project.diagonals) {
      if (d.a === endId) d.a = startId;
      if (d.b === endId) d.b = startId;
    }
    project.diagonals = project.diagonals.filter((d) => d.a !== d.b);
    project.nodes = project.nodes.filter((n) => n.id !== endId);

    project.closure_info = {
      closed_at: new Date().toISOString(),
      misclosure_mm: misclosureMm,
      edge_count: m,
      max_rot_deg: maxRotDeg
    };
    project.updated_at = new Date().toISOString();

    return {
      ok: true,
      misclosureMm,
      edgeCount: m,
      maxRotDeg,
      mergedIntoNodeId: startId
    };
  }

  // Interior corner angles for every vertex with 2 adjacent walls
  function nodeInteriorAngles(project) {
    const adj = new Map();
    for (const n of project.nodes) adj.set(n.id, []);
    for (const w of project.walls) {
      const a = getNode(project, w.a);
      const b = getNode(project, w.b);
      if (!a || !b) continue;
      if (adj.has(a.id)) adj.get(a.id).push(b);
      if (adj.has(b.id)) adj.get(b.id).push(a);
    }

    const result = [];
    for (const n of project.nodes) {
      const nbs = adj.get(n.id) || [];
      if (nbs.length !== 2) continue;
      const v1x = nbs[0].x - n.x;
      const v1y = nbs[0].y - n.y;
      const v2x = nbs[1].x - n.x;
      const v2y = nbs[1].y - n.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 20 || l2 < 20) continue;
      const u1x = v1x / l1, u1y = v1y / l1;
      const u2x = v2x / l2, u2y = v2y / l2;
      const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
      const deg = Math.round(((Math.acos(dot) * 180) / Math.PI) * 10) / 10;
      let bx = u1x + u2x;
      let by = u1y + u2y;
      const bl = Math.hypot(bx, by);
      if (bl > 0.01) {
        bx /= bl;
        by /= bl;
      } else {
        bx = -u1y;
        by = u1x;
      }
      result.push({ nodeId: n.id, x: n.x, y: n.y, deg, bisectorX: bx, bisectorY: by });
    }
    return result;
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
    if (Array.isArray(project.diagonals)) {
      project.diagonals = project.diagonals.filter((d) => used.has(d.a) && used.has(d.b));
    }
  }

  function loadAllProjects() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map(ensureProjectIntegrity) : [];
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
    normalizeDeg360,
    createEmptyProject,
    ensureProjectIntegrity,
    createDemoRoom,
    getNode,
    wallEndpoints,
    wallLengthMm,
    wallAngleRad,
    wallAngleDeg,
    getNodeCeilingMm,
    snapPoint,
    findNearbyNode,
    setWallLengthMm,
    setWallAngleDeg,
    addWallSegment,
    diagonalCurrentMm,
    diagonalDeltaMm,
    addOrUpdateDiagonal,
    solveDiagonals,
    findOpenWallChain,
    autoClosePolygon,
    nodeInteriorAngles,
    computeCurvedArc,
    computeRooms,
    pruneOrphanNodes,
    loadAllProjects,
    saveAllProjects,
    getActiveProjectId,
    setActiveProjectId
  };
})(typeof window !== 'undefined' ? window : globalThis);
