import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('./face-geometry.js', import.meta.url), 'utf8'), context);
const describe = context.describeFaceSurface;
const points=[], normals=[];
for(let i=1;i<12;i++)for(let j=0;j<24;j++){
  const a=i*Math.PI/24,b=j*Math.PI/12,n=[Math.sin(a)*Math.cos(b),Math.sin(a)*Math.sin(b),Math.cos(a)];
  normals.push(n);points.push(n.map((v,k)=>[45,15,10][k]+10*v));
}
for(const sign of [1,-1]){
  const result=describe(points,normals.map(n=>n.map(v=>v*sign)));
  assert.equal(result.type,'sphere');assert.equal(result.orientation,sign===1?'convex':'concave');
  assert(Math.abs(result.radius_mm-10)<1e-8);assert(result.centre_mm.every((v,k)=>Math.abs(v-[45,15,10][k])<1e-8));
}
assert.equal(describe([[0,0,5],[1,0,5],[1,1,5],[0,1,5]],Array(4).fill([0,0,1])).type,'plane');
const cylinder=[],outward=[];
for(const z of [0,10])for(let i=0;i<24;i++){const a=i*Math.PI/12;cylinder.push([Math.cos(a),Math.sin(a),z]);outward.push([Math.cos(a),Math.sin(a),0]);}
assert.equal(describe(cylinder,outward).type,'unclassified');
assert.equal(describe(cylinder.map(p=>[p[0]*10,p[1]*10,p[2]*.001]),outward).type,'unclassified');
const poleNormals=normals.map(n=>n.slice());poleNormals[0]=[NaN,NaN,NaN];
assert.equal(describe(points,poleNormals).type,'sphere');
console.log('Face geometry: convex/concave sphere, plane, and cylinder rejection passed');
