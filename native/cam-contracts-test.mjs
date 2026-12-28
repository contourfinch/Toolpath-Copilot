import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {z} from 'zod';
import {boundarySchema} from './machining-boundary.mjs';

const bridge=await readFile('native/bridge.js','utf8');
const server=await readFile('native/mcp-server.mjs','utf8');
const lifecycle=await readFile('native/path-lifecycle.js','utf8');
const clone=v=>JSON.parse(JSON.stringify(v));
const functions=(source,names)=>names.map(name=>{
  const start=source.indexOf('function '+name+'(');
  assert(start>=0,name);
  const end=source.indexOf('\nfunction ',start+1);
  return source.slice(start,end<0?undefined:end);
}).join('\n');

function checkFaceSelection(){
  // Model numeric IDs read as floats may compare equal but miss RPC numeric Set lookups.
  class NativeSet extends Set{has(key){return typeof key==='string'&&super.has(key)}}
  const objects=[{id:'m',faces:[{id:3},{id:7}]}];
  const validate=vm.runInNewContext(functions(bridge,['validateFaceSelection'])+';validateFaceSelection',
    {Set:NativeSet,readModelObjects:()=>({objects})});
  const select=ids=>validate({object_ids:['m'],selected_faces:{m:ids}});
  select([3]);select([3,7]);
  for(const bad of [[],[3,3],[0],[-1],['3'],[3.1],[4],[3,4]])assert.throws(()=>select(bad),/face/);
}

async function main(){
  checkCoordinates();
  checkFaceSelection();
  checkCameraAndReach();
  await checkVisibility();
  await checkEdits();
  checkRename();
  checkDepths();
  console.log('CAM contracts: numeric DXF, isolation aliases, guarded partial edits, rename and generated breakthrough checks passed.');
}

function checkCameraAndReach(){
  const schema=vm.runInNewContext(server.slice(server.indexOf('const CAMERA_NUMBER='),server.indexOf('const VIEW_SELECTION='))+'CAMERA_STATE',{z});
  const camera={eye:['149.66','-149.66','1e2'],target:[0,'0',0],up:[0,0,'1'],orthographic_extents:['-1','1',-2,2]};
  assert.deepEqual(clone(schema.parse(camera)),{eye:[149.66,-149.66,100],target:[0,0,0],up:[0,0,1],orthographic_extents:[-1,1,-2,2]});
  for(const bad of ['',null,false,'NaN','0x1','1e999','2 mm',{},[]])
    assert(!schema.safeParse({...camera,eye:[0,bad,0]}).success);
  assert(!schema.safeParse({...camera,up:[1,0]}).success);
  const ctx=vm.createContext({});
  vm.runInContext(functions(bridge,['validateMillingTool','requiredMillingReach']),ctx);
  const request={kind:'pocket3d',parameters:{startDepth:9,endDepth:22.5},stock_breakthrough_mm:.5};
  const reach=ctx.requiredMillingReach(request,[]);
  assert.equal(reach,22.5);
  for(const fluteLength of [22,null,NaN])assert.throws(()=>ctx.validateMillingTool(request,{fluteLength,toolType:1},reach,22),/min_reach_mm=22.5/);
  ctx.validateMillingTool(request,{fluteLength:25,toolType:1},reach,22);
  assert.throws(()=>ctx.validateMillingTool({...request,stock_breakthrough_mm:0},{fluteLength:25,toolType:1},reach,22),/allowed stock/);
}

function checkCoordinates(){
  const schema=z.toJSONSchema(boundarySchema).properties.shape.oneOf;
  for(const entry of schema){
    const pairs=entry.properties;
    for(const pair of [pairs.min,pairs.max,pairs.center,pairs.points?.items].filter(Boolean)){
      assert.equal(pair.minItems,2);assert.equal(pair.maxItems,2);
      assert.equal(pair.items.type,'number');
    }
  }
  const input={path:'outline.dxf',shape:{kind:'circle',center:[-30,18],radius:11}};
  boundarySchema.parse(input);
  for(const center of [['-30','18'],[0],[1,2,3],[Infinity,0]])
    assert(!boundarySchema.safeParse({...input,shape:{...input.shape,center}}).success);
}

async function checkVisibility(){
  let tool;
  const context=vm.createContext({z,server:{registerTool:(_,config,run)=>{tool={...config,run};}},
    toolCall:fn=>fn(),connectBridge:async()=>({script:{exports:{isolatepaths:r=>r}}})});
  vm.runInContext(server.slice(server.indexOf('  const visibilityIds='),server.indexOf('\n}',server.indexOf('  const visibilityIds='))),context);
  for(const field of ['path_ids','visible_path_ids']){
    for(const ids of [[],['p']])
      assert.deepEqual(clone(await tool.run(tool.inputSchema.parse({[field]:ids}))),{visible_path_ids:ids});
  }
  for(const args of [{},{path_ids:[],visible_path_ids:['p']},{path_ids:[0]},{paths:[]}]){
    assert(!tool.inputSchema.safeParse(args).success);
  }
}

function samplePath(){
  return {id:'p',pathName:'Finish',type:7,emPathState:1,gcodemeshuuidmap:{0:['owned']},
    selectedmeshes:['model'],stepmesh_face_selection_map:{model:[19]},axial_allowance:[0],
    depth:{startDepth:0,endDepth:17,enablelastlayer:false},
    tools:[{toolType:0,fluteLength:20,diameter:3.175,stepDown:.5,stepOverMM:.2}]};
}

