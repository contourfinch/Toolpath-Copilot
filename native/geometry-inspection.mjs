import {randomUUID} from 'node:crypto';

// An explicit snapshot is immutable and only valid for consecutive inventory reads.
// Never reuse geometry implicitly after an edit, setup switch or reconnect.
export function featureReader(load){
  let current,epoch=0;
  return {invalidate(){current=undefined;epoch++;},async read(request){
    if(request.snapshot_id){
      if(request.snapshot_id!==current?.id)throw Error('Feature snapshot expired. Start a fresh list_features scan without snapshot_id.');
      return {...featurePage(current.data,request),snapshot_id:current.id};
    }
    const token=++epoch;
    current=undefined;
    const data=await load();
    const page=featurePage(data,request);
    if(request.detail!=='table'||epoch!==token)return page;
    current={id:randomUUID(),data};
    return {...page,snapshot_id:current.id};
  }};
}

export function featurePage(inventory,request={}){
  const {detail='summary',model_id,feature_ids,offset=0,limit:requested=25}=request;
  if(!Number.isInteger(requested)||requested<1||requested>250)throw Error('Use an integer feature page limit from 1 to 250');
  const limit=Math.min(requested,detail==='table'?100:50);
  validatePage(offset,limit,detail==='table'?100:50);
  const all=inventory.features;
  if(model_id!==undefined&&!inventory.models?.some(m=>m.id===model_id)&&!all.some(f=>f.model_id===model_id))throw new Error('Unknown model ID');
  if(feature_ids?.some(id=>!all.some(f=>f.id===id)))throw new Error('Unknown feature ID; rediscover IDs for the active document');
  const matched=all.filter(f=>(model_id===undefined||f.model_id===model_id)&&(!feature_ids||feature_ids.includes(f.id)));
  const page=matched.slice(offset,offset+limit),modelIds=new Set(page.map(f=>f.model_id)),meshIds=new Set(page.map(f=>f.mesh_id));
  const representations=inventory.representations??[];
  const reasons=[...new Set(page.map(f=>f.status_reason).filter(Boolean))];
  const matrices=new Map((inventory.meshes??[]).map(m=>[m.id,m.world_matrix_column_major]));
  const result={detail,...(requested>limit?{requested_limit:requested}:{}),total_features:all.length,total_matches:matched.length,...pagination(offset,limit,matched.length),
    unresolved_count:all.filter(f=>f.status!=='calculated_unreviewed').length,review_required_count:all.length,
    setup:inventory.setup,models:inventory.models?.filter(m=>modelIds.has(m.id)),meshes:inventory.meshes?.filter(m=>meshIds.has(m.id)),
    ...(detail!=='full'?{summary_precision_mm:0.001,status_reasons:reasons,counts_by_kind:countKinds(all),
      approach_summary:approachSummary(all.filter(f=>model_id===undefined||f.model_id===model_id)),
      coordinate_note:'Legacy world_* fields are active-setup coordinates. Normals/axes marked setup are transformed. Rounded summaries are for discovery; request full detail for cutting dimensions. Missing operation_ids means no explicit association, not unmachined.'}:{}),
    features:detail==='full'?page:page.map(f=>featureSummary(f,matrices.get(f.mesh_id),reasons)),
    coverage:(inventory.coverage??[]).map(c=>({mesh_id:c.mesh_id,total_faces:c.total_faces,accounted_faces:new Set(c.accounted_face_ids).size,
      unaccounted_faces:c.total_faces-new Set(c.accounted_face_ids).size})),
    representations:representations.slice(offset,offset+limit),total_representations:representations.length,
    representations_next_offset:offset+limit<representations.length?offset+limit:null,
    operation_warnings:inventory.operation_warnings,setup_dependencies:inventory.setup_dependencies,
    evidence:inventory.evidence,next_step:'Page through all matches for complete coverage. Request detail=full with feature_ids for selected features; list_model_faces accepts mesh_id and face_ids for targeted face records.'};
  return detail==='table'?featureTable(result):result;
}

