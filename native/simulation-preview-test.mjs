import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const context=vm.createContext({});
vm.runInContext(await readFile('native/simulation-preview.js','utf8'),context);
const top='T2 M6\r\nG92.4 A0 R0\r\nG0 X-1 Y2\r\nG1 Z-0.06 F100\r\nG1 X-3 Y4\r\nG2 X1 Y2 I3 J4 ; A90 comment\r\nG92.4 A0 R0';
const linear=context.normalizeTopSimulationProgram(top);
assert.equal(linear.changed,2);
assert.equal(linear.program,top.replaceAll('G92.4 A0 R0\r\n','').replace(/G92\.4 A0 R0$/,''));
assert.equal(context.normalizeTopSimulationProgram(linear.program).changed,0);
for(const program of ['G92.4 A180 R0\n','G92.4 A0 R1\n','G1 X1 A90\n','G01 X1 B0\n'])
 assert.throws(()=>context.normalizeTopSimulationProgram(program),/Unsupported Top preview rotation/);
console.log('Top preview: redundant identity rotation removed, XYZ/feed/arc/comments preserved, idempotence and genuine rotary rejection passed');
const header=';@MKR|ORIGIN|id=7|type_name=bottomCenter|x=0|y=0|z=-18\n';
const program=header+'G92.4 A0 R0\nG0 X10 Y7\nG1 Z-4\n; G92.4 A0 R0 is a comment\n';
const fixed=context.normalizeBottomSimulationProgram(program,36);
assert.equal(fixed.changed,1);
assert.equal(fixed.program,program.replace('G92.4 A0 R0\n',''));
assert.equal(context.normalizeBottomSimulationProgram(fixed.program,36).changed,0);
assert.equal(context.normalizeBottomSimulationProgram(program.replaceAll('\n','\r\n'),36).changed,1);
assert.throws(()=>context.normalizeBottomSimulationProgram(program,40),/origin/);
assert.throws(()=>context.normalizeBottomSimulationProgram(program.replace('z=-18','z=unknown'),36),/origin/);
assert.throws(()=>context.normalizeBottomSimulationProgram(program.replace('A0 R0','A45 R0'),36),/rotation/);
assert.throws(()=>context.normalizeBottomSimulationProgram(program.replace('bottomCenter','topCenter'),36),/origin/);
assert.throws(()=>context.normalizeBottomSimulationProgram(program+'G91\n',36),/frame/);
assert.throws(()=>context.normalizeBottomSimulationProgram(program+'; MCP_PREVIEW_FRAME_WORLD_Y_FLIP_V1\n',36),/frame/);
for(const body of [
 'G2 X1 Y2 I3 J4 ; X8 Y9\n',
 'T1 M6\nG0 Z17\nG92.4 A0 R0\nG0 X10 Y7\n',
 'T1 M6\nG0 X10 Y7\nG1 Z-1\nT2 M6\nG0 Z17\nG92.4 A0 R0\nG0 X43 Y33\nG1 Z-34\n',
 'T1 M6\nG0 X10 Y7\nG1 Z-1\n',
 'G92.4 A0 R0'
]){
 const result=context.normalizeBottomSimulationProgram(header+body,36);
 assert.equal(result.program,header+body.replace(/^G92\.4 A0 R0(?:\r?\n|$)/gm,''));
 assert.equal(context.normalizeBottomSimulationProgram(result.program,36).changed,0);
}
assert.throws(()=>context.normalizeBottomSimulationProgram(header+'G1 X1 A90\n',36),/rotation/);
console.log('Bottom preview: native origin, XYZ/depth/arc/feed/tool preservation, identity removal, idempotence and unsupported-frame rejection passed');

