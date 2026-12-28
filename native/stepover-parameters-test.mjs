import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile('native/bridge.js','utf8');
const body=name=>{const start=source.indexOf(`function ${name}(`),end=source.indexOf('\nfunction ',start+1);return source.slice(start,end<0?undefined:end);};
const context=vm.createContext({});
vm.runInContext(body('normalizeStepoverParameters')+'\n'+body('insertConfiguredPath')+'\n'+body('updatePath'),context);
const normalize=context.normalizeStepoverParameters,ball={toolType:0,diameter:4};
assert.equal(normalize({stepOverMM:.3},ball).stepOver,7.5);
assert.equal(normalize({stepOver:7.5},ball).stepOverMM,.3);
assert.equal(normalize({stepOverMM:.3,stepOver:8},ball).stepOver,7.5,'Accept rounded catalog percentage; retain exact requested MM');
assert.equal(normalize({stepOverMM:2,stepOver:63},{toolType:1,diameter:3.175}).stepOverMM,2);
assert.throws(()=>normalize({stepOverMM:1,stepOver:63},{toolType:1,diameter:3.175}),/Inconsistent/);
for(const parameters of [{stepOverMM:0},{stepOverMM:5},{stepOver:101},{stepOver:NaN}])assert.throws(()=>normalize(parameters,ball),/Stepover/);
assert.throws(()=>normalize({stepOverMM:.3},{toolType:0}),/diameter/);
const untouched={feedrate:500};assert.equal(normalize(untouched,ball),untouched,'Metadata/feed-only edits do not reinterpret legacy spacing');
const drill={stepOverMM:.3};assert.equal(normalize(drill,{toolType:5}),drill,'Drill parameters retain their existing contract');
assert.throws(()=>context.insertConfiguredPath({parameters:{stepOverMM:1,stepOver:63}},{toolType:1,diameter:3.175}),/Inconsistent/,'Reject before native creation or UI mutation');
let cleared=false;
const path={id:'p',type:6,emPathState:1,gcodemeshuuidmap:{0:['owned']},selectedmeshes:['model'],tools:[ball]};
Object.assign(context,{readStatus:()=>({paths:[path],project:{machining_mode:'three_axis'},refreshMethods:['sltUpdatePathList()']}),validateRequest:()=>{},locatePath:()=>0,
  validateContourTabs:()=>{},native:{clearGenerated:()=>{cleared=true;}}});
assert.throws(()=>context.updatePath({id:'p',clear_generated:true,parameters:{endDepth:4,stepOverMM:1,stepOver:63}}),/Inconsistent/);
assert.equal(cleared,false,'Conflicting spacing must not discard calculated output');
console.log('Stepover: MM/percentage synchronization, rounded catalog pairs, non-milling preservation and pre-mutation rejection passed');
