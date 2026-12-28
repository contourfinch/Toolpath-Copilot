import {buildHoverScene} from './hover-picking.mjs';
import {renderFaceIds} from './hover-visualization.mjs';
import {layoutFaceLabels,limitFaceLabels} from './face-labels.mjs';
import {colorFaceLabels} from './face-colors.mjs';

export function inspectionLayout(snapshot,{object_id,face_ids,label_limit=12}) {
  const scene=buildHoverScene(snapshot),buffer=renderFaceIds(scene,snapshot.frame);
  const mesh=scene.meshes.find(m=>m.id===object_id);
  if(!mesh||face_ids.some(id=>!mesh.faces.has(id)))throw new Error('Use mesh-local face IDs from this document');
  const wanted=new Set(face_ids.map(id=>`${object_id}:${id}`));
  const allowed=new Set([...buffer.tokens].filter(([key])=>wanted.has(key)).map(([,token])=>token));
  const filtered={...buffer,ids:Int32Array.from(buffer.ids,token=>allowed.has(token)?token:0)};
  const layout=limitFaceLabels(layoutFaceLabels(filtered,snapshot.frame.viewport),label_limit);
  const visible=[...layout.labels,...layout.omitted,...(layout.filtered??[])];
  const labeled=layout.labels.map(l=>l.face_id);
  return {buffer,layout:colorFaceLabels(buffer,layout,new Map()),visibility:{requested_face_ids:face_ids,
    visible_face_ids:visible.map(l=>l.face_id),labeled_face_ids:labeled,
    not_visible_face_ids:face_ids.filter(id=>!visible.some(l=>l.face_id===id)),
    unlabeled_visible_face_ids:visible.filter(l=>!labeled.includes(l.face_id)).map(l=>l.face_id),
    basis:'CAD triangle depth at bounded raster resolution; ignores stock/vector/toolpath occlusion. Not-visible can mean occluded, offscreen or subpixel.'}};
}

export function suggestInspectionRegions(snapshot,{limit=3}={}) {
  if(!Number.isInteger(limit)||limit<1||limit>5)throw new Error('Region limit must be 1..5');
  const scene=buildHoverScene(snapshot),buffer=renderFaceIds(scene,snapshot.frame),faces=visibleFaces(scene,buffer);
  if(!faces.length)return {regions:[],visible_face_count:0};
  const whole=unionBounds(faces.map(f=>f.bounds)),extent=Math.hypot(...whole.max.map((v,i)=>v-whole.min[i]));
  const distance=Math.max(extent*.08,.001);
  const small=faces.filter(f=>f.pixels<500&&Math.hypot(...f.bounds.max.map((v,i)=>v-f.bounds.min[i]))<extent*.15);
  const near=(a,b)=>a.mesh_id===b.mesh_id&&Math.hypot(a.x-b.x,a.y-b.y)<100&&Math.hypot(...a.center.map((v,i)=>v-b.center[i]))<distance*2;
  const candidates=small.map(seed=>({seed,members:small.filter(f=>near(seed,f)).sort((a,b)=>Math.hypot(a.x-seed.x,a.y-seed.y)-Math.hypot(b.x-seed.x,b.y-seed.y)).slice(0,8)}));
  candidates.sort((a,b)=>b.members.length-a.members.length||a.seed.pixels-b.seed.pixels||a.seed.face_id-b.seed.face_id);
  const used=new Set(),regions=[];
  for(const {members} of candidates){
    const chosen=members.filter(f=>!used.has(f.key));
    if(!chosen.length)continue;
    for(const f of chosen)used.add(f.key);
    regions.push({id:`R${regions.length+1}`,object_id:chosen[0].mesh_id,face_ids:chosen.map(f=>f.face_id),
      bounds_native_world_mm:unionBounds(chosen.map(f=>f.bounds)),visible_pixels:chosen.reduce((sum,f)=>sum+f.pixels,0),
      reason:chosen.length>1?'Nearby small visible faces crowd this view; a local close-up may resolve their selection.':'A small visible face may need a close-up if relevant to the task.'});
    if(regions.length===limit)break;
  }
  return {regions,visible_face_count:faces.length,basis:'Current-view CAD visibility, screen crowding and world-space proximity; geometric candidates, not recognized machining features. Hidden faces are not assessed. Inspect only if relevant to an unresolved task.'};
}

function visibleFaces(scene,buffer){
  const stats=new Map(),byToken=new Map([...buffer.tokens].map(([key,token])=>[token,key]));
  for(let i=0;i<buffer.ids.length;i++){
    const token=buffer.ids[i];if(!token)continue;
    const stat=stats.get(token)??{pixels:0,x:0,y:0};
    stat.pixels++;stat.x+=i%buffer.width;stat.y+=Math.floor(i/buffer.width);stats.set(token,stat);
  }
  return [...stats].map(([token,s])=>{
    const key=byToken.get(token),split=key.lastIndexOf(':'),mesh_id=key.slice(0,split),face_id=Number(key.slice(split+1));
    const bounds=scene.meshes.find(m=>m.id===mesh_id).faces.get(face_id).record.world_bounds_mm;
    return {key,mesh_id,face_id,bounds,pixels:s.pixels,x:s.x/s.pixels,y:s.y/s.pixels,center:bounds.min.map((v,i)=>(v+bounds.max[i])/2)};
  });
}

function unionBounds(bounds){
  return {min:[0,1,2].map(i=>Math.min(...bounds.map(b=>b.min[i]))),max:[0,1,2].map(i=>Math.max(...bounds.map(b=>b.max[i])))};
}
