import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access,stat,readFile} from 'node:fs/promises';
import {isAbsolute,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';

const run=promisify(execFile);
export const planningSchema=z.object({request_path:z.string().min(1).max(1024),output_directory:z.string().min(1).max(1024)}).strict();

export async function runPlanning(action,request){
  if(!['analyze_setup','propose_retention'].includes(action))throw Error('Unknown planning action');
  const args=planningSchema.parse(request);
  if(!isAbsolute(args.request_path)||extname(args.request_path).toLowerCase()!=='.json'||!(await stat(args.request_path)).isFile())throw Error('request_path must be an absolute JSON file');
  if(!isAbsolute(args.output_directory))throw Error('output_directory must be absolute');
  try{await access(args.output_directory);throw Error('Refusing to overwrite an existing planning directory');}catch(e){if(e.code!=='ENOENT')throw e;}
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw Error('MAKERA_PYTHON must be absolute');
  try{await run(python,[fileURLToPath(new URL('../scripts/plan-machining.py',import.meta.url)),action,'--request',args.request_path,'--output-directory',args.output_directory],{timeout:600000,maxBuffer:1024*1024,windowsHide:true});}
  catch(e){throw Error(`Planning failed: ${(e.stderr||e.message).trim().slice(-2000)}`);}
  const report_path=join(args.output_directory,action==='analyze_setup'?'analysis.json':'retention.json');
  const result=JSON.parse(await readFile(report_path,'utf8'));delete result.alternatives;
  return {ok:true,studio_attached:false,report_path,...result};
}
