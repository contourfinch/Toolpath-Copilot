import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {withStudioClient} from './client.mjs';
import {stockClusterSchema,inspectStockCluster,traceStockCluster} from './stock-clusters.mjs';
import {compareStockToModel,stockAccuracySchema} from './stock-accuracy.mjs';

async function main(){
  const dir=await mkdtemp(join(tmpdir(),'stock-model-tool-'));
  process.env.MAKERA_EVENT_LOG=join(dir,'events.jsonl');
  try{
    const request=await makeFixture(dir);
    await assert.rejects(compareStockToModel({...request,plan_path:'local.json'}),/absolute/);
    assert(!stockAccuracySchema.safeParse({...request,deflection_mm:0}).success);
    assert(!stockAccuracySchema.safeParse({...request,tolerance_mm:-1}).success);
    const original=await readFile(request.plan_path);
    const result=await compareStockToModel(request);
    assert.equal(result.release.status,'no_tabs_supplied');
    const invalidTab={axis:'x',side:1,bounds_mm:{min:[0,0,0],max:[1,1,1]}};
    await assert.rejects(compareStockToModel({...request,tabs:[invalidTab],output_directory:join(dir,'bad-tab')}),/outside the original target/);
    assert.equal(result.studio_attached,false);assert.equal(result.native_stock.setup_count,1);
    assert.deepEqual(result.metrics,{iou:1,scoped_iou:1,finished_part_iou:1,finished_part_basis:'connected_components',
      release_status:'no_tabs_supplied',finished_part_excess_mm3:0,scoped_waste_mm3:0,part_outside_scope_mm3:0,excess_mm3:0,overcut_mm3:0,surface_p95_mm:0,within_tolerance:1,tolerance_mm:.2,pitch_mm:.5});
    assert.deepEqual(result.stock_accuracy,{metrics_file:result.metrics_file,overlay_file:result.overlay_file});
    assert(Object.values(result.stock_accuracy).every(isAbsolute));
    const report=JSON.parse(await readFile(result.metrics_file,'utf8'));
    assert.deepEqual(report.provenance.chain[0].simulated_path_ids,['cut']);
    assert.equal(report.binding.overlay_sha256,sha(await readFile(result.overlay_file)));
    assert.equal(report.binding.overlay_input_sha256,sha(await readFile(result.overlay_input_file)));
    assert.equal(report.provenance.tessellation_absolute_deflection_mm,.015);
    assert.deepEqual(await readFile(request.plan_path),original);
    await assert.rejects(compareStockToModel(request),/overwrite/);
    const {steps,native_stock,source_sha256}=JSON.parse(original);
    const minimal={...request,plan_path:join(dir,'minimal.json'),output_directory:join(dir,'from-snapshot')};
    const raw=JSON.stringify({steps,native_stock});
    await writeFile(minimal.plan_path,raw);
    const measured=await compareStockToModel(minimal);
    assert.deepEqual(measured.metrics,result.metrics);
    assert.deepEqual(measured.inferred_plan_fields,{source_sha256,units:'mm'});
    assert.equal(await readFile(minimal.plan_path,'utf8'),raw);
    await testClusters({...request,output_directory:join(dir,'clusters')},dir);
    await writeFile(request.source_step_path,'changed target');
    await assert.rejects(compareStockToModel({...minimal,output_directory:join(dir,'mismatched')}),/identity|source|STEP/i);
    await assert.rejects(compareStockToModel({...request,output_directory:join(dir,'failed')}),/identity/);
    assert(!(await readdir(dir)).includes('failed'));
    assert.deepEqual((await readdir(request.output_directory)).sort(),['metrics.json','overlay-input.json','overlay.html']);
  }finally{await rm(dir,{recursive:true,force:true});}
  console.log('Offline stock-to-model tool verified a STEP and completed native stock, bound its guide overlay and preserved inputs.');
}

