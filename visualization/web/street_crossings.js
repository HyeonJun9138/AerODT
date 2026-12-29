// A visual signal plan on the same quarter-metre ENU survey as road_marking_shader.
// The worker returns plain objects only. A single clock also covers neighbouring
// junctions that share a crossing or were split into two divided carriageways.
const TAU=2*Math.PI, HALF=Math.PI*.5;
export const SIGNAL_CYCLE=96;
const phase=seconds=>seconds-Math.floor(seconds/SIGNAL_CYCLE)*SIGNAL_CYCLE;
const walkPhase=t=>t>=61&&t<94;
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

export function signalLight(stop,seconds){
  const t=phase(seconds+(stop.offset||0))-(stop.axis?28:0);
  if(t>=0&&t<12)return 'green';
  if(t>=12&&t<15)return 'amber';
  if(t>=18&&t<25)return 'left';
  return 'red';
}

export function crossingBlocked(plan,stop,seconds,lookahead=0){
  // For a yield, reserve the whole pedestrian window, including the time
  // between successive walkers. Vehicles may supply their own clearance time.
  const t=phase(seconds+(stop?.offset||0));
  return walkPhase(t)||t+lookahead>=(t<61?61:SIGNAL_CYCLE+61);
}

// Stable across tile edges, structuredClone and actor budget changes.
function mix(a,b){
  const n=Math.imul(a^Math.imul(b,0x9e3779b1),0x45d9f3b);
  return (n^(n>>>16))>>>0;
}
function key(x,y,tag){
  return mix(mix(Math.round(x*8),Math.round(y*8)),tag);
}
function index(){
  const cells=new Map(),cell=x=>Math.floor(x/48);
  return {
    add(p){
      const k=cell(p.x)+4096*cell(p.y);
      if(!cells.has(k))cells.set(k,[]);
      cells.get(k).push(p);
    },
    nearest(p,r,score){
      let best=null,cost=Infinity;
      for(let i=cell(p.x)-1;i<=cell(p.x)+1;i++)for(let j=cell(p.y)-1;j<=cell(p.y)+1;j++){
        for(const b of cells.get(i+4096*j)??[]){
          const d=dist(p,b);
          if(d>r)continue;
          const s=score(b,d);
          if(s<cost){cost=s;best=b;}
        }
      }
      return best;
    }
  };
}

function stripe(row){
  const {x,y,ex,ey,flags,code}=row,span=Math.hypot(ex-x,ey-y);
  const width=(flags>>>8&255)*.25;
  if(!(span>=1.5&&span<57&&width>=1.5&&width<=12&&Number.isFinite(code)))return null;
  const ux=(ex-x)/span,uy=(ey-y)/span,angle=code*TAU/65536;
  const fx=Math.cos(angle),fy=Math.sin(angle),along=ux*fx+uy*fy;
  const projected=ux*fy-uy*fx;
  if(projected<=0)return null;
  const id=key(x,y,key(ex,ey,code));
  return {x,y,ex,ey,code,flags,id,span,width,ux,uy,angle,fx,fy,along,projected,
    centre:{x:(x+ex)*.5,y:(y+ey)*.5},signal:!!(flags&16),group:0,stops:[],
    oblique:projected<.90||Math.abs(along)*span>6};
}

function approach(row,forward){
  const split=row.span*(row.flags&15)/16,sign=forward?1:-1;
  const a=forward?split:0,b=forward?row.span:split,half=(b-a)*.5;
  const setback=row.width*.5+1.75+Math.abs(row.along)*half;
  const x=row.x+row.ux*(a+half)-sign*row.fx*setback;
  const y=row.y+row.uy*(a+half)-sign*row.fy*setback;
  return {x,y,angle:row.angle+(forward?0:Math.PI),halfWidth:half*row.projected,
    crossing:row.id,group:row.group,id:mix(row.id,forward?64:128),signal:row.signal};
}

