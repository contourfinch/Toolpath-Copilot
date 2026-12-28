import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function main(){
  let paths=[],events=[];
  const context=vm.createContext({
    readStatus:()=>({paths,controller:'controller',designArea:'design'}),
    ptr:v=>v,populateNativePathList:()=>{},native:{manager:()=>0,markDirty:()=>{}},
    Memory:{alloc:()=>({writeU8(){return this;}})}
  });
  vm.runInContext(await readFile('native/path-lifecycle.js','utf8'),context);
  context.populateNativePathList=()=>{};
  const ids=['a','b','c','d'];
  for(const desired of permutations(ids)){
    paths=ids.map(id=>({id,depth:9,emPathState:1}));events=[];
    context.checkPathMutationBackup=()=>({paths,controller:'controller',designArea:'design'});
    context.preparePathMutation=()=>{};
    context.moveNativePathRow=(_,source,target)=>{
      assert(source>target);paths.splice(target,0,paths.splice(source,1)[0]);events.push('move');
    };
    const result=context.reorderToolpaths({path_ids:desired});
    assert.deepEqual(Array.from(result.path_ids),desired);
    assert(paths.every(p=>p.depth===9&&p.emPathState===1));
  }
  for(const invalid of [['a','a'],['missing'],['a','b']]){
    assert.throws(()=>context.validatePathChange('reorder',invalid,ids),/distinct|every/);
  }
  paths=ids.map(id=>({id,emPathState:1}));events=[];
  let rows=paths.map(p=>p.id);
  context.populateNativePathList=(_controller,empty)=>{events.push([empty?'detach_rows':'rebuild_rows']);rows=empty?[]:paths.map(p=>p.id);};
  context.invokePathStringSlot=(_,method,id)=>{
    assert.equal(rows.length,0,'Detach UI rows before freeing any native record');
    events.push([method,id]);if(method==='sltDeleteToolPath')paths=paths.filter(p=>p.id!==id);
  };
  const deleted=context.deleteToolpaths({ids:['b','d']});
  assert.deepEqual(Array.from(deleted.path_ids),['a','c']);
  assert.deepEqual(events,[['detach_rows'],['sltDeletePathMash','b'],['sltDeleteToolPath','b'],['sltDeletePathMash','d'],['sltDeleteToolPath','d'],['rebuild_rows']]);
  assert.deepEqual(rows,['a','c']);
  events=[];
  assert.throws(()=>context.deleteToolpaths({ids:['missing']}),/existing/);
  assert.equal(events.length,0);
  context.invokePathStringSlot=()=>{throw new Error('native step failed');};
  assert.throws(()=>context.deleteToolpaths({ids:['a']}),/native step failed/);
  assert.deepEqual(rows,['a','c'],'Rebuild surviving rows even when a native step fails');
  events=[];
  context.setToolpathVisibility=r=>events.push(r);
  const isolated=context.isolateToolpaths({visible_path_ids:['a']});
  assert.equal(isolated.execution_sequence_changed,false);
  assert.deepEqual(events.map(r=>[r.id,r.visible]),[['a',true],['c',false]]);
  assert.deepEqual(paths.map(p=>p.id),['a','c']);
  context.readStatus=()=>({paths,project:{machining_mode:'rotary'}});
  context.readSetups=()=>({setups:[{paths},{paths:[{id:'side-hole',emPathState:1}]}]});
  events=[];
  const rotary=context.isolateToolpaths({visible_path_ids:[]});
  assert.deepEqual(Array.from(rotary.hidden_path_ids),['a','c','side-hole']);
  assert.deepEqual(events.map(r=>[r.id,r.visible]),[['a',false],['c',false],['side-hole',false]]);
  vm.runInContext(await readFile('native/viewport-bridge.js','utf8'),context);
  context.locateSetupPath=()=>{throw new Error('rotary lookup');};
  context.locatePath=()=>{throw new Error('active lookup');};
  assert.throws(()=>context.setToolpathVisibility({id:'side-hole',visible:false}),/rotary lookup/);
  context.readStatus=()=>({paths,project:{machining_mode:'three_axis'}});
  assert.throws(()=>context.setToolpathVisibility({id:'a',visible:false}),/active lookup/);
  console.log('Path lifecycle: order, detached-row deletion, rebuild on failure and display-only isolation passed');
}

function permutations(values){
  if(!values.length)return [[]];
  return values.flatMap((v,i)=>permutations(values.filter((_,j)=>i!==j)).map(rest=>[v,...rest]));
}

await main();
