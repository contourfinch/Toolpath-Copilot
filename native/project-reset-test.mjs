import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile('native/project-bridge.js','utf8');
let empty=false,rows=true,allow=true;const events=[];
const context=vm.createContext({
 readStatus:()=>({coordinate:empty?'0x0':'old',controller:'control',mainWindow:'main',project:{path:'/backup.mks'},paths:[]}),
 ptr:v=>v,native:{manager:()=>0},studio:{base:{add:rva=>rva}},readSimulationState:()=>({active:false}),showProjectView:()=>{},
 readModels:()=>({models:[]}),readLayers:()=>({layers:[]}),clearRetiredSceneAfterReset:()=>events.push('clear-retired'),
 populateNativePathList:(_control,detach)=>{assert(!empty,'Do not reuse rows after reset');rows=!detach;events.push(detach?'detach':'populate');},
 NativeFunction:function(rva){if(rva===0x789b40)return ()=>false;return ()=>{assert.equal(rows,false,'Detach rows while their Paths records are alive');events.push('reset');empty=allow;return allow;};}
});
vm.runInContext(source.slice(source.indexOf('function resetProjectAfterBackup('),source.indexOf('\nfunction openProject(')),context);
assert.equal(context.resetProjectAfterBackup({backup_path:'/backup.mks',expected_coordinate:'old'}).ok,true);
assert.deepEqual(events,['detach','reset','clear-retired']);
empty=false;allow=false;rows=true;events.length=0;
assert.throws(()=>context.resetProjectAfterBackup({backup_path:'/backup.mks',expected_coordinate:'old'}),/declined/);
assert.deepEqual(events,['detach','reset','populate']);assert.equal(rows,true);
console.log('Project reset: old rows detached before record reset; refused reset restores live rows');
