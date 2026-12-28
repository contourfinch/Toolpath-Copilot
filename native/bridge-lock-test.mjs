import assert from 'node:assert/strict';
import {acquireBridgeLock} from './bridge-lock.mjs';

const studioPid=`test-${process.pid}`;
const release=await acquireBridgeLock(studioPid);
try{await assert.rejects(acquireBridgeLock(studioPid),/busy/);}finally{await release();}
const again=await acquireBridgeLock(studioPid);await again();await again();
console.log('Bridge lock: concurrent owner rejected; release and reacquisition passed');
