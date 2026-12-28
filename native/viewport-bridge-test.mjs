import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function main() {
  const values = new Map();
  const camera = {add: offset => ({writeFloat: value => values.set(offset, value)})};
  const renderer = {add: offset => ({readS32: () => ({0x80: 853, 0x84: 905})[offset]})};
  const context = vm.createContext({Number, Math, readModelObjects: () => ({objects: [{faces: [
    {world_bounds_mm: {min: [-50, -75, -9], max: [50, 25, 11]}}
  ]}]})});
  vm.runInContext(await readFile(new URL('./viewport-bridge.js', import.meta.url), 'utf8'), context);
  context.frameImportedModelBounds(camera, renderer);
  const vector = offset => [0, 4, 8].map(delta => values.get(offset + delta));
  assert.deepEqual(vector(0xb8), [0, -25, 1]);
  assert.deepEqual(vector(0xc4), [0, 0, 1]);
  assert([...values.values()].every(Number.isFinite));
  assert.equal(values.get(0x140), -80);
  assert.equal(values.get(0x144), 80);
  assert(values.get(0x148) > 80);
  assert.equal(values.get(0x14c), -values.get(0x148));
  context.readModelObjects = () => ({objects: []});
  assert.throws(() => context.frameImportedModelBounds(camera, renderer), /No imported model bounds/);
  console.log('Viewport framing: target, eye/up, aspect-correct extents, and missing geometry verified');
}

await main();
