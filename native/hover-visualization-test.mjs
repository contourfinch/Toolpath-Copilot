import assert from 'node:assert/strict';
import {buildHoverScene,pickHoverFace} from './hover-picking.mjs';
import {renderFaceIds,faceMask} from './hover-visualization.mjs';

function main(){
  const mesh={id:'mesh',model_id:1,world_matrix_column_major:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],
    positions:[-1,-1,0,1,-1,0,0,1,0,-.5,-.5,2,.5,-.5,2,0,.5,2],indices:[0,1,2,3,4,5],vertex_face_ids:[1,1,1,2,2,2],
    faces:[{id:1,world_bounds_mm:{min:[-1,-1,0],max:[1,1,0]}},{id:2,world_bounds_mm:{min:[-.5,-.5,2],max:[.5,.5,2]}}]};
  const scene=buildHoverScene({meshes:[mesh]}),frame={camera:{eye:[0,0,10],target:[0,0,0],up:[0,1,0],orthographic_extents:[-2,2,2,-2]},viewport:{width:100,height:100},visible_model_ids:[1]};
  const buffer=renderFaceIds(scene,frame),centre=50*100+50;
  assert.equal(buffer.ids[centre],buffer.tokens.get('mesh:2'));
  const rear=faceMask(buffer,'mesh:1',[255,0,0]);assert.equal(rear[centre*4+3],0,'Occluded rear face must not paint over front face');
  const front=faceMask(buffer,'mesh:2',[255,0,0]);assert.equal(front[centre*4+3],100);assert.equal(front[centre*4+2],100);
  assert.equal(front[0],0);assert.equal(front[3],0);
  const hit=pickHoverFace(scene,frame,[50.5,50.5]);assert.equal(hit.face_id,2);
  assert(renderFaceIds(scene,{...frame,visible_model_ids:[]}).ids.every(v=>v===0));
  const limited=renderFaceIds(scene,{...frame,viewport:{width:2000,height:1000}});assert.equal(limited.width,900);assert.equal(limited.height,450);
  console.log('Hover overlay: projection matches picking, nearest-face depth masking, transparency and bounded bitmap dimensions passed');
}
main();
