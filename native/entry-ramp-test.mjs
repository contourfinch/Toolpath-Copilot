import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {z} from 'zod';

const bridge = await readFile(new URL('bridge.js', import.meta.url), 'utf8');
const server = await readFile(new URL('mcp-server.mjs', import.meta.url), 'utf8');
const context = vm.createContext({z});
for (const name of ['applyEntryRamp', 'validateRequest']) {
  const start = bridge.indexOf('function ' + name + '(');
  vm.runInContext(bridge.slice(start, bridge.indexOf('\nfunction ', start + 1)), context);
}
const schema = vm.runInContext(server.slice(server.indexOf('const ENTRY_RAMP'), server.indexOf('const SETTINGS')) + '\nENTRY_RAMP', context);
const fixed = {angle_deg:5, distance_mm:7, start_height_mm:0.5};
const auto = {...fixed, angle_deg:'auto'};
for (const input of [fixed, auto, false]) assert.ok(schema.safeParse(input).success);
for (const input of [true, {...fixed, distance_mm:0}, {...fixed, angle_deg:90}, {...fixed, start_height_mm:-1}, {...fixed, mode:'helix'}]) {
  assert.equal(schema.safeParse(input).success, false);
}
for (const [kind, field] of [['pocket', 'Ramping_clear'], ['contour', 'ramping']]) {
  const path = {[field]:{useRamping:false, angle:3, other:12}};
  context.applyEntryRamp(path, {kind, entry_ramp:fixed});
  assert.deepEqual(path[field], {useRamping:true, angle:5, other:12, rampingType:0, rampingdistance:7, rampingZ:0.5});
  context.applyEntryRamp(path, {kind, entry_ramp:auto});
  assert.equal(path[field].rampingType, 1);
  context.applyEntryRamp(path, {kind, entry_ramp:false});
  assert.deepEqual(path[field], {useRamping:false, angle:5, other:12, rampingType:1, rampingdistance:7, rampingZ:0.5});
}
assert.throws(() => context.validateRequest({kind:'drill', entry_ramp:fixed}), /2D pocket or contour/);
assert.throws(() => context.applyEntryRamp({}, {kind:'contour', entry_ramp:fixed}), /unavailable/);
console.log('2D entry ramp: separate strategy records, fixed and automatic angles, disable preserves values, and unsupported requests rejected');
