import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile('native/bridge.js','utf8');
const functionSource=name=>{const start=source.indexOf(`function ${name}(`),end=source.indexOf('\nfunction ',start+1);return source.slice(start,end);};
const events=[],path={id:'p',type:1,emPathState:1,tools:[{toolType:1}],selectedmeshes:['outline'],gcodemeshuuidmap:{0:['old']},depth:{startDepth:0,endDepth:2.1},tab:{supportTabs:1,tabsHeight:1.4,tabsWidth:4}};
const allocation=()=>({writeByteArray(){},writePointer(){return this;},add(){return this;},writeS32:v=>v});
const context=vm.createContext({readStatus:()=>({controller:'control',designArea:'area',project:{stock_mm:{height:1.5}}}),
  readPath:()=>structuredClone(path),locatePath:id=>id,showProjectView:()=>{},ptr:v=>v,
  invokePathStringSlot:(_area,name,id)=>events.push([name,id]),
  Memory:{alloc:allocation,allocUtf8String:v=>v},
  native:{setPathState:(_id,state)=>{path.emPathState=state;events.push(['state',state]);}},
  qt:{invoke:()=>{events.push(['calculate']);path.emPathState=1;path.gcodemeshuuidmap={0:['new']};return true;}},
  readToolpathGeometry:()=>({generated_geometry_present:true,meshes:[{vertex_count:10}]}),
  summarizeContourTabs:()=>({enabled:true,generated_placement_valid:true})});
vm.runInContext(functionSource('generatePath')+'\n'+functionSource('readGeneratedPathResult')+'\n'+functionSource('reviewGeneratedMotion'),context);
assert.throws(()=>context.generatePath({id:'p'}),/regenerate=true/);
assert.equal(events.length,0);
const settings=JSON.stringify({selection:path.selectedmeshes,depth:path.depth,tabs:path.tab});
assert.equal(context.generatePath({id:'p',regenerate:true}).ok,true);
assert.deepEqual(events,[['sltDeletePathMash','p'],['state',0],['calculate']]);
assert.equal(path.id,'p');assert.equal(JSON.stringify({selection:path.selectedmeshes,depth:path.depth,tabs:path.tab}),settings);
console.log('2D regeneration: native cleanup with stable ID and settings passed');

let connection;context.ensureQueuedPathPointerType=()=>{};
context.qt.invoke=(_controller,_signal,value)=>{connection=value;return true;};
path.emPathState=0;
assert.equal(context.generatePath({id:'p'},true).stock_height,1.5);
assert.equal(connection,2,'Production calculation is queued so modal hooks remain observable');

const registrations=new Map([['void*',31]]);
context.Memory.allocUtf8String=v=>v;
context.exported=name=>name.startsWith('?type@')?text=>registrations.get(text)??0:(text,id)=>{registrations.set(text,id);return id;};
vm.runInContext(functionSource('ensureQueuedPathPointerType'),context);
context.ensureQueuedPathPointerType();assert.equal(registrations.get('Paths*'),31);
registrations.set('Paths*',99);context.ensureQueuedPathPointerType();assert.equal(registrations.get('Paths*'),99,'Keep an existing native registration');
