import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {backupAndResetProject} from './project-backup.mjs';

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'makera-backup-test-'));
  try {
    const events = [];
    const api = {
      status:async()=>({coordinate:'current',paths:[{}]}),
      saveproject:async({path})=>{
        events.push('save');
        await writeFile(path,Buffer.concat([Buffer.from('PK\x03\x04'),Buffer.alloc(30)]));
        return {ok:true,path_count:1};
      },
      resetproject:async request=>{events.push('reset');assert.equal(request.expected_coordinate,'current');}
    };
    const active={script:{exports:api}},backup=join(directory,'backup.mks');
    await backupAndResetProject(active,backup);
    assert.deepEqual(events,['save','reset']);
    await assert.rejects(backupAndResetProject(active,backup),/overwrite/);
    await assert.rejects(backupAndResetProject(active,'relative.mks'),/absolute/);
    events.length=0;
    api.saveproject=async({path})=>{events.push('save');await writeFile(path,'invalid archive data that is long enough');return {ok:true,path_count:1};};
    await assert.rejects(backupAndResetProject(active,join(directory,'invalid.mks')),/ZIP/);
    assert.deepEqual(events,['save']);
    api.saveproject=async()=>({ok:false,path_count:1});
    await assert.rejects(backupAndResetProject(active,join(directory,'failed.mks')),/save failed/);
    api.status=async()=>({coordinate:'active',paths:[]});
    await assert.rejects(backupAndResetProject(active,join(directory,'active-empty.mks')),/save failed/);
    api.status=async()=>({coordinate:'0x0',paths:[],project:{path:'stale.mks'}});
    api.models=async()=>({models:[]});api.layers=async()=>({layers:[]});events.length=0;
    assert.deepEqual(await backupAndResetProject(active,join(directory,'empty.mks')),{backup_skipped:'empty_startup'});
    await assert.rejects(backupAndResetProject(active,'relative.mks'),/absolute/);
    await assert.rejects(backupAndResetProject(active,backup),/overwrite/);
    assert.deepEqual(events,[]);
    api.models=async()=>({models:[{id:1}]});
    await assert.rejects(backupAndResetProject(active,join(directory,'nonempty.mks')),/save failed/);
    api.models=async()=>({models:[]});api.layers=async()=>({layers:[{id:1}]});
    await assert.rejects(backupAndResetProject(active,join(directory,'drawing.mks')),/save failed/);
    assert.deepEqual(events,[]);
    console.log('Project backup: save-before-reset, overwrite refusal and failed-backup protection passed');
  } finally { await rm(directory,{recursive:true,force:true}); }
}

await main();
