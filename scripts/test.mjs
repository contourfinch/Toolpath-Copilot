import {spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const python=process.env.MAKERA_PYTHON||resolve(root,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
const names=['native','tests'].flatMap(dir=>readdirSync(resolve(root,dir)).filter(f=>f.endsWith('-test.mjs')).map(f=>dir+'/'+f));
for(const file of ['mesh-levels','setup-guide-access','setup-guide-stock','setup-sequence'])names.push('tests/'+file+'-test.py');
const errors=[];
for(const name of names){
  console.log('Testing '+name);
  const r=spawnSync(name.endsWith('.py')?python:process.execPath,[name],{cwd:root,stdio:'inherit',windowsHide:true});
  if(r.error)throw r.error;
  if(r.status!==0)errors.push(name);
}
if(errors.length)throw Error('Failed '+errors.join(', '));
console.log(names.length+' offline suites passed. No Studio attachment.');
