// Appended to bridge.js. Geometry attribute layout is verified on the pinned build.
function readModelObjects(request = {}) {
  const models = readModels().models;
  if (request.model_id !== undefined && !models.some(model => model.id === request.model_id)) throw new Error('Unknown model ID');
  if(!models.length)return {objects:[]};
  const byGroup = new Map(models.flatMap(model => model.group_ids.map(id => [id, model])));
  const view=native.sceneManager(ptr(0)).readPointer();
  if(view.isNull())throw new Error('Open a model project and initialize the Studio viewport before inspecting faces');
  const renderer=view.add(0x100).readPointer();
  if(renderer.isNull())throw new Error('Studio viewport renderer is not initialized');
  const scene=renderer.add(0x158).readPointer();
  if(scene.isNull())throw new Error('Studio model scene is not initialized');
  const head = scene.add(8).readPointer(), seen = new Set(), treeSeen = new Set(), objects = [];
  visitTree(head.add(8).readPointer());
  const filtered = objects.filter(object => request.model_id === undefined || object.model_id === request.model_id);
  return {objects:request.machining_frame ? filtered.map(object => modelInSetupFrame(object,activeSetupKey())) : filtered};

  function visitTree(node) {
    if (node.equals(head) || node.add(0x19).readU8()) return;
    if (treeSeen.has(node.toString()) || treeSeen.size > 20000) throw new Error('Invalid scene tree');
    treeSeen.add(node.toString());
    visitTree(node.readPointer());
    for (const mesh of readPointerVector(node.add(0x40))) visitMesh(mesh, null);
    visitTree(node.add(0x10).readPointer());
  }

  function visitMesh(mesh, inheritedModel) {
    if (seen.has(mesh.toString())) return;
    if (seen.size > 20000) throw new Error('Scene traversal bound exceeded');
    seen.add(mesh.toString());
    const col = mesh.readPointer().sub(8).readPointer();
    if (col.readU32() !== 1) throw new Error('Unsupported native type metadata');
    const type = studio.base.add(col.add(12).readU32()).add(16).readCString();
    if (!['.?AVMesh@@', '.?AVAxisNodeMesh@@'].includes(type)) return;
    const id = readStringVectorElement(mesh.add(0x4b0)), model = byGroup.get(id) ?? inheritedModel;
    if (model) {
      const geometry = mesh.add(0x18).readPointer();
      const item = {id, name: readStringVectorElement(mesh.add(0x100)), model_id: model.id,
        model_name: model.name, flags: mesh.add(0x260).readU32(), group: byGroup.has(id)};
      if (!geometry.isNull() && item.group && item.flags === 1 && model.type === 3 && /\.stl$/i.test(model.name)) {
        const vector = geometry.add(8).readPointer();
        if (!vector.isNull()) {
          const bytes = vector.add(8).readPointer().sub(vector.readPointer()).toInt32();
          if (bytes >= 36 && bytes % 12 === 0 && bytes <= 120000000)
            item.stl_mesh = {vertex_count:bytes/12, bounds_world_mm:readMeshBounds(mesh)};
        }
      }
      if (!geometry.isNull() && item.flags & 0x400) Object.assign(item, inspectModelFaces(mesh, geometry,request.bounds_only));
      objects.push(item);
    }
    for (const child of readPointerVector(mesh.add(0x2b0))) visitMesh(child, model);
    if (type === '.?AVAxisNodeMesh@@') for (const child of readPointerVector(mesh.add(0x548))) visitMesh(child, model);
  }
}

