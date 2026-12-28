import {mkdir,readFile,realpath,readdir,lstat} from 'node:fs/promises';
import {basename,dirname,join,resolve,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkCamEnvironment} from './check-cam.mjs';
import {initialize,installViewer,readState,publish,encode,atomic,digest} from '../native/interactive-store.mjs';

const repo=dirname(dirname(fileURLToPath(import.meta.url)));

async function main(){
  const [folder,source,brief]=process.argv.slice(2);
  if(!folder||!source)throw Error('Use npm run cam:new -- <empty-folder> <STEP> [brief.md] or <existing-folder> --refresh');
  const root=resolve(folder);
  await mkdir(root,{recursive:true});
  const part=relative(await realpath(repo),await realpath(root));
  if(!isAbsolute(part)&&!part.startsWith('..'+sep))throw Error('Choose a project folder outside the development repository');
  const env=await checkCamEnvironment(process.env,{install:true});
  if(source==='--refresh'){
    await readState(root);
    await installViewer(root);
    await publish(root,await readState(root));
  }else await initialize(root,{name:basename(root),source_step_path:resolve(source),brief_path:brief?resolve(brief):undefined});
  await harness(root,env);
  console.log('Interactive project ready. Open '+root+'\n'+join(root,'dashboard/index.html'));
}

async function harness(root,env){
  const paths={MAKERA_STUDIO_EXE:env.MAKERA_STUDIO_EXE,MAKERA_PYTHON:env.MAKERA_PYTHON,
    MAKERA_INTERACTIVE_ROOT:root,MAKERA_PROJECT_ROOT:root,MAKERA_EVENT_LOG:join(root,'artifacts/studio-events.jsonl')};
  const command=process.execPath,args=[join(repo,'native/mcp-server.mjs')];
  const config={command,args,env:paths};
  const toml=['[mcp_servers.makera]','command = '+JSON.stringify(command),'args = '+JSON.stringify(args),
    'tool_timeout_sec = 900','[mcp_servers.makera.env]',...Object.entries(paths).map(([k,v])=>k+' = '+JSON.stringify(v))];
  const generated=new Map([
    ['.codex/config.toml',toml.join('\n')+'\n'],
    ['.mcp.json',encode({mcpServers:{makera:config}})]
  ]);
  for(const name of ['makera-interactive-cam','makera-cam','makera-bulk-local-refinement']){
    const base=join(repo,'skills',name);
    for(const rel of await readdir(base,{recursive:true})){
      if(rel.split(sep)[0]==='assets'||!(await lstat(join(base,rel))).isFile())continue;
      generated.set(['.agents','skills',name,...rel.split(sep)].join('/'),await readFile(join(base,rel)));
    }
  }
  const instructions=await readFile(join(repo,'skills/makera-interactive-cam/project.md'),'utf8');
  for(const name of ['AGENTS.md','CLAUDE.md'])generated.set(name,instructions);
  if(process.platform==='win32'){
    const cmd='@echo off\r\n"'+command+'" "'+join(repo,'scripts/interactive-client.mjs')+'" "%~dp0." %*\r\n';
    generated.set('cam.cmd',cmd);
  }
  await saveIntegration(root,generated);
}

async function existing(root,name){
  let path=root;
  for(const part of name.split('/')){
    path=join(path,part);
    const info=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e});
    if(!info)return null;
    if(info.isSymbolicLink())throw Error('Refusing to update a linked project path '+path);
  }
  return readFile(path);
}

async function saveIntegration(root,generated){
  const manifest='.agents/makera-files.json';
  const prior=await existing(root,manifest);
  const known=prior?JSON.parse(prior):{};
  const next={};
  const changed=[];
  for(const [name,value] of generated){
    const old=await existing(root,name);
    next[name]=digest(value);
    if(!old||digest(old)===next[name]||digest(old)===known[name])continue;
    if(prior)throw Error('Preserve local edits before refreshing '+name);
    changed.push([name,old]);
  }
  // Existing projects predate the file manifest. Keep an ignored recovery
  // copy of their generated files before a first refresh.
  if(changed.length){
    const backup=join(root,'artifacts','previous-integration-'+Date.now());
    for(const [name,old] of changed)await atomic(join(backup,name),old);
    console.log('Previous integration files saved in '+backup);
  }
  for(const [name,value] of generated)await atomic(join(root,name),value);
  await atomic(join(root,manifest),encode(next));
}
await main();
