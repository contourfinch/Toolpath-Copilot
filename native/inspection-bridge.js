// Shared bounded STEP tessellation snapshot for agent images and the human debug CLI.
function readInspectionFrame(size) {
  const {camera,renderer}=getInspectionCamera();
  return {camera:readViewportCamera(camera),viewport:size??{width:renderer.add(0x80).readS32(),height:renderer.add(0x84).readS32()},
    visible_model_ids:readModels().models.filter(m=>m.visible).map(m=>m.id),setup:activeSetupKey()===1?'bottom':'top'};
}

function captureInspectionRegion(request) {
  if(readSimulationState().active)throw new Error('Exit Preview before CAD face inspection; use capture_viewport for simulated stock');
  const before=getCameraState().camera;
  try {
    isolateToolpaths({visible_path_ids:request.path_ids??[]});
    if(request.azimuth_deg!==undefined)orbitCamera(request);
    else setCameraView({...request,preset:request.preset??'isometric'});
    const capture=captureViewport({path:request.path});
    const scene=readInspectionScene();
    scene.frame=readInspectionFrame({width:capture.width,height:capture.height});
    return {...scene,capture,visible_path_ids:request.path_ids??[]};
  } finally {restoreCameraState({camera:before});}
}

function readInspectionScene(request = {}) {
  const status = readStatus(), metadata = readModelObjects().objects;
  const meshes = inspectionMeshes(metadata).map(({mesh, info}) => {
    const geometry = mesh.add(0x18).readPointer();
    const positions = readGeometryFloats(geometry, 8), ids = readGeometryFloats(geometry, 0xf8);
    // Verified on the pinned build: indexed triangles, NOT consecutive position triples.
    const vector = geometry.add(0x160).readPointer(), begin = vector.readPointer(), end = vector.add(8).readPointer();
    const count = end.sub(begin).toInt32() / 4;
    if (!Number.isInteger(count) || count < 3 || count > 3000000 || count % 3 || positions.length !== ids.length * 3)
      throw new Error('Unsupported debug triangle buffers');
    const indices = Array.from({length:count}, (_, i) => begin.add(i*4).readU32());
    for (let i=0; i<count; i+=3) {
      const [a,b,c] = indices.slice(i,i+3);
      if ([a,b,c].some(v => v>=ids.length) || !Number.isInteger(ids[a]) || ids[a]<=0 || ids[a]!==ids[b] || ids[a]!==ids[c])
        throw new Error('Triangle indices do not map to one native face');
    }
    return {...info, positions, indices, vertex_face_ids:ids};
  });
  if (!meshes.length) throw new Error('No imported STEP face meshes to inspect');
  return {project:status.project, meshes, frame:readInspectionFrame(), ...(request.include_inventory?{inventory:readFeatureInventory()}:{}),
    basis:'Software ray picking against Studio indexed STEP tessellation; not native hover or exact BRep picking'};
}

function inspectionMeshes(metadata) {
  const byId = new Map(metadata.filter(o => o.faces?.length).map(o => [o.id,o]));
  const scene = designScene(), head = scene.add(8).readPointer(), nodes = new Set(), meshes = new Set(), found = [];
  visitNode(head.add(8).readPointer());
  return found;
  function visitNode(node) {
    if (node.equals(head) || node.add(0x19).readU8()) return;
    if (nodes.has(node.toString()) || nodes.size >= 20000) throw new Error('Invalid debug scene tree');
    nodes.add(node.toString()); visitNode(node.readPointer());
    for (const mesh of readPointerVector(node.add(0x40))) visitMesh(mesh);
    visitNode(node.add(0x10).readPointer());
  }
  function visitMesh(mesh) {
    if (meshes.has(mesh.toString())) return;
    if (meshes.size >= 20000) throw new Error('Debug scene mesh bound exceeded');
    meshes.add(mesh.toString());
    const id = readStringVectorElement(mesh.add(0x4b0));
    if (byId.has(id)) found.push({mesh,info:byId.get(id)});
    for (const child of readPointerVector(mesh.add(0x2b0))) visitMesh(child);
    const col = mesh.readPointer().sub(8).readPointer();
    if (studio.base.add(col.add(12).readU32()).add(16).readCString() === '.?AVAxisNodeMesh@@')
      for (const child of readPointerVector(mesh.add(0x548))) visitMesh(child);
  }
}
