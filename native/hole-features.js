// Pure helpers appended to the native bridge. Fits are inferred, not CAD topology.
function describeCylinder(points, normals) {
  const evidence = 'fit to Studio source-space tessellation and normals';
  const unknown = {type: 'unclassified', evidence};
  if (points.length < 12 || points.length !== normals.length) return unknown;
  const samples = points.map((point, i) => ({point, normal: normals[i]}))
    .filter(sample => sample.point.every(Number.isFinite) && sample.normal.every(Number.isFinite) && Math.hypot(...sample.normal) > 0.5)
    .map(sample => ({point: sample.point, normal: cylinderNormalize(sample.normal)}));
  if (samples.length < points.length * 0.9) return unknown;
  const normalMatrix = [0, 1, 2].map(row => [0, 1, 2].map(col => samples.reduce((sum, sample) => sum + sample.normal[row] * sample.normal[col], 0) / samples.length));
  const eigen = cylinderSymmetricEigen(normalMatrix);
  if (eigen.values[0] > 1e-7 || eigen.values[1] < 0.01) return unknown;
  let axis = eigen.vectors[0];
  const dominant = axis.map(Math.abs).indexOf(Math.max(...axis.map(Math.abs)));
  if (axis[dominant] < 0) axis = axis.map(value => -value);
  const reference = [0, 0, 0]; reference[axis.map(Math.abs).indexOf(Math.min(...axis.map(Math.abs)))] = 1;
  const u = cylinderNormalize(cylinderCross(axis, reference)), v = cylinderCross(axis, u);
  const mean = [0, 1, 2].map(k => samples.reduce((sum, sample) => sum + sample.point[k], 0) / samples.length);
  const projected = samples.map(sample => {
    const delta = sample.point.map((value, k) => value - mean[k]);
    return [cylinderDot(delta, u), cylinderDot(delta, v), cylinderDot(delta, axis)];
  });
  const circle = cylinderFitCircle(projected);
  if (!circle) return unknown;
  const centre = mean.map((value, k) => value + circle.x * u[k] + circle.y * v[k]);
  const radius = projected.reduce((sum, point) => sum + Math.hypot(point[0] - circle.x, point[1] - circle.y), 0) / projected.length;
  if (!(radius > 0.0001)) return unknown;
  const error = projected.reduce((max, point) => Math.max(max, Math.abs(Math.hypot(point[0] - circle.x, point[1] - circle.y) - radius)), 0);
  if (error > Math.max(0.002, radius * 0.001)) return unknown;
  const alignments = samples.map((sample, i) => {
    const radial = u.map((value, k) => value * (projected[i][0] - circle.x) + v[k] * (projected[i][1] - circle.y));
    return cylinderDot(radial, sample.normal) / Math.hypot(...radial);
  });
  if (alignments.some(value => !Number.isFinite(value) || Math.abs(value) < 0.99)) return unknown;
  if (alignments.some(value => value * alignments[0] < 0)) return unknown;
  const minimum = projected.reduce((value, point) => Math.min(value, point[2]), projected[0][2]);
  const maximum = projected.reduce((value, point) => Math.max(value, point[2]), projected[0][2]);
  if (maximum - minimum < 0.001) return unknown;
  const angles = projected.map(point => Math.atan2(point[1] - circle.y, point[0] - circle.x)).sort((a, b) => a - b);
  let gap = angles[0] + 2 * Math.PI - angles.at(-1);
  const intervals = [gap];
  for (let i = 1; i < angles.length; i++) { const interval = angles[i] - angles[i - 1]; gap = Math.max(gap, interval); if (interval > 1e-6) intervals.push(interval); }
  intervals.sort((a, b) => a - b);
  const typicalGap = intervals[Math.floor(intervals.length / 2)];
  return {type: 'cylinder', axis, axis_point_mm: centre, radius_mm: radius, diameter_mm: 2 * radius,
    axis_start_mm: centre.map((value, k) => value + minimum * axis[k]),
    axis_end_mm: centre.map((value, k) => value + maximum * axis[k]), axial_span_mm: maximum - minimum,
    orientation: alignments.reduce((sum, value) => sum + value, 0) < 0 ? 'concave' : 'convex',
    max_error_mm: error, angular_coverage_radians: 2 * Math.PI - gap,
    closed_circumference_candidate: gap < 0.2 && gap <= 2.5 * typicalGap, evidence};
}

