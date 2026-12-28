// Pinned-build workaround: vector rendering can overwrite the stock quad's VAO.
async function repairSimulationDisplay() {
  const {view, implementation} = await onMainThread(() => {
    if (!readSimulationState().active) throw new Error('Open Preview before repairing its stock display');
    const view = native.sceneManager(ptr(0)).readPointer();
    const implementation = view.add(0x100).readPointer().add(0x2c0).readPointer().readPointer();
    return {view, implementation};
  });
  const gl = previewDisplayOpenGL();
  let listener, timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No stock draw observed within 5 seconds; keep Preview visible with Display Material enabled')), 5000);
      listener = Interceptor.attach(studio.base.add(0x32d3858).readPointer(), {
        onEnter(args) {
          this.result = null;
          if (Process.getCurrentThreadId() !== mainThreadId || args[0].toUInt32() !== 4 || args[2].toInt32() !== 3) return;
          const vao = implementation.add(0x80).readU32(), buffer = implementation.add(0x84).readU32();
          if (!vao || !buffer || gl.integer(0x8b8d) !== implementation.add(0x18).readU32() || gl.integer(0x85b5) !== vao) return;
          try { this.result = {value: restoreStockTriangleBinding(gl.inCurrentContext(), {vao, buffer})}; }
          catch (error) { this.result = {error}; }
        },
        onLeave() {
          if (!this.result) return;
          if (this.result.error) reject(this.result.error);
          else resolve(this.result.value);
        }
      });
      onMainThread(() => {
        const empty = Memory.alloc(16); empty.writeByteArray(new Uint8Array(16));
        if (!qt.invoke(view, Memory.allocUtf8String('update'), 1, ...Array(11).fill(empty))) throw new Error('Could not request a preview redraw');
      }).catch(reject);
    });
  } finally {
    clearTimeout(timer);
    listener?.detach();
  }
}

function previewDisplayOpenGL() {
  const module = Process.getModuleByName('opengl32.dll');
  const get = new NativeFunction(module.getExportByName('glGetIntegerv'), 'void', ['uint', 'pointer']);
  const address = new NativeFunction(module.getExportByName('wglGetProcAddress'), 'pointer', ['pointer']);
  const integer = name => {const p = Memory.alloc(4); get(name, p); return p.readU32();};
  return {integer, inCurrentContext: () => {
    const fn = (name, args) => {
      const entry = address(Memory.allocUtf8String(name));
      if (entry.isNull() || entry.compare(ptr(3)) <= 0 || entry.equals(ptr('0xffffffffffffffff'))) throw new Error(`Unavailable OpenGL function: ${name}`);
      return new NativeFunction(entry, 'void', args);
    };
    const attribute = fn('glGetVertexAttribiv', ['uint', 'uint', 'pointer']);
    const pointer = fn('glGetVertexAttribPointerv', ['uint', 'uint', 'pointer']);
    const bind = fn('glBindBuffer', ['uint', 'uint']);
    const size = fn('glGetBufferParameteriv', ['uint', 'uint', 'pointer']);
    const read = fn('glGetBufferSubData', ['uint', 'int64', 'int64', 'pointer']);
    const vertex = fn('glVertexAttribPointer', ['uint', 'int', 'uint', 'uint', 'int', 'pointer']);
    const enable = fn('glEnableVertexAttribArray', ['uint']);
    return {
      arrayBuffer: () => integer(0x8894),
      bindBuffer: buffer => bind(0x8892, buffer),
      readAttribute: () => {
        const values = {};
        for (const [name, code] of [['enabled',0x8622],['size',0x8623],['stride',0x8624],['type',0x8625],['normalized',0x886a],['buffer',0x889f]]) {
          const p = Memory.alloc(4); attribute(0, code, p); values[name] = p.readU32();
        }
        const p = Memory.alloc(Process.pointerSize); pointer(0, 0x8645, p);
        return {...values, zero_offset: p.readPointer().isNull()};
      },
      readVertices: () => {
        const bytes = Memory.alloc(4); size(0x8892, 0x8764, bytes);
        if (bytes.readS32() !== 24) throw new Error('Unexpected native stock triangle buffer size');
        const data = Memory.alloc(24); read(0x8892, 0, 24, data);
        return Array.from({length: 6}, (_, i) => data.add(i * 4).readFloat());
      },
      setTriangleAttribute: () => {vertex(0, 2, 0x1406, 0, 0, ptr(0)); enable(0);}
    };
  }};
}

function restoreStockTriangleBinding(gl, {vao, buffer}) {
  const before = gl.readAttribute(), previous = gl.arrayBuffer();
  try {
    gl.bindBuffer(buffer);
    const expected = [-1, -1, 3, -1, -1, 3], vertices = gl.readVertices();
    if (vertices.length !== expected.length || !expected.every((v, i) => vertices[i] === v)) throw new Error('Unexpected native stock triangle vertices; no attribute changes applied');
    const matches = a => a.enabled === 1 && a.size === 2 && a.type === 0x1406 && a.stride === 0 && a.normalized === 0 && a.buffer === buffer && a.zero_offset;
    const changed = !matches(before);
    if (changed) gl.setTriangleAttribute();
    if (!matches(gl.readAttribute())) throw new Error('Stock vertex attribute repair did not take effect');
    return {ok: true, changed, vao, buffer, display_only: true,
      note: 'Current preview display repaired; repeat after preview re-entry or recalculation if stock disappears. Does not validate simulated machining.'};
  } finally { gl.bindBuffer(previous); }
}
