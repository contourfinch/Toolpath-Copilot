// Fits native tessellation; these are inferred surfaces, not exact CAD topology.
function describeFaceSurface(points, normals) {
  const evidence = 'fit to Studio source-space tessellation and normals';
  if (points.length < 4 || points.length !== normals.length) return {type: 'unclassified', evidence};
  const valid = normals.map((n,i)=>({normal:n,point:points[i]})).filter(pair=>pair.normal.every(Number.isFinite) && Math.hypot(...pair.normal)>0.5);
  if (valid.length < points.length * 0.9) return {type: 'unclassified', evidence};
  points=valid.map(pair=>pair.point); normals=valid.map(pair=>pair.normal);
  const mean = [0, 1, 2].map(k => points.reduce((sum, point) => sum + point[k], 0) / points.length);
  const normal = normalizeFaceVector([0, 1, 2].map(k => normals.reduce((sum, value) => sum + value[k], 0)));
  if (normal) {
    const error = points.reduce((max, point) => Math.max(max, Math.abs(point.reduce((sum, value, k) => sum + (value - mean[k]) * normal[k], 0))), 0);
    const alignment = normals.reduce((min, value) => Math.min(min, value.reduce((sum, n, k) => sum + n * normal[k], 0)), 1);
    if (error < 0.002 && alignment > 0.99) return {type: 'plane', point_mm: mean, normal, max_error_mm: error, evidence};
  }
  const normalSpan=[0,1,2].map(row=>[...([0,1,2].map(col=>normals.reduce((sum,n)=>sum+n[row]*n[col],0)/normals.length)),0]);
  if(!solveFaceCentre(normalSpan))return {type:'unclassified',evidence};
  const relative = points.map(point => point.map((value, k) => value - mean[k]));
  const squares = relative.map(point => point.reduce((sum, value) => sum + value * value, 0));
  const average = squares.reduce((sum, value) => sum + value, 0) / squares.length;
  const matrix = Array.from({length: 3}, () => [0, 0, 0, 0]);
  relative.forEach((point, i) => {
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) matrix[row][col] += 4 * point[row] * point[col];
      matrix[row][3] += 2 * point[row] * (squares[i] - average);
    }
  });
  const offset = solveFaceCentre(matrix);
  if (!offset) return {type: 'unclassified', evidence};
  const centre = mean.map((value, k) => value + offset[k]);
  const radii = points.map(point => Math.hypot(...point.map((value, k) => value - centre[k])));
  const radius = radii.reduce((sum, value) => sum + value, 0) / radii.length;
  if (!(radius > 0)) return {type: 'unclassified', evidence};
  const error = radii.reduce((max, value) => Math.max(max, Math.abs(value - radius)), 0);
  const alignment = points.map((point, i) => point.reduce((sum, value, k) => sum + (value - centre[k]) * normals[i][k], 0) / radii[i]);
  if (error > Math.max(0.002, radius * 0.001) || alignment.some(value => Math.abs(value) < 0.99)) return {type: 'unclassified', evidence};
  return {type: 'sphere', centre_mm: centre, radius_mm: radius,
    orientation: alignment.reduce((sum, value) => sum + value, 0) > 0 ? 'convex' : 'concave', max_error_mm: error, evidence};
}

function normalizeFaceVector(value) {
  const length = Math.hypot(...value);
  return length > 1e-9 ? value.map(n => n / length) : null;
}

function solveFaceCentre(matrix) {
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) if (Math.abs(matrix[row][col]) > Math.abs(matrix[pivot][col])) pivot = row;
    if (Math.abs(matrix[pivot][col]) < 1e-8) return null;
    [matrix[pivot], matrix[col]] = [matrix[col], matrix[pivot]];
    const divisor = matrix[col][col];
    for (let k = col; k < 4; k++) matrix[col][k] /= divisor;
    for (let row = 0; row < 3; row++) if (row !== col) {
      const factor = matrix[row][col];
      for (let k = col; k < 4; k++) matrix[row][k] -= factor * matrix[col][k];
    }
  }
  return matrix.map(row => row[3]);
}
