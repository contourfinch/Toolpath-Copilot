// Compare against the installed recipe, not against other intervals or a force limit.
import {groupEvents} from './interactive-events.mjs';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {getToolDetails} from './tool-library.mjs';
import {asset,atomic,digest,exists,json,localFile,playbackVersion} from './interactive-store.mjs';

const positive=x=>Number.isFinite(x)&&x>0;
const norm=s=>typeof s==='string'?s.trim().toLowerCase():'';
const moves=['Lateral','Ramp','Plunge','Rising'];
const describe=mask=>moves.filter((_,i)=>mask&(1<<i)).join(' + ');
const round=x=>Number.isFinite(x)?+x.toFixed(5):null;

export function recipeFor(tool,material,read=getToolDetails){
  if(!tool?.id||!tool.materialPropertyId||!norm(material))return null;
  try{
    const found=read(tool.id,{tool_property_id:tool.materialPropertyId});
    if(found.source!=='makera'||found.id!==tool.id||found.type!==tool.toolType||
       !positive(found.diameter_mm)||!positive(tool.diameter)||Math.abs(found.diameter_mm-tool.diameter)>.0001||
       !positive(found.flute_length_mm)||!positive(tool.fluteLength)||Math.abs(found.flute_length_mm-tool.fluteLength)>.0001)return null;
    const [r]=found.material_profiles;
    if(found.material_profiles.length!==1||r.id!==tool.materialPropertyId||norm(r.material)!==norm(material))return null;
    return {source:'Makera catalog',material:r.material,id:r.id,rpm:r.spindleSpeed,feed:r.feedrate,
      plunge:r.plungeFeedrate,depth:r.stepDown,width:r.stepOverMM};
  }catch{return null}
}

// Bins store volume, xyz, cutting directions, entries, peak band height,
// peak projected span and all directions including air moves.
export function assess(bin,length,s){
  const [volume,,,,motion,entered,depth,width,travel]=bin;
  const {reference:r,feed,plunge,rpm,pitch,diameter,shape,flutes}=s;
  const row={motion:describe(motion||travel),entry:describe(entered)||null,
    axial_mm:motion&&motion!==4&&depth>0?depth:null,span_mm:width>0?width:null,radial_mm:null};
  const result=(color,reason)=>({...row,color,reason});
  if(!motion&&volume===0)return result('gray','No estimated removal');
  // Suppress only sub-cell dust in both volume and height. Preserve the raw
  // trace for audit and stock accounting. A narrow, deep bite stays visible.
  if(positive(pitch)&&volume<=pitch**3&&depth<=pitch*.01){
    row.entry=null;row.axial_mm=null;row.residual=true;
    return result('gray','Negligible grid residual');
  }
  const red=[],unknown=[];
  // The display pairs do not encode actual machine speeds. A mixed bin or a
  // ramp has no single known feed. Do not silently use the lateral recipe.
  const lateral=motion===1&&travel===1;
  const vertical=motion===4&&travel===4;
  const speed=lateral?feed:vertical?plunge:null;
  row.feed_mm_min=positive(speed)?speed:null;
  row.mrr_mm3_min=positive(speed)&&positive(length)?round(volume/length*speed):null;
  row.mm_per_rev=positive(speed)&&positive(rpm)?round(speed/rpm):null;
  row.chip_mm_tooth=lateral&&positive(flutes)&&positive(speed)&&positive(rpm)?round(speed/rpm/flutes):null;
  // Equivalent rectangular width, averaged over this travel interval.
  // Never score the distance between isolated touched cells as cutting width.
  if(lateral&&shape===1&&positive(length)&&positive(diameter)&&positive(volume)&&depth>pitch*.01)
    row.radial_mm=round(Math.min(diameter,volume/(length*depth)));
  if(!r)return result('purple','No exact cutter and material recipe');
  function check(name,value,standard,band=0){
    if(!positive(standard)||!Number.isFinite(value)||value<0){unknown.push(name+' unavailable');return}
    if(value>standard+band+1e-6)red.push(name);
    else if(value>standard+1e-6)unknown.push(name+' near grid resolution');
  }
  if(!positive(rpm)||!positive(r.rpm))unknown.push('RPM unavailable');
  else if(rpm>r.rpm)red.push('Spindle speed');
  else if(rpm!==r.rpm)unknown.push('Different spindle speed');
  for(const [mask,value,standard,label] of [[1,feed,r.feed,'Feed'],[4,plunge,r.plunge,'Plunge feed']]){
    if(!(motion&mask))continue;
    if(!positive(value)){unknown.push(label+' unavailable');continue}
    check(label,value,standard);
    // Comparing feed per revolution is equivalent to comparing chip load
    // ratios on the exact same cutter. No assumed flute count is needed.
    if(mask===1&&positive(rpm)&&positive(r.rpm)&&positive(standard))
      check('Feed per revolution',value/rpm,standard/r.rpm);
  }
  if(!lateral)unknown.push(vertical?'No plunge engagement recipe':motion===2&&travel===2?'Ramp feed unavailable':'No single feed for this move');
  if(shape!==1)unknown.push(shape===5?'Drill tip approximated':'Curved cutting edge');
  if(lateral&&shape===1){
    if(!positive(depth))unknown.push('Engagement unresolved');
    // A one-cell uncertainty screen only. It is not a calibrated error bound.
    check('Axial engagement',depth,r.depth,pitch);
    // Stepover contributes to nominal removal rate. Full-width slotting alone is not a warning.
    if(length<.999999)unknown.push('Partial interval');
    else if(positive(r.depth)&&positive(r.width)&&positive(r.feed)&&positive(speed))
      check('Removal rate',row.mrr_mm3_min,r.depth*r.width*r.feed,pitch*r.depth*r.feed);
    else unknown.push('Removal reference unavailable');
  }
  if(red.length){row.exceeded=red;return result('red',red.join(' · ')+' above recipe')}
  if(unknown.length)return result('purple',unknown.join(' · '));
  return result('green','Within the screened recipe');
}

