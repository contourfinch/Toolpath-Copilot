import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('./bridge.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const start=source.indexOf('const hook = Interceptor.attach(notify, ')+ 'const hook = Interceptor.attach(notify, '.length;
const end=source.indexOf('\n  });\n  rpc.exports',start);
const helper=source.slice(source.indexOf('function detachNotifyAtIdle('),source.indexOf('\nfunction importFile('));
assert(start>0&&end>start&&helper);

for(const initiallyIdle of [false,true]){
  const deferred=[],timers=new Set();let detached=0,settled=false;
  const context={notifyDepth:initiallyIdle?0:2,inBridge:false,notifyIdleWaiter:null,
    setImmediate:run=>deferred.push(run),setTimeout:run=>{timers.add(run);return run;},clearTimeout:run=>timers.delete(run)};
  vm.createContext(context);
  vm.runInContext(helper,context);
  const listener=vm.runInContext('('+source.slice(start,end)+'})',context);
  const completion=context.detachNotifyAtIdle({detach(){assert.equal(context.notifyDepth,0);detached++;}}).then(()=>{settled=true;});
  if(!initiallyIdle){
    assert.equal(detached,0);
    listener.onLeave.call({onUiThread:true});
    assert.equal(detached,0,'A nested event cannot release ownership');
    listener.onLeave.call({onUiThread:true});
  }
  assert.equal(detached,1,'Detach at the event boundary without polling for a gap');
  assert.equal(settled,false,'The onLeave callback must return before shutdown resolves');
  assert.equal(timers.size,0);
  deferred.forEach(run=>run());
  await completion;
  assert.equal(settled,true);
}

const context={notifyDepth:1,inBridge:false,notifyIdleWaiter:null,setTimeout:run=>{context.timeout=run;},clearTimeout(){},setImmediate(){}};
vm.createContext(context);vm.runInContext(helper,context);
let detached=false;
const refused=context.detachNotifyAtIdle({detach(){detached=true;}});
context.timeout();
await assert.rejects(refused,/native bridge cannot detach yet/);
assert.equal(detached,false);
assert.equal(context.notifyIdleWaiter,null);
console.log('Native disconnect catches Qt event boundaries, defers completion until onLeave returns, and refuses a genuinely busy event.');
