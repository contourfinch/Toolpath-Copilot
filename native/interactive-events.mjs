// Group within a single operation in Studio coordinates. The evidence is a
// display sweep. Geometry patterns are hypotheses, never machine commands.
const types={
  axial:['Deep engagement','Check incoming stock and compare a shallower stepdown.'],
  settings:['Settings above recipe','Verify the tool profile, feed and spindle settings before changing geometry.'],
  rate:['High removal rate','Compare a smaller stepdown or a separate pass for the heavy section.']
};
const round=x=>+x.toFixed(5);
export function groupEvents({bins,checks,distance},s){
  const events=[],groups=[],index=new Map();
  const diameter=s.diameter, zTol=Math.max(.0005,s.pitch*.1);
  const ref=s.reference,nominal=ref?.depth*ref?.width*ref?.feed;
  // A run ends on a non-red interval, new contact, motion change, Z step
  // on a level path, or discontinuity between travel samples.
  for(let start=0;start<checks.length;){
    const first=checks[start];
    if(first.color!=='red'){start++;continue}
    const [,x,y,z]=bins[start];
    let end=start,peak=start;
    const box=[x,y,x,y],flags=new Set();
    while(end<checks.length){
      const c=checks[end],b=bins[end],prev=bins[end-1];
      if(c.color!=='red'||c.motion!==first.motion)break;
      if(end>start&&(c.entry||(first.motion==='Lateral'&&Math.abs(z-b[3])>zTol)||
        Math.hypot(b[1]-prev[1],b[2]-prev[2],b[3]-prev[3])>2+s.pitch))break;
      for(const f of c.exceeded)flags.add(f);
      if(b[0]>bins[peak][0])peak=end;
      box[0]=Math.min(box[0],b[1]);box[1]=Math.min(box[1],b[2]);
      box[2]=Math.max(box[2],b[1]);box[3]=Math.max(box[3],b[2]);
      end++;
    }
    const count=end-start;
    const kind=[...flags].some(f=>/feed|spindle/i.test(f))?'settings':
      flags.has('Axial engagement')?'axial':'rate';
    const level=first.motion==='Lateral'?z:null;
    const event={id:events.length+1,travel_mm:[start,Math.min(distance,end)],intervals:count,
      z_mm:level,bounds_xy_mm:box,peak_interval:peak,peak_mrr_mm3_min:checks[peak].mrr_mm3_min??null,
      entered:!!first.entry,motion:first.motion,exceeded:[...flags]};
    events.push(event);
    // Compare XY footprints to a fixed representative, avoiding chain merges.
    // Keep distinct locations separate even if they have the same exceedance.
    const tol=Math.max(1,diameter,2*s.pitch);
    const u=Math.floor(box[0]/tol),v=Math.floor(box[1]/tol);
    const key=(a,b)=>[kind,first.motion,a,b].join('/');
    let group=null,best=Infinity;
    if(level!==null){
      for(let a=u-1;a<=u+1;a++)for(let b=v-1;b<=v+1;b++){
        for(const candidate of index.get(key(a,b))??[]){
          const d=Math.max(...box.map((n,j)=>Math.abs(n-candidate.box[j])));
          if(d<=tol&&d<best){group=candidate;best=d}
        }
      }
    }
    if(!group){
      group={kind,box,events:[],peak,intervals:0};
      groups.push(group);
      if(level!==null){
        const id=key(u,v);
        if(!index.has(id))index.set(id,[]);
        index.get(id).push(group);
      }
    }
    if(bins[peak][0]>bins[group.peak][0])group.peak=peak;
    group.events.push(event);group.intervals+=count;
    start=end;
  }
  groups.sort((a,b)=>b.intervals-a.intervals||a.peak-b.peak);
  const findings=groups.map(({kind,events:members,peak,intervals},i)=>{
    const id='F'+String(i+1).padStart(3,'0');
    const levels=members.map(e=>e.z_mm).filter(z=>z!==null).sort((a,b)=>a-b);
    let last=-Infinity,layers=0;
    for(const z of levels)if(z-last>zTol){last=z;layers++}
    for(const event of members){
      event.finding_id=id;
      for(let j=event.travel_mm[0];j<event.travel_mm[0]+event.intervals;j++){
        checks[j].event_id=event.id;checks[j].finding_id=id;
      }
    }
    const [title,suggestion]=types[kind],value=checks[peak].mrr_mm3_min;
    return {id,title,events:members.length,layers:layers||null,intervals,peak_interval:peak,
      peak_mrr_mm3_min:value??null,above_nominal_pct:nominal>0&&value!=null&&checks[peak].motion==='Lateral'&&s.shape===1?
        round(100*(value/nominal-1)):null,
      peak_xyz_mm:bins[peak].slice(1,4),suggestion};
  });
  return {events,findings};
}
