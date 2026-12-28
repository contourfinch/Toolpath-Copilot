import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const hooks=new Map(),events=[];let active=false,configured=0,queuedClose=0;
const pointer=value=>({value,equals:other=>other.value===value,add:()=>({readPointer:()=>pointer('dialog')})});
const context=vm.createContext({onMainThread:async run=>run(),readStatus:()=>({designArea:'area'}),ptr:pointer,
  Process:{getCurrentThreadId:()=>7},mainThreadId:7,studio:{base:{add:value=>value}},widgets:{getExportByName:name=>name},
  Interceptor:{attach:(address,callbacks)=>{hooks.set(address,callbacks);return {detach(){}};}},
  setTimeout,Memory:{alloc:()=>({writeByteArray(){}}),allocUtf8String:value=>value},
  qt:{invoke:(_object,name,connection)=>{assert.equal(name,'close');assert.equal(connection,2);queuedClose++;return true;}},
  send:event=>events.push(event.stage),readSimulationState:()=>({active}),configureSimulationPreview:()=>{configured++;}
});
vm.runInContext(await readFile('native/simulation-startup.js','utf8'),context);
context.startSimulation=(_request,queued)=>{assert.equal(queued,true);vm.runInContext('activeSimulationStart.paths=[]',context);};
context.observeSimulationStartup();
const result=context.startSimulationWithEvents({path_ids:['p']});
await new Promise(resolve=>setImmediate(resolve));
const preview={},thumbnail={};hooks.get(0x7e6bf0).onEnter.call(preview,[pointer('area')]);
hooks.get('?setValue@QProgressDialog@@QEAAXH@Z').onEnter([pointer('dialog'),{toInt32:()=>15}]);
hooks.get(0xd7c9e0).onEnter.call(thumbnail);
assert.equal(configured,0,'Do not configure the engine before the native slot returns');
assert.equal(context.recoverSimulationProgress().cancelled,false);
assert.equal(queuedClose,1);assert.equal(context.recoverSimulationProgress().ok,false,'Do not repeatedly close the same dialog');
active=true;hooks.get(0xd7c9e0).onLeave.call(thumbnail);hooks.get(0x7e6bf0).onLeave.call(preview);
assert.equal((await result).ok,true);assert.equal(configured,1);
assert.equal(context.recoverSimulationProgress().ok,false);
assert.ok(events.includes('preview_thumbnail'));assert.ok(events.includes('preview_ready'));
// A native Qt functor queues the retained list without an Interceptor frame.
let state,accepted=true,released=0,disposed=0;
context.Memory.alloc=size=>{const values=new Map();const memory={writeS32:value=>values.set(0,value),readS32:()=>values.get(0),
 writeByteArray(){},add:offset=>({writePointer:value=>values.set(offset,value),writeS32:value=>values.set(offset,value),readS32:()=>values.get(offset)})};if(size===32)state=memory;return memory;};
context.NativeFunction=function(address){assert.equal(address,0x540c50);return ()=>{};};
context.CModule=function(code,symbols){assert.ok(code.includes('copy_list(&copy, dispatch.list)'));assert.ok(code.includes('preview(dispatch.area, &copy)'));
 assert.ok(code.includes('operation == 0'));assert.equal(symbols.preview,0x7e6bf0);return {invoke:'native-slot',dispose(){disposed++;}};};
context.exported=name=>{assert.ok(name.includes('invokeMethodImpl'));return (_area,_slot,connection,ret)=>{assert.equal(connection,2);assert.equal(ret.value,0);return accepted;};};
context.releaseList=()=>{released++;};
vm.runInContext('activeSimulationStart={}',context);
context.queueSimulationDispatch('area','selected-list');assert.equal(state.readS32(),1);
assert.throws(()=>context.disposeSimulationDispatch(vm.runInContext('activeSimulationStart',context)),/queued/);
state.writeS32(2);assert.throws(()=>context.disposeSimulationDispatch(vm.runInContext('activeSimulationStart',context)),/still executing/);assert.equal(released,0);
state.writeS32(3);assert.throws(()=>context.disposeSimulationDispatch(vm.runInContext('activeSimulationStart',context)),/queued/,'Native return alone does not release Qt slot storage');
state.add(24).writeS32(1);context.disposeSimulationDispatch(vm.runInContext('activeSimulationStart',context));
assert.equal(released,1);assert.equal(disposed,1);
accepted=false;vm.runInContext('activeSimulationStart={}',context);
assert.throws(()=>context.queueSimulationDispatch('area','selected-list'),/declined queued/);
context.disposeSimulationDispatch(vm.runInContext('activeSimulationStart',context));assert.equal(released,2);
// Native calls made from an interceptor can suppress nested JS observers.
// Completion must also follow the native dispatch flag, without those hooks.
let nativeState=1;context.fakeDispatch={state:{readS32:()=>nativeState,writeS32:value=>{nativeState=value;}},retained:'native-list'};
vm.runInContext('activeSimulationStart=null',context);
context.startSimulation=()=>vm.runInContext('activeSimulationStart.dispatch=fakeDispatch;activeSimulationStart.paths=[]',context);
const nativeOnly=context.startSimulationWithEvents({path_ids:['p']});
await new Promise(resolve=>setImmediate(resolve));nativeState=2;
await new Promise(resolve=>setTimeout(resolve,35));assert.ok(events.includes('preview_prepare'));
nativeState=3;assert.equal((await nativeOnly).ok,true);assert.equal(configured,2);
console.log('Preview dispatch: native Qt functor, retained list, queued/executing/destruction guards, failure cleanup and completion flags passed');
