import {writeFile,mkdir} from 'node:fs/promises';
import {dirname,isAbsolute,extname} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';

export const modelSnapshotSchema=z.object({path:z.string().min(1).max(1024),model_id:z.number().int().positive()}).strict();

export async function exportModelSnapshot(scene,request){
  const {path,model_id}=modelSnapshotSchema.parse(request);
  if(!isAbsolute(path)||extname(path).toLowerCase()!=='.json')throw Error('Expected a new absolute JSON snapshot path');
  const meshes=scene.meshes.filter(mesh=>mesh.model_id===model_id).map(worldMesh);
  if(!meshes.length)throw Error('No STEP face tessellation for requested model');
  const limitations=['Native indexed tessellation, not exact BRep or remaining stock.','Document-local face IDs; cutter/holder access and machining coverage remain unverified.'];
  const snapshot={version:1,model_id,coordinate_space:'native_world',meshes,limitations};
  const content=JSON.stringify(snapshot);
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,content,{flag:'wx'});
  return {ok:true,path,model_id,sha256:createHash('sha256').update(content).digest('hex'),mesh_count:meshes.length,
    triangle_count:meshes.reduce((sum,m)=>sum+m.indices.length/3,0),coordinate_space:'native_world',limitations};
}

export function worldMesh(mesh){
  const p=mesh.positions,m=mesh.world_matrix_column_major,indices=mesh.indices,ids=mesh.vertex_face_ids;
  if(!Array.isArray(p)||p.length%3||!p.every(Number.isFinite)||!Array.isArray(m)||m.length!==16||!m.every(Number.isFinite)||
      !Array.isArray(indices)||!indices.length||indices.length%3||!Array.isArray(ids)||ids.length!==p.length/3||
      indices.some(i=>!Number.isInteger(i)||i<0||i>=ids.length))throw Error('Invalid indexed model tessellation');
  if([m[3],m[7],m[11],m[15]-1].some(v=>Math.abs(v)>1e-6))throw Error('Expected affine model transform');
  for(let i=0;i<indices.length;i+=3){
    const face=ids[indices[i]];
    if(!Number.isInteger(face)||face<=0||ids[indices[i+1]]!==face||ids[indices[i+2]]!==face)throw Error('Triangle must belong to one positive face ID');
  }
  const positions=[];
  for(let i=0;i<p.length;i+=3)for(let row=0;row<3;row++)positions.push(m[row]*p[i]+m[4+row]*p[i+1]+m[8+row]*p[i+2]+m[12+row]);
  return {id:mesh.id,model_id:mesh.model_id,source_world_matrix_column_major:m,positions,indices,vertex_face_ids:ids};
}
