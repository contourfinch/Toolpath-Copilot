import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {outlineSchema,validateOutlineTransform,extractPlanarBoundaries} from './planar-outlines.mjs';

async function main(){
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  validateOutlineTransform(identity);
  validateOutlineTransform([-1,0,0,0,0,1,0,0,0,0,-1,0,0,0,10.5,1]);
  validateOutlineTransform([0,1,0,0,-1,0,0,0,0,0,1,0,100,20,-6,1]);
  for(const [index,value] of [[0,2],[3,1],[10,-1],[12,Infinity]]){
    const bad=identity.slice();bad[index]=value;assert.throws(()=>validateOutlineTransform(bad));
  }
  assert.throws(()=>validateOutlineTransform([1,0,0,0,0,0,1,0,0,-1,0,0,0,0,0,1]),/horizontal/);
  validateOutlineTransform([1,0,0,0,0,0,1,0,0,-1,0,0,0,0,0,1],true);
  validateOutlineTransform(identity.map((v,i)=>[0,5,10].includes(i)?v*0.125:v));
  assert(!outlineSchema.safeParse({}).success);
  const dir=await mkdtemp(join(tmpdir(),'makera-outlines-'));
  try{
    const source=join(dir,'input.step'),path=join(dir,'existing.dxf');
    await writeFile(source,'fixture');await writeFile(path,'keep');
    const args={source_path:source,path,plane_z_mm:12,world_matrix_column_major:identity};
    assert(!outlineSchema.safeParse({...args,world_plane_z_mm:12}).success);
    assert(outlineSchema.safeParse({...args,plane_z_mm:undefined,world_plane_z_mm:12}).success);
    await assert.rejects(extractPlanarBoundaries(args),/overwrite/);
    assert.equal(await readFile(path,'utf8'),'keep');
    await assert.rejects(extractPlanarBoundaries({...args,source_path:'relative.step'}),/absolute STEP/);
    await assert.rejects(extractPlanarBoundaries({...args,path:join(dir,'bad.mks')}),/absolute .dxf/);
    console.log('Planar outlines: source/world plane selection, arbitrary rotation and uniform scale, shear/reflection rejection and overwrite protection passed');
  }finally{await rm(dir,{recursive:true,force:true});}
}

await main();
