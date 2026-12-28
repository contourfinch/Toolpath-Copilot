// Preview contains a renderer-thumbnail event loop. Dispatch after the bridge's
// timer callback unwinds. QList<Paths*> is not a registered Qt queued-call type.
let activeSimulationStart=null,simulationStartupHooks=[];

async function startSimulationWithEvents(request){
  if(activeSimulationStart&&!activeSimulationStart.finished)throw Error('Preview startup is already pending');
  const job={started:false,finished:false,stage:'preview_queued',progress:null,close_requested:false};
  activeSimulationStart=job;let queued=false;
  try{
    await onMainThread(()=>{job.area=ptr(readStatus().designArea);job.progress_dialog=job.area.add(0xe8).readPointer();startSimulation(request,true);});queued=true;
    while(!job.finished){
      const state=job.dispatch?.state.readS32();
      if(state>=2&&!job.started){job.started=true;setSimulationStartupStage('preview_prepare');}
      if(state===3){job.finished=true;setSimulationStartupStage('preview_ready');}
      else await new Promise(resolve=>setTimeout(resolve,25));
    }
    return await onMainThread(()=>{
      if(!job.started||!readSimulationState().active)throw Error('Studio did not enter Preview');
      configureSimulationPreview(request,job.paths);
      return {ok:true,path_ids:request.path_ids,state:readSimulationState()};
    });
  }finally{if(!queued||job.finished){disposeSimulationDispatch(job);activeSimulationStart=null;}}
}

function queueSimulationDispatch(area,list){
  setSimulationStartupStage('preview_dispatch_prepare');
  const job=activeSimulationStart,retained=Memory.alloc(16),state=Memory.alloc(32),slot=Memory.alloc(16);
  new NativeFunction(studio.base.add(0x540c50),'pointer',['pointer','pointer'],{exceptions:'propagate'})(retained,list);
  state.writeByteArray(new Uint8Array(32));state.add(8).writePointer(area);state.add(16).writePointer(retained);
  job.dispatch={retained,state,slot,posted:false};
  // Queue a native Qt functor, outside Interceptor callbacks and their ignored
  // nested hooks. Retain its code until Qt destroys the posted slot object.
  const module=new CModule(`
    typedef struct { volatile int armed; void *area; void *list; volatile int destroyed; } Dispatch;
    extern Dispatch dispatch;
    extern void *copy_list(void *destination, const void *source);
    extern void preview(void *area, void *list);
    void invoke(int operation, void *slot, void *receiver, void **arguments, void *result) {
      if (operation == 0) { dispatch.destroyed = 1; return; }
      if (operation != 1 || dispatch.armed != 1 || receiver != dispatch.area) return;
      dispatch.armed = 2;
      void *copy = 0;
      copy_list(&copy, dispatch.list);
      preview(dispatch.area, &copy);
      dispatch.armed = 3;
    }
  `,{dispatch:state,copy_list:studio.base.add(0x540c50),preview:studio.base.add(0x7e6bf0)});
  job.dispatch.module=module;
  slot.writeS32(1);slot.add(8).writePointer(module.invoke);
  state.writeS32(1);
  const invoke=exported('?invokeMethodImpl@QMetaObject@@CA_NPEAVQObject@@PEAVQSlotObjectBase@QtPrivate@@W4ConnectionType@Qt@@PEAX@Z','bool',['pointer','pointer','int','pointer']);
  if(!invoke(area,slot,2,ptr(0))){state.writeS32(0);throw Error('Studio declined queued preview dispatch');}
  job.dispatch.posted=true;
  setSimulationStartupStage('preview_dispatch_queued');
}

function disposeSimulationDispatch(job){
  const dispatch=job.dispatch;if(!dispatch)return;
  if(dispatch.state.readS32()===2||(dispatch.posted&&!dispatch.state.add(24).readS32()))throw Error('Preview native dispatcher is still executing or queued; retaining its owner');
  dispatch.state.writeS32(0);dispatch.module?.dispose();releaseList(dispatch.retained);job.dispatch=null;
}

function simulationPreflight(request){
  const status=readStatus(),selection=resolveSimulationSelection(status,request.path_ids);
  validateSimulationSelection(status,selection);
  const outputs=readToolpathGeometries(selection.entries,true);
  return {path:status.project.path,clean:!nativeEntry(0x789b40,'bool',['pointer'])(native.manager()),
    path_ids:request.path_ids,motion_metrics:outputs.map(o=>({id:o.id,...o.motion_metrics}))};
}

function observeSimulationStartup(){
  const ours=()=>activeSimulationStart&&Process.getCurrentThreadId()===mainThreadId;
  simulationStartupHooks.push(Interceptor.attach(studio.base.add(0x7e6bf0),{
    onEnter(args){this.job=null;if(ours()&&args[0].equals(activeSimulationStart.area)){
      this.job=activeSimulationStart;this.job.started=true;setSimulationStartupStage('preview_prepare');}},
    onLeave(){if(this.job){this.job.finished=true;setSimulationStartupStage('preview_ready');}}
  }));
  simulationStartupHooks.push(Interceptor.attach(studio.base.add(0xd7c9e0),{
    onEnter(){this.ours=!!ours();if(this.ours)setSimulationStartupStage('preview_thumbnail');},
    onLeave(){if(this.ours)setSimulationStartupStage('preview_loading');}
  }));
  simulationStartupHooks.push(Interceptor.attach(widgets.getExportByName('?setValue@QProgressDialog@@QEAAXH@Z'),{
    onEnter(args){if(ours()&&args[0].equals(activeSimulationStart.progress_dialog)){
      const value=args[1].toInt32();if(activeSimulationStart.progress!==value){activeSimulationStart.progress=value;
        send({kind:'bridge-stage',stage:`preview_progress_${value}`});}
    }}
  }));
}

function setSimulationStartupStage(stage){
  if(activeSimulationStart)activeSimulationStart.stage=stage;
  send({kind:'bridge-stage',stage});
}

function recoverSimulationProgress(){
  const job=activeSimulationStart;
  if(!job||job.finished)return {ok:false,error:'No pending preview startup'};
  if(job.stage!=='preview_thumbnail'||job.progress!==15||job.close_requested)
    return {ok:false,error:'No untried, recognized 15% thumbnail dialog; inspect startup status or restart from a saved checkpoint'};
  const empty=Memory.alloc(16);empty.writeByteArray(new Uint8Array(16));
  // QMetaObject QueuedConnection is thread-safe. Do not query or mutate widgets
  // from this RPC thread, and do not admit arbitrary nested UI work.
  const accepted=qt.invoke(job.progress_dialog,Memory.allocUtf8String('close'),2,...Array(11).fill(empty));
  if(accepted)job.close_requested=true;
  return {ok:!!accepted,close_queued:!!accepted,cancelled:false,note:'Closing the dialog does not establish that preparation stopped. Verify the startup job before detaching.'};
}

function disposeSimulationStartupObserver(){for(const hook of simulationStartupHooks)hook.detach();simulationStartupHooks=[];}
