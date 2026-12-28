// Pinned Qt Save action: native save runs after the bridge callback unwinds.
let activeStudioSave=null,studioSaveHook=null,studioThumbnailHook=null,studioSaveActionHook=null;

async function saveProjectWithPreparedView(request) {
  if(activeStudioSave)throw new Error('A native save is already pending');
  const save={tool:'save_project',path:request.path,started:false,finished:false,ok:false,dialog_events:[]};
  activeStudioSave=save;let queued=false;
  try {
    const before=await onMainThread(()=>queueStudioSave(save));queued=true;
    while(!save.finished)await new Promise(resolve=>setTimeout(resolve,25));
    const after=await onMainThread(readStatus);
    if(!save.ok||after.project.path!==request.path)throw new Error('Studio did not save the requested project');
    if(JSON.stringify(after.paths.map(p=>p.id))!==JSON.stringify(before.paths.map(p=>p.id)))throw new Error('Operation list changed during save; inspect the saved project before continuing');
    return {ok:true,path:request.path,path_count:before.paths.length,
      ...(save.rotaryDepthRepairs.length?{rotary_depth_repairs:save.rotaryDepthRepairs}:{}),
      ...(save.dialog_events.length?{dialog_events:save.dialog_events}:{})};
  }finally{if(!queued||save.finished)activeStudioSave=null;}
}

function queueStudioSave(save) {
  send({kind:'bridge-stage',stage:'save_prepare_view'});
  const before=readStatus(),manager=native.manager();
  if(before.coordinate==='0x0')throw new Error('No active Studio document to save; create or open a project first');
  // Also cover documents opened through Studio before this bridge attached.
  save.rotaryDepthRepairs=normalizeLoadedRotaryDepths();
  showProjectView();
  exported('?raise@QWidget@@QEAAXXZ','void',['pointer'],widgets)(ptr(before.mainWindow));
  exported('?activateWindow@QWidget@@QEAAXXZ','void',['pointer'],widgets)(ptr(before.mainWindow));
  const wasDirty=nativeEntry(0x789b40,'bool',['pointer'])(manager);
  save.before=before;save.wasDirty=wasDirty;save.needsSaveAs=manager.add(0x2cb).readU8();
  save.mainWindow=ptr(before.mainWindow);
  setStudioSavePath(save.path);
  // The pinned Save slot checks this flag independently of the current filename.
  manager.add(0x2cb).writeU8(0);
  native.markDirty(manager,Memory.alloc(1).writeU8(1));
  const empty=Memory.alloc(16);empty.writeByteArray(new Uint8Array(16));
  if(!qt.invoke(ptr(before.mainWindow),Memory.allocUtf8String('on_actionSave_triggered'),2,...Array(11).fill(empty))){
    restoreUnstartedSave(save);
    throw new Error('Studio declined queued Save; no save was dispatched');
  }
  send({kind:'bridge-stage',stage:'save_queued'});
  return before;
}

function restoreUnstartedSave(save) {
  setStudioSavePath(save.before.project.path);
  native.manager().add(0x2cb).writeU8(save.needsSaveAs);
  native.markDirty(native.manager(),Memory.alloc(1).writeU8(save.wasDirty?1:0));
}

function setStudioSavePath(path) {
  const text=makeQString(path);
  try{exported('??4QString@@QEAAAEAV0@AEBV0@@Z','pointer',['pointer','pointer'])(native.manager().add(0x10),text);}
  finally{qt.destroyString(text);}
}

function installStudioSaveObserver() {
  // Pinned MainWindow static_metacall: local method 9 is on_actionSave_triggered().
  studioSaveActionHook=Interceptor.attach(studio.base.add(0xdcde60),{
    onEnter(args){this.save=null;const save=activeStudioSave;
      if(save&&!save.finished&&Process.getCurrentThreadId()===mainThreadId&&
        args[0].equals(save.mainWindow)&&args[1].toInt32()===0&&args[2].toInt32()===9)this.save=save;
    },
    onLeave(){if(this.save){const save=this.save;
      if(!save.started)restoreUnstartedSave(save);
      save.finished=true;send({kind:'bridge-stage',stage:save.ok?'save_complete':'save_failed'});
    }}
  });
  studioSaveHook=Interceptor.attach(studio.base.add(0x78cef0),{
    onEnter(args){this.save=null;const save=activeStudioSave;
      if(save&&Process.getCurrentThreadId()===mainThreadId&&readQString(args[1])===save.path){
        this.save=save;save.started=true;send({kind:'bridge-stage',stage:'save_archive'});
      }
    },
    onLeave(result){if(this.save)this.save.ok=(result.toInt32()&255)!==0;}
  });
  studioThumbnailHook=Interceptor.attach(studio.base.add(0xda0310),{
    onEnter(){this.ours=activeStudioSave?.started&&!activeStudioSave.finished&&Process.getCurrentThreadId()===mainThreadId;
      if(this.ours)send({kind:'bridge-stage',stage:'save_thumbnail'});},
    onLeave(){if(this.ours)send({kind:'bridge-stage',stage:'save_archive'});}
  });
}
