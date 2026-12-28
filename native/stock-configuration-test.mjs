import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function main(){
  let shape=0,index=0,stock={length:300,width:210,height:3.2},values={},events=[],preview=false,setups=[{paths:[]}],badReadback=false,diameter=1;
  const pointer=()=>({value:null,writeS32(v){this.value=v;return this;},writeDouble(v){this.value=v;return this;}});
  const context=vm.createContext({
    Number,Memory:{alloc:pointer,allocUtf8String:s=>s},ptr:s=>s,widgets:0,
    readStatus:()=>({mainWindow:'main',designArea:'area',project:{stock_shape:shape===1?'rectangular':'cylindrical',stock_mm:stock,stock_diameter_mm:diameter}}),
    readSimulationState:()=>({active:preview}),readSetups:()=>({setups}),
    findNamedQtObjects:(_root,name)=>[name],readList:id=>['spin-'+id],qt:{children:id=>id,inherits:()=>true},
    exported:name=>{
      if(name.includes('setValue@'))return(id,v)=>{values[id]=v;events.push('value');};
      if(name.includes('setCurrentIndex@'))return(_id,v)=>{index=v;events.push('shape-ui');};
      if(name.includes('currentIndex@'))return()=>index;
      throw Error('Unexpected export '+name);
    },
    invokeLifecycleSlot:(object,name,args,types)=>{
      events.push(name);
      if(name==='on_cmbShape_activated'){assert.equal(object,'pageStockWgt');assert.equal(args[0].value,index);return;}
      assert.equal(name,'sltStockSizeChanged');assert.equal(object,'area');assert.deepEqual(Array.from(types),['double','double','double','double','StockShapeType']);
      assert.equal(args[4].value,index);
      if(index===1)assert.deepEqual(Array.from(args.slice(0,3),a=>a.value),['dspbLength','dspbWidth','dspbHeight'].map(k=>values['spin-'+k]));
      else assert.deepEqual([args[0].value,args[3].value],[values['spin-dspbLength'],values['spin-dspbDiameter']]);
      if(!badReadback){shape=index;diameter=args[3].value;stock={length:args[0].value,width:args[1].value,height:args[2].value};}
    }
  });
  vm.runInContext(await readFile('native/project-bridge.js','utf8'),context);
  context.findNamedQtObjects=(_root,name)=>[name];
  for(const request of [{length:290,width:200,height:3.2},{length:300,width:210,height:3.2}]){
    const result=context.configureStock(request);assert.equal(result.ok,true);assert.equal(result.stock_shape,'rectangular');assert.deepEqual(stock,request);
  }
  const cylinder=context.configureStock({shape:'cylindrical',length:80,diameter:36});
  assert.equal(cylinder.stock_shape,'cylindrical');assert.equal(cylinder.stock_diameter_mm,36);assert.deepEqual(stock,{length:80,width:36,height:36});
  assert.throws(()=>context.stockDimensions({shape:'cylindrical',length:80,diameter:NaN}),/finite positive/);
  assert.throws(()=>context.stockDimensions({shape:'sphere',length:80,diameter:36}),/Unsupported/);
  assert(events.indexOf('shape-ui')<events.indexOf('sltStockSizeChanged'));
  for(const blocked of [[{paths:[]},{paths:[{}]}],[{paths:[{}]}]]){setups=blocked;assert.throws(()=>context.configureStock(stock),/any setup/);}
  setups=[{paths:[]}];preview=true;assert.throws(()=>context.configureStock(stock),/Preview/);preview=false;
  assert.throws(()=>context.configureStock({...stock,height:NaN}),/finite positive/);
  shape=0;badReadback=true;assert.throws(()=>context.configureStock(stock),/verification failed/);
  console.log('Stock: rectangle/cylinder round trip, diameter readback, repeated dimensions, native/UI shape verification, false-success rejection, all-setup CAM and Preview guards passed');
}

await main();
