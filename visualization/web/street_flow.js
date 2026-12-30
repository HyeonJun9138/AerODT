// Visual playback of local traffic. Advance a small neighbourhood at a
// bounded cadence in a worker. The main view interpolates the poses.
import {pointAt,locationAt,hash32} from './street_paths.js';
import {signalLight,crossingBlocked,crossingActors} from './street_crossings.js';

const half={car:2.27,van:2.55,bus:5.4};
const rand=id=>hash32(id)/4294967296;
const dist2=(p,q)=>(p.x-q.x)**2+(p.y-q.y)**2;
const bins=(x,y)=>Math.floor(x/14)+8192*Math.floor(y/14);
function bucket(table,key,item){
  let row=table.get(key);
  if(!row)table.set(key,row=[]);
  row.push(item);
}
const straight=link=>!link.turn;
function choose(path,id){
  if(path.target)return path.target;
  const choices=path.links;
  if(choices.length<2)return choices[0];
  const through=choices.find(straight);
  if(through&&rand(id^path.seed)<.23)return through;
  return choices[hash32(id+path.seed)%choices.length];
}
function pose(car,a,b){
  const path=car.path.path;
  locationAt(path,car.s,car);
  locationAt(path,car.s-1.5,a);
  locationAt(path,car.s+1.5,b);
  car.angle=Math.atan2(b.y-a.y,b.x-a.x);
  car.ux=Math.cos(car.angle);car.uy=Math.sin(car.angle);
  car.posed=true;
}
function laneState(table,path){
  let lane=table.lanes.get(path);
  if(!lane) table.lanes.set(path,lane={tick:0,head:0,reserved:0,conflicts:null});
  return lane;
}
// A 256 x 256 ring covers 3584 m, wider than the entire retained traffic
// diameter (2540 m). Indices start at one so an empty cell is zero.
function stepIndex(table,cars){
  const {cells}=table;
  cells.fill(0);
  table.tick++;
  for(let i=cars.length-1;i>=0;i--){
    const c=cars[i];
    c.cellX=Math.floor(c.x/14);c.cellY=Math.floor(c.y/14);
    const cell=(c.cellX&255)|((c.cellY&255)<<8);
    c.nextCell=cells[cell];cells[cell]=i+1;
    const lane=laneState(table,c.path);
    c.nextLane=lane.tick===table.tick?lane.head:0;
    lane.tick=table.tick;lane.head=i+1;
  }
  table.cars=cars;
}
function indexed(cars){
  const lanes=new Map(),cells=new Map();
  for(const c of cars){
    bucket(lanes,c.path,c);
    bucket(cells,bins(c.x,c.y),c);
  }
  return {lanes,cells};
}
function near(cells,p,visit){
  const key=bins(p.x,p.y);
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
    const others=cells.get(key+i+j*8192);
    if(others)for(const b of others)visit(b);
  }
}

