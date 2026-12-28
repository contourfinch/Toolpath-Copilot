import assert from 'node:assert/strict';
import {colorFaceLabels,coloredFaceMask} from './face-colors.mjs';
import {limitFaceLabels} from './face-labels.mjs';

function main(){
  const buffer={width:4,height:2,ids:new Int32Array([1,1,2,2,1,1,2,0]),tokens:new Map([['mesh:1',1],['mesh:2',2]])};
  const layout={labels:[{mesh_id:'mesh',face_id:1,visible_pixels:4},{mesh_id:'mesh',face_id:2,visible_pixels:3}],omitted:[],placed_count:2};
  const cache=new Map(),styled=colorFaceLabels(buffer,layout,cache);
  assert.notDeepEqual(cache.get('mesh:1'),cache.get('mesh:2'),'New screen neighbors should have distinct colors');
  const original=JSON.stringify([...cache]);
  colorFaceLabels({...buffer,ids:new Int32Array([2,2,1,1,0,2,1,1])},layout,cache);
  assert.equal(JSON.stringify([...cache]),original,'Colors must remain stable after view changes');
  for(const label of styled.labels){
    assert(/^#[0-9a-f]{6}$/.test(label.color_hex));assert(['#000000','#ffffff'].includes(label.text_color));
    const linear=label.color_rgb.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
    const l=linear[0]*.2126+linear[1]*.7152+linear[2]*.0722;
    const contrast=label.text_color==='#000000'?(l+.05)/.05:1.05/(l+.05);assert(contrast>=4.5);
  }
  const mask=coloredFaceMask(buffer,cache);assert.equal(mask[3],72);assert.equal(mask[7*4+3],0);
  const selected=coloredFaceMask(buffer,cache,72,new Set(['mesh:1']));assert.equal(selected[2*4+3],0);
  const limited=limitFaceLabels(layout,1);assert.equal(limited.labels[0].face_id,1);assert.equal(limited.filtered_count,1);assert.equal(limited.omitted.length,0);
  assert.equal(layout.labels.length,2);assert.throws(()=>limitFaceLabels(layout,0),/limit/);
  console.log('Face colors: stable assignments, neighbor distinction, text contrast, transparent masks and explicit area filtering passed');
}
main();
