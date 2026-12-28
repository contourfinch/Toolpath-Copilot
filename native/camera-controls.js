// Uses only the camera fields already exercised by viewport-bridge.js.
function getInspectionCamera(){
  const view=native.sceneManager(ptr(0)).readPointer();
  if(view.isNull())throw new Error('Open a project and initialize its viewport first');
  const renderer=view.add(0x100).readPointer();
  if(renderer.isNull())throw new Error('Viewport renderer is not initialized');
  const camera=renderer.add(0x70).readPointer();
  if(camera.isNull()||camera.add(0x60).readU8())throw new Error('Camera is unavailable or animating');
  const width=renderer.add(0x80).readS32(),height=renderer.add(0x84).readS32();
  if(width<=0||height<=0)throw new Error('Viewport size is not initialized');
  return {camera,renderer,aspect:width/height};
}

function getCameraState(){return {camera:readViewportCamera(getInspectionCamera().camera)};}

function restoreCameraState(request){
  const {camera}=getInspectionCamera();
  writeInspectionCamera(camera,request.camera);
  return {ok:true,camera:readViewportCamera(camera),display_only:true};
}

function writeInspectionCamera(camera,state){
  validateInspectionCamera(state);
  const before=readViewportCamera(camera);
  try{
    for(const [offset,values] of [[0xac,state.eye],[0xb8,state.target],[0xc4,state.up],[0x140,state.orthographic_extents]])
      values.forEach((v,i)=>camera.add(offset+i*4).writeFloat(v));
  }catch(error){
    for(const [offset,values] of [[0xac,before.eye],[0xb8,before.target],[0xc4,before.up],[0x140,before.orthographic_extents]])
      values.forEach((v,i)=>camera.add(offset+i*4).writeFloat(v));
    throw error;
  }
}

function validateInspectionCamera(state){
  if(!state||!['eye','target','up'].every(k=>Array.isArray(state[k])&&state[k].length===3&&state[k].every(Number.isFinite))||
    !Array.isArray(state.orthographic_extents)||state.orthographic_extents.length!==4||!state.orthographic_extents.every(Number.isFinite))throw new Error('Invalid camera vectors/extents');
  const forward=state.target.map((v,i)=>v-state.eye[i]);
  if(Math.hypot(...forward)<1e-6||Math.hypot(...cameraCross(forward,state.up))<1e-6)throw new Error('Camera eye/target/up are degenerate');
  const [left,right,top,bottom]=state.orthographic_extents;
  if(!(left<right&&bottom<top))throw new Error('Camera extents must have positive width and height');
  if([...state.eye,...state.target,...state.up,...state.orthographic_extents].some(v=>!Number.isFinite(Math.fround(v))))throw new Error('Camera values exceed native float range');
}

function setCameraView(request){
  const {camera,aspect}=getInspectionCamera();
  const directions={isometric:[1,-1,1],top:[0,0,1],bottom:[0,0,-1],front:[0,-1,0],back:[0,1,0],left:[-1,0,0],right:[1,0,0]};
  const direction=directions[request.preset??'isometric'];
  if(!direction)throw new Error('Unknown camera preset');
  const up=['top','bottom'].includes(request.preset)?[0,1,0]:[0,0,1];
  const bounds=inspectionBounds(request);
  writeInspectionCamera(camera,cameraForBounds(bounds,direction,up,aspect,request.margin??1.3));
  return {ok:true,preset:request.preset??'isometric',camera:readViewportCamera(camera),framed_items:bounds.length,display_only:true};
}

