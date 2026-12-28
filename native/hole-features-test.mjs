import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function main() {
  const context = vm.createContext({});
  vm.runInContext(await readFile(new URL('./hole-features.js', import.meta.url), 'utf8'), context);
  testCylinderFitting(context);
  testFeatureInventory(context);
  console.log('Hole features: arbitrary-axis cylinders, boss exclusion, caps, through/blind inference, transformed setup and complete face accounting passed');
}

function testCylinderFitting(context) {
  for (const axis of [[0, 0, 1], [0.3, 0.4, Math.sqrt(0.75)]]) for (const sign of [-1, 1]) {
    const samples = cylinderSamples(axis, [12, -7, 4], 1.5875, 10, sign);
    const result = context.describeCylinder(samples.points, samples.normals);
    assert.equal(result.type, 'cylinder');
    assert.equal(result.orientation, sign === -1 ? 'concave' : 'convex');
    assert(Math.abs(result.diameter_mm - 3.175) < 1e-8);
    assert(Math.abs(result.axial_span_mm - 10) < 1e-8);
    assert(result.closed_circumference_candidate);
    assert(Math.abs(result.axis.reduce((sum, value, k) => sum + value * axis[k], 0)) > 0.999999);
  }
  const cone = cylinderSamples([0, 0, 1], [0, 0, 0], 2, 10, -1);
  for (let i = 0; i < cone.points.length; i++) {
    const point = cone.points[i], scale = 1 + point[2] * 0.05;
    point[0] *= scale; point[1] *= scale; cone.normals[i][2] = 0.1;
  }
  assert.equal(context.describeCylinder(cone.points, cone.normals).type, 'unclassified');
  const sphere = [], sphereNormals = [];
  for (let i = 1; i < 10; i++) for (let j = 0; j < 40; j++) {
    const a = i * Math.PI / 20, b = j * Math.PI / 20;
    const normal = [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)];
    sphere.push(normal.map(value => value * 10)); sphereNormals.push(normal);
  }
  assert.equal(context.describeCylinder(sphere, sphereNormals).type, 'unclassified');
  const partial = cylinderSamples([0, 0, 1], [0, 0, 0], 2, 10, -1, Math.PI);
  assert.equal(context.describeCylinder(partial.points, partial.normals).closed_circumference_candidate, false);
  const poles = cylinderSamples([0, 0, 1], [0, 0, 0], 2, 10, -1);
  poles.normals[0] = [NaN, NaN, NaN];
  assert.equal(context.describeCylinder(poles.points, poles.normals).type, 'cylinder');
  const mixed = cylinderSamples([0,0,1],[0,0,0],2,10,-1);
  mixed.normals[0] = mixed.normals[0].map(value => -value);
  assert.equal(context.describeCylinder(mixed.points,mixed.normals).type,'unclassified');
}

function cylinderSamples(axis, centre, radius, height, sign, arc = 2 * Math.PI) {
  const reference = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  let u = cross(axis, reference); u = u.map(value => value / Math.hypot(...u));
  const v = cross(axis, u), points = [], normals = [];
  for (const z of [0, height]) for (let i = 0; i < 128; i++) {
    const angle = arc * i / 128, radial = u.map((value, k) => value * Math.cos(angle) + v[k] * Math.sin(angle));
    points.push(centre.map((value, k) => value + z * axis[k] + radius * radial[k]));
    normals.push(radial.map(value => value * sign));
  }
  return {points, normals};
}

