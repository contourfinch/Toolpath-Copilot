'use strict';
const $=id=>document.getElementById(id),P=window.camProject,T=window.THREE;
const playback='Playback analysis';
const slug=name=>name.toLowerCase().replaceAll(' ','-');
const views=['Model','Placement','Simulation',playback,'Accuracy','Clusters'];
const program=[];
for(const [key,layout] of Object.entries(P?.setups||{})){
  layout.operations.forEach((op,index)=>{
    const row=P.simulations.findLast(s=>s.setup===key&&s.ids?.at(-1)===op.id&&
      (!s.fingerprints||s.ids.every((id,i)=>layout.operations.find(o=>o.id===id)?.fingerprint===s.fingerprints[i])));
    const estimate=P.replay?.[key]?.[op.id];
    program.push({key,layout,op,index,row,estimate,model:row?.model||estimate?.model});
  });
}
const timeline=program.filter(r=>r.model);
const traces=program.filter(r=>r.estimate?.trace);
const clips=P?.recordings||[];
const savedKey='cam-focus:'+P?.source+':'+P?.analysis?.model;
let closeup=false,chartFirst=0,chartCount=0,overview;
let marks=new Set(),chartData,film,peak=0,sceneTool,traceRow;
try{marks=new Set(JSON.parse(localStorage.getItem(savedKey)||'[]'))}catch{}
const cache=new Map(),resolvers=new Map(),panes=[];
let mode='Model',choice=-1,face=0,stamp=0,timer,busy=false;
const orbit={a:-1.02,b:.55,zoom:1,pan:new T.Vector3()};
const fmt=(n,d=1)=>Number.isFinite(n)?Number(n.toFixed(d)).toLocaleString('en-US',{maximumFractionDigits:d}):'—';
const pct=n=>Number.isFinite(n)?fmt(n*100,3)+'%':'—';
const stats=()=>P.analysis?.stale?{}:P.analysis?.metrics||{};
const center=()=>new T.Vector3(...P.bounds[0]).lerp(new T.Vector3(...P.bounds[1]),.5);
const size=()=>new T.Vector3(...P.bounds[0]).distanceTo(new T.Vector3(...P.bounds[1]));
const label=(el,text)=>{$(el).textContent=text};
function item(parent,tag,text){
  const node=document.createElement(tag);node.textContent=text;$(parent).append(node);return node;
}
function button(parent,text,fn,selected=false){
  const b=item(parent,'button',text);b.onclick=fn;b.classList.toggle('on',selected);return b;
}
function note(text){label('note',text)}
function warn(text){$('wait').hidden=false;label('wait',text)}
function stop(){clearInterval(timer);timer=null;label('play','Play')}

window.camAsset=async(id,b64)=>{
  const receiver=resolvers.get(id);
  if(!receiver)return;
  try{
    const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    receiver.resolve(await new Response(stream).json());
  }catch(e){receiver.reject(e)}
  finally{resolvers.delete(id)}
};
function load(id){
  if(!/^[a-f0-9]{64}$/.test(id))throw Error('Missing display reference');
  if(!cache.has(id)){
    const request=new Promise((resolve,reject)=>{
      resolvers.set(id,{resolve,reject});
      const script=document.createElement('script');
      script.onerror=()=>{resolvers.delete(id);reject(Error('Display artifact missing. Restore this project’s artifacts or refresh the view.'))};
      script.onload=()=>script.remove();script.src='../artifacts/views/'+id+'.js';document.head.append(script);
    });
    cache.set(id,request);
    if(cache.size>15)cache.delete(cache.keys().next().value);
  }
  return cache.get(id);
}