function inspectionBounds(request){
  if(request.face_ids&&!request.object_id)throw new Error('face_ids requires object_id');
  const objects=readModelObjects({bounds_only:true}).objects;
  if(request.object_id&&!objects.some(o=>o.id===request.object_id))throw new Error('Unknown imported object');
  const group=objects.find(o=>o.group&&o.id===request.object_id);
  const selected=objects.filter(o=>!request.object_id||o.id===request.object_id||
    (group?.model_id!=null&&o.model_id===group.model_id));
  if(group&&request.face_ids&&selected.filter(o=>o.faces?.length).length!==1)
    throw Error('Ambiguous group for face_ids. Use the specific mesh_id from list_features.');
  if(request.face_ids?.some(id=>!selected.some(o=>o.faces?.some(f=>f.id===id))))throw new Error('Unknown selected face');
  const bounds=selected.flatMap(o=>(o.faces??[]).filter(f=>!request.face_ids||request.face_ids.includes(f.id)).map(f=>f.world_bounds_mm));
  for(const id of request.path_ids??[]){
    const output=readToolpathGeometry({id});
    if(!output.generated_geometry_present)throw new Error(`Cannot frame missing generated output: ${id}`);
    bounds.push(...output.meshes.map(m=>m.bounds_world_mm));
  }
  if(!bounds.length)throw new Error('No geometry to frame');
  return bounds;
}

function cameraForBounds(bounds,direction,up,aspect,margin){
  if(!bounds.length)throw new Error('No geometry to frame');
  if(!Number.isFinite(aspect)||aspect<=0||!Number.isFinite(margin)||margin<1||margin>5)throw new Error('Invalid viewport aspect or framing margin');
  if(bounds.some(b=>!b||!Array.isArray(b.min)||!Array.isArray(b.max)||b.min.length!==3||b.max.length!==3||![...b.min,...b.max].every(Number.isFinite)||b.min.some((v,i)=>v>b.max[i])))throw new Error('Invalid framing bounds');
  const min=[0,1,2].map(i=>Math.min(...bounds.map(b=>b.min[i]))),max=[0,1,2].map(i=>Math.max(...bounds.map(b=>b.max[i])));
  const target=min.map((v,i)=>(v+max[i])/2),size=max.map((v,i)=>v-min[i]),extent=Math.hypot(...size);
  if(extent<1e-6)throw new Error('Framing bounds are empty');
  const d=cameraUnit(direction),right=cameraUnit(cameraCross(d.map(v=>-v),up)),screenUp=cameraUnit(cameraCross(right,d.map(v=>-v)));
  const corners=[];
  for(const x of [min[0],max[0]])for(const y of [min[1],max[1]])for(const z of [min[2],max[2]])corners.push([x,y,z].map((v,i)=>v-target[i]));
  let halfWidth=Math.max(0.01,...corners.map(p=>Math.abs(cameraDot(p,right))))*margin;
  let halfHeight=Math.max(0.01,...corners.map(p=>Math.abs(cameraDot(p,screenUp))))*margin;
  if(halfWidth/halfHeight>aspect)halfHeight=halfWidth/aspect;else halfWidth=halfHeight*aspect;
  return {eye:target.map((v,i)=>v+d[i]*extent*2),target,up,orthographic_extents:[-halfWidth,halfWidth,halfHeight,-halfHeight]};
}

function orbitCamera(request){
  const {camera,aspect}=getInspectionCamera();
  const a=request.azimuth_deg*Math.PI/180,e=request.elevation_deg*Math.PI/180;
  if(!Number.isFinite(a)||!Number.isFinite(e)||Math.abs(request.elevation_deg)>89.9)throw new Error('Use finite angles and elevation between -89.9 and 89.9 degrees');
  const direction=[Math.cos(e)*Math.cos(a),Math.cos(e)*Math.sin(a),Math.sin(e)];
  const bounds=inspectionBounds(request);
  writeInspectionCamera(camera,cameraForBounds(bounds,direction,[0,0,1],aspect,request.margin??1.3));
  return {ok:true,azimuth_deg:request.azimuth_deg,elevation_deg:request.elevation_deg,camera:readViewportCamera(camera),framed_items:bounds.length,display_only:true};
}

function cameraCross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
function cameraDot(a,b){return a.reduce((sum,v,i)=>sum+v*b[i],0);}
function cameraUnit(v){const length=Math.hypot(...v);if(length<1e-8)throw new Error('Degenerate camera direction');return v.map(x=>x/length);}
