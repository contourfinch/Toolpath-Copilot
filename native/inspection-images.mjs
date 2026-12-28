import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {dirname,extname,isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {inspectionLayout} from './inspection-regions.mjs';

const run=promisify(execFile);

export async function inspectRegion(api,request){
  if(!isAbsolute(request.path)||extname(request.path).toLowerCase()!=='.png')throw new Error('Expected a new absolute PNG path');
  try{await access(request.path);throw new Error('Refusing to overwrite an inspection image');}catch(e){if(e.code!=='ENOENT')throw e;}
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw new Error('MAKERA_PYTHON must be an absolute executable path');
  await run(python,['-c','import PIL'],{windowsHide:true,timeout:10000});
  await mkdir(dirname(request.path),{recursive:true});
  const temporary=await mkdtemp(join(tmpdir(),'makera-inspection-'));
  try{
    const raw=join(temporary,'view.png');
    const snapshot=await api.inspectionview({...request,path:raw});
    const scale=Math.min(1,1200/Math.max(snapshot.capture.width,snapshot.capture.height));
    snapshot.frame.viewport={width:Math.round(snapshot.capture.width*scale),height:Math.round(snapshot.capture.height*scale)};
    const {layout,visibility}=inspectionLayout(snapshot,request);
    const data={input:raw,output:request.path,width:snapshot.capture.width,height:snapshot.capture.height,output_size:[snapshot.frame.viewport.width,snapshot.frame.viewport.height],labels:layout.labels};
    await writeFile(join(temporary,'labels.json'),JSON.stringify(data));
    await run(python,[fileURLToPath(new URL('../scripts/annotate-inspection.py',import.meta.url)),join(temporary,'labels.json')],{windowsHide:true,timeout:10000});
    return {path:request.path,object_id:request.object_id,setup:snapshot.frame.setup,camera:snapshot.frame.camera,
      visibility,labels:layout.labels.map(({text,face_id,color_hex})=>({text,face_id,color_hex})),camera_restored:true,visible_path_ids:snapshot.visible_path_ids,isolation_left_active:true};
  } finally {await rm(temporary,{recursive:true,force:true});}
}
