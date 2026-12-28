// Runs only at QDialog::exec entry on Studio's UI thread. Normal UI-job guards stay intact.
let studioDialogHook=null,studioCalculationHook=null,studioDialogSequence=0,activeStudioCalculation=null;

function installStudioDialogObserver(){
  // Pinned native generation entry: this=DesignArea, second argument=Paths*.
  studioCalculationHook=Interceptor.attach(studio.base.add(0x7dad80),{
    onEnter(args){this.calculation=null;const c=activeStudioCalculation;
      if(c&&Process.getCurrentThreadId()===mainThreadId&&args[1].equals(c.path_pointer)){c.started=true;this.calculation=c;}},
    onLeave(){if(this.calculation)this.calculation.finished=true;}
  });
  studioDialogHook=Interceptor.attach(widgets.getExportByName('?exec@QDialog@@UEAAHXZ'),{
    onEnter(args){
      this.dialogEvent=null;
      if(Process.getCurrentThreadId()!==mainThreadId)return;
      try{
        const dialog=describeStudioDialog(args[0]);
        const context=dialogOperationContext();
        const policy=classifyStudioDialog(dialog,context);
        const event={dialog_id:`${Process.id}-${Date.now()}-${++studioDialogSequence}`,phase:'opened',
          timestamp:new Date().toISOString(),title:dialog.title,text:dialog.labels.join('\n'),
          buttons:dialog.buttons.map(b=>b.text),operation_id:context?.operation_id??null,
          tool:context?.tool??null,...policy};
        if(policy.recovery==='acknowledge_error'&&(context.recovered_dialogs??0)>=3)
          Object.assign(event,{recovery:'requires_user',reason:'automatic_acknowledgement_limit'});
        this.dialogEvent=event;emitStudioDialogEvent(event);
        if(event.recovery==='acknowledge_error'){
          const button=dialog.buttons.find(b=>b.index===policy.button_index);
          const empty=Memory.alloc(16);empty.writeByteArray(new Uint8Array(16));
          // QueuedConnection executes after exec starts its nested event loop.
          const queued=qt.invoke(button.pointer,Memory.allocUtf8String('click'),2,...Array(11).fill(empty));
          if(queued){context.recovered_dialogs=(context.recovered_dialogs??0)+1;
            emitStudioDialogEvent({...event,phase:'recovery_queued',action:'acknowledge_ok'});}
          else emitStudioDialogEvent({...event,phase:'recovery_failed',recovery:'requires_user'});
        }
      }catch(error){emitStudioDialogEvent({phase:'detection_error',error:String(error),timestamp:new Date().toISOString()});}
    },
    onLeave(result){if(this.dialogEvent)emitStudioDialogEvent({...this.dialogEvent,phase:'closed',dialog_result:result.toInt32()});}
  });
}

function describeStudioDialog(dialog){
  const labels=[],buttons=[],pending=[dialog],seen=new Set();
  const labelClass=Memory.allocUtf8String('QLabel'),buttonClass=Memory.allocUtf8String('QAbstractButton');
  while(pending.length){
    const object=pending.shift();if(seen.has(object.toString()))continue;seen.add(object.toString());
    if(seen.size>1000)throw new Error('Dialog traversal limit exceeded');
    if(qt.inherits(object,labelClass))labels.push(readWidgetString(object,'?text@QLabel@@QEBA?AVQString@@XZ'));
    if(qt.inherits(object,buttonClass))buttons.push({index:buttons.length,pointer:object,text:readWidgetString(object,'?text@QAbstractButton@@QEBA?AVQString@@XZ')});
    pending.push(...readList(qt.children(object)));
  }
  return {title:readWidgetString(dialog,'?windowTitle@QWidget@@QEBA?AVQString@@XZ'),labels:labels.filter(Boolean),buttons};
}

function readWidgetString(object,name){
  const value=Memory.alloc(8);
  exported(name,'pointer',['pointer','pointer'],widgets)(object,value);
  try{return readQString(value).slice(0,4000);}finally{qt.destroyString(value);}
}

function emitStudioDialogEvent(event){
  event={...event,timestamp:new Date().toISOString()};
  const context=dialogOperationContext();if(context)context.dialog_events.push(event);
  send({kind:'studio-dialog',event});
}

function dialogOperationContext(){
  if(activeStudioCalculation?.started&&!activeStudioCalculation.finished)return activeStudioCalculation;
  if(typeof activeStudioSave!=='undefined'&&activeStudioSave&&!activeStudioSave.finished)return activeStudioSave;
  return activeBridgeJob;
}

async function generatePathWithDialogEvents(request){
  if(activeStudioCalculation)throw new Error('A native calculation is already pending');
  const calculation={tool:'generate_toolpath',operation_id:request.id,dialog_events:[],started:false,finished:false,path_pointer:null};
  activeStudioCalculation=calculation;let queued=false;
  const outcome=()=>calculation.dialog_events.filter(e=>e.phase==='opened'||e.phase==='detection_error');
  try{
    const prepared=await onMainThread(()=>{calculation.path_pointer=locatePath(request.id);return generatePath(request,true);});queued=true;
    // Qt dispatches calculation after the bridge callback unwinds; hooks can then
    // observe its modal loop. No other native operation is admitted meanwhile.
    while(!calculation.finished)await new Promise(resolve=>setTimeout(resolve,25));
    const result=await onMainThread(()=>readGeneratedPathResult(locatePath(request.id),prepared.stock_height,prepared.contour_depth)),events=outcome();
    return events.length?{...result,ok:false,error_code:'STUDIO_CALCULATION_DIALOG',
      error:'Studio opened a calculation dialog. Inspect dialog_events and change the failed operation; acknowledgement does not make it valid.',dialog_events:calculation.dialog_events}:result;
  }catch(error){
    if(!outcome().length)throw error;
    return {ok:false,error_code:'STUDIO_CALCULATION_DIALOG',error:String(error),dialog_events:calculation.dialog_events};
  }finally{if(!queued||calculation.finished)activeStudioCalculation=null;}
}
