import assert from 'node:assert/strict';
import {groupEvents} from '../native/interactive-events.mjs';
import {assess,recipeFor,inspectPlayback} from '../native/interactive-engagement.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import vm from 'node:vm';
import {interactiveProject,registerInteractive} from '../native/interactive-cam.mjs';
import {placementRows,readState,writeState,history,localFile,digest} from '../native/interactive-store.mjs';

const root=await mkdtemp(join(tmpdir(),'cam-interactive-'));
try{
  await testWorkflow();
  await testDisplay();
  testScreen();
  await testReplay();
  await testPlacement();
  console.log('Interactive CAM: isolated project, local revisions, dirty guards, incremental display, playback and manual reconciliation passed.');
}finally{await rm(root,{recursive:true,force:true})}

async function testPlacement(){
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const layout={matrix,stock:{length:10,width:8,height:6},origin_mode:2,
    operations:[{id:'cut',side:'top',fingerprint:'v1'}]};
  const state={source:'step',setups:{top:layout,flip:layout},simulations:[]};
  for(const key of ['top','flip']){
    const file='artifacts/'+key+'.json';
    const raw=JSON.stringify({sha256:key,source_sha256:'step',engine_bounds_mm:{max:[10,8,6]},
      source_to_world_column_major:matrix,seed:key==='top'?null:
        {applied:1,source_sha256:'top',readback_sha256:'loaded',prepared_sha256:'loaded'}});
    await writeFile(join(root,file),raw);
    state.simulations.push({setup:key,file,hash:digest(raw),ids:['cut'],fingerprints:['v1'],columns:key,model:key+'-mesh'});
  }
  const [a,b]=await placementRows(root,state);
  assert(a.blank);assert.equal(a.origin,2);
  assert.equal(b.before,a.after);assert.equal(b.from,'top');assert.equal(b.after,'flip-mesh');
  state.simulations[1].fingerprints=['different'];
  assert.equal((await placementRows(root,state)).length,1);
  state.simulations.shift();state.simulations[0].fingerprints=['v1'];
  const [withoutSeed]=await placementRows(root,state);
  assert(!withoutSeed.blank&&!withoutSeed.before);
}

function testScreen(){
  const tool={id:'flat',materialPropertyId:'epoxy',diameter:3.175,toolType:1,fluteLength:25};
  const source=()=>({id:'flat',diameter_mm:3.175,type:1,flute_length_mm:25,source:'makera',
    material_profiles:[{id:'epoxy',material:'Epoxy Tooling',feedrate:1000,plungeFeedrate:300,
      spindleSpeed:10000,stepDown:1,stepOverMM:2}]});
  const reference=recipeFor(tool,'epoxy tooling',source);
  assert(reference);assert.equal(recipeFor(tool,'wood',source),null);
  assert.equal(recipeFor({...tool,diameter:1},'Epoxy Tooling',source),null);
  const settings={reference,diameter:3.175,shape:1,flutes:1,feed:1000,rpm:10000,plunge:300,pitch:.1};
  const sample=(volume,axial,width,mask=1,patch={},length=1)=>assess(
    [volume,0,0,0,mask,mask,axial,width,mask],length,{...settings,...patch});
  const typical=sample(1.962,.982,2);
  assert.equal(typical.color,'green');assert.equal(typical.chip_mm_tooth,.1);
  assert.equal(typical.mrr_mm3_min,1962);
  assert.equal(sample(0,0,0,0,{reference:null}).color,'gray');
  assert.equal(sample(2,1,2,1,{reference:null}).color,'purple');
  assert.equal(sample(2.04,1,3.175).color,'purple');
  const split=sample(1.6,1,3.175);
  assert.equal(split.color,'green');assert.equal(split.radial_mm,1.6);
  assert.equal(split.span_mm,3.175);
  const dust=sample(.000113,0,3.175);
  assert.equal(dust.color,'gray');assert.equal(dust.residual,true);
  assert.equal(dust.entry,null);assert.equal(dust.radial_mm,null);
  assert.equal(sample(.0001,1.2,.1).color,'red');
  assert.equal(sample(1,.5,2,2).radial_mm,null);
  assert.equal(sample(1.5,1.3,1.5).color,'red');
  const full=sample(3.142508,.982,3.175);
  assert.equal(full.color,'red');assert.deepEqual(full.exceeded,['Removal rate']);
  const shallow=sample(1.5614,.491,3.175);
  assert.equal(shallow.radial_mm,3.175);
  assert.equal(shallow.color,'green');
  assert.equal(sample(1.02,.5,2.04).color,'green');
  assert.equal(sample(1.05,.5,2.1).color,'green');
  assert.equal(sample(1.56,.49,3.175,1,{feed:1200}).color,'red');
  assert.equal(sample(2.04,.7,3.175).color,'purple');
  assert.deepEqual(groupEvents({bins:[[1.5614,0,0,0]],checks:[shallow],distance:1},settings),{events:[],findings:[]});
  assert.equal(sample(1,.7,1,1,{rpm:8000}).color,'red');
  assert.equal(sample(1,1,2,1,{},.5).color,'purple');
  assert.equal(sample(1,1,2,2).feed_mm_min,null);
  assert.equal(sample(1,1,2,3).color,'purple');
  assert.equal(sample(1,0,0,4).entry,'Plunge');
  assert.equal(sample(1,0,0,4).feed_mm_min,300);
  assert.equal(sample(1,0,0,4,{plunge:500}).color,'red');
  assert.equal(sample(1,1,2,1,{shape:5}).color,'purple');
  const bins=[];
  for(const [x,z] of [[0,2],[0,1],[9,1],[0,1]]){
    bins.push([3.11,x,0,z,1,1,1,3.175,1],[3.16,x+1,0,z,1,0,1,3.175,1],[0,x+2,0,z,0,0,0,0,1]);
  }
  const checks=bins.map(b=>assess(b,1,settings));
  const {events,findings}=groupEvents({bins,checks,distance:bins.length},settings);
  assert.equal(events.length,4);assert.equal(findings.length,2);
  assert.equal(findings[0].layers,2);assert.equal(findings[0].events,3);
  assert.equal(findings[0].intervals,6);assert.equal(findings[0].above_nominal_pct,58);
  assert.equal(findings[0].title,'High removal rate');
  assert.equal(checks[0].finding_id,checks[3].finding_id);
  assert.notEqual(checks[0].finding_id,checks[6].finding_id);
  assert.equal(checks[2].event_id,undefined);
  assert.deepEqual(events[0].travel_mm,[0,2]);
  assert.equal(events[0].peak_interval,1);
}

