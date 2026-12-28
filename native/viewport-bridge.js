// Appended to bridge.js. Uses Qt's native framebuffer, not screen/input automation.
function captureViewport(request) {
  if (!request || typeof request.path !== 'string' || !request.path.toLowerCase().endsWith('.png')) throw new Error('Expected a PNG output path');
  const view = native.sceneManager(ptr(0)).readPointer();
  if (!qt.inherits(view, Memory.allocUtf8String('QOpenGLWidget'))) throw new Error('Unsupported native viewport');
  const gui = Process.getModuleByName('Qt5Gui.dll');
  const grab = exported('?grabFramebuffer@QOpenGLWidget@@QEAA?AVQImage@@XZ', 'pointer', ['pointer', 'pointer'], widgets);
  const save = exported('?save@QImage@@QEBA_NAEBVQString@@PEBDH@Z', 'bool', ['pointer', 'pointer', 'pointer', 'int'], gui);
  const width = exported('?width@QImage@@QEBAHXZ', 'int', ['pointer'], gui);
  const height = exported('?height@QImage@@QEBAHXZ', 'int', ['pointer'], gui);
  const destroy = exported('??1QImage@@UEAA@XZ', 'void', ['pointer'], gui);
  const output = Memory.alloc(64), path = makeQString(request.path);
  grab(view, output);
  try {
    const size = {width: width(output), height: height(output)};
    if (size.width < 1 || size.height < 1 || !save(output, path, Memory.allocUtf8String('PNG'), -1)) throw new Error('Studio viewport capture failed');
    return {ok: true, path: request.path, ...size, source: 'native QOpenGLWidget framebuffer'};
  } finally { destroy(output); qt.destroyString(path); }
}

function highlightToolpath(request) {
  const path = locatePath(request.id), status = readStatus();
  const empty = Memory.alloc(16); empty.writeByteArray(new Uint8Array(16));
  const value = Memory.alloc(8).writePointer(path), argument = Memory.alloc(16), typeName=Memory.allocUtf8String('Paths*');
  const signalName=Memory.allocUtf8String('sltActivePathMeshHighlight');
  argument.writePointer(value); argument.add(8).writePointer(typeName);
  if (!qt.invoke(ptr(status.designArea), signalName, 1, empty, argument, ...Array(9).fill(empty))) {
    throw new Error('Studio declined native path-face highlighting');
  }
  const selected = readPath(path);
  return {ok: true, id: selected.id, selected_object_ids: selected.selectedmeshes, selected_faces: selected.stepmesh_face_selection_map};
}

function setToolpathVisibility(request) {
  if (!request || typeof request.visible !== 'boolean') throw new Error('visible must be boolean');
  const status = readStatus();
  const object = status.project?.machining_mode === 'rotary' ? locateSetupPath(request.id) : locatePath(request.id);
  const path = readPath(object);
  const selected=request.tool_indices??path.tools.map((_,i)=>i);
  if(!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length||!selected.every(i=>Number.isInteger(i)&&i>=0&&i<path.tools.length))throw new Error('Unknown tool index');
  const text = makeStringVector([path.id]);
  const indices = Memory.alloc(Math.max(4, selected.length * 4));
  selected.forEach((index, i) => indices.add(i * 4).writeS32(index));
  const vector = Memory.alloc(24);
  vector.writePointer(indices); vector.add(8).writePointer(indices.add(selected.length * 4)); vector.add(16).writePointer(indices.add(selected.length * 4));
  const visible = Memory.alloc(1).writeU8(request.visible ? 1 : 0), empty = Memory.alloc(16);
  empty.writeByteArray(new Uint8Array(16));
  const values = [text.vector.readPointer(), vector, visible], types = ['std::string', 'std::vector<int>', 'bool'];
  const typeNames = types.map(type => Memory.allocUtf8String(type));
  const args = values.map((value, i) => {const arg = Memory.alloc(16); arg.writePointer(value); arg.add(8).writePointer(typeNames[i]); return arg;});
  if (!qt.invoke(ptr(status.designArea), Memory.allocUtf8String('sltShowOrHideToolPath'), 1, empty, ...args, ...Array(7).fill(empty))) throw new Error('Studio declined native path visibility');
  return {ok: true, id: path.id, visible: request.visible};
}

