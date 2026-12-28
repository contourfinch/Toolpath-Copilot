import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function main(){
  const context=vm.createContext({});
  vm.runInContext(await readFile('native/camera-controls.js','utf8'),context);
  const bounds=[{min:[24,12,2],max:[36,24,2]},{min:[26,14,-11.5],max:[34,22,12]}];
  for(const [direction,up] of [[[1,-1,1],[0,0,1]],[[0,0,1],[0,1,0]],[[0,0,-1],[0,1,0]],[[0,-1,0],[0,0,1]],[[1,0,0],[0,0,1]],[[0,1,0],[0,0,1]],[[-1,0,0],[0,0,1]]]){
    for(const aspect of [0.5,1,2]){
      const camera=context.cameraForBounds(bounds,direction,up,aspect,1.2);
      context.validateInspectionCamera(camera);
      assert.deepEqual(Array.from(camera.target),[30,18,0.25]);
      const forward=context.cameraUnit(camera.target.map((v,i)=>v-camera.eye[i]));
      const right=context.cameraUnit(context.cameraCross(forward,up)),vertical=context.cameraUnit(context.cameraCross(right,forward));
      for(const b of bounds)for(const x of [b.min[0],b.max[0]])for(const y of [b.min[1],b.max[1]])for(const z of [b.min[2],b.max[2]]){
        const delta=[x,y,z].map((v,i)=>v-camera.target[i]);
        assert(Math.abs(context.cameraDot(delta,right))<=camera.orthographic_extents[1]+1e-6);
        assert(Math.abs(context.cameraDot(delta,vertical))<=camera.orthographic_extents[2]+1e-6);
      }
    }
  }
  const good=context.cameraForBounds(bounds,[1,-1,1],[0,0,1],1,1.3);
  assert.throws(()=>context.validateInspectionCamera({...good,eye:good.target}),/degenerate/);
  assert.throws(()=>context.validateInspectionCamera({...good,orthographic_extents:[0,0,1,-1]}),/positive/);
  assert.throws(()=>context.cameraForBounds([], [1,0,0],[0,0,1],1,1),/No geometry/);
  context.readModelObjects=()=>({objects:[{id:'mesh',faces:[{id:1,world_bounds_mm:bounds[0]}]}]});
  context.readToolpathGeometry=()=>({generated_geometry_present:true,meshes:[{bounds_world_mm:bounds[1]}]});
  assert.equal(context.inspectionBounds({object_id:'mesh',face_ids:[1],path_ids:['path']}).length,2);
  assert.throws(()=>context.inspectionBounds({object_id:'mesh',face_ids:[2]}),/Unknown selected/);
  context.readToolpathGeometry=()=>({generated_geometry_present:false});
  assert.throws(()=>context.inspectionBounds({object_id:'mesh',face_ids:[1],path_ids:['path']}),/missing generated/);
  console.log('Camera controls: all presets/aspects contain feature and below-model path bounds; invalid states and missing selections rejected');
}

await main();
