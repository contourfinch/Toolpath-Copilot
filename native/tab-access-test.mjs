import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';

const python=process.env.MAKERA_PYTHON??resolve(process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
for(const suite of ['planning-library','stock-clusters'])
  execFileSync(python,['tests/'+suite+'-test.py'],{windowsHide:true,stdio:'inherit'});
