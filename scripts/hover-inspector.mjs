import {homedir} from 'node:os';
import {readFile,mkdir,writeFile,appendFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {emitKeypressEvents} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {withDebugBridge} from '../native/mcp-server.mjs';
import {buildHoverScene,pickHoverFace,describeHover,summarizeHover} from '../native/hover-picking.mjs';
import {createHoverOverlay} from '../native/hover-overlay.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));

async function main() {
  const {values}=parseArgs({options:{once:{type:'boolean'},check:{type:'boolean'},'no-overlay':{type:'boolean'}}});
  const extension=await readFile(new URL('../native/hover-debug.js',import.meta.url),'utf8');
  let stopping=false;
  const stop=()=>{stopping=true;};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try {
    await withDebugBridge(async api=>{
      const scene=await loadScene(api);
      if(stopping)return;
      if(values.check){await checkPicking(api,scene);return;}
      if(values.once){const frame=await api.hoverframe();console.log(JSON.stringify(sample(scene,frame),null,2));return;}
      if(!process.stdin.isTTY)throw new Error('Run interactively in a terminal, or use --once / --check');
      await watchHover(api,scene,()=>stopping,!values['no-overlay']);
    },extension);
    console.log('Detached from Studio.');
  } finally {process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}

async function loadScene(api) {
  console.log('Reading Studio model geometry (once; R refreshes it)...');
  return buildHoverScene(await api.hoversnapshot());
}

async function checkPicking(api,scene) {
  const frame=await api.hoverframe(),hits=[];
  for(const x of [.25,.5,.75])for(const y of [.25,.5,.75]){
    const hit=pickHoverFace(scene,frame,[frame.viewport.width*x,frame.viewport.height*y]);
    if(hit)hits.push({normalized_pixel:[x,y],mesh_id:hit.mesh_id,face_id:hit.face_id,point:hit.point_world_mm});
  }
  if(!hits.length)throw new Error('No faces hit in the viewport test grid; frame the model and retry');
  console.log(JSON.stringify({status:'picking_grid_checked',mesh_count:scene.meshes.length,frame,hits},null,2));
}

function sample(scene,frame) {
  if(frame.status==='camera_animating')return {status:'camera_animating'};
  if(frame.simulation_active)return {status:'unsupported_preview',reason:'Exit Preview; this inspector targets imported CAD geometry, not simulated stock.'};
  if(!frame.cursor.inside)return {status:'outside_viewport'};
  return describeHover(scene,pickHoverFace(scene,frame),frame);
}

async function watchHover(api,initialScene,stopping,overlayEnabled) {
  const directory=join(homedir(),'.toolpath-copilot/logs/hover-debug',new Date().toISOString().replace(/[:.]/g,'-'));
  await mkdir(directory,{recursive:true});
  console.log(`Hover over the CAD model in Studio. Compact records are printed on face changes.\nSPACE pause/resume | R reload | ENTER repeat | F full details | Q / Ctrl+C quit cleanly\nLatest full record: ${join(directory,'current.json')}\n${overlayEnabled?'Colored face + ID overlay enabled; activate Studio to see it.':'Overlay disabled.'}\nOne connection only; keep other MCP agents disconnected.`);
  const controls=installKeys();
  const overlay=overlayEnabled?createHoverOverlay(directory):null;
  let scene=initialScene,lastKey='',lastRecord=null;
  try {
    while(!controls.stop&&!stopping()) {
      if(controls.refresh){await overlay?.clear();scene=await loadScene(api);controls.refresh=false;lastKey='';overlay?.reset();}
      if(!controls.paused){
        const frame=await api.hoverframe();
        const setup=scene.snapshot.inventory.setup.side;
        const models=scene.snapshot.inventory.models.map(m=>[m.id,m.group_ids]);
        let record;
        if(frame.status==='camera_animating')record={status:'camera_animating'};
        else if(JSON.stringify(models)!==JSON.stringify(frame.model_signature)||setup!==frame.setup)
          record={status:'refresh_required',reason:'Model or machining side changed. Press R to refresh.'};
        else record=sample(scene,frame);
        const key=`${record.status}:${record.mesh_id??''}:${record.face_id??''}`;
        lastRecord=record;
        await overlay?.update(scene,record,frame);
        if(key!==lastKey){
          lastKey=key;
          console.log(JSON.stringify(summarizeHover(record),null,2));
          await writeFile(join(directory,'current.json'),JSON.stringify(record,null,2)+'\n');
          await appendFile(join(directory,'events.jsonl'),JSON.stringify(record)+'\n');
        }
      }else await overlay?.clear();
      if(controls.repeat&&lastRecord){console.log(JSON.stringify(summarizeHover(lastRecord),null,2));controls.repeat=false;}
      if(controls.full&&lastRecord){console.log(JSON.stringify(lastRecord,null,2));controls.full=false;}
      await delay(200);
    }
  } finally {controls.close();await overlay?.close();}
}

function installKeys() {
  const state={stop:false,paused:false,refresh:false,repeat:false,full:false};
  emitKeypressEvents(process.stdin);process.stdin.setRawMode(true);process.stdin.resume();
  const onKey=(_,key={})=>{
    if(key.name==='q'||key.ctrl&&key.name==='c')state.stop=true;
    if(key.name==='space'){state.paused=!state.paused;console.log(state.paused?'Paused.':'Resumed.');}
    if(key.name==='r')state.refresh=true;
    if(key.name==='f')state.full=true;
    if(key.name==='return')state.repeat=true;
  };
  const stop=()=>{state.stop=true;};
  process.stdin.on('keypress',onKey);process.once('SIGINT',stop);process.once('SIGTERM',stop);
  state.close=()=>{process.stdin.off('keypress',onKey);process.off('SIGINT',stop);process.off('SIGTERM',stop);process.stdin.setRawMode(false);process.stdin.pause();};
  return state;
}

main().catch(error=>{console.error(error.message);process.exitCode=1;});
