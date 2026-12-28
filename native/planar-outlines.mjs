import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access,stat} from 'node:fs/promises';
import {isAbsolute,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';

const run=promisify(execFile);
export const outlineSchema=z.object({
  source_path:z.string().min(1).max(1024),
  path:z.string().min(1).max(1024),
  plane_z_mm:z.number().finite().optional(),
  world_plane_z_mm:z.number().finite().optional(),
  source_face_indices:z.array(z.number().int().positive()).min(1).max(100).optional(),
  world_matrix_column_major:z.array(z.number().finite()).length(16)
}).strict().refine(v=>(v.plane_z_mm!==undefined)!==(v.world_plane_z_mm!==undefined),{message:'Choose exactly one source plane_z_mm or world_plane_z_mm'});

export async function extractPlanarBoundaries(request){
  const args=outlineSchema.parse(request);
  validateOutlineTransform(args.world_matrix_column_major,args.world_plane_z_mm!==undefined);
  if(!isAbsolute(args.source_path)||!['.step','.stp'].includes(extname(args.source_path).toLowerCase()))throw new Error('source_path must be an absolute STEP file path');
  if(!isAbsolute(args.path)||extname(args.path).toLowerCase()!=='.dxf')throw new Error('path must be a new absolute .dxf path');
  if(!(await stat(args.source_path)).isFile())throw new Error('Source STEP file is missing');
  try{await access(args.path);throw new Error('Refusing to overwrite an existing DXF');}catch(e){if(e.code!=='ENOENT')throw e;}
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw new Error('MAKERA_PYTHON must be an absolute Python executable path');
  try{await access(python);}catch{throw new Error('Install requirements-models.txt in .venv or set MAKERA_PYTHON to a Python with build123d installed');}
  const script=fileURLToPath(new URL('../scripts/extract-planar-boundaries.py',import.meta.url));
  try{
    const result=await run(python,[script,JSON.stringify(args)],{timeout:120000,maxBuffer:2*1024*1024,windowsHide:true});
    return JSON.parse(result.stdout);
  }catch(e){throw new Error(`Planar outline extraction failed: ${(e.stderr||e.message).trim().slice(-3000)}`);}
}

export function validateOutlineTransform(m,worldPlane=false){
  if(!Array.isArray(m)||m.length!==16||!m.every(Number.isFinite))throw new Error('Expected a finite 4x4 world matrix');
  const close=(a,b)=>Math.abs(a-b)<1e-5;
  if(![m[3],m[7],m[11]].every(v=>close(v,0))||!close(m[15],1))throw new Error('Expected an affine world matrix');
  const axes=[m.slice(0,3),m.slice(4,7),m.slice(8,11)],dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
  const scale2=dot(axes[0],axes[0]),scaledClose=(a,b)=>Math.abs(a-b)<Math.max(scale2,1e-12)*1e-5;
  if(scale2<1e-12||axes.some(a=>!scaledClose(dot(a,a),scale2))||!scaledClose(dot(axes[0],axes[1]),0)||!scaledClose(dot(axes[0],axes[2]),0)||!scaledClose(dot(axes[1],axes[2]),0))throw new Error('Only rigid or uniformly scaled transforms are supported; no shear or nonuniform scale');
  const [a,b,c]=axes,det=a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+a[2]*(b[0]*c[1]-b[1]*c[0]);
  if(det<=0)throw new Error('Reflected transforms are not supported');
  if(!worldPlane&&![m[2],m[6],m[8],m[9]].every(v=>close(v,0)))throw new Error('Source-Z plane must remain horizontal; use world_plane_z_mm for a reoriented model');
}
