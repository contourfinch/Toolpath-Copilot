import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {access,copyFile,mkdir,readFile,realpath,readdir,rename,writeFile,lstat} from 'node:fs/promises';
import {resolve,dirname,join,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {homedir} from 'node:os';

const run=promisify(execFile),repo=fileURLToPath(new URL('../',import.meta.url));
export const digest=value=>createHash('sha256').update(value).digest('hex');
export const json=async path=>JSON.parse(await readFile(path,'utf8'));
export const exists=async path=>access(path).then(()=>true,()=>false);
export const encode=value=>JSON.stringify(value,null,2)+'\n';
export const workshopPath=()=>join(homedir(),'.makera-cam','workshop.json');
export const readProfile=async()=>await exists(workshopPath())?json(workshopPath()):{};
const stateFile='data/project.json';
// Invalidate published MCP results and derived checks together. Raw sweeps stay reusable.
export const playbackVersion=4;

export async function atomic(path,content){
  await mkdir(dirname(path),{recursive:true});
  const tmp=path+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,content,{flag:'wx'});
  await rename(tmp,path);
}

export async function localFile(root,file){
  const path=await realpath(resolve(root,file)),part=relative(await realpath(root),path);
  if(!part||part==='..'||part.startsWith('..'+sep)||isAbsolute(part))throw Error('Use a file inside this project');
  return path;
}

