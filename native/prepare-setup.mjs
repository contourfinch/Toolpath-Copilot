import {access,realpath,stat} from 'node:fs/promises';
import {extname,isAbsolute,resolve} from 'node:path';
import {z} from 'zod';
import {backupAndResetProject,saveProjectBackup} from './project-backup.mjs';
import {createMachiningBoundary} from './machining-boundary.mjs';

const path=z.string().min(1).max(1024);
const dimension=z.number().positive().max(1000);
const shift=z.number().min(-10000).max(10000);
export const prepareSetupSchema=z.object({
  name:z.string().trim().min(1).max(100),
  stock:z.object({length:dimension,width:dimension,height:dimension}).strict(),
  source_step_path:path,reference_step_path:path.optional(),
  rotation:z.object({axis:z.enum(['x','y','z']),degrees:z.number().min(-360).max(360)}).strict().optional(),
  translation_mm:z.tuple([shift,shift,shift]).optional(),
  backup_path:path,placement_backup_path:path
}).strict();

export async function prepareSetup(active,request){
  const args=prepareSetupSchema.parse(request),api=active.script.exports;
  const source=await stepFile(args.source_step_path);
  const reference=args.reference_step_path?await stepFile(args.reference_step_path):null;
  if(reference===source)throw Error('Choose a distinct same-frame tabbed reference or omit it.');
  if(resolve(args.backup_path).toLowerCase()===resolve(args.placement_backup_path).toLowerCase())throw Error('Supply two distinct new backup paths');
  for(const name of [args.backup_path,args.placement_backup_path])await requireNewFile(name,'.mks');
  const backup=await backupAndResetProject(active,args.backup_path);
  try{
    check(await api.newproject({name:args.name,stock:args.stock,machining_mode:'three_axis'}));
    const model=await importOne(api,source);
    const helper=reference?await importOne(api,reference):null;
    const move={model_id:model.id,reference_id:helper?.id,translation:args.translation_mm,
      ...(args.rotation?{kind:'rotate',...args.rotation}:{kind:'move',delta_mm:[0,0,0]})};
    const planned=await api.preflightmodeltransform(move);
    const expected=helper?[model.id,helper.id]:[model.id];
    const state=planned.state;
    if(state.models.length!==expected.length||!state.models.every(m=>expected.includes(m.model_id)))throw Error('Unexpected assembly members');
    if(Object.entries(args.stock).some(([k,v])=>Math.abs(v-state.stock_mm[k])>0.001))throw Error('Stock readback mismatch');
    const before=await saveProjectBackup(active,args.placement_backup_path);
    const placed=check(await api.positionassembly({...move,backup_path:args.placement_backup_path,
      expected_coordinate:before.coordinate,expected_fingerprint:planned.fingerprint}));
    return {...backup,...placed,source:model,reference:helper,placement_backup_path:args.placement_backup_path,
      next:'Check placement, access and stock against intent. Use placement.models[].meshes[].mesh_id for camera/face work. Verify CAD view before CAM.'};
  }catch(error){throw Error('Setup interrupted. Inspect Studio before retrying. Original backup: '+(backup.backup_path??'empty startup')+'. '+error.message);}
}

function check(result){
  if(!result?.ok)throw Error(result?.error??'Native operation failed');
  return result;
}

async function stepFile(file){
  if(!isAbsolute(file)||!/^\.ste?p$/i.test(extname(file))||!(await stat(file)).isFile())throw Error('Expected absolute STEP file');
  return realpath(file);
}

async function importOne(api,path){
  const models=check(await api.importfile({path})).models;
  if(models.length!==1)throw Error('Expected one imported model per STEP file');
  return models[0];
}

export async function requireNewFile(file,extension){
  if(!isAbsolute(file)||extname(file).toLowerCase()!==extension)throw Error('Expected a new absolute '+extension+' filename');
  try{await access(file);throw Error('Refusing to overwrite '+file);}
  catch(error){if(error.code!=='ENOENT')throw error;}
}

export async function importBoundary(api,request){
  const {path,bounds_xy,coordinate_system,limitation}=await createMachiningBoundary(request);
  try{
    const {layers}=check(await api.importfile({path}));
    if(!layers.length)throw Error('No new drawing layer');
    const objects=[];
    for(const layer of layers)objects.push(...(await api.objects({layer_id:layer.id})).objects);
    if(!objects.length)throw Error('No new selectable objects');
    return {ok:true,path,imported:true,layers,objects,bounds_xy,coordinate_system,limitation,
      next:'Compare object bounds with the intended region. Bottom flips X between setup and native world.'};
  }catch(error){throw Error('DXF written. Check list_layers/list_objects before any retry. '+error.message);}
}
