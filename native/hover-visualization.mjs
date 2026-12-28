// Rasterized debug overlay only. Does not change Studio meshes or materials.
export function renderFaceIds(scene,frame,maxSize=900) {
  const scale=Math.min(1,maxSize/Math.max(frame.viewport.width,frame.viewport.height));
  const width=Math.max(1,Math.round(frame.viewport.width*scale)),height=Math.max(1,Math.round(frame.viewport.height*scale));
  const depth=new Float64Array(width*height).fill(Infinity),ids=new Int32Array(width*height),tokens=new Map();
  const basis=cameraBasis(frame.camera),extent=frame.camera.orthographic_extents;
  let token=0;
  for(const mesh of scene.meshes){
    if(!frame.visible_model_ids.includes(mesh.model_id))continue;
    const projected=[];
    for(let i=0;i<mesh.positions.length;i+=3)projected.push(project(mesh.positions.subarray(i,i+3),frame.camera,basis,extent,width,height));
    for(const [faceId,face] of mesh.faces){
      const faceToken=++token;tokens.set(`${mesh.id}:${faceId}`,faceToken);
      for(let i=0;i<face.indices.length;i+=3)rasterTriangle(face.indices.slice(i,i+3).map(index=>projected[index]),faceToken,width,height,depth,ids);
    }
  }
  return {width,height,ids,tokens};
}

function cameraBasis(camera){
  const forward=unit(camera.target.map((v,i)=>v-camera.eye[i])),right=unit(cross(forward,camera.up));
  return {forward,right,up:unit(cross(right,forward))};
}

function project(point,camera,basis,[left,right,top,bottom],width,height){
  const delta=Array.from(point,(v,i)=>v-camera.eye[i]);
  return [(dot(delta,basis.right)-left)/(right-left)*width,(top-dot(delta,basis.up))/(top-bottom)*height,dot(delta,basis.forward)];
}

function rasterTriangle([a,b,c],token,width,height,depth,ids){
  const denominator=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);
  if(Math.abs(denominator)<1e-10||Math.max(a[2],b[2],c[2])<=0)return;
  const x0=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0]))),x1=Math.min(width-1,Math.ceil(Math.max(a[0],b[0],c[0])));
  const y0=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1]))),y1=Math.min(height-1,Math.ceil(Math.max(a[1],b[1],c[1])));
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const u=((b[1]-c[1])*(x+.5-c[0])+(c[0]-b[0])*(y+.5-c[1]))/denominator;
    const v=((c[1]-a[1])*(x+.5-c[0])+(a[0]-c[0])*(y+.5-c[1]))/denominator,w=1-u-v;
    if(u< -1e-8||v< -1e-8||w< -1e-8)continue;
    const z=u*a[2]+v*b[2]+w*c[2],index=y*width+x;
    if(z>0&&z<depth[index]){depth[index]=z;ids[index]=token;}
  }
}

export function faceMask(buffer,key,color,alpha=100){
  const token=buffer.tokens.get(key),bytes=Buffer.alloc(buffer.width*buffer.height*4);
  if(!token)return bytes;
  for(let i=0;i<buffer.ids.length;i++)if(buffer.ids[i]===token){
    bytes[i*4]=Math.round(color[2]*alpha/255);bytes[i*4+1]=Math.round(color[1]*alpha/255);
    bytes[i*4+2]=Math.round(color[0]*alpha/255);bytes[i*4+3]=alpha;
  }
  return bytes;
}

function dot(a,b){return a.reduce((sum,v,i)=>sum+v*b[i],0);}
function cross(a,b){return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}
function unit(v){const n=Math.hypot(...v);if(n<1e-12)throw new Error('Invalid overlay camera');return v.map(x=>x/n);}
