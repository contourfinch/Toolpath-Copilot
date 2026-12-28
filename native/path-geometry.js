function readToolpathGeometry(request) {
  const setups=readSetups().setups;
  if(request.display_segments)return displaySegments(setups,request.id,request.engagement===true);
  if(!request.id)return readToolpathGeometryReport(setups,request.include_motion_metrics===true);
  const setup=setups.find(s=>s.paths.some(p=>p.id===request.id));
  if(!setup)throw new Error('Unknown operation across enabled setups');
  if(request.sample_motion)return sampleActiveMotion(setup,request);
  const result=readToolpathGeometries([{path:setup.paths.find(p=>p.id===request.id),key:setup.key}],request.include_motion_metrics===true)[0];
  return request.include_motion_metrics?{...result,...motionMetricNotes()}:result;
}

// Internal interactive viewer only. Preserve line pairs and gaps in Studio world space.
function displaySegments(setups,id,engagement=false){
  const path=setups.flatMap(s=>s.paths).find(p=>p.id===id);
  if(!path||path.emPathState!==1)throw Error('Generate the requested operation first');
  const ids=new Set(Object.values(path.gcodemeshuuidmap??{}).flat());
  const segments=[];
  let total=0;
  // Only interactive removal replay needs complete pairs on long paths.
  const budget=Math.floor((engagement?200000:24000)/Math.max(1,ids.size));
  if(!budget)throw Error('Too many display meshes');
  const meshes=readSceneMeshGeometry(ids,false,new Map(),(mesh,first,count)=>{
    if(count%2)throw Error('Unexpected display geometry');
    const m=Array.from({length:16},(_,i)=>mesh.add(0x70+i*4).readFloat());
    if(measureDisplayedSegments([],m).status!=='available')throw Error('Unsupported display matrix');
    const stride=Math.max(1,Math.ceil(count/2/budget));
    total+=count/2;
    for(let offset=0;offset<count;offset+=65536){
      const size=Math.min(count-offset,65536),a=new Float32Array(first.add(offset*12).readByteArray(size*12));
      for(let i=0;i<size;i+=2){
        if(((offset+i)/2)%stride)continue;
        for(let k=i*3;k<i*3+6;k+=3)for(let j=0;j<3;j++)
          segments.push(roundMotion(m[j]*a[k]+m[j+4]*a[k+1]+m[j+8]*a[k+2]+m[j+12]));
      }
    }
  });
  if(!segments.length||meshes.size!==ids.size||!segments.every(Number.isFinite))throw Error('Incomplete display geometry');
  return {segments,total,sampled:segments.length/6<total};
}

function readToolpathGeometryReport(setups,includeMetrics){
  const entries=setups.flatMap(s=>s.paths.map(path=>({path,key:s.key,side:s.side})));
  const geometry=readToolpathGeometries(entries,includeMetrics);
  const operations=entries.map((e,i)=>({id:e.path.id,name:e.path.pathName,setup:e.side,
    calculation_state:geometry[i].calculation_state,generated_geometry_present:geometry[i].generated_geometry_present,
    missing_generated_ids:geometry[i].missing_generated_ids,...(includeMetrics?{motion_metrics:geometry[i].motion_metrics}:{})}));
  if(!includeMetrics)return {scope:'all_enabled_setups',operations};
  return summarizeMotionReport(operations,geometry);
}

// One scene walk for the whole plan; stored success flags alone can outlive meshes.
function readToolpathGeometries(entries,includeMetrics=false) {
  if(!entries.length)return [];
  const ids=new Set(entries.flatMap(({path})=>Object.values(path.gcodemeshuuidmap??{}).flat()));
  const planes=new Map();
  if(includeMetrics&&ids.size&&typeof readStatus==='function'){
    const project=readStatus().project;
    if(project.machining_mode!=='rotary'&&project.stock_mm?.height>0){
      for(const {path,key} of entries){
        if(![0,1].includes(key)||![0,1,6,7,8].includes(path.type))continue;
        for(const id of Object.values(path.gcodemeshuuidmap??{}).flat())
          planes.set(id,{sign:key===1?-1:1,top:project.stock_mm.height/2});
      }
    }
  }
  const meshes=readSceneMeshGeometry(ids,includeMetrics,planes);
  return entries.map(entry=>summarizeGeneratedGeometry(entry,meshes,includeMetrics));
}

