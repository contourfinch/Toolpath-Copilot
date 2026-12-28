import {AsyncLocalStorage} from 'node:async_hooks';

export function createCallMonitor(record, now = Date.now) {
  const storage = new AsyncLocalStorage(), pending = new Map();
  let sequence = 0, nativeCall = null;
  function emit(call, phase, extra = {}) {
    record({kind: 'call', call_id: call.call_id, tool: call.tool, phase,
      elapsed_ms: now() - call.started_ms, ...extra});
  }
  function stage(name) {
    const local=storage.getStore();
    setStage(local&&pending.has(local.call_id)?local:nativeCall,name);
  }
  function setStage(call,name) {
    if (!call) return;
    call.stage = name; call.stage_started_ms = now();
    if (name.startsWith('native_ui_')) {
      call.native_stages ??= new Set();
      if (call.native_stages.has(name)) return;
      call.native_stages.add(name);
    }
    emit(call, 'stage', {stage: name});
  }
  async function run(tool, handler) {
    const call = {call_id: ++sequence, tool, started_ms: now(), stage: 'handler', stage_started_ms: now()};
    pending.set(call.call_id, call); emit(call, 'started');
    return storage.run(call, async () => {
      try {
        const result = await handler();
        emit(call, result?.isError ? 'failed' : 'completed'); return result;
      } catch (error) { emit(call, 'failed', {error: error.message}); throw error; }
      finally { pending.delete(call.call_id); if (nativeCall === call) nativeCall = null; }
    });
  }
  function queue() { stage('queued'); }
  function start() { nativeCall = storage.getStore() ?? null; stage('running'); }
  function snapshot() {
    const describe = call => ({call_id: call.call_id, tool: call.tool,
      started_at: new Date(call.started_ms).toISOString(), elapsed_ms: now() - call.started_ms,
      stage: call.stage, stage_elapsed_ms: now() - call.stage_started_ms});
    const active=nativeCall??[...pending.values()].find(call=>call.stage!=='queued');
    return {active_call: active ? describe(active) : null,
      pending_calls: [...pending.values()].map(describe)};
  }
  return {run, queue, start, stage, nativeStage:name=>setStage(nativeCall,name), snapshot};
}
