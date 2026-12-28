import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const plain = value => JSON.parse(JSON.stringify(value));
const sources = await Promise.all(['indexed-hole-planning.mjs','hole-features.js','setups.js','indexed-holes.js'].map(name => readFile(new URL(name,import.meta.url),'utf8')));
await main();

async function main() {
  testIndexedCandidates();
  testCreationAndRegeneration();
  testDepthSentinelRepair();
  console.log('Indexed holes: cardinal coaxial fragments, complete selection, 2D analytic-circle pockets, signed depths, point assumptions, flute reach, stock-safe retract and output-preserving native sentinel repair passed');
}

function makeContext() {
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const z = [face(11,[0,0,0],[0,0,1],1.25,5,7),face(16,[0,0,0],[0,0,1],1.25,7,11.1)];
  const y = [face(20,[5,0,0],[0,1,0],1.25,3,12)];
  const pocket = [face(30,[20,0,0],[0,0,1],4,0,10)];
  const objects=[{id:'mesh',world_matrix_column_major:identity,faces:[...z,...y,...pocket]}];
  const circles=[{id:'circle',flags:2,bounds_mm:{min:[16,-4,0],max:[24,4,0]}}],records=new Map(),nativeRequests=[];
  const status={project:{machining_mode:'rotary',stock_shape:'cylindrical',origin_mode:11,stock_diameter_mm:36,stock_mm:{length:80,width:36,height:36}},refreshMethods:['sltUpdatePathList()'],paths:[]};
  let key=0,preview=false,inserts=0,writes=0;
  const context=vm.createContext({readStatus:()=>status,readModelObjects:()=>({objects}),readSimulationState:()=>({active:preview}),
    readObjects:()=>({objects:circles}),readPath:object=>structuredClone(records.get(object)),
    writePath:(object,value)=>{writes++;records.set(object,structuredClone(value));},
    makeStringVector:ids=>({ids}),insertConfiguredPath:(request,tool,before,selection)=>{
      inserts++;nativeRequests.push(plain(request));assert.equal(before,status);assert.deepEqual(plain(selection.ids),request.kind==='pocket'?['circle']:['mesh']);
      const path={id:'created',pathName:request.name,type:request.kind==='pocket'?0:10,tools:[tool],depth:request.parameters,
        stepmesh_face_selection_map:request.selected_faces,...request.settings};
      return {ok:true,path};
    }});
  for (const source of sources) vm.runInContext(source.replace(/^export /gm,''),context);
  context.activeSetupKey=()=>key;
  context.readCoordinateEntries=()=>[0,1,2,3].map(key=>({key}));
  return {context,status,objects,circles,records,nativeRequests,setKey:value=>{key=value;},setPreview:value=>{preview=value;},inserts:()=>inserts,writes:()=>writes};
}

function face(id,point,axis,radius,min,max) {
  const dominant=axis.findIndex(value=>value!==0),lower=point.map((value,i)=>value-(i===dominant?0:radius)),upper=point.map((value,i)=>value+(i===dominant?0:radius));
  lower[dominant]+=min;upper[dominant]+=max;
  return {id,surface:{type:'cylinder',orientation:'concave',radius_mm:radius,axis,axis_point_mm:point,
    axis_start_mm:point.map((value,i)=>value+axis[i]*min),axis_end_mm:point.map((value,i)=>value+axis[i]*max)},
    source_bounds_mm:{min:lower,max:upper},world_bounds_mm:{min:lower,max:upper}};
}

function drill() { return {id:'catalog-drill',toolName:'real drill',toolType:5,diameter:2.5,fluteLength:12,angle:0,feedrate:300,plungeFeedrate:150,spindleSpeed:10000,stepDown:1}; }
function request(overrides={}) { return {method:'drill',mesh_id:'mesh',wall_face_ids:[11,16],name:'bore',entry_z_mm:11.1,tool:drill(),point_angle_deg:118,...overrides}; }

