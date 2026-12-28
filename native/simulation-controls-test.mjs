import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile('native/simulation-bridge.js','utf8'),start=source.indexOf('function setSimulationDisplay('),end=source.indexOf('\nfunction ',start+1);
let active=true,pending_load=false;const values=new Map(),events=[];
const context=vm.createContext({readSimulationState:()=>({active,engine:{pending_load}}),readStatus:()=>({designArea:'area'}),ptr:v=>v,widgets:{},qt:{inherits:()=>true},Memory:{allocUtf8String:v=>v},
  findNamedQtObjects:(_root,name)=>[name],exported:name=>name.includes('isChecked')?(control=>values.get(control)??false):((control)=>{assert.ok(name.includes('click@'),'Use ordinary clicks so renderer slots run');events.push(control);values.set(control,!values.get(control));})});
vm.runInContext(source.slice(start,end),context);
const result=context.setSimulationDisplay({material:true,model:false,tool:false,texture:false});
assert.equal(result.display.material,true);assert.equal(result.display.model,false);assert.equal(events.length,1);
assert.throws(()=>context.setSimulationDisplay({material:false,unknown:true}),/boolean/);assert.equal(events.length,1,'Validate all keys before mutation');
pending_load=true;assert.throws(()=>context.setSimulationDisplay({model:true}),/Wait for Preview/);assert.equal(events.length,1);
active=false;assert.throws(()=>context.setSimulationDisplay({model:true}),/Open Preview/);assert.equal(events.length,1);
console.log('Simulation display controls: stock/model distinction, idempotence, input validation and active-preview guard passed');
