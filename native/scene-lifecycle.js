// Mirror pinned Scene::clear(false) child-vector clearing, only on unregistered roots.
function inspectStaleScene() {
  const entries=readCoordinateEntries(),live=new Set(entries.map(e=>readStringVectorElement(e.pointer.add(0x38))));
  const protectedIds=new Set(readModels().models.flatMap(model=>model.group_ids));
  for(const entry of entries){
    for(const image of readList(entry.pointer.add(0x18)))for(const id of readStringVector(image.add(0x28)))protectedIds.add(id);
  }
  for(const setup of readSetups().setups)for(const path of setup.paths){
    for(const id of [...(path.selectedmeshes??[]),...Object.values(path.gcodemeshuuidmap??{}).flat(),...(path.supportmeshesuuid??[])])protectedIds.add(id);
  }
  const allRoots=readSceneCoordinateRoots();
  const roots=allRoots.filter(root=>!live.has(root.id));
  const candidates=roots.map(root=>{
    const ids=sceneSubtreeIds(root.mesh),references=ids.filter(id=>protectedIds.has(id));
    return {id:root.id,name:root.name,descendant_count:ids.length-1,referenced_ids:references,can_clear:references.length===0};
  });
  return {live_coordinate_ids:[...live],cleanup_needed:candidates.some(root=>root.descendant_count>0),stale_descendant_count:candidates.reduce((sum,root)=>sum+root.descendant_count,0),candidates};
}

function designScene() {
  const scene=native.sceneManager(ptr(0)).readPointer().add(0x100).readPointer().add(0x158).readPointer();
  const col=scene.readPointer().sub(8).readPointer();
  if(studio.base.add(col.add(12).readU32()).add(16).readCString()!=='.?AVScene@@')throw new Error('Unsupported design scene');
  return scene;
}

function readSceneCoordinateRoots() {
  const scene=designScene(),head=scene.add(8).readPointer(),roots=[],seen=new Set();
  visit(head.add(8).readPointer());
  return roots;
  function visit(node){
    if(node.equals(head)||node.add(0x19).readU8())return;
    if(seen.has(node.toString())||seen.size>=20000)throw new Error('Invalid scene tree');
    seen.add(node.toString());visit(node.readPointer());
    for(const mesh of readPointerVector(node.add(0x40))){
      const col=mesh.readPointer().sub(8).readPointer();
      if(studio.base.add(col.add(12).readU32()).add(16).readCString()!=='.?AVAxisNodeMesh@@')continue;
      const name=readStringVectorElement(mesh.add(0x100));
      if(/^Coordinate\d+$/.test(name))roots.push({id:readStringVectorElement(mesh.add(0x4b0)),key:readStringVectorElement(node.add(0x20)),name,mesh});
    }
    visit(node.add(0x10).readPointer());
  }
}

function sceneSubtreeIds(root) {
  const ids=[],seen=new Set();visit(root);return ids;
  function visit(mesh){
    if(seen.has(mesh.toString()))return;
    if(seen.size>=20000)throw new Error('Scene subtree exceeds bound');
    seen.add(mesh.toString());ids.push(readStringVectorElement(mesh.add(0x4b0)));
    for(const child of readPointerVector(mesh.add(0x2b0)))visit(child);
    const col=mesh.readPointer().sub(8).readPointer();
    if(studio.base.add(col.add(12).readU32()).add(16).readCString()==='.?AVAxisNodeMesh@@')for(const child of readPointerVector(mesh.add(0x548)))visit(child);
  }
}

function cleanupStaleScene(request) {
  const before=checkPathMutationBackup(request),plan=inspectStaleScene();
  if(plan.candidates.some(root=>!root.can_clear))throw new Error('An old scene coordinate is referenced by this project; cleanup cancelled');
  preparePathMutation();
  const fingerprint=()=>JSON.stringify(readSceneCoordinateRoots().filter(root=>plan.live_coordinate_ids.includes(root.id)).map(root=>({id:root.id,ids:sceneSubtreeIds(root.mesh).sort()})));
  const liveBefore=fingerprint();
  clearRetiredCoordinateChildren(plan);
  const after=inspectStaleScene();
  if(after.candidates.some(root=>root.descendant_count))throw new Error('Old scene contents remain; inspect before retrying');
  if(fingerprint()!==liveBefore)throw new Error('Registered scene contents changed; inspect the preserved backup');
  if(readStatus().coordinate!==before.coordinate)throw new Error('Machining side changed unexpectedly during cleanup');
  native.markDirty(native.manager(),Memory.alloc(1).writeU8(1));
  return {ok:true,cleared_coordinate_ids:plan.candidates.filter(root=>root.descendant_count).map(root=>root.id),remaining_stale_descendants:0,saved:false};
}

function clearRetiredCoordinateChildren(plan) {
  if(plan.candidates.some(root=>!root.can_clear))throw new Error('Scene cleanup contains protected references');
  const ids=new Set(plan.candidates.filter(root=>root.descendant_count).map(root=>root.id));
  const vectors=[];
  for(const root of readSceneCoordinateRoots()){
    if(!ids.has(root.id))continue;
    // Native clear uses these same two raw-pointer vectors; do not erase map roots
    // or free meshes that renderer caches may still own.
    for(const offset of [0x2b0,0x548]){
      readPointerVector(root.mesh.add(offset));
      vectors.push(root.mesh.add(offset));
    }
  }
  for(const vector of vectors)vector.add(8).writePointer(vector.readPointer());
}

function clearRetiredSceneAfterReset() {
  if(readStatus().coordinate!=='0x0')throw new Error('Project-reset cleanup requires an empty document');
  clearRetiredCoordinateChildren(inspectStaleScene());
}