// Keep IDs and values intact. Rows with different optional fields have different
// column sets, so a missing field remains distinct from an explicit null.
export function featureTable({features,...metadata}){
  const tables=new Map();
  for(const [index,feature] of features.entries()){
    const columns=Object.keys(feature).filter(k=>feature[k]!==undefined);
    const signature=JSON.stringify(columns);
    if(!tables.has(signature))tables.set(signature,{columns:['page_index',...columns],rows:[]});
    tables.get(signature).rows.push([index,...columns.map(k=>feature[k])]);
  }
  return {...metadata,detail:'table',feature_tables:[...tables.values()]};
}

function approachSummary(features){
  const groups=new Map();let unknown=0;
  for(const f of features){
    if(f.kind!=='hole'&&!(f.kind==='partial_cylindrical_surface'&&f.surface?.orientation==='concave'))continue;
    const axis=f.axis_world;
    if(!Array.isArray(axis)||axis.length!==3||!axis.every(Number.isFinite)||Math.hypot(...axis)<1e-8){unknown++;continue;}
    const length=Math.hypot(...axis),unit=axis.map(v=>v/length),index=unit.findIndex(v=>Math.abs(v)>0.9999);
    const family=index<0?'oblique':['x','y','z'][index];
    const group=groups.get(family)??{axis_family:family,feature_record_count:0,closed_hole_record_count:0,partial_surface_record_count:0,nonvertical_record_count:0,unknown_termination_count:0,diameters:[],spans:[]};
    group.feature_record_count++;
    if(f.kind==='hole')group.closed_hole_record_count++;else group.partial_surface_record_count++;
    if(index!==2)group.nonvertical_record_count++;
    if(f.through_model===null||f.through_model===undefined)group.unknown_termination_count++;
    if(Number.isFinite(f.diameter_world_mm))group.diameters.push(f.diameter_world_mm);
    if(Number.isFinite(f.model_axial_span_world_mm))group.spans.push(f.model_axial_span_world_mm);
    groups.set(family,group);
  }
  const range=values=>values.length?rounded([Math.min(...values),Math.max(...values)]):null;
  return {scope:'All inferred concave cylindrical records in the selected model(s), including records beyond this page; active-setup axes.',
    axis_groups:[...groups.values()].sort((a,b)=>a.axis_family.localeCompare(b.axis_family)).map(({diameters,spans,...g})=>({...g,diameter_range_mm:range(diameters),axial_span_range_mm:range(spans)})),
    unknown_axis_records:unknown,
    next_step:'Assign each required feature family to an approach/setup before CAM. Review nonvertical bore candidates for another orientation; revise blocking carrier/entry stock rather than treating the first holding plan as a tool limit.',
    limitations:'Counts are surface records, not distinct physical holes. Partial cylinders can be fillets rather than bores. Axis alignment does not establish an open entrance, termination, holder clearance or a feasible fixture.'};
}

function validatePage(offset,limit,max=50){
  if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>max)throw new Error('Expected nonnegative offset and limit 1..'+max);
}

function pagination(offset,limit,total){return {offset,limit,next_offset:offset+limit<total?offset+limit:null};}

function featureSummary(f,matrix,reasons){
  const bounds=f.world_bounds_mm??null;
  const result={id:f.id,mesh_id:f.mesh_id,face_ids:f.face_ids,kind:f.kind,status:f.status,
    ...(f.status_reason?{reason_index:reasons.indexOf(f.status_reason)}:{}),
    ...(f.operation_ids?.length?{operation_ids:f.operation_ids}:{}),
    ...(f.procurement_required?{procurement_required:true}:{}),
    ...(f.operation_warnings?.length?{operation_warnings:f.operation_warnings}:{}),world_bounds_mm:rounded(bounds),
    dimensions:{...(f.surface?.radius_mm!==undefined?{radius_source_mm:rounded(f.surface.radius_mm)}:{}),
      ...(f.diameter_world_mm!==undefined?{diameter_world_mm:f.diameter_world_mm,axial_span_world_mm:f.model_axial_span_world_mm}:{} )}};
  if(!Object.keys(result.dimensions).length)delete result.dimensions;
  if(f.kind==='hole'||f.kind.includes('cylindr'))Object.assign(result,{wall_face_id:f.wall_face_id,termination:f.termination,through_model:f.through_model,
    transform_supported:f.transform_supported,axis_world:f.axis_world,axis_aligned_with_setup_z:f.axis_aligned_with_setup_z,accessible_from_setup_top:f.accessible_from_setup_top,
    entry_depth_from_stock_top_mm:f.entry_depth_from_stock_top_mm,model_end_depth_from_stock_top_mm:f.model_end_depth_from_stock_top_mm,
    stock_through_depth_mm:f.stock_through_depth_mm});
  Object.assign(result,normalSummary(f.surface,matrix));
  return rounded(result);
}

