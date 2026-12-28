import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import vm from 'node:vm';
import {z} from 'zod';
import {createCamRecords} from './cam-records.mjs';
import {prepareSetupSchema,importBoundary} from './prepare-setup.mjs';
import {setupPreviewSchema} from './setup-preview.mjs';
import {savedClusterPage} from './stock-clusters.mjs';

await main();

async function main(){
  await motionScreen();
  const temp=await mkdtemp(join(tmpdir(),'cam-workflow-'));
  try{
    await evidence(temp);
    await pages(temp);
    await boundary(temp);
    inputs();
  }finally{await rm(temp,{recursive:true,force:true});}
  console.log('CAM workflows: depth, partial evidence, session binding, paging, placement, boundary and seed guards passed.');
}

async function motionScreen(){
  const source=await readFile('native/bridge.js','utf8');
  const review=vm.runInNewContext('('+source.slice(source.indexOf('function reviewGeneratedMotion'),source.indexOf('// The requested penetration'))+')');
  const path={type:6,depth:{endDepth:20},tools:[{fluteLength:30}]};
  const output={generated_geometry_present:true,meshes:[{vertex_count:1,bounds_setup_mm:{min:[0,0,5.17]}}]};
  const bad=review(path,output,75,false);
  assert.equal(bad.actual_max_depth_mm,32.33);
  assert.equal(bad.issues.length,2);
  assert.equal(review(path,output,75,true).status,'not_applicable');
  output.meshes[0].bounds_setup_mm.min[2]=24.25;
  assert.equal(review(path,output,75,false).requires_review,false);
  output.meshes[0].bounds_setup_mm=null;
  assert.equal(review(path,output,75,false).requires_review,true);
}

async function evidence(temp){
  const records=createCamRecords(),project=join(temp,'test.mks');
  const path=join(temp,'records.json'),projects=[{id:'Top',project_file:'test.mks'}];
  await assert.rejects(records.write({path,projects}),/No save_project/);
  records.observe('assign_tool_numbers',{},{paths:[{id:'a'}]});
  records.observe('validate_cam_plan',{},{actual_sequence:['a'],task_complete:true,configuration_valid:true,errors:[]});
  records.observe('save_project',{},{path:project,path_count:1});
  const state={path_ids:['a'],playback:{value:10,maximum:10}};
  records.observe('simulate_setup',{},{state,completed:true,snapshot_files:[join(temp,'x.json')]});
  records.observe('create_toolpath',{},null,true);
  records.observe('save_project',{},{path:join(temp,'second.mks'),path_count:1});
  const result=await records.write({path,projects});
  assert.deepEqual(result.issues,[]);
  const data=JSON.parse(await readFile(path,'utf8'));
  assert.deepEqual(data.inspection.setups[0].simulation_state,state);
  assert.equal(data.inspection.verdict,'unverified');
  assert.equal(data.native_stock.results[0].snapshot_file,'x.json');
  await assert.rejects(records.write({path,projects}),/overwrite/);
  const missing=await records.write({path:join(temp,'second.json'),projects:[{id:'Alt',project_file:'second.mks'}]});
  assert(missing.issues.some(v=>v.includes('no recorded validation')));
}

async function pages(temp){
  const report_path=join(temp,'clusters.json');
  await writeFile(report_path,JSON.stringify({version:1,findings:[{id:'C001',priority:'review'},{id:'C002',priority:'blocker'}]}));
  const first=await savedClusterPage({report_path,limit:1});
  assert.equal(first.next_offset,1);
  assert.equal((await savedClusterPage({report_path,offset:1})).findings[0].id,'C002');
  assert.equal((await savedClusterPage({report_path,priority:'blocker'})).total_matches,1);
}

async function boundary(temp){
  let imports=0;
  const api={importfile:async()=>{imports++;return {ok:true,layers:[{id:7}]};},
    objects:async q=>({objects:[{id:'b',layer_id:q.layer_id}]})};
  const request={path:join(temp,'new.dxf'),shape:{kind:'rectangle',min:[1,2],max:[3,4]}};
  assert.equal((await importBoundary(api,request)).objects[0].layer_id,7);
  await assert.rejects(importBoundary(api,request),/EEXIST/);
  assert.equal(imports,1);
}

function inputs(){
  const schema=setupPreviewSchema(z.object({}));
  const q={path_ids:['a'],source_step_path:'part.step',cache_directory:'cache'};
  assert.equal(schema.parse(q).grid_pitch_mm,.1);
  for(const other of [{path_ids:['a','a']},{snapshot_path:'out.json'},{incoming_stock_path:'previous.json'}])
    assert(!schema.safeParse({...q,...other}).success);
  const assembly={name:'test',stock:{length:30,width:40,height:50},source_step_path:'p.step',backup_path:'a.mks',placement_backup_path:'b.mks'};
  assert(prepareSetupSchema.safeParse(assembly).success);
  assert(!prepareSetupSchema.safeParse({...assembly,translation_mm:['1',0,0]}).success);
}
