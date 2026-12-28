(() => {
  'use strict';
  const colors = {target: '#758792', excess: '#1478d5', overcut: '#d64145', excluded: '#8b969d', part_excess:'#1478d5', scoped_waste:'#ed850c'};
  const names = {target: 'Target CAD', excess: 'Excess material', overcut: 'Overcut', excluded: 'Excluded stock / tabs', part_excess:'Part excess', scoped_waste:'Scoped waste'};
  const presets = {Isometric: [1.15,-1.55,1], Top: [0,0,1], Front: [0,-1,0], Right: [1,0,0], Bottom: [0,0,-1]};
  const $ = id => document.getElementById(id);
  const number = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });
  const V = THREE.Vector3;
  const state = {layers: [], scene: new THREE.Scene(), camera: new THREE.OrthographicCamera(), target: new V(),
    bounds: new THREE.Box3(), center: new V(), zoom: 1, azimuth: 0, polar: 0, pending: false, opacity: .4,
    axis: '', upper: false, section: .5, activeView: 'Isometric'};

  function main() {
    const data = JSON.parse($('payload').textContent);
    showSummary(data);
    prepareGeometry(data.layers);
    prepareRenderer();
    prepareControls();
    prepareModes(data.metrics);
    startView('Isometric', true);
    new ResizeObserver(scheduleDraw).observe($('stage'));
    scheduleDraw();
  }

  function showSummary(data) {
    document.title = data.title + ' · Stock accuracy';
    $('title').textContent = data.title;
    $('scope').textContent = data.scope.label;
    if (data.scope.excluded.length) showText('exclusions', 'Excluded from comparison · ' + data.scope.excluded.join(' · '));
    if (data.scope.note) showText('scope-note', data.scope.note);
    const m = data.metrics;
    if(m.scoped_iou!=null) showScores(m);
    for (const [label, value, unit, scale] of [
      ...(m.scoped_iou==null ? [['Scoped IoU',m.iou,'%',100]] : []), ['Scoped excess',m.excess_mm3,'mm³'], ['Overcut',m.overcut_mm3,'mm³'],
      ['Surface distance P95',m.surface_p95_mm,'mm'], ['Within tolerance',m.within_tolerance,'%',100],
      ['Tolerance',m.tolerance_mm,'mm'], ['Grid pitch',m.pitch_mm,'mm']
    ]) {
      const group = document.createElement('div'), term = document.createElement('dt'), metric = document.createElement('dd');
      term.textContent = label;
      metric.textContent = value == null ? '—' : number.format(value*(scale ?? 1));
      if (value != null) {
        const small = document.createElement('small'); small.textContent = ' '+unit; metric.append(small);
      }
      group.append(term, metric); $('metrics').append(group);
    }
  }

  function showScores(m) {
    const pct=v=>v==null?'Unavailable':(100*v).toFixed(2)+'%';
    const estimate=m.finished_part_basis==='estimated', status=m.release_status;
    const pass=status==='released_on_grid', unknown=!status || ['unavailable_cropped','no_tabs_supplied','waste_anchor_unverified'].includes(status);
    const reason=status==='unplanned_connection'?'Still connected after virtual cuts':(status||'not checked').replaceAll('_',' ');
    const part=m.finished_part_excess_mm3;
    for(const [title,value,detail,css] of [
      ['Finished-part IoU'+(estimate?' · estimate':''),pct(m.finished_part_iou),part==null?'Requires full stock':number.format(part)+' mm³ part excess'],
      ['Scoped IoU',pct(m.scoped_iou),'Includes surrounding stock inside the review area'],
      ['Release check',pass?'Passed on grid':unknown?'Unverified':'Failed',reason,pass?'pass':unknown?'':'fail']
    ]){
      const card=document.createElement('section'), label=document.createElement('small'),score=document.createElement('b'),note=document.createElement('small');
      label.textContent=title;score.textContent=value;score.className=css||'';note.textContent=detail;
      card.append(label,score,note);$('scores').append(card);
    }
    $('method').textContent=estimate?
      'The part is still connected. The estimate treats edge-connected stock outside the filled CAD silhouettes and a one-cell margin as waste. This can hide defects at the joins. Surface statistics below use the original scope.':
      m.finished_part_iou==null?'Only the scoped measurement is available.':'Part IoU counts all stock connected to CAD after any explicit tab cuts. Surface statistics below use the original scope.';
  }

  function prepareModes(m) {
    if(m.finished_part_iou==null)return;
    const hint=document.createElement('span'), buttons=[];
    const modes=[
      ['Scoped',['excess'],'Blue includes all scoped excess.'],
      ['Finished part',['part_excess'],'Blue shows only excess attributed to the part.'],
      ['Show difference',['part_excess','scoped_waste'],'Orange marks '+number.format(m.scoped_waste_mm3)+' mm³ omitted from scoped excess.']
    ];
    function select(i){
      buttons.forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
      for(const layer of state.layers){
        if(['target','overcut'].includes(layer.id))continue;
        layer.obj.visible=layer.box.checked=modes[i][1].includes(layer.id);
        layer.control.hidden=!modes[i][1].includes(layer.id)&&layer.id!=='excluded';
        layer.control.style.display=layer.control.hidden?'none':'';
      }
      hint.textContent=modes[i][2];scheduleDraw();
    }
    modes.forEach(([label],i)=>{
      const b=document.createElement('button');b.textContent=label;b.addEventListener('click',()=>select(i));
      buttons.push(b);$('modes').append(b);
    });
    $('modes').append(hint);select(0);
  }

  function showText(id, text) {
    $(id).textContent = text; $(id).hidden = false;
  }

  function prepareGeometry(layers) {
    for (const [id, label] of Object.entries(names)) {
      const source = layers[id];
      if(['part_excess','scoped_waste'].includes(id)&&!source?.count)continue;
      if (!source?.count) { addLayerControl(id,label,null); continue; }
      const positions = decode(source.xyz,Float32Array);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
      const points = source.kind === 'points';
      let indices;
      if (!points) {
        if (source.triangles !== undefined) {
          indices = decode(source.triangles,Uint32Array);
          geometry.setIndex(new THREE.BufferAttribute(indices,1));
        }
        geometry.computeVertexNormals();
      }
      geometry.computeBoundingBox(); state.bounds.union(geometry.boundingBox);
      const style = {color:colors[id], transparent:id==='target'||id==='excluded', opacity:id==='target'?.4:id==='excluded'?.32:1,
        depthWrite:id!=='target'&&id!=='excluded'};
      const mat = points ? new THREE.PointsMaterial({...style,sizeAttenuation:false}) :
        new THREE.MeshPhongMaterial({...style,side:THREE.DoubleSide,shininess:12,flatShading:false});
      const obj = points ? new THREE.Points(geometry,mat) : new THREE.Mesh(geometry,mat);
      obj.renderOrder = id==='target'?2:id==='excluded'?1:0;
      const layer = {id, label, positions, indices, points, size:source.size_mm ?? 0, obj, mat, color:colors[id]};
      state.scene.add(obj); state.layers.push(layer); addLayerControl(id,label,layer,source);
    }
    state.bounds.getCenter(state.center);
    state.radius = Math.max(.001,state.bounds.getSize(new V()).length()/2);
    state.scene.add(new THREE.AmbientLight(0xffffff,.82));
    const key = new THREE.DirectionalLight(0xffffff,1); key.position.set(1,-2,3); state.scene.add(key);
    const fill = new THREE.DirectionalLight(0xe4f0ff,.5); fill.position.set(-2,1,-1); state.scene.add(fill);
  }

  function decode(encoded, Type) {
    const s = atob(encoded), bytes = new Uint8Array(s.length);
    for(let i=0;i<s.length;i++) bytes[i]=s.charCodeAt(i);
    return new Type(bytes.buffer);
  }

  function addLayerControl(id, label, layer, source) {
    const wrap = document.createElement('label'), box = document.createElement('input'), chip = document.createElement('i');
    wrap.className = 'layer'+(layer?'':' unavailable'); box.type = 'checkbox'; box.checked = Boolean(layer); box.disabled = !layer;
    chip.style.backgroundColor = colors[id]; chip.setAttribute('aria-hidden','true');
    wrap.append(box,chip,document.createTextNode(label)); $('layers').append(wrap);
    if (source?.boundary_sample_count > source.count) {
      const tip=document.createElement('span');
      tip.className='sampling-tip'; tip.id='sampling-'+id; tip.setAttribute('role','tooltip');
      tip.textContent=number.format(source.count)+' of '+number.format(source.boundary_sample_count)+' boundary samples shown';
      box.setAttribute('aria-describedby',tip.id); wrap.append(tip);
    }
    if(layer){layer.box=box;layer.control=wrap;}
    box.addEventListener('change',()=>{ layer.obj.visible=box.checked; scheduleDraw(); });
  }

  function prepareRenderer() {
    try {
      state.renderer = new THREE.WebGLRenderer({antialias:true,alpha:false});
      state.renderer.localClippingEnabled = true;
      state.renderer.setClearColor(0xe8eef0);
      state.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,2));
      state.canvas = state.renderer.domElement;
    } catch {
      state.canvas = document.createElement('canvas');
      state.software = createStockSoftwareView(state.canvas);
      $('caption').textContent += ' · Software projection';
    }
    state.canvas.tabIndex=0;
    state.canvas.setAttribute('aria-label','3D comparison. Use arrow keys to orbit, plus or minus to zoom, and Home to fit.');
    $('stage').prepend(state.canvas);
  }

  function prepareControls() {
    for (const name of [...Object.keys(presets),'Fit']) {
      const b=document.createElement('button'); b.type='button'; b.textContent=name; b.dataset.view=name;
      b.addEventListener('click',()=>name==='Fit'?fitView():startView(name)); $('views').append(b);
    }
    $('opacity').addEventListener('input',()=>{
      state.opacity=Number($('opacity').value)/100; $('opacity-value').value=$('opacity').value+'%';
      const target=state.layers.find(layer=>layer.id==='target'); target.mat.opacity=state.opacity;
      scheduleDraw();
    });
    $('axis').addEventListener('change',()=>{
      state.axis=$('axis').value.toLowerCase(); $('slice').disabled=!state.axis; $('reverse').disabled=!state.axis; scheduleDraw();
    });
    $('slice').addEventListener('input',()=>{state.section=Number($('slice').value)/1000;scheduleDraw();});
    $('reverse').addEventListener('change',()=>{state.upper=$('reverse').checked;scheduleDraw();});
    attachGestures(state.canvas);
  }

  function attachGestures(canvas) {
    const active=new Map();
    const point=e=>({x:e.clientX,y:e.clientY});
    canvas.addEventListener('pointerdown',e=>{
      if(e.button>2)return;
      canvas.focus({preventScroll:true}); canvas.setPointerCapture(e.pointerId);active.set(e.pointerId,point(e));
    });
    canvas.addEventListener('pointermove',e=>{
      const prev=active.get(e.pointerId);if(!prev)return;
      const other=[...active].find(([id])=>id!==e.pointerId)?.[1];
      const next=point(e);active.set(e.pointerId,next);
      if(other){
        const before=Math.hypot(prev.x-other.x,prev.y-other.y), after=Math.hypot(next.x-other.x,next.y-other.y);
        if(before>2&&after>2)zoomBy(after/before); pan((next.x-prev.x)/2,(next.y-prev.y)/2);
      }else if(e.shiftKey||(e.buttons&6))pan(next.x-prev.x,next.y-prev.y);
      else orbit(next.x-prev.x,next.y-prev.y);
    });
    const up=e=>active.delete(e.pointerId);
    for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,up);
    canvas.addEventListener('contextmenu',e=>e.preventDefault());
    canvas.addEventListener('wheel',e=>{
      e.preventDefault(); const factor=e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1;
      zoomBy(Math.exp(-Math.max(-300,Math.min(300,e.deltaY*factor))*.002));
    },{passive:false});
    canvas.addEventListener('keydown',e=>{
      const moves={ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowUp:[0,-12],ArrowDown:[0,12]};
      if(moves[e.key]){e.preventDefault();orbit(...moves[e.key]);}
      else if(['+','=','-','Home'].includes(e.key)){e.preventDefault();if(e.key==='Home')fitView();else zoomBy(e.key==='-'?.8:1.25);}
    });
  }

  function orbit(dx,dy) {
    state.activeView='';state.azimuth-=dx*.009;state.polar=Math.min(Math.PI-.001,Math.max(.001,state.polar-dy*.009)); scheduleDraw();
  }

  function pan(dx,dy) {
    const unit=2*state.camera.top/Math.max(1,state.canvas.clientHeight), basis=state.camera.matrixWorld;
    state.target.addScaledVector(new V().setFromMatrixColumn(basis,0),-dx*unit);
    state.target.addScaledVector(new V().setFromMatrixColumn(basis,1),dy*unit);scheduleDraw();
  }

  function zoomBy(factor) {
    state.zoom=Math.max(.12,Math.min(100,state.zoom*factor));scheduleDraw();
  }

  function startView(name,reset=false) {
    const d=new V(...presets[name]).normalize();
    state.activeView=name;state.azimuth=Math.abs(d.z)>.999?-Math.PI/2:Math.atan2(d.y,d.x);
    state.polar=Math.acos(d.z);
    if(reset)fitView();else scheduleDraw();
  }

  function fitView() {
    state.target.copy(state.center);state.zoom=1;scheduleDraw();
  }

  function scheduleDraw() {
    if(state.pending)return;state.pending=true;requestAnimationFrame(()=>{state.pending=false;draw();});
  }

  function draw() {
    const width=Math.max(1,state.canvas.clientWidth),height=Math.max(1,state.canvas.clientHeight);
    const half=state.radius*1.04/state.zoom*Math.max(1,height/width),camera=state.camera;
    camera.top=half;camera.bottom=-half;camera.right=half*width/height;camera.left=-camera.right;
    camera.near=state.radius*.005;camera.far=state.radius*12;
    const sp=Math.sin(state.polar);
    const direction=new V(sp*Math.cos(state.azimuth), sp*Math.sin(state.azimuth), Math.cos(state.polar));
    camera.position.copy(state.target).addScaledVector(direction,state.radius*4);
    if(sp<.00001)camera.up.set(0,Math.cos(state.polar)>0?1:-1,0);else camera.up.set(0,0,1);
    camera.lookAt(state.target);camera.updateProjectionMatrix();camera.updateMatrixWorld();
    const px=height/(2*half),plane=sectionPlane();
    for(const layer of state.layers){
      layer.mat.clippingPlanes=plane?[plane]:[];
      if(layer.points)layer.mat.size=Math.max(1,layer.size*px);
    }
    for(const btn of $('views').children)if(btn.dataset.view!=='Fit')btn.setAttribute('aria-pressed',String(btn.dataset.view===state.activeView));
    if(state.software)state.software.draw(state,width,height,px);
    else {state.renderer.setSize(width,height,false);state.renderer.render(state.scene,camera);}
  }

  function sectionPlane() {
    if(!state.axis){$('slice-value').value='—';return null;}
    const axis=state.axis,min=state.bounds.min[axis];
    state.cut=min+state.section*(state.bounds.max[axis]-min);
    $('slice-value').value=number.format(state.cut)+' mm';
    const normal=new V();normal[axis]=state.upper?1:-1;
    return new THREE.Plane(normal,state.upper?-state.cut:state.cut);
  }
  main();
})();
