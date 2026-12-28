import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {resolveProjectInput} from './project-access.mjs';

const root=await mkdtemp(join(tmpdir(),'makera-project-access-'));
try{
  const output=join(root,'output'),outside=join(root,'prior-run');await mkdir(output);await mkdir(outside);
  const own=join(output,'face.mks'),prior=join(outside,'prior.mks');
  await writeFile(own,'fixture');await writeFile(prior,'fixture');await writeFile(join(output,'wrong.txt'),'fixture');
  assert.equal(await resolveProjectInput(own,output),await realpath(own));
  assert.equal(await resolveProjectInput(prior,''),await realpath(prior),'Ordinary user sessions remain unrestricted');
  await assert.rejects(resolveProjectInput(prior,output),/inside MAKERA_PROJECT_ROOT/);
  await assert.rejects(resolveProjectInput(join(output,'wrong.txt'),output),/existing .mks/);
  await symlink(outside,join(output,'linked'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(resolveProjectInput(join(output,'linked/prior.mks'),output),/inside MAKERA_PROJECT_ROOT/);
  await assert.rejects(resolveProjectInput(own,'relative'),/absolute/);
}finally{
  assert(resolve(root).startsWith(resolve(tmpdir())));await rm(root,{recursive:true,force:true});
}
console.log('Project reopening: own output allowed; prior runs, escaped links, non-project files and relative roots rejected');
