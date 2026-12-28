import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import vm from 'node:vm';
import {withStudioClient} from './client.mjs';
import {planarStockSchema,stockConnectionSchema,stockSectionsSchema,
  inspectPlanarStock,inspectStockConnection,inspectStockSections} from './stock-inspections.mjs';

const python=process.env.MAKERA_PYTHON??resolve(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');

await main();

async function main(){
  const folder=await mkdtemp(join(tmpdir(),'stock-inspections-'));
  try{
    execFileSync(python,['tests/stock-inspections-test.py'],{windowsHide:true,stdio:'pipe'});
    makeFixture(folder);
    const fixtures=makeRequests(folder);
    const originals=await Promise.all(['part.step','stock.json','columns.gz'].map(name=>readFile(join(folder,name))));
    const tools=await registeredTools();
    assert.equal(tools.size,3);
    for(const [name,args] of Object.entries(fixtures)){
      const {handler,config}=tools.get(name);
      assert(config.inputSchema.safeParse(args).success);
      const result=await handler(args);
      assert(!result.isError,JSON.stringify(result));
      await checkResult(name,result.structuredContent,args);
      assert.equal(result.content[1].type,'image');
      assert.equal(sha(Buffer.from(result.content[1].data,'base64')),sha(await readFile(result.structuredContent.figures[0])));
      await assert.rejects((name==='inspect_planar_stock'?inspectPlanarStock:name==='inspect_stock_connection'?inspectStockConnection:inspectStockSections)(args),/overwrite/);
    }
    await checkFailureCleanup(folder,fixtures.inspect_planar_stock);
    for(const [i,name] of ['part.step','stock.json','columns.gz'].entries())assert.deepEqual(await readFile(join(folder,name)),originals[i]);
    if(process.argv.includes('--stdio'))await checkStdio(fixtures,folder);
  }finally{await rm(folder,{recursive:true,force:true});}
  console.log('Stock inspections: analytic errors, hole masks, oblique poses, isolated bridge routes, numeric grids/PNGs, MCP registration, source preservation and failure cleanup passed offline.');
}

function makeFixture(folder){
  const script="import runpy,sys,numpy as np; from pathlib import Path; from build123d import Box,Align; h=runpy.run_path('tests/stock-inspections-test.py'); c=np.zeros((16,16),dtype=h['COLUMN_DTYPE']); c['count']=1; c['segments'][:,:,0,1]=2; h['make_snapshot'](Path(sys.argv[1]),Box(4,4,2,align=(Align.MIN,)*3),c,[4,4,4],.25)";
  execFileSync(python,['-c',script,folder],{windowsHide:true});
}

function makeRequests(folder){
  const common={snapshot_path:join(folder,'stock.json'),source_step_path:join(folder,'part.step')};
  return {
    inspect_planar_stock:{...common,output_directory:join(folder,'planar'),faces:[{label:'Top',plane:{origin_mm:[0,0,2],normal:[0,0,1]},u_direction:[1,0,0]}]},
    inspect_stock_connection:{...common,output_directory:join(folder,'connection'),connections:[{label:'Solid bridge',
      roi_bounds_mm:{min:[0,0,.25],max:[4,4,1.75]},root_bounds_mm:{min:[0,0,.25],max:[1,4,1.75]},waste_bounds_mm:{min:[3,0,.25],max:[4,4,1.75]},slice_axis:'z',slice_position_mm:.25}]},
    inspect_stock_sections:{...common,output_directory:join(folder,'sections'),sections:[{label:'Middle',plane:{origin_mm:[0,0,1],normal:[0,0,1]},u_direction:[1,0,0],uv_bounds_mm:[0,0,4,4]}]}
  };
}

async function registeredTools(){
  const source=await readFile('native/mcp-server.mjs','utf8');
  const registration=source.slice(source.indexOf('function registerStockInspectionTools('),source.indexOf('\nfunction registerProjectTools('));
  const helper=source.slice(source.indexOf('async function offlineToolCall('),source.indexOf('\nfunction toolCall('));
  const format=source.slice(source.indexOf('function formatToolResult('),source.indexOf('\nfunction serialized('));
  const tools=new Map();
  const context=vm.createContext({readFile,planarStockSchema,stockConnectionSchema,stockSectionsSchema,
    inspectPlanarStock,inspectStockConnection,inspectStockSections,
    server:{registerTool:(name,config,handler)=>tools.set(name,{config,handler})},
    activeStudioCall:{tool:'simulation_start'},recoveringSimulation:true,tail:new Promise(()=>{})});
  vm.runInContext(registration+'\n'+helper+'\n'+format+'\nregisterStockInspectionTools(server);',context);
  return tools;
}

async function checkResult(name,result,request){
  assert.equal(result.studio_attached,false);
  assert.equal(result.measurements.length,1);
  const report=JSON.parse(await readFile(result.report_file,'utf8'));
  assert.equal(report.provenance.source_step_sha256,sha(await readFile(request.source_step_path)));
  const row=report.queries[0];
  if(name==='inspect_planar_stock')assert.equal(row.statistics.measured_count,256);
  if(name==='inspect_stock_connection')assert.equal(row.connected,true);
  if(name==='inspect_stock_sections')assert.equal(row.sample_counts.matching_material,256);
  for(const key of ['figure','samples'])assert.equal(sha(await readFile(join(request.output_directory,row[key].path))),row[key].sha256);
  const image=await readFile(result.figures[0]);
  assert.equal(image.subarray(1,4).toString(),'PNG');
  assert(image.readUInt32BE(16)>=800&&image.readUInt32BE(20)>=600);
}

async function checkFailureCleanup(folder,request){
  assert(!planarStockSchema.safeParse({...request,pitch_mm:0}).success);
  assert(!stockSectionsSchema.safeParse({...request,faces:undefined}).success);
  await assert.rejects(inspectPlanarStock({...request,snapshot_path:'relative.json'}),/absolute/);
  const invalid=structuredClone(request);invalid.output_directory=join(folder,'failed');invalid.faces[0].plane.normal=[0,0,0];
  await assert.rejects(inspectPlanarStock(invalid),/nonzero/);
  await assert.rejects(access(invalid.output_directory),/ENOENT/);
  assert(!(await readdir(folder)).includes('failed'));
  await writeFile(join(request.output_directory,'keep.txt'),'keep');
  await assert.rejects(inspectPlanarStock(request),/overwrite/);
  assert.equal(await readFile(join(request.output_directory,'keep.txt'),'utf8'),'keep');
}

async function checkStdio(fixtures,folder){
  const previous=process.env.MAKERA_STUDIO_EXE;
  delete process.env.MAKERA_STUDIO_EXE; // Any accidental native attachment must fail.
  try{
    await withStudioClient(async client=>{
      const listing=await client.request('tools/list');
      for(const [name,request] of Object.entries(fixtures)){
        assert(listing.tools.some(tool=>tool.name===name));
        const args={...request,output_directory:join(folder,'stdio-'+name)};
        const result=await client.request('tools/call',{name,arguments:args});
        assert(!result.isError,JSON.stringify(result));
        await checkResult(name,result.structuredContent,args);
        assert(result.content.some(item=>item.type==='image'&&item.mimeType==='image/png'));
      }
    });
  }finally{if(previous===undefined)delete process.env.MAKERA_STUDIO_EXE;else process.env.MAKERA_STUDIO_EXE=previous;}
  console.log('All three inspections also passed real MCP stdio tools/list and tools/call with Studio attachment disabled.');
}

function sha(bytes){return createHash('sha256').update(bytes).digest('hex');}