function testIndexedCandidates() {
  const {context,status,objects,setKey}=makeContext();
  let result=plain(context.readIndexedHoleCandidates());
  assert.equal(result.candidates.length,3);
  const z=result.candidates.find(candidate=>candidate.wall_face_ids.includes(11));
  assert.deepEqual(z.wall_face_ids,[11,16]);assert.equal(z.entry_z_mm,11.1);assert.equal(z.selected_min_z_mm,5);
  assert.equal(z.diameter_mm,2.5);assert.equal(z.axis_aligned_with_setup_z,true);assert.equal(z.through_model,null);
  assert.equal(result.candidates.find(candidate=>candidate.wall_face_ids.includes(20)).axis_aligned_with_setup_z,false);
  setKey(3);result=plain(context.readIndexedHoleCandidates());
  const y=result.candidates.find(candidate=>candidate.wall_face_ids.includes(20));
  assert.equal(y.axis_aligned_with_setup_z,true);assert.equal(y.entry_z_mm,12);assert.equal(y.selected_min_z_mm,3);
  assert.deepEqual(y.axis_indexed,[0,0,1]);
  setKey(1);const reverse=plain(context.readIndexedHoleCandidates()).candidates.find(candidate=>candidate.wall_face_ids.includes(11));
  assert.equal(reverse.entry_z_mm,-5);assert.equal(reverse.selected_min_z_mm,-11.1);
  status.project.machining_mode='three_axis';assert.throws(()=>context.readIndexedHoleCandidates(),/rotary mode/);status.project.machining_mode='rotary';
  setKey(0);objects[0].world_matrix_column_major=[1,0,0,0,.2,1,0,0,0,0,1,0,0,0,0,1];
  assert.equal(context.readIndexedHoleCandidates().candidates[0].transform_supported,false);
}

function testCreationAndRegeneration() {
  const {context,circles,nativeRequests,setPreview,inserts,setKey}=makeContext();
  const unknown=drill(),result=plain(context.createIndexedHole(request({tool:unknown})));
  assert.equal(result.ok,true);assert.equal(result.path.type,10);
  assert.deepEqual(result.path.depth,{startDepth:-11.1,endDepth:-5});
  assert(Math.abs(result.path.offset-.7510757737844503)<1e-12);
  assert.equal(result.path.retract_z,21);assert.equal(result.path.retract_position,1);
  assert.equal(result.path.tools[0].angle,118);assert.equal(unknown.angle,0,'Catalog object must not be mutated');
  assert.match(result.path.pathName,/ASSUMED POINT 118deg/);
  assert.equal(result.indexed_hole.assumptions.length,1);
  assert.equal(context.validateIndexedHolePath(result.path).assumptions.length,1);
  const partial=plain(context.createIndexedHole(request({target_end_z_mm:7})));
  assert(partial.path.offset<0);assert(Math.abs(context.validateIndexedHolePath(partial.path).target_end_z_mm-7)<1e-12);
  assert.throws(()=>context.createIndexedHole(request({wall_face_ids:[11]})),/every wall face/);
  assert.throws(()=>context.createIndexedHole(request({wall_face_ids:[11,16,30]})),/exactly one/);
  assert.throws(()=>context.createIndexedHole(request({point_angle_deg:undefined})),/point angle is unknown/);
  assert.throws(()=>context.createIndexedHole(request({tool:{...drill(),angle:90}})),/disagrees/);
  assert.throws(()=>context.createIndexedHole(request({tool:{...drill(),fluteLength:5}})),/flute/);
  assert.throws(()=>context.createIndexedHole(request({tool:{...drill(),diameter:NaN}})),/diameter-matched/);
  assert.throws(()=>context.createIndexedHole(request({tool:{...drill(),id:undefined}})),/real catalog/);
  assert.throws(()=>context.createIndexedHole(request({target_end_z_mm:4.85,termination:'blind'})),/do not overcut/);
  assert.throws(()=>context.createIndexedHole(request({target_end_z_mm:4.79,termination:'through'})),/0.2 mm/);
  const through=plain(context.createIndexedHole(request({target_end_z_mm:4.85,termination:'through'})));
  assert.match(through.path.pathName,/\[THROUGH\]/);context.validateIndexedHolePath(through.path);
  assert.throws(()=>context.createIndexedHole(request({parameters:{startDepth:0}})),/depths are derived/);
  const mill={...drill(),toolType:1,diameter:2.5,angle:0,fluteLength:15,stepOverMM:1};
  const plunge=plain(context.createIndexedHole(request({method:'plunge_mill',tool:mill})));
  assert.equal(plunge.path.offset,0);assert.equal(plunge.path.type,10);assert(plunge.indexed_hole.assumptions[0].includes('centre-cutting'));
  context.validateIndexedHolePath(plunge.path);
  const pocketRequest=request({method:'pocket_mill',wall_face_ids:[30],entry_z_mm:10,tool:{...mill,diameter:3.175},target_end_z_mm:4});
  const countBeforePlan=inserts(),plan=plain(context.planIndexedHole(pocketRequest));
  assert.equal(inserts(),countBeforePlan);assert.equal(plan.mutation_applied,false);assert.equal(plan.native_kind,'pocket');
  assert.deepEqual(plan.circle,{center:[20,0],radius:4});assert.equal(plan.setup_key,0);
  assert.deepEqual(plan.dxf_offset_xy_mm,[40,0]);
  assert.deepEqual(plan.native_parameters,{startDepth:-10,endDepth:-4});
  assert.throws(()=>context.createIndexedHole(pocketRequest),/privately imported analytic circle/);
  assert.throws(()=>context.createIndexedHole({...pocketRequest,boundary_object_ids:['missing']}),/active coordinate/);
  const pocket=plain(context.createIndexedHole({...pocketRequest,boundary_object_ids:['circle']}));
  assert.equal(pocket.path.type,0);assert.equal(pocket.path.axial_allowance,undefined);assert.deepEqual(pocket.path.depth,{startDepth:-10,endDepth:-4});
  assert.deepEqual(nativeRequests.at(-1).object_ids,['circle']);assert(!Object.hasOwn(nativeRequests.at(-1),'selected_faces'));
  assert.throws(()=>context.validateIndexedHolePath(pocket.path),/single-tool/,'2D pocket regeneration uses the ordinary native 2D path, not 3D face inference');
  circles[0].bounds_mm.min[0]=16.1;
  assert.throws(()=>context.createIndexedHole({...pocketRequest,boundary_object_ids:['circle']}),/XY bounds/);circles[0].bounds_mm.min[0]=16;
  assert.throws(()=>context.createIndexedHole(request({method:'pocket_mill',tool:mill})),/smaller flat/);
  assert.throws(()=>context.validateIndexedHolePath({...result.path,retract_z:1}),/retract Z/);
  setKey(3);assert.throws(()=>context.createIndexedHole(request()),/aligned/);setKey(0);
  const count=inserts();setPreview(true);assert.throws(()=>context.createIndexedHole(request()),/Exit Preview/);assert.equal(inserts(),count);
}

