import {readFile,mkdir,unlink,lstat,writeFile,rename,access} from 'node:fs/promises';
import {resolve,dirname,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {withStudioClient} from '../native/client.mjs';

const repo=dirname(dirname(fileURLToPath(import.meta.url)));
const [action,base,harness,studio]=process.argv.slice(2);
if(!base||!isAbsolute(base))throw Error('Provide an absolute account directory');
const home=resolve(base),config=join(home,'.toolpath-copilot','install.json');
const targets={Codex:'.agents',Claude:'.claude'};
const digest=text=>createHash('sha256').update(text).digest('hex');
const skillPath=name=>join(home,targets[name],'skills','toolpath-copilot','SKILL.md');
const kind='toolpath-copilot-install-v1';
await main();

async function main(){
  const raw=await optional(config);
  const old=raw?JSON.parse(raw):null;
  if(raw!==null&&(old?.kind!==kind||!old.skills||Object.keys(old.skills).some(k=>!Object.hasOwn(targets,k))))
    throw Error('Unrecognized installation record. Preserve it and resolve the conflict.');
  if(action==='uninstall'){
    if(!old){console.log('No installed integration.');return}
    if(relative(repo,old.repo))throw Error('Use the registered checkout to uninstall');
    const owned=Object.keys(old.skills);
    for(const name of owned)await verifySkill(name,old,true);
    for(const name of owned)await unlink(skillPath(name)).catch(e=>{if(e.code!=='ENOENT')throw e});
    await unlink(config);
    console.log('Removed managed skill files and registration. Checkout, projects and workshop preserved.');
    return;
  }
  if(action!=='install'&&action!=='doctor')throw Error('Unsupported action');
  if(action==='doctor'&&(!old||relative(repo,old.repo)))throw Error('Run install.ps1 from this checkout');
  const requested=harness==='Both'?Object.keys(targets):[harness];
  const names=new Set(Object.keys(old?.skills||{}));
  if(action==='install')for(const name of requested){
    if(!Object.hasOwn(targets,name))throw Error('Unknown harness');
    names.add(name);
  }
  const template=await readFile(join(repo,'skills/toolpath-copilot/SKILL.md'),'utf8');
  const text=template.trimEnd()+'\n\n## Local installation\n\n'+
    ['Checkout',repo,'Project script',join(repo,'project.ps1'),'Node',process.execPath,'Account root',home]
      .reduce((a,v,i)=>a+(i%2?' `'+v+'`\n':'- '+v),'')+'\nUse -UserRoot with the account root above if it differs from the current home.\n';
  const record={kind,repo,node:process.execPath,studio,skills:{}};
  for(const name of names){
    await verifySkill(name,old,action==='install');
    record.skills[name]=digest(text);
  }
  if(action==='doctor'&&JSON.stringify(old)!==JSON.stringify(record))throw Error('Installation has changed. Rerun install.ps1');
  await verifyMcp();
  if(action==='install'){
    for(const name of names)await replace(skillPath(name),text);
    await replace(config,JSON.stringify(record,null,2)+'\n');
  }
  console.log('Verified '+[...names].join(' and ')+' integration at '+home+'. MCP is registered per project.');
}

async function verifyMcp(){
  for(const file of ['scripts/new-cam-project.mjs','skills/makera-cam/SKILL.md','skills/makera-bulk-local-refinement/SKILL.md',
    'skills/makera-interactive-cam/assets/viewer.js','setup-guide/vendor/three.min.js','native/recovery/recover-generation.ps1'])
    await access(join(repo,file));
  process.env.MAKERA_STUDIO_EXE=studio;
  process.env.MAKERA_INTERACTIVE_ROOT=join(home,'.toolpath-copilot','probe');
  process.env.MAKERA_PROJECT_ROOT=process.env.MAKERA_INTERACTIVE_ROOT;
  process.env.MAKERA_EVENT_LOG=join(home,'.toolpath-copilot','logs','probe.jsonl');
  const tools=await withStudioClient(async client=>(await client.request('tools/list',{})).tools);
  for(const name of ['cam_project_status','inspect_cam_playback','sync_cam_studio'])
    if(!tools.some(t=>t.name===name))throw Error('Missing MCP tool '+name);
  console.log('Verified MCP handshake and '+tools.length+' tools without attaching to Studio.');
}

async function optional(path){
  try{
    const stat=await lstat(path);
    if(!stat.isFile())throw Error('Unexpected non-file '+path);
    return await readFile(path,'utf8');
  }catch(e){if(e.code==='ENOENT')return null;throw e}
}
async function verifySkill(name,old,allowMissing){
  const path=skillPath(name),text=await optional(path);
  if(text===null&&allowMissing)return;
  if(text===null||digest(text)!==old?.skills[name])throw Error('Missing, modified or unmanaged skill. Preserve it and resolve the conflict at '+path);
}
async function replace(path,content){
  await mkdir(dirname(path),{recursive:true});
  const tmp=path+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,content,{flag:'wx'});
  await rename(tmp,path);
}