function readSceneMeshGeometry(ids,includeMetrics=false,planes=new Map(),sample=null) {
  const meshes=new Map();
  const scene=native.sceneManager(ptr(0)).readPointer().add(0x100).readPointer().add(0x158).readPointer();
  const head=scene.add(8).readPointer(),seen=new Set(),nodes=new Set();
  visitTree(head.add(8).readPointer());
  return meshes;

  function visitTree(node){
    if(node.equals(head)||node.add(0x19).readU8())return;
    if(nodes.has(node.toString())||nodes.size>20000)throw new Error('Scene tree bound exceeded');
    nodes.add(node.toString());visitTree(node.readPointer());
    for(const mesh of readPointerVector(node.add(0x40)))visitMesh(mesh);
    visitTree(node.add(0x10).readPointer());
  }
  function visitMesh(mesh){
    if(seen.has(mesh.toString()))return;
    if(seen.size>20000)throw new Error('Mesh bound exceeded');seen.add(mesh.toString());
    const id=readStringVectorElement(mesh.add(0x4b0));
    if(ids.has(id)){
      const geometry=mesh.add(0x18).readPointer();
      if(geometry.isNull())throw new Error('Missing generated geometry');
      const vector=geometry.add(8).readPointer(),first=vector.readPointer(),end=vector.add(8).readPointer();
      const count=end.sub(first).toInt32()/12;
      if(!Number.isInteger(count)||count<0||count>10000000)throw new Error('Unsupported generated geometry size');
      const bounds=readMeshBounds(mesh);
      // Dense rotary display paths can exceed a million vertices. Ownership and
      // bounds need no position copy; keep optional metrics bounded independently.
      const metrics=includeMetrics?readMeshMotionMetrics(mesh,first,count,planes.get(id)):null;
      if(sample)sample(mesh,first,count);
      meshes.set(id,{id,vertex_count:count,bounds_world_mm:bounds,...(includeMetrics?{motion_metrics:metrics}:{})});
    }
    const col=mesh.readPointer().sub(8).readPointer();
    const type=studio.base.add(col.add(12).readU32()).add(16).readCString();
    for(const child of readPointerVector(mesh.add(0x2b0)))visitMesh(child);
    if(type==='.?AVAxisNodeMesh@@')for(const child of readPointerVector(mesh.add(0x548)))visitMesh(child);
  }
}

function readMeshMotionMetrics(mesh,first,count,plane){
  if(!Number.isInteger(count)||count<0||count>10000000)return {status:'unavailable',reason:'display_vertex_budget_exceeded'};
  if(count%2)return {status:'unavailable',reason:'unsupported_line_pair_layout'};
  const matrix=Array.from({length:16},(_,i)=>mesh.add(0x70+i*4).readFloat());
  let length=0,air=0;
  // Keep reads small and pair-aligned; dense rotary meshes need no giant copy.
  for(let offset=0;offset<count;offset+=65536){
    const size=Math.min(65536,count-offset);
    const part=measureDisplayedSegments(new Float32Array(first.add(offset*12).readByteArray(size*12)),matrix,false,plane);
    if(part.status!=='available')return part;
    length+=part.displayed_path_length_mm;
    if(plane)air+=part.above_stock_mm;
  }
  return Number.isFinite(length)?{status:'available',displayed_path_length_mm:roundMotion(length),segment_count:count/2,...(plane?{above_stock_mm:roundMotion(air)}:{})}:
    {status:'unavailable',reason:'nonfinite_length'};
}