function testFeatureInventory(context) {
  const mesh = demoMesh(context), setup = {stock_top_world_mm: 11, stock_thickness_mm: 22};
  const paths = [{id: 'hole-path', selected_faces: {faces: [1]}, calculation_state: 0},
    {id: 'sphere-path', selected_faces: {faces: [7]}, calculation_state: 1},
    {id: 'whole-model', selected_object_ids: ['group'], calculation_state: 1}];
  const result = context.buildFeatureInventory([mesh, {id: 'edges', name: 'Edges'}], paths, setup);
  const holes = result.features.filter(feature => feature.kind === 'hole');
  assert.equal(holes.length, 5);
  assert.equal(holes.filter(hole => hole.through_model === true).length, 4);
  assert.equal(holes.filter(hole => hole.through_model === false).length, 1);
  const small = holes.find(hole => hole.wall_face_id === 1);
  assert.equal(small.status, 'selected_uncalculated');
  assert(Math.abs(small.diameter_world_mm - 3.175) < 1e-8);
  assert.equal(small.entry_world_mm[2], 1);
  assert.equal(small.model_exit_or_floor_world_mm[2], -9);
  assert.equal(small.model_end_depth_from_stock_top_mm, 20);
  assert.equal(small.stock_through_depth_mm, 22);
  const blind = holes.find(hole => hole.wall_face_id === 5);
  assert.equal(blind.model_end_depth_from_stock_top_mm, 15);
  assert.equal(blind.cap_face_ids[0], 6);
  assert.equal(blind.stock_through_depth_mm, null);
  assert.equal(blind.status, 'unassigned');
  assert.equal(result.features.filter(feature => feature.kind === 'cylindrical_boss').length, 1);
  assert(result.features.filter(feature => feature.kind === 'plane').every(feature => feature.status === 'requires_planning'));
  assert.equal(result.features.find(feature => feature.face_ids.includes(7)).status, 'calculated_unreviewed');
  assert.equal(result.coverage[0].total_faces, 17);
  assert.equal(result.coverage[0].accounted_face_ids.length, 17);
  const scaled = {...mesh, world_matrix_column_major: [2,0,0,0, 0,2,0,0, 0,0,2,0, 0,0,0,1]};
  const scaledHole = context.buildFeatureInventory([scaled], [], setup).features.find(feature => feature.wall_face_id === 1);
  assert(Math.abs(scaledHole.diameter_world_mm - 6.35) < 1e-8);
  const sheared = {...mesh, world_matrix_column_major: [1,0,0,0, 0.1,1,0,0, 0,0,1,0, 0,0,0,1]};
  const unsupported = context.buildFeatureInventory([sheared], [], setup).features.find(feature => feature.wall_face_id === 1);
  assert.equal(unsupported.transform_supported, false); assert.equal(unsupported.status, 'requires_planning');
  const rotated = {...mesh, world_matrix_column_major: [1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,0,0,1]};
  const tilted = context.buildFeatureInventory([rotated], [], setup).features.find(feature => feature.wall_face_id === 1);
  assert.equal(tilted.axis_aligned_with_setup_z, false); assert.equal(tilted.entry_world_mm, null);
  assert.equal(tilted.status, 'requires_planning');
  const flipped={...mesh,world_matrix_column_major:[1,0,0,0,0,-1,0,0,0,0,-1,0,0,0,0,1]};
  const underside=context.buildFeatureInventory([flipped],[],setup).features.find(feature=>feature.wall_face_id===5);
  assert.equal(underside.axis_aligned_with_setup_z,true);
  assert.equal(underside.accessible_from_setup_top,false);
  assert.equal(underside.status,'requires_planning');
}

function demoMesh(context) {
  const faces = [], addCylinder = (id, centre, radius, height, sign) => {
    const samples = cylinderSamples([0,0,1], centre, radius, height, sign), surface = context.describeCylinder(samples.points, samples.normals);
    faces.push({id, surface, source_bounds_mm: {min: [centre[0]-radius,centre[1]-radius,centre[2]], max:[centre[0]+radius,centre[1]+radius,centre[2]+height]}});
  };
  addCylinder(1,[17,50,0],1.5875,10,-1); addCylinder(2,[25,50,0],1,10,-1);
  addCylinder(3,[33,50,0],0.5,10,-1); addCylinder(4,[50,50,0],10,10,-1);
  addCylinder(5,[75,50,5],10,5,-1); addCylinder(15,[75,15,10],10,5,1);
  const plane = (id, point, normal, min, max) => faces.push({id, surface:{type:'plane',point_mm:point,normal}, source_bounds_mm:{min,max}});
  plane(6,[75,50,5],[0,0,1],[65,40,5],[85,60,5]);
  for (const [id,orientation] of [[7,'convex'],[8,'concave']]) faces.push({id,surface:{type:'sphere',radius_mm:10,orientation},source_bounds_mm:{min:[0,0,0],max:[20,20,20]}});
  plane(9,[50,50,10],[0,0,1],[0,0,10],[100,100,10]);
  plane(10,[50,50,0],[0,0,-1],[0,0,0],[100,100,0]);
  plane(11,[100,50,5],[1,0,0],[100,0,0],[100,100,10]);
  plane(12,[50,0,5],[0,-1,0],[0,0,0],[100,0,10]);
  plane(13,[0,50,5],[-1,0,0],[0,0,0],[0,100,10]);
  plane(14,[50,100,5],[0,1,0],[0,100,0],[100,100,10]);
  plane(16,[75,15,10],[0,0,-1],[65,5,10],[85,25,10]);
  plane(17,[75,15,15],[0,0,1],[65,5,15],[85,25,15]);
  return {id:'faces',model_id:1,name:'Faces',world_matrix_column_major:[1,0,0,0,0,1,0,0,0,0,1,0,-50,-75,-9,1],faces};
}

await main();
