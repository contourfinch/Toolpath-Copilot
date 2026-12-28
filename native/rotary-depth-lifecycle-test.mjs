import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile('native/project-bridge.js','utf8');
const clone=value=>JSON.parse(JSON.stringify(value));

function main(){
  testCanonicalAndShiftedDepths();
  testRejectedIntervals();
  testPreservationFailure();
  testNativeOpenHook();
  console.log('Rotary depth lifecycle: single radius repair, indexed isolation, preservation, rejection, rollback and open hook passed');
}

function testCanonicalAndShiftedDepths(){
  const automatic=fixture([{...path('auto',-18,-9.255963134931783e+61),depth:{startDepth:-18,endDepth:-9.255963134931783e+61,stepDown:1,enablelastlayer:true}}]);
  assert.equal(automatic.context.normalizeLoadedRotaryDepths().length,0);
  assert.equal(automatic.state.writes,0,'native automatic rotary depth must remain opaque');
  const canonical=fixture([path('rough',0,8)]);
  assert.equal(canonical.context.normalizeLoadedRotaryDepths().length,0);
  assert.equal(canonical.state.writes,0);assert.equal(canonical.state.geometryReads,0);
  const loaded=fixture([path('rough',-18,-10),path('finish',-18,-10,false)]);
  loaded.state.setups.push({key:3,active:true,paths:[{...path('drill',-10,-3),type:10}]});
  loaded.state.setups[0].active=false;loaded.state.coordinate='indexed90';
  const before=clone(loaded.state.setups),repairs=loaded.context.normalizeLoadedRotaryDepths();
  assert.equal(repairs.length,2);assert.equal(loaded.state.dirty,true);
  assert.deepEqual(loaded.state.setups[0].paths.map(p=>p.depth),[{startDepth:0,endDepth:8,stepDown:1},{startDepth:0,endDepth:8,stepDown:1}]);
  for(let i=0;i<2;i++){
    const actual=clone(loaded.state.setups[0].paths[i]);actual.depth=before[0].paths[i].depth;
    assert.deepEqual(actual,before[0].paths[i]);
  }
  assert.deepEqual(loaded.state.setups[1],before[1]);assert.equal(loaded.state.coordinate,'indexed90');
  assert.equal(loaded.context.normalizeLoadedRotaryDepths().length,0);
  assert.equal(loaded.state.writes,2,'a second save must not add another radius');
  const ordinary=fixture([path('ordinary',-18,-10)]);ordinary.state.project.machining_mode='three_axis';
  assert.equal(ordinary.context.normalizeLoadedRotaryDepths().length,0);assert.equal(ordinary.state.setupReads,0);
  const indexedOnly=fixture([{...path('pocket',-20,-4),type:0}]);
  assert.equal(indexedOnly.context.normalizeLoadedRotaryDepths().length,0);assert.equal(indexedOnly.state.writes,0);
}

function testRejectedIntervals(){
  for(const depth of [
    {startDepth:-18,endDepth:-9.255963134931783e+61,enablelastlayer:false},
    {startDepth:-17,endDepth:-9.255963134931783e+61,enablelastlayer:true},
    {startDepth:-18,endDepth:-9e61,enablelastlayer:true}
  ]){
    const test=fixture([{...path('bad-auto',depth.startDepth,depth.endDepth),depth}]);
    assert.throws(()=>test.context.normalizeLoadedRotaryDepths(),/Ambiguous type11 rotary depth/);
    assert.equal(test.state.writes,0);
  }
  for(const [start,end] of [[-36,-28],[-19,-10],[-1,8],[0,19],[8,8],[9,8],[NaN,8],[0,Infinity]]){
    const test=fixture([path('good',-18,-10),path('bad',start,end)]);
    assert.throws(()=>test.context.normalizeLoadedRotaryDepths(),/rotary depth|radius shifts/);
    assert.equal(test.state.writes,0,'validate every operation before writing any');
  }
  for(const change of [{stock_diameter_mm:null},{stock_diameter_mm:NaN},{stock_diameter_mm:'36'},{stock_shape:'rectangular'},{origin_mode:2}]){
    const test=fixture([path('rough',-18,-10)]);Object.assign(test.state.project,change);
    assert.throws(()=>test.context.normalizeLoadedRotaryDepths(),/Cannot establish/);assert.equal(test.state.writes,0);
  }
  const wrongKey=fixture([path('rough',-18,-10)]);wrongKey.state.setups[0].key=3;
  assert.throws(()=>wrongKey.context.normalizeLoadedRotaryDepths(),/Ambiguous/);assert.equal(wrongKey.state.writes,0);
  const preview=fixture([path('rough',-18,-10)]);preview.state.preview=true;
  assert.throws(()=>preview.context.normalizeLoadedRotaryDepths(),/Exit Preview/);assert.equal(preview.state.writes,0);
}