function inspectModelFaces(mesh, geometry, boundsOnly=false) {
  const positions = readGeometryFloats(geometry, 8), ids = readGeometryFloats(geometry, 0xf8);
  const normals = boundsOnly ? [] : readGeometryFloats(geometry, 0x38);
  if (!ids.length) return {faces: []};
  if (positions.length !== ids.length * 3) throw new Error('Native face IDs do not match vertex positions');
  const matrix = Array.from({length: 16}, (_, i) => mesh.add(0x70 + i * 4).readFloat());
  if (!matrix.every(Number.isFinite)) throw new Error('Invalid model transform');
  const faces = new Map();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], xyz = positions.slice(i * 3, i * 3 + 3);
    if (!Number.isInteger(id) || id <= 0 || !xyz.every(Number.isFinite)) throw new Error('Invalid native face data');
    const world = [0, 1, 2].map(row => matrix[row] * xyz[0] + matrix[4 + row] * xyz[1] + matrix[8 + row] * xyz[2] + matrix[12 + row]);
    if (!faces.has(id)) faces.set(id, {id, vertex_count: 0, points: [], normals: [],
      source_bounds_mm: {min: xyz.slice(), max: xyz.slice()}, world_bounds_mm: {min: world.slice(), max: world.slice()}});
    const face = faces.get(id);
    if(!boundsOnly)face.points.push(xyz);
    if (normals.length === positions.length) face.normals.push(normals.slice(i * 3, i * 3 + 3));
    face.vertex_count++;
    for (let k = 0; k < 3; k++) {
      face.source_bounds_mm.min[k] = Math.min(face.source_bounds_mm.min[k], xyz[k]);
      face.source_bounds_mm.max[k] = Math.max(face.source_bounds_mm.max[k], xyz[k]);
      face.world_bounds_mm.min[k] = Math.min(face.world_bounds_mm.min[k], world[k]);
      face.world_bounds_mm.max[k] = Math.max(face.world_bounds_mm.max[k], world[k]);
    }
  }
  const descriptions = [...faces.values()].map(({points, normals, ...face}) => {
    if(boundsOnly)return face;
    const surface=describeFaceSurface(points,normals);
    return {...face,surface:surface.type==='unclassified'?describeCylinder(points,normals):surface};
  });
  return {faces: descriptions, bounds_note: 'Tessellation vertex bounds; curved extrema can differ by tessellation tolerance',
    world_matrix_column_major: matrix};
}

function readGeometryFloats(geometry, offset) {
  const vector = geometry.add(offset).readPointer();
  if (vector.isNull()) return [];
  const begin = vector.readPointer(), end = vector.add(8).readPointer();
  const count = end.sub(begin).toInt32() / 4;
  if (!Number.isInteger(count) || count < 0 || count > 3000000) throw new Error('Geometry attribute exceeds the supported bound');
  // Copy the same validated native float span in one read instead of one RPC per component.
  return count ? Array.from(new Float32Array(begin.readByteArray(count*4))) : [];
}

function readFeatureInventory() {
  const status=readStatus(),height=status.project.stock_mm.height;
  if(status.project.machining_mode==='rotary')throw new Error('Rotary access is angle-dependent; use list_model_faces and source geometry. Top/Bottom hole-access inference is not a rotary coverage certificate.');
  const setup={stock_top_world_mm:height/2,stock_thickness_mm:height,
    side:activeSetupKey() === 1 ? 'bottom' : 'top',coordinate_space:'active_setup',
    world_to_setup_matrix_column_major:setupFrameMatrix(activeSetupKey()),
    depth_reference:'Depths measured from the active setup stock top. Bottom uses a rigid 180 degree rotation about native world Y through stock centre.'};
  const objects=readModelObjects({machining_frame:true}).objects;
  return {...buildFeatureInventory(objects,status.paths,setup),setup,models:readModels().models,
    meshes:objects.filter(o=>o.faces?.length).map(o=>({id:o.id,model_id:o.model_id,world_matrix_column_major:o.world_matrix_column_major})),
    setup_dependencies:status.paths.filter(p=>p.type===10).map(p=>({operation_id:p.id,clear_to_depth_from_stock_top_mm:p.depth.startDepth,
      note:'Drilling assumes this entry plane has already been cleared; stock simulation and operation ordering must verify it'}))};
}
