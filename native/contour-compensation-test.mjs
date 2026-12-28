import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile('native/bridge.js','utf8');
const context=vm.createContext({});
for(const name of ['validateRequest','createPath']){
  const start=source.indexOf(`function ${name}(`),end=source.indexOf('\nfunction ',start+1);
  vm.runInContext(source.slice(start,end),context);
}
const request={kind:'contour',name:'release',object_ids:['outline'],parameters:{startDepth:0,endDepth:3}};
let sceneReads=0;
context.readStatus=()=>{sceneReads++;throw Error('Should not read scene');};
assert.throws(()=>context.createPath(request),/explicit contour/);
assert.equal(sceneReads,0,'Ambiguous compensation must fail before scene access or mutation');
for(const contourPosition of [0,1,2])context.validateRequest({...request,settings:{contourPosition}});
for(const contourPosition of [null,-1,3,'0',false])assert.throws(()=>context.validateRequest({...request,settings:{contourPosition}}),/explicit contour/);
context.validateRequest({...request,preserve_settings:true});
context.validateRequest({...request,kind:'pocket'});
console.log('Contour compensation: explicit zero accepted; ambiguous new contours rejected before mutation; preserved edits and pockets unchanged');
