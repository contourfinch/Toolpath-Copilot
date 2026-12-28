// Face IDs only. Visibility comes from the existing CAD depth buffer, not classification.
export function layoutFaceLabels(buffer,viewport){
  const faces=new Map(),byToken=new Map([...buffer.tokens].map(([key,token])=>[token,key]));
  for(let i=0;i<buffer.ids.length;i++){
    const token=buffer.ids[i];if(!token)continue;
    let face=faces.get(token);
    if(!face){face={key:byToken.get(token),token,pixels:0,sumX:0,sumY:0,distance:Infinity};faces.set(token,face);}
    face.pixels++;face.sumX+=i%buffer.width+.5;face.sumY+=Math.floor(i/buffer.width)+.5;
  }
  // A centroid may lie in a hole or outside a concave face. Anchor on a real visible pixel.
  for(let i=0;i<buffer.ids.length;i++){
    const face=faces.get(buffer.ids[i]);if(!face)continue;
    const x=i%buffer.width+.5,y=Math.floor(i/buffer.width)+.5;
    const distance=(x-face.sumX/face.pixels)**2+(y-face.sumY/face.pixels)**2;
    if(distance<face.distance){face.distance=distance;face.anchor=[x*viewport.width/buffer.width,y*viewport.height/buffer.height];}
  }
  const meshIds=[...new Set([...faces.values()].map(f=>f.key.slice(0,f.key.lastIndexOf(':'))))].sort();
  const meshes=meshIds.map((id,i)=>({ref:`M${i+1}`,mesh_id:id}));
  const labels=[],omitted=[],occupied=[{x:6,y:6,width:Math.min(viewport.width-12,570),height:24}];
  for(const face of [...faces.values()].sort((a,b)=>b.pixels-a.pixels||a.key.localeCompare(b.key))){
    const split=face.key.lastIndexOf(':'),meshId=face.key.slice(0,split),faceId=Number(face.key.slice(split+1));
    const text=meshes.length===1?String(faceId):`${meshes.find(m=>m.mesh_id===meshId).ref}:${faceId}`;
    const size={width:text.length*8+8,height:20};
    const box=placeLabel(face.anchor,size,viewport,occupied);
    if(!box){omitted.push({mesh_id:meshId,face_id:faceId,visible_pixels:face.pixels,reason:'No nonoverlapping label position within 240 logical pixels'});continue;}
    occupied.push(box);
    labels.push({...box,text,mesh_id:meshId,face_id:faceId,anchor:face.anchor,visible_pixels:face.pixels});
  }
  return {labels,omitted,meshes,visible_face_count:faces.size,placed_count:labels.length,
    resolution:[buffer.width,buffer.height],basis:'Nearest CAD triangle at raster resolution; subpixel faces may require zooming. Area is visible screen pixels, not physical surface area.'};
}

function placeLabel(anchor,size,viewport,occupied){
  const candidates=[[0,0]];
  for(let radius=24;radius<=240;radius+=24)for(let step=0;step<16;step++){
    const angle=step*Math.PI/8;candidates.push([Math.cos(angle)*radius,Math.sin(angle)*radius]);
  }
  for(const [dx,dy] of candidates){
    const box={x:Math.round(anchor[0]+dx-size.width/2),y:Math.round(anchor[1]+dy-size.height/2),...size};
    if(box.x<3||box.y<3||box.x+box.width>viewport.width-3||box.y+box.height>viewport.height-3)continue;
    if(occupied.every(other=>!overlaps(box,other)))return box;
  }
  return null;
}

function overlaps(a,b){return a.x<b.x+b.width+3&&a.x+a.width+3>b.x&&a.y<b.y+b.height+3&&a.y+a.height+3>b.y;}

export function limitFaceLabels(layout,limit){
  if(limit===null||limit===undefined)return {...layout,filtered_count:0};
  if(!Number.isInteger(limit)||limit<1||limit>1000)throw new Error('Label limit must be 1..1000');
  const key=e=>`${e.mesh_id}:${e.face_id}`;
  const candidates=[...layout.labels,...layout.omitted].sort((a,b)=>b.visible_pixels-a.visible_pixels||key(a).localeCompare(key(b)));
  const selected=new Set(candidates.slice(0,limit).map(key)),labels=layout.labels.filter(e=>selected.has(key(e)));
  const filtered=candidates.filter(e=>!selected.has(key(e))).map(e=>({mesh_id:e.mesh_id,face_id:e.face_id,visible_pixels:e.visible_pixels}));
  return {...layout,labels,omitted:layout.omitted.filter(e=>selected.has(key(e))),placed_count:labels.length,filtered_count:filtered.length,filtered};
}
