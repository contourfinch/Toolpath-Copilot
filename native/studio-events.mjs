import {appendFile,mkdir} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';

export function createStudioEventLog(path,{limit=200,append=appendFile,ensureDirectory=mkdir}={}){
  if(!isAbsolute(path))throw new Error('Studio event log path must be absolute');
  let sequence=0,events=[],pending=Promise.resolve(),logError=null;
  const open=new Map();
  function record(event){
    const value={...event,server_pid:process.pid,sequence:++sequence,received_at:new Date().toISOString()};
    events.push(value);if(events.length>limit)events.shift();
    if(['opened','recovery_queued','recovery_failed'].includes(value.phase))open.set(value.dialog_id,value);
    if(value.phase==='closed')open.delete(value.dialog_id);
    pending=pending.then(async()=>{await ensureDirectory(dirname(path),{recursive:true});await append(path,JSON.stringify(value)+'\n','utf8');})
      .catch(error=>{logError=error.message;});
    return value;
  }
  function read({after_sequence=0,limit:count=50}={}){
    const selected=events.filter(e=>e.sequence>after_sequence).slice(0,count);
    return {events:selected,next_sequence:selected.at(-1)?.sequence??after_sequence,latest_sequence:sequence,
      history_truncated:events.length>0&&after_sequence<events[0].sequence-1,open_dialogs:[...open.values()],
      event_log_path:path,log_error:logError};
  }
  return {record,read,flush:()=>pending};
}
