import {spawn} from 'node:child_process';
import {writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {renderFaceIds,faceMask} from './hover-visualization.mjs';
import {layoutFaceLabels,limitFaceLabels} from './face-labels.mjs';
import {colorFaceLabels,coloredFaceMask} from './face-colors.mjs';

export function createHoverOverlay(directory){
  const path=join(directory,'overlay.json');
  const child=spawn('powershell.exe',['-NoProfile','-STA','-File',fileURLToPath(new URL('./hover-overlay.ps1',import.meta.url)),'-StatePath',path,'-ParentId',String(process.pid)],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  child.stderr.on('data',data=>console.error('Overlay:',String(data).trim()));
  child.on('error',error=>console.error('Overlay unavailable:',error.message));
  const colors=new Map(),palette=[[255,90,70],[60,190,255],[255,180,40],[190,95,255],[50,230,150],[245,95,200]];
  let cachedScene=null,cachedView='',buffer=null,lastMask='',version=0,maskPath='',hidden=false;
  let labelScene=null,labelView='',layout=null,lastLabelState='',labelBuffer=null,baseLayout=null,labelStyle='',labelMask='';
  const labelColorCache=new Map();
  return {update,labels,clear,reset:()=>{cachedView='';lastMask='';labelView='';},close};

  async function labels(scene,frame,{colored=false,limit=null}={}){
    if(!frame.foreground_studio){await clear();return null;}
    const view=JSON.stringify([frame.camera,frame.viewport.width,frame.viewport.height,frame.visible_model_ids]);
    if(labelScene!==scene||labelView!==view){
      labelBuffer=renderFaceIds(scene,frame,2400);baseLayout=layoutFaceLabels(labelBuffer,frame.viewport);
      labelScene=scene;labelView=view;labelStyle='';
    }
    const style=JSON.stringify([colored,limit]);
    if(labelStyle!==style){
      const limited=limitFaceLabels(baseLayout,limit);
      layout=colored?colorFaceLabels(labelBuffer,limited,labelColorCache):limited;
      labelStyle=style;version++;lastLabelState='';
      if(colored){
        labelMask=join(directory,`label-mask-${version%2}.bgra`);
        const allowed=new Set([...layout.labels,...layout.omitted].map(e=>`${e.mesh_id}:${e.face_id}`));
        await atomicWrite(labelMask,coloredFaceMask(labelBuffer,labelColorCache,72,allowed));
      }
    }
    const state=JSON.stringify({visible:true,mode:'labels',colored,version,owner:frame.viewport.owner,
      ...(colored?{mask:labelMask,pixel_width:labelBuffer.width,pixel_height:labelBuffer.height}:{}),
      width:frame.viewport.width,height:frame.viewport.height,labels:layout.labels,
      label:`Face IDs${colored?' + colors':''}: ${layout.placed_count}/${layout.visible_face_count} visible | ${layout.omitted.length} not placed${layout.filtered_count?` | ${layout.filtered_count} filtered`:''}`});
    if(hidden||state!==lastLabelState){await atomicWrite(path,state);lastLabelState=state;hidden=false;}
    return layout;
  }

  async function update(scene,record,frame){
    if(record.status!=='face'||!frame.foreground_studio){await clear();return;}
    const view=JSON.stringify([frame.camera,frame.viewport.width,frame.viewport.height,frame.visible_model_ids]);
    if(cachedScene!==scene||cachedView!==view){buffer=renderFaceIds(scene,frame);cachedScene=scene;cachedView=view;lastMask='';}
    const key=`${record.mesh_id}:${record.face_id}`;
    if(!colors.has(key))colors.set(key,palette[Math.floor(Math.random()*palette.length)]);
    if(lastMask!==key){
      version++;maskPath=join(directory,`mask-${version%2}.bgra`);
      await atomicWrite(maskPath,faceMask(buffer,key,colors.get(key)));lastMask=key;
    }
    const [x,y]=frame.cursor.local;
    await atomicWrite(path,JSON.stringify({visible:true,version,mask:maskPath,pixel_width:buffer.width,pixel_height:buffer.height,
      owner:frame.viewport.owner,width:frame.viewport.width,height:frame.viewport.height,
      label:`Face ${record.face_id} | ${record.face.surface.type} | ${record.mesh_id.slice(0,6)}`,label_x:x+15,label_y:y+18}));
    hidden=false;
  }

  async function clear(){if(!hidden){await atomicWrite(path,JSON.stringify({visible:false}));hidden=true;}}
  async function close(){
    if(child.exitCode!==null||child.signalCode!==null)return;
    await atomicWrite(path,JSON.stringify({closed:true}));
    await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(1500)]);
    if(child.exitCode===null&&child.signalCode===null)child.kill();
  }
}

async function atomicWrite(path,data){
  const temporary=path+'.tmp';await writeFile(temporary,data);
  for(let attempt=0;;attempt++){
    try{await rename(temporary,path);return;}
    catch(error){if(!['EPERM','EACCES'].includes(error.code)||attempt>=3)throw error;await delay(15);}
  }
}
