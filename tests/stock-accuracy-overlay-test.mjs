import assert from 'node:assert/strict';
import vm from 'node:vm';
import {stockAccuracyOverlay} from '../scripts/build-stock-accuracy-overlay.mjs';

await main();

async function main() {
  const data = fixture();
  const html = await stockAccuracyOverlay(data);
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match=>match[1]);
  assert.equal(scripts.length,4,'The offline file contains data, Three.js and both renderer scripts');
  assert.doesNotMatch(html,/<script\b[^>]*\bsrc\s*=/i);
  assert(!scripts[0].includes('<'),'Payload cannot terminate its own script element');
  const payload = JSON.parse(scripts[0]);
  assert.equal(payload.title,data.title);
  assert.deepEqual(Object.keys(payload.layers),['target','excess','overcut','excluded']);
  assert.equal(payload.layers.excess.boundary_sample_count,200);
  assert.equal(Buffer.from(payload.layers.excess.xyz,'base64').readFloatLE(8),3.5);
  assert.equal(Buffer.from(payload.layers.target.triangles,'base64').readUInt32LE(4),1);
  assert.equal(payload.metrics.surface_p95_mm,null);
  await invalidInputs();
  checkInteractions(scripts);
  const two=fixture();
  Object.assign(two.metrics,{scoped_iou:.95,finished_part_iou:.98,finished_part_basis:'estimated',
    release_status:'unplanned_connection',finished_part_excess_mm3:.5,scoped_waste_mm3:1});
  Object.assign(two.layers,{part_excess:two.layers.excess,scoped_waste:two.layers.excess});
  const html2=await stockAccuracyOverlay(two);
  const dual=[...html2.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match=>match[1]);
  checkInteractions(dual,true);
  two.metrics.finished_part_iou=1.1;
  await assert.rejects(stockAccuracyOverlay(two),/fraction/);
  console.log('Stock accuracy overlay: offline geometry, safe embedding, sampled layers, metrics and view controls passed.');
}

function fixture() {
  const points={kind:'points',positions:[1,2,3.5],size_mm:.1};
  return {title:'Part </script><script>unexpected()</script>',scope:{label:'Top-side ROI',excluded:['Holding stock']},
    metrics:{iou:.95,excess_mm3:1.5,overcut_mm3:2,tolerance_mm:.2,within_tolerance:.96,pitch_mm:.1},
    layers:{target:{positions:[0,0,0,20,0,0,0,20,0],indices:[0,1,2]},
      excess:{...points,displayed_count:1,boundary_sample_count:200},overcut:points,excluded:points}};
}

async function invalidInputs() {
  const empty=fixture(); empty.layers.target={positions:[],indices:[]};
  await assert.rejects(stockAccuracyOverlay(empty),/target mesh/);
  const badIndex=fixture(); badIndex.layers.target.indices=[0,1,9];
  await assert.rejects(stockAccuracyOverlay(badIndex),/triangle indices/);
  const badShape=fixture();badShape.layers.target.indices=[0,1];
  await assert.rejects(stockAccuracyOverlay(badShape),/triangle indices/);
  const badMetric=fixture();badMetric.metrics.iou=1.01;
  await assert.rejects(stockAccuracyOverlay(badMetric),/fraction/);
  badMetric.metrics.iou=NaN;await assert.rejects(stockAccuracyOverlay(badMetric),/Invalid metric/);
  const emptyErrors=fixture();emptyErrors.layers.excess={kind:'points',positions:[]};
  assert((await stockAccuracyOverlay(emptyErrors)).includes('"kind":"points","count":0'));
  const badCount=fixture();badCount.layers.excess.displayed_count=2;
  await assert.rejects(stockAccuracyOverlay(badCount),/Displayed sample count/);
}

function checkInteractions([json,three,software,viewer],dual=false) {
  const ids=new Map(),frames=[],draws=[];
  const id=name=>{if(!ids.has(name))ids.set(name,element());return ids.get(name);};
  id('payload').textContent=json;
  const context=vm.createContext({console:{warn(){},error(){}},atob,window:{devicePixelRatio:1},
    document:{getElementById:id,createElement:element,createTextNode:text=>({textContent:text})},
    requestAnimationFrame:cb=>frames.push(cb),ResizeObserver:class{observe(){}}
  });
  vm.runInContext(three,context);
  context.THREE.WebGLRenderer=class{
    constructor(){this.domElement=element();}
    setClearColor(){} setPixelRatio(){} setSize(){}
    render(scene,camera){draws.push({scene,camera});}
  };
  vm.runInContext(software,context);vm.runInContext(viewer,context);
  const flush=()=>{while(frames.length)frames.shift()();};flush();
  const canvas=id('stage').children[0], camera=draws.at(-1).camera, initialTop=camera.top;
  const meshes=draws.at(-1).scene.children.filter(item=>item.isMesh||item.isPoints);
  if(dual){
    assert.equal(id('scores').children[2].children[1].textContent,'Failed');
    assert.match(id('scores').children[0].children[0].textContent,/estimate/);
    const visible=()=>Array.from(meshes,x=>x.visible);
    assert.deepEqual(visible(),[true,true,true,false,false,false]);
    id('modes').children[1].fire('click');flush();
    assert.deepEqual(visible(),[true,false,true,false,true,false]);
    id('modes').children[2].fire('click');flush();
    assert.deepEqual(visible(),[true,false,true,false,true,true]);
    return;
  }
  assert.equal(meshes.length,4);assert.equal(id('layers').children.length,4);
  assert.equal(id('layers').children[1].children.at(-1).textContent,'1 of 200 boundary samples shown');
  const excessBox=id('layers').children[1].children[0];excessBox.checked=false;excessBox.fire('change');flush();assert(!meshes[1].visible);
  id('opacity').value='75';id('opacity').fire('input');flush();assert.equal(meshes[0].material.opacity,.75);
  const topButton=id('views').children.find(b=>b.textContent==='Top');topButton.fire('click');flush();
  assert.equal(topButton.attributes['aria-pressed'],'true');
  id('axis').value='X';id('axis').fire('change');id('slice').value='250';id('slice').fire('input');flush();
  assert.equal(meshes[0].material.clippingPlanes[0].normal.x,-1);assert.equal(meshes[0].material.clippingPlanes[0].constant,5);
  id('reverse').checked=true;id('reverse').fire('change');flush();assert.equal(meshes[0].material.clippingPlanes[0].normal.x,1);
  canvas.fire('wheel',{deltaY:-150,preventDefault(){}});flush();assert(camera.top<initialTop);
  canvas.fire('keydown',{key:'Home',preventDefault(){}});flush();assert.equal(camera.top,initialTop);
  id('axis').value='';id('axis').fire('change');flush();assert.equal(meshes[0].material.clippingPlanes.length,0);
}

function element() {
  const listeners={};
  return {children:[],dataset:{},attributes:{},style:{},clientWidth:600,clientHeight:400,value:'',
    append(...items){this.children.push(...items);},prepend(item){this.children.unshift(item);},
    setAttribute(name,value){this.attributes[name]=value;},setPointerCapture(){},focus(){},
    addEventListener(event,cb){listeners[event]=cb;},fire(event,payload={}){listeners[event]?.(payload);}
  };
}