function attach(row,anchors,groups,makeGroup){
  const {centre,fx,fy,flags}=row;
  const dir=(flags&192)===64?1:(flags&192)===128?-1:0;
  const target={x:centre.x+dir*fx*12,y:centre.y+dir*fy*12};
  const atLight=anchors.nearest(centre,2,(n,d)=>n.signal?d:Infinity);
  const anchor=anchors.nearest(centre,38,(n,d)=>{
    const dx=n.x-centre.x,dy=n.y-centre.y;
    if(!n.junction||dir*(dx*fx+dy*fy)<-1)return Infinity;
    const side=Math.abs(dx*fy-dy*fx);
    return side>Math.max(3,d*.34)?Infinity:d+side*.5;
  });
  const point=anchor??target;
  const near=groups.nearest(point,anchor?12:20,(g,d)=>d);
  const group=near??makeGroup(point);
  row.group=group.id;
  group.signal||=row.signal||!!anchor?.signal||!!atLight;
  group.junction||=!!anchor;
  group.members.push(row);
  if(!row.oblique){
    // Quadruple the angle: opposite arms and perpendicular streets vote
    // for the same grid, including streets straddling the 45° boundary.
    group.c+=Math.cos(4*row.angle);
    group.s+=Math.sin(4*row.angle);
  }
}

function addStops(group,stops){
  for(const row of group.members){
    row.signal=group.signal;
    if(row.diagonal){
      // Diagonal paint stops at the inner kerb corners. The walking
      // path continues beyond the drivable width of BOTH streets.
      let reach=row.span*.5;
      for(const arm of group.members){
        if(arm.diagonal||arm.oblique||dist(arm.centre,row.centre)>30)continue;
        const projection=Math.abs(row.ux*arm.fy-row.uy*arm.fx);
        if(projection<.35)continue;
        const offset=Math.abs((arm.centre.x-row.centre.x)*arm.fy-(arm.centre.y-row.centre.y)*arm.fx);
        reach=Math.max(reach,(arm.span*arm.projected*.5+offset+.6)/projection);
      }
      row.extra=Math.max(0,Math.min(19,reach)-row.span*.5);
      continue;
    }
    const dx=group.x-row.centre.x,dy=group.y-row.centre.y;
    const distance=dx*row.fx+dy*row.fy;
    const painted=row.flags&192;
    // A missing paint flag must not let cars through a moving crowd.
    // Add yield-only controls on both sides of an isolated crossing.
    const isolated=!group.junction&&group.members.length===1;
    const directions=isolated?192:painted||(Math.abs(distance)<3?192:distance>0?64:128);
    for(const forward of [true,false]){
      const bit=forward?64:128;
      if(!(directions&bit))continue;
      if(!forward&&((row.flags&32)||!(row.flags&15)))continue;
      const stop=approach(row,forward);
      if(stop.halfWidth<.6)continue;
      stop.signal=!row.oblique&&!!(painted&bit)&&row.signal;
      row.stops.push(stop);
      stops.push(stop);
    }
  }
}

function incoming(edge){
  const dx=edge.to.x-edge.from.x,dy=edge.to.y-edge.from.y;
  const length=Math.hypot(dx,dy);
  if(length<1||edge.bridge||edge.ramp||!(edge.lanes>0&&edge.width>=2))return null;
  return {x:dx/length,y:dy/length,width:edge.width,angle:Math.atan2(dy,dx),
    halfWidth:.5*edge.width*edge.lanes/(edge.lanes+(edge.opposite||0))};
}

// A mapped signal node may have no surveyed zebra. In that case use its
// real incoming arms only, keeping poles out of the cross street.
function completeHeads(node,group,arms,stops){
  for(const arm of arms){
    const radius=arms.reduce((d,b)=>Math.max(d,Math.abs(arm.x*b.y-arm.y*b.x)*b.width*.5),3);
    const side=arm.width*.5-arm.halfWidth;
    const x=node.x-arm.x*(radius+3.5)+arm.y*side;
    const y=node.y-arm.y*(radius+3.5)-arm.x*side;
    if(stops.some(s=>s.signal&&Math.cos(s.angle-arm.angle)>.91&&
      Math.abs((s.x-x)*arm.y-(s.y-y)*arm.x)<s.halfWidth+1.5&&
      Math.abs((s.x-x)*arm.x+(s.y-y)*arm.y)<30))continue;
    stops.push({x,y,angle:arm.angle,halfWidth:arm.halfWidth,group:group.id,crossing:-1,
      id:key(node.x,node.y,Math.round(arm.angle*1000)),signal:true});
    group.c+=Math.cos(4*arm.angle);
    group.s+=Math.sin(4*arm.angle);
  }
}

