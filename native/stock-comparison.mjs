import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';

const run=promisify(execFile);
const snapshot=z.string().max(1024).refine(path=>isAbsolute(path)&&extname(path).toLowerCase()==='.json','Expected absolute stock manifest path');
export const stockComparisonSchema=z.object({before_path:snapshot,after_path:snapshot,motion_id:z.string().min(1).max(128).optional(),model_id:z.number().int().positive().optional()}).strict();

export async function compareStock(request,samples=null){
  const {before_path,after_path}=stockComparisonSchema.parse(request);
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw Error('MAKERA_PYTHON must be absolute');
  const script=fileURLToPath(new URL('../scripts/compare-simulation-stock.py',import.meta.url));
  const folder=samples?await mkdtemp(join(tmpdir(),'stock-motion-')):null;
  const file=folder?join(folder,'samples.json'):null;
  try{
    if(file)await writeFile(file,JSON.stringify(samples),{flag:'wx'});
    const {stdout}=await run(python,[script,before_path,after_path,...(file?[file]:[])],{timeout:180000,windowsHide:true});
    return JSON.parse(stdout);
  }catch(error){throw Error(`Stock comparison failed: ${(error.stderr||error.message).trim().slice(-1600)}`);}
  finally{if(file){await unlink(file).catch(()=>{});await rmdir(folder).catch(()=>{});}}
}