async function testReplay(){
  // Three columns. A gap separates two recorded line pairs. The middle column
  // must remain untouched. End stock clips each outer cut at 0.5 mm.
  const bytes=Buffer.alloc(3*164);
  for(const start of [0,164,328]){
    bytes.writeInt32LE(2,start);
    [0,1,2,4].forEach((value,i)=>bytes.writeFloatLE(value,start+4*(i+1)));
  }
  await writeFile(join(root,'stock'),bytes);
  await writeFile(join(root,'floor'),new Float32Array([.5,.5,.5]));
  const segments=new Float32Array([.5,.5,1.25, .5,.5,0, 2.5,.5,1.25, 2.5,.5,0]);
  for(const i of [0,1])await writeFile(join(root,'path'+i),segments);
  const input=JSON.stringify({nx:3,ny:1,pitch:1,tools:[[.8,1],[.8,1]],ops:2,offset:[0,0,0]});
  const [first,second]=JSON.parse(execFileSync(process.execPath,[resolve('scripts/interactive-sweep.mjs')],{cwd:root,input}));
  assert.equal(first.bins[0][4],4);
  assert.equal(first.bins[0][5],4);
  assert.equal(first.bins[0][7],0);
  assert.equal(second.bins[0][4],0);
  assert.equal(first.distance,2.5);
  assert.equal(first.bins.length,3);
  assert(Math.abs(first.total-5)<1e-6);
  assert.equal(second.total,0);
  const heights=await readFile(join(root,'height0'));
  assert.deepEqual([0,4,8].map(i=>heights.readFloatLE(i)),[.5,4,.5]);
}

