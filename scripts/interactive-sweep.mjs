// Estimate a cutter sweep from independent display line pairs. Do not bridge gaps.
// The interval stack is the verified incoming grid. Retain the lowest swept tip
// per cell, accounting for air gaps in previously drilled / flipped stock.
import {readFileSync,writeFileSync} from 'node:fs';
const {nx,ny,pitch,tools,ops,offset}=JSON.parse(readFileSync(0,'utf8'));
const floats=file=>{
  const b=readFileSync(file);
  return new Float32Array(b.buffer,b.byteOffset,b.byteLength/4);
};
const floor=floats('floor'),stock=floats('stock'),top=new Float32Array(nx*ny);
const count=new Int32Array(stock.buffer,stock.byteOffset,stock.length);
for(let i=0;i<top.length;i++)top[i]=stock[i*41+2*count[i*41]];
// A stamp's depth is the largest newly removed vertical band. Project the
// touched XY cells perpendicular to travel for a radial span (not a contact arc).
let axial,low,high,px,py;
function sweep(x,y,z,r,shape){
  axial=0;low=Infinity;high=-Infinity;
  const u=(x-offset[0])/pitch-.5,v=(y-offset[1])/pitch-.5,R=r/pitch;
  const z0=z-offset[2],lo=Math.max(0,Math.ceil(u-R)),hi=Math.min(nx-1,Math.floor(u+R));
  let removed=0;
  for(let j=Math.max(0,Math.ceil(v-R));j<=Math.min(ny-1,Math.floor(v+R));j++){
    const span=R*R-(v-j)**2;
    for(let i=lo;i<=hi;i++){
      const n=j*nx+i,h=top[n],left=span-(u-i)**2;
      if(h<=z0||left<0)continue;
      const cut=Math.max(floor[n],shape===0?z0+r-pitch*Math.sqrt(left):z0);
      if(h<=cut)continue;
      const base=41*n;
      for(let k=base+2*count[base];k>base;k-=2){
        if(stock[k]<=cut)break;
        const delta=Math.max(0,Math.min(stock[k],h)-Math.max(stock[k-1],cut));
        if(delta>0){
          const across=px*(i-u)+py*(j-v);
          low=Math.min(low,across);high=Math.max(high,across);
          axial=Math.max(axial,delta);removed+=delta;
        }
      }
      top[n]=cut;
    }
  }
  return removed*pitch*pitch;
}
const results=[];
for(let op=0;op<tools.length;op++){
  const path=floats('path'+op),[diameter,shape]=tools[op],bins=[];
  let distance=0,total=0,inCut=false,gap=Infinity;
  // 1 lateral, 2 ramp down, 4 vertical plunge, 8 rising. Preserve mixed bins.
  const engagement=[];
  for(let k=0;k<path.length;k+=6){
    const x=path[k],y=path[k+1],z=path[k+2],dx=path[k+3]-x,dy=path[k+4]-y,dz=path[k+5]-z;
    const length=Math.hypot(dx,dy,dz);
    if(!length)continue;
    const xy=Math.hypot(dx,dy);
    const kind=dz<-.0005?(xy<.0005?4:2):dz>.0005?8:1;
    px=xy?-dy/xy:0;py=xy?dx/xy:0;
    if(k&&Math.hypot(x-path[k-3],y-path[k-2],z-path[k-1])>.002){
      inCut=false;gap=Infinity;
    }
    const steps=Math.ceil(length/(pitch*.5));
    for(let i=0;i<=steps;i++){
      const t=i/steps,u=x+t*dx,v=y+t*dy,w=z+t*dz;
      const volume=sweep(u,v,w,diameter/2,shape);
      const idx=Math.floor(distance+length*Math.max(0,i-.5)/steps);
      const b=bins[idx]??=[0,u,v,w,0];
      const e=engagement[idx]??=[0,0,0,0,0];
      e[4]|=kind;
      if(volume>0){
        e[0]|=kind;
        if(!inCut)e[1]|=kind;
        inCut=true;gap=0;
        e[2]=Math.max(e[2],axial);
        if(xy>.0005)e[3]=Math.max(e[3],Math.min(diameter,(high-low+1)*pitch));
      }else if(i>0){
        // Avoid counting gaps between adjacent grid samples as repeated entries.
        gap+=length/steps;
        if(gap>=pitch*2)inCut=false;
      }
      b[0]+=volume;
      // Anchor to the largest contributing stamp within the travel interval.
      if(volume>b[4]){b[1]=u;b[2]=v;b[3]=w;b[4]=volume}
      total+=volume;
    }
    distance+=length;
  }
  if(!bins.length)throw Error('Missing motion');
  results.push({distance,total,bins:bins.map((b,i)=>{
    const [motion,entry,depth,width,travel]=engagement[i];
    return [...b.slice(0,4).map(n=>+n.toFixed(6)),motion,entry,+depth.toFixed(5),+width.toFixed(5),travel];
  })});
  if(op+1<ops)writeFileSync('height'+op,top);
}
process.stdout.write(JSON.stringify(results));