const rewrites=[];let transferHook,detached=0;
const pointer={readPointer(){return this;},add(){return this;},equals:other=>other===pointer};
const contourContext=vm.createContext({
 activeSetupKey:()=>1,setupMachiningMode:()=> 'three_axis',ptr:()=>pointer,
 native:{sceneManager:()=>pointer},studio:{base:{add:value=>value}},
 Process:{getCurrentThreadId:()=>7},mainThreadId:7,
 readStatus:()=>({project:{stock_mm:{height:36}}}),
 makeStringVector:([text])=>{rewrites.push(text);return {vector:{readPointer:()=>text}};},
 Interceptor:{attach:(_address,hook)=>{transferHook=hook;return {detach(){detached++;}};}}
});
vm.runInContext(await readFile('native/simulation-preview.js','utf8'),contourContext);
contourContext.readPreviewProgramString=()=>program;
contourContext.prepareSimulationPreview({},[{type:6},{type:8}]);
const invocation={},arguments_=[pointer,'original-string'];
transferHook.onEnter.call(invocation,arguments_);
assert.equal(arguments_[1],fixed.program,'Correct the program before native code consumes it');
assert.ok(invocation.retainedText,'Hold replacement storage through the native copy');
transferHook.onLeave.call(invocation);assert.equal(invocation.retainedText,null);
const contourOptions=contourContext.configureSimulationPreview();
assert.equal(contourOptions.bottom_frame,'native_bottom_origin');
assert.equal(contourOptions.orientation_commands_changed,1);assert.equal(detached,1);
assert.deepEqual(rewrites,[fixed.program]);
contourContext.readPreviewProgramString=()=>program.replace('A0 R0','A90 R0');
contourContext.prepareSimulationPreview({},[{type:8}]);
const unsupported=[pointer,'original-string'];transferHook.onEnter.call({},unsupported);
assert.equal(unsupported[1],'original-string');
assert.throws(()=>contourContext.configureSimulationPreview(),/rotation/);assert.equal(rewrites.length,1);
contourContext.prepareSimulationPreview({},[{type:8}]);
transferHook.onEnter.call({},[{equals:()=>false},'unrelated']);
assert.throws(()=>contourContext.configureSimulationPreview(),/handoff was not observed/);
contourContext.prepareSimulationPreview({},[{type:8}]);
contourContext.restoreSimulationPreviewOptions();assert.equal(detached,4);
assert.equal(contourContext.prepareSimulationPreview({},[{type:13}]).bottom_frame,'unverified_native_3d');
for(const length of [0,-1,64*1024*1024+1,NaN]){
 const text={add:offset=>({readU64:()=>({toNumber:()=>offset===16?length:31})})};
 assert.throws(()=>context.readPreviewProgramString(text),/supported bound/);
}
for(const length of [12,23933916,64*1024*1024]){
 const data={readUtf8String:actual=>{assert.equal(actual,length);return 'program';}};
 const text={add:offset=>({readU64:()=>({toNumber:()=>offset===16?length:31})}),readPointer:()=>data};
 assert.equal(context.readPreviewProgramString(text),'program','Bounded native handoff accepts the observed 24 MB program');
}
console.log('Preview handoff: correction before consumption, storage lifetime, receiver isolation, missing/unsupported handoff and bounded large programs passed');

const forwarded=[],replacements=[],reverted=[],observations=[];
Object.assign(context,{
 Process:{getModuleByName:()=>({getExportByName:()=> 'start-cnc'})},
 NativeFunction:function(_address,_returns,signature,options){assert.deepEqual(Array.from(signature),['pointer','pointer','float','int','int','bool']);assert.equal(options.exceptions,'propagate');return (...args)=>forwarded.push(args);},
 NativeCallback:function(callback){return callback;},
 Interceptor:{replace:(address,callback)=>replacements.push({address,callback}),flush:()=>{},revert:address=>reverted.push(address)},
 activeSetupKey:()=>0,setupMachiningMode:()=> 'rotary'
});
context.prepareSimulationPreview({},[]);
assert.equal(replacements.length,0,'Default grid must not install a pitch replacement');
context.installSimulationPitchOverride(0.05,observations);
replacements[0].callback('session','cnc',0.10000000149,1,1,true);
assert.deepEqual(forwarded[0],['session','cnc',0.05,1,1,true]);
replacements[0].callback('session','cnc',0.2,1,1,false);
assert.deepEqual(forwarded[1],['session','cnc',0.2,1,1,false],'Unknown native pitch must pass through unchanged');
assert.equal(observations[1].supported,false);
context.restoreSimulationPreviewOptions();context.restoreSimulationPreviewOptions();
assert.deepEqual(reverted,['start-cnc']);
console.log('Simulation pitch: default untouched, supported forwarding, original arguments retained, unsupported value preserved and idempotent cleanup passed');
