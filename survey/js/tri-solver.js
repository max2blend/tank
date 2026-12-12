/* TankSurvey v1.1+ Module: tri-solver.js
 * 3-Edge Triangle Check, Analytical 2-Circle Lock, Redundant Verification,
 * Sensor-Based Error Tracing, and Weighted U() Relaxation.
 * Preserves TankSurvey v1.0 & jSurvey v1.1 (H() / U()) architecture.
 */
(function (global) {
  'use strict';

  const EPS = 1e-3;
  const VERIFIED_MAX_MM = 15;
  const MINOR_WARN_MAX_MM = 30;

  function round1(v) {
    return Math.round((Number(v) || 0) * 10) / 10;
  }

  function edgeKey(idA, idB) {
    return idA < idB ? idA + '|' + idB : idB + '|' + idA;
  }

  function qualityWeight(sensorMeta) {
    const q = sensorMeta && sensorMeta.quality;
    if (q === 'warn') return 0.4;
    if (q === 'manual') return 0.85;
    return 1.0; // 'ok' or legacy without sensorMeta
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function lawOfCosinesDeg(adj1, adj2, opp) {
    if (adj1 <= EPS || adj2 <= EPS) return 0;
    const cosVal = clamp((adj1 * adj1 + adj2 * adj2 - opp * opp) / (2 * adj1 * adj2), -1, 1);
    return round1((Math.acos(cosVal) * 180) / Math.PI);
  }

  function checkTriangleInequality(a, b, c) {
    return (a + b > c + EPS) && (a + c > b + EPS) && (b + c > a + EPS);
  }

  function buildEdgeMap(project, extraDiagonal) {
    const map = new Map();
    const nodesById = new Map();
    for (const n of project.nodes || []) nodesById.set(n.id, n);

    for (const w of project.walls || []) {
      const nA = nodesById.get(w.a);
      const nB = nodesById.get(w.b);
      if (!nA || !nB || w.a === w.b) continue;
      const geomLen = Math.hypot(nB.x - nA.x, nB.y - nA.y);
      const len = (typeof w.measured_mm === 'number' && w.measured_mm >= 20) ? w.measured_mm : Math.round(geomLen);
      const key = edgeKey(w.a, w.b);
      map.set(key, {
        key,
        a: w.a,
        b: w.b,
        length_mm: len,
        kind: 'wall',
        id: w.id,
        label: w.label || (nA.label + '-' + nB.label),
        sensorMeta: w.sensorMeta || null,
        raw: w
      });
    }

    const diags = (project.diagonals || []).slice();
    if (extraDiagonal) diags.push(extraDiagonal);

    for (let idx = 0; idx < diags.length; idx++) {
      const d = diags[idx];
      const nA = nodesById.get(d.a);
      const nB = nodesById.get(d.b);
      if (!nA || !nB || d.a === d.b || !(d.measured_mm >= 20)) continue;
      const key = edgeKey(d.a, d.b);
      map.set(key, {
        key,
        a: d.a,
        b: d.b,
        length_mm: d.measured_mm,
        kind: 'diagonal',
        diagOrder: idx,
        id: d.id || ('D' + (idx + 1)),
        label: (nA.label || d.a) + '↔' + (nB.label || d.b),
        sensorMeta: d.sensorMeta || null,
        raw: d
      });
    }

    return { map, nodesById };
  }

  // Step 1 & Step 2: Detect all closed 3-edge triangles and verify triangle inequality
  function detectTriangles(project, edgeMap, nodesById) {
    const nodes = project.nodes || [];
    const triangles = [];
    let tIdx = 1;

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const eIJ = edgeMap.get(edgeKey(nodes[i].id, nodes[j].id));
        if (!eIJ) continue;
        for (let k = j + 1; k < nodes.length; k++) {
          const eJK = edgeMap.get(edgeKey(nodes[j].id, nodes[k].id));
          if (!eJK) continue;
          const eKI = edgeMap.get(edgeKey(nodes[k].id, nodes[i].id));
          if (!eKI) continue;

          const a = eIJ.length_mm; // i-j
          const b = eJK.length_mm; // j-k
          const c = eKI.length_mm; // k-i
          const valid = checkTriangleInequality(a, b, c);
          const angles = valid
            ? [
                lawOfCosinesDeg(a, c, b), // at i
                lawOfCosinesDeg(a, b, c), // at j
                lawOfCosinesDeg(b, c, a)  // at k
              ]
            : [0, 0, 0];

          const diagOrders = [eIJ, eJK, eKI]
            .filter((e) => e.kind === 'diagonal')
            .map((e) => e.diagOrder);
          const maxDiagOrder = diagOrders.length ? Math.max.apply(null, diagOrders) : -1;

          triangles.push({
            id: 'T' + (tIdx++),
            nodes: [nodes[i].label || nodes[i].id, nodes[j].label || nodes[j].id, nodes[k].label || nodes[k].id],
            node_ids: [nodes[i].id, nodes[j].id, nodes[k].id],
            edge_keys: [eIJ.key, eJK.key, eKI.key],
            edges_mm: [round1(a), round1(b), round1(c)],
            angles_deg: angles,
            valid,
            status: valid ? 'locked' : 'invalid',
            maxDiagOrder
          });
        }
      }
    }
    return triangles;
  }

  // Pre-validate a proposed diagonal BEFORE adding it to the project
  function validateNewDiagonal(project, nodeIdA, nodeIdB, measuredMm) {
    if (!project || !nodeIdA || !nodeIdB || nodeIdA === nodeIdB || !(measuredMm >= 20)) {
      return { valid: false, reason: 'Thông số đường chéo không hợp lệ.' };
    }
    const propKey = edgeKey(nodeIdA, nodeIdB);
    const proposed = { id: '__proposed__', a: nodeIdA, b: nodeIdB, measured_mm: Math.round(measuredMm) };
    const { map, nodesById } = buildEdgeMap(project, proposed);
    const triangles = detectTriangles(project, map, nodesById);
    const bad = triangles.filter((t) => !t.valid && t.edge_keys.includes(propKey));
    if (bad.length > 0) {
      const t0 = bad[0];
      return {
        valid: false,
        reason: `TAM GIÁC BẤT HỢP LỆ (a+b ≤ c) tại △(${t0.nodes.join(',')}) [${t0.edges_mm.join(', ')} mm]`,
        invalidTriangles: bad
      };
    }
    return { valid: true, invalidTriangles: [] };
  }

  // Intersect circle (p, rP) and circle (q, rQ), preserving sketch orientation of origR
  function intersectCirclesPreserveOrientation(p, rP, q, rQ, origP, origQ, origR) {
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d < EPS) return null;
    if (d > rP + rQ + EPS || d < Math.abs(rP - rQ) - EPS) return null;

    const a = (rP * rP - rQ * rQ + d * d) / (2 * d);
    const hSq = Math.max(0, rP * rP - a * a);
    const h = Math.sqrt(hSq);
    const xm = p.x + (a * dx) / d;
    const ym = p.y + (a * dy) / d;
    const rx = (-dy * h) / d;
    const ry = (dx * h) / d;

    const p1 = { x: xm + rx, y: ym + ry };
    const p2 = { x: xm - rx, y: ym - ry };

    if (origP && origQ && origR) {
      const origCross = (origQ.x - origP.x) * (origR.y - origP.y) - (origQ.y - origP.y) * (origR.x - origP.x);
      if (Math.abs(origCross) > 1e-2) {
        const c1 = (q.x - p.x) * (p1.y - p.y) - (q.y - p.y) * (p1.x - p.x);
        return (origCross * c1 >= 0) ? p1 : p2;
      }
      const d1 = Math.hypot(p1.x - origR.x, p1.y - origR.y);
      const d2 = Math.hypot(p2.x - origR.x, p2.y - origR.y);
      return d1 <= d2 ? p1 : p2;
    }
    return p1;
  }

  // Step 3: Analytical Coordinate Lock via 2-circle intersection over spanning triangles
  function solveAnalyticalLock(project, edgeMap, nodesById, triangles) {
    const validTris = triangles
      .filter((t) => t.valid)
      .slice()
      .sort((a, b) => a.maxDiagOrder - b.maxDiagOrder);

    const pos = new Map();
    const lockTriangles = [];
    const lockEdgeKeys = new Set();

    if (validTris.length === 0) {
      return { pos, lockTriangles, lockEdgeKeys, fullyLocked: false };
    }

    // Choose seed edge: prefer first wall in project that belongs to a valid triangle
    let seedTri = validTris[0];
    let seedU = seedTri.node_ids[0];
    let seedV = seedTri.node_ids[1];

    if (project.walls && project.walls.length > 0) {
      const w0 = project.walls[0];
      const w0Key = edgeKey(w0.a, w0.b);
      const matching = validTris.find((t) => t.edge_keys.includes(w0Key));
      if (matching) {
        seedTri = matching;
        seedU = w0.a;
        seedV = w0.b;
      }
    }

    const origU = nodesById.get(seedU);
    const origV = nodesById.get(seedV);
    const seedEdge = edgeMap.get(edgeKey(seedU, seedV));
    const seedAng = Math.atan2(origV.y - origU.y, origV.x - origU.x);

    pos.set(seedU, { x: origU.x, y: origU.y });
    pos.set(seedV, {
      x: origU.x + Math.cos(seedAng) * seedEdge.length_mm,
      y: origU.y + Math.sin(seedAng) * seedEdge.length_mm
    });
    lockEdgeKeys.add(seedEdge.key);

    // Expand node-by-node using valid triangles with 2 placed vertices and 1 unplaced vertex
    let progress = true;
    while (progress) {
      progress = false;
      for (const tri of validTris) {
        const placed = [];
        const unplaced = [];
        for (const nid of tri.node_ids) {
          if (pos.has(nid)) placed.push(nid);
          else unplaced.push(nid);
        }
        if (placed.length === 2 && unplaced.length === 1) {
          const uId = placed[0];
          const vId = placed[1];
          const wId = unplaced[0];
          const eUW = edgeMap.get(edgeKey(uId, wId));
          const eVW = edgeMap.get(edgeKey(vId, wId));
          if (!eUW || !eVW) continue;

          const ptW = intersectCirclesPreserveOrientation(
            pos.get(uId),
            eUW.length_mm,
            pos.get(vId),
            eVW.length_mm,
            nodesById.get(uId),
            nodesById.get(vId),
            nodesById.get(wId)
          );
          if (ptW) {
            pos.set(wId, ptW);
            lockTriangles.push(tri);
            for (const ek of tri.edge_keys) lockEdgeKeys.add(ek);
            progress = true;
            break; // restart from lowest diagOrder so lock tree stays minimal
          }
        }
      }
    }

    const fullyLocked = pos.size === (project.nodes || []).length && pos.size >= 3;
    return { pos, lockTriangles, lockEdgeKeys, fullyLocked };
  }

  // Score edges by worst sensor quality / pitch / roll for error tracing
  function rankSuspectEdges(project, edgeMap, diagonalsInfo) {
    const scored = [];
    const diagDeltaById = new Map();
    for (const di of diagonalsInfo || []) {
      diagDeltaById.set(di.id, Math.abs(di.delta_mm || 0));
    }

    for (const e of edgeMap.values()) {
      const sm = e.sensorMeta || null;
      const quality = sm && sm.quality ? sm.quality : 'ok';
      const pitch = sm && typeof sm.pitch_deg === 'number' ? Math.abs(sm.pitch_deg) : 0;
      const roll = sm && typeof sm.roll_deg === 'number' ? Math.abs(sm.roll_deg) : 0;
      const mag = Boolean(sm && sm.magInterference);

      let score = 0;
      if (quality === 'warn') score += 100;
      score += roll * 10 + pitch * 2;
      if (mag) score += 15;
      if (e.kind === 'diagonal') {
        const dErr = diagDeltaById.get(e.id) || 0;
        if (dErr > MINOR_WARN_MAX_MM) score += Math.min(25, dErr * 0.25);
      }

      scored.push({
        id: e.id,
        kind: e.kind,
        label: e.label,
        quality,
        pitch_deg: sm && typeof sm.pitch_deg === 'number' ? sm.pitch_deg : 0,
        roll_deg: sm && typeof sm.roll_deg === 'number' ? sm.roll_deg : 0,
        magInterference: mag,
        score: round1(score)
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 2);
  }

  // Suggest next diagonal to complete a triangle (fan from A1 first, then redundant cross-check)
  function suggestNextDiagonal(project, edgeMap) {
    const nodes = project.nodes || [];
    if (nodes.length < 4) return null;

    // Try closed room ring first, else project.nodes order
    let ring = nodes.map((n) => n.id);
    if (global.TankModel && typeof global.TankModel.computeRooms === 'function') {
      const rooms = global.TankModel.computeRooms(project);
      if (rooms.length > 0 && rooms[0].node_ids.length >= 4) {
        ring = rooms[0].node_ids;
      }
    }

    const n = ring.length;
    const anchor = ring[0];
    // 1. Fan diagonals from A1 (ring[0] -> ring[2..n-2])
    for (let i = 2; i <= n - 2; i++) {
      const target = ring[i];
      if (!edgeMap.has(edgeKey(anchor, target))) {
        const nA = nodes.find((x) => x.id === anchor);
        const nB = nodes.find((x) => x.id === target);
        return {
          a: anchor,
          b: target,
          labelA: nA ? nA.label : anchor,
          labelB: nB ? nB.label : target,
          role: 'lock'
        };
      }
    }

    // 2. Redundant verification diagonal (e.g. A2 <-> A4 or A2 <-> An)
    for (let i = 1; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const u = ring[i];
        const v = ring[j];
        if (!edgeMap.has(edgeKey(u, v))) {
          const nA = nodes.find((x) => x.id === u);
          const nB = nodes.find((x) => x.id === v);
          return {
            a: u,
            b: v,
            labelA: nA ? nA.label : u,
            labelB: nB ? nB.label : v,
            role: 'check'
          };
        }
      }
    }
    return null;
  }

  // Compute vertex interior angles from non-overlapping spanning triangles (Law of Cosines)
  function computeVertexAngles(project, lockResult, nodesById) {
    const angleSums = new Map();
    for (const tri of lockResult.lockTriangles || []) {
      for (let idx = 0; idx < 3; idx++) {
        const nid = tri.node_ids[idx];
        const deg = tri.angles_deg[idx] || 0;
        angleSums.set(nid, (angleSums.get(nid) || 0) + deg);
      }
    }

    const baseAngles = (global.TankModel && typeof global.TankModel.nodeInteriorAngles === 'function')
      ? global.TankModel.nodeInteriorAngles(project)
      : [];

    return baseAngles.map((ag) => {
      if (angleSums.has(ag.nodeId)) {
        return Object.assign({}, ag, {
          deg: round1(angleSums.get(ag.nodeId)),
          source: 'tri'
        });
      }
      return Object.assign({}, ag, { source: 'geom' });
    });
  }

  /**
   * Full 4-step 3-Edge Triangle Analysis (non-mutating).
   */
  function analyze(project) {
    if (!project) {
      return {
        triangles: [],
        lockTriangles: [],
        diagonalsInfo: [],
        rigidity: {
          status: 'unlocked',
          badge: 'CHƯA KHÓA GÓC',
          requiredDiagonals: 0,
          measuredDiagonals: 0,
          maxDelta_mm: 0,
          suspectEdgeId: null,
          suspectEdges: []
        },
        vertexAngles: [],
        nextSuggestion: null,
        lockResult: null
      };
    }

    const nodes = project.nodes || [];
    const diags = project.diagonals || [];
    const N = nodes.length;
    const requiredDiagonals = Math.max(0, N - 3);
    const measuredDiagonals = diags.length;

    const { map: edgeMap, nodesById } = buildEdgeMap(project);
    const triangles = detectTriangles(project, edgeMap, nodesById);
    const invalidTriangles = triangles.filter((t) => !t.valid);
    const lockResult = solveAnalyticalLock(project, edgeMap, nodesById, triangles);

    // Compute solved_mm and delta_mm for every diagonal
    let maxDelta = 0;
    const diagonalsInfo = diags.map((d) => {
      const nA = nodesById.get(d.a);
      const nB = nodesById.get(d.b);
      const k = edgeKey(d.a, d.b);
      const isLock = lockResult.lockEdgeKeys.has(k);
      const role = isLock ? 'lock' : 'check';

      let solvedMm = null;
      if (lockResult.pos.has(d.a) && lockResult.pos.has(d.b)) {
        const pa = lockResult.pos.get(d.a);
        const pb = lockResult.pos.get(d.b);
        solvedMm = round1(Math.hypot(pb.x - pa.x, pb.y - pa.y));
      } else if (nA && nB) {
        solvedMm = round1(Math.hypot(nB.x - nA.x, nB.y - nA.y));
      }

      const deltaMm = solvedMm !== null ? round1(d.measured_mm - solvedMm) : 0;
      if (role === 'check' || (measuredDiagonals >= requiredDiagonals + 1 && requiredDiagonals > 0)) {
        if (Math.abs(deltaMm) > maxDelta) maxDelta = Math.abs(deltaMm);
      }

      return {
        id: d.id,
        a: d.a,
        b: d.b,
        from: nA ? nA.label : d.a,
        to: nB ? nB.label : d.b,
        measured_mm: d.measured_mm,
        solved_mm: solvedMm,
        delta_mm: deltaMm,
        role,
        sensorMeta: d.sensorMeta || null
      };
    });

    // Also check any non-lock wall edge when fully locked (redundant edge discrepancy)
    if (lockResult.fullyLocked) {
      for (const e of edgeMap.values()) {
        if (e.kind === 'wall' && !lockResult.lockEdgeKeys.has(e.key)) {
          const pa = lockResult.pos.get(e.a);
          const pb = lockResult.pos.get(e.b);
          if (pa && pb) {
            const solvedLen = Math.hypot(pb.x - pa.x, pb.y - pa.y);
            const diff = Math.abs(e.length_mm - solvedLen);
            if (diff > maxDelta) maxDelta = round1(diff);
          }
        }
      }
    }

    maxDelta = round1(maxDelta);

    // Determine rigidity status & badge
    let status = 'unlocked';
    let badge = 'CHƯA KHÓA GÓC';
    let suspectEdges = [];
    let suspectEdgeId = null;

    if (invalidTriangles.length > 0) {
      status = 'invalid';
      badge = 'TAM GIÁC BẤT HỢP LỆ';
    } else if (measuredDiagonals === 0) {
      status = 'unlocked';
      badge = 'CHƯA KHÓA GÓC';
    } else if (!lockResult.fullyLocked && measuredDiagonals < requiredDiagonals) {
      status = triangles.length > 0 ? 'partial' : 'unlocked';
      badge = triangles.length > 0 ? `KHÓA 1 PHẦN (${measuredDiagonals}/${requiredDiagonals})` : 'CHƯA KHÓA GÓC';
    } else if (measuredDiagonals <= requiredDiagonals) {
      status = 'locked';
      badge = 'ĐÃ KHÓA ĐƠN';
    } else {
      // Redundant verification (D >= N - 2)
      if (maxDelta <= VERIFIED_MAX_MM) {
        status = 'verified';
        badge = 'ĐÃ KIỂM CHỨNG';
      } else if (maxDelta <= MINOR_WARN_MAX_MM) {
        status = 'minor_warn';
        badge = 'LỆCH NHẸ';
        suspectEdges = rankSuspectEdges(project, edgeMap, diagonalsInfo);
        suspectEdgeId = suspectEdges.length ? suspectEdges[0].id : null;
      } else {
        status = 'error';
        badge = 'SAI SỐ LỚN';
        suspectEdges = rankSuspectEdges(project, edgeMap, diagonalsInfo);
        suspectEdgeId = suspectEdges.length ? suspectEdges[0].id : null;
      }
    }

    // Propagate overall status into valid triangles
    for (const tri of triangles) {
      if (!tri.valid) {
        tri.status = 'invalid';
      } else if (status === 'verified') {
        tri.status = 'verified';
      } else if (status === 'error') {
        tri.status = 'error';
      } else if (status === 'minor_warn') {
        tri.status = 'minor_warn';
      } else {
        tri.status = 'locked';
      }
    }

    const vertexAngles = computeVertexAngles(project, lockResult, nodesById);
    const nextSuggestion = suggestNextDiagonal(project, edgeMap);

    return {
      triangles,
      lockTriangles: lockResult.lockTriangles,
      diagonalsInfo,
      rigidity: {
        status,
        badge,
        requiredDiagonals,
        measuredDiagonals,
        maxDelta_mm: maxDelta,
        suspectEdgeId,
        suspectEdges
      },
      vertexAngles,
      nextSuggestion,
      lockResult
    };
  }

  /**
   * Combined Solver:
   * - Rejects invalid triangles or ΔL > 30mm (SAI SỐ LỚN)
   * - Starts from Step 3 Analytical Lock coordinates
   * - Runs weighted U() relaxation (200 iters, ok=1.0, warn=0.4) to smoothly distribute redundant error
   */
  function solveWeighted(project, options) {
    const opts = options || {};
    if (global.TankModel && typeof global.TankModel.ensureProjectIntegrity === 'function') {
      global.TankModel.ensureProjectIntegrity(project);
    }

    const pre = analyze(project);
    if (pre.rigidity.status === 'invalid') {
      return {
        ok: false,
        blocked: true,
        reason: 'TAM GIÁC BẤT HỢP LỆ (a+b ≤ c) — không thể cân chỉnh, hãy bắn lại.',
        analysis: pre
      };
    }
    if (pre.rigidity.status === 'error' && !opts.force) {
      const top = pre.rigidity.suspectEdges.map((s) => `${s.label} (P:${s.pitch_deg}° R:${s.roll_deg}°)`).join(', ');
      return {
        ok: false,
        blocked: true,
        reason: `SAI SỐ LỚN (Δ=${pre.rigidity.maxDelta_mm} mm > 30 mm) — bắn lại: ${top || 'cạnh nghi ngờ'}`,
        analysis: pre
      };
    }

    if ((project.diagonals || []).length === 0) {
      return { ok: false, reason: 'Cần ít nhất 1 đường chéo đã đo để cân chỉnh.', analysis: pre };
    }

    // Initialize coordinates from Step 3 analytical lock when available
    const pos = new Map();
    for (const n of project.nodes) {
      if (pre.lockResult && pre.lockResult.pos.has(n.id)) {
        const lp = pre.lockResult.pos.get(n.id);
        pos.set(n.id, { x: lp.x, y: lp.y });
      } else {
        pos.set(n.id, { x: n.x, y: n.y });
      }
    }

    const iterations = opts.iterations || 200;
    const baseEdgeW = opts.edgeWeight || 0.5;
    const baseDiagW = opts.diagWeight || 0.35;

    const wallConstraints = [];
    for (const w of project.walls) {
      const pa = pos.get(w.a);
      const pb = pos.get(w.b);
      if (!pa || !pb) continue;
      const target = (typeof w.measured_mm === 'number' && w.measured_mm >= 20)
        ? w.measured_mm
        : Math.hypot(pb.x - pa.x, pb.y - pa.y);
      const qw = qualityWeight(w.sensorMeta);
      wallConstraints.push({ a: w.a, b: w.b, target, weight: baseEdgeW * qw, id: w.id });
    }

    const diagConstraints = [];
    for (const d of project.diagonals) {
      if (pos.has(d.a) && pos.has(d.b) && d.measured_mm >= 20) {
        const qw = qualityWeight(d.sensorMeta);
        diagConstraints.push({ a: d.a, b: d.b, target: d.measured_mm, weight: baseDiagW * qw, id: d.id });
      }
    }

    const anchorWall = project.walls[0];
    const anchorAId = anchorWall ? anchorWall.a : project.nodes[0].id;
    const anchorBId = anchorWall ? anchorWall.b : project.nodes[1].id;
    const origA = { x: project.nodes.find((n) => n.id === anchorAId).x, y: project.nodes.find((n) => n.id === anchorAId).y };
    const origB = { x: project.nodes.find((n) => n.id === anchorBId).x, y: project.nodes.find((n) => n.id === anchorBId).y };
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

    // Run weighted U() when redundant diagonals exist or when not fully locked analytically
    const needRelax = (project.diagonals.length > pre.rigidity.requiredDiagonals) || !pre.lockResult.fullyLocked;
    if (needRelax) {
      for (let iter = 0; iter < iterations; iter++) {
        for (const wc of wallConstraints) {
          relaxPair(wc.a, wc.b, wc.target, wc.weight);
        }
        for (const dc of diagConstraints) {
          relaxPair(dc.a, dc.b, dc.target, dc.weight);
        }
        // Rigidly re-align anchorA and anchorWall heading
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
    }

    // Write rounded coordinates back to project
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
      const a = project.nodes.find((n) => n.id === wc.a);
      const b = project.nodes.find((n) => n.id === wc.b);
      const err = Math.abs(Math.round(Math.hypot(b.x - a.x, b.y - a.y) - wc.target));
      if (err > maxWallErrMm) maxWallErrMm = err;
    }

    let maxDiagErrMm = 0;
    for (const d of project.diagonals) {
      const a = project.nodes.find((n) => n.id === d.a);
      const b = project.nodes.find((n) => n.id === d.b);
      if (!a || !b) continue;
      const err = Math.abs(Math.round(Math.hypot(b.x - a.x, b.y - a.y) - d.measured_mm));
      if (err > maxDiagErrMm) maxDiagErrMm = err;
    }

    const post = analyze(project);
    project.closure_info = Object.assign({}, project.closure_info || {}, {
      solved_at: new Date().toISOString(),
      max_wall_err_mm: maxWallErrMm,
      max_diag_delta_mm: maxDiagErrMm,
      rigidity_status: post.rigidity.status
    });
    project.updated_at = new Date().toISOString();

    return {
      ok: true,
      iterations: needRelax ? iterations : 0,
      adjustedNodes,
      maxWallErrMm,
      maxDiagErrMm,
      analysis: post
    };
  }

  global.TankTriSolver = {
    VERIFIED_MAX_MM,
    MINOR_WARN_MAX_MM,
    qualityWeight,
    checkTriangleInequality,
    lawOfCosinesDeg,
    validateNewDiagonal,
    analyze,
    solveWeighted
  };
})(typeof window !== 'undefined' ? window : globalThis);
