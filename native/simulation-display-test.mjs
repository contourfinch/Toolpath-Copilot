import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function main() {
  const context = vm.createContext({});
  vm.runInContext(await readFile('native/simulation-display.js', 'utf8'), context);
  const repair = gl => context.restoreStockTriangleBinding(gl, {vao: 118, buffer: 454});

  const corrupted = fakeOpenGL();
  assert.equal(repair(corrupted).changed, true);
  assert.equal(corrupted.binding, 979);
  assert.equal(corrupted.changes, 1);
  assert.equal(repair(corrupted).changed, false);
  assert.equal(corrupted.changes, 1);

  for (const vertices of [[-1,-1,3,-1,0,0], [NaN,-1,3,-1,-1,3], []]) {
    const unknown = fakeOpenGL();
    unknown.readVertices = () => vertices;
    assert.throws(() => repair(unknown), /Unexpected native stock triangle/);
    assert.equal(unknown.changes, 0);
    assert.equal(unknown.binding, 979);
  }

  const failedRead = fakeOpenGL();
  failedRead.readVertices = () => {throw new Error('buffer unavailable');};
  assert.throws(() => repair(failedRead), /buffer unavailable/);
  assert.equal(failedRead.binding, 979);

  const failedWrite = fakeOpenGL();
  failedWrite.setTriangleAttribute = () => {throw new Error('context lost');};
  assert.throws(() => repair(failedWrite), /context lost/);
  assert.equal(failedWrite.binding, 979);

  const ignoredWrite = fakeOpenGL();
  ignoredWrite.setTriangleAttribute = () => {};
  assert.throws(() => repair(ignoredWrite), /did not take effect/);
  assert.equal(ignoredWrite.binding, 979);

  context.onMainThread = async job => job();
  context.readSimulationState = () => ({active: false});
  await assert.rejects(context.repairSimulationDisplay(), /Open Preview/);
  console.log('Preview display repair: corrupted binding restored, repeat is idempotent, unknown buffers rejected, binding restored on failures, inactive preview rejected');
}

function fakeOpenGL() {
  let attribute = {enabled:1, size:3, stride:0, type:0x1406, normalized:0, buffer:979, zero_offset:true};
  return {
    binding: 979,
    changes: 0,
    readAttribute: () => ({...attribute}),
    arrayBuffer() {return this.binding;},
    bindBuffer(buffer) {this.binding = buffer;},
    readVertices: () => [-1,-1,3,-1,-1,3],
    setTriangleAttribute() {this.changes++; attribute = {...attribute, size:2, buffer:this.binding};}
  };
}

await main();
