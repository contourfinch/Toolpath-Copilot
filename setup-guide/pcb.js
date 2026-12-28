// Shared PCB illustration runtime. Each cap has one owner: no coplanar FR4 cap.
// shortcut: isolation halos illustrate artwork; use native evidence for actual cutter removal.
var pcbMaterials={};
const pcbStateNames={raw:'Bare copper',isolated:'Tracks isolated',coated:'Green mask · cured',open:'Mask removed over pads'};

async function preparePcbSurfaces(){
  const pcb=DATA.stock.pcb,[w,h]=pcb.size_mm,size=2048,scale=size/w,height=Math.round(h*scale);
  const canvas=color=>{const c=document.createElement('canvas');c.width=size;c.height=height;if(color){const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,size,height);}return c;};
  const tint=(image,color)=>{const c=canvas(),x=c.getContext('2d');x.drawImage(image,0,0,size,height);x.globalCompositeOperation='source-in';x.fillStyle=color;x.fillRect(0,0,size,height);return c;};
  const boardPath=new Path2D();pcb.outline.forEach(([x,y],i)=>i?boardPath.lineTo(x,y):boardPath.moveTo(x,y));boardPath.closePath();
  for(const [side,face] of Object.entries(pcb.faces)){
    const artwork=await loadPcbSvg(face.copper_svg),mask=face.mask_svg?await loadPcbSvg(face.mask_svg):null;
    const raw=canvas('#c4864c'),isolated=canvas('#c4864c'),green=canvas('#08643e');
    for(const [c,grooveColor,trackColor] of [[isolated,'#d7c58c','#e6aa62'],[green,'#055133','#158052']]){
      const x=c.getContext('2d'),groove=tint(artwork,grooveColor);
      for(let i=0;i<24;i++){const a=i*Math.PI/12;x.drawImage(groove,Math.cos(a)*pcb.isolation_width_mm*scale,Math.sin(a)*pcb.isolation_width_mm*scale);}
      x.drawImage(tint(artwork,trackColor),0,0);
    }
    const coated=canvas(),g=coated.getContext('2d');g.drawImage(isolated,0,0);g.save();g.translate(size/2,height/2);g.scale(scale,-scale);g.clip(boardPath);g.setTransform(1,0,0,1,0,0);g.drawImage(green,0,0);g.restore();
    const open=canvas(),o=open.getContext('2d');o.drawImage(coated,0,0);
    if(mask){const exposed=canvas(),x=exposed.getContext('2d');x.drawImage(isolated,0,0);x.globalCompositeOperation='destination-in';x.drawImage(mask,0,0,size,height);o.drawImage(exposed,0,0);}
    pcbMaterials[side]={};
    for(const [state,c] of Object.entries({raw,isolated,coated,open})){
      const x=c.getContext('2d');x.save();x.translate(size/2,height/2);x.scale(scale,-scale);x.setLineDash([.7,.65]);x.lineWidth=.07;x.strokeStyle='#f9ecc9bb';x.stroke(boardPath);x.restore();
      const map=new THREE.CanvasTexture(c);map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=4;
      pcbMaterials[side][state]=new THREE.MeshStandardMaterial({map,roughness:.5,metalness:state==='raw'||state==='isolated'?.38:.12,side:THREE.DoubleSide});
    }
  }
}

function loadPcbSvg(svg){
  return new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>reject(Error('Could not render supplied PCB artwork'));image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);});
}

function pcbStockMesh(data){
  const pcb=DATA.stock.pcb,state=data.pcb,group=new THREE.Group(),[w,h]=pcb.size_mm;
  const rectangle=()=>new THREE.Shape([[-w/2,-h/2],[w/2,-h/2],[w/2,h/2],[-w/2,h/2]].map(p=>new THREE.Vector2(...p)));
  const shape=points=>new THREE.Shape(points.map(p=>new THREE.Vector2(...p)));
  const addHoles=(s,holes)=>{for(const hole of holes){const p=new THREE.Path();p.absarc(...hole.center_mm,hole.diameter_mm/2,0,Math.PI*2,true);s.holes.push(p);}return s;};
  const boardHoles=pcb.holes.filter(hole=>state.drilled_groups.includes(hole.group));
  const wasteHoles=state.registered?pcb.registration_holes:[];
  if(state.profiled){
    addPcbSolid(group,addHoles(shape(pcb.outline),boardHoles),state);
    if(!state.released){const frame=rectangle();frame.holes.push(new THREE.Path(pcb.profile.outer.map(p=>new THREE.Vector2(...p))));addPcbSolid(group,addHoles(frame,wasteHoles),state);for(const tab of pcb.profile.tabs)addPcbTab(group,tab);}
  }else addPcbSolid(group,addHoles(rectangle(),[...boardHoles,...wasteHoles]),state);
  return group;
}

