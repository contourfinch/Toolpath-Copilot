import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile('native/mcp-server.mjs', 'utf8');

async function main() {
  const calls = [];
  const onMessage = () => {};
  const context = vm.createContext({
    async connectBridge(extraSource, observer) {
      calls.push({extraSource, observer});
      return {script: {exports: {inspect: async request => request}}};
    },
    async disconnectBridge() { calls.push('disconnect'); }
  });
  const start = source.indexOf('export async function withDebugBridge(');
  const end = source.indexOf('\nasync function connectBridge(', start);
  assert(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end).replace(/^export /, ''), context);
  const request = {face: 7};
  assert.equal(await context.withDebugBridge(api => api.inspect(request), 'probe source', {onMessage}), request);
  assert.deepEqual(calls, [{extraSource: 'probe source', observer: onMessage}, 'disconnect']);
  calls.length = 0;
  await assert.rejects(context.withDebugBridge(() => { throw new Error('Probe failed'); }), /Probe failed/);
  assert.deepEqual(calls, [{extraSource: '', observer: undefined}, 'disconnect']);

  const events = [];
  const eventContext = vm.createContext({
    onMessage: message => events.push(['observer', message]),
    console: {error: (...args) => events.push(['error', ...args])},
    studioEvents: {record: event => events.push(['dialog', event])},
    studioCalls: {nativeStage: stage => events.push(['stage', stage])},
    simulationJob:{update:()=>{}},
    matches: [{pid: 123}]
  });
  const listenerStart = source.indexOf('script.message.connect(message => {');
  const listenerEnd = source.indexOf('\n    });', listenerStart);
  assert(listenerStart >= 0 && listenerEnd > listenerStart);
  vm.runInContext('function listener(message) {' + source.slice(listenerStart + 'script.message.connect(message => {'.length, listenerEnd) + '\n}', eventContext);
  const stage = {type: 'send', payload: {kind: 'bridge-stage', stage: 'loaded'}};
  eventContext.listener(stage);
  assert.equal(events[0][1], stage);
  assert.deepEqual(events[1], ['stage', 'loaded']);
  events.length = 0;
  const probe = {type: 'send', payload: {kind: 'probe-result', value: 42}};
  eventContext.listener(probe);
  assert.deepEqual(events, [['observer', probe]]);
  eventContext.onMessage = undefined;
  eventContext.listener({type: 'send', payload: {kind: 'studio-dialog', event: {name: 'known'}}});
  assert.equal(events.at(-1)[0], 'dialog');
  assert.equal(events.at(-1)[1].pid, 123);
  console.log('Debug bridge forwards probe messages and preserves event handling and cleanup.');
}

await main();