function testPreservationFailure(){
  const test=fixture([path('rough',-18,-10)]),before=clone(test.state.setups);
  test.state.corruptOnce=true;
  assert.throws(()=>test.context.normalizeLoadedRotaryDepths(),/original operation metadata restored/);
  assert.deepEqual(test.state.setups,before);assert.equal(test.state.dirty,false);
  const lost=fixture([path('rough',-18,-10)]);lost.state.loseGeometry=true;
  assert.throws(()=>lost.context.normalizeLoadedRotaryDepths(),/preservation could not be verified.*Reopen the original backup/);
}

function testNativeOpenHook(){
  const test=fixture([path('rough',-18,-10)]);
  test.state.coordinate='0x0';test.state.opened=false;
  const result=test.context.openProject({path:'loaded.mks'});
  assert.equal(result.ok,true);assert.equal(result.rotary_depth_repairs.length,1);
  assert.equal(test.state.setups[0].paths[0].depth.startDepth,0);
  assert.equal(test.state.stringsDestroyed,1);
  const wrong=fixture([path('rough',-18,-10)]);
  wrong.state.coordinate='0x0';wrong.state.opened=false;wrong.state.openedPath='another.mks';
  assert.throws(()=>wrong.context.openProject({path:'loaded.mks'}),/did not finish loading/);
  assert.equal(wrong.state.writes,0);assert.equal(wrong.state.stringsDestroyed,1);
}

function path(id,start,end,calculated=true){
  return {id,type:11,pathName:id,depth:{startDepth:start,endDepth:end,stepDown:1},emPathState:calculated?1:0,
    gcodemeshuuidmap:calculated?{'1':['mesh-'+id]}:{},selectedmeshes:['model'],stepmesh_face_selection_map:{model:[1,3]},tools:[{diameter:4}]};
}

function fixture(paths){
  const state={project:{path:'loaded.mks',machining_mode:'rotary',stock_shape:'cylindrical',stock_diameter_mm:36,origin_mode:11},
    coordinate:'top',setups:[{key:0,active:true,paths}],writes:0,geometryReads:0,setupReads:0,dirty:false,opened:true,stringsDestroyed:0};
  const mem=()=>({writeU8(value){this.value=value;return this;},writeByteArray(){},writePointer(){},add(){return this;}});
  const context=vm.createContext({readStatus:()=>({coordinate:state.coordinate,project:clone(state.project),mainWindow:1,
      paths:state.opened?clone(state.setups.find(s=>s.active).paths):[]}),
    readSetups:()=>{state.setupReads++;return {setups:clone(state.setups)};},
    readSimulationState:()=>({active:state.preview}),readModels:()=>({models:[]}),ptr:value=>value,
    native:{manager:()=>({}),markDirty:(_m,value)=>{state.dirty=Boolean(value.value);}},
    nativeEntry:()=>()=>state.dirty,Memory:{alloc:mem,allocUtf8String:value=>value},
    locateSetupPath:id=>id,writePath:(id,value)=>{state.writes++;
      const setup=state.setups.find(s=>s.paths.some(p=>p.id===id)),index=setup.paths.findIndex(p=>p.id===id);
      setup.paths[index]=clone(value);
      if(state.corruptOnce){state.corruptOnce=false;setup.paths[index].selectedmeshes=[];}
      if(state.loseGeometry)state.geometryLost=true;
    },
    readToolpathGeometries:entries=>{state.geometryReads++;return entries.map(({path})=>({id:path.id,state:path.emPathState,
      meshes:state.geometryLost?[]:Object.values(path.gcodemeshuuidmap).flat().map(id=>({id,vertex_count:100}))}));},
    findNamedQtObjects:()=>[1],makeQString:value=>value,
    qt:{inherits:()=>true,destroyString:()=>{state.stringsDestroyed++;},invoke:()=>{
      state.opened=true;state.coordinate='top';state.project.path=state.openedPath??'loaded.mks';return true;
    }}
  });
  vm.runInContext(source,context);context.findNamedQtObjects=()=>[1];return {context,state};
}

main();