function cylinderSymmetricEigen(matrix) {
  const values = matrix.map(row => row.slice()), vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let iteration = 0; iteration < 30; iteration++) {
    let p = 0, q = 1;
    for (const pair of [[0, 2], [1, 2]]) if (Math.abs(values[pair[0]][pair[1]]) > Math.abs(values[p][q])) [p, q] = pair;
    if (Math.abs(values[p][q]) < 1e-12) break;
    const angle = 0.5 * Math.atan2(2 * values[p][q], values[q][q] - values[p][p]);
    const c = Math.cos(angle), s = Math.sin(angle), pp = values[p][p], qq = values[q][q], pq = values[p][q];
    for (let k = 0; k < 3; k++) if (k !== p && k !== q) {
      const kp = values[k][p], kq = values[k][q];
      values[k][p] = values[p][k] = c * kp - s * kq;
      values[k][q] = values[q][k] = s * kp + c * kq;
    }
    values[p][p] = c * c * pp - 2 * s * c * pq + s * s * qq;
    values[q][q] = s * s * pp + 2 * s * c * pq + c * c * qq;
    values[p][q] = values[q][p] = 0;
    for (let k = 0; k < 3; k++) {
      const kp = vectors[k][p], kq = vectors[k][q];
      vectors[k][p] = c * kp - s * kq; vectors[k][q] = s * kp + c * kq;
    }
  }
  const order = [0, 1, 2].sort((a, b) => values[a][a] - values[b][b]);
  return {values: order.map(i => values[i][i]), vectors: order.map(i => vectors.map(row => row[i]))};
}

function cylinderFitCircle(points) {
  let xx = 0, xy = 0, yy = 0, bx = 0, by = 0;
  const squareMean = points.reduce((sum, point) => sum + point[0] ** 2 + point[1] ** 2, 0) / points.length;
  for (const [x, y] of points) {
    const b = (x * x + y * y - squareMean) / 2;
    xx += x * x; xy += x * y; yy += y * y; bx += x * b; by += y * b;
  }
  const determinant = xx * yy - xy * xy;
  if (Math.abs(determinant) < 1e-10) return null;
  return {x: (bx * yy - by * xy) / determinant, y: (by * xx - bx * xy) / determinant};
}

function cylinderNormalize(vector) { const length = Math.hypot(...vector); return vector.map(value => value / length); }
function cylinderCross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function cylinderDot(a, b) { return a.reduce((sum, value, k) => sum + value * b[k], 0); }

function buildFeatureInventory(objects, paths = [], setup = {}) {
  const features = [], representations = [], coverage = [];
  for (const mesh of objects) {
    if (!mesh.faces?.length) { if (!mesh.group) representations.push({mesh_id: mesh.id, name: mesh.name, status: 'representation_only', reason: 'No independently classified face geometry; may be an edge representation'}); continue; }
    const consumed = new Set();
    for (const face of mesh.faces.filter(face => face.surface?.type === 'cylinder')) {
      const feature = inventoryCylinder(mesh, face, setup);
      features.push(inventoryOperationStatus(feature, paths));
      feature.face_ids.forEach(id => consumed.add(id));
    }
    for (const face of mesh.faces) if (!consumed.has(face.id)) {
      const feature = {id: `${mesh.id}:face:${face.id}`, mesh_id: mesh.id, model_id: mesh.model_id, face_ids: [face.id],
        kind: face.surface?.type === 'sphere' ? `${face.surface.orientation}_spherical_surface` : face.surface?.type === 'plane' ? 'plane' : 'unclassified_surface',
        surface: face.surface, world_bounds_mm: face.world_bounds_mm,
        planning_note: face.surface?.type === 'plane' ? 'Review as a protected finished plane, setup surface, or required stock-removal surface' : 'Review feature-specific machining and neighboring geometry'};
      features.push(inventoryOperationStatus(feature, paths)); consumed.add(face.id);
    }
    coverage.push({mesh_id: mesh.id, total_faces: mesh.faces.length, accounted_face_ids: [...consumed].sort((a, b) => a - b)});
  }
  return {features, representations, coverage, operation_warnings:paths.flatMap(path=>inventoryOperationWarnings(path).map(reason=>({operation_id:path.id,reason}))), unresolved_feature_ids: features.filter(feature => feature.status !== 'calculated_unreviewed').map(feature => feature.id),
    review_required_feature_ids: features.map(feature => feature.id),
    evidence: 'Inferred from native tessellation, normals, nearby planar faces and explicit saved face selections; not exact CAD topology or completed machining'};
}

