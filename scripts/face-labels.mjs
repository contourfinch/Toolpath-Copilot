import {homedir} from 'node:os';
import {readFile,mkdir,writeFile,open,unlink,rename} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {buildHoverScene} from '../native/hover-picking.mjs';
import {createHoverOverlay} from '../native/hover-overlay.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const sessions=join(homedir(),'.toolpath-copilot/logs/face-labels'),activeFile=join(sessions,'active.json');

async function main(){
  const {positionals,values}=parseArgs({allowPositionals:true,options:{colors:{type:'boolean'},'ids-only':{type:'boolean'},limit:{type:'string'},all:{type:'boolean'}}});
  const action=positionals[0];
  if(action==='worker'){await runWorker(positionals[1]);return;}
  if(!['on','off'].includes(action)||values.colors&&values['ids-only']||values.all&&values.limit!==undefined)throw new Error('Usage: npm run studio:face-labels -- on [--colors|--ids-only] [--limit N|--all] | off');
  const limit=values.limit!==undefined?Number(values.limit):null;
  if(values.limit!==undefined&&(!Number.isInteger(limit)||limit<1||limit>1000))throw new Error('--limit must be 1..1000');
  await mkdir(sessions,{recursive:true});
  const active=await readJson(activeFile);
  if(action==='off'){await stopLabels(active);return;}
  if(active&&alive(active.pid)){
    if(values.colors||values['ids-only']||values.all||values.limit!==undefined){
      const path=join(active.directory,'control.json'),control=await readJson(path);
      await save(path,{...control,...(values.colors||values['ids-only']?{colored:!!values.colors}:{}),
        ...(values.all||values.limit!==undefined?{limit}:{} )});
      console.log('Label display updated. Activate Studio to compare the view.');
    }else console.log(`Face labels already running. Status: ${join(active.directory,'status.json')}`);
    return;
  }
  await startLabels(!!values.colors,limit);
}

async function startLabels(colored,limit){
  const directory=join(sessions,new Date().toISOString().replace(/[:.]/g,'-'));
  await mkdir(directory);await save(join(directory,'control.json'),{enabled:true,colored,limit});
  const log=await open(join(directory,'worker.log'),'a');
  let child;
  try{
    child=spawn(process.execPath,[fileURLToPath(import.meta.url),'worker',directory],{cwd:root,env:process.env,detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    await save(activeFile,{pid:child.pid,directory});child.unref();
  }finally{await log.close();}
  for(let i=0;i<100;i++){
    const status=await readJson(join(directory,'status.json'));
    if(status?.status==='failed')throw new Error(status.error);
    if(status&&status.status!=='starting'){console.log(`Face IDs enabled. Activate Studio and rotate/zoom normally.\nStatus and unplaced IDs: ${directory}\nDisable: npm run studio:face-labels -- off`);return;}
    if(!alive(child.pid))throw new Error(`Label worker exited; inspect ${join(directory,'worker.log')}`);
    await delay(100);
  }
  console.log(`Face labels are starting. Inspect ${join(directory,'status.json')} for readiness.`);
}

async function stopLabels(active){
  if(!active||!alive(active.pid)){console.log('Face labels are off.');return;}
  await save(join(active.directory,'control.json'),{enabled:false});
  for(let i=0;i<100;i++){
    const status=await readJson(join(active.directory,'status.json'));
    if(status?.status==='stopped'||!alive(active.pid)){console.log('Face labels disabled; Studio connection released.');return;}
    await delay(100);
  }
  console.log(`Stop requested; clean detach is pending. Inspect ${join(active.directory,'status.json')}`);
}

async function runWorker(directory){
  if(!directory)throw new Error('Missing label session directory');
  let stopping=false;
  const stop=()=>{stopping=true;};process.on('SIGINT',stop);process.on('SIGTERM',stop);
  const statusPath=join(directory,'status.json');
  await save(statusPath,{status:'starting'});
  try{
    const {withDebugBridge}=await import('../native/mcp-server.mjs');
    const extension=await readFile(new URL('../native/hover-debug.js',import.meta.url),'utf8');
    await withDebugBridge(async api=>{
      let scene=buildHoverScene(await api.hoversnapshot()),pending='',settled=0,lastLayout=null,lastStatus='';
      const overlay=createHoverOverlay(directory);
      await save(statusPath,{status:'ready',note:'Activate Studio to display labels; labels show native IDs, not feature classifications.'});
      try{
        while(!stopping){
          const control=await readJson(join(directory,'control.json'));if(!control?.enabled)break;
          const frame=await api.hoverframe();
          if(frame.status==='camera_animating'||frame.simulation_active){await overlay.clear();await delay(250);continue;}
          const signature=scene.snapshot.inventory.models.map(m=>[m.id,m.group_ids]);
          if(JSON.stringify(signature)!==JSON.stringify(frame.model_signature)||scene.snapshot.inventory.setup.side!==frame.setup){
            await overlay.clear();scene=buildHoverScene(await api.hoversnapshot());overlay.reset();pending='';lastLayout=null;continue;
          }
          const view=JSON.stringify([frame.camera,frame.viewport.width,frame.viewport.height,frame.visible_model_ids]);
          if(view!==pending){pending=view;settled=Date.now();await overlay.clear();}
          else if(Date.now()-settled>=150){
            const layout=await overlay.labels(scene,frame,{colored:!!control.colored,limit:control.limit??null});
            if(layout&&layout!==lastLayout){await save(join(directory,'labels.json'),layout);lastLayout=layout;}
            const status=layout?{status:'visible',style:control.colored?'colors':'ids-only',visible_faces:layout.visible_face_count,labels:layout.placed_count,not_placed:layout.omitted.length,filtered:layout.filtered_count}:{status:'ready',note:'Activate Studio to display labels.'};
            if(JSON.stringify(status)!==lastStatus){await save(statusPath,status);lastStatus=JSON.stringify(status);}
          }
          await delay(250);
        }
      }finally{await overlay.close();}
    },extension);
    await save(statusPath,{status:'stopped',detached:true});
  }catch(error){await save(statusPath,{status:'failed',error:error.message});throw error;}
  finally{
    process.off('SIGINT',stop);process.off('SIGTERM',stop);
    const active=await readJson(activeFile);if(active?.pid===process.pid)await unlink(activeFile).catch(e=>{if(e.code!=='ENOENT')throw e;});
  }
}

async function readJson(path){try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function save(path,value){const temp=path+`.${process.pid}.tmp`;await writeFile(temp,JSON.stringify(value,null,2)+'\n');await rename(temp,path);}
function alive(pid){try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}}

main().catch(error=>{console.error(error.message);process.exitCode=1;});
