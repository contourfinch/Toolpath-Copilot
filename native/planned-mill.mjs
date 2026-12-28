import {randomUUID} from 'node:crypto';
import {z} from 'zod';

export const plannedMillSchema=z.object({
  name:z.string().min(1).max(80),cutter_type:z.enum(['flat_end','ball_nose']),diameter_mm:z.number().finite().positive(),
  fluteLength:z.number().finite().positive(),shoulderLength:z.number().finite().positive(),
  stickoutLength:z.number().finite().positive(),handleDiameter:z.number().finite().positive(),
  toolNumber:z.number().int().min(1).max(999)
}).strict();

export function preparePlannedMill(request,tool){
  const spec=plannedMillSchema.parse(request.planned_mill);
  const type=spec.cutter_type==='ball_nose'?0:1;
  if(!['contour','pocket','relief3d','pocket3d','surface_finish'].includes(request.kind)||!request.tool_id||tool?.toolType!==type||
      request.tool_from_path_id||request.profile||request.planned_drill){
    throw new Error('Planned mill requires supported 2D/3D milling and an explicit matching catalog mill/material profile');
  }
  if(request.kind==='surface_finish'&&type!==0)throw new Error('Surface finishing requires a planned ball-nose cutter');
  const depth=request.parameters;
  const reach=depth?.endDepth-(depth?.startDepth??0);
  if(!Number.isFinite(reach)||reach<=0||reach>spec.fluteLength||
      spec.fluteLength<(type===0?spec.diameter_mm/2:0)||spec.shoulderLength<spec.fluteLength||
      spec.stickoutLength<spec.shoulderLength||spec.handleDiameter<spec.diameter_mm){
    throw new Error('Planned mill requires consistent cutter/reach dimensions and a positive cutting interval within flute reach');
  }
  return {...tool,id:`planned-${randomUUID()}`,toolName:`PLANNED - ${spec.name}`,
    diameter:spec.diameter_mm,tipDiameter:type===0?0:spec.diameter_mm,cornerRadius:type===0?spec.diameter_mm/2:0,
    angle:0,halfAngle:0,fluteLength:spec.fluteLength,shoulderLength:spec.shoulderLength,
    stickoutLength:spec.stickoutLength,handleDiameter:spec.handleDiameter,toolNumber:spec.toolNumber};
}