// A divided highway can split a single junction at the median. Acquire
// the exit movement before entering a gap too short to queue in, so two
// opposite left-turners cannot strand one another between the carriageways.
function across(link,id){
  const median=link.target;
  if(!median||median.length>=11||median.controls.length||!median.end.to.junction)return;
  return choose(median,id);
}
// A left turn across two divided streets may use three successive
// connectors. Keep the complete movement until the last refuge is clear.
function reserve(link,id,table){
  for(let i=0;i<4&&link;i++,link=across(link,id))laneState(table,link).reserved=table.tick;
}
function occupied(link,id,table){
  for(let i=0;i<4&&link;i++,link=across(link,id)){
    // Topology does not change during playback. Follow the neighbouring
    // lane records directly and expire reservations by integration tick.
    const lane=laneState(table,link);
    lane.conflicts??=Array.from(link.conflicts,other=>laneState(table,other));
    for(const other of lane.conflicts)if(other.reserved===table.tick)return true;
  }
  return false;
}
// Bumper clearance along an approach, including queues on the far side of
// a connector. Cars wait behind a zebra if the exit lane is backed up.
function limits(car,table,plan,time){
  let path=car.path,offset=-car.s,free=Infinity,lead=0,stopAt=Infinity;
  let target=path.speed,signal='',bar=Infinity;
  const horizon=car.v*car.v/5+car.half+18;
  const link=choose(path,car.id);
  for(let k=0;k<9&&offset<horizon&&path;k++){
    const next=k?choose(path,car.id):link;
    if(path.turn&&offset<29)signal=path.turn;
    if(offset>=0)target=Math.min(target,Math.sqrt(path.speed**2+5*offset));
    const lane=table.lanes.get(path);
    for(let i=lane?.tick===table.tick?lane.head:0;i;){
      const c=table.cars[i-1];i=c.nextLane;
      const gap=offset+c.s;
      if(c===car||gap<=0)continue;
      const room=gap-c.half-car.half-1.65;
      if(room<free){free=room;lead=c.v;}
    }
    for(const walk of path.walks){
      // Ignore pieces of a band already entered on the previous link.
      if(walk.at<.02&&path.inbound!==0)continue;
      const gap=offset+walk.at-car.half;
      if(gap<0||gap>horizon)continue;
      bar=Math.min(bar,gap);
      if(crossingBlocked(plan,walk,time,5.5))stopAt=Math.min(stopAt,gap-.3);
    }
    for(const control of path.controls){
      const gap=offset+control.at-car.half;
      if(gap<-.08||gap>horizon)continue;
      bar=Math.min(bar,gap);
      const {stop}=control;
      const light=signalLight(stop,time);
      let movement=next;
      // A mapped stop at the crossing often has a short straight link
      // between the signal node and the actual decision point.
      for(let i=0;i<3&&movement?.target&&!movement.turn&&!movement.from.end.to.junction&&
          movement.target.length<32;i++)movement=choose(movement.target,car.id);
      const permitted=movement?.turn==='left'?light==='left':light==='green';
      if(stop.signal?!permitted:crossingBlocked(plan,stop,time,4.5))
        stopAt=Math.min(stopAt,Math.max(0,gap-.46));
    }
    offset+=path.length;
    path=next;
  }
  if(bar<free&&free<bar+car.half*2+8&&lead<1.8)stopAt=Math.min(stopAt,bar-.46);
  const entry=car.path.length-car.s-car.half;
  if(link?.target&&entry<horizon){
    const exit=across(link,car.id);
    const end=entry+link.length+(exit?link.target.length+exit.length:0);
    const queued=entry>0&&free<end+.5&&lead<.25;
    if(occupied(link,car.id,table)||queued){
      stopAt=Math.min(stopAt,entry-.65);
    }else if(entry<Math.max(2,car.v*.65)&&stopAt>entry&&free>entry){
      reserve(link,car.id,table);
    }
  }
  // Yield at an unsignalled conflict or a lane merge. Only a vehicle in
  // front can block this one; a stable tie break resolves equal arrivals.
  const {ux,uy}=car;
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
    const cell=((car.cellX+i)&255)|(((car.cellY+j)&255)<<8);
    for(let k=table.cells[cell];k;){
      const b=table.cars[k-1];k=b.nextCell;
      if(b.path===car.path||b.path.edge.bridge!==car.path.edge.bridge)continue;
      const dx=b.x-car.x,dy=b.y-car.y;
      const ahead=dx*ux+dy*uy;
      if(ahead<=0||ahead>14)continue;
      const angle=b.angle-car.angle,parallel=Math.cos(angle);
      if(parallel<-.68)continue;
      const across=Math.abs(dx*uy-dy*ux),sin=Math.abs(Math.sin(angle));
      if(across>1.76+sin*(b.half-.85))continue;
      if(sin>.45){
        const other=-dx*b.ux-dy*b.uy;
        if(other>0&&(ahead<other-.2||(Math.abs(ahead-other)<=.2&&car.id<b.id)))continue;
      }
      const room=ahead-car.half-(.9+(b.half-.9)*Math.abs(parallel))-.73;
      if(room<free){free=room;lead=Math.max(0,b.v*parallel);}
    }
  }
  if(free<Infinity)target=Math.min(target,Math.sqrt(Math.max(0,lead*lead+5.4*(free-car.v*.6))));
  if(stopAt<Infinity)target=Math.min(target,Math.sqrt(5.8*Math.max(0,stopAt)));
  table.target=target;table.room=Math.max(0,Math.min(free,stopAt));table.signal=signal;
}