export async function readTrace(root,id){
  if(!/^[a-f0-9]{64}$/.test(id))throw Error('Missing trace ID');
  const raw=await readFile(await localFile(root,join('artifacts','views',id+'.js')),'utf8');
  const bytes=gunzipSync(Buffer.from(raw.split('"')[3],'base64'));
  if(digest(bytes)!==id)throw Error('Playback trace changed');
  return JSON.parse(bytes);
}

export async function attachChecks(root,state,output){
  const references=new Map();
  for(const [key,layout] of Object.entries(state.setups)){
    for(const [i,op] of layout.operations.entries()){
      const row=output[key]?.[op.id];
      if(!row?.trace)continue;
      const tool=layout.details[i].path.tools[0];
      const id=JSON.stringify([tool.id,tool.materialPropertyId,tool.diameter,tool.fluteLength,tool.toolType]);
      if(!references.has(id))references.set(id,recipeFor(tool,state.configuration?.material));
      const reference=references.get(id);
      const flutes=state.configuration?.flutes_by_tool?.[tool.id];
      const settings={reference,tool_id:tool.id,tool_name:tool.toolName,diameter:row.diameter,shape:row.shape,pitch:row.pitch,
        feed:tool.feedrate,plunge:tool.plungeFeedrate,rpm:tool.spindleSpeed,flutes:Number.isInteger(flutes)?flutes:null,
        cutting_speed_m_min:positive(tool.spindleSpeed)?round(Math.PI*row.diameter*tool.spindleSpeed/1000):null};
      const token=digest(JSON.stringify([playbackVersion,row.trace,settings]));
      const cache=join(root,'artifacts','views',token+'.checks.json');
      let saved;
      try{saved=await json(cache)}catch{}
      if(!saved?.trace||!await exists(join(root,'artifacts','views',saved.trace+'.js'))){
        const trace=await readTrace(root,row.trace);
        const summary={gray:0,green:0,red:0,purple:0,entries:0,residuals:0};
        trace.checks=trace.bins.map((b,j)=>{
          const check=assess(b,Math.min(1,trace.distance-j),settings);
          summary[check.color]++;
          if(check.entry)summary.entries++;
          if(check.residual)summary.residuals++;
          return check;
        });
        Object.assign(trace,groupEvents(trace,settings));
        summary.events=trace.events.length;
        summary.findings=trace.findings.length;
        summary.repeated=trace.findings.filter(f=>f.layers>1).length;
        saved={trace:await asset(root,trace),summary};
        await atomic(cache,JSON.stringify(saved));
      }
      Object.assign(row,saved,{settings});
    }
  }
  return output;
}

