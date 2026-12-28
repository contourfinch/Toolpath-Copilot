import assert from 'node:assert/strict';
import {featurePage,featureReader,modelFacePage} from './geometry-inspection.mjs';

async function main(){
  const features=Array.from({length:61},(_,i)=>({id:`mesh:face:${i+1}`,mesh_id:'mesh',model_id:1,face_ids:[i+1],kind:i===60?'unclassified_surface':'plane',
    status:i===60?'requires_planning':'unassigned',status_reason:i===60?'Unknown geometry; inspect face':'No operation assigned',operation_ids:[],
    world_bounds_mm:{min:[0,0,2],max:[10,10,2]},surface:{type:i===60?'unclassified':'plane',normal:[0,0,1],evidence:'detailed fit '.repeat(20)}}));
  const inventory={features,coverage:[{mesh_id:'mesh',total_faces:61,accounted_face_ids:features.map((_,i)=>i+1)}],representations:[],models:[{id:1,group_ids:['group']}],meshes:[{id:'mesh',model_id:1}],evidence:'inferred; not exact topology'};
  const all=[];let offset=0;
  do{
    const page=featurePage(inventory,{offset});assert.equal(page.coverage[0].unaccounted_faces,0);
    assert.equal(page.unresolved_count,61);all.push(...page.features);offset=page.next_offset;
  }while(offset!==null);
  assert.equal(new Set(all.map(f=>f.id)).size,61);
  const unknown=featurePage(inventory,{feature_ids:['mesh:face:61']});
  assert.equal(unknown.status_reasons[unknown.features[0].reason_index],'Unknown geometry; inspect face');
  assert.equal(featurePage(inventory,{feature_ids:['mesh:face:61'],detail:'full'}).features[0],features[60]);
  assert.throws(()=>featurePage(inventory,{feature_ids:['missing']}),/Unknown feature/);
  assert.throws(()=>featurePage(inventory,{model_id:2}),/Unknown model/);
  assert.throws(()=>featurePage(inventory,{limit:0}),/limit/);
  const clipped=featurePage(inventory,{limit:250});
  assert.equal(clipped.next_offset,50);assert.equal(clipped.requested_limit,250);
  const table=featurePage(inventory,{detail:'table',limit:100});
  assert.equal(table.next_offset,null);
  const unpacked=[];
  for(const {columns,rows} of table.feature_tables)for(const [i,...values] of rows)
    unpacked[i]=Object.fromEntries(values.map((v,j)=>[columns[j+1],v]));
  assert.deepEqual(unpacked,JSON.parse(JSON.stringify(all)));
  let reads=0;
  const reader=featureReader(async()=>{reads++;return inventory});
  const first=await reader.read({detail:'table',limit:50});
  const next=await reader.read({detail:'table',offset:first.next_offset,snapshot_id:first.snapshot_id});
  assert.equal(next.next_offset,null);assert.equal(reads,1);
  assert.equal((await reader.read({feature_ids:['mesh:face:61'],detail:'full',snapshot_id:first.snapshot_id})).features[0],features[60]);
  reader.invalidate();
  await assert.rejects(reader.read({snapshot_id:first.snapshot_id}),/expired/);
  const old=await reader.read({detail:'table'});
  await reader.read({});
  await assert.rejects(reader.read({snapshot_id:old.snapshot_id}),/expired/);
  const pending=reader.read({detail:'table'});
  reader.invalidate();
  assert.equal((await pending).snapshot_id,undefined);
  const data={objects:[{id:'mesh',model_id:1,faces:features.map((f,i)=>({id:i+1,world_bounds_mm:f.world_bounds_mm,surface:f.surface}))},{id:'other',model_id:2,faces:[{id:1,surface:{type:'sphere'}}]}]};
  assert.throws(()=>modelFacePage(data,{face_ids:[1]}),/mesh_id/);
  const single=modelFacePage(data,{mesh_id:'other',face_ids:[1],detail:'full'});
  assert.equal(single.total_matches,1);assert.equal(single.objects[0].faces[0].surface.type,'sphere');
  assert.throws(()=>modelFacePage(data,{mesh_id:'other',face_ids:[2]}),/Unknown face/);
  const hole={...features[0],kind:'hole',through_model:null,transform_supported:false,diameter_world_mm:null,model_axial_span_world_mm:null,termination:'unknown'};
  const summary=featurePage({...inventory,features:[hole]}).features[0];
  assert.equal(summary.through_model,null);assert.equal(summary.dimensions.diameter_world_mm,null);assert.equal(summary.transform_supported,false);
  assert(JSON.stringify(featurePage(inventory)).length<JSON.stringify(featurePage(inventory,{detail:'full'})).length);
  const bottomMatrix=[-1,0,0,0,0,1,0,0,0,0,-1,0,0,0,0,1];
  const tilted={...features[0],surface:{type:'plane',normal:[0,-Math.cos(Math.PI/180),-Math.sin(Math.PI/180)]}};
  const before=JSON.stringify(tilted);
  const plane=featurePage({...inventory,features:[tilted],meshes:[{id:'mesh',world_matrix_column_major:bottomMatrix}]}).features[0];
  assert.deepEqual(plane.normal_setup,[0,-0.999848,0.017452]);assert.equal(plane.tilt_from_vertical_deg,1);
  assert.equal(JSON.stringify(tilted),before);
  const compact=featurePage(inventory);assert.equal(compact.status_reasons.length,1);assert.equal(compact.counts_by_kind.plane,60);
  assert(!('operation_ids' in compact.features[0]));assert(!('world_size_mm' in (compact.features[0].dimensions??{})));
  assert.equal(featurePage({...inventory,features:[tilted]},{detail:'full'}).features[0].surface.normal[2],tilted.surface.normal[2]);
  const holes=[{...hole,axis_world:[-1,0,0],model_id:1,diameter_world_mm:7,model_axial_span_world_mm:55},
    {...hole,id:'second',axis_world:[1,0,0],model_id:1,diameter_world_mm:10,model_axial_span_world_mm:10},
    {...hole,id:'vertical',axis_world:[0,0,-1],model_id:1},
    {...hole,id:'tilted',axis_world:[1,1,0],model_id:1},
    {...hole,id:'bad',axis_world:[0,0,0],model_id:1},
    {...hole,id:'other-model',axis_world:[0,1,0],model_id:2}];
  const approaches=featurePage({...inventory,features:holes},{model_id:1,limit:1}).approach_summary;
  assert.equal(approaches.unknown_axis_records,1);
  assert.deepEqual(approaches.axis_groups.map(g=>g.axis_family),['oblique','x','z']);
  assert.equal(approaches.axis_groups[1].feature_record_count,2,'Opposite signs share one family, including off-page records');
  assert.equal(approaches.axis_groups[1].closed_hole_record_count,2);
  assert.equal(approaches.axis_groups[1].partial_surface_record_count,0);
  assert.equal(approaches.axis_groups[1].nonvertical_record_count,2);
  assert.deepEqual(approaches.axis_groups[1].diameter_range_mm,[7,10]);
  assert.deepEqual(approaches.axis_groups[1].axial_span_range_mm,[10,55]);
  assert.equal(approaches.axis_groups[2].nonvertical_record_count,0);
  console.log('Geometry inspection: all-page coverage, unknown status/dimensions, full-detail selection and mesh-local face IDs passed');
}

await main();