function summarizeGeneratedGeometry({path,key},meshes,includeMetrics=false){
  const wanted=[...new Set(Object.values(path.gcodemeshuuidmap??{}).flat())];
  const found=wanted.filter(id=>meshes.has(id)).map(id=>({...meshes.get(id),bounds_setup_mm:boundsInSetupFrame(meshes.get(id).bounds_world_mm,key)}));
  const missing=wanted.filter(id=>!meshes.has(id));
  const present=wanted.length>0&&!missing.length&&found.every(m=>m.vertex_count>0);
  return {id:path.id,calculation_state:path.emPathState,generated_geometry_present:present,missing_generated_ids:missing,meshes:found,
    ...(includeMetrics?{motion_metrics:summarizeOperationMotion(path,found,present)}:{})};
}

// Generated display geometry is GL_LINES pairs, not a strip: never bridge gaps.
function measureDisplayedSegments(positions,matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],roundResult=true,plane){
  if(positions.length%6)return {status:'unavailable',reason:'unsupported_line_pair_layout'};
  if(matrix.length!==16||!matrix.every(Number.isFinite)||[3,7,11].some(i=>Math.abs(matrix[i])>1e-6)||Math.abs(matrix[15]-1)>1e-6)
    return {status:'unavailable',reason:'unsupported_mesh_transform'};
  let length=0,air=0;
  for(let i=0;i<positions.length;i+=6){
    for(let j=0;j<6;j++)if(!Number.isFinite(positions[i+j]))return {status:'unavailable',reason:'nonfinite_positions'};
    const x=positions[i+3]-positions[i],y=positions[i+4]-positions[i+1],z=positions[i+5]-positions[i+2];
    const distance=Math.hypot(matrix[0]*x+matrix[4]*y+matrix[8]*z,matrix[1]*x+matrix[5]*y+matrix[9]*z,matrix[2]*x+matrix[6]*y+matrix[10]*z);
    length+=distance;
    if(plane){
      const a=plane.sign*(matrix[2]*positions[i]+matrix[6]*positions[i+1]+matrix[10]*positions[i+2]+matrix[14])-plane.top;
      const b=a+plane.sign*(matrix[2]*x+matrix[6]*y+matrix[10]*z);
      if(Math.min(a,b)>0)air+=distance;
      else if(Math.max(a,b)>0)air+=distance*Math.max(a,b)/Math.abs(b-a);
    }
  }
  return Number.isFinite(length)?{status:'available',displayed_path_length_mm:roundResult?roundMotion(length):length,segment_count:positions.length/6,...(plane?{above_stock_mm:air}:{})}:
    {status:'unavailable',reason:'nonfinite_length'};
}

function summarizeOperationMotion(path,meshes,present){
  const known=meshes.filter(m=>m.motion_metrics?.status==='available');
  const complete=present&&path.emPathState===1&&known.length===meshes.length;
  const length=roundMotion(known.reduce((sum,m)=>sum+m.motion_metrics.displayed_path_length_mm,0));
  const tool=path.tools?.length===1?path.tools[0]:null;
  const milling=[0,1,6,7,8].includes(path.type),feed=tool?.feedrate;
  const air=complete&&milling&&known.every(m=>Number.isFinite(m.motion_metrics.above_stock_mm))
    ?Math.min(length,roundMotion(known.reduce((sum,m)=>sum+m.motion_metrics.above_stock_mm,0))):null;
  const timeAvailable=complete&&milling&&Number.isFinite(feed)&&feed>0;
  return {status:complete?'available':'incomplete',displayed_path_length_mm:complete?length:null,known_displayed_length_mm:length,
    ...(air===null?{}:{estimated_air_min_mm:air,possible_cut_max_mm:roundMotion(length-air)}),
    nominal_feed_time_minutes:timeAvailable?roundMotion(length/feed):null,
    ...(timeAvailable?{assumed_feed_mm_min:feed}:{time_unavailable_reason:!complete?'incomplete_or_uncalculated_output':!milling?'unsupported_operation_type':'single_positive_feed_required'}),
    unavailable_mesh_ids:meshes.filter(m=>m.motion_metrics?.status!=='available').map(m=>m.id)};
}