// Read exactly the checks published alongside the job, without starting Studio.
export async function inspectPlayback(root,state,q={}){
  const missing={available:false,reason:'Refresh the dashboard to assess this project revision.'};
  let manifest;
  try{
    const text=await readFile(await localFile(root,'dashboard/manifest.js'),'utf8');
    manifest=JSON.parse(text.trim().slice('window.camProject='.length,-1));
  }catch{return missing}
  if(manifest.assessment_version!==playbackVersion||manifest.assessment_state!==digest(JSON.stringify(state)))return missing;
  const rows=[];
  for(const [setup,layout] of Object.entries(state.setups)){
    if(q.setup&&q.setup!==setup)continue;
    for(const op of layout.operations){
      if(q.operation_id&&op.id!==q.operation_id)continue;
      const r=manifest.replay?.[setup]?.[op.id];
      rows.push({setup,op,r});
    }
  }
  const total={available:false,operations:rows.length,assessed:0,historical:0,red:0,green:0,purple:0,gray:0,entries:0,residuals:0,events:0,findings:0,repeated:0};
  for(const {r} of rows){
    if(!r?.summary)continue;
    if(r.summary.findings===undefined)return missing;
    total.available=true;total.assessed++;
    if(r.historical)total.historical++;
    for(const key of ['red','green','purple','gray','entries','residuals','events','findings','repeated'])total[key]+=r.summary[key]??0;
  }
  if(q.compact)return total;
  const response={basis:'Estimated 1 mm intervals vs installed cutter/material recipe. Effective width is informational. Catalog stepover contributes to the removal rate reference. Gray = no significant removal, green = within screen, red = review exceedance, purple = uncertain. Historical stock is not current evidence.',
    summary:total};
  if(!q.operation_id){
    return {...response,operations:rows.map(({setup,op,r})=>({setup,id:op.id,name:op.name,historical:r?.historical,
      counts:r?.summary,unavailable:r?.summary?undefined:op.sampled?'Sampled motion':'No complete replay'}))};
  }
  if(rows.length!==1)throw Error('Select one matching operation ID and setup');
  const [{setup,op,r}]=rows;
  if(!r?.summary)return {...response,unavailable:op.sampled?'Sampled motion':'No complete replay'};
  const {bins,checks,distance,findings,events}=await readTrace(root,r.trace);
  if(!events||!findings)return missing;
  const common={...response,setup,operation:op.name,historical:r.historical,settings:r.settings,intervals:bins.length};
  const page=hits=>({...common,matches:hits.length,results:hits.slice(q.offset??0,(q.offset??0)+(q.limit??8))});
  if(q.interval===undefined){
    if(q.filter==='findings')return page(findings);
    if(q.filter==='events')return page(q.finding_id?events.filter(e=>e.finding_id===q.finding_id):events);
  }
  const hits=[];
  for(let i=0;i<bins.length;i++){
    const c=checks[i];
    if(q.interval!==undefined){
      if(i!==q.interval)continue;
    }else if(q.filter==='entry'){
      if(!c.entry)continue;
    }else if(q.filter!=='all'&&c.color!==(q.filter||'red'))continue;
    hits.push({interval:i,travel_mm:[i,Math.min(distance,i+1)],removed_mm3:bins[i][0],
      studio_world_mm:bins[i].slice(1,4),...c});
  }
  if(q.interval!==undefined&&!hits.length)throw Error('Interval outside operation travel');
  if(q.interval===undefined)hits.sort((a,b)=>b.removed_mm3-a.removed_mm3);
  return {...(q.interval===undefined?page(hits):{...common,matches:1,results:hits}),top_findings:findings.slice(0,3)};
}
