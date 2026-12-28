// Harness fallback for a local project whose MCP config has not been loaded.
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {withStudioClient} from '../native/client.mjs';

const [path,tool,input]=process.argv.slice(2);
const root=resolve(path);
const {mcpServers:{makera}}=JSON.parse(await readFile(join(root,'.mcp.json'),'utf8'));
if(makera.env.MAKERA_INTERACTIVE_ROOT!==root)throw Error('Refresh the launcher after moving this project');
Object.assign(process.env,makera.env);
const args=input?JSON.parse((await readFile(resolve(root,input),'utf8')).replace(/^\uFEFF/,'')):{};
const value=await withStudioClient(async client=>{
  if(tool==='tools')return (await client.request('tools/list',{})).tools.filter(t=>!input||args.names.includes(t.name));
  if(tool==='sequence'){
    if(!Array.isArray(args)||!args.length||args.length>32)throw Error('Provide 1 to 32 ordered calls');
    const results=[];
    for(const entry of args){
      const value=await client.tool(entry.tool,entry.args??{});
      results.push({tool:entry.tool,value});
      if(value.pending||value.completed===false||value.requires_review||value.motion_review?.requires_review||
          value.dashboard_warning||value.dashboard_warnings?.length||value.wait_timed_out)break;
    }
    return results;
  }
  return client.tool(tool,args);
});
console.log(JSON.stringify(value,null,2));