function operationList(entries){
  let group;
  for(const entry of program){
    const i=entries.indexOf(entry);
    if(entry.key!==group){group=entry.key;item('list','strong',group).className='group'}
    const b=button('list',entry.op.name,()=>select(mode,i),i>=0&&choice===i);
    b.disabled=i<0;
    const sub=document.createElement('span');
    const old=mode===playback?entry.estimate?.historical:entry.row?entry.row.stale:entry.estimate?.historical;
    sub.textContent=i<0?(entry.op.sampled?'Uncertain · sampled motion':'No matching data'):
      (old?'Historical · ':'')+(mode===playback?'Ø'+fmt(entry.estimate.diameter,3)+' mm · '+fmt(entry.op.mm/1000,2)+' m':
      entry.row?'Studio snapshot':'Estimated stock');
    if(mode===playback&&i<0)sub.style.color=palette.purple;
    b.append(sub);
  }
  if(mode===playback&&clips.length){
    item('list','strong','Studio recordings').className='group';
    clips.forEach((f,i)=>button('list',f.setup+' · Clip '+(i+1)+(f.stale?' · historical':''),()=>select(mode,i+traces.length),choice===i+traces.length));
  }

}
function clusterList(primary,a){
  const sorted=[...a.findings].sort((a,b)=>(b.volume_mm3??-1)-(a.volume_mm3??-1)||a.id.localeCompare(b.id));
  const selected=()=>sorted.filter(f=>marks.has(f.id));
  const download=button('tools','',()=>{
    const result={format:'cam-cluster-focus-v1',project:P.name,revision:P.head,step_sha256:P.source,
      analysis_asset:P.analysis.model,columns_sha256:P.analysis.columns,historical:!!P.analysis.stale,
      clusters:selected().map(({points,...data})=>data)};
    const anchor=document.createElement('a');
    anchor.href=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)+'\n'],{type:'application/json'}));
    anchor.download=P.name.replace(/[^\w.-]/g,'-')+'-cluster-focus.json';
    anchor.click();setTimeout(()=>URL.revokeObjectURL(anchor.href),3000);
  });
  const update=()=>{
    download.disabled=!selected().length;
    download.textContent='Export marked ('+selected().length+') ↓';
    try{localStorage.setItem(savedKey,JSON.stringify([...marks]))}catch{}
  };
  update();
  button('tools','All findings · largest first',()=>select(mode),choice<0);
  sorted.forEach((f,i)=>{
    const div=item('list','div','');div.className='finding';
    const mark=document.createElement('input');mark.type='checkbox';mark.checked=marks.has(f.id);
    mark.setAttribute('aria-label','Mark '+f.id);
    mark.onchange=()=>{if(mark.checked)marks.add(f.id);else marks.delete(f.id);update()};
    div.append(mark);
    const b=button('list',f.id+' · '+f.kind.replaceAll('_',' '),()=>select(mode,i),choice===i);
    div.append(b);
    const sub=document.createElement('span');
    sub.textContent=fmt(f.volume_mm3,3)+' mm³ · '+f.priority;b.append(sub);
    if(choice<0||choice===i)points(primary,f.points.length?f.points:[f.focus_mm],/overcut|loss|missing/.test(f.kind)?0xdc4126:0x166ad7,choice<0?3:5);
  });
  const f=sorted[choice];
  if(f)note('XYZ '+f.focus_mm.map(x=>fmt(x,3)).join(', ')+' mm');
}
function detail(enabled){
  if(enabled===closeup)return;
  closeup=enabled;
  $('detail').setAttribute('aria-pressed',String(enabled));
  label('detail',enabled?'Overview':'Close-up');
  if(enabled){
    overview={zoom:orbit.zoom,pan:orbit.pan.clone()};
    orbit.zoom=Math.max(2.5,size()/Math.max(14,traceRow.estimate.diameter*7));
  }else{
    orbit.zoom=overview.zoom;orbit.pan.copy(overview.pan);
  }
}
const palette={gray:'#788999',green:'#00835b',red:'#d03433',purple:'#7840b7'};
const names={gray:'No significant removal',green:'Within recipe',red:'Review',purple:'Uncertain'};
const priority={gray:0,green:1,purple:2,red:3};
function recipePanel(r){
  const card=item('tools','div','');card.className='recipes';
  const heading=document.createElement('strong');heading.textContent='Travel intervals';card.append(heading);
  for(const [color,title] of Object.entries(names)){
    const row=document.createElement('div'),chip=document.createElement('i'),count=document.createElement('b');
    chip.style.background=palette[color];count.textContent=fmt(r.summary?.[color],0);
    row.append(chip,title,count);card.append(row);
  }
  const caption=document.createElement('span'),ref=r.settings?.reference;
  caption.textContent=ref?'Makera · '+ref.material+' · Ø'+fmt(r.diameter,3)+' mm':'No matching catalog recipe';
  card.append(caption);
  $('redJump').disabled=!r.summary?.red;
  $('entryJump').disabled=!r.summary?.entries;
}
function findingPanel(trace){
  const findings=trace.findings||[];
  if(!findings.length)return;
  const panel=item('tools','section','');panel.className='patterns';
  const heading=document.createElement('strong');
  heading.textContent=fmt(trace.events.length,0)+' events · '+fmt(findings.length,0)+' findings';
  const list=document.createElement('select');list.id='cutFinding';
  list.setAttribute('aria-label','Cutting finding');
  for(const finding of findings)list.add(new Option(finding.id+' · '+finding.title,finding.id));
  const stats=document.createElement('div'),hint=document.createElement('div'),nav=document.createElement('div');
  stats.className='patternStats';nav.className='patternNav';
  const previous=document.createElement('button'),go=document.createElement('button'),next=document.createElement('button');
  previous.textContent='‹';next.textContent='›';
  previous.setAttribute('aria-label','Previous occurrence');next.setAttribute('aria-label','Next occurrence');
  go.setAttribute('aria-label','Jump to finding peak');
  nav.append(previous,go,next);panel.append(heading,list,stats,hint,nav);
  const groups=new Map(findings.map(f=>[f.id,[]]));
  for(const event of trace.events)groups.get(event.finding_id).push(event);
  const jump=value=>{stop();$('progress').value=value;seek()};
  function update(check){
    if(check?.finding_id)list.value=check.finding_id;
    const f=findings[list.selectedIndex],events=groups.get(f.id);
    panel.activeEvents=events;
    const pos=events.findIndex(e=>e.id===check?.event_id);
    const layers=f.layers?' · '+f.layers+(f.layers===1?' layer':' layers'):'';
    stats.textContent=fmt(f.intervals,0)+' red intervals'+layers+
      (f.above_nominal_pct>0?' · Peak +'+fmt(f.above_nominal_pct,1)+'% MRR':'');
    hint.textContent=f.suggestion;
    $('chart').title='Top marks show '+f.id+' · '+events.length+(events.length===1?' event':' events');
    go.textContent=pos<0?'Peak · '+events.length+(events.length===1?' event':' events'):'Peak · Event '+(pos+1)+' / '+events.length;
    go.title='Jump to the highest removal in this finding';
    go.onclick=()=>jump(f.peak_interval);
    previous.disabled=next.disabled=events.length===1;
    previous.onclick=()=>jump(events[pos<=0?events.length-1:pos-1].peak_interval);
    next.onclick=()=>jump(events[(pos+1)%events.length].peak_interval);
  }
  list.onchange=()=>jump(findings[list.selectedIndex].peak_interval);
  panel.follow=update;
  update();
}
function showInterval(i){
  const check=chartData.checks?.[i]||{color:'purple',motion:'Unavailable',reason:'Refresh to recalculate'};
  const s=traceRow.estimate.settings||{},ref=s.reference||{};
  $('state').style.background=palette[check.color];
  label('state',names[check.color]);
  label('motion',check.motion+(check.entry?' · Entry':''));
  label('why',(check.finding_id?check.finding_id+' · ':'')+check.reason);
  const panel=$('cutFinding')?.parentElement;
  if(panel&&panel.lastEvent!==check.event_id){panel.lastEvent=check.event_id;panel.follow(check)}
  const fields=[
    ['AXIAL · MM',check.axial_mm,ref.depth,3],
    ['EFF. WIDTH · MM · INFO',check.radial_mm,null,4],
    ['EST. MRR · MM³/MIN',check.mrr_mm3_min,check.motion==='Lateral'&&s.shape===1?ref.feed*ref.depth*ref.width:null,0],
    ['FEED · MM/MIN',check.feed_mm_min,check.motion==='Plunge'?ref.plunge:check.motion==='Lateral'?ref.feed:null,0],
    ['RPM',s.rpm,ref.rpm,0]
  ];
  for(const [index,[name,value,reference,d]] of fields.entries()){
    const el=$('metrics').children[index];
    el.querySelector('small').textContent=name;
    if(index===1)el.title='Width does not trigger a warning. Estimated from removal / travel / axial depth. Raw span '+fmt(check.span_mm,4)+' mm.';
    const strong=el.querySelector('strong');
    strong.textContent=fmt(value,d);
    const sub=document.createElement('span');
    if(index!==1){sub.textContent=' / '+fmt(reference,d);strong.append(sub);}
  }
  label('basis',check.chip_mm_tooth!=null?'≈ '+fmt(check.chip_mm_tooth,4)+' mm/tooth':
    check.mm_per_rev!=null?'≈ '+fmt(check.mm_per_rev,4)+' mm/rev':'Feed unresolved');
}
function jumpToMatch(kind){
  const checks=chartData?.checks;
  if(!checks)return;
  const start=+$('progress').value;
  for(let offset=1;offset<=checks.length;offset++){
    const i=(start+offset)%checks.length,c=checks[i];
    if(kind==='entry'?c.entry:c.color==='red'&&(i===0||checks[i-1].color!=='red')){
      stop();$('progress').value=i;seek();return;
    }
  }
}
function chartBars(){
  const {bins,checks}=chartData,w=$('chart').clientWidth;
  const dx=w/chartCount,display=[];
  for(let i=chartFirst;i<chartFirst+chartCount;i++){
    const x=dx<1?Math.floor((i-chartFirst)*dx):i-chartFirst;
    const prior=display[x],color=checks?.[i]?.color||'purple';
    if(prior===undefined||priority[color]>priority[checks?.[prior]?.color||'purple']||
      (color===(checks?.[prior]?.color||'purple')&&bins[i][0]>bins[prior][0]))display[x]=i;
  }
  return display;
}
function chart(v){
  if(!chartData||$('analysis').hidden)return;
  const canvas=$('chart'),w=canvas.clientWidth,h=canvas.clientHeight,ctx=canvas.getContext('2d');
  if(!w||!h)return;
  const dpr=Math.min(devicePixelRatio,2);
  canvas.width=w*dpr;canvas.height=h*dpr;ctx.scale(dpr,dpr);
  const bins=chartData.bins;
  chartCount=closeup?Math.min(31,bins.length):bins.length;
  chartFirst=Math.min(bins.length-chartCount,Math.max(0,v-Math.floor(chartCount/2)));
  const dx=w/chartCount,step=(h-12)/(Math.max(bins[peak][0],bins.at(-1)[0])||1);
  ctx.fillStyle='#e2ecf0';for(let i=0;i<4;i++)ctx.fillRect(0,h-1-i*(h-12)/3,w,1);
  chartData.display=chartBars();
  for(const [col,i] of chartData.display.entries()){
    const height=Math.max(3,bins[i][0]*step);
    ctx.fillStyle=palette[chartData.checks?.[i]?.color||'purple'];
    ctx.fillRect(dx<1?col:col*dx,h-height,Math.max(1,dx-(closeup?2:0)),height);
  }
  // A separate strip preserves the interval colors, including in close-up.
  const panel=$('cutFinding')?.parentElement;
  for(const event of panel?.activeEvents??[]){
    const [start,end]=event.travel_mm;
    if(end<=chartFirst||start>=chartFirst+chartCount)continue;
    ctx.fillStyle='#173b53';
    ctx.fillRect((start-chartFirst)*dx,1,Math.max(2,(end-start)*dx),v>=start&&v<end?6:3);
  }
  const x=(v-chartFirst+.5)*dx,y=h-bins[v][0]*step;
  ctx.fillStyle='#123753';ctx.fillRect(x-1,0,2,h);
  ctx.beginPath();ctx.arc(x,Math.min(h-5,y),5,0,Math.PI*2);ctx.fillStyle='#fff';ctx.fill();ctx.stroke();
}
async function analysisScene(primary,model,n,metric){
  operationList(traces);
  if(choice>=traces.length){
    film=clips[choice-traces.length];$('film').hidden=false;$('hint').hidden=true;
    transport(film.frames.length-1,0);seek();
    note(film.complete?'Studio recording':'Partial Studio recording');
    return;
  }
  traceRow=traces[choice];
  const {estimate:r,layout,op}=traceRow;
  const [trace,stock]=await Promise.all([load(r.trace),load(traceRow.model)]);
  if(n!==stamp)return;
  chartData=trace;
  const bins=trace.bins;
  peak=0;for(let i=1;i<Math.floor(trace.distance)&&i<bins.length;i++)if(bins[i][0]>bins[peak][0])peak=i;
  const matrix=new T.Matrix4().fromArray(layout.matrix).invert();
  mesh(primary,stock,0x97a8b1,.27);
  const xyz=[],colors=[];
  const paint=Object.fromEntries(Object.entries(palette).map(([k,hex])=>[k,new T.Color(hex).toArray()]));
  for(const [i,[,x,y,z]] of bins.entries()){
    xyz.push(x,y,z);
    colors.push(...paint[trace.checks?.[i]?.color||'purple']);
  }
  const path=add(primary,xyz,null,new T.PointsMaterial({vertexColors:true,size:2.6,sizeAttenuation:false}),T.Points);
  path.geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));path.applyMatrix4(matrix);
  const radius=r.diameter/2;
  sceneTool=new T.Mesh(new T.CylinderGeometry(radius,radius,Math.max(8,4*r.diameter),32)
    .rotateX(Math.PI/2).translate(0,0,Math.max(8,4*r.diameter)/2),
    new T.MeshStandardMaterial({color:0x51677b,roughness:.45,depthTest:false,side:T.FrontSide}));
  sceneTool.quaternion.setFromRotationMatrix(matrix);
  sceneTool.userData.alpha=1;sceneTool.renderOrder=10;primary.scene.add(sceneTool);
  const dot=add(primary,[0,0,0],null,new T.PointsMaterial({color:0x142a37,size:8,sizeAttenuation:false,depthTest:false}),T.Points);
  const halo=add(primary,[0,0,0],null,new T.PointsMaterial({color:0xffffff,size:12,sizeAttenuation:false,depthTest:false}),T.Points);
  halo.renderOrder=11;sceneTool.userData.halo=halo;
  sceneTool.userData.dot=dot;sceneTool.userData.matrix=matrix;dot.renderOrder=12;
  $('analysis').hidden=false;
  label('legend',(r.historical?'Historical · ':'')+op.name+' · End stock');
  recipePanel(r);
  findingPanel(trace);
  note('Estimated from display motion. '+(r.shape===5?'Drill approximated as flat. ':'')+
    fmt(trace.total,2)+' mm³ removed.'+(r.group_observed!=null?'\nInterval total · '+fmt(r.group_estimate,1)+' estimated / '+fmt(r.group_observed,1)+' Studio mm³':''));
  for(let i=0;i<5;i++)metric('','');
  transport(bins.length-1,peak);seek();
}
const placements=P?.placements||[];
let afterCut=false;
function placementName(key){
  return key.replace(/[-_]/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
}
function upFace(row){
  const m=P.setups[row.key].matrix;
  for(let i=0;i<3;i++)if(Math.abs(m[i*4+2])>.99999)
    return (m[i*4+2]>0?'+':'−')+'XYZ'[i];
  return 'Angled';
}
async function place(p,model,n,metric){
  const row=placements[choice],layout=P.setups[row.key];
  const [x,y,z]=row.dims,span=Math.max(...row.dims);
  const incoming=row.blank||row.before;
  const result=afterCut||!incoming;
  const controls=item('tools','div','');controls.className='states';
  for(const [text,active] of [['Before cut',false],['After cut',true]]){
    const b=button('tools',text,()=>{afterCut=active;refresh()},active===result);
    b.disabled=!active&&!incoming;controls.append(b);
  }
  placements.forEach((v,i)=>{
    const b=button('list',String(i+1).padStart(2,'0')+'   '+placementName(v.key),()=>select('Placement',i),choice===i);
    const sub=document.createElement('span');
    sub.textContent='STEP '+upFace(v)+' up  ·  '+v.dims.map(a=>fmt(a,2)).join(' × ')+' mm';b.append(sub);
  });
  const matrix=new T.Matrix4().fromArray(layout.matrix);
  const blank=!result&&row.blank;
  if(blank){
    mesh(p,model,0x297f90).applyMatrix4(matrix);
    const box=new T.Mesh(new T.BoxGeometry(x,y,z),new T.MeshStandardMaterial({color:0xe9b370,side:T.DoubleSide}));
    box.userData.alpha=.18;p.scene.add(box);
  }else{
    const data=await load(result?row.after:row.before);if(n!==stamp)return;
    mesh(p,data,0xe3aa68).applyMatrix4(matrix);
  }
  const geo=new T.BoxGeometry(x,y,z);
  const edge=new T.LineSegments(new T.EdgesGeometry(geo),new T.LineDashedMaterial({
    color:0x35586d,dashSize:span*.029,gapSize:span*.016,depthTest:false}));
  geo.dispose();edge.computeLineDistances();edge.userData.alpha=.55;edge.renderOrder=2;p.scene.add(edge);
  const grid=new T.GridHelper(span*1.35,20,0x7f9fab,0xabc4ce);
  grid.rotation.x=Math.PI/2;grid.position.z=-z/2-.08;grid.userData.alpha=.46;p.scene.add(grid);
  const origin={0:[-x/2,-y/2,z/2],2:[0,0,z/2],7:[0,0,-z/2]}[row.origin];
  const name={0:'Top front left',2:'Top center',7:'Bottom center'}[row.origin];
  p.placement={origin,dims:row.dims,span};
  const old=result?row.historical:row.incomingHistorical;
  const status=blank?'Blank with STEP inside':result?'After '+row.through+(row.through===1?' operation':' operations'):'Incoming from '+placementName(row.from);
  label('legend',placementName(row.key)+' · '+status+(old?' · Historical':''));
  note((origin?'Dashed outline = original blank. Zero stays fixed when stock is cut away.':'Origin unavailable for this setup.')+
    (!incoming?' No matched incoming stock.':''));
  metric('SETUP',(choice+1)+' / '+placements.length);metric('BLANK X × Y × Z · MM',row.dims.map(a=>fmt(a,3)).join(' × '));
  metric('WORK ORIGIN',name||'Unknown');metric('STEP AXIS UP',upFace(row));
  if(origin)metric('ZERO FROM FRONT LEFT · XY MM',fmt(origin[0]+x/2,3)+' · '+fmt(origin[1]+y/2,3));
}

// Labels are screen-sized, but attached to the setup frame and stock datum.
function placementLabels(p,w,h){
  const {origin,dims:[x,y,z],span}=p.placement;
  const layer=$('datum');
  const project=v=>{
    const a=new T.Vector3(...v).project(p.camera);
    return [(1+a.x)*w/2,(1-a.y)*h/2];
  };
  const ctx=layer.getContext('2d'),dpr=Math.min(devicePixelRatio,2);
  layer.width=w*dpr;layer.height=h*dpr;ctx.scale(dpr,dpr);
  ctx.lineCap='round';ctx.lineJoin='round';
  function line(a,b,color,width){
    ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.lineWidth=width;ctx.strokeStyle=color;ctx.stroke();
  }
  function tag([u,v],text,bg,color='white'){
    ctx.font='600 12px "Segoe UI",sans-serif';
    const width=ctx.measureText(text).width+14;
    ctx.fillStyle=bg;ctx.beginPath();ctx.roundRect(u-width/2,v-11,width,22,5);ctx.fill();
    ctx.fillStyle=color;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,u,v);
  }
  const front=project([0,-y/2-span*.095,-z/2]);
  if(orbit.b>.12)tag(front,'FRONT  −Y','#e3edf2','#35586d');
  if(!origin||$('showOrigin').getAttribute('aria-pressed')==='false')return;
  const [u,v]=project(origin);
  const colors=['#c83b30','#008060','#1963c5'];
  const rays=[];
  for(let i=0;i<3;i++){
    const end=origin.slice();end[i]+=1;
    const [ex,ey]=project(end),mag=Math.hypot(ex-u,ey-v);
    if(mag<.05)continue;
    const dx=(ex-u)/mag,dy=(ey-v)/mag;
    const length=Math.min(62,w*.105,h*.106),tip=[u+dx*length,v+dy*length];
    rays.push([dx,dy]);
    for(const [color,width] of [['white',6],[colors[i],3]]){
      line([u,v],tip,color,width);
      for(const sign of [-1,1])line(tip,[tip[0]-dx*8+sign*dy*4,tip[1]-dy*8-sign*dx*4],color,width);
    }
    tag([tip[0]+dx*17,tip[1]+dy*17],'+'+'XYZ'[i],colors[i]);
  }
  const offsets=[[-71,-26],[71,-26],[-71,26],[71,26],[0,47],[0,-47]];
  const [a,b]=offsets.find(([a,b])=>v+b>15&&v+b<h-15&&u+a>45&&u+a<w-45&&
    rays.every(([x,y])=>x*a+y*b<0||Math.abs(x*b-y*a)>33))||offsets[0];
  line([u,v],[u+a,v+b],'#12374b',1.5);
  tag([u+a,v+b],'Origin  0','#12374b');
  for(const [r,color] of [[8,'#12374b'],[6,'white'],[3,'#12374b']]){
    ctx.beginPath();ctx.arc(u,v,r,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
  }
}

function start(){
  if(!P)return warn('Open the dashboard inside an initialized project.');
  label('title',P.name);document.title=P.name+' · CAM';label('phase',P.phase);label('rev',P.head);
  for(const name of views)button('views',name,()=>{
    select(name);
    try{history.replaceState(null,'','#'+slug(name))}catch{}
  });
  for(const [name,a,b] of [['ISO',-1.02,.55],['Top',-Math.PI/2,Math.PI/2-.0001],['Front',-Math.PI/2,0],['Right',0,0]]){
    button('angles',name,()=>{Object.assign(orbit,{a,b,zoom:1});orbit.pan.set(0,0,0);draw()});
  }
  for(const k of ['alpha','slice','clip'])$(k).oninput=draw;
  $('progress').oninput=()=>{stop();seek()};
  const jump=value=>{stop();$('progress').value=value;seek()};
  $('previous').onclick=()=>jump(+$('progress').value-1);
  $('next').onclick=()=>jump(+$('progress').value+1);
  $('peak').onclick=()=>jump(peak);
  $('redJump').onclick=()=>jumpToMatch('red');
  $('entryJump').onclick=()=>jumpToMatch('entry');
  $('detail').onclick=()=>{stop();detail(!closeup);seek()};
  $('chart').onclick=e=>{
    const shown=chartData.display;
    if(shown?.length)jump(shown[Math.min(shown.length-1,Math.floor(e.offsetX/$('chart').clientWidth*shown.length))]);
  };
  $('showOrigin').onclick=()=>{
    const visible=$('showOrigin').getAttribute('aria-pressed')!=='true';
    $('showOrigin').setAttribute('aria-pressed',String(visible));
    label('showOrigin',visible?'Hide origin':'Show origin');draw();
  };
  $('play').onclick=()=>{
    if(timer)return stop();
    if(+$('progress').value>=+$('progress').max)$('progress').value=0;
    label('play','Pause');seek();
    timer=setInterval(()=>{
      if(busy)return;
      if(+$('progress').value>=+$('progress').max)return stop();
      $('progress').stepUp();seek();
    },mode==='Simulation'?950:film?180:90);
  };
  window.addEventListener('resize',()=>{chart(+$('progress').value);draw()});
  const fromLink=()=>[...$('views').children].find(b=>!b.disabled&&slug(b.textContent)===location.hash.slice(1));
  select('Model');
  if(fromLink())fromLink().click();
  window.addEventListener('hashchange',()=>{if(fromLink()&&fromLink().textContent!==mode)fromLink().click()});
}

function select(name,i=-1){
  if((mode==='Placement')!==(name==='Placement')){
    Object.assign(orbit,{a:-1.02,b:.55,zoom:1});orbit.pan.set(0,0,0);afterCut=false;
  }
  if(name==='Placement'&&i<0)i=0;
  stop();detail(false);mode=name;choice=i;face=0;
  if(name==='Simulation'&&i<0)choice=timeline.length-1;
  if(name===playback&&i<0)choice=0;
  refresh();
}
function refresh(){
  const n=++stamp;
  busy=true;
  render(n).catch(e=>{if(n===stamp){warn(e.message);stop()}}).finally(()=>{if(n===stamp)busy=false});
}
async function render(n){
  const available=[true,placements.length,timeline.length,traces.length+clips.length,P.analysis,P.analysis?.count];
  [...$('views').children].forEach((b,i)=>{b.disabled=!available[i];b.classList.toggle('on',views[i]===mode)});
  chartData=film=sceneTool=null;
  $('datum').hidden=true;$('showOrigin').hidden=true;
  $('transport').hidden=mode!=='Simulation';$('film').hidden=true;$('hint').hidden=false;
  $('analysis').hidden=true;
  $('metrics').classList.toggle('screen',mode===playback&&choice<traces.length);
  label('legend','');label('list','');label('tools','');label('listTitle',mode);note('');warn('Loading '+mode.toLowerCase()+'…');
  ensurePanes(1);
  for(const p of panes)clearScene(p);
  const model=await load(P.model);
  if(n!==stamp)return;
  const primary=panes[0];
  const metric=(k,value)=>{const div=item('metrics','div','');const s=document.createElement('small');s.textContent=k;div.append(s);
    const v=document.createElement('strong');v.textContent=value;div.append(v)};
  label('metrics','');
  if(mode==='Model'){
    const xyz=P.bounds[0].map((x,i)=>fmt(P.bounds[1][i]-x,3));
    metric('SIZE · MM',xyz.join(' × '));metric('STEP FACES',model.faces.length);
    metric('TRIANGLES',fmt(model.indices.length,0));metric('FEATURES',P.features.length);
  }else if(mode==='Accuracy'||mode==='Clusters'){
    const m=stats();metric('SCOPED IoU',pct(m.scoped));metric('PART IoU',pct(m.finished));metric('EXCESS · MM³',fmt(m.excess,3));
    metric('OVERCUT · MM³',fmt(m.overcut,3));metric('RELEASE',m.release||'—');
  }
  if(mode==='Model'){
    primary.model=mesh(primary,model,0x81b3c5);
    label('legend','Source STEP · mm');
    button('list','Whole model',()=>select(mode),choice<0);
    P.features.forEach((f,i)=>button('list',(f.critical?'◆ ':'')+f.name+' · '+f.status,()=>select(mode,i),choice===i));
    const f=P.features[choice];
    if(f)highlight(primary,model,f.face_ids);
    note(f?f.requirement||f.name:'Click a face to identify it in the source STEP. Face numbers are independent of Studio.');
    primary.pick=(index)=>{
      face=model.faces.find(f=>index<f.end)?.id;if(!face)return;
      highlight(primary,model,[face]);note('STEP face '+face+' · '+model.faces[face-1].type+'\nUse this number in chat.');draw();
    };
  }else if(mode==='Placement'){
    await place(primary,model,n,metric);if(n!==stamp)return;
    $('datum').hidden=false;$('showOrigin').hidden=!primary.placement.origin;
  }else if(mode==='Simulation'){
    operationList(timeline);
    const entry=timeline[choice],{row,estimate,op}=entry;
    transport(timeline.length-1,choice);label('time',(choice+1)+' / '+timeline.length);
    const data=await load(entry.model);if(n!==stamp)return;
    mesh(primary,data,0xe3aa68);
    label('legend',op.name+' · '+((row?row.stale:estimate?.historical)?'Historical · ':'')+
      (row?'Studio · '+fmt(row.pitch,3)+' mm grid':'Estimated stock'));
    metric('SETUP',entry.key);metric('OPERATION',entry.index+1+' / '+entry.layout.operations.length);
    metric('TOOL Ø · MM',fmt(op.tools?.[0]?.diameter,3));
    if(row)metric('STOCK · MM³',fmt(row.volume));
    if(estimate)metric('EST. REMOVED · MM³',fmt(estimate.estimated_mm3,2));
    if(estimate)button('tools','Inspect removal ↗',()=>{
      select(playback,traces.indexOf(entry));
      try{history.replaceState(null,'','#'+slug(playback))}catch{}
    });
    if(row?.stale||!row&&estimate?.historical)note('Saved history · check against the latest setup.');
  }else if(mode===playback){
    await analysisScene(primary,model,n,metric);if(n!==stamp)return;
  }else{
    const a=await load(P.analysis.model);if(n!==stamp)return;
    mesh(primary,model,0x7394a6,.35);
    label('legend',(P.analysis.stale?'Outdated · ':'')+'Blue excess · Red overcut');
    if(mode==='Accuracy'){
      for(const [key,pts] of Object.entries(a.points))points(primary,pts,key==='overcut'?0xdc4126:0x166ad7);
      item('list','strong','Whole model');note('Sampled boundary points in the source frame. Metrics use the original comparison grid.');
    }else{
      clusterList(primary,a);
    }
  }
  $('wait').hidden=true;
  const active=$('list').querySelector('.on'),aside=$('list').parentElement;
  if(active){
    const y=active.getBoundingClientRect().top-aside.getBoundingClientRect().top;
    const top=$('tools').offsetHeight;
    if(y<top||y+active.offsetHeight>aside.clientHeight)
      aside.scrollTop+=y-top-Math.max(0,(aside.clientHeight-top-active.offsetHeight)/2);
  }
  draw();
}
function transport(max,value){
  $('progress').max=max;$('progress').value=value;$('transport').hidden=max===0;label('time','');
}
function seek(){
  const v=+$('progress').value;
  if(film){
    const frame=film.frames[v];
    if(/^artifacts\/playback\/[0-9a-f-]+\/\d+\.png$/.test(frame.path))$('film').src='../'+frame.path;
    label('time',pct(frame.fraction));
  }else if(mode==='Simulation'){choice=v;refresh()}
  else if(chartData){
    const [volume,x,y,z]=chartData.bins[v],end=Math.min(v+1,chartData.distance);
    sceneTool.position.set(x,y,z).applyMatrix4(sceneTool.userData.matrix);
    sceneTool.userData.dot.position.copy(sceneTool.position);
    sceneTool.userData.halo.position.copy(sceneTool.position);
    if(closeup)orbit.pan.copy(sceneTool.position).sub(center());
    label('time',(v+1)+' / '+chartData.bins.length);
    label('rate','≈ '+fmt(volume,3)+' mm³ removed');
    label('bin',fmt(v,0)+'–'+fmt(end,3)+' mm of travel');
    showInterval(v);chart(v);draw();
  }
}
function ensurePanes(count){
  while(panes.length>count){
    const p=panes.pop();clearScene(p);p.renderer.dispose();p.el.remove();
  }
  while(panes.length<count){
    const el=item('scenes','article',''),renderer=new T.WebGLRenderer({antialias:true,alpha:true});
    const p={el,renderer,scene:new T.Scene(),camera:new T.OrthographicCamera(),lines:[]};
    panes.push(p);renderer.localClippingEnabled=true;renderer.setPixelRatio(Math.min(2,devicePixelRatio));
    const canvas=renderer.domElement;el.append(canvas);p.caption=document.createElement('b');el.append(p.caption);
    p.camera.up.set(0,0,1);
    let last=null;
    canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);last={x:e.clientX,y:e.clientY,moved:0}};
    canvas.onpointermove=e=>{
      if(!last)return;
      const dx=e.clientX-last.x,dy=e.clientY-last.y;last.x=e.clientX;last.y=e.clientY;last.moved+=Math.abs(dx)+Math.abs(dy);
      if(e.shiftKey||e.buttons===4){
        const scale=(p.camera.top-p.camera.bottom)/canvas.clientHeight;
        orbit.pan.add(new T.Vector3(-dx*scale,dy*scale,0).applyQuaternion(p.camera.quaternion));
      }else{
        orbit.a-=dx*.009;orbit.b=Math.min(1.5707,Math.max(-1.5707,orbit.b+dy*.009));
      }
      draw();
    };
    canvas.onpointerup=e=>{
      if(last&&last.moved<4&&p.pick){
        const rect=canvas.getBoundingClientRect(),ray=new T.Raycaster();
        ray.setFromCamera({x:2*(e.clientX-rect.left)/rect.width-1,y:1-2*(e.clientY-rect.top)/rect.height},p.camera);
        const hit=ray.intersectObject(p.model).find(v=>!p.plane||p.plane.distanceToPoint(v.point)>=0);
        if(hit)p.pick(hit.faceIndex);
      }
      last=null;
    };
    canvas.onpointercancel=()=>last=null;
    canvas.onwheel=e=>{e.preventDefault();orbit.zoom=Math.min(100,Math.max(.15,orbit.zoom*Math.exp(-e.deltaY*.001)));draw()};
  }
}
function clearScene(p){
  p.placement=null;
  for(const obj of [...p.scene.children]){
    p.scene.remove(obj);obj.geometry?.dispose();obj.material?.dispose();
  }
  p.pick=null;p.highlight=null;p.lines=[];p.caption.textContent='';
  p.scene.add(new T.HemisphereLight(0xffffff,0x93afc2,1.9));
  for(const [x,y,z,power] of [[4,-6,9,2.1],[-5,3,2,1.1]]){
    const light=new T.DirectionalLight(0xfffcf4,power);light.position.set(x,y,z);p.scene.add(light);
  }
}
function add(p,positions,indices,material,kind=T.Mesh,opacity=1){
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(positions.flat(),3));
  if(indices){g.setIndex(indices.flat());g.computeVertexNormals()}
  const obj=new kind(g,material);obj.userData.alpha=opacity;p.scene.add(obj);return obj;
}
function mesh(p,d,color,opacity=1){
  return add(p,d.positions,d.indices,new T.MeshStandardMaterial({color,side:T.DoubleSide,roughness:.72,flatShading:true}),T.Mesh,opacity);
}
function highlight(p,d,ids){
  if(p.highlight){p.scene.remove(p.highlight);p.highlight.geometry.dispose();p.highlight.material.dispose()}
  const a=[];
  for(const id of ids||[]){
    if(!d.faces[id-1])continue;
    for(let i=d.faces[id-2]?.end||0;i<d.faces[id-1].end;i++)a.push(d.indices[i]);
  }
  if(a.length)p.highlight=add(p,d.positions,a,new T.MeshBasicMaterial({color:0xfb8326,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));
}
function points(p,pts,color,size=2){
  if(pts.length)add(p,pts,null,new T.PointsMaterial({color,size,sizeAttenuation:false}),T.Points);
}
function draw(){
  $('slice').hidden=!$('clip').value;
  const axis='XYZ'.indexOf($('clip').value||'-');
  for(const p of panes){
    const {renderer,scene,camera,el}=p,w=el.clientWidth,h=el.clientHeight;
    if(!w||!h)continue;
    const c=p.placement?orbit.pan.clone():center().add(orbit.pan);
    const r=p.placement?Math.hypot(...p.placement.dims):size();
    const span=(p.placement ? .71 : .55)*r/Math.min(1,w/h)/orbit.zoom;
    const {a,b}=orbit;
    camera.position.copy(c).addScaledVector(new T.Vector3(Math.cos(a)*Math.cos(b),Math.sin(a)*Math.cos(b),Math.sin(b)),r*6);
    camera.lookAt(c);Object.assign(camera,{top:span,bottom:-span,left:-span*w/h,right:span*w/h,near:.001,far:12*r});
    camera.updateProjectionMatrix();renderer.setSize(w,h,false);
    const fraction=$('slice').value/100;
    const cut=axis<0?0:p.placement?p.placement.dims[axis]*(fraction-.5):P.bounds[0][axis]+(P.bounds[1][axis]-P.bounds[0][axis])*fraction;
    p.plane=axis<0?null:new T.Plane(new T.Vector3().setComponent(axis,-1),cut);
    for(const obj of scene.children){
      if(!obj.material)continue;
      const m=obj.material;m.clippingPlanes=p.plane?[p.plane]:[];
      m.opacity=obj.userData.alpha*(obj.isMesh&&obj!==p.highlight&&obj!==sceneTool?$('alpha').value/100:1);
      m.transparent=m.opacity<1||obj.renderOrder>=10;m.depthWrite=!m.transparent;
    }
    renderer.render(scene,camera);
    if(p.placement)placementLabels(p,w,h);
  }
}
try{start()}catch(e){warn(e.message)}
