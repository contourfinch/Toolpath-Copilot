// Display palette, not geometry classification. Colors freeze when first assigned.
const PALETTE=[[240,165,105],[115,190,235],[185,160,230],[130,205,145],[240,205,95],[235,145,180],
  [100,205,200],[195,195,110],[155,180,235],[225,175,215],[180,215,165],[235,180,140]];

export function colorFaceLabels(buffer,layout,cache){
  const neighbors=screenNeighbors(buffer),keys=new Map([...buffer.tokens].map(([key,token])=>[token,key]));
  const visible=[...neighbors.keys()].sort((a,b)=>(neighbors.get(b).size-neighbors.get(a).size)||keys.get(a).localeCompare(keys.get(b)));
  for(const token of visible){
    const key=keys.get(token);if(cache.has(key))continue;
    const preferred=hash(key)%PALETTE.length;
    const assigned=[...neighbors.get(token)].map(t=>cache.get(keys.get(t))).filter(Boolean);
    let best=PALETTE[preferred],score=-Infinity;
    for(let i=0;i<PALETTE.length;i++){
      const candidate=PALETTE[(preferred+i)%PALETTE.length];
      const distance=assigned.length?Math.min(...assigned.map(c=>colorDistance(c,candidate))):0;
      if(distance>score){best=candidate;score=distance;}
    }
    cache.set(key,best);
  }
  const style=entry=>{
    const color=cache.get(`${entry.mesh_id}:${entry.face_id}`);
    return {...entry,color_rgb:color,color_hex:hex(color),text_color:textColor(color)};
  };
  return {...layout,labels:layout.labels.map(style),omitted:layout.omitted.map(style),colored:true,
    color_note:'Session-stable display colors; new assignments try to differ from already-colored screen neighbors. Repeated colors remain possible.'};
}

function screenNeighbors(buffer){
  const graph=new Map();
  const add=token=>{if(token&&!graph.has(token))graph.set(token,new Set());};
  const connect=(a,b)=>{if(a&&b&&a!==b){add(a);add(b);graph.get(a).add(b);graph.get(b).add(a);}};
  for(let i=0;i<buffer.ids.length;i++){
    const token=buffer.ids[i];add(token);
    if(i%buffer.width)connect(token,buffer.ids[i-1]);
    if(i>=buffer.width)connect(token,buffer.ids[i-buffer.width]);
  }
  return graph;
}

export function coloredFaceMask(buffer,cache,alpha=72,allowedKeys=null){
  const colors=new Map([...buffer.tokens].filter(([key])=>!allowedKeys||allowedKeys.has(key)).map(([key,token])=>[token,cache.get(key)]));
  const bytes=Buffer.alloc(buffer.width*buffer.height*4);
  for(let i=0;i<buffer.ids.length;i++){
    const color=colors.get(buffer.ids[i]);if(!color)continue;
    bytes[i*4]=Math.round(color[2]*alpha/255);bytes[i*4+1]=Math.round(color[1]*alpha/255);
    bytes[i*4+2]=Math.round(color[0]*alpha/255);bytes[i*4+3]=alpha;
  }
  return bytes;
}

function hash(key){let n=2166136261;for(const c of key)n=Math.imul(n^c.charCodeAt(0),16777619);return n>>>0;}
function colorDistance(a,b){return a.reduce((sum,v,i)=>sum+(v-b[i])**2,0);}
function hex(color){return '#'+color.map(v=>v.toString(16).padStart(2,'0')).join('');}
function textColor(color){
  const linear=color.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
  const luminance=linear[0]*.2126+linear[1]*.7152+linear[2]*.0722;
  return (luminance+.05)/.05>=1.05/(luminance+.05)?'#000000':'#ffffff';
}