async function checkEdits(){
  const path=samplePath(),events=[];
  const ctx=vm.createContext({readStatus:()=>({paths:[clone(path)],project:{stock_mm:{height:22}},
    refreshMethods:['sltUpdatePathList()']}),validateFaceSelection(){},validatePocketDepth(){},validateContourTabs(){},
    mainThreadId:1,ptr:v=>v,locatePath:()=>0,readPath:()=>clone(path),native:{sceneManager(){},clearGenerated(){events.push('clear');}},
    writePath:(_,v)=>{events.push('write');Object.assign(path,clone(v));},populateNativePathList(){},invalidateDetachedCalculations:()=>[]});
  vm.runInContext(functions(bridge,['validateMillingTool','updatePath','validateRequest','normalizeStepoverParameters','configureCreatedPath']),ctx);
  vm.runInContext(server.slice(server.indexOf('async function preparePathRequest('),server.indexOf('async function offlineToolCall(')),ctx);
  const args={id:'p',name:'Finish',settings:{toolcontainment:1,finshing:[true]},clear_generated:true};
  await assert.rejects(ctx.preparePathRequest(args),/endDepth/);
  for(const extra of [{tool_id:'t'},{settings:{}},{stock_breakthrough_mm:.2},{depth_settings:{}}])
    await assert.rejects(ctx.preparePathRequest({...args,...extra},true),/endDepth/);
  const edit=await ctx.preparePathRequest(args,true);
  assert.throws(()=>ctx.updatePath({...edit,clear_generated:false}),/clear_generated/);
  assert.throws(()=>ctx.updatePath({...edit,name:'Changed'}),/current name/);
  path.axial_allowance=[-1.2];
  assert.throws(()=>ctx.updatePath(edit),/breakthrough/);
  path.axial_allowance=[0];
  assert.deepEqual(events,[]);
  ctx.updatePath(edit);
  assert.deepEqual(events,['clear','write']);
  assert.deepEqual(path.depth,samplePath().depth);
  assert.deepEqual(path.tools,samplePath().tools);
  assert.deepEqual(path.stepmesh_face_selection_map,samplePath().stepmesh_face_selection_map);
  assert.equal(path.toolcontainment,1);
  assert.equal(path.emPathState,0);
}

function checkRename(){
  const paths=[samplePath(),{...samplePath(),id:'other'}];
  let writes=0,broken=false;
  const ctx=vm.createContext({checkPathMutationBackup:r=>{
    if(!r.backup_path)throw Error('missing backup');
    return {paths:clone(paths)};
  },readStatus:()=>({paths:clone(paths)}),readToolpathGeometry:()=>({generated_geometry_present:true}),
    locatePath:id=>id,preparePathMutation(){},populateNativePathList(){},ptr:v=>v,
    native:{manager(){},markDirty(){}},Memory:{alloc:()=>({writeU8(){}})},
    writePath:(id,v)=>{writes++;paths[0]=clone(v);if(broken)paths[0].emPathState=0;}});
  vm.runInContext(functions(lifecycle,['renameToolpath']),ctx);
  const edit={id:'p',name:'New name',backup_path:'fresh.mks'};
  assert.throws(()=>ctx.renameToolpath({...edit,backup_path:''}),/backup/);
  assert.throws(()=>ctx.renameToolpath({...edit,id:'missing'}),/existing/);
  assert.equal(writes,0);
  assert(ctx.renameToolpath(edit).changed);
  assert.deepEqual(paths[0],{...samplePath(),pathName:'New name'});
  assert(!ctx.renameToolpath(edit).changed);assert.equal(writes,1);
  broken=true;
  assert.throws(()=>ctx.renameToolpath({...edit,name:'Another'}),/verification failed/);
}

function checkDepths(){
  const path=samplePath();
  let measured;
  const ctx=vm.createContext({readStatus:()=>({project:{machining_mode:'three_axis'}}),readPath:()=>path,
    readToolpathGeometry:()=>({generated_geometry_present:true,meshes:[{vertex_count:2,bounds_setup_mm:{min:[0,0,11-measured]}}]})});
  vm.runInContext(functions(bridge,['readGeneratedPathResult','reviewGeneratedMotion','checkBreakthroughDepth']),ctx);
  assert(!ctx.readGeneratedPathResult({},22).breakthrough);
  for(const [requested,step,actual,status] of [[22.2,.825,21.375,'short'],[22.2,.6,21.6,'short'],
      [22.2,.2,22.000015,'at_bottom'],[22.4,.2,22.200016,'through'],[22.2,.2,22.3,'exceeds_request'],[22.2,.2,NaN,'unverified']]){
    path.depth.endDepth=requested;path.tools[0].stepDown=step;measured=actual;
    const result=ctx.readGeneratedPathResult({},22);
    assert.equal(result.breakthrough.status,status);
    assert.equal(result.ok,status==='through');
    if(!result.ok)assert.equal(result.error_code,'BREAKTHROUGH_DEPTH');
    if(Number.isFinite(actual)&&actual<requested)assert(result.breakthrough.one_step_short);
  }
}

await main();