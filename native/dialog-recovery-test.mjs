import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import vm from 'node:vm';
import {classifyStudioDialog} from './dialog-policy.mjs';
import {createStudioEventLog} from './studio-events.mjs';

const known={title:'error',labels:['the shapes intersect and cannot generate contour path!'],buttons:[{index:0,text:'Ok',pointer:'ok-button'}]};
const calculation={tool:'generate_toolpath',operation_id:'p'};
await main();

async function main(){
  checkPolicy();await checkEventLog();await checkNativeObserver();await checkBusyGate();
  console.log('Dialog recovery: exact acknowledgement policy, queued UI action, forced failure, durable events and busy-call bypass passed');
}

function checkPolicy(){
  assert.equal(classifyStudioDialog(known,calculation).recovery,'acknowledge_error');
  for(const dialog of [{...known,title:'Confirm'},{...known,labels:['Save changes?']},
    {...known,buttons:[{text:'Yes'},{text:'No'}]},{...known,buttons:[{text:'Ok'},{text:'Cancel'}]},
    {...known,labels:[...known.labels,'Continue exporting?']},{...known,buttons:[]}])
    assert.equal(classifyStudioDialog(dialog,calculation).recovery,'requires_user');
  assert.equal(classifyStudioDialog(known,null).recovery,'requires_user');
  assert.equal(classifyStudioDialog(known,{tool:'save_project',operation_id:'p'}).recovery,'requires_user');
}

async function checkEventLog(){
  const directory=await mkdtemp(join(tmpdir(),'makera-dialog-test-'));
  try{
    const path=join(directory,'events.jsonl'),log=createStudioEventLog(path,{limit:2});
    log.record({dialog_id:'d',phase:'opened'});log.record({dialog_id:'d',phase:'recovery_failed',recovery:'requires_user'});
    assert.equal(log.read().open_dialogs[0].recovery,'requires_user');
    log.record({dialog_id:'d',phase:'closed'});await log.flush();
    assert.equal(log.read().events.length,2);assert.equal(log.read().history_truncated,true);
    assert.equal(log.read().open_dialogs.length,0);assert.equal(log.read({after_sequence:2}).events[0].sequence,3);
    assert.equal((await readFile(path,'utf8')).trim().split('\n').length,3);
    const broken=createStudioEventLog(path,{append:async()=>{throw Error('disk full');},ensureDirectory:async()=>{}});
    broken.record({phase:'opened',dialog_id:'d'});await broken.flush();assert.equal(broken.read().log_error,'disk full');
    assert.throws(()=>createStudioEventLog('relative.jsonl'),/absolute/);
  }finally{await rm(directory,{recursive:true,force:true});}
}

async function checkNativeObserver(){
  const sent=[],actions=[];let hook;
  const context=vm.createContext({classifyStudioDialog,mainThreadId:7,activeBridgeJob:{...calculation,dialog_events:[]},
    Process:{id:1,getCurrentThreadId:()=>7},setTimeout,Interceptor:{attach:(_address,callbacks)=>{hook=callbacks;return {detach(){}};}},
    studio:{base:{add:v=>v}},widgets:{getExportByName:()=> 'exec'},Memory:{alloc:()=>({writeByteArray(){}}),allocUtf8String:s=>s},
    qt:{invoke:(...args)=>{actions.push(args);return true;}},send:value=>sent.push(structuredClone(value)),generatePath:()=>({ok:true})});
  vm.runInContext(await readFile('native/dialog-bridge.js','utf8'),context);
  context.describeStudioDialog=()=>known;context.installStudioDialogObserver();
  const invocation={};hook.onEnter.call(invocation,[{}]);
  assert.equal(actions.length,1);assert.equal(actions[0][0],'ok-button');assert.equal(actions[0][2],2,'Use queued UI invocation');
  hook.onLeave.call(invocation,{toInt32:()=>1});
  assert.deepEqual(sent.map(e=>e.event.phase),['opened','recovery_queued','closed']);
  context.onMainThread=async f=>f();context.locatePath=()=> 'p';
  context.generatePath=()=>{vm.runInContext("activeStudioCalculation.finished=true;activeStudioCalculation.dialog_events.push({phase:'opened'});",context);return {stock_height:36};};
  context.readGeneratedPathResult=()=>({ok:true});
  assert.equal((await context.generatePathWithDialogEvents({id:'p'})).ok,false,'Acknowledgement must never turn a failed calculation into success');
  context.generatePath=()=>{vm.runInContext("activeStudioCalculation.finished=true;activeStudioCalculation.dialog_events.push({phase:'detection_error'});",context);return {stock_height:36};};
  assert.equal((await context.generatePathWithDialogEvents({id:'p'})).ok,false,'A dialog inspection failure is not a successful calculation');
  let readResult=false;
  context.generatePath=()=>{setTimeout(()=>vm.runInContext('activeStudioCalculation.finished=true',context),10);return {stock_height:36};};
  context.readGeneratedPathResult=()=>{readResult=true;return {ok:true};};
  const calculationPending=context.generatePathWithDialogEvents({id:'p'});await Promise.resolve();
  assert.equal(readResult,false,'Do not accept an old path state before queued native completion');
  assert.equal((await calculationPending).ok,true);
  context.activeBridgeJob={...calculation,recovered_dialogs:3,dialog_events:[]};
  hook.onEnter.call({},[{}]);assert.equal(actions.length,1);assert.equal(sent.at(-1).event.recovery,'requires_user');
  context.activeBridgeJob=null;hook.onEnter.call({},[{}]);assert.equal(actions.length,1);
}

async function checkBusyGate(){
  const source=await readFile('native/mcp-server.mjs','utf8');
  const start=source.indexOf('function toolCall('),end=source.indexOf('export async function withDebugBridge',start);
  const context=vm.createContext({recoveringSimulation:false,simulationJob:{snapshot:()=>({job_id:'pending'})},studioCalls:{queue(){},start(){}},studioEvents:{read:()=>({open_dialogs:[{dialog_id:'blocked'}]})}});
  vm.runInContext('let tail=Promise.resolve(),activeStudioCall=null;'+source.slice(start,end),context);
  let finish;const pending=context.toolCall(()=>new Promise(resolve=>{finish=resolve;}),calculation);
  await Promise.resolve();let called=false;
  const busy=await context.toolCall(()=>{called=true;});
  assert.equal(called,false);assert.equal(busy.structuredContent.error_code,'STUDIO_BUSY');
  assert.equal(busy.structuredContent.open_dialogs[0].dialog_id,'blocked');
  finish({ok:true});await pending;assert.equal((await context.toolCall(()=>({ok:true}))).isError,undefined);
  const preview=context.toolCall(()=>new Promise(resolve=>{finish=resolve;}),{tool:'simulation_start'});
  await Promise.resolve();called=false;
  const previewBusy=await context.toolCall(()=>{called=true;});
  assert.equal(called,false);assert.equal(previewBusy.structuredContent.error_code,'STUDIO_BUSY');
  finish({ok:true});await preview;
  context.recoveringSimulation=true;called=false;
  assert.equal((await context.toolCall(()=>{called=true;})).structuredContent.error_code,'STUDIO_BUSY');assert.equal(called,false);
  assert.equal((await context.toolCall(()=>({ok:true}),{tool:'simulation_recover'})).isError,undefined);
  const registration=source.slice(source.indexOf("server.registerTool('get_studio_events'"),source.indexOf("server.registerTool('get_studio_state'"));
  assert.ok(!registration.includes('toolCall('),'Cached event tool must bypass the serialized queue');
}
