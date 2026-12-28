// Preview-only adapter for the hash-pinned build; operation records stay untouched.
let simulationPreviewOptions=null,simulationPitchHook=null,simulationProgramAdapter=null;
const MAX_PREVIEW_PROGRAM_BYTES=64*1024*1024;

function prepareSimulationPreview(request,paths){
  const pitch=request.grid_pitch_mm??0.1;
  if(![0.1,0.05,0.025].includes(pitch))throw new Error('Unsupported simulation grid pitch');
  const options={grid_pitch_mm:pitch,bottom_frame:'not_applicable',top_motion:'not_applicable',orientation_commands_changed:0,pitch_observations:[]};
  const side=activeSetupKey(),ordinary=setupMachiningMode()==='three_axis';
  let normalize=null;
  if(ordinary&&side===0){normalize=normalizeTopSimulationProgram;options.top_motion='linear_xyz';}
  else if(ordinary&&side===1){
    if(paths.every(path=>[0,1,2,6,7,8].includes(path.type))){
      const height=readStatus().project.stock_mm.height;
      normalize=program=>normalizeBottomSimulationProgram(program,height);options.bottom_frame='native_bottom_origin';
    }else options.bottom_frame='unverified_native_3d';
  }
  simulationPreviewOptions=options;
  if(normalize)installSimulationProgramAdapter(normalize,options);
  if(pitch!==0.1)installSimulationPitchOverride(pitch,options.pitch_observations);
  return options;
}

function installSimulationProgramAdapter(normalize,options){
  const wrapper=native.sceneManager(ptr(0)).readPointer().add(0x100).readPointer().add(0x2c0).readPointer();
  const adapter={observed:0,error:null};
  adapter.hook=Interceptor.attach(studio.base.add(0x627220),{
    onEnter(args){
      this.retainedText=null;
      if(Process.getCurrentThreadId()!==mainThreadId||!args[0].equals(wrapper))return;
      adapter.observed++;
      try{
        if(adapter.observed!==1)throw Error('Unexpected repeated native Preview program handoff');
        const program=readPreviewProgramString(args[1]),fixed=normalize(program);
        options.program_bytes=program.length;options.orientation_commands_changed=fixed.changed;
        if(fixed.changed){this.retainedText=makeStringVector([fixed.program]);args[1]=this.retainedText.vector.readPointer();}
      }catch(error){adapter.error=String(error);}
    },
    onLeave(){this.retainedText=null;}
  });
  simulationProgramAdapter=adapter;
}

function configureSimulationPreview(){
  const adapter=simulationProgramAdapter;
  if(adapter){
    adapter.hook.detach();simulationProgramAdapter=null;
    if(adapter.error)throw Error(adapter.error);
    if(adapter.observed!==1)throw Error('Native Preview program handoff was not observed; refusing uncorrected playback');
  }
  if(!simulationPreviewOptions)throw Error('Preview options were not prepared before dispatch');
  return simulationPreviewOptions;
}

function normalizeTopSimulationProgram(program){
  const orientations=program.match(/^G92\.4[^\r\n]*$/gm)??[];
  if(orientations.some(line=>line!=='G92.4 A0 R0')||/^G0?[0123]\b[^;\r\n]*\b[ABC][+-]?\d/m.test(program))
    throw Error('Unsupported Top preview rotation; no motion correction applied');
  // Identity rotary mode makes the pinned engine stamp points instead of
  // sweeping ordinary XYZ moves. Remove only that redundant preview command.
  return {program:program.replace(/^G92\.4 A0 R0(?:\r?\n|$)/gm,''),changed:orientations.length};
}

function readPreviewProgramString(text){
  const length=text.add(16).readU64().toNumber();
  if(!Number.isInteger(length)||length<1||length>MAX_PREVIEW_PROGRAM_BYTES)throw new Error(`Native preview program is empty or exceeds the supported bound: ${length} bytes`);
  return (text.add(24).readU64().toNumber()>15?text.readPointer():text).readUtf8String(length);
}

function normalizeBottomSimulationProgram(program,height){
  const origin=program.match(/^;@MKR\|ORIGIN\|id=7\|type_name=bottomCenter\|x=0\|y=0\|z=([^\r\n]+)$/m);
  if(!origin||!Number.isFinite(Number(origin[1]))||!Number.isFinite(height)||height<=0||Math.abs(Number(origin[1])+height/2)>0.0001)throw new Error('Unsupported Bottom preview origin; no orientation correction applied');
  if(program.includes('; MCP_PREVIEW_FRAME_WORLD_Y_FLIP_V1')||/^G91\b/m.test(program))
    throw new Error('Unsupported Bottom preview frame; no motion correction applied');
  // The original Bottom origin already maps setup XYZ to the underside. Extra
  // rotation or sign changes apply the flip twice. As on Top, only discard the
  // redundant identity rotary command that otherwise selects point stamping.
  return normalizeTopSimulationProgram(program);
}

function installSimulationPitchOverride(pitch,observations){
  const module=Process.getModuleByName('dexeltool.dll');
  const address=module.getExportByName('?StartCNC@DexelMillingSession@dexeltool@@QEAAXAEBVCNC@2@MHH_N@Z');
  const signature=['pointer','pointer','float','int','int','bool'];
  const original=new NativeFunction(address,'void',signature,{exceptions:'propagate'});
  const callback=new NativeCallback((session,cnc,nativePitch,a,b,flag)=>{
    const supported=Math.abs(nativePitch-0.1)<0.000001;
    if(observations.length<8)observations.push({native_grid_pitch_mm:nativePitch,applied_grid_pitch_mm:supported?pitch:nativePitch,supported});
    original(session,cnc,supported?pitch:nativePitch,a,b,flag);
  },'void',signature);
  Interceptor.replace(address,callback);Interceptor.flush();
  simulationPitchHook={address,callback,original};
}

function restoreSimulationPreviewOptions(){
  if(simulationProgramAdapter){simulationProgramAdapter.hook.detach();simulationProgramAdapter=null;}
  if(simulationPitchHook){Interceptor.revert(simulationPitchHook.address);Interceptor.flush();simulationPitchHook=null;}
  simulationPreviewOptions=null;
}
