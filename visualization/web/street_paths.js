// Decorative traffic lives only in the street worker. Build short lane paths
// in the same east/north metres and from the same kerbs as the paint pass.
// No vehicle is published to the aircraft simulation, recorder or sensors.
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const wrapped=a=>Math.atan2(Math.sin(a),Math.cos(a));
const heading=edge=>Math.atan2(edge.to.y-edge.from.y,edge.to.x-edge.from.x);
const headingDiff=(a,b)=>wrapped(heading(b)-heading(a));
const length=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
export function hash32(value){
  let n=Math.imul(value^(value>>>16),0x7feb352d);
  n=Math.imul(n^(n>>>15),0x846ca68b);
  return (n^(n>>>16))>>>0;
}

export function laneOffset(e,index){
  const width=e.width-(e.rank===3?.90:.58),count=e.lanes+e.opposite;
  return width*((e.opposite+index+.5)/count-.5);
}
function shifted(p,h,r){return {x:p.x+r*Math.sin(h),y:p.y-r*Math.cos(h)};}
function append(points,p){
  const prev=points.at(-1),gap=prev?length(prev,p):0;
  if(prev&&gap<.015)return;
  points.push({x:p.x,y:p.y,s:prev?prev.s+gap:0});
}
// The worker samples three points per moving car. Reuse its output
// objects without computing segment headings it will never display.
export function locationAt(points,s,out){
  let l=0,r=points.length-1;
  while(r-l>1){
    const m=(l+r)>>1;
    if(points[m].s<s)l=m;else r=m;
  }
  const a=points[l],b=points[r],f=clamp((s-a.s)/(b.s-a.s),0,1);
  out.x=a.x+f*(b.x-a.x);out.y=a.y+f*(b.y-a.y);
  return l;
}
export function pointAt(points,s){
  const p={},i=locationAt(points,s,p),a=points[i],b=points[i+1];
  p.angle=Math.atan2(b.y-a.y,b.x-a.x);
  return p;
}
function trim(points,start,end){
  const result=[];
  append(result,pointAt(points,start));
  for(const p of points)if(p.s>start&&p.s<end)append(result,p);
  append(result,pointAt(points,end));
  return result;
}
function straightSuccessor(e){
  const node=e.to;
  if(node.junction||node.signal)return;
  const other=node.out.filter(n=>n.to!==e.from);
  if(other.length!==1)return;
  const next=other[0];
  if(next.lanes===e.lanes&&next.opposite===e.opposite&&next.bus===e.bus&&
      next.width===e.width&&!e.deck&&!next.deck&&Math.abs(headingDiff(e,next))<.8)return next;
}
function chains(edges){
  const predecessor=new Set(),next=new Map(),used=new Set(),all=[];
  for(const e of edges){
    const n=straightSuccessor(e);
    if(n){predecessor.add(n);next.set(e,n);}
  }
  function take(e){
    const seq=[];
    while(e&&!used.has(e)){
      seq.push(e);used.add(e);e=next.get(e);
    }
    if(seq.length)all.push(seq);
  }
  for(const e of edges)if(!predecessor.has(e))take(e);
  for(const e of edges)if(!used.has(e))take(e);
  return all;
}

