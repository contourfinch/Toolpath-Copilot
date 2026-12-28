import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {planningSchema,runPlanning} from './planning.mjs';

assert(!planningSchema.safeParse({request_path:'a',output_directory:'b',unknown:1}).success);
const root=await mkdtemp(join(tmpdir(),'makera-plan-test-'));
const request_path=join(root,'request.json'),output_directory=join(root,'existing');
await writeFile(request_path,'{}');await mkdir(output_directory);
await assert.rejects(runPlanning('bad',{request_path,output_directory}),/Unknown/);
await assert.rejects(runPlanning('analyze_setup',{request_path:'relative.json',output_directory}),/absolute/);
await assert.rejects(runPlanning('propose_retention',{request_path,output_directory}),/overwrite/);
console.log('Offline planning schemas, absolute paths and overwrite protection passed.');