async function makeFixture(dir){
  const source_step_path=join(dir,'part.step'),plan_path=join(dir,'guide.json'),scope_path=join(dir,'scope.json');
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  execFileSync(python,['-c','import sys; from build123d import Align, Box, export_step; export_step(Box(2,2,2,align=(Align.MIN,)*3),sys.argv[1])',source_step_path],{windowsHide:true});
  const source_sha256=sha(await readFile(source_step_path));
  const columns=Buffer.alloc(16*164);
  for(let offset=0;offset<columns.length;offset+=164){columns.writeInt32LE(1,offset);columns.writeFloatLE(2,offset+8);}
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const snapshot={studio_sha256:'976d91960ca0a517d8d2b5bad54fdacd0d9e28798c7149632527dc08af8430ae',
    dexel_sha256:'45c0a5f13e6fe26befd4c33e7780de6df0caf84845facd65389f7f3551693bfb',
    columns_file:'columns.gz',sha256:sha(columns),source_sha256,engine_bounds_mm:{min:[0,0,0],max:[2,2,2]},
    engine_to_source_column_major:identity,source_to_world_column_major:identity,
    meta:{nx:4,ny:4,pitch_mm:.5,xy_bounds:[0,0,2,2],column_stride:164,max_intervals:20,byte_length:columns.length},
    completion:{path_ids:['cut'],playback:{value:1,maximum:1},engine:{pending_load:false,pending_seek:false},
      completion_evidence:{native_finished_observation:{finished:true,path_ids:['cut']}}}};
  const plan={units:'mm',source_sha256,steps:[{id:'top',operation_ids:['cut']}],native_stock:{results:[{after_step:'top',snapshot_file:'stock.json'}]}};
  await Promise.all([writeFile(join(dir,'columns.gz'),gzipSync(columns)),writeFile(join(dir,'stock.json'),JSON.stringify(snapshot)),
    writeFile(scope_path,JSON.stringify({label:'Whole blank',excluded:[]})),writeFile(plan_path,JSON.stringify(plan))]);
  return {source_step_path,plan_path,scope_path,output_directory:join(dir,'comparison')};
}

function sha(bytes){return createHash('sha256').update(bytes).digest('hex');}

await main();

