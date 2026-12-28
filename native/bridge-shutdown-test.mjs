import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile('native/mcp-server.mjs','utf8');
await main();

async function main(){
 const transient=fixture([busy(),busy(),null]);
 await transient.context.disconnectBridge();
 assert.deepEqual(transient.calls,['shutdown','shutdown','shutdown','unload','detach','release']);
 assert.equal(transient.context.bridge,null);
 const blocked=fixture(Array(20).fill(busy()));
 await assert.rejects(blocked.context.disconnectBridge(),/cannot detach yet/);
 assert(blocked.context.bridge,'Busy bridge ownership must remain retained');
 assert(blocked.calls.every(call=>call==='shutdown'),'Never unload or release after shutdown refuses');
 const unknown=fixture([new Error('Unsupported restore state')]);
 await assert.rejects(unknown.context.disconnectBridge(),/Unsupported restore/);
 assert.deepEqual(unknown.calls,['shutdown']);
 assert(unknown.context.bridge);
 const destroyed=fixture([]);destroyed.context.bridge.script.isDestroyed=true;
 await assert.rejects(destroyed.context.disconnectBridge(),/destroyed before safe shutdown/);
 assert.deepEqual(destroyed.calls,[]);
 const detached=fixture([]);detached.context.bridge.session.isDetached=()=>true;
 await assert.rejects(detached.context.disconnectBridge(),/detached before verified shutdown/);
 assert.deepEqual(detached.calls,[]);
 console.log('Bridge shutdown: transient Qt busy retries safely; refusal, unknown failure, destroyed script and external detach retain ownership without forced unload');
}
function busy(){return new Error('Studio is still handling a Qt event; native bridge cannot detach yet');}
function fixture(results){
 const calls=[];let clock=0;
 const active={script:{isDestroyed:false,exports:{async shutdown(){calls.push('shutdown');clock+=5000;const result=results.shift();if(result)throw result;}},async unload(){calls.push('unload');}},session:{isDetached:()=>false,async detach(){calls.push('detach');}},async release(){calls.push('release');}};
 const context=vm.createContext({bridge:active,Date:{now:()=>clock},setTimeout(callback,milliseconds){clock+=milliseconds;callback();}});
 for(const name of ['disconnectBridge','waitForSafeBridgeShutdown']){const start=source.indexOf(`async function ${name}(`);const marker=name==='disconnectBridge'?'\nasync function waitForSafeBridgeShutdown':'\nif (process.argv';const end=source.indexOf(marker,start+1);vm.runInContext(source.slice(start,end),context);}
 return {context,calls};
}
