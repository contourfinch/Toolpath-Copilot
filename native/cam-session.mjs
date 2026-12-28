// Optional, per-evaluation local transport. Programs run in the agent's own
// shell. The MCP process never evaluates scripts or launches a shell.
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';

const excluded=new Set(['disconnect_studio','get_pcb_profile','enable_generation_recovery','resume_generation_recovery']);
const denied=message=>({isError:true,content:[{type:'text',text:message}]});

export function camSession(key){
  const tools=new Map();
  let owner,active=0,server,closing=false;
  return {register,listen,close};

  function register(name,config,callback){
    const invoke=async(...args)=>{
      active++;
      try{return await callback(...args);}
      finally{active--;}
    };
    if(key&&!excluded.has(name))tools.set(name,{schema:config.inputSchema,invoke});
    return (...args)=>owner&&name!=='get_studio_events'
      ?denied('The active CAM program owns this session. Wait for it to finish.')
      :invoke(...args);
  }

  async function listen(){
    if(!key)return;
    if(!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid CAM session');
    const id='makera-'+key.slice(0,32);
    const path=process.platform==='win32'?'\\\\.\\pipe\\'+id:join(tmpdir(),id+'.sock');
    server=createServer(socket=>void accept(socket).catch(()=>socket.destroy()));
    server.listen(path);
    await once(server,'listening');
  }

  async function accept(socket){
    socket.on('error',()=>{});
    socket.setTimeout(15000,()=>socket.destroy());
    const lines=createInterface({input:socket,crlfDelay:Infinity});
    try{
      for await(const line of lines){
        if(closing||line.length>4_194_304)break;
        const request=JSON.parse(line);
        if(owner!==socket){
          if(request.key!==key.slice(32))break;
          if(owner||active){socket.end('{"error":"Studio busy. Wait and inspect state."}\n');return;}
          owner=socket;
          socket.setTimeout(0);
          socket.write('{"ready":true}\n');
          continue;
        }
        const reply=await dispatch(request);
        socket.write(JSON.stringify(reply)+'\n');
        if(reply.error)break;
      }
    }finally{
      if(owner===socket)owner=null;
      lines.close();socket.end();
    }
  }

  async function dispatch({tool,args,check}){
    const entry=tools.get(tool);
    if(!entry)return {error:'Unknown or unavailable CAM tool '+tool};
    try{
      const data=await entry.schema.parseAsync(args);
      if(check)return {value:{valid:true}};
      const result=await entry.invoke(data);
      if(result.isError)return {error:result.content[0]?.text??'MCP failure',value:result.structuredContent};
      return {value:result.structuredContent??JSON.parse(result.content[0].text)};
    }catch(error){return {error:error.message};}
  }

  function close(){
    closing=true;
    server?.close();
    owner?.destroy();
  }
}