export function buildCrossings(rows,nodes=new Map()){
  const groups=[],crossings=[],stops=[],anchors=index(),local=index(),incomingByNode=new Map();
  const byId=new Map(),seen=new Set();
  function makeGroup(p){
    // Exact 1/8 m midpoint key over the full 81.92 x 40.96 km RL01 grid.
    const id=Math.round(p.x*8)+524288+(Math.round(p.y*8)+262144)*1048576;
    const g={id,x:p.x,y:p.y,c:0,s:0,signal:false,members:[]};
    local.add(g);groups.push(g);byId.set(id,g);
    return g;
  }
  for(const n of nodes.values()){
    if(n.junction||n.signal)anchors.add(n);
    for(const edge of n.out??[]){
      if(!edge.to?.signal)continue;
      const arm=incoming(edge);
      if(!arm)continue;
      if(!incomingByNode.has(edge.to))incomingByNode.set(edge.to,[]);
      incomingByNode.get(edge.to).push(arm);
    }
  }
  for(const row of rows){
    const r=stripe(row);
    if(!r||seen.has(r.id))continue;
    seen.add(r.id);crossings.push(r);
  }
  // Start with known approaches, so exit-only marks do not anchor a junction.
  crossings.sort((a,b)=>Number(!!(b.flags&192))-Number(!!(a.flags&192))||a.id-b.id);
  const pairs=index();
  for(const r of crossings){
    attach(r,anchors,local,makeGroup);
    const mate=pairs.nearest(r.centre,.6,(p,d)=>
      Math.abs(r.ux*p.row.ux+r.uy*p.row.uy)<.7?d:Infinity);
    if(mate)r.diagonal=mate.row.diagonal=true;
    pairs.add({...r.centre,row:r});
  }
  const missing=[];
  for(const [node,arms] of incomingByNode){
    const crossing=pairs.nearest(node,2,(p,d)=>d)?.row;
    const group=byId.get(crossing?.group)??local.nearest(node,14,(g,d)=>d)??makeGroup(node);
    group.signal=true;
    if(node.crossing&&!node.junction&&crossing&&(crossing.flags&192||group.junction))continue;
    missing.push({node,group,arms});
  }
  for(const group of groups)addStops(group,stops);
  for(const {node,group,arms} of missing)completeHeads(node,group,arms,stops);
  for(const g of groups){
    // Neighbouring signals progress along the street network. Arms of
    // the same junction retain exactly one clock, including the scramble.
    g.offset=Math.round((g.x+g.y)/48)%SIGNAL_CYCLE;
    for(const row of g.members)row.offset=g.offset;
    g.angle=HALF+.25*Math.atan2(g.s,g.c);
    delete g.c;delete g.s;delete g.members;
  }
  for(const s of stops){
    const g=byId.get(s.group);
    s.offset=g.offset;
    s.axis=Math.abs(Math.cos(s.angle-g.angle))>=Math.SQRT1_2?0:1;
  }
  return {crossings,groups,stops};
}

