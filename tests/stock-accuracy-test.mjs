import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';

const python=process.env.MAKERA_PYTHON??resolve(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
const result=spawnSync(python,['tests/stock-accuracy-test.py'],{encoding:'utf8',windowsHide:true});
if(result.error)throw result.error;
assert.equal(result.status,0,result.stdout+result.stderr);
console.log('Stock accuracy: known volumes and surfaces, real STEP holes and poses, masking, source identity and completed native CLI checks passed.');
