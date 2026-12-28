import {randomUUID} from 'node:crypto';
import {z} from 'zod';

export const plannedDrillSchema=z.object({
  name:z.string().min(1).max(80),diameter_mm:z.number().finite().positive().optional(),
  fluteLength:z.number().finite().positive(),shoulderLength:z.number().finite().positive(),
  stickoutLength:z.number().finite().positive(),handleDiameter:z.number().finite().positive(),
  pointAngle:z.number().finite().gt(0).lt(180),toolNumber:z.number().int().min(1).max(999)
}).strict();

export function preparePlannedDrill(request,tool){
  const spec=plannedDrillSchema.parse(request.planned_drill);
  if(!['drill','drill3d'].includes(request.kind)||!request.tool_id||tool?.toolType!==5||
      request.tool_from_path_id||request.profile){
    throw new Error('Planned drill requires drill/drill3d and an explicit catalog drill/material profile');
  }
  if(spec.shoulderLength<spec.fluteLength||spec.stickoutLength<spec.shoulderLength){
    throw new Error('Planned drill reach dimensions are inconsistent');
  }
  if(!(tool.diameter>0)||!Number.isFinite(tool.diameter))throw new Error('Catalog drill prototype requires a known diameter');
  if(request.kind==='drill')checkVectorDrillReach(request,spec.fluteLength);
  const diameter=spec.diameter_mm??tool.diameter;
  const tipDiameter=Number.isFinite(tool.tipDiameter)
    ? (tool.tipDiameter===tool.diameter?diameter:tool.tipDiameter*diameter/tool.diameter)
    : tool.tipDiameter;
  return {...tool,id:`planned-${randomUUID()}`,toolName:`PLANNED - ${spec.name}`,
    diameter,tipDiameter,fluteLength:spec.fluteLength,
    shoulderLength:spec.shoulderLength,stickoutLength:spec.stickoutLength,
    handleDiameter:spec.handleDiameter,angle:spec.pointAngle,toolNumber:spec.toolNumber};
}

function checkVectorDrillReach(request,fluteLength){
  const depth=request.parameters;
  const reach=depth?.endDepth-(depth?.startDepth??0)+Math.max(0,request.settings?.offset??0);
  if(!Number.isFinite(reach)||reach<=0||reach>fluteLength+1e-6){
    throw new Error('Planned vector drill requires sufficient flute for the declared entry-to-tip interval');
  }
}
