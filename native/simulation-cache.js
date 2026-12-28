// Opt-in fingerprints; ordinary Preview does not pay for these buffer reads.
let simulationCacheContext=null;

function clearSimulationCacheSeed(){
  if(readSimulationState().active)throw Error('Exit Preview before clearing a staged stock seed');
  if(simulationStock?.seed?.armed&&!simulationStock.seed.descriptor?.simulation_cache_prefix_hash)
    throw Error('External stock is already staged; use ordinary simulation. This cache version starts from a blank, not an external setup snapshot');
  if(simulationStock)simulationStock.seed=null;
  simulationCacheContext=null;return {ok:true};
}

function consumeSimulationCacheInputs(request){
  if(!simulationCacheContext)return null;
  const expected=simulationCacheContext.path_ids,ids=request.path_ids;
  if(!ids.length||ids.length>expected.length||ids.some((id,i)=>id!==expected[i]))
    throw Error('Cached simulation must start with the returned remaining operation IDs in order; prepare again for another plan');
  const inputs=readSimulationCacheInputs({...simulationCacheContext,path_ids:ids});
  simulationCacheContext=null;return inputs;
}

function readSimulationCacheInputs(request){
  const status=readStatus(),selection=resolveSimulationSelection(status,request.path_ids);
  if(status.project.machining_mode!=='three_axis'||status.project.stock_shape!=='rectangular'||![0,1].includes(activeSetupKey()))
    throw Error('Simulation cache currently supports rectangular Top/Bottom setups only');
  const outputs=readToolpathGeometries(selection.entries);
  if(outputs.some(output=>!output.generated_geometry_present))throw Error('Cache requires calculated, owned nonempty output');
  const paths=selection.entries.map(entry=>entry.path);
  const dependencies=path=>[...new Set([...(path.selectedmeshes??[]),...(path.lstModelMeshID??[]),
    ...Object.keys(path.stepmesh_face_selection_map??{}),...Object.values(path.gcodemeshuuidmap??{}).flat()])].sort();
  const wanted=new Set(paths.flatMap(dependencies)),meshes=hashSimulationCacheMeshes(wanted);
  const frame=nativeStockFrame(request.model_id);
  const result={base:{setup_key:activeSetupKey(),stock_shape:status.project.stock_shape,stock_mm:status.project.stock_mm,
    origin_mode:status.project.origin_mode,source_to_world_column_major:frame.source_to_world_column_major,
    world_stock_min_mm:frame.world_stock_min_mm,source_sha256:request.source_sha256},
    operations:paths.map(path=>({id:path.id,path,geometry:dependencies(path).map(id=>{
      if(!meshes.has(id))throw Error(`Cache cannot resolve geometry dependency: ${id}`);
      return {id,sha256:meshes.get(id)};
    })}))};
  return result;
}

function hashSimulationCacheMeshes(wanted){
  const scene=designScene(),head=scene.add(8).readPointer(),nodes=new Set(),seen=new Set(),found=new Map();
  visitNode(head.add(8).readPointer());return found;
  function visitNode(node){
    if(node.equals(head)||node.add(0x19).readU8())return;
    if(nodes.has(node.toString())||nodes.size>=20000)throw Error('Cache scene tree bound exceeded');
    nodes.add(node.toString());visitNode(node.readPointer());
    for(const mesh of readPointerVector(node.add(0x40)))visitMesh(mesh);
    visitNode(node.add(0x10).readPointer());
  }
  function visitMesh(mesh){
    const key=mesh.toString();if(seen.has(key))return;
    if(seen.size>=20000)throw Error('Cache mesh bound exceeded');seen.add(key);
    const id=readStringVectorElement(mesh.add(0x4b0));
    const children=readPointerVector(mesh.add(0x2b0));
    const col=mesh.readPointer().sub(8).readPointer();
    if(studio.base.add(col.add(12).readU32()).add(16).readCString()==='.?AVAxisNodeMesh@@')children.push(...readPointerVector(mesh.add(0x548)));
    if(wanted.has(id)){
      const checksum=new Checksum('sha256');
      if(!hashMesh(mesh,checksum,new Set()))throw Error('Cache dependency has no inspectable geometry');
      if(found.has(id))throw Error('Ambiguous cache mesh ID');found.set(id,checksum.getString());
    }
    for(const child of children)visitMesh(child);
  }
  function hashMesh(mesh,checksum,visited){
    if(visited.has(mesh.toString())||visited.size>=20000)throw Error('Cache dependency subtree is cyclic or oversized');visited.add(mesh.toString());
    checksum.update(mesh.add(0x70).readByteArray(64));
    let bytes=0;
    const geometry=mesh.add(0x18).readPointer();
    if(!geometry.isNull()){
      const offsets=mesh.add(0x260).readU32()&0x400?[8,0x38,0xf8,0x160]:[8];
      for(const offset of offsets){
        const vector=geometry.add(offset).readPointer();
        const length=vector.isNull()?0:vector.add(8).readPointer().sub(vector.readPointer()).toInt32();
        if(length<0||length>120000000||length%4)throw Error('Unsupported cache geometry buffer');
        bytes+=length;
        checksum.update(JSON.stringify([offset,length]));
        for(let start=0;start<length;start+=1024*1024)
          checksum.update(vector.readPointer().add(start).readByteArray(Math.min(1024*1024,length-start)));
      }
    }
    const children=readPointerVector(mesh.add(0x2b0));
    const col=mesh.readPointer().sub(8).readPointer();
    if(studio.base.add(col.add(12).readU32()).add(16).readCString()==='.?AVAxisNodeMesh@@')children.push(...readPointerVector(mesh.add(0x548)));
    checksum.update(JSON.stringify({geometry:!geometry.isNull(),children:children.length}));
    for(const child of children)bytes+=hashMesh(child,checksum,visited);
    return bytes;
  }
}