function countKinds(features){const counts={};for(const f of features)counts[f.kind]=(counts[f.kind]??0)+1;return counts;}

function rounded(value){
  if(typeof value==='number')return Number(value.toFixed(3));
  if(Array.isArray(value))return value.map(rounded);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='normal_setup'?v:rounded(v)]));
  return value;
}

function normalSummary(surface,m){
  if(!surface?.normal)return {};
  if(!m||m.length!==16||!m.every(Number.isFinite))return {normal_setup:null};
  const a=[m[0],m[1],m[2]],b=[m[4],m[5],m[6]],c=[m[8],m[9],m[10]];
  const cross=(u,v)=>[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
  const bc=cross(b,c),ca=cross(c,a),ab=cross(a,b),det=a.reduce((sum,v,i)=>sum+v*bc[i],0);
  if(Math.abs(det)<1e-12)return {normal_setup:null};
  const n=[0,1,2].map(i=>(bc[i]*surface.normal[0]+ca[i]*surface.normal[1]+ab[i]*surface.normal[2])/det),length=Math.hypot(...n);
  if(length<1e-12)return {normal_setup:null};
  return {normal_setup:n.map(v=>Number((v/length).toFixed(6))),tilt_from_vertical_deg:Number((Math.asin(Math.min(1,Math.abs(n[2]/length)))*180/Math.PI).toFixed(3))};
}

export function modelFacePage(data,request={}){
  const {mesh_id,face_ids,detail='summary',offset=0,limit=25}=request;
  validatePage(offset,limit);
  if(face_ids&&!mesh_id)throw new Error('face_ids requires mesh_id because face numbers are mesh-local');
  if(mesh_id&&!data.objects.some(o=>o.id===mesh_id))throw new Error('Unknown mesh_id');
  const meshes=data.objects.filter(o=>!mesh_id||o.id===mesh_id);
  if(face_ids?.some(id=>!meshes.some(o=>o.faces?.some(f=>f.id===id))))throw new Error('Unknown face ID for this mesh');
  const matches=meshes.flatMap(o=>(o.faces??[]).filter(f=>!face_ids||face_ids.includes(f.id)).map(face=>({mesh:o,face})));
  const page=matches.slice(offset,offset+limit),objects=[];
  for(const {mesh,face} of page){
    let object=objects.find(o=>o.id===mesh.id);
    if(!object){object={id:mesh.id,model_id:mesh.model_id,model_name:mesh.model_name,coordinate_space:mesh.coordinate_space??'native_world',world_matrix_column_major:mesh.world_matrix_column_major,native_world_matrix_column_major:mesh.native_world_matrix_column_major,total_faces:mesh.faces.length,faces:[]};objects.push(object);}
    object.faces.push(detail==='full'?face:rounded({id:face.id,surface_type:face.surface?.type??'unclassified',orientation:face.surface?.orientation,
      world_bounds_mm:face.world_bounds_mm,...normalSummary(face.surface,mesh.world_matrix_column_major),
      ...(face.surface?.radius_mm!==undefined?{radius_source_mm:face.surface.radius_mm}:{})}));
  }
  return {detail,total_matches:matches.length,...pagination(offset,limit,matches.length),objects,
    ...(detail==='summary'?{summary_precision_mm:0.001,coordinate_note:'Bounds/normals use the active setup; radius_source_mm remains source-space. Request full for source bounds, fits and cutting precision.'}:{}),
    evidence:'Bounds and fitted surfaces from native tessellation; source-space surface data must be transformed using the mesh matrix. Not exact CAD topology.'};
}
