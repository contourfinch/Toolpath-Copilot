import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile('native/simulation-bridge.js','utf8');
await main();

async function main(){
  testCombinedSelection();
  testUnsupportedSelections();
  testThreeAxisSelection();
  testBottomPlanarPreviewSelection();
  await testRotaryBottomAdapterGuard();
  console.log('Indexed preview: cross-coordinate ownership, native angle stamping, requested order, guards and unchanged three-axis path passed');
}

function testBottomPlanarPreviewSelection(){
  const h=makeHarness(false),selection={setups:h.setups,entries:[{key:1,path:h.bottom}]};
  h.context.validateSimulationSelection(h.status,selection);
  h.context.validateSimulationSelection(h.status,{...selection,entries:[{key:0,path:h.bottom}]});
  assert.deepEqual(h.events,[],'Planar selection needs no indexed rotary dispatch');
}

function makeHarness(rotary=true){
  const body={id:'body',type:11,emPathState:1},bottom={id:'bottom',type:2,emPathState:1},front={id:'front',type:7,emPathState:1};
  const setups=[{key:0,paths:[body]},{key:1,paths:[bottom]},{key:2,paths:[front]},{key:3,paths:[]}];
  const status={project:{machining_mode:rotary?'rotary':'three_axis',stock_shape:rotary?'cylindrical':'rectangular'},paths:[front],mainWindow:'window',designArea:'area',controller:'controller'};
  const events=[],checks=[];let owned=true,wrongAngle=false;
  function data(values,refs=1){return {values,refs,begin:0,end:values.length,readS32(){return this.refs;},add(offset){const self=this;return {
    readS32:()=>offset===4?self.values.length:offset===8?self.begin:self.end,
    writeS32:value=>{assert.equal(offset,12);self.end=value;},
    writePointer:value=>{self.values[(offset-16)/8]=value;}
  };}};}
  const context=vm.createContext({Memory:{alloc:()=>({readPointer(){return this.data;}})},
    readStatus:()=>status,readSetups:()=>({setups}),activeSetupKey:()=>2,rotaryIndexedAngle:key=>[0,180,270,90][key],
    readList:list=>list.data.values.slice(list.data.begin,list.data.end),readPath:pointer=>pointer,
    native:{manager:()=>0,coordinate:()=>0,paths:(_coordinate,list)=>{events.push('ordinary-list');list.data=data(status.paths);}},
    NativeFunction:function(address){return (...args)=>{
      if(address===0x8cda90){
        assert.equal(args[0],'controller');events.push('gather');
        args[1].data=data(setups.flatMap(setup=>setup.paths.map(path=>({...path,dPathAngle:wrongAngle?45:[0,180,270,90][setup.key]}))),2);
      }else if(address===0x77d200){events.push('detach');args[0].data=data(args[0].data.values.slice());}
      else assert.fail(`Unexpected native call ${address}`);
    };},studio:{base:{add:value=>value}},ptr:value=>value,widgets:{},exported:()=>()=>{},releaseList:()=>events.push('release'),
    assertPreviewToolNumbers:paths=>checks.push({tools:paths.map(path=>path.id)}),
    readToolpathGeometries:entries=>{checks.push({entries:entries.map(entry=>[entry.path.id,entry.key])});return entries.map(()=>({generated_geometry_present:owned}));},
    restoreSimulationPreviewOptions:()=>{},prepareSimulationPreview:()=>{},configureSimulationPreview:(_request,paths)=>checks.push({configured:paths.map(path=>path.id)})
  });
  vm.runInContext(source,context);
  context.readSimulationState=()=>({active:false});context.observeSimulationCompletion=()=>{};
  context.invokeSimulationMethod=(_area,name,list)=>{assert.equal(name,'sltPreviewPath');events.push({preview:list.data.values.slice(list.data.begin,list.data.end).map(path=>path.id)});};
  return {context,status,setups,events,checks,body,bottom,front,setOwned:value=>owned=value,setWrongAngle:value=>wrongAngle=value};
}

function testCombinedSelection(){
  const h=makeHarness();
  h.context.startSimulation({path_ids:['body','front','bottom']});
  assert.deepEqual(h.checks[0],{tools:['body','front','bottom']});
  assert.deepEqual(h.checks[1],{entries:[['body',0],['front',2],['bottom',1]]});
  assert.deepEqual(h.events,['gather','detach',{preview:['body','front','bottom']},'release']);
  const frames=JSON.parse(JSON.stringify(vm.runInContext('simulationPathFrames',h.context)));
  assert.deepEqual(frames,[{id:'body',coordinate_key:0,angle_deg:0,motion_mode:'continuous_rotary'},{id:'front',coordinate_key:2,angle_deg:270,motion_mode:'indexed'},{id:'bottom',coordinate_key:1,angle_deg:180,motion_mode:'indexed'}]);
  h.setOwned(false);assert.throws(()=>h.context.startSimulation({path_ids:['bottom']}),/owned nonempty/);
  assert.equal(h.events.filter(item=>item==='gather').length,1,'Missing output must fail before native gather/preview');
  h.setOwned(true);h.setWrongAngle(true);assert.throws(()=>h.context.startSimulation({path_ids:['bottom']}),/angle did not match/);
  assert.equal(h.events.at(-1),'release','Failed native-angle verification still releases the native list');
}

function testUnsupportedSelections(){
  const h=makeHarness();
  assert.throws(()=>h.context.startSimulation({path_ids:['missing']}),/uniquely owned/);
  h.setups[3].paths.push(h.front);assert.throws(()=>h.context.startSimulation({path_ids:['front']}),/uniquely owned/);h.setups[3].paths=[];
  h.front.type=13;assert.throws(()=>h.context.startSimulation({path_ids:['front']}),/supported fixed-axis/);h.front.type=7;
  h.setups.pop();assert.throws(()=>h.context.startSimulation({path_ids:['front']}),/enabled cardinal/);
  h.context.startSimulation({path_ids:['body']});
  h.setups[0].paths=[];h.setups[1].paths=[h.body];assert.throws(()=>h.context.startSimulation({path_ids:['body']}),/carving in coordinate0/);
  h.status.project.stock_shape='rectangular';assert.throws(()=>h.context.startSimulation({path_ids:['body']}),/cylindrical/);
}

function testThreeAxisSelection(){
  const h=makeHarness(false);
  h.context.startSimulation({path_ids:['front']});
  assert.deepEqual(h.events,['ordinary-list',{preview:['front']},'release']);
  assert.equal(vm.runInContext('simulationPathFrames',h.context),null);
  assert.throws(()=>h.context.startSimulation({path_ids:['bottom']}),/uniquely owned/,'Ordinary preview keeps its active-coordinate scope');
}

async function testRotaryBottomAdapterGuard(){
  const context=vm.createContext({activeSetupKey:()=>1,setupMachiningMode:()=> 'rotary'});
  vm.runInContext(await readFile('native/simulation-preview.js','utf8'),context);
  const result=context.prepareSimulationPreview({},[{type:2}]);
  assert.equal(result.grid_pitch_mm,0.1);assert.equal(result.bottom_frame,'not_applicable');
  assert.equal(result.orientation_commands_changed,0,'Native rotary A180 must never receive the three-axis Y-flip adapter');
}