function summarizeMotionReport(operations,geometry){
  const unique=new Map(),shared=new Set();
  for(const g of geometry)for(const m of g.meshes){if(unique.has(m.id))shared.add(m.id);else unique.set(m.id,m);}
  const complete=operations.every(o=>o.motion_metrics.status==='available')&&!shared.size;
  const known=roundMotion([...unique.values()].filter(m=>m.motion_metrics.status==='available').reduce((sum,m)=>sum+m.motion_metrics.displayed_path_length_mm,0));
  const timed=operations.filter(o=>o.motion_metrics.nominal_feed_time_minutes!==null);
  const time=roundMotion(timed.reduce((sum,o)=>sum+o.motion_metrics.nominal_feed_time_minutes,0));
  for(const o of operations)o.motion_metrics.percent_of_total=complete&&known>0?roundMotion(100*o.motion_metrics.displayed_path_length_mm/known):null;
  return {scope:'all_enabled_setups',operations,totals:{complete,displayed_path_length_mm:complete?known:null,known_displayed_length_mm:known,
    nominal_feed_time_minutes:complete&&timed.length===operations.length?time:null,known_nominal_feed_minutes:shared.size?null:time,
    time_unavailable_operation_ids:operations.filter(o=>o.motion_metrics.nominal_feed_time_minutes===null).map(o=>o.id),shared_mesh_ids:[...shared]},
    longest_operation_ids:operations.filter(o=>o.motion_metrics.status==='available').sort((a,b)=>b.motion_metrics.displayed_path_length_mm-a.motion_metrics.displayed_path_length_mm).slice(0,5).map(o=>o.id),
    ...motionMetricNotes()};
}

// The private sampling request is only used for stock-backed, single-operation review.
function sampleActiveMotion(setup,request){
  const path=setup.paths.find(p=>p.id===request.id),t=path.tools?.[0];
  if(!setup.active||setup.side!=='top'||path.tools.length!==1||![0,1,6,7,8].includes(path.type)||
     ![0,1].includes(t.toolType)||!(t.diameter>0&&t.fluteLength>0))throw Error('Use an active top-frame flat or ball milling path with known flute length.');
  const result=readToolpathGeometry({id:path.id,include_motion_metrics:true});
  const total=result.motion_metrics.displayed_path_length_mm;
  if(!(total>0))throw Error('Calculate the path before sampling.');
  const step=total/2048,points=[];
  let walked=0;
  readSceneMeshGeometry(new Set(result.meshes.map(m=>m.id)),false,new Map(),(mesh,first,count)=>{
    const m=Array.from({length:16},(_,i)=>mesh.add(0x70+i*4).readFloat());
    for(let offset=0;offset<count;offset+=65536){
      const size=Math.min(65536,count-offset);
      const a=new Float32Array(first.add(offset*12).readByteArray(size*12));
      for(let i=0;i<a.length;i+=6){
        const x=a[i+3]-a[i],y=a[i+4]-a[i+1],z=a[i+5]-a[i+2];
        const d=Math.hypot(m[0]*x+m[4]*y+m[8]*z,m[1]*x+m[5]*y+m[9]*z,m[2]*x+m[6]*y+m[10]*z);
        while(points.length<2048&&(points.length+.5)*step<walked+d){
          const f=((points.length+.5)*step-walked)/d;
          points.push([0,1,2].map(j=>m[j]*(a[i]+f*x)+m[j+4]*(a[i+1]+f*y)+m[j+8]*(a[i+2]+f*z)+m[j+12]));
        }
        walked+=d;
      }
    }
  });
  if(points.length!==2048||Math.abs(walked-total)>.002*result.meshes.length)throw Error('Motion changed during sampling.');
  return {points,total,diameter:t.diameter,flute:t.fluteLength,ball:t.toolType===0,id:path.id,frame:nativeStockFrame(request.model_id)};
}

function motionMetricNotes(){return {
  basis:'Owned native displayed line-segment pairs in world millimetres; not a controller program or stock-removal measurement.',
  limitations:'Air minimum estimates display segments above the original blank. Possible cut includes below-top links, air in cleared pockets and recuts. Display geometry may include non-cutting decorations. Cutting/linking/rapid classes are not identified. Nominal feed time assumes every displayed segment uses the single milling feed; excludes acceleration, plunge rates and tool changes. Incomplete output is not a zero-length path.'};}

function roundMotion(value){return Math.round(value*1000)/1000;}
