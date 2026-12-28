import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile('native/save-bridge.js','utf8');
const hooks=[],events=[];let accept=true,dirty=false,path='old.mks',needsSaveAs=1,outcome='success',ran=false,coordinate='active',repairFailure=false,repairs=[];
const pointer=value=>({value,equals:other=>value===other?.value,toInt32:()=>value});
const manager={add:offset=>{assert.equal(offset,0x2cb);return {readU8:()=>needsSaveAs,writeU8:v=>{needsSaveAs=v;}};}};
const context=vm.createContext({onMainThread:async run=>run(),showProjectView:()=>{},
 normalizeLoadedRotaryDepths:()=>{if(repairFailure)throw new Error('Unsupported rotary depth interval');return repairs;},
 readStatus:()=>({mainWindow:1,coordinate,project:{path},paths:[{id:'operation'}]}),ptr:pointer,widgets:{},
 exported:()=>()=>{},nativeEntry:()=>()=>dirty,native:{manager:()=>manager,markDirty:(_m,value)=>{dirty=value.value!==0;}},
 Process:{getCurrentThreadId:()=>7},mainThreadId:7,readQString:x=>x,
 studio:{base:{add:x=>x}},Interceptor:{attach:(address,callbacks)=>{hooks.push({address,callbacks});return {detach(){}};}},
 Memory:{alloc:()=>({value:0,writeU8(v){this.value=v;return this;},writeByteArray(){}}),allocUtf8String:x=>x},
 qt:{invoke:(_object,_method,connection)=>{assert.equal(connection,2);assert.equal(needsSaveAs,0);ran=false;return accept;}},
 send:message=>events.push(message.stage),setTimeout:run=>{queueMicrotask(()=>{
   if(!ran){ran=true;const action={},archive={},actionHook=hooks.find(h=>h.address===0xdcde60).callbacks;
     actionHook.onEnter.call(action,[pointer(1),pointer(0),pointer(9)]);
     if(outcome!=='cancel'){
       const archiveHook=hooks.find(h=>h.address===0x78cef0).callbacks;
       archiveHook.onEnter.call(archive,[null,path]);
       archiveHook.onLeave.call(archive,{toInt32:()=>outcome==='success'?1:0});
     }
     actionHook.onLeave.call(action);
   }
   run();
 });}
});
vm.runInContext(source,context);context.setStudioSavePath=value=>{path=value;};context.installStudioSaveObserver();
for(const initialFlag of [0,1]){
 needsSaveAs=initialFlag;const result=await context.saveProjectWithPreparedView({path:'new.mks'});
 assert.equal(result.ok,true);assert.equal(result.path_count,1);assert.equal(needsSaveAs,0);
}
assert.ok(events.includes('save_queued'));assert.ok(events.includes('save_complete'));
accept=false;dirty=false;path='old.mks';needsSaveAs=1;
await assert.rejects(context.saveProjectWithPreparedView({path:'rejected.mks'}),/declined/);
assert.equal(path,'old.mks');assert.equal(dirty,false);assert.equal(needsSaveAs,1);
accept=true;outcome='cancel';dirty=true;
await assert.rejects(context.saveProjectWithPreparedView({path:'cancelled.mks'}),/did not save/);
assert.equal(path,'old.mks');assert.equal(dirty,true);assert.equal(needsSaveAs,1);
outcome='failure';await assert.rejects(context.saveProjectWithPreparedView({path:'failed.mks'}),/did not save/);
outcome='success';assert.equal((await context.saveProjectWithPreparedView({path:'retry.mks'})).ok,true);
assert.ok(events.includes('save_failed'));
repairs=[{operation_id:'operation',reason:'loaded_axis_shift_to_canonical_radial'}];
assert.deepEqual((await context.saveProjectWithPreparedView({path:'repaired.mks'})).rotary_depth_repairs,repairs);
repairFailure=true;path='original.mks';dirty=false;needsSaveAs=1;const queued=events.filter(stage=>stage==='save_queued').length;
await assert.rejects(context.saveProjectWithPreparedView({path:'unsupported.mks'}),/Unsupported rotary depth/);
assert.equal(events.filter(stage=>stage==='save_queued').length,queued);
assert.equal(path,'original.mks');assert.equal(dirty,false);assert.equal(needsSaveAs,1);
repairFailure=false;
coordinate='0x0';path='untouched.mks';dirty=false;needsSaveAs=1;
await assert.rejects(context.saveProjectWithPreparedView({path:'blank.mks'}),/No active/);
assert.equal(path,'untouched.mks');assert.equal(dirty,false);assert.equal(needsSaveAs,1);
console.log('Queued save: named/untitled flags, native completion, cancellation, failure, retry and dispatch rollback passed');
