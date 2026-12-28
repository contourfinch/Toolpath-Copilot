import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const ctx=vm.createContext({});
vm.runInContext(await readFile('native/model-contour.js','utf8'),ctx);
const model={id:3,visible:true}, members=[
  {id:'group',group:true,model_id:3},
  {id:'faces',faces:[{}],flags:0x400,model_id:3},
  {id:'edges',flags:0x800,model_id:3}];
assert.deepEqual(Array.from(ctx.modelContourTargets({object_ids:['group']},[model],members)),['faces','edges']);
for(const id of ['unknown','edges'])assert.throws(()=>ctx.modelContourTargets({object_ids:[id]},[model],members));
assert.throws(()=>ctx.modelContourTargets({object_ids:['group']},[model],[...members,{...members[1],id:'second'}]));

const stockHeight=35, tool={toolType:1,fluteLength:12};
const traced={id:'outline',vertex_count:8,bounds_world_mm:{min:[-10,-9,-11],max:[10,9,-11]}};
Object.assign(ctx,{readSceneMeshGeometry:()=>new Map([['outline',traced]]),
  boundsInSetupFrame:bounds=>bounds,activeSetupKey:()=>0});
const path={selectModel:true,outerContourOnly:true,selectedmeshes:['outline'],lstContourMeshID:['outline'],
  contourPosition:0,depth:{startDepth:0,endDepth:28.5},endOffset:-20.5,tools:[tool]};
const project={machining_mode:'three_axis',stock_mm:{height:stockHeight}};
assert.equal(ctx.preflightModelContourGeneration(path,project),8);
assert.throws(()=>ctx.preflightModelContourGeneration({...path,endOffset:0},project),/flute/);
assert.throws(()=>ctx.preflightModelContourGeneration({...path,depth:{...path.depth,endDepth:8}},project),/outline depth/);
const output={meshes:[{bounds_setup_mm:{min:[0,0,9.5]}}]};
assert(ctx.checkModelContourDepth(output,35,8).matches);
assert.equal(ctx.checkModelContourDepth(output,35,28.5).matches,false);
assert.equal(ctx.checkModelContourDepth({meshes:[]},35,8).matches,false);
traced.bounds_world_mm.max[2]=0;
assert.throws(()=>ctx.preflightModelContourGeneration(path,project),/planar/);
console.log('Model contour: STEP selection, traced plane, effective depth, tool reach and generated endpoint passed');