function setCameraIsometricFit() {
  const entry = studio.base.add(0x38c90);
  const expected = [0x48, 0x8b, 0xc4, 0x48, 0x89, 0x58, 0x10, 0x48, 0x89, 0x70, 0x18, 0x55, 0x57, 0x41, 0x56, 0x48];
  const actual = new Uint8Array(entry.readByteArray(expected.length));
  if (!expected.every((value, index) => value === actual[index])) throw new Error('Unsupported native camera-fit function');
  const view = native.sceneManager(ptr(0)).readPointer(), renderer = view.add(0x100).readPointer();
  if (renderer.isNull()) throw new Error('No Studio renderer');
  if (renderer.add(0x80).readS32() < 1 || renderer.add(0x84).readS32() < 1) throw new Error('Initialize the Studio viewport first');
  const camera = renderer.add(0x70).readPointer();
  if (camera.isNull()) throw new Error('No Studio camera');
  if (camera.add(0x60).readU8()) throw new Error('Wait for the current camera animation to finish');
  const before = readViewportCamera(camera);
  const vectors = camera.add(0xac).readByteArray(36), extents = camera.add(0x140).readByteArray(16);
  try {
    // Renderer preview calls this with only RCX=renderer; it sets an isometric eye/up and fits visible geometry.
    new NativeFunction(entry, 'void', ['pointer'], {exceptions: 'propagate'})(renderer);
    let framing = 'native_preview_fit';
    if (JSON.stringify(before) === JSON.stringify(readViewportCamera(camera))) {
      frameImportedModelBounds(camera, renderer);
      framing = 'imported_model_bounds';
    }
    const after = readViewportCamera(camera);
    if (![...after.eye, ...after.target, ...after.up, ...after.orthographic_extents].every(Number.isFinite)) throw new Error('Native camera fit produced invalid state');
    return {ok: true, preset: 'isometric_fit', framing, changed: JSON.stringify(before) !== JSON.stringify(after), before, camera: after};
  } catch (error) {
    camera.add(0xac).writeByteArray(vectors); camera.add(0x140).writeByteArray(extents);
    throw error;
  }
}

function frameModelFaces(request) {
  return {...setCameraView({...request,margin:request.margin??1.5}),object_id:request.object_id,face_ids:request.face_ids};
}

function frameImportedModelBounds(camera, renderer, selectedBounds, margin = 1) {
  const bounds = selectedBounds ?? readModelObjects().objects.flatMap(object => (object.faces ?? []).map(face => face.world_bounds_mm));
  if (!bounds.length) throw new Error('No imported model bounds to frame');
  const min = [0, 1, 2].map(axis => Math.min(...bounds.map(bound => bound.min[axis])));
  const max = [0, 1, 2].map(axis => Math.max(...bounds.map(bound => bound.max[axis])));
  const extent = Math.max(...max.map((value, axis) => value - min[axis]));
  if (![...min, ...max, extent].every(Number.isFinite) || !(extent > 0) || min.some((value, axis) => value > max[axis])) throw new Error('Invalid imported model bounds');
  const target = min.map((value, axis) => (value + max[axis]) / 2);
  const distance = 2 * extent / Math.sqrt(3);
  const eye = target.map((value, axis) => value + [1, -1, 1][axis] * distance);
  const aspect = renderer.add(0x80).readS32() / renderer.add(0x84).readS32();
  const halfWidth = 0.8 * extent * margin * Math.max(1, aspect), halfHeight = 0.8 * extent * margin / Math.min(1, aspect);
  // These camera fields are the same eye/target/up/frustum fields saved/restored by native preview rendering.
  for (const [offset, values] of [[0xac, eye], [0xb8, target], [0xc4, [0, 0, 1]], [0x140, [-halfWidth, halfWidth, halfHeight, -halfHeight]]]) {
    values.forEach((value, i) => camera.add(offset + i * 4).writeFloat(value));
  }
}

function readViewportCamera(camera) {
  function vector(offset, count) { return Array.from({length: count}, (_, i) => camera.add(offset + i * 4).readFloat()); }
  return {eye: vector(0xac, 3), target: vector(0xb8, 3), up: vector(0xc4, 3), orthographic_extents: vector(0x140, 4)};
}
