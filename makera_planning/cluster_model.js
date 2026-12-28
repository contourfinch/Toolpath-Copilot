// Orthographic STEP viewer. The CPU depth buffer keeps local file viewing
// independent of WebGL support and distinguishes hidden region samples.
function clusterModel(data,selectById){
 const canvas=$('cloud'), ctx=canvas.getContext('2d',{alpha:false});
 const read=(key,Type)=>new Type(Uint8Array.from(atob(data.model[key]),s=>s.charCodeAt(0)).buffer);
 const xyz=read('positions',Float32Array), tri=read('indices',Uint32Array);
 const screen=new Float32Array(xyz.length);
 const presets={iso:[.65,.53],top:[0,Math.PI/2],bottom:[0,-Math.PI/2],front:[0,0],back:[Math.PI,0],right:[Math.PI/2,0],left:[-Math.PI/2,0]};
 let yaw=.65,tilt=.53,zoom=1,mode='all',active,items=[],frame=0,markers=[],drag=null;
 let W,H,scale,ox,oy,pixel,buffer,depth,cacheKey='',camera;
 const paint=document.createElement('canvas'),ink=paint.getContext('2d');
 const missing=r=>['edge_loss','missing_core','shallow_missing'].includes(r.kind);
 const shadeFor=r=>missing(r)?'#cf3822':'#076ad6';
 const tick=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;draw()})};
 function update(row,filtered){
  if(row!==active){zoom=1;$('hover').hidden=true}
  active=row;items=filtered;
  $('mapCount').textContent=filtered.length;
  $('locId').textContent=row.id+' · '+names[row.kind];
  $('regionKey').style.background=shadeFor(row);
  tick();
 }
 function display(next){
  mode=next;zoom=1;cacheKey='';
  $('goldKey').hidden=mode!=='all';
  for(const btn of $('modes').children)btn.setAttribute('aria-pressed',String(btn.dataset.mode===mode));
  $('hover').hidden=true;
  tick();
 }
 function home(){
  [yaw,tilt]=presets.iso;zoom=1;$('pose').value='iso';tick()
 }
 function resize(){
  const box=canvas.getBoundingClientRect();
  if(!box.width||!box.height)return false;
  pixel=Math.min(2,Math.max(1.3,devicePixelRatio||1),1500/box.width,1050/box.height);
  const w=Math.round(box.width*pixel),h=Math.round(box.height*pixel);
  if(W!==w||H!==h){
   W=paint.width=canvas.width=w;H=paint.height=canvas.height=h;buffer=ctx.createImageData(W,H);depth=new Float32Array(W*H);cacheKey='';
  }
  return true;
 }
 function axes(){
  const c=Math.cos(yaw),s=Math.sin(yaw),t=Math.sin(tilt),h=Math.cos(tilt);
  return [c,s,0,-s*t,c*t,h,s*h,-c*h,t];
 }
 function project([x,y,z]){
  const m=camera;
  return [m[0]*x+m[1]*y,m[3]*x+m[4]*y+m[5]*z,m[6]*x+m[7]*y+m[8]*z];
 }
 function point(p){
  const [u,v,z]=project(p);
  return [ox+u*scale,oy-v*scale,z*scale];
 }
 function fit(){
  let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
  function add(x,y){l=Math.min(l,x);r=Math.max(r,x);b=Math.min(b,y);t=Math.max(t,y)}
  const m=camera;
  if(mode!=='isolated')for(let k=0;k<xyz.length;k+=3){
   const x=xyz[k],y=xyz[k+1],z=xyz[k+2];
   const u=m[0]*x+m[1]*y,v=m[3]*x+m[4]*y+m[5]*z;
   screen[k]=u;screen[k+1]=v;screen[k+2]=m[6]*x+m[7]*y+m[8]*z;add(u,v);
  }
  for(const row of mode==='isolated'?[active]:items){
   const [u,v]=project(row.focus_mm);add(u,v);
   for(const p of data.points[row.id]){const [a,b]=project(p);add(a,b)}
  }
  const pad=22*pixel;
  scale=zoom*Math.min((W-pad*2)/Math.max(data.pitch,r-l),(H-pad*2)/Math.max(data.pitch,t-b));
  const [fu,fv]=project(active.focus_mm);
  const weight=1-1/zoom;
  ox=W/2-scale*((1-weight)*(r+l)*.5+weight*fu);
  oy=H/2+scale*((1-weight)*(b+t)*.5+weight*fv);
 }
 function raster(){
  const img=buffer.data;
  depth.fill(-Infinity);
  for(let i=0;i<img.length;i+=4){img[i]=244;img[i+1]=248;img[i+2]=250;img[i+3]=255}
  if(mode==='isolated')return;
  for(let k=0;k<screen.length;k+=3){
   screen[k]=ox+screen[k]*scale;screen[k+1]=oy-screen[k+1]*scale;screen[k+2]*=scale;
  }
  for(let i=0;i<tri.length;i+=3)triangle(tri[i]*3,tri[i+1]*3,tri[i+2]*3,img);
  // Accent real depth discontinuities without drawing tessellation edges.
  for(let j=W+1;j<depth.length;j++){
   const d=depth[j];
   if(d-depth[j-1]>3*pixel||d-depth[j-W]>3*pixel){
    const k=j*4;img[k]*=.67;img[k+1]*=.72;img[k+2]*=.77;
   }
  }
 }
 function triangle(a,b,c,img){
  const x=screen[a],y=screen[a+1],z=screen[a+2];
  const bx=screen[b],by=screen[b+1],cx=screen[c],cy=screen[c+1];
  const x0=Math.max(0,Math.floor(Math.min(x,bx,cx))),x1=Math.min(W-1,Math.ceil(Math.max(x,bx,cx)));
  const y0=Math.max(0,Math.floor(Math.min(y,by,cy))),y1=Math.min(H-1,Math.ceil(Math.max(y,by,cy)));
  if(x1<x0||y1<y0)return;
  const u=bx-x,v=by-y,w=screen[b+2]-z,p=cx-x,q=cy-y,r=screen[c+2]-z;
  const nx=v*r-w*q,ny=w*p-u*r,nz=u*q-v*p;
  if(Math.abs(nz)<.00001)return;
  const light=Math.max(0,Math.sign(nz)*(-.35*nx-.7*ny+.62*nz)/Math.sqrt(nx*nx+ny*ny+nz*nz));
  const shade=light*82+Math.min(1,Math.abs(nz)/Math.sqrt(nx*nx+ny*ny+nz*nz))*20;
  const inv=1/nz;
  for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
   const dx=i+.5-x,dy=j+.5-y;
   const s=(dx*q-dy*p)*inv,t=(dy*u-dx*v)*inv;
   if(s<0||t<0||s+t>1)continue;
   const hit=j*W+i,d=z+s*w+t*r;
   if(d<=depth[hit])continue;
   depth[hit]=d;const k=4*hit;
   img[k]=101+shade;img[k+1]=127+shade*.9;img[k+2]=144+shade*.85;
  }
 }
 function circle(x,y,r,fill,line,width){
  ctx.beginPath();ctx.arc(x,y,r*pixel,0,Math.PI*2);
  if(fill){ctx.fillStyle=fill;ctx.fill()}
  if(line){ctx.lineWidth=width*pixel;ctx.strokeStyle=line;ctx.stroke()}
 }
 function region(row){
  const selected=row===active, color=shadeFor(row);
  const size=Math.max((selected?2.8:1.9)*pixel,Math.min(scale*data.pitch*1.25,9*pixel));
  const focus=point(row.focus_mm);
  const gold=selected&&mode==='all';
  const face=gold?'#ffa600':color;
  const behind=gold?'#ffd367':missing(row)?'#e48277':'#649fdf';
  for(const p of data.points[row.id]){
   const [x,y,z]=point(p);
   if(x<0||x>=W||y<0||y>=H)continue;
   const hidden=z+Math.max(pixel,scale*data.pitch)<depth[Math.floor(y)*W+Math.floor(x)];
   ink.fillStyle=hidden?behind:face;
   ink.fillRect(x-size/2,y-size/2,size,size);
  }
  markers.push({row,x:focus[0],y:focus[1],color});
 }
 function compass(){
  const x=40*pixel,y=H-40*pixel;
  ctx.font='bold '+(11*pixel)+'px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';
  for(let i=0;i<3;i++){
   const dx=camera[i],dy=-camera[3+i];
   if(Math.hypot(dx,dy)<.1)continue;
   ctx.strokeStyle=ctx.fillStyle=['#a8372f','#02735e','#2a5ca6'][i];ctx.lineWidth=1.6*pixel;
   ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+21*pixel*dx,y+21*pixel*dy);ctx.stroke();
   ctx.fillText('XYZ'[i],x+30*pixel*dx,y+30*pixel*dy);
  }
 }
 function draw(){
  if(!active||!resize())return;
  camera=axes();fit();
  const key=[ox,oy,scale,yaw,tilt,mode==='isolated'].join(',');
  if(cacheKey!==key){raster();cacheKey=key}
  ctx.putImageData(buffer,0,0);markers=[];
  ink.clearRect(0,0,W,H);
  if(mode==='all'){
   for(const row of items)if(row!==active)region(row);
   ctx.globalAlpha=.68;ctx.drawImage(paint,0,0);ctx.globalAlpha=1;
   ink.clearRect(0,0,W,H);
  }
  region(active);ctx.drawImage(paint,0,0);
  for(const {row,x,y,color} of markers){
   if(row!==active)circle(x,y,4.2,color,'#fff',1.35);
   else{
    circle(x,y,10,null,'#fff',5);circle(x,y,10,null,'#693200',3.3);circle(x,y,10,null,'#ffc347',1.9);
    circle(x,y,2.4,'#ffb900','#533204',1);
   }
  }
  compass();
 }
 function closest(e){
  const rect=canvas.getBoundingClientRect(),x=(e.clientX-rect.left)*W/rect.width,y=(e.clientY-rect.top)*H/rect.height;
  let best=13*pixel,found;
  for(const m of markers){
   const d=Math.hypot(m.x-x,m.y-y);
   if(d<best){best=d;found=m}
  }
  return found;
 }
 function hover(e){
  const marker=closest(e);$('hover').hidden=!marker;
  canvas.style.cursor=marker?'pointer':'grab';
  if(!marker)return;
  const {row,x,y}=marker,tag=$('hover');
  tag.textContent=row.id+' · '+names[row.kind];
  tag.style.left=Math.max(4,Math.min(x/pixel+10,canvas.clientWidth-tag.offsetWidth-6))+'px';
  tag.style.top=Math.max(5,y/pixel-35)+'px';
 }
 function rotate(dx,dy){
  yaw-=dx*.011;tilt=Math.min(Math.PI/2,Math.max(-Math.PI/2,tilt+dy*.011));
  $('pose').value='custom';tick()
 }
 function zoomBy(factor){zoom=Math.max(1,Math.min(12,zoom*factor));tick()}
 canvas.onpointerdown=e=>{
  canvas.setPointerCapture(e.pointerId);drag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};$('hover').hidden=true;
 };
 canvas.onpointermove=e=>{
  if(!drag)return hover(e);
  if(e.pointerId!==drag.id)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(!drag.moved&&Math.hypot(dx,dy)<3)return;
  drag.moved=true;drag.x=e.clientX;drag.y=e.clientY;rotate(dx,dy);
 };
 canvas.onpointerup=e=>{
  if(drag&&!drag.moved){const hit=closest(e);if(hit)selectById(hit.row.id)}
  drag=null;
 };
 canvas.onpointercancel=()=>{drag=null};canvas.onpointerleave=()=>{$('hover').hidden=true};
 canvas.onwheel=e=>{if(e.ctrlKey||e.shiftKey){e.preventDefault();zoomBy(e.deltaY<0?1.2:1/1.2)}};
 canvas.onkeydown=e=>{
  const delta={ArrowLeft:[-10,0],ArrowRight:[10,0],ArrowUp:[0,10],ArrowDown:[0,-10]}[e.key];
  if(delta){e.preventDefault();rotate(...delta)}
  if(['+','=','-'].includes(e.key))zoomBy(e.key==='-'?1/1.3:1.3);
  if(e.key==='Home')home();
 };
 for(const btn of $('modes').children)btn.onclick=()=>display(btn.dataset.mode);
 $('pose').onchange=e=>{[yaw,tilt]=presets[e.target.value];zoom=1;tick()};
 $('zin').onclick=()=>zoomBy(1.55);$('zout').onclick=()=>zoomBy(1/1.55);$('reset').onclick=home;
 new ResizeObserver(tick).observe(canvas);
 return update;
}