export async function viewData(kind,path,sha){
  const python=process.env.MAKERA_PYTHON||join(repo,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const {stdout}=await run(python,['-m','scripts.interactive_view',kind,path,sha],
    {cwd:repo,windowsHide:true,timeout:180000,maxBuffer:160*1024*1024,env:{...process.env,PYTHONUTF8:'1'}});
  return JSON.parse(stdout);
}

export async function asset(root,data){
  const raw=JSON.stringify(data),id=digest(raw);
  const target=join(root,'artifacts','views',id+'.js');
  if(!await exists(target)){
    const packed=gzipSync(raw,{level:3}).toString('base64');
    await atomic(target,'window.camAsset("'+id+'","'+packed+'");\n');
  }
  return id;
}

export async function initialize(root,{source_step_path,name,brief_path}){
  if(!isAbsolute(root)||!isAbsolute(source_step_path)||!/\.(step|stp)$/i.test(source_step_path))throw Error('Use absolute project and STEP paths');
  await mkdir(root,{recursive:true});
  if((await readdir(root)).length)throw Error('Initialize only an empty, dedicated project directory');
  const source=await readFile(source_step_path),sha=digest(source);
  const mesh=await viewData('model',source_step_path,sha);
  const brief=brief_path?await readFile(brief_path,'utf8'):null;
  for(const dir of ['input','projects','artifacts','dashboard','tmp','data'])await mkdir(join(root,dir));
  await writeFile(join(root,'input','model.step'),source,{flag:'wx'});
  if(brief)await writeFile(join(root,'input','brief.md'),brief,{flag:'wx'});
  await writeFile(join(root,'.gitignore'),'/tmp/\n/artifacts/\n/dashboard/\n/.codex/\n/.mcp.json\n/.agents/\n/.claude/\n/AGENTS.md\n/CLAUDE.md\n/cam.cmd\n');
  await writeFile(join(root,'.gitattributes'),'*.mks binary\n*.step binary\n');
  await git(root,'init','--initial-branch=main');
  await installViewer(root);
  const profile=await readProfile();
  const state={version:1,id:randomUUID(),name,source:sha,model:await asset(root,mesh),bounds:mesh.bounds,
    faces:mesh.faces.length,profile,preferences:{mode:'collaborative',simulation:'phase',
    analysis:'ask',guide:'ask',optimization:'ask',...profile.defaults},setup:'top',phase:'Configure',plan:[],features:[],decisions:[],
    setups:{},simulations:[],recordings:[],risks:[],trials:[]};
  await writeState(root,state);
  return checkpoint(root,state,{message:'Import source model'});
}

export async function installViewer(root){
  const dir=join(root,'dashboard');
  await mkdir(dir,{recursive:true});
  for(const file of ['index.html','dashboard.css','viewer.js'])
    await copyFile(join(repo,'skills/makera-interactive-cam/assets',file),join(dir,file));
  for(const file of ['three.min.js','three.LICENSE'])
    await copyFile(join(repo,'setup-guide/vendor',file),join(dir,file));
}

export async function readState(root){
  if(!isAbsolute(root)||!(await lstat(join(root,'.git'))).isDirectory())throw Error('Expected dedicated interactive Git project');
  for(const name of ['data','input','projects','dashboard','artifacts','tmp']){
    const dir=join(root,name);
    if(await exists(dir))await localFile(root,dir);
  }
  const state=await json(await localFile(root,stateFile));
  if(state.version!==1||!state.id||!state.source)throw Error('Unsupported project');
  if(digest(await readFile(await localFile(root,'input/model.step')))!==state.source)throw Error('STEP changed. Start a separate project.');
  return state;
}

export async function writeState(root,state){
  await atomic(join(root,stateFile),encode(state));
}

// Reorient the incoming snapshot via STEP space. Never infer a transfer from
// adjacent setup names, or use a subsequent operation's stock as input.
export async function placementRows(root,state){
  const layouts=Object.entries(state.setups);
  const legacy=layouts.some(([,s])=>s.origin_mode==null&&s.file&&!s.dirty);
  const origins=legacy?await viewData('origins',root,state.source).catch(()=>({})):{};
  const rows=[];
  for(const [key,layout] of layouts){
    const ops=layout.operations;
    const dims=['length','width','height'].map(axis=>layout.stock?.[axis]);
    if(!dims.every(v=>Number.isFinite(v)&&v>0)||layout.matrix?.length!==16||
      layout.stock_shape&&layout.stock_shape!=='rectangular')continue;
    const row=state.simulations.filter(s=>s.setup===key&&s.ids?.length&&s.ids.every((id,i)=>
      ops[i]?.id===id&&ops[i].side==='top'&&(!s.fingerprints||s.fingerprints[i]===ops[i].fingerprint)))
      .sort((a,b)=>Number(!!b.stale)-Number(!!a.stale)||a.ids.length-b.ids.length).at(-1);
    if(!row)continue;
    try{
      const raw=await readFile(await localFile(root,row.file));
      if(digest(raw)!==row.hash)continue;
      const rec=JSON.parse(raw);
      if(rec.sha256!==row.columns||rec.source_sha256!==state.source||rec.rotary_stock||rec.stock_mode==='rotary'||
        rec.source_to_world_column_major.some((x,i)=>Math.abs(x-layout.matrix[i])>1e-5)||
        rec.engine_bounds_mm.max.some((x,i)=>Math.abs(x-dims[i])>1e-4))continue;
      const seed=rec.seed;
      const incoming=seed?.applied===1&&!seed.error&&seed.prepared_sha256===seed.readback_sha256
        ?state.simulations.findLast(r=>r.columns===seed.source_sha256):null;
      const origin=layout.origin_mode??origins[key];
      rows.push({key,dims,origin,after:row.model,before:incoming?.model,from:incoming?.setup,
        blank:!seed,through:row.ids.length,historical:!!row.stale,incomingHistorical:!!incoming?.stale});
    }catch(error){console.error('Placement unavailable:',key,error.message)}
  }
  return rows;
}

export async function publish(root,state){
  const head=await git(root,'rev-parse','--short','HEAD');
  const compact=s=>{
    const {name,model,bounds,setup,phase,features,plan,simulations,recordings,analysis,risks,source}=s;
    const setups=Object.fromEntries(Object.entries(s.setups).map(([k,v])=>[k,{...v,details:undefined}]));
    return {name,model,bounds,setup,phase,features,plan,simulations,recordings,analysis,risks,source,setups};
  };
  let replayData={};
  if(state.simulations.length){
    try{replayData=await (await import('./interactive-replay.mjs')).replay(root,state)}
    catch(error){console.error('Optional removal analysis unavailable:',error.message)}
  }
  const placements=state.simulations.length?await placementRows(root,state):[];
  const manifest={...compact(state),replay:replayData,placements,head,assessment_version:playbackVersion,assessment_state:digest(JSON.stringify(state))};
  await atomic(join(root,'dashboard/manifest.js'),'window.camProject='+JSON.stringify(manifest)+';\n');
  return {dashboard:join(root,'dashboard/index.html'),head};
}

async function git(root,...args){
  const env={...process.env};
  for(const key of Object.keys(env))if(key.startsWith('GIT_'))delete env[key];
  const {stdout}=await run('git',['-c','user.name=Local CAM','-c','user.email=cam@localhost',
    '-c','commit.gpgSign=false','-c','core.hooksPath='+join(root,'.git','disabled-hooks'),...args],
    {cwd:root,env,windowsHide:true,maxBuffer:32*1024*1024});
  return stdout.trim();
}

export async function history(root){
  const log=await git(root,'log','--all','-40','--format=%h %s');
  return {branch:await git(root,'branch','--show-current'),history:log.split('\n'),
    pending:await git(root,'status','--porcelain','--untracked-files=normal')};
}

export async function checkpoint(root,state,{message,branch}){
  if(await git(root,'diff','--cached','--name-only'))throw Error('Resolve staged changes before a checkpoint');
  if(branch)await git(root,'switch','-c',branch);
  const paths=['.gitignore','.gitattributes','input/model.step',stateFile];
  if(await exists(join(root,'input/brief.md')))paths.push('input/brief.md');
  for(const [id,setup] of Object.entries(state.setups)){
    if(!setup.file)continue;
    if(setup.file!=='projects/'+id+'.mks'||!validSetup(id)||
      digest(await readFile(await localFile(root,setup.file)))!==setup.sha256)throw Error('Saved project changed outside the session. Reconcile before checkpointing.');
    paths.push(setup.file);
  }
  await git(root,'add','--',...paths);
  if(await git(root,'diff','--cached','--name-only'))await git(root,'commit','-m',message,'--',...paths);
  return {...await publish(root,state),branch:await git(root,'branch','--show-current'),
    unsaved_setups:Object.keys(state.setups).filter(id=>state.setups[id].dirty)};
}

export const validSetup=id=>/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(id)&&!Object.hasOwn(Object.prototype,id);

export async function revision(root,state,ref){
  if(ref==='current')return {label:'Working copy',state};
  if(!/^(?:[a-f0-9]{7,40}|HEAD)$/.test(ref))throw Error('Use a local commit hash or HEAD');
  const hash=await git(root,'rev-parse','--verify',ref+'^{commit}');
  const saved=JSON.parse(await git(root,'show',hash+':'+stateFile));
  if(saved.id!==state.id||saved.source!==state.source)throw Error('Different job or STEP');
  return {label:hash.slice(0,9),state:saved,hash};
}

export async function restore(root,state,ref){
  if(ref==='current'||(await history(root)).pending)throw Error('Checkpoint pending changes first. Restore a committed revision only.');
  const rev=await revision(root,state,ref);
  if(Object.values(rev.state.setups).some(s=>s.dirty))throw Error('This revision has unsaved operations. Select a saved checkpoint.');
  await git(root,'switch','-c','restore-'+randomUUID().slice(0,10),rev.hash);
  const saved=await readState(root);
  return {...await publish(root,saved),...await history(root),studio_reloaded:false,
    projects:Object.values(saved.setups).map(s=>s.file).filter(Boolean)};
}
