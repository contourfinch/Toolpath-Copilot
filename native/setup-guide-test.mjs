import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,access,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setupGuideSchema,buildSetupGuide} from './setup-guide.mjs';

async function main(){
  assert(!setupGuideSchema.safeParse({plan_path:'a',path:'b',unknown:true}).success);
  const dir=await mkdtemp(join(tmpdir(),'makera-setup-guide-'));
  try{
    const plan_path=join(dir,'plan.json'),path=join(dir,'guide.html');
    await writeFile(plan_path,'{}');await writeFile(path,'keep');
    await assert.rejects(buildSetupGuide({plan_path,path}),/overwrite/);
    assert.equal(await readFile(path,'utf8'),'keep');
    await assert.rejects(buildSetupGuide({plan_path:'relative.json',path}),/absolute JSON/);
    await assert.rejects(buildSetupGuide({plan_path,path:join(dir,'guide.exe')}),/absolute .html/);
    await assert.rejects(buildSetupGuide({plan_path,path:join(dir,'new.html'),sequence_path:'relative.json'}),/absolute JSON/);
    await writeFile(plan_path,JSON.stringify({placement_model_file:'missing.step',access_stock:{stock_bounds_mm:{},setups:[]}}));
    await assert.rejects(buildSetupGuide({plan_path,path:join(dir,'invalid-access.html')}),/access_stock is retired/);
    await assert.rejects(access(join(dir,'invalid-access.html')));
    const pcb=await buildSetupGuide({plan_path:fileURLToPath(new URL('../setup-guide/examples/pcb/guide-plan.json',import.meta.url)),path:join(dir,'pcb.html')});
    assert.equal(pcb.studio_attached,false);
    assert.equal(pcb.pcb_presentation.kind,'illustrated_material_states');
    assert.equal(pcb.pcb_presentation.stage_count,12);
    const page=await readFile(pcb.path,'utf8');
    assert(page.includes('function pcbStockMesh(')&&page.includes('source_sha256'));
    assert(!page.includes('/* PCB_RUNTIME */'));
    await testFixtureIndices(dir);
  }finally{await rm(dir,{recursive:true,force:true});}
  console.log('Offline setup-guide schema, paths and overwrite protection passed.');
}

async function testFixtureIndices(dir){
  const base=resolve('setup-guide/examples/pcb');
  const plan=JSON.parse(await readFile(join(base,'guide-plan.json'),'utf8'));
  const fixture=JSON.parse(await readFile(resolve(base,plan.fixture_mesh_file),'utf8'));
  const triangles=fixture.parts.backing.triangles;
  fixture.parts.backing.indices=triangles.flat();delete fixture.parts.backing.triangles;
  plan.fixture_mesh_file=join(dir,'fixture.json');
  for(const face of Object.values(plan.pcb_stock.faces))
    for(const key of ['copper_svg_file','mask_gerber_file'])face[key]=resolve(base,face[key]);
  const plan_path=join(dir,'indices-plan.json'),path=join(dir,'indices.html');
  await writeFile(plan_path,JSON.stringify(plan));await writeFile(plan.fixture_mesh_file,JSON.stringify(fixture));
  await buildSetupGuide({plan_path,path});
  const line=(await readFile(path,'utf8')).split('\n').find(s=>s.startsWith('const DATA='));
  const payload=JSON.parse(line.slice('const DATA='.length).replace(/;\s*$/,''));
  assert.deepEqual(payload.fixture.parts.backing.triangles,triangles);
  assert.equal(payload.fixture.parts.backing.indices,undefined);
  fixture.parts.backing.indices=[0,1,fixture.parts.backing.positions.length];
  await writeFile(plan.fixture_mesh_file,JSON.stringify(fixture));
  const invalid=join(dir,'invalid.html');
  await assert.rejects(buildSetupGuide({plan_path,path:invalid}),/fixture.parts.backing.triangles/);
  await assert.rejects(access(invalid));
}

await main();