async function testClusters(request,dir){
  assert(!stockClusterSchema.safeParse({...request,screen_mm:-1}).success);
  const bytes=Buffer.alloc(16*164);
  for(let i=0;i<16;i++){
    bytes.writeInt32LE(1,i*164);
    bytes.writeFloatLE(i===5?1:2,i*164+8);
  }
  const manifest=join(dir,'stock.json');
  const snapshot=JSON.parse(await readFile(manifest,'utf8'));
  snapshot.sha256=sha(bytes);
  await writeFile(join(dir,'columns.gz'),gzipSync(bytes));
  await writeFile(manifest,JSON.stringify(snapshot));
  await withStudioClient(async client=>{
    const ask=async(name,args)=>{
      const result=await client.request('tools/call',{name,arguments:args});
      assert(!result.isError,JSON.stringify(result.content[0]).slice(0,350));
      return result;
    };
    const report=(await ask('analyze_stock_clusters',{...request,regions:[{label:'Face <1>',functional:true,cutter_axis:[0,0,1],bounds_mm:{min:[0,0,0],max:[2,2,2]},operation_ids:['cut']}]})).structuredContent;
    assert.equal(report.metrics.overcut_mm3,.25);
    assert.equal(report.metrics.scoped_iou,report.metrics.iou);
    assert.equal(report.metrics.finished_part_iou,report.metrics.iou);
    assert.equal(report.release.status,report.metrics.release_status);
    assert.equal(report.summary.missing.voxels,2);
    assert.equal(report.studio_attached,false);
    const html=await readFile(report.viewer,'utf8');
    assert(html.includes('Areas to inspect')&&!html.includes('Face <1>'));
    assert(html.includes('All clusters')&&html.includes('Selected on part')&&html.includes('Isolate'));
    assert(!html.includes('CLUSTER_MODEL_SCRIPT')&&html.includes('function clusterModel('));
    const scene=JSON.parse(html.match(/const data=(.*);\r?\n/)[1]);
    assert.equal(report.telemetry.status,'ok');
    assert.equal(report.telemetry.scoped_iou,report.metrics.scoped_iou);
    assert.equal(report.telemetry.finished_part_iou,report.metrics.finished_part_iou);
    assert.equal(report.telemetry.counts.inspected,0);
    assert.equal(report.telemetry.counts.detected,scene.rows.length+scene.previews.length);
    assert.equal(report.telemetry.counts.actionable,report.total_matches);
    assert.equal(report.telemetry.ranked_distribution.volume_mm3.n,report.ranked_count);
    assert.equal(report.view,'actionable');
    assert.deepEqual(scene.triage,report.triage);
    assert(report.triage.inspect_ids.length<=6);
    assert(report.findings[0].review.reasons.includes('functional'));
    assert.equal(report.findings[0].span_mm.length,3);
    const allRows=(await ask('list_stock_clusters',{report_path:report.report_path,view:'all'})).structuredContent;
    assert.equal(allRows.total_matches,scene.rows.length);
    assert.equal(scene.previews.length,report.additional_findings);
    const overlay=JSON.parse(await readFile(report.overlay_input_file,'utf8'));
    for(const [key,Type] of [['positions',Float32Array],['indices',Uint32Array]]){
      const encoded=Buffer.from(new Type(overlay.layers.target[key]).buffer).toString('base64');
      assert.equal(scene.model[key],encoded);
    }
    for(const row of [...scene.rows,...scene.previews]){
      assert(scene.points[row.id].length>0);
      assert(scene.points[row.id].every(p=>p.every((v,i)=>v>=row.bounds_mm.min[i]-.0001&&v<=row.bounds_mm.max[i]+.0001)));
    }
    const query={report_path:report.report_path,cluster_id:report.findings[0].id};
    const view=await ask('inspect_stock_cluster',query);
    assert(view.content.some(x=>x.type==='image'));
    assert.deepEqual(view.structuredContent.finding.planned_operation_ids,['cut']);
    const cluster_ids=report.findings.slice(0,3).map(f=>f.id).reverse();
    const batch=await ask('inspect_stock_clusters',{report_path:report.report_path,cluster_ids});
    assert.deepEqual(batch.structuredContent.findings.map(f=>f.id),cluster_ids);
    assert.equal(batch.content.filter(c=>c.type==='image').length,cluster_ids.length);
    assert.deepEqual(batch.structuredContent.findings.at(-1),view.structuredContent.finding);
    const trace=(await ask('trace_stock_cluster',query)).structuredContent;
    assert.deepEqual(trace.first_observed_loss.operation_ids,['cut']);
    assert.equal(trace.stages[0].present,0);
    const history=async()=> (await ask('list_stock_clusters',{report_path:report.report_path,
      limit:1,include_telemetry_ids:true})).structuredContent.telemetry;
    const before=await history();
    assert.equal(before.counts.inspected,cluster_ids.length);
    assert.equal(before.uninspected_ids.length,report.ranked_count-cluster_ids.length);
    assert.deepEqual(before.traced_ids,[query.cluster_id]);
    assert.deepEqual(before.inspected_ids,cluster_ids.slice().reverse());
    await assert.rejects(inspectStockCluster({...query,cluster_id:'C059'}),/Unknown/);
    await writeFile(manifest,'{}');
    await assert.rejects(traceStockCluster(query),/Snapshot changed/);
    await writeFile(view.structuredContent.figures[0],'changed');
    await assert.rejects(inspectStockCluster(query),/changed/);
    assert.deepEqual(await history(),before);
    const logs=join(dir,'cluster-telemetry');
    const files=await readdir(logs);
    assert.equal(files.length,1);
    const journal=(await readFile(join(logs,files[0]),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(journal.map(e=>e.event),['analysis','inspection','inspection','trace']);
  });
}