function walker(r,i,seconds){
  const id=r.id*16+i,seed=mix(r.id,Math.imul(i+1,0x9e3779b1));
  const t=phase(seconds),cycle=Math.floor(seconds/SIGNAL_CYCLE);
  const sign=((cycle+i+(r.id&1))&1)?-1:1;
  // On a skewed crossing, a lateral walking lane also shifts the foot
  // towards the asphalt. Reserve the same kerb clearance on both ends.
  const lateral=Math.min(r.width*.38,.33+.57*(i>>1));
  const margin=r.diagonal ? .72+r.extra : (.64+.19*(i>>1)+Math.abs(r.along)*lateral)/r.projected;
  const length=r.span+2*margin;
  const speed=Math.max(length/30,1.16+(seed&255)*.00165);
  const ramp=.36,duration=length/speed+ramp;
  const start=61.25+Math.min(9,93.7-duration-61.25)*((seed>>>8&255)/255);
  const elapsed=Math.max(0,Math.min(duration,t-start));
  // Short acceleration and deceleration, with stride locked to travel.
  const remaining=duration-elapsed;
  const walked=elapsed<ramp?speed*elapsed*elapsed/(2*ramp):
    remaining<ramp?length-speed*remaining*remaining/(2*ramp):speed*(elapsed-ramp*.5);
  const moving=elapsed>0&&remaining>0;
  const step=moving?walked*TAU/(1.28+.001*(seed>>>16&255)):null;
  const along=sign>0?walked-margin:r.span+margin-walked;
  const side=((r.id+i)&1?1:-1)*lateral+
    (moving ? .028*Math.sin(step)*Math.min(1,remaining/ramp) : 0);
  const turn=Math.min(1,Math.max(0,(t-start-duration)/1.5));
  return {kind:'walk',id,x:r.x+along*r.ux+side*r.uy,y:r.y+along*r.uy-side*r.ux,
    angle:Math.atan2(r.uy*sign,r.ux*sign)+Math.PI*turn,step};
}

// A plan is immutable after assembly. Cache only the fixed pole geometry,
// never a mutable frame or a lamp state. Releasing a page drops its cache.
const fixtures=new WeakMap();
function vehicleHeads(plan){
  let heads=fixtures.get(plan);
  if(heads)return heads;
  heads=[];
  for(const s of plan.stops){
    if(!s.signal)continue;
    const ux=Math.cos(s.angle),uy=Math.sin(s.angle);
    heads.push({stop:s,x:s.x+uy*(s.halfWidth+.61)+ux*.5,y:s.y-ux*(s.halfWidth+.61)+uy*.5});
  }
  fixtures.set(plan,heads);
  return heads;
}

export function crossingActors(plan,seconds,out=[],options={}){
  const {x=0,y=0,radius=Infinity}=options;
  const radius2=radius*radius;
  for(const head of vehicleHeads(plan)){
    if((head.x-x)**2+(head.y-y)**2>radius2)continue;
    const s=head.stop;
    out.push({kind:'signal',id:s.id*16+15,x:head.x,y:head.y,angle:s.angle+Math.PI,light:signalLight(s,seconds)});
  }
  for(const r of plan.crossings){
    if((r.centre.x-x)**2+(r.centre.y-y)**2>(radius+r.span*.5+4)**2)continue;
    // A downstream queue that failed to clear in time keeps pedestrians
    // on the kerb for this phase, even if the lamps elsewhere have changed.
    const local=seconds+r.offset+(options.skipped?.has(r.id)?SIGNAL_CYCLE:0);
    const held=options.hold?.has(r.id);
    const light=walkPhase(phase(local))?'green':'red';
    if(r.signal&&!r.diagonal)for(const end of [0,1]){
      const sign=end?1:-1;
      const side=sign*(r.width*.5+.42);
      const px=(end?r.ex:r.x)+sign*.68*r.fy+side*r.fx;
      const py=(end?r.ey:r.y)-sign*.68*r.fx+side*r.fy;
      if((px-x)**2+(py-y)**2<=radius2)out.push({kind:'pedSignal',id:r.id*16+12+end,
        x:px,y:py,angle:Math.atan2(-sign*r.uy,-sign*r.ux),light:held?'red':light});
    }
    const count=r.diagonal?1:r.signal&&r.width>=3?2+r.id%3:1+r.id%2;
    for(let i=0;i<count;i++){
      const actor=walker(r,i,held?local-phase(local):local);
      if((actor.x-x)**2+(actor.y-y)**2<=radius2)out.push(actor);
    }
  }
  return out;
}