const key=(x,y)=>Math.floor(x/32)+4096*Math.floor(y/32);
function stopGrid(stops){
  const grid=new Map();
  for(const stop of stops){
    const k=key(stop.x,stop.y);
    if(!grid.has(k))grid.set(k,[]);
    grid.get(k).push(stop);
  }
  return grid;
}
// Project each mapped bar onto the approaching lanes, never the departing
// carriageway or an elevated road across the same plan position.
function controls(lane,grid){
  if(lane.edge.bridge)return [];
  const found=[];
  for(let i=1;i<lane.full.length;i++){
    const a=lane.full[i-1],b=lane.full[i],ds=b.s-a.s;
    const ux=(b.x-a.x)/ds,uy=(b.y-a.y)/ds;
    const top=Math.max(a.y,b.y)+57,right=Math.max(a.x,b.x)+57;
    for(let y=Math.min(a.y,b.y)-25;y<top;y+=32){
      for(let x=Math.min(a.x,b.x)-25;x<right;x+=32){
        const rows=grid.get(key(x,y));
        if(!rows)continue;
        for(const stop of rows){
          const dot=ux*Math.cos(stop.angle)+uy*Math.sin(stop.angle);
          if(dot<.82)continue;
          const dx=stop.x-a.x,dy=stop.y-a.y;
          if(Math.abs(dx*uy-dy*ux)>stop.halfWidth+.35)continue;
          const s=(dx*Math.cos(stop.angle)+dy*Math.sin(stop.angle))/dot;
          if(s<-.2||s>ds+.2)continue;
          const at=a.s+s-lane.start;
          const dup=found.find(c=>Math.abs(c.at-at)<4);
          if(!dup)found.push({at,stop});
          else if(stop.signal&&!dup.stop.signal)Object.assign(dup,{at,stop});
        }
      }
    }
  }
  return found.sort((a,b)=>a.at-b.at);
}
// The painted bar controls the approaching lane, but a turning car can
// also cross a zebra on its way OUT of a junction. Clip each path segment
// against the oriented pedestrian strip, allowing for the vehicle width.
function crossingWindows(path,grid){
  const result=[];
  if(path.edge.bridge)return result;
  for(let j=1;j<path.path.length;j++){
    const a=path.path[j-1],b=path.path[j],ds=b.s-a.s;
    for(let y=Math.min(a.y,b.y)-40;y<Math.max(a.y,b.y)+72;y+=32){
      for(let x=Math.min(a.x,b.x)-40;x<Math.max(a.x,b.x)+72;x+=32){
        const rows=grid.get(key(x,y));
        if(!rows)continue;
        for(const row of rows){
          const {r}=row,dx=a.x-row.x,dy=a.y-row.y;
          const ux=(b.x-a.x)/ds,uy=(b.y-a.y)/ds;
          let lo=0,hi=ds;
          for(const [vx,vy,reach] of [[r.ux,r.uy,r.span*.5+(r.extra||0)+1.35],
              [r.uy,-r.ux,r.width*.5+1.16]]){
            const start=dx*vx+dy*vy,rate=ux*vx+uy*vy;
            if(Math.abs(rate)<.00001){
              if(Math.abs(start)>reach){lo=Infinity;break;}
            }else{
              const centre=-start/rate,extent=reach/Math.abs(rate);
              lo=Math.max(lo,centre-extent);hi=Math.min(hi,centre+extent);
              if(lo>hi)break;
            }
          }
          if(lo>=hi)continue;
          const prev=result.find(w=>w.id===r.id&&w.end>=a.s-.1);
          if(prev)prev.end=a.s+hi;
          else result.push({at:a.s+lo,end:a.s+hi,id:r.id,offset:r.offset});
        }
      }
    }
  }
  return result;
}
function setback(node){
  if(!node.junction)return 1.4;
  return clamp(Math.max(...node.out.map(e=>e.width),7)*.5+1.1,5,17);
}
function makeLane(seq,i,grid){
  const edge=seq[0],end=seq.at(-1),offset=laneOffset(edge,i),full=[];
  append(full,shifted(edge.from,heading(edge),offset));
  for(let j=0;j<seq.length;j++){
    const e=seq[j],delta=j+1<seq.length?headingDiff(e,seq[j+1]):0;
    if(e.via)for(const [x,y] of e.via)append(full,shifted({x,y},heading(e),offset));
    append(full,shifted(e.to,heading(e)+delta*.5,offset/Math.cos(delta*.5)));
  }
  const total=full.at(-1).s;
  if(total<.25)return;
  const start=Math.min(total*.38,setback(edge.from));
  const finish=total-Math.min(total*.38,setback(end.to));
  const path=trim(full,start,finish);
  if(path.length<2)return;
  const bus=Boolean((i===0&&(edge.bus&2))||(i===edge.lanes-1&&(edge.bus&1)));
  const lane={id:edge.id+'/'+i,seed:hash32(Math.imul(edge.id,17)+i),i,edge,end,bus,full,path,start,
    length:path.at(-1).s,speed:clamp(edge.speed,5,23),links:[],inbound:0};
  lane.controls=controls(lane,grid);
  return lane;
}

