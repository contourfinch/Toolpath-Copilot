import assert from 'node:assert/strict';
import {mkdtemp,readFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createMachiningBoundary,renderBoundary} from './machining-boundary.mjs';

async function main(){
  const directory=await mkdtemp(join(tmpdir(),'makera-boundary-')),path=join(directory,'region.dxf');
  try{
    const request={path,shape:{kind:'rectangle',min:[-42,6],max:[-18,30]}};
    const result=await createMachiningBoundary(request);
    assert.equal(result.imported,false);
    assert.deepEqual(result.bounds_xy,{min:[-42,6],max:[-18,30]});
    const dxf=await readFile(path,'utf8'),pairs=parsePairs(dxf);
    assert(pairs.some(([code,value])=>code===70&&value==='1'));
    assert.deepEqual(pairs.filter(([code])=>code===10||code===20).map(([,value])=>Number(value)),[-42,6,-18,6,-18,30,-42,30]);
    await assert.rejects(createMachiningBoundary(request),/EEXIST/);
    assert.equal(await readFile(path,'utf8'),dxf);
    await assert.rejects(createMachiningBoundary({...request,path:'relative.dxf'}),/absolute/);
    const circle=renderBoundary({path,shape:{kind:'circle',center:[-30,18],radius:10}});
    assert.deepEqual(circle.bounds,{min:[-40,8],max:[-20,28]});
    assert(parsePairs(circle.dxf).some(([code,value])=>code===0&&value==='CIRCLE'));
    renderBoundary({path,shape:{kind:'polygon',points:[[0,0],[5,0],[5,5],[2,2],[0,5]]}});
    for(const shape of [
      {kind:'rectangle',min:[1,0],max:[0,2]},
      {kind:'circle',center:[0,0],radius:-1},
      {kind:'polygon',points:[[0,0],[1,1],[2,2]]},
      {kind:'polygon',points:[[0,0],[2,0],[2,2],[0,0]]},
      {kind:'polygon',points:[[0,0],[4,3],[0,4],[3,0]]}
    ])assert.throws(()=>renderBoundary({path,shape}));
    console.log('Machining boundary: closed world-coordinate DXF, shape validation and overwrite refusal passed');
  }finally{
    await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
    assert.equal(dirname(resolve(directory)),resolve(tmpdir()));
    await rmdir(directory);
  }
}

function parsePairs(dxf){
  const lines=dxf.trimEnd().split('\n');
  return Array.from({length:lines.length/2},(_,i)=>[Number(lines[i*2]),lines[i*2+1]]);
}

await main();