function addPcbSolid(group,shape,state){
  const [w,h,thickness]=DATA.stock.pcb.size_mm;
  const coreGeometry=new THREE.ExtrudeGeometry(shape,{depth:thickness,bevelEnabled:false,curveSegments:36});
  const walls=coreGeometry.groups.find(g=>g.materialIndex===1);
  coreGeometry.clearGroups();coreGeometry.setDrawRange(walls.start,walls.count);
  const core=new THREE.Mesh(coreGeometry,new THREE.MeshStandardMaterial({color:'#c6b67a',roughness:.85}));core.position.z=-thickness/2;core.userData.pcbWalls=true;group.add(core);
  for(const side of ['top','bottom']){
    const geometry=new THREE.ShapeGeometry(shape,36),pos=geometry.getAttribute('position'),uv=[];
    for(let i=0;i<pos.count;i++)uv.push((pos.getX(i)+w/2)/w,(pos.getY(i)+h/2)/h);
    geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    if(side==='bottom'){const a=geometry.index.array;for(let i=0;i<a.length;i+=3)[a[i+1],a[i+2]]=[a[i+2],a[i+1]];geometry.computeVertexNormals();}
    const material=pcbMaterials[side]?.[state.faces[side]]??new THREE.MeshStandardMaterial({color:'#c6b67a',side:THREE.DoubleSide});
    const cap=new THREE.Mesh(geometry,material);cap.position.z=(side==='top'?1:-1)*thickness/2;cap.userData.pcbFace=side;group.add(cap);
  }
}

function addPcbTab(group,tab){
  const pcb=DATA.stock.pcb,half=tab.connected_width_mm/2,far=pcb.profile.side==='bottom'?pcb.size_mm[2]/2:-pcb.size_mm[2]/2;
  const profile=[[-half,far],[0,far+(pcb.profile.side==='bottom'?-1:1)*tab.peak_mm],[half,far]],vertices=[];
  const p=(n,i)=>[tab.center_mm[0]+n*tab.normal[0]+profile[i][0]*tab.tangent[0],tab.center_mm[1]+n*tab.normal[1]+profile[i][0]*tab.tangent[1],profile[i][1]];
  const face=(a,b,c)=>vertices.push(...a,...b,...c),d=pcb.profile.cutter_diameter_mm;
  face(p(-.01,0),p(-.01,1),p(-.01,2));face(p(d+.01,2),p(d+.01,1),p(d+.01,0));
  for(let i=0;i<3;i++){const j=(i+1)%3,a=p(-.01,i),b=p(-.01,j),c=p(d+.01,j),e=p(d+.01,i);face(a,b,c);face(a,c,e);}
  const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));geometry.computeVertexNormals();
  const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:'#e4a342',roughness:.7,side:THREE.DoubleSide}));mesh.userData.tab=true;group.add(mesh);
}

function renderPcbStatus(step){
  const pcb=DATA.stock.pcb,state=DATA.stock.states[displayedStock(step)].pcb;
  const side=elevation<0?(step.pcb_action.side==='top'?'bottom':'top'):step.pcb_action.side;
  if(ui('stock-view').value!=='wireframe'){
    ui('cad-title').textContent='PCB process model · illustrated material state';
    ui('state-label').textContent=(side==='top'?'Top':'Bottom')+' face · '+(pcbStateNames[state.faces[side]]??'FR4')+(showIncoming?' · before operation':'');
  }
  ui('pcb-status').textContent=Object.entries(state.faces).map(([s,v])=>s+': '+pcbStateNames[v]).join(' · ')+' · Board holes '+pcb.holes.filter(h=>state.drilled_groups.includes(h.group)).length+' / '+pcb.holes.length+' · Waste registration '+(state.registered?pcb.registration_holes.length:'not made')+(state.profiled?(state.released?' · Tabs manually removed':' · '+pcb.profile.tabs.length+' holding tabs; conservative illustrated cores'):'');
  ui('pcb-tool').textContent=(step.step_kind==='manual'?'Manual stage':'CNC operation')+' · '+(step.tool??step.title);
  ui('compare').disabled=!DATA.stock.states[step.stock].previous_state||ui('stock-view').value==='wireframe';
  ui('compare').textContent=showIncoming?'Show result':'Before this operation';
}

function inspectPcbOtherFace(){
  // Inspect from below without modifying the saved setup or its flip transform.
  elevation=elevation<0?1.4:-1.4;azimuth=-Math.PI/2;
  ui('fixtures').checked=false;applyVisibility();render();
}
