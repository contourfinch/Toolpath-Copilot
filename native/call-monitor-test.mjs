import assert from 'node:assert/strict';
import {createCallMonitor} from './call-monitor.mjs';

let clock = 1000, finish;
const events = [], monitor = createCallMonitor(event => events.push(event), () => clock);
const pending = monitor.run('delete_toolpaths', async () => {
  monitor.queue(); await Promise.resolve(); monitor.start(); monitor.stage('backup_save');
  await new Promise(resolve => {finish = resolve;}); return {};
});
await Promise.resolve(); clock += 60000;
assert.equal(monitor.snapshot().active_call.tool, 'delete_toolpaths');
assert.equal(monitor.snapshot().active_call.stage, 'backup_save');
assert.equal(monitor.snapshot().active_call.elapsed_ms, 60000);
// Native event delivery has no handler's async context.
monitor.stage('save_snapshot');
assert.equal(monitor.snapshot().active_call.stage, 'save_snapshot');
await monitor.run('list_tools',async()=>{
  monitor.nativeStage('save_thumbnail');
  assert.equal(monitor.snapshot().active_call.tool,'delete_toolpaths','Native stages belong to the native call, not another handler');
  const count=events.length;
  monitor.nativeStage('native_ui_queued');monitor.nativeStage('native_ui_running');
  monitor.nativeStage('native_ui_queued');monitor.nativeStage('native_ui_running');
  assert.equal(events.length-count,2,'Do not log every internal UI polling cycle');
});
const second = monitor.run('list_setups', async () => {monitor.queue(); await pending; monitor.start(); return {};});
assert.equal(monitor.snapshot().pending_calls.length, 2);
finish(); await pending; await second;
assert.equal(monitor.snapshot().active_call, null);
assert.equal(monitor.snapshot().pending_calls.length, 0);
await assert.rejects(monitor.run('broken', async () => {throw Error('failed');}), /failed/);
assert.equal(events.at(-1).phase, 'failed');
assert.equal(monitor.snapshot().pending_calls.length, 0);
console.log('Call monitoring: elapsed time, native stages, concurrent waiters, completion and errors passed');
