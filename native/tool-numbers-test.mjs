import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {planToolNumbers,cutterIdentity,assertPreviewToolNumbers} from './tool-numbers.mjs';

async function main(){
  const tool=(id,diameter,toolNumber)=>({id,diameter,toolType:1,toolNumber});
  const tools=[tool('large',6,1),tool('small',3.175,2),{...tool('small',3.175,1),feedrate:1200},tool('ball',3.175,3),tool('large',4,1)];
  const paths=tools.map((tool,i)=>({id:String(i),tools:[tool],emPathState:1,gcodemeshuuidmap:{0:['mesh'+i]},depth:{endDepth:9}}));
  const snapshot=JSON.stringify(paths),changes=planToolNumbers(paths);
  assert.throws(()=>assertPreviewToolNumbers(paths),/conflict at T1/);
  assert.throws(()=>assertPreviewToolNumbers([{tools:[tool('a',6,0)]}]),/valid tool numbers/);
  assertPreviewToolNumbers([{tools:[tool('a',6,1),{...tool('a',6,1),feedrate:500}]}]);
  assert.deepEqual(changes,[{operation_id:'2',tool_index:0,from:1,to:2},{operation_id:'4',tool_index:0,from:1,to:4}]);
  assert.equal(JSON.stringify(paths),snapshot);
  assert.notEqual(cutterIdentity(tools[0]),cutterIdentity(tools[4]),'Changed diameter must not share a number even with same catalog ID');
  assert.equal(planToolNumbers([{id:'invalid',tools:[tool('a',6,0)]}])[0].to,1);
  const context=vm.createContext({planToolNumbers,checkPathMutationBackup:()=>({paths,controller:'c'}),preparePathMutation:()=>{},
    readSetups:()=>({setups:[{paths:paths.slice(0,2)},{paths:paths.slice(2)}]}),
    locateSetupPath:id=>paths.find(p=>p.id===id),writePath:()=>{},populateNativePathList:()=>{},ptr:v=>v,
    native:{manager:()=>0,markDirty:()=>{}},Memory:{alloc:()=>({writeU8:()=>0})},readStatus:()=>({paths})});
  vm.runInContext(await readFile('native/path-lifecycle.js','utf8'),context);
  context.populateNativePathList=()=>{};
  context.checkPathMutationBackup=()=>({paths,controller:'c'});
  context.preparePathMutation=()=>{};
  const result=context.assignToolNumbers({});
  assert.equal(result.ok,true);
  assert.equal(planToolNumbers(paths).length,0);
  assertPreviewToolNumbers(paths);
  const simulation=await readFile('native/simulation-bridge.js','utf8');
  assert.ok(simulation.indexOf('assertPreviewToolNumbers(')<simulation.indexOf('if (readSimulationState().active) exitSimulation()'),'Reject conflicting cutters before changing Preview');
  const originals=JSON.parse(snapshot);
  for(const [i,path] of paths.entries()){
    const expected=originals[i];expected.tools[0].toolNumber=path.tools[0].toolNumber;
    assert.deepEqual(path,expected,'Only tool-number metadata may change');
  }
  console.log('Tool numbers: collision repair, reuse, changed geometry, invalid numbers, stable assignment and calculation preservation passed');
}

await main();
