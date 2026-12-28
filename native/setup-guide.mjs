import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access,stat,readFile} from 'node:fs/promises';
import {isAbsolute,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';

const run=promisify(execFile);
export const setupGuideSchema=z.object({
  plan_path:z.string().min(1).max(1024),
  path:z.string().min(1).max(1024),
  sequence_path:z.string().min(1).max(1024).optional()
}).strict();

export async function buildSetupGuide(request){
  const args=setupGuideSchema.parse(request);
  for(const key of ['plan_path','sequence_path']){
    if(args[key]===undefined)continue;
    if(!isAbsolute(args[key])||extname(args[key]).toLowerCase()!=='.json')throw new Error(`${key} must be an absolute JSON file path`);
    if(!(await stat(args[key])).isFile())throw new Error(`${key} must be a file`);
  }
  if(!isAbsolute(args.path)||extname(args.path).toLowerCase()!=='.html')throw new Error('path must be a new absolute .html path');
  try{await access(args.path);throw new Error('Refusing to overwrite an existing guide');}catch(e){if(e.code!=='ENOENT')throw e;}
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw new Error('MAKERA_PYTHON must be an absolute Python executable path');
  const script=fileURLToPath(new URL('../scripts/build-setup-guide.py',import.meta.url));
  const command=[script,args.plan_path,'--output',args.path,'--exclusive'];
  if(args.sequence_path)command.push('--sequence',args.sequence_path);
  const plan=JSON.parse(await readFile(args.plan_path,'utf8'));
  if('access_stock' in plan)throw Error('access_stock is retired from MCP guides; export completed simulation stock and use native_stock. See references/native-stock.md');
  const timeout=plan.native_stock?600000:180000;
  try{await run(python,command,{timeout,maxBuffer:1024*1024,windowsHide:true});}
  catch(e){throw new Error(`Setup guide failed: ${(e.stderr||e.message).trim().slice(-2000)}`);}
  const pcb_presentation=plan.pcb_stock?{kind:'illustrated_material_states',stage_count:plan.steps.length,
    scope:'Declared copper/mask/hole/tab stages; not native simulation or physical retention approval.'}:undefined;
  const native_stock=plan.native_stock?{kind:'captured_native_simulation',setup_count:plan.native_stock.results.length,
    scope:'Completed native snapshots with verified seed lineage; display mesh is resampled. Reorientation adjustments are recorded in snapshots.'}:undefined;
  const stock_accuracy=plan.stock_accuracy?{kind:'embedded_stock_to_model_comparison',fragment:'#accuracy'}:undefined;
  return {ok:true,path:args.path,bytes:(await stat(args.path)).size,studio_attached:false,...(pcb_presentation?{pcb_presentation}:{}),...(native_stock?{native_stock}:{}),...(stock_accuracy?{stock_accuracy}:{}),
    limits:[native_stock?'Native stock evidence does not certify physical workholding or machining quality.':'Nominal stock checks are not native toolpath simulation or physical fixture approval.']};
}
