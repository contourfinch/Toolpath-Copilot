import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,readFile,realpath,rm,stat,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {generationProtection} from './generation-recovery.mjs';

const root=await mkdtemp(join(tmpdir(),'generation-'));
const executable=join(root,'studio.exe');
const digest=createHash('sha256').update('pinned').digest('hex');
const cut={kind:'relief3d',name:'finish',object_ids:['target'],settings:{pocket_strategy:1,finishing:[true]}};
try{
  await writeFile(executable,'pinned');
  // Windows can expose the same project through a short TEMP path or a junction.
  const project=join(root,'project'),alias=join(root,'alias');
  const linkType=process.platform==='win32'?'junction':'dir';
  await mkdir(project);
  await symlink(project,alias,linkType);
  const guard=generationProtection({root:alias,directory:join(alias,'checks','run'),mode:'evaluation'});
  const enabled=await guard.enable(join(alias,'checks','run'));
  assert.equal(enabled.checkpoint_directory,join(await realpath(project),'checks','run'));
  assert.deepEqual(await guard.enable(enabled.checkpoint_directory),enabled);
  await assert.rejects(guard.enable(alias),/under the project root/);
  await assert.rejects(guard.enable(join(alias,'..','sibling')),/under the project root/);
  const outside=join(root,'external');
  await mkdir(outside);
  await symlink(outside,join(project,'escape'),linkType);
  await assert.rejects(guard.enable(join(alias,'escape','unexpected')),/under the project root/);
  await assert.rejects(stat(join(outside,'unexpected')),{code:'ENOENT'});

  const first=session();
  await assert.rejects(first.guard.enable(join(root,'..','outside')),/under the project root/);
  const normal=await first.guard.run(cut,async()=>({ok:true}));
  assert.equal(first.saves.length,1);
  assert.equal(normal.ok,true);
  await assert.rejects(first.guard.run(cut,async()=>{throw Error('ordinary rejection')}),/ordinary rejection/);
  assert.equal(first.launches.length,0);
  const lost=await first.crash();
  assert.equal(lost.ok,false);assert.equal(lost.recovered,true);
  assert.equal(lost.generation_retried,false);
  assert.deepEqual(lost.restoration.operation_ids,['rough']);
  assert.equal(lost.restoration.active_side,'bottom');
  assert.equal(first.launches.length,1);
  assert.equal(first.opened[0],lost.checkpoint.path);
  assert.equal(first.saves.at(-1),lost.restoration.preserved);
  assert.equal(new Set(first.saves).size,first.saves.length);
  assert.equal((await first.guard.run({...cut,name:'renamed'},()=>assert.fail())).error_code,'UNCHANGED_CRASHING_OPERATION');
  const alternate={...cut,settings:{pocket_strategy:2}};
  const again=await first.crash(alternate);
  assert.match(again.recovery_error,/already used/);
  assert.equal(first.launches.length,1);
  assert.equal((await first.guard.run(alternate,()=>assert.fail())).error_code,'GENERATION_PAUSED');
  const reconnect=session();
  assert.match((await reconnect.crash()).recovery_error,/already attempted/);
  assert.equal(reconnect.launches.length,0);
  const declined=session('rejected');
  await declined.crash();
  assert.match((await declined.guard.run(alternate,async()=>({ok:false}))).next_action,/Stop/);
  assert.equal((await declined.guard.run(alternate,()=>assert.fail())).error_code,'GENERATION_PAUSED');
  const invalidated=session('invalidated');
  await invalidated.crash();
  assert.equal((await invalidated.guard.run(alternate,async()=>({ok:true,calculated:false}))).ok,false);
  const completed=session('completed');
  await completed.crash();
  assert.equal((await completed.guard.run(alternate,async()=>({ok:true}))).ok,true);
  assert.equal((await completed.guard.run({...cut,kind:'contour'},async()=>({ok:true}))).ok,true);
  const manual=session('manual','interactive');
  const paused=await manual.crash();
  assert.equal(paused.approval_required,true);
  assert.equal(manual.launches.length,0);
  assert.equal((await manual.guard.run(alternate,()=>assert.fail())).error_code,'GENERATION_PAUSED');
  const consent={confirm_restore:true,checkpoint_path:paused.checkpoint.path};
  await assert.rejects(manual.guard.resume({...consent,confirm_restore:false}),/approval/);
  await assert.rejects(manual.guard.resume({...consent,checkpoint_path:'other'}),/approval/);
  assert.equal(manual.launches.length,0);
  assert.equal((await manual.guard.resume(consent)).recovered,true);
  assert.equal(manual.launches.length,1);
  await assert.rejects(manual.guard.resume(consent),/approval/);
  for(const [option,reason] of [['other','exclusive'],['changed','integrity'],['pin','build'],['unknown','Unrecognized'],['missing','differs']]){
    const mock=session(option),result=await mock.crash();
    assert.equal(result.recovered,false);
    assert.match(result.recovery_error,new RegExp(reason));
    if(['other','changed','pin'].includes(option))assert.equal(mock.launches.length,0);
    if(option==='unknown')assert.equal(mock.opened.length,0);
  }
  console.log('Generation checkpoints, exclusive exit, pinned restart, backup before restore, geometry readback, rollback and retry guard passed.');
}finally{await rm(root,{recursive:true,force:true});}

function session(option='normal',mode='evaluation'){
  const saves=[],opened=[],launches=[];
  let dead=false,side='bottom',pid=1;
  const path={id:'rough',type:6,emPathState:1,generated_geometry:{generated_geometry_present:true,meshes:[{vertex_count:123}]}};
  const api={
    status:async()=>({coordinate:'0x123',paths:[path],project:{stock_mm:{height:12},machining_mode:'three_axis'}}),
    models:async()=>({models:[{}]}),
    modelobjects:async()=>({objects:[{world_matrix_column_major:[1,0,0]}]}),
    setups:async()=>({active_side:side,setups:[{side:'bottom',paths:option==='missing'&&opened.length?[]:[path]}]}),
    selectsetup:async q=>{side=q.side;},
    saveproject:async q=>{
      const bytes=Buffer.alloc(64);bytes.writeUInt32LE(0x04034b50);
      await writeFile(q.path,bytes,{flag:'wx'});saves.push(q.path);return {ok:true,path_count:1};
    },
    resetproject:async()=>{},
    openproject:async q=>{opened.push(q.path);side='top';return {ok:true};}
  };
  const guard=generationProtection({root,mode,directory:join(root,'checkpoints',option),executable,expectedHash:option==='pin'?'bad':digest,
    record:()=>{},processes:async()=>dead?(option==='other'?[42]:[]):[pid],
    connect:async()=>({pid,session:{isDetached:()=>dead},script:{exports:api}}),
    restart:async()=>{launches.push(pid);if(option==='unknown')throw Error('Unrecognized question');dead=false;pid++;return {pid};}});
  const crash=(request=cut)=>guard.run(request,async()=>{
    assert((await readFile(saves.at(-1))).length);
    if(option==='changed')await writeFile(saves.at(-1),'changed');
    dead=true;
    throw Error('Script is destroyed');
  });
  return {guard,crash,saves,opened,launches};
}
