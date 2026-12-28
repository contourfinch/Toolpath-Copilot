import assert from 'node:assert/strict';
import {buildHoverScene,pickHoverFace,describeHover,hoverRay} from './hover-picking.mjs';

function main() {
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const snapshot={project:{name:'fixture'},basis:'fixture',inventory:{features:[{id:'hole',mesh_id:'mesh',face_ids:[7],diameter_world_mm:2}]},meshes:[{
    id:'mesh',model_id:1,model_name:'test',world_matrix_column_major:matrix,
    positions:[-1,-1,0,1,-1,0,0,1,0,-1,-1,2,1,-1,2,0,1,2],
    vertex_face_ids:[8,8,8,7,7,7],indices:[0,1,2,3,4,5],
    faces:[{id:8,world_bounds_mm:{min:[-1,-1,0],max:[1,1,0]}},{id:7,world_bounds_mm:{min:[-1,-1,2],max:[1,1,2]}}]
  }]};
  const frame={camera:{eye:[0,0,10],target:[0,0,0],up:[0,1,0],orthographic_extents:[-2,2,2,-2]},viewport:{width:400,height:400},cursor:{local:[200,200]},visible_model_ids:[1],setup:'top'};
  const scene=buildHoverScene(snapshot),hit=pickHoverFace(scene,frame);
  assert.equal(hit.face_id,7);assert.deepEqual(hit.point_world_mm,[0,0,2]);
  assert.equal(describeHover(scene,hit,frame).features[0].id,'hole');
  assert.equal(pickHoverFace(scene,frame,[399,0]),null);
  assert.equal(pickHoverFace(scene,{...frame,visible_model_ids:[]}),null);
  assert.deepEqual(hoverRay(frame.camera,frame.viewport,[0,0]).origin,[-2,2,10]);
  assert.deepEqual(hoverRay({...frame.camera,eye:[0,0,-10]},frame.viewport,[200,200]).direction,[0,0,1]);
  const bad=structuredClone(snapshot);bad.meshes[0].indices=[0,1,3];assert.throws(()=>buildHoverScene(bad),/Invalid indexed/);
  // Nonsequential indices must resolve the indexed face, not consecutive position triples.
  const indexed=structuredClone(snapshot);indexed.meshes[0].indices=[5,3,4,2,0,1];
  assert.equal(pickHoverFace(buildHoverScene(indexed),frame).face_id,7);
  console.log('Hover picking: indexed face IDs, nearest-surface occlusion, miss, hidden models, camera axes and feature mapping passed');
}

main();
