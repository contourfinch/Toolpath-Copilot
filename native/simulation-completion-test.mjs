import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile('native/simulation-bridge.js','utf8'),start=source.indexOf('function recordSimulationCompletion('),end=source.indexOf('\nfunction ',start+1);
const context=vm.createContext({simulationGeneration:2,simulationObservedSession:'current',simulationPathIds:['p'],simulationFinishedObservation:null});
vm.runInContext(source.slice(start,end),context);
for(const args of [['old',2,true],['current',1,true],['current',2,false]]){context.recordSimulationCompletion(...args);assert.equal(context.simulationFinishedObservation,null);}
context.recordSimulationCompletion('current',2,true);assert.equal(context.simulationFinishedObservation.finished,true);
assert.deepEqual(Array.from(context.simulationFinishedObservation.path_ids),['p']);
assert.notEqual(context.simulationFinishedObservation.path_ids,context.simulationPathIds,'Snapshot IDs rather than retaining mutable selection');
console.log('Native completion evidence: only active session/generation and a true finished result are retained');
