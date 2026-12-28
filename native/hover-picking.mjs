// Software picking of cached native tessellation. No Studio calls or mutations.
export function buildHoverScene(snapshot) {
  const meshes = snapshot.meshes.map(mesh => {
    const positions = new Float64Array(mesh.positions.length), matrix = mesh.world_matrix_column_major;
    if (!matrix || matrix.length !== 16 || !matrix.every(Number.isFinite)) throw new Error('Invalid mesh matrix');
    for (let i=0; i<mesh.positions.length; i+=3) {
      const [x,y,z] = mesh.positions.slice(i,i+3);
      for (let row=0; row<3; row++) positions[i+row]=matrix[row]*x+matrix[4+row]*y+matrix[8+row]*z+matrix[12+row];
    }
    const faces = new Map(mesh.faces.map(face => [face.id,{record:face,indices:[]} ]));
    for (let i=0; i<mesh.indices.length; i+=3) {
      const triangle=mesh.indices.slice(i,i+3), id=mesh.vertex_face_ids[triangle[0]];
      if (triangle.length!==3 || triangle.some(v=>!Number.isInteger(v)||v<0||v*3>=positions.length||mesh.vertex_face_ids[v]!==id) || !faces.has(id))
        throw new Error('Invalid indexed face triangle');
      faces.get(id).indices.push(...triangle);
    }
    return {id:mesh.id,model_id:mesh.model_id,model_name:mesh.model_name,positions,faces};
  });
  return {snapshot,meshes};
}

export function pickHoverFace(scene, frame, pixel=frame.cursor.local) {
  const ray=hoverRay(frame.camera,frame.viewport,pixel);
  let nearest=null;
  for (const mesh of scene.meshes) {
    if (!frame.visible_model_ids.includes(mesh.model_id)) continue;
    for (const [faceId,face] of mesh.faces) {
      if (!intersectsBounds(ray,face.record.world_bounds_mm,nearest?.distance??Infinity)) continue;
      for (let i=0; i<face.indices.length; i+=3) {
        const points=face.indices.slice(i,i+3).map(index=>Array.from(mesh.positions.subarray(index*3,index*3+3)));
        const distance=intersectTriangle(ray,...points);
        if (distance!==null && (!nearest || distance<nearest.distance))
          nearest={mesh_id:mesh.id,face_id:faceId,distance,point_world_mm:ray.origin.map((v,k)=>v+distance*ray.direction[k])};
      }
    }
  }
  return nearest;
}

export function hoverRay(camera, viewport, pixel) {
  const {width,height}=viewport;
  if (!(width>0&&height>0) || pixel.length!==2 || !pixel.every(Number.isFinite)) throw new Error('Invalid viewport coordinates');
  const forward=unit(subtract(camera.target,camera.eye)),right=unit(cross(forward,camera.up)),up=unit(cross(right,forward));
  const [left,rightExtent,top,bottom]=camera.orthographic_extents;
  if (!(rightExtent>left&&top>bottom)) throw new Error('Invalid orthographic camera extents');
  const x=left+pixel[0]/width*(rightExtent-left), y=top-pixel[1]/height*(top-bottom);
  return {origin:camera.eye.map((v,i)=>v+right[i]*x+up[i]*y),direction:forward};
}

function intersectsBounds(ray,bounds,maximum) {
  let near=0,far=maximum;
  for (let i=0;i<3;i++) {
    if (Math.abs(ray.direction[i])<1e-12) {
      if (ray.origin[i]<bounds.min[i]-1e-5||ray.origin[i]>bounds.max[i]+1e-5) return false;
    } else {
      const a=(bounds.min[i]-1e-5-ray.origin[i])/ray.direction[i],b=(bounds.max[i]+1e-5-ray.origin[i])/ray.direction[i];
      near=Math.max(near,Math.min(a,b));far=Math.min(far,Math.max(a,b));
      if (near>far) return false;
    }
  }
  return true;
}

function intersectTriangle(ray,a,b,c) {
  const edge1=subtract(b,a),edge2=subtract(c,a),p=cross(ray.direction,edge2),det=dot(edge1,p);
  if (Math.abs(det)<1e-12) return null;
  const t=subtract(ray.origin,a),u=dot(t,p)/det;
  if (u<-1e-8||u>1+1e-8) return null;
  const q=cross(t,edge1),v=dot(ray.direction,q)/det;
  if (v<-1e-8||u+v>1+1e-8) return null;
  const distance=dot(edge2,q)/det;
  return distance>=0?distance:null;
}

export function describeHover(scene, hit, frame) {
  if (!hit) return {status:'no_model_face',setup:frame.setup};
  const mesh=scene.meshes.find(m=>m.id===hit.mesh_id);
  const features=scene.snapshot.inventory.features.filter(f=>f.mesh_id===hit.mesh_id&&f.face_ids.includes(hit.face_id));
  return {status:'face',timestamp:new Date().toISOString(),project:scene.snapshot.project,setup:frame.setup,
    model_id:mesh.model_id,model_name:mesh.model_name,mesh_id:hit.mesh_id,face_id:hit.face_id,
    hit_point_native_world_mm:hit.point_world_mm,face:mesh.faces.get(hit.face_id).record,features,
    coordinate_note:'Hit and face bounds are native world; feature depths/bounds are in the active machining setup. Surface fits are source-space.',
    basis:scene.snapshot.basis,limitations:'Imported STEP faces only; ignores vector/toolpath/stock occlusion. Tessellation picking, not exact BRep or native selection.'};
}

export function summarizeHover(record){
  if(record.status!=='face')return record;
  const round=v=>Array.isArray(v)?v.map(round):typeof v==='number'?Number(v.toFixed(3)):v;
  return {status:'face',setup:record.setup,mesh_id:record.mesh_id,face_id:record.face_id,surface:record.face.surface.type,
    bounds_native_world_mm:{min:round(record.face.world_bounds_mm.min),max:round(record.face.world_bounds_mm.max)},
    ...(record.face.surface.radius_mm!==undefined?{radius_source_mm:round(record.face.surface.radius_mm)}:{}),
    feature_ids:record.features.map(f=>f.id),detail:'Press F for full metadata; full records remain in current.json/events.jsonl.'};
}

function subtract(a,b){return a.map((v,i)=>v-b[i]);}
function dot(a,b){return a.reduce((sum,v,i)=>sum+v*b[i],0);}
function cross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
function unit(v){const length=Math.hypot(...v);if(length<1e-12)throw new Error('Degenerate camera');return v.map(x=>x/length);}
