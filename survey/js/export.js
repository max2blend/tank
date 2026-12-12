/* TankSurvey Exporters v1.1: survey.json (v1.7, mm, diagonals + sloped ceilings) and AutoCAD .DXF */
(function (global) {
  'use strict';

  function buildSurveyJsonV17(project) {
    global.TankModel.ensureProjectIntegrity(project);
    const rooms = global.TankModel.computeRooms(project);
    const ceilingsMap = {};
    for (const n of project.nodes) {
      if (n.ceiling_mode && n.ceiling_mode !== 'default' && typeof n.ceiling_mm === 'number') {
        ceilingsMap[n.id] = {
          mode: n.ceiling_mode,
          height_mm: n.ceiling_mm
        };
      }
    }

    const wallsExport = project.walls.map((w) => {
      const ep = global.TankModel.wallEndpoints(project, w);
      const len = global.TankModel.wallLengthMm(project, w);
      const ang = global.TankModel.wallAngleDeg(project, w);
      const baseH = w.height_mm || project.default_wall_height_mm || 2800;
      const hA = ep ? global.TankModel.getNodeCeilingMm(project, ep.a, baseH) : baseH;
      const hB = ep ? global.TankModel.getNodeCeilingMm(project, ep.b, baseH) : baseH;
      const wallOpenings = project.openings.filter((o) => o.wall_id === w.id);
      const wallPhotos = project.photos.filter((p) => p.wall_id === w.id).map((p) => ({
        id: p.id,
        ts: p.ts,
        note: p.note || '',
        data_url: p.dataUrl
      }));
      return {
        id: w.id,
        label: w.label || '',
        a: w.a,
        b: w.b,
        start_mm: ep ? { x: ep.a.x, y: ep.a.y } : null,
        end_mm: ep ? { x: ep.b.x, y: ep.b.y } : null,
        length_mm: len,
        measured_mm: w.measured_mm || len,
        angle_deg: ang,
        thickness_mm: w.thickness_mm || 110,
        height_mm: baseH,
        height_start_mm: hA,
        height_end_mm: hB,
        sagitta_mm: w.sagitta_mm || 0,
        openings: wallOpenings,
        photos: wallPhotos
      };
    });

    const diagonalsExport = (project.diagonals || []).map((d) => ({
      id: d.id,
      a: d.a,
      b: d.b,
      measured_mm: d.measured_mm,
      current_mm: global.TankModel.diagonalCurrentMm(project, d),
      delta_mm: global.TankModel.diagonalDeltaMm(project, d)
    }));

    return {
      schema_version: '1.7',
      generator: 'TankSurvey v1.1 (8849 Tank 3)',
      unit: 'mm',
      exported_at: new Date().toISOString(),
      project: {
        id: project.id,
        name: project.name,
        created_at: project.created_at,
        updated_at: project.updated_at,
        default_wall_height_mm: project.default_wall_height_mm || 2800,
        default_wall_thickness_mm: project.default_wall_thickness_mm || 110
      },
      nodes: project.nodes.map((n) => ({
        id: n.id,
        label: n.label || '',
        x_mm: n.x,
        y_mm: n.y,
        x: n.x,
        y: n.y,
        ceiling_mode: n.ceiling_mode || 'default',
        ceiling_mm: (n.ceiling_mode && n.ceiling_mode !== 'default' && typeof n.ceiling_mm === 'number') ? n.ceiling_mm : null
      })),
      ceilings: ceilingsMap,
      walls: wallsExport,
      diagonals: diagonalsExport,
      closure_info: project.closure_info || null,
      openings: project.openings,
      columns: project.columns,
      rooms: rooms.map((r) => ({
        id: r.id,
        name: r.name,
        node_ids: r.node_ids,
        area_m2: r.area_m2,
        perimeter_m: r.perimeter_m
      }))
    };
  }

  function dxfPair(code, val) {
    return code + '\r\n' + val + '\r\n';
  }

  function buildDxf(project) {
    global.TankModel.ensureProjectIntegrity(project);
    const rooms = global.TankModel.computeRooms(project);
    let out = '';

    // HEADER (units = millimeters: $INSUNITS = 4)
    out += dxfPair(0, 'SECTION') + dxfPair(2, 'HEADER');
    out += dxfPair(9, '$ACADVER') + dxfPair(1, 'AC1009');
    out += dxfPair(9, '$INSUNITS') + dxfPair(70, '4');
    out += dxfPair(0, 'ENDSEC');

    // TABLES - Layers
    out += dxfPair(0, 'SECTION') + dxfPair(2, 'TABLES');
    out += dxfPair(0, 'TABLE') + dxfPair(2, 'LAYER') + dxfPair(70, '6');
    const layers = [
      ['WALLS', 7],
      ['OPENINGS', 3],
      ['COLUMNS', 1],
      ['DIMENSIONS', 4],
      ['ROOMS', 2],
      ['DIAGONALS', 6]
    ];
    for (const [name, color] of layers) {
      out += dxfPair(0, 'LAYER') + dxfPair(2, name) + dxfPair(70, '0') + dxfPair(62, color) + dxfPair(6, 'CONTINUOUS');
    }
    out += dxfPair(0, 'ENDTAB') + dxfPair(0, 'ENDSEC');

    // ENTITIES (invert Y so +Y is up in CAD)
    out += dxfPair(0, 'SECTION') + dxfPair(2, 'ENTITIES');

    for (const w of project.walls) {
      const ep = global.TankModel.wallEndpoints(project, w);
      if (!ep) continue;
      const ax = ep.a.x;
      const ay = -ep.a.y;
      const bx = ep.b.x;
      const by = -ep.b.y;
      const len = global.TankModel.wallLengthMm(project, w);
      const thick = w.thickness_mm || 110;
      const dx = bx - ax;
      const dy = by - ay;
      const d = Math.hypot(dx, dy) || 1;
      const nx = (-dy / d) * (thick / 2);
      const ny = (dx / d) * (thick / 2);

      if (w.sagitta_mm && Math.abs(w.sagitta_mm) >= 5) {
        const arc = global.TankModel.computeCurvedArc(ep.a, ep.b, w.sagitta_mm);
        if (arc) {
          let sDeg = ((-arc.a1 * 180) / Math.PI + 360) % 360;
          let eDeg = ((-arc.a2 * 180) / Math.PI + 360) % 360;
          if (!arc.anticlockwise) {
            const tmp = sDeg; sDeg = eDeg; eDeg = tmp;
          }
          out += dxfPair(0, 'ARC') + dxfPair(8, 'WALLS');
          out += dxfPair(10, arc.cx.toFixed(2)) + dxfPair(20, (-arc.cy).toFixed(2)) + dxfPair(30, '0');
          out += dxfPair(40, arc.r.toFixed(2));
          out += dxfPair(50, sDeg.toFixed(2)) + dxfPair(51, eDeg.toFixed(2));
        }
      } else {
        const edges = [
          [ax + nx, ay + ny, bx + nx, by + ny],
          [ax - nx, ay - ny, bx - nx, by - ny],
          [ax + nx, ay + ny, ax - nx, ay - ny],
          [bx + nx, by + ny, bx - nx, by - ny]
        ];
        for (const [x1, y1, x2, y2] of edges) {
          out += dxfPair(0, 'LINE') + dxfPair(8, 'WALLS');
          out += dxfPair(10, x1.toFixed(2)) + dxfPair(20, y1.toFixed(2)) + dxfPair(30, '0');
          out += dxfPair(11, x2.toFixed(2)) + dxfPair(21, y2.toFixed(2)) + dxfPair(31, '0');
        }
      }

      // Dimension text at midpoint
      const mx = (ax + bx) / 2 + nx * 2.2;
      const my = (ay + by) / 2 + ny * 2.2;
      out += dxfPair(0, 'TEXT') + dxfPair(8, 'DIMENSIONS');
      out += dxfPair(10, mx.toFixed(2)) + dxfPair(20, my.toFixed(2)) + dxfPair(30, '0');
      out += dxfPair(40, '110');
      out += dxfPair(1, len + ' mm');

      // Openings on this wall
      const openings = project.openings.filter((o) => o.wall_id === w.id);
      for (const op of openings) {
        const ux = dx / d;
        const uy = dy / d;
        const ox1 = ax + ux * op.offset_mm;
        const oy1 = ay + uy * op.offset_mm;
        const ox2 = ox1 + ux * op.width_mm;
        const oy2 = oy1 + uy * op.width_mm;
        out += dxfPair(0, 'LINE') + dxfPair(8, 'OPENINGS');
        out += dxfPair(10, ox1.toFixed(2)) + dxfPair(20, oy1.toFixed(2)) + dxfPair(30, '0');
        out += dxfPair(11, ox2.toFixed(2)) + dxfPair(21, oy2.toFixed(2)) + dxfPair(31, '0');
      }
    }

    // Diagonals
    for (const dg of project.diagonals || []) {
      const a = global.TankModel.getNode(project, dg.a);
      const b = global.TankModel.getNode(project, dg.b);
      if (!a || !b) continue;
      out += dxfPair(0, 'LINE') + dxfPair(8, 'DIAGONALS');
      out += dxfPair(10, a.x.toFixed(2)) + dxfPair(20, (-a.y).toFixed(2)) + dxfPair(30, '0');
      out += dxfPair(11, b.x.toFixed(2)) + dxfPair(21, (-b.y).toFixed(2)) + dxfPair(31, '0');
      out += dxfPair(0, 'TEXT') + dxfPair(8, 'DIAGONALS');
      out += dxfPair(10, ((a.x + b.x) / 2).toFixed(2)) + dxfPair(20, (-(a.y + b.y) / 2).toFixed(2)) + dxfPair(30, '0');
      out += dxfPair(40, '95');
      out += dxfPair(1, 'D ' + dg.measured_mm + ' mm');
    }

    // Node labels & sloped ceiling heights
    for (const n of project.nodes) {
      let tag = n.label || '';
      if (n.ceiling_mode && n.ceiling_mode !== 'default' && typeof n.ceiling_mm === 'number') {
        tag += ' H=' + n.ceiling_mm;
      }
      if (tag) {
        out += dxfPair(0, 'TEXT') + dxfPair(8, 'DIMENSIONS');
        out += dxfPair(10, (n.x + 80).toFixed(2)) + dxfPair(20, (-n.y + 80).toFixed(2)) + dxfPair(30, '0');
        out += dxfPair(40, '90');
        out += dxfPair(1, tag.trim());
      }
    }

    // Columns
    for (const c of project.columns) {
      const hw = (c.w_mm || 220) / 2;
      const hd = (c.d_mm || 220) / 2;
      const cx = c.x;
      const cy = -c.y;
      const pts = [
        [cx - hw, cy - hd],
        [cx + hw, cy - hd],
        [cx + hw, cy + hd],
        [cx - hw, cy + hd]
      ];
      for (let i = 0; i < 4; i++) {
        const p1 = pts[i];
        const p2 = pts[(i + 1) % 4];
        out += dxfPair(0, 'LINE') + dxfPair(8, 'COLUMNS');
        out += dxfPair(10, p1[0].toFixed(2)) + dxfPair(20, p1[1].toFixed(2)) + dxfPair(30, '0');
        out += dxfPair(11, p2[0].toFixed(2)) + dxfPair(21, p2[1].toFixed(2)) + dxfPair(31, '0');
      }
    }

    // Room labels
    for (const r of rooms) {
      out += dxfPair(0, 'TEXT') + dxfPair(8, 'ROOMS');
      out += dxfPair(10, r.centroid.x.toFixed(2)) + dxfPair(20, (-r.centroid.y).toFixed(2)) + dxfPair(30, '0');
      out += dxfPair(40, '160');
      out += dxfPair(1, r.name + ' (' + r.area_m2 + ' m2)');
    }

    out += dxfPair(0, 'ENDSEC') + dxfPair(0, 'EOF');
    return out;
  }

  function sanitizeFilename(name) {
    return (name || 'tanksurvey')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'tanksurvey';
  }

  function deliverFile(filename, mime, content) {
    if (global.TankNative && typeof global.TankNative.saveAndShareFile === 'function') {
      try {
        const res = global.TankNative.saveAndShareFile(filename, mime, content);
        return { ok: true, via: 'native', detail: res };
      } catch (err) {
        return { ok: false, via: 'native', detail: String(err) };
      }
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return { ok: true, via: 'browser', detail: filename };
  }

  global.TankExport = {
    buildSurveyJsonV17,
    buildDxf,
    sanitizeFilename,
    deliverFile
  };
})(typeof window !== 'undefined' ? window : globalThis);
