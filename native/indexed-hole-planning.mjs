// Numeric planning helpers; source declarations are separate from fitted wall evidence.
export function groupCoaxialCylinderFaces(meshes, {axis_tolerance_rad = 0.001, position_tolerance_mm = 0.02, radius_tolerance_mm = 0.01} = {}) {
  for (const value of [axis_tolerance_rad, position_tolerance_mm, radius_tolerance_mm]) positive(value, 'Grouping tolerance');
  const groups = [];
  for (const mesh of meshes) for (const face of mesh.faces ?? []) {
    const surface = face.surface;
    if (surface?.type !== 'cylinder' || surface.orientation !== 'concave') continue;
    const wall = normalizeWall(mesh.id, face);
    const group = groups.find(candidate => candidate.mesh_id === mesh.id && candidate.walls.every(other =>
      coaxialWalls(other, wall, axis_tolerance_rad, position_tolerance_mm, radius_tolerance_mm)));
    if (group) group.walls.push(wall);
    else groups.push({mesh_id: mesh.id, walls: [wall]});
  }
  return groups.map(summarizeWallGroup);
}

function normalizeWall(meshId, face) {
  const surface = face.surface;
  const axis = normalize(vector(surface.axis, 'Cylinder axis'));
  const dominant = axis.map(Math.abs).indexOf(Math.max(...axis.map(Math.abs)));
  if (axis[dominant] < 0) for (let i = 0; i < 3; i++) axis[i] = -axis[i];
  const point = vector(surface.axis_point_mm, 'Cylinder axis point');
  return {mesh_id: meshId, face_id: face.id, axis, axis_point_mm: point,
    axis_start_mm: vector(surface.axis_start_mm, 'Cylinder start'),
    axis_end_mm: vector(surface.axis_end_mm, 'Cylinder end'),
    radius_mm: positive(surface.radius_mm, 'Cylinder radius'), source_fit: surface};
}

function coaxialWalls(a, b, angleTolerance, positionTolerance, radiusTolerance) {
  if (dot(a.axis, b.axis) < Math.cos(angleTolerance) || Math.abs(a.radius_mm - b.radius_mm) > radiusTolerance) return false;
  return [a.axis_start_mm, a.axis_end_mm].every(point => lineDistance(point, b.axis_point_mm, b.axis) <= positionTolerance) &&
    [b.axis_start_mm, b.axis_end_mm].every(point => lineDistance(point, a.axis_point_mm, a.axis) <= positionTolerance);
}

function summarizeWallGroup(group) {
  const reference = group.walls[0], axis = reference.axis;
  const offset = dot(reference.axis_point_mm, axis);
  const origin = reference.axis_point_mm.map((value, i) => value - offset * axis[i]);
  const segments = group.walls.map(wall => ({face_id: wall.face_id,
    interval_mm: [dot(subtract(wall.axis_start_mm, origin), axis), dot(subtract(wall.axis_end_mm, origin), axis)].sort((a, b) => a - b),
    source_fit: wall.source_fit}));
  const intervals = segments.map(segment => segment.interval_mm);
  return {id: `${group.mesh_id}:coaxial:${group.walls.map(wall => wall.face_id).join('-')}`,
    mesh_id: group.mesh_id, face_ids: group.walls.map(wall => wall.face_id), axis_source: axis,
    axis_point_source_mm: origin, diameter_source_mm: 2 * reference.radius_mm,
    axial_extent_mm: [Math.min(...intervals.map(interval => interval[0])), Math.max(...intervals.map(interval => interval[1]))],
    segments, termination: 'unknown', through_model: null,
    evidence: 'Coaxial concave wall-fit candidate only; fragments, curved mouths and gaps do not establish a single bore, entry, blind point or through termination. Reconcile with source geometry.'};
}

