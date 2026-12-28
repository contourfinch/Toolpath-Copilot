import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile('native/bridge.js', 'utf8');
const layers = Array.from({length:11}, (_,i) => ({id:i+1, visible:true}));
const calls = [];
const context = vm.createContext({
  readLayers: () => ({layers}),
  setObjectVisibility(id, visible, isModel) {
    assert.equal(isModel, false);
    calls.push(id);
    if (id === context.failAt) throw new Error('Failed visibility check');
    layers.find(layer => layer.id === id).visible = visible;
  }
});
vm.runInContext(source.slice(source.indexOf('function setLayersVisibility('), source.indexOf('function setModelVisibility(')), context);
const apply = (layer_ids, visible) => JSON.parse(JSON.stringify(context.setLayersVisibility({layer_ids, visible})));

assert.throws(() => apply([], false), /distinct/);
assert.throws(() => apply([2,2], false), /distinct/);
assert.throws(() => apply([2,3,99], false), /Unknown layer IDs/);
assert.deepEqual(calls, []);
const guides = [2,3,4,5,6,7,8,9,10];
assert.deepEqual(apply(guides, false), {ok:true, layer_ids:guides, visible:false, changed_layer_ids:guides});
assert.deepEqual(apply(guides, false).changed_layer_ids, []);
assert.deepEqual(calls, guides);
assert.deepEqual(layers.filter(l => l.visible).map(l => l.id), [1,11]);

context.failAt = 3;
const partial = apply([2,3,4], true);
assert.equal(partial.ok, false);
assert.equal(partial.failed_layer_id, 3);
assert.deepEqual(partial.changed_layer_ids, [2]);
assert.deepEqual(calls.slice(guides.length), [2,3]);
context.failAt = null;
assert.deepEqual(apply(guides, true).changed_layer_ids, guides.slice(1));
assert(layers.every(l => l.visible));
console.log('Batch layer visibility verifies IDs, skips unchanged layers and reports partial failure.');
