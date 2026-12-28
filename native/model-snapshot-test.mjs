import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {worldMesh,exportModelSnapshot} from './model-snapshot.mjs';

const mesh={id:'mesh',model_id:2,positions:[0,0,0,1,0,0,0,1,0],indices:[0,1,2],vertex_face_ids:[7,7,7],
  world_matrix_column_major:[0,1,0,0,-1,0,0,0,0,0,1,0,10,20,30,1]};
assert.deepEqual(worldMesh(mesh).positions,[10,20,30,10,21,30,9,20,30]);
assert.throws(()=>worldMesh({...mesh,indices:[0,1,99]}),/Invalid indexed/);
assert.throws(()=>worldMesh({...mesh,vertex_face_ids:[7,8,7]}),/one positive face/);
const folder=await mkdtemp(join(tmpdir(),'makera-model-snapshot-'));
try{
  const path=join(folder,'model.json');
  const result=await exportModelSnapshot({meshes:[mesh]},{path,model_id:2});
  assert.equal(result.triangle_count,1);
  assert.equal(JSON.parse(await readFile(path,'utf8')).coordinate_space,'native_world');
  await assert.rejects(exportModelSnapshot({meshes:[mesh]},{path,model_id:2}),/EEXIST/);
  await assert.rejects(exportModelSnapshot({meshes:[mesh]},{path:join(folder,'other.json'),model_id:3}),/No STEP/);
}finally{await rm(folder,{recursive:true,force:true});}
console.log('Model snapshot transform, face ownership, corruption and no-overwrite checks passed.');
