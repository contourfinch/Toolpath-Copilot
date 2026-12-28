import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {requestTimeoutMs} from './client.mjs';

const timers=new Map();
let now=0,nextTimer=0;
const context=vm.createContext({
  requestTimeoutMs,
  setTimeout(callback,delay){const id=++nextTimer;timers.set(id,{callback,at:now+delay});return id;},
  clearTimeout(id){timers.delete(id);}
});
const source=await readFile('native/client.mjs','utf8');
vm.runInContext(source.slice(source.indexOf('function createClient('),source.indexOf('\nif (process.argv')),context);
const child=new EventEmitter();child.stdout=new EventEmitter();
const sent=[];child.stdin={write:line=>sent.push(JSON.parse(line))};
const client=context.createClient(child);
let settled=false;
const calculation=client.request('tools/call',{name:'generate_toolpath'}).then(result=>{settled=true;return result;});
advance(60001);
await Promise.resolve();
assert.equal(settled,false,'A native calculation must stay connected beyond the old one-minute deadline');
assert.equal(sent.length,1,'Waiting must not repeat the mutation');
child.stdout.emit('data',Buffer.from(JSON.stringify({id:sent[0].id,result:{ok:true}})+'\n'));
assert.equal((await calculation).ok,true);
assert.equal(timers.size,0,'Completed response clears its transport deadline');
const handshake=assert.rejects(client.request('initialize'),/timed out/);
advance(60000);
await handshake;
console.log('Local MCP client: long calculation survives old deadline without retry; response cleanup and short handshake timeout passed');

function advance(milliseconds){
  now+=milliseconds;
  for(const [id,timer] of [...timers])if(timer.at<=now){timers.delete(id);timer.callback();}
}