export class StreetFlow{
  constructor(small=false){
    this.small=small;
    this.limit=small?255:780;
    this.warmup=2.75;
    this.level=0;
    this.rangeScale=1;
    this.index={cells:new Uint16Array(65536),lanes:new WeakMap(),tick:0,a:{},b:{}};
    this.cars=[];this.spawn=0;
  }
  setBudget(level=0,eye=this.eye){
    level=level>=2?2:level>=1?1:0;
    if(this.level!==level){
      this.level=level;
      this.limit=this.small?[255,178,108][level]:[780,548,336][level];
      this.warmup=[2.75,1.5,.75][level];
      this.rangeScale=[1,.84,.68][level];
      this.nextTrim=-Infinity;
    }
    // Thin the outer queue over several samples, preserving the order
    // of surviving cars (and hence the right of way at an equal arrival).
    // An over-budget close queue is allowed to leave naturally.
    if(!eye||this.cars.length<=this.limit||this.time<this.nextTrim)return;
    const radius=this.small?112:190;
    const far=this.cars.filter(c=>dist2(c,eye)>radius*radius);
    const count=Math.min(this.small?22:64,this.cars.length-this.limit,far.length);
    this.nextTrim=this.time+(count ? .1 : 1);
    if(!count)return;
    far.sort((a,b)=>dist2(b,eye)-dist2(a,eye));
    far.length=count;
    const retire=new Set(far);
    let n=0;
    for(const car of this.cars)if(!retire.has(car))this.cars[n++]=car;
    this.cars.length=n;
  }
  install(network,eye,seconds){
    const old=this.cars,previous=this.network;
    this.network=network;this.eye=eye;this.cars=[];
    // A paused camera can change neighbourhoods without another step.
    this.index.cars=this.cars;
    // A rolling neighbourhood can replace a map while cars are turning.
    // Keep the route and its arc length when both endpoints are resident.
    for(const car of old){
      const path=network.paths.get(car.path.id);
      if(!path||car.s>path.length||dist2(car,eye)>(this.small?620:1110)**2)continue;
      const p=pointAt(path.path,car.s);
      if(dist2(p,car)>1)continue;
      car.path=path;
      car.posed=false;
      this.cars.push(car);
    }
    const carried=new Set(this.cars.map(c=>c.id));
    const seeds=[];
    let joined=0;
    for(const lane of network.lanes){
      if(lane.length<11||!lane.links.length&&lane.length<45)continue;
      // A span arriving after the street map may be empty even in a
      // paused shot. Seed just these new lanes, keeping the queues nearby.
      const added=lane.edge.via&&!previous?.paths.has(lane.id);
      const gap=lane.bus?144:lane.edge.rank===0?94:lane.edge.rank===3?71:53;
      const start=4+rand(lane.seed)*gap;
      for(let s=start,i=0;s<lane.length-4;s+=gap,i++){
        const p=pointAt(lane.path,s),d=Math.sqrt(dist2(p,eye));
        const id=hash32(lane.seed+Math.imul(i+1,137));
        if(carried.has(id)||d>(this.small?580:1060))continue;
        if(!added&&old.length&&d<(this.small?255:525)&&dist2(eye,this.lastEye)<450**2)continue;
        if(added&&d<(this.small?255:525))joined++;
        seeds.push({lane,s,id,cost:d*(.72+.5*rand(id))});
      }
    }
    if(joined&&this.cars.length+joined>this.limit){
      this.cars.sort((a,b)=>dist2(a,eye)-dist2(b,eye));
      this.cars.length=Math.max(0,this.limit-joined);
    }
    const {cells}=indexed(this.cars);
    for(const {lane,s,id} of seeds.sort((a,b)=>a.cost-b.cost)){
      if(this.cars.length>=this.limit)break;
      this.add(lane,s,id,cells,false);
    }
    this.lastEye=eye;this.time=seconds;
    this.hold??=new Map();
    // Keep the waiting side when a queue prevents an entire crossing.
    const local=new Set(network.plan.crossings.map(r=>r.id));
    this.skipped=new Set([...this.skipped??[]].filter(id=>local.has(id)));
  }
  add(lane,s,id,cells,entering){
    const kind=lane.bus?'bus':id%13===0?'van':'car';
    const size=half[kind];
    if(s<size||lane.length-s<size)return;
    const p=pointAt(lane.path,s);
    let blocked=false;
    near(cells,p,b=>{
      const dx=b.x-p.x,dy=b.y-p.y;
      const ux=Math.cos(p.angle),uy=Math.sin(p.angle);
      if(Math.abs(dx*uy-dy*ux)<2.35&&Math.abs(dx*ux+dy*uy)<b.half+size+3.8)blocked=true;
    });
    if(lane.walks.some(w=>s>w.at-size-1&&s<w.end+size+1))return;
    if(blocked||lane.controls.some(c=>s>c.at-size-.5&&s<c.at+size+9))return;
    const nearest=lane.controls.find(c=>c.at>s);
    const room=nearest?nearest.at-s-size:lane.length-s;
    const v=Math.min(Math.sqrt(Math.max(0,room*4)),lane.speed*(.63+.25*rand(id)),entering?7:20);
    const car={x:p.x,y:p.y,angle:p.angle,ux:Math.cos(p.angle),uy:Math.sin(p.angle),
      id,path:lane,s,half:size,kind,v,braking:false,turn:'',
      posed:false,nextCell:0,nextLane:0,cellX:0,cellY:0,speed:0,advance:0};
    this.cars.push(car);bucket(cells,bins(p.x,p.y),car);
  }
  step(dt){
    const table=this.index;
    stepIndex(table,this.cars);
    for(const c of this.cars){
      if(!c.path.target){
        if(c.path.length<11&&!c.path.controls.length&&c.path.end.to.junction){
          const link=choose(c.path,c.id);
          reserve(link,c.id,table);
        }
        continue;
      }
      reserve(c.path,c.id,table);
    }
    for(const c of this.cars){
      limits(c,table,this.network.plan,this.time);
      const {target,room,signal}=table;
      const next=Math.min(c.v+dt*1.95,Math.max(c.v-dt*3.95,target));
      c.advance=Math.min(room,(c.v+next)*.5*dt);
      c.speed=Math.min(next,c.advance/dt*1.2);
      c.braking=c.speed<.2||c.speed<c.v-.07;
      c.turn=signal;
    }
    let n=0;
    for(const c of this.cars){
      c.s+=c.advance;c.v=c.speed;
      while(c.path&&c.s>=c.path.length){
        c.s-=c.path.length;
        c.path=choose(c.path,c.id);
      }
      if(!c.path)continue;
      if(c.advance||!c.posed)pose(c,table.a,table.b);
      if(dist2(c,this.eye)>(this.small?735:1270)**2)continue;
      this.cars[n++]=c;
    }
    this.cars.length=n;
    this.time+=dt;
    for(const [id,w] of this.hold){
      if(crossingBlocked(null,w,this.time))continue;
      this.hold.delete(id);
      if(this.skipped.has(id))this.skipped.delete(id);
      else this.skipped.add(id);
    }
    for(const c of this.cars){
      for(const w of c.path.walks){
        if(c.s+c.half>w.at&&c.s-c.half<w.end&&crossingBlocked(null,w,this.time))this.hold.set(w.id,w);
      }
    }
  }
  refill(){
    const lanes=this.network.lanes;
    if(!lanes.length||this.cars.length>=this.limit)return;
    const {cells,lanes:occupants}=indexed(this.cars);
    const attempts=this.level===2?64:this.level?110:160;
    const radius=(this.small?490:880)*this.rangeScale;
    for(let i=0;i<attempts&&this.cars.length<this.limit;i++){
      const id=hash32(++this.spawn),lane=lanes[id%lanes.length];
      if(lane.length<15||!lane.links.length)continue;
      const p=lane.path[0],d=dist2(p,this.eye);
      if(d>radius*radius||d<(this.small?112:172)**2&&lane.inbound)continue;
      // Meter inflow before a queue can consume the entire neighbourhood.
      // Keep feeders close to the viewer supplied during long stationary views.
      if(d>(this.small?285:460)**2&&i<55)continue;
      let road=lane,queue=0;
      for(let reach=0;road&&reach<310;reach+=road.length,road=choose(road,id)){
        const row=occupants.get(road);
        if(!row)continue;
        if(road===lane&&row.length>=Math.max(1,lane.length/53)){queue=3;break;}
        for(const c of row)if(c.v<.3)queue++;
        if(queue>=3)break;
      }
      if(queue>=3)continue;
      this.add(lane,6,id,cells,true);
    }
  }
  advance(seconds){
    if(seconds<this.time-.01||seconds-this.time>3){
      this.cars=[];this.hold.clear();this.skipped.clear();
      this.install(this.network,this.eye,seconds-this.warmup);
    }
    const last=this.time;
    while(seconds-this.time>.0001)this.step(Math.min(.125,seconds-this.time));
    if(Math.floor(last)!==Math.floor(seconds))this.refill();
  }
  frame(seconds,eye){
    if(this.level&&this.cars.length>this.limit)this.setBudget(this.level,eye);
    this.advance(seconds);
    const out=[],range=this.small?448:845;
    for(const c of this.cars){
      if(dist2(c,eye)>range**2)continue;
      const edge=c.path.edge;
      const actor={kind:c.kind,id:c.id,x:c.x,y:c.y,angle:c.angle,braking:c.braking,
        turn:seconds%1<.5?c.turn:''};
      if(edge.deck)Object.assign(actor,{deck:edge.deck,abutment:edge.abutment,bridge:edge.bridge,ramp:edge.ramp});
      out.push(actor);
    }
    const plan=this.network.plan;
    const radius=(this.small?258:482)*this.rangeScale;
    crossingActors(plan,seconds,out,{x:eye.x,y:eye.y,radius,hold:this.hold,skipped:this.skipped});
    return out;
  }
}
