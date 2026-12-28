import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,extname,isAbsolute} from 'node:path';
import {z} from 'zod';

const coordinate=z.number().finite().min(-1e6).max(1e6);
const point=z.array(coordinate).length(2).describe('XY in millimetres as two numbers, for example [-30,18]. Do not quote coordinates.');
export const boundarySchema=z.object({
  path:z.string().min(1).max(1024),
  shape:z.discriminatedUnion('kind',[
    z.object({kind:z.literal('rectangle'),min:point,max:point}).strict(),
    z.object({kind:z.literal('circle'),center:point,radius:z.number().finite().positive().max(1e6)}).strict(),
    z.object({kind:z.literal('polygon'),points:z.array(point).min(3).max(256)}).strict()
  ])
}).strict();

export async function createMachiningBoundary(request){
  const {path}=boundarySchema.parse(request);
  if(!isAbsolute(path)||extname(path).toLowerCase()!=='.dxf')throw new Error('Expected a new absolute .dxf output path');
  const boundary=renderBoundary(request);
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,boundary.dxf,{flag:'wx'});
  return {path,shape:request.shape,units:'mm',coordinate_system:'DXF XY at Z=0; import_file interprets XY in the active machining setup',bounds_xy:boundary.bounds,
    imported:false,next:'Import once on the intended setup, then compare list_objects native-world bounds with the target. Bottom maps DXF/setup X to negative native-world X; convert native-world bounds before authoring the DXF.',
    limitation:'Closed XY boundary for tool centres; not remaining-stock awareness, cutter-envelope containment or a depth clamp.'};
}

export function renderBoundary(request){
  const {shape}=boundarySchema.parse(request);
  let entity,bounds;
  if(shape.kind==='circle'){
    const [x,y]=shape.center,r=shape.radius;
    bounds={min:[x-r,y-r],max:[x+r,y+r]};
    entity=[0,'CIRCLE',8,'MCP_BOUNDARY',10,x,20,y,30,0,40,r];
  }else{
    const points=shape.kind==='rectangle'?rectanglePoints(shape):shape.points;
    validatePolygon(points);
    bounds={min:[Math.min(...points.map(p=>p[0])),Math.min(...points.map(p=>p[1]))],max:[Math.max(...points.map(p=>p[0])),Math.max(...points.map(p=>p[1]))]};
    entity=[0,'LWPOLYLINE',8,'MCP_BOUNDARY',90,points.length,70,1,...points.flatMap(([x,y])=>[10,x,20,y])];
  }
  if([...bounds.min,...bounds.max].some(v=>Math.abs(v)>1e6))throw new Error('Boundary extent exceeds coordinate limits');
  const dxf=[0,'SECTION',2,'HEADER',9,'$ACADVER',1,'AC1015',9,'$INSUNITS',70,4,0,'ENDSEC',0,'SECTION',2,'ENTITIES',...entity,0,'ENDSEC',0,'EOF'].join('\n')+'\n';
  return {dxf,bounds};
}

function rectanglePoints({min:[x0,y0],max:[x1,y1]}){
  if(x1<=x0||y1<=y0)throw new Error('Rectangle max must exceed min in both axes');
  return [[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
}

function validatePolygon(points){
  if(new Set(points.map(p=>p.join(','))).size!==points.length)throw new Error('Use distinct polygon vertices; closure is automatic');
  const n=points.length;
  const area=points.reduce((sum,p,i)=>{const q=points[(i+1)%n];return sum+p[0]*q[1]-q[0]*p[1];},0);
  if(Math.abs(area)<1e-8)throw new Error('Polygon must enclose nonzero area');
  for(let i=0;i<n;i++){
    if(Math.abs(cross(points[(i+n-1)%n],points[i],points[(i+1)%n]))<1e-10)throw new Error('Remove collinear polygon vertices');
    for(let j=i+1;j<n;j++){
      if(j===i+1||i===0&&j===n-1)continue;
      if(intersects(points[i],points[(i+1)%n],points[j],points[(j+1)%n]))throw new Error('Polygon edges must not intersect or touch');
    }
  }
}

function cross(a,b,c){return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);}

function intersects(a,b,c,d){
  if(Math.max(a[0],b[0])<Math.min(c[0],d[0])||Math.max(c[0],d[0])<Math.min(a[0],b[0])||Math.max(a[1],b[1])<Math.min(c[1],d[1])||Math.max(c[1],d[1])<Math.min(a[1],b[1]))return false;
  return cross(a,b,c)*cross(a,b,d)<=0&&cross(c,d,a)*cross(c,d,b)<=0;
}