function joinCurve(src,dst){
  const a=pointAt(src.path,src.length),b=pointAt(dst.path,0);
  const d=length(a,b);
  if(d<.08)return null;
  const h=Math.abs(wrapped(b.angle-a.angle));
  // Cubic handles approximate a tangent circular arc, including the tight
  // inner corner of a right turn. Nearly straight joints need fewer points.
  const reach=d*clamp(1/(3*Math.cos(h/4)**2),1/3,.53);
  const ax=a.x+reach*Math.cos(a.angle),ay=a.y+reach*Math.sin(a.angle);
  const bx=b.x-reach*Math.cos(b.angle),by=b.y-reach*Math.sin(b.angle);
  const steps=h>.20?clamp(Math.ceil(d/1.2),7,26):4;
  const path=[];
  for(let i=0;i<=steps;i++){
    const t=i/steps,u=1-t;
    append(path,{x:u*u*u*a.x+3*u*t*(u*ax+t*bx)+t*t*t*b.x,
      y:u*u*u*a.y+3*u*t*(u*ay+t*by)+t*t*t*b.y});
  }
  return path.length>1?path:null;
}
function connect(src,starts){
  const {end:e,i}=src;
  const moves=e.turns?.[i]||0;
  const possible=e.to.out.filter(n=>n.to!==e.from&&starts.has(n.id));
  const forks=possible.filter(n=>Math.abs(headingDiff(e,n))<=.65);
  const main=forks.sort((a,b)=>b.lanes-a.lanes||Math.abs(headingDiff(e,a))-Math.abs(headingDiff(e,b)))[0];
  for(const n of possible){
    // A surveyed high span can only feed its elevated continuation at
    // the far joint. An adjacent service slip is still at ground level.
    if(e.via&&e.to.out.some(next=>next.deck===e.deck)&&n.deck!==e.deck)continue;
    const delta=headingDiff(e,n);
    // A shallow off-ramp is not another through lane available to every
    // driver. Keep an unmarked fork on the side where it leaves the road.
    if(!moves&&forks.length>1&&n!==main&&forks.includes(n)){
      const left=delta>headingDiff(e,main);
      if(left?i>=n.lanes:i<e.lanes-n.lanes)continue;
    }
    if(Math.abs(delta)>2.51)continue;
    const turn=possible.length>1&&Math.abs(delta)>.65?(delta>0?'left':'right'):'';
    const bit=turn==='left'?1:turn==='right'?4:2;
    if(moves&&e.to.junction&&!(moves&bit))continue;
    if(!moves&&((turn==='left'&&i!==0)||(turn==='right'&&i!==e.lanes-1)))continue;
    const choices=starts.get(n.id);
    const j=turn==='left'?0:turn==='right'?n.lanes-1:clamp(Math.round((i+.5)*n.lanes/e.lanes-.5),0,n.lanes-1);
    // Differentiate a reserved bus lane from general traffic through
    // changes of width, and bias turns toward the appropriate kerb.
    const target=choices.filter(c=>src.bus||!c.bus).sort((a,b)=>
      Math.abs(a.i-j)-Math.abs(b.i-j)+(src.bus?(Number(b.bus)-Number(a.bus))*8:0))[0];
    if(!target)continue;
    const path=joinCurve(src,target);
    if(!path)continue;
    const link={id:src.id+'>'+target.id,path,length:path.at(-1).s,turn,edge:e,
      speed:turn==='right'?4.7:turn==='left'?6.7:Math.min(src.speed,target.speed),
      controls:[],target,from:src};
    src.links.push(link);target.inbound++;
  }
}
// Two OSM carriageways sometimes retain their full tagged widths to the
// very last node of a shallow Y. Their estimated inner lanes can then
// coincide for tens of metres before the actual connector. Use separate
// receiving lanes, keeping the outer lane of each approach continuous.
function splitMerge(lanes,omit){
  const arrivals=new Map();
  for(const lane of lanes){
    const e=lane.end;
    if(e.opposite||e.lanes<2||e.deck||e.to.out.length!==1)continue;
    if(!arrivals.has(e.to))arrivals.set(e.to,new Map());
    const approaches=arrivals.get(e.to);
    if(!approaches.has(e))approaches.set(e,[]);
    approaches.get(e).push(lane);
  }
  for(const [node,approaches] of arrivals){
    if(approaches.size!==2||node.out[0].lanes<2)continue;
    const [a,b]=approaches.keys(),angle=headingDiff(a,b);
    if(Math.abs(angle)>.32||Math.abs(angle)<.001)continue;
    const [left,right]=angle>0?[a,b]:[b,a];
    const n=node.out[0].lanes,split=Math.ceil(n*.5);
    for(const lane of approaches.get(left)){
      if(Math.floor((lane.i+.5)*n/left.lanes)>=split)omit.add(lane);
    }
    for(const lane of approaches.get(right)){
      if(Math.floor((lane.i+.5)*n/right.lanes)<split)omit.add(lane);
    }
  }
}
// On a few divided streets the two estimated widths extend past one
// another at the median. Leave the ambiguous lane empty. Moving its centre
// would put tyres on a painted line. Never compare a deck to the ground.
function sharedSpace(lanes){
  const grid=new Map(),omit=new Set();
  splitMerge(lanes,omit);
  for(const lane of lanes){
    if(omit.has(lane)||lane.edge.opposite||lane.edge.deck)continue;
    const samples=[];
    for(let s=0;s<=lane.length+1.99;s+=2){
      const p=pointAt(lane.path,s),k=key(p.x,p.y);
      samples.push({p,k});
      for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
        const rows=grid.get(k+i+j*4096);
        if(!rows)continue;
        for(const b of rows){
          if((p.x-b.x)**2+(p.y-b.y)**2>2.66**2||lane.edge.id===b.lane.edge.id)continue;
          const dot=Math.cos(p.angle-b.angle);
          if(dot<-.82){
            omit.add(lane.edge.lanes>b.lane.edge.lanes?lane:
              lane.edge.lanes<b.lane.edge.lanes?b.lane:(lane.seed<b.lane.seed?lane:b.lane));
          }else if(dot>.96&&Math.abs(lane.edge.rank-b.lane.edge.rank)>0&&
              Math.max(lane.edge.rank,b.lane.edge.rank)===3){
            omit.add(lane.edge.rank===3?b.lane:lane);
          }
        }
      }
    }
    for(const {p,k} of samples){
      if(!grid.has(k))grid.set(k,[]);
      grid.get(k).push({...p,lane});
    }
  }
  return omit;
}
// Reserve overlapping connectors, not the entire intersection. Parallel
// through lanes can discharge together; two turns into one lane cannot.
function conflictingLinks(lanes){
  const atNode=new Map();
  for(const lane of lanes){
    const key=lane.end.to.id;
    if(!atNode.has(key))atNode.set(key,[]);
    const others=atNode.get(key);
    for(const link of lane.links){
      link.conflicts=new Set();
      const samples=[];
      for(let s=0;s<=link.length+1;s++)samples.push(pointAt(link.path,s));
      for(const other of others){
        if(other.link.from===lane)continue;
        if(other.link.target===link.target||other.samples.some(p=>
          samples.some(q=>(q.x-p.x)**2+(q.y-p.y)**2<2.55**2))){
          other.link.conflicts.add(link);
          link.conflicts.add(other.link);
        }
      }
      others.push({link,samples});
    }
  }
}
// Signal nodes mapped between the halves of a divided junction may project
// onto the first metre of the central refuge. A whole car cannot wait
// there. Place that control at the aligned approach before the first turn.
function medianStops(lanes){
  const incoming=new Map();
  for(const lane of lanes){
    for(const link of lane.links){
      if(link.target.length>=11||!link.target.end.to.junction)continue;
      if(!incoming.has(link.target))incoming.set(link.target,[]);
      incoming.get(link.target).push(lane);
    }
  }
  for(const [target,approaches] of incoming){
    if(!target.controls.length||!target.edge.from.junction)continue;
    const aligned=approaches.filter(lane=>Math.abs(headingDiff(lane.end,target.edge))<.6);
    if(!aligned.length)continue;
    for(const lane of aligned){
      if(lane.controls.some(c=>c.stop.signal&&lane.length-c.at<24))continue;
      for(const c of target.controls)lane.controls.push({at:lane.length,stop:c.stop});
    }
    target.controls=[];
  }
}
export function buildStreetPaths(graph,plan){
  const starts=new Map(),all=[],paths=new Map(),grid=stopGrid(plan.stops);
  for(const seq of chains(graph.edges)){
    const edge=seq[0];
    for(let i=0;i<edge.lanes;i++){
      const lane=makeLane(seq,i,grid);
      if(!lane)continue;
      all.push(lane);
    }
  }
  const omit=sharedSpace(all);
  const lanes=all.filter(l=>!omit.has(l));
  for(const lane of lanes){
    paths.set(lane.id,lane);
    if(!starts.has(lane.edge.id))starts.set(lane.edge.id,[]);
    starts.get(lane.edge.id).push(lane);
  }
  for(const lane of lanes){
    connect(lane,starts);
    for(const path of lane.links)paths.set(path.id,path);
    // At a fork a driver may release only after the front bumper reaches
    // the stop line. Keep space if a kerb corner starts before the line.
    for(const c of lane.controls)c.at=clamp(c.at,0,lane.length);
    lane.full=null;
  }
  medianStops(lanes);
  conflictingLinks(lanes);
  const zebras=stopGrid((plan.crossings??[]).map(r=>({...r.centre,r})));
  for(const path of paths.values())path.walks=crossingWindows(path,zebras);
  return {lanes,paths,plan};
}
