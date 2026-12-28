import assert from 'node:assert/strict';
import {layoutFaceLabels} from './face-labels.mjs';

function main(){
  const width=300,height=200,ids=new Int32Array(width*height);
  // A ring-shaped face: its mean is in empty space, so anchor placement must find visible material.
  for(let y=65;y<135;y++)for(let x=95;x<165;x++)if(x<105||x>=155||y<75||y>=125)ids[y*width+x]=1;
  ids[110*width+180]=2;
  const buffer={width,height,ids,tokens:new Map([['mesh:25',1],['mesh:33',2],['mesh:99',3]])};
  const result=layoutFaceLabels(buffer,{width,height});
  assert.equal(result.visible_face_count,2);assert.equal(result.placed_count,2);assert.equal(result.omitted.length,0);
  assert(!result.labels.some(l=>l.face_id===99),'Occluded faces must not get labels');
  for(const label of result.labels){
    const token=buffer.tokens.get(`mesh:${label.face_id}`),[x,y]=label.anchor;
    assert.equal(ids[Math.floor(y)*width+Math.floor(x)],token,'Anchor must be on visible pixels, not a hole');
    assert(label.x>=0&&label.y>=0&&label.x+label.width<=width&&label.y+label.height<=height);
  }
  const [a,b]=result.labels;
  assert(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y);
  const cramped=layoutFaceLabels({...buffer,width:30,height:1,ids:new Int32Array(30).fill(1)},{width:30,height:1});
  assert.equal(cramped.visible_face_count,1);assert.equal(cramped.placed_count,0);assert.equal(cramped.omitted[0].face_id,25);
  const multiple=layoutFaceLabels({...buffer,tokens:new Map([['mesh:25',1],['other:25',2]])},{width,height});
  assert.equal(new Set(multiple.labels.map(l=>l.text)).size,2,'Duplicate face numbers need mesh-qualified labels');
  console.log('Face labels: visible IDs, real-pixel anchors, nonoverlap, omissions and mesh qualification passed');
}
main();
