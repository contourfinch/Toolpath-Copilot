import {execFile} from 'node:child_process';
import {mkdir,readFile,rm,rmdir,stat,writeFile} from 'node:fs/promises';
import {dirname,extname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {z} from 'zod';

const run=promisify(execFile);
const vector=z.tuple([z.number().finite(),z.number().finite(),z.number().finite()]);
const bounds=z.object({min:vector,max:vector}).strict();
const plane=z.object({origin_mm:vector,normal:vector}).strict();
const uvBounds=z.tuple([z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite()]);
const path=z.string().min(1).max(1024);
const pitch=z.number().finite().min(.001).max(100);
const common={snapshot_path:path,source_step_path:path,output_directory:path,pitch_mm:pitch.optional()};
const named={label:z.string().min(1).max(100)};
const planarQuery=z.object({...named,source_face_indices:z.array(z.number().int().positive()).min(1).max(100).optional(),
  plane:plane.optional(),u_direction:vector.optional(),uv_bounds_mm:uvBounds.optional(),
  edge_margin_mm:z.number().finite().nonnegative().max(100).default(0),
  search_outward_mm:z.number().finite().positive().max(100).default(1),
  search_inward_mm:z.number().finite().positive().max(100).default(1),
  depth_step_mm:pitch.optional(),reporting_distance_mm:z.number().finite().nonnegative().max(100).default(.1)
}).strict();
export const planarStockSchema=z.object({...common,faces:z.array(planarQuery).min(1).max(8)}).strict();
export const stockConnectionSchema=z.object({...common,connections:z.array(z.object({...named,
  roi_bounds_mm:bounds,root_bounds_mm:bounds,waste_bounds_mm:bounds,
  allowed_boxes_mm:z.array(bounds).min(1).max(32).optional(),
  exclude_boxes_mm:z.array(bounds).min(1).max(32).optional(),
  slice_axis:z.enum(['x','y','z']).optional(),slice_position_mm:z.number().finite().optional()
}).strict()).min(1).max(8)}).strict();
export const stockSectionsSchema=z.object({...common,sections:z.array(z.object({...named,plane,
  u_direction:vector.optional(),uv_bounds_mm:uvBounds
}).strict()).min(1).max(8),deflection_mm:z.number().finite().positive().max(1).default(.015)}).strict();

export const passageFields={
  output_directory:path,passages:z.array(z.object({...named,axis:z.enum(['x','y','z']),
    center_mm:z.tuple([z.number(),z.number()]),diameter_mm:z.number().positive(),
    interval_mm:z.tuple([z.number(),z.number()]).refine(([lo,hi])=>lo<hi,'Use increasing axial endpoints')
  }).strict()).min(1).max(8)
};
export const passageSchema=z.object({snapshot_path:path,source_step_path:path,...passageFields}).strict();
export const inspectPassages=request=>runInspection('passages',passageSchema.parse(request));
export const inspectPlanarStock=request=>runInspection('planar',planarStockSchema.parse(request));
export const inspectStockConnection=request=>runInspection('connection',stockConnectionSchema.parse(request));
export const inspectStockSections=request=>runInspection('sections',stockSectionsSchema.parse(request));

async function runInspection(kind,args){
  await validatePaths(args);
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  if(!isAbsolute(python))throw Error('MAKERA_PYTHON must be absolute');
  const directory=resolve(args.output_directory);
  await mkdir(dirname(directory),{recursive:true});
  try{await mkdir(directory);}catch(error){if(error.code==='EEXIST')throw Error('Refusing to overwrite an existing output_directory');throw error;}
  const requestFile=join(directory,'request.tmp.json');
  try{
    await writeFile(requestFile,JSON.stringify({kind,request:args}),{flag:'wx'});
    const script=fileURLToPath(new URL('../scripts/inspect-native-stock.py',import.meta.url));
    await run(python,[script,requestFile],{timeout:300000,windowsHide:true,maxBuffer:1024*1024});
    const report=JSON.parse(await readFile(join(directory,'report.json'),'utf8'));
    await rm(requestFile);
    return {ok:true,studio_attached:false,report_file:join(directory,'report.json'),
      kind,provenance:report.provenance,measurements:report.queries,
      figures:report.queries.map(q=>join(directory,q.figure.path)),
      sample_files:report.queries.map(q=>join(directory,q.samples.path)),limitations:report.limitations};
  }catch(error){
    // This call reserved the directory; remove only its fixed artifact names.
    const files=['request.tmp.json','report.json'];
    for(let i=1;i<=8;i++)files.push(`${String(i).padStart(2,'0')}.png`,`${String(i).padStart(2,'0')}.samples.npz`);
    for(const name of files)await rm(join(directory,name),{force:true});
    await rmdir(directory).catch(e=>{if(e.code!=='ENOTEMPTY')throw e;});
    throw Error('Stock inspection failed: '+String(error.stderr||error.message).trim().slice(-2400));
  }
}

async function validatePaths(args){
  for(const [key,extensions] of [['snapshot_path',['.json']],['source_step_path',['.step','.stp']]]){
    if(!isAbsolute(args[key])||!extensions.includes(extname(args[key]).toLowerCase())||!(await stat(args[key])).isFile())
      throw Error(key+' must be an absolute '+extensions.join(' or ')+' file path');
  }
  if(!isAbsolute(args.output_directory))throw Error('output_directory must be absolute');
}
