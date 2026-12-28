import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile('native/setups.js','utf8');
const plain=value=>JSON.parse(JSON.stringify(value));
await main();

async function main(){
  testFrameTransforms();
  testSetupDescriptions();
  testEnablementAndSelection();
  console.log('Rotary indexed setups: cardinal X frames, complete basis/bounds, guarded enable/select and output preservation passed');
}

function makeContext(values={}){
  const context=vm.createContext(values);
  vm.runInContext(source,context);
  return context;
}

function testFrameTransforms(){
  const context=makeContext(),matrix=[1,2,3,0,4,5,6,0,7,8,9,0,10,11,12,1];
  const bounds={min:[1,2,3],max:[4,5,6]},object={world_matrix_column_major:matrix,faces:[{world_bounds_mm:bounds}]};
  assert.equal(context.setupFrameMatrix(2),null,'Three-axis support remains Top/Bottom only');
  assert.deepEqual(plain(context.setupFramePoint([2,3,4],context.setupFrameMatrix(1))),[-2,3,-4]);
  const front=context.modelInSetupFrame(object,2,'rotary');
  assert.deepEqual(plain(front.world_matrix_column_major),[1,3,-2,0,4,6,-5,0,7,9,-8,0,10,12,-11,1]);
  assert.deepEqual(plain(front.faces[0].world_bounds_mm),{min:[1,3,-5],max:[4,6,-2]});
  assert.deepEqual(plain(context.modelInSetupFrame(front,3,'rotary').world_matrix_column_major),matrix);
  assert.deepEqual(plain(context.boundsInSetupFrame(bounds,1,'rotary')),{min:[1,-5,-6],max:[4,-2,-3]});
  assert.deepEqual(plain(context.boundsInSetupFrame(bounds,3,'rotary')),{min:[1,-6,2],max:[4,-3,5]});
  assert.deepEqual(matrix,object.world_matrix_column_major,'Source transform is preserved');
  assert.deepEqual(bounds,{min:[1,2,3],max:[4,5,6]});
  context.readStatus=()=>({project:{machining_mode:'rotary'}});
  assert.deepEqual(plain(context.setupFramePoint([2,3,4],context.setupFrameMatrix(1))),[2,-3,-4]);
  assert.equal(context.rotaryIndexedAngle(4),null);
}

function testSetupDescriptions(){
  let keys=[0],activeKey=0;
  const pointer=key=>({key,equals:other=>key===other.key});
  const context=makeContext({
    readStatus:()=>({project:{machining_mode:'rotary',stock_mm:{length:80}}}),
    native:{manager:()=>0,coordinate:()=>pointer(activeKey),paths:(entry,list)=>{list.paths=entry.key===0?[{id:'carve',type:11}]:[];}},
    Memory:{alloc:()=>({})},readList:list=>list.paths,readPath:path=>path,releaseList:()=>{}
  });
  context.readCoordinateEntries=()=>keys.map(key=>({key,pointer:pointer(key)}));
  const single=plain(context.readSetups());
  assert.equal(single.setups[0].side,'rotary');
  assert.equal(single.setups[0].world_to_setup_matrix_column_major,null);
  keys=[0,1,2,3];activeKey=2;
  const indexed=plain(context.readSetups());
  assert.deepEqual(indexed.setups.map(setup=>[setup.key,setup.side,setup.angle_deg]),[[0,'rotary_0',0],[1,'rotary_180',180],[2,'rotary_270',270],[3,'rotary_90',90]]);
  assert.equal(indexed.active_side,'rotary_270');
  assert.deepEqual(indexed.setups[0].dynamic_rotation_operation_ids,['carve']);
  assert.deepEqual(indexed.setups[2].world_to_setup_matrix_column_major,[1,0,0,0,0,0,-1,0,0,1,0,0,0,0,0,1]);
  assert.equal(context.activeSetupKey(),2);
}

function testEnablementAndSelection(){
  const path={id:'rough',emPathState:1,gcodemeshuuidmap:{0:['owned-output']},selectedmeshes:['source'],stepmesh_face_selection_map:{source:[7]}};
  const status={project:{machining_mode:'rotary',stock_shape:'cylindrical',origin_mode:11},controller:'controller',designArea:'area'};
  let setups=[{key:0,active:true,paths:[path]}],calls=[],preview=false,corrupt=false;
  const allocation=()=>({writeU8(value){this.value=value;return this;},writeS32(value){this.value=value;return this;}});
  function NativeFunction(address){
    return (...args)=>{
      calls.push({address,args});
      if(address===0x7de140){
        assert.equal(args[0],'area');assert.deepEqual(args.slice(1).map(arg=>arg.value),[1,1,1,1,11,1]);
        setups=[...setups,...[1,2,3].map(key=>({key,active:false,paths:[]}))];
        if(corrupt)setups[0]={...setups[0],paths:[{...path,gcodemeshuuidmap:{}}]};
      }else if(address===0x8d47e0){
        assert.equal(args[0],'controller');setups=setups.map(setup=>({...setup,active:setup.key===args[1]}));
      }else assert.fail(`Unexpected native address ${address}`);
    };
  }
  const context=makeContext({readStatus:()=>status,checkPathMutationBackup:()=>status,readSimulationState:()=>({active:preview}),preparePathMutation:()=>{},Memory:{alloc:allocation},NativeFunction,studio:{base:{add:value=>value}},ptr:value=>value});
  context.readSetups=()=>({setups:structuredClone(setups)});
  context.enableRotaryIndexedSetups({backup_path:'verified'});
  assert.equal(calls.length,1);assert.deepEqual(setups[0].paths,[path]);
  context.enableRotaryIndexedSetups({backup_path:'verified'});assert.equal(calls.length,1,'Already-enabled setups are not rebuilt');
  context.selectRotaryIndexedSetup({angle_deg:90});assert.equal(setups.find(setup=>setup.active).key,3);
  context.selectRotaryIndexedSetup({angle_deg:90});assert.equal(calls.length,2,'Already-active setup is not selected twice');
  assert.throws(()=>context.selectRotaryIndexedSetup({angle_deg:45}),/0, 90, 180 or 270/);
  preview=true;assert.throws(()=>context.selectRotaryIndexedSetup({angle_deg:0}),/Exit Preview/);preview=false;
  status.project.stock_shape='rectangular';assert.throws(()=>context.enableRotaryIndexedSetups({}),/cylindrical/);status.project.stock_shape='cylindrical';
  setups=[{key:0,active:true,paths:[path]}];assert.throws(()=>context.selectRotaryIndexedSetup({angle_deg:180}),/not enabled/);
  corrupt=true;assert.throws(()=>context.enableRotaryIndexedSetups({}),/did not preserve/);
}
