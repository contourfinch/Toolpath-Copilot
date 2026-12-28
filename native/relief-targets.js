// Resolve public model-group aliases to actual tessellated STEP meshes before CAM.
function resolveReliefTargets(ids,models,objects,allowStl=false){
  const meshes=objects.filter(o=>(o.faces?.length&&!o.group)||(allowStl&&o.stl_mesh)),resolved=[];
  for(const id of ids){
    const direct=meshes.find(o=>o.id===id);
    const model=models.find(m=>m.group_ids.includes(id));
    const matches=direct?[direct]:model?meshes.filter(o=>o.model_id===model.id):[];
    if(!matches.length)throw new Error('Relief target must resolve to actual imported model meshes; group IDs alone are not CAM geometry');
    resolved.push(...matches.map(o=>o.id));
  }
  return [...new Set(resolved)];
}

function normalizeSavedReliefTargets(path){
  const models=readModels().models,objects=readModelObjects({bounds_only:true}).objects;
  const groups=new Set(models.flatMap(m=>m.group_ids)),meshes=new Set(objects.filter(o=>o.faces?.length).map(o=>o.id));
  const modelIds=path.selectedmeshes.filter(id=>groups.has(id)||meshes.has(id));
  if(!modelIds.length)throw new Error('Relief operation has no actual model target');
  const boundaries=path.selectedmeshes.filter(id=>!groups.has(id)&&!meshes.has(id));
  const vectors=new Set(readObjects().objects.filter(o=>o.flags&0x22).map(o=>o.id));
  if(boundaries.some(id=>!vectors.has(id)))throw new Error('Unknown Relief boundary or target ID; inspect the operation');
  return [...resolveReliefTargets(modelIds,models,objects,path.type===6),...boundaries];
}