export function validateIndexedDrillGeometry({diameter_mm, entry_z_mm, full_diameter_end_z_mm, point_angle_deg, tip_allowance_mm, tool, tolerance_mm = 0.01}) {
  positive(diameter_mm, 'Declared diameter');
  finite(entry_z_mm, 'Highest material entry Z');
  finite(full_diameter_end_z_mm, 'Full-diameter end Z');
  positive(tolerance_mm, 'Tolerance');
  if (!(entry_z_mm > full_diameter_end_z_mm)) throw new Error('Indexed drilling must descend from entry Z to full-diameter end Z');
  const blockers = [], warnings = [];
  if (!tool || tool.cutter_type !== 'drill') blockers.push('A real drill catalog record is required');
  if (tool?.planned || tool?.id?.startsWith('planned-')) blockers.push('Hypothetical tooling does not establish catalog capability');
  if (!Number.isFinite(tool?.diameter_mm) || Math.abs(tool.diameter_mm - diameter_mm) > tolerance_mm) blockers.push('Drill diameter must match the declared bore; larger drills are not a milling substitute');
  const allowance = declaredPointAllowance(diameter_mm, point_angle_deg, tip_allowance_mm, tolerance_mm);
  const catalogAngle = tool?.point_or_included_angle_deg;
  let pointMatches = null;
  if (validPointAngle(catalogAngle)) {
    const catalogAllowance = drillPointLength(diameter_mm, catalogAngle);
    pointMatches = Math.abs(catalogAllowance - allowance) <= tolerance_mm;
    if (!pointMatches) blockers.push('Declared point allowance does not match the catalog drill-point angle');
  } else warnings.push('Catalog drill-point angle is unknown; declared allowance is a planning assumption, not verified cutter geometry');
  const tipEnd = full_diameter_end_z_mm - allowance;
  const engagement = entry_z_mm - tipEnd;
  if (!Number.isFinite(tool?.flute_length_mm) || tool.flute_length_mm <= 0) blockers.push('Catalog flute reach is unknown');
  else if (engagement > tool.flute_length_mm + tolerance_mm) blockers.push('Highest material entry to tip exceeds catalog flute reach');
  return {configuration_valid: blockers.length === 0, point_geometry_verified: pointMatches === true,
    entry_z_mm, full_diameter_end_z_mm, tip_end_z_mm: tipEnd, tip_allowance_mm: allowance,
    maximum_flute_engagement_mm: engagement, full_diameter_interval_mm: [full_diameter_end_z_mm, entry_z_mm],
    native_axis_depth: {startDepth: -entry_z_mm, endDepth: -full_diameter_end_z_mm},
    blockers, warnings,
    scope: 'Declared active indexed frame, highest existing material entry over the full bore footprint, and catalog numeric geometry only. Does not verify source/stock registration, angle/pivot, holder clearance, calculation or removed stock.'};
}

function declaredPointAllowance(diameter, angle, explicitAllowance, tolerance) {
  if (angle !== undefined && !validPointAngle(angle)) throw new Error('Point angle must be between 0 and 180 degrees');
  if (explicitAllowance !== undefined && (!Number.isFinite(explicitAllowance) || explicitAllowance < 0)) throw new Error('Tip allowance must be finite and nonnegative');
  if (explicitAllowance === undefined && angle === undefined) throw new Error('Declare a point angle or explicit tip allowance');
  const calculated = angle === undefined ? explicitAllowance : drillPointLength(diameter, angle);
  if (explicitAllowance !== undefined && Math.abs(calculated - explicitAllowance) > tolerance) throw new Error('Point angle and explicit tip allowance disagree');
  return calculated;
}

function validPointAngle(value) { return Number.isFinite(value) && value > 0 && value < 180; }
function drillPointLength(diameter, angle) { return diameter / 2 / Math.tan(angle * Math.PI / 360); }

export function validateOpposedDrillOverlap({required_interval_mm, full_diameter_intervals_mm, minimum_overlap_mm = 0.05, tolerance_mm = 0.01}) {
  const required = interval(required_interval_mm, 'Required source-axis interval');
  positive(minimum_overlap_mm, 'Minimum full-diameter overlap');
  positive(tolerance_mm, 'Tolerance');
  if (!Array.isArray(full_diameter_intervals_mm) || full_diameter_intervals_mm.length < 2) throw new Error('At least two full-diameter pass intervals are required');
  const intervals = full_diameter_intervals_mm.map(value => interval(value, 'Pass source-axis interval')).sort((a, b) => a[0] - b[0]);
  const blockers = [], overlaps = [];
  let end = intervals[0][1];
  if (intervals[0][0] > required[0] + tolerance_mm) blockers.push('Full diameter does not reach the first required model surface');
  for (const current of intervals.slice(1)) {
    const overlap = Math.min(end, current[1]) - current[0];
    overlaps.push(overlap);
    if (overlap < minimum_overlap_mm - tolerance_mm) blockers.push('Opposed full-diameter intervals leave a gap or insufficient overlap; meeting drill tips is not enough');
    end = Math.max(end, current[1]);
  }
  if (end < required[1] - tolerance_mm) blockers.push('Full diameter does not reach the opposite required model surface');
  return {coverage_complete: blockers.length === 0, required_interval_mm: required,
    full_diameter_intervals_mm: intervals, overlap_lengths_mm: overlaps, blockers,
    scope: 'Intervals must share the same source-axis parameter after indexed-frame transformation; this does not establish registration or drill reach.'};
}

function interval(value, name) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite) || value[0] >= value[1]) throw new Error(`${name} must be finite increasing endpoints`);
  return value.slice();
}

function vector(value, name) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw new Error(`${name} must be three finite values`);
  return value.slice();
}

function positive(value, name) { finite(value, name); if (value <= 0) throw new Error(`${name} must be positive`); return value; }
function finite(value, name) { if (!Number.isFinite(value)) throw new Error(`${name} must be finite`); return value; }
function normalize(value) { const length = positive(Math.hypot(...value), 'Axis length'); return value.map(component => component / length); }
function subtract(a, b) { return a.map((value, i) => value - b[i]); }
function dot(a, b) { return a.reduce((sum, value, i) => sum + value * b[i], 0); }
function lineDistance(point, origin, axis) { const delta = subtract(point, origin), axial = dot(delta, axis); return Math.hypot(...delta.map((value, i) => value - axial * axis[i])); }