function inventoryCylinder(mesh, face, setup) {
  const surface = face.surface, ends = [surface.axis_start_mm, surface.axis_end_mm];
  const caps = ends.map(end => mesh.faces.filter(other => other.id !== face.id && inventoryIsCylinderCap(other, end, surface)));
  const supports = ends.map(end => mesh.faces.filter(other => other.id !== face.id && inventoryPlaneAtEnd(other, end, surface.axis)));
  let through = null;
  if (surface.orientation === 'concave' && surface.closed_circumference_candidate) {
    if (caps[0].length !== caps[1].length && Math.max(caps[0].length, caps[1].length) === 1 && supports[0].length && supports[1].length) through = false;
    else if (!caps[0].length && !caps[1].length && supports[0].length && supports[1].length) through = true;
  }
  const faceIds = [face.id, ...caps.flat().map(cap => cap.id)];
  const world = ends.map(end => inventoryWorldPoint(mesh, end));
  const worldAxis = cylinderNormalize(world[1].map((value, k) => value - world[0][k]));
  const transform = inventoryUniformTransform(mesh.world_matrix_column_major);
  const vertical = Math.abs(worldAxis[2]) > 0.9999 && transform.supported;
  const openIndex = through === false ? (caps[0].length ? 1 : 0) : null;
  const entry = openIndex !== null ? world[openIndex] : world[0][2] > world[1][2] ? world[0] : world[1];
  const exit = openIndex !== null ? world[1 - openIndex] : world[0][2] > world[1][2] ? world[1] : world[0];
  const accessible = vertical && through !== null && entry[2] > exit[2];
  const top = setup.stock_top_world_mm;
  const kind = surface.orientation === 'concave' && surface.closed_circumference_candidate ? 'hole' : surface.orientation === 'convex' ? 'cylindrical_boss' : 'partial_cylindrical_surface';
  return {id: `${mesh.id}:cylinder:${face.id}`, mesh_id: mesh.id, model_id: mesh.model_id, face_ids: [...new Set(faceIds)], wall_face_id: face.id,
    kind, surface, world_bounds_mm:face.world_bounds_mm, through_model: through, termination: through === true ? 'through_model_inferred' : through === false ? 'blind_model_inferred' : 'unknown',
    cap_face_ids: caps.flat().map(cap => cap.id), supporting_plane_face_ids: [...new Set(supports.flat().map(plane => plane.id))],
    axis_world: worldAxis, axis_aligned_with_setup_z: vertical, accessible_from_setup_top: accessible,
    entry_world_mm: vertical ? entry : null, model_exit_or_floor_world_mm: vertical ? exit : null,
    model_axial_span_mm: surface.axial_span_mm, diameter_source_mm: surface.diameter_mm,
    diameter_world_mm: transform.supported ? surface.diameter_mm * transform.scale : null,
    radius_world_mm: transform.supported ? surface.radius_mm * transform.scale : null,
    model_axial_span_world_mm: transform.supported ? surface.axial_span_mm * transform.scale : null,
    transform_supported: transform.supported,
    entry_depth_from_stock_top_mm: vertical && Number.isFinite(top) ? top - entry[2] : null,
    model_end_depth_from_stock_top_mm: vertical && Number.isFinite(top) ? top - exit[2] : null,
    stock_through_depth_mm: through === true && Number.isFinite(setup.stock_thickness_mm) ? setup.stock_thickness_mm : null,
    planning_note: kind === 'hole' ? 'Choose drill or milling strategy and cutter reach; model-through does not establish physical-stock breakthrough or drill-tip allowance' : 'Preserve/review external geometry; do not classify an outward-normal boss as a hole'};
}

function inventoryUniformTransform(matrix) {
  const columns = [0, 4, 8].map(offset => matrix.slice(offset, offset + 3));
  const scales = columns.map(column => Math.hypot(...column));
  const scale = scales.reduce((sum, value) => sum + value, 0) / 3;
  const supported = scale > 0 && scales.every(value => Math.abs(value - scale) < scale * 1e-5) &&
    [[0, 1], [0, 2], [1, 2]].every(([a, b]) => Math.abs(cylinderDot(columns[a], columns[b])) < scale * scale * 1e-5);
  return {supported, scale};
}