function testDepthSentinelRepair() {
  const {context,status,records,writes}=makeContext(),object='native-path';
  const original={id:'multi-wall',type:10,emPathState:1,gcodemeshuuidmap:{0:['owned-a','owned-b']},
    selectedmeshes:['mesh'],stepmesh_face_selection_map:{mesh:[11,16]},depth:{startDepth:-11.1,endDepth:123456789,enablelastlayer:false},
    tools:[drill()],offset:.7510757737844503};
  for (const [type,sentinel] of [[10,123456789],[7,-99999]]) {
    const before={...original,type,depth:{...original.depth,endDepth:sentinel}};
    records.set(object,structuredClone(before));status.paths=[before];
    const result=plain(context.repairIndexedDepthMetadata(object)),after=records.get(object);
    assert.equal(result.repaired,true);assert.equal(result.previous_endDepth,sentinel);assert.equal(result.restored_endDepth,-5);
    assert.deepEqual(after,{...before,depth:{...before.depth,endDepth:-5}},'Only known sentinel endDepth may change; owned outputs, calculation state and all selections survive');
    assert.equal(context.repairIndexedDepthMetadata(object).repaired,false);
  }
  const beforeWrites=writes();
  for (const path of [{...original,type:0},{...original,depth:{startDepth:-11.1,endDepth:-5}},{...original,depth:{startDepth:-11.1,endDepth:123456788}}]) {
    records.set(object,structuredClone(path));status.paths=[path];assert.equal(context.repairIndexedDepthMetadata(object).repaired,false);
  }
  status.project.machining_mode='three_axis';records.set(object,structuredClone(original));
  assert.equal(context.repairIndexedDepthMetadata(object).repaired,false);status.project.machining_mode='rotary';
  assert.equal(writes(),beforeWrites,'Normal 2D/three-axis/sane/unknown values are not repaired');
  status.paths=[];assert.throws(()=>context.repairIndexedDepthMetadata(object),/owning active coordinate/);
  status.paths=[original];records.set(object,structuredClone(original));
  context.writePath=(pointer,value)=>records.set(pointer,{...plain(value),gcodemeshuuidmap:{}});
  assert.throws(()=>context.repairIndexedDepthMetadata(object),/did not preserve/);
}