async function testWorkflow(){
  const model=await mkdtemp(join(tmpdir(),'cam-synthetic-'));
  const initial=join(model,'block.step');
  try{
    execFileSync(process.env.MAKERA_PYTHON||resolve(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python'),
      ['-c','import sys;from build123d import Box,export_step;export_step(Box(12,8,4),sys.argv[1])',initial]);
  }catch(error){await rm(model,{recursive:true,force:true});throw error}
  assert.equal(interactiveProject('',()=>{}),null);
  const api=mockStudio(),project=interactiveProject(root,async()=>({script:{exports:api}}));
  const tools=new Map();
  registerInteractive({registerTool:(name,config,callback)=>tools.set(name,{...config,callback})},project,fn=>fn());
  const run=(name,args={})=>{const t=tools.get(name);return t.callback(t.inputSchema.parse(args))};
  const first=await run('initialize_cam_project',{name:'Test',source_step_path:initial});
  const template=await readFile(first.dashboard);
  assert((await run('cam_project_status')).faces>0);
  assert.equal((await run('inspect_cam_playback')).summary.assessed,0);
  assert.equal((await inspectPlayback(root,{name:'unexpected'})).available,false);
  const manifestPath=join(root,'dashboard','manifest.js');
  const current=await readFile(manifestPath,'utf8');
  const stale=current.replace(/"assessment_version":\d+,/,'');
  assert.notEqual(current,stale);
  await writeFile(manifestPath,stale);
  assert.equal((await run('inspect_cam_playback')).available,false);
  await writeFile(manifestPath,current);
  await assert.rejects(run('initialize_cam_project',{name:'Other',source_step_path:initial}),/empty/);
  await assert.rejects(localFile(root,initial),/inside/);
  await rm(model,{recursive:true,force:true});
  assert.throws(()=>run('update_cam_dashboard',{setup:'../branch'}));
  assert.throws(()=>run('remember_cam_workshop',{profile:{cutters:[]}}));
  await run('update_cam_dashboard',{decision:'Stop after roughing',preferences:{mode:'step'},
    features:[{id:'p',name:'Pocket',operation_ids:['a'],status:'planned',critical:true}]});
  await assert.rejects(run('restore_cam_revision',{revision:first.head,confirmed:true}),/pending/);
  const live=await run('sync_cam_studio');
  assert(live.changed);assert.deepEqual((await readState(root)).setups,{});
  await run('sync_cam_studio',{adopt:true});
  assert.equal((await run('sync_cam_studio')).changed,false);
  await assert.rejects(run('checkpoint_cam_project',{message:'dirty'}),/Save changed/);
  const path=join(root,'artifacts/saved.mks');
  const bytes=Buffer.alloc(64);bytes.writeUInt32LE(0x04034b50);
  await writeFile(path,bytes);
  await project.observe('save_project',{path},{path},false);
  let state=await readState(root);
  assert.equal(state.setups.top.sha256,digest(bytes));
  assert(state.setups.top.operations[0].lines);
  const saved=await run('checkpoint_cam_project',{message:'Saved operation'});
  assert.equal((await history(root)).pending,'');
  await run('checkpoint_cam_project',{message:'Try',branch:'trial'});
  state.simulations=[{setup:'top',through:1},{setup:'top',through:2}];
  state.features[0].status='accepted';
  state.analysis={metrics:{scoped:.95}};
  await writeState(root,state);
  api.rows[1].depth=2;
  assert.equal((await run('sync_cam_studio')).first_changed_operation,2);
  assert.equal((await readState(root)).simulations[1].stale,undefined);
  await run('sync_cam_studio',{adopt:true});
  state=await readState(root);
  assert(!state.simulations[0].stale&&state.simulations[1].stale&&state.analysis.stale);
  assert.equal(state.features[0].status,'accepted');
  api.rows[0].depth=4;
  await project.observe('update_toolpath',{}, {},false);
  assert.equal((await readState(root)).features[0].status,'planned');
  const movie=await run('record_cam_playback',{path_ids:['a'],max_frames:2,interval_ms:100});
  assert.equal(movie.frames,2);
  await project.observe('save_project',{path},{path},false);
  const pair=await run('compare_cam_revisions',{left:first.head,right:'current'});
  assert.deepEqual(pair.alternatives.map(a=>a.operations),[0,2]);
  const restored=await run('restore_cam_revision',{revision:saved.head,confirmed:true});
  assert.equal(restored.studio_reloaded,false);
  assert.match(restored.branch,/^restore-/);
  assert.deepEqual((await readState(root)).recordings,[]);
  assert.deepEqual(await readFile(first.dashboard),template);
  await access(join(root,'projects/top.mks'));
  await assert.rejects(run('compare_cam_revisions',{left:'--help'}));
}

function mockStudio(){
  const rows=[{id:'a',depth:1},{id:'b',depth:1}];
  return {rows,status:async()=>({coordinate:'0x1',project:{stock_mm:[1,2,3]}}),
    setups:async()=>({setups:[{side:'top',paths:rows}]}),
    models:async()=>({models:[{id:1,type:3}]}),
    modeltransforms:async()=>({models:[{model_id:1,meshes:[{matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]}]}]}),
    pathgeometry:async q=>q.display_segments?{segments:[0,0,0,1,1,1]}:
      {operations:rows.map(({id})=>({id,generated_geometry_present:true,calculation_state:1})),totals:{}},
    simulationstatus:async()=>({active:true,path_ids:['a'],playback:{minimum:0,value:50,maximum:100},engine:{session_present:true,running:true}}),
    captureviewport:async({path})=>{await writeFile(path,'test');return {ok:true}}
  };
}

async function testDisplay(){
  const context=vm.createContext({});
  vm.runInContext(await readFile('native/path-geometry.js','utf8'),context);
  context.readSceneMeshGeometry=(ids,include,planes,sample)=>{
    const m=[1,0,0,0,0,1,0,0,0,0,1,0,2,3,4,1];
    sample({add:i=>({readFloat:()=>m[(i-112)/4]})},{add:()=>({readByteArray:()=>new Float32Array([0,0,0,2,0,0]).buffer})},2);
    return new Map([['mesh',true]]);
  };
  const path={id:'a',emPathState:1,gcodemeshuuidmap:{tool:['mesh']}};
  const data=context.displaySegments([{paths:[path]}],'a');
  assert.deepEqual([...data.segments],[2,3,4,4,3,4]);
  assert.equal(data.total,1);
}