function inventoryIsCylinderCap(face, end, cylinder) {
  if (!inventoryPlaneAtEnd(face, end, cylinder.axis)) return false;
  const bounds = face.source_bounds_mm, tolerance = Math.max(0.02, cylinder.radius_mm * 0.002);
  return [0, 1, 2].every(k => {
    const half = cylinder.radius_mm * Math.sqrt(Math.max(0, 1 - cylinder.axis[k] ** 2));
    return Math.abs(bounds.min[k] - (end[k] - half)) < tolerance && Math.abs(bounds.max[k] - (end[k] + half)) < tolerance;
  });
}

function inventoryPlaneAtEnd(face, end, axis) {
  const surface = face.surface;
  if (surface?.type !== 'plane' || Math.abs(cylinderDot(surface.normal, axis)) < 0.999) return false;
  if (Math.abs(cylinderDot(end.map((value, k) => value - surface.point_mm[k]), surface.normal)) > 0.005) return false;
  return [0, 1, 2].every(k => end[k] >= face.source_bounds_mm.min[k] - 0.01 && end[k] <= face.source_bounds_mm.max[k] + 0.01);
}

function inventoryWorldPoint(mesh, point) {
  const m = mesh.world_matrix_column_major;
  if (!m || m.length !== 16 || !m.every(Number.isFinite)) throw new Error('Feature inventory requires a finite native world matrix');
  return [0, 1, 2].map(k => m[k] * point[0] + m[k + 4] * point[1] + m[k + 8] * point[2] + m[k + 12]);
}

function inventoryOperationStatus(feature, paths) {
  const explicit = paths.filter(path => feature.face_ids.some(id => (path.selected_faces ?? path.stepmesh_face_selection_map ?? {})[feature.mesh_id]?.includes(id)));
  let status = !explicit.length ? (feature.kind === 'plane' || feature.kind === 'cylindrical_boss' ? 'requires_planning' : 'unassigned') :
    explicit.some(path => (path.calculation_state ?? path.emPathState) !== 1) ? 'selected_uncalculated' : 'calculated_unreviewed';
  let reason = !explicit.length ? 'No explicit face-selected operation is assigned; whole-model operations do not prove this feature is machined' :
    'Saved selection/state only; verify strategy, swept removal, protected neighbors and stock simulation';
  if (feature.kind === 'hole' && (!feature.transform_supported || !feature.axis_aligned_with_setup_z || !feature.accessible_from_setup_top || feature.through_model === null)) {
    status = 'requires_planning'; reason = 'Hole transform, machining-axis alignment or termination is unsupported/uncertain; do not automatically create a top-side drilling operation';
  }
  const plannedTools=explicit.flatMap(path=>path.tools??[]).filter(tool=>tool.planned||tool.id?.startsWith('planned-')||(tool.toolName??tool.name??'').startsWith('PLANNED - '));
  if(plannedTools.length){status='planned_tool_required';reason='Operation uses hypothetical tools that must be sourced and verified before machining';}
  const warnings=explicit.flatMap(inventoryOperationWarnings);
  if(warnings.length){status='requires_planning';reason='Assigned operation has incomplete or implausible parameters; inspect before machining';}
  return {...feature, operation_ids: explicit.map(path => path.id),procurement_required:plannedTools.length>0,
    operation_warnings:warnings,
    status, status_reason: reason};
}

function inventoryOperationWarnings(path){
  const warnings=[];
  if(path.depth&&(!Number.isFinite(path.depth.endDepth)||path.depth.endDepth<1e-6||path.depth.endDepth<=(path.depth.startDepth??0)))warnings.push('Depth does not define a plausible positive cutting interval; native automatic-depth behavior or an edited record needs review');
  for(const tool of path.tools??[])if([0,1].includes(tool.toolType??tool.type)&&tool.stepOverMM!==undefined&&(!(tool.stepOverMM>=1e-6)||!Number.isFinite(tool.stepOverMM)))warnings.push('Milling step-over is absent or implausibly small');
  return warnings;
}
