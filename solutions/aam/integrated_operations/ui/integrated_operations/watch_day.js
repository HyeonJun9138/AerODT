// A service day starts with the first scheduled off-block, not necessarily midnight.
// All times below are seconds of that day, extended past 24:00 for overnight trips.
export const DAY=86400;
const KST=9*3600;
const wrap=(value,period)=>((value%period)+period)%period;
export const serviceTime=(seconds,start)=>start+wrap(seconds-start,DAY);

// Regional analysis is a view. Chunk keys always index the original, combined day.
export function regionalDay(day,region){
  const info=day.regions?.[region];
  if(!info)return day;
  const ports=Object.fromEntries(info.ports.map(id=>[id,day.ports[id]]));
  return {...day,...info,ports,flights:day.flights.filter(f=>f.region===region)};
}

export function watchBounds(ports,overview=false){
  const points=Object.values(ports);
  if(!points.length)return null;
  const axis=k=>{
    const values=points.map(p=>p[k]),lo=Math.min(...values),hi=Math.max(...values);
    const pad=Math.max(.04,(hi-lo)*.22);
    return [lo-pad,hi+pad];
  };
  const [west,east]=axis('lon'),[south,north]=axis('lat');
  // Reserve space under the southern cluster for the shared timeline.
  return [west,overview?south-(north-south)*.32:south,east,north];
}
export function clockText(seconds,short=false){
  const n=Math.floor(wrap(seconds,DAY)),two=i=>String(i).padStart(2,'0');
  return two(Math.floor(n/3600))+':'+two(Math.floor(n/60)%60)+(short?'':':'+two(n%60));
}

export class WatchClock{
  constructor(start,playbackSeconds=DAY){
    this.start=start;this.playbackSeconds=playbackSeconds;this.offset=0;this.sync();
  }
  calibrate(utcMs,before,after){this.offset=utcMs-(before+after)/2;}
  // The actual service day must not change when a visitor scrubs the timeline.
  serviceDay(now){return Math.floor(((now+this.offset)/1000+KST-this.start)/DAY);}
  sync(){this.live=true;this.speed=1;}
  seconds(now){
    const time=this.live?(now+this.offset)/1000+KST:this.anchor+(now-this.since)*this.speed/1000;
    return this.live?serviceTime(time,this.start):this.start+wrap(time-this.start,this.playbackSeconds);
  }
  move(seconds,speed,now){
    this.live=false;this.anchor=seconds;this.since=now;this.speed=speed;
  }
  // Put the replay clock on the nearest corresponding KST date for the sun and sky.
  date(now){
    const utc=now+this.offset,offset=wrap(utc/1000+KST-this.start,DAY);
    return new Date(utc+1000*(this.seconds(now)-this.start-offset));
  }
}

function replayPose(a,b,f){
  if(!a)return;
  const pose={};
  const mix=(p,q,key,angle=false)=>{
    if(!Number.isFinite(q?.[key])||!f)return p[key];
    const delta=q[key]-p[key];
    return p[key]+(angle?wrap(delta+180,360)-180:delta)*f;
  };
  for(const key of ['pitch_deg','roll_deg','rotor_radps','tilt_deg']){
    if(Number.isFinite(a[key]))pose[key]=mix(a,b,key,key==='roll_deg');
  }
  // Explicit null means the engine reported no assignment. Never create
  // a visual transfer in its place, or blend two different pieces of kit.
  if(Object.hasOwn(a,'skid_carrier')){
    const unit=a.skid_carrier,next=b?.skid_carrier;
    pose.skid_carrier=unit?{...unit}:null;
    if(unit&&next&&unit.equipment===next.equipment){
      for(const key of ['north_m','east_m','lift_m','grip','travel_m','heading_deg']){
        pose.skid_carrier[key]=mix(unit,next,key,key==='heading_deg');
      }
    }
  }
  return pose;
}

// Index the stage and taxi intervals once per five-minute slice. A short
// lookahead across the overlap keeps a boundary from becoming a false stop.
const intervals=new WeakMap();
function stageInterval(points,index,next){
  let cache=intervals.get(points);
  if(!cache||cache.next!==next){
    const stages=[];
    let span,last,previous;
    const visit=(point,i)=>{
      const t=point[0]/10;
      if(!span||span.phase!==point[7]||t-last>3){
        if(span)span.end=t-last<=3?t:last+1;
        span={phase:point[7],start:t};
      }
      if(i>=0)stages[i]=span;
      if(point[5]>0){
        span.first??=t;span.last=t;
        if(previous&&span.reverse==null&&previous[7]===point[7]){
          const hdg=previous[4]*Math.PI/1800;
          const north=point[2]-previous[2],east=(point[1]-previous[1])*Math.cos(point[2]*Math.PI/1.8e9);
          if(Math.hypot(north,east)>5)span.reverse=north*Math.cos(hdg)+east*Math.sin(hdg)<0;
        }
      }
      previous=point;last=t;
    };
    points.forEach(visit);
    if(next)for(const point of next){
      if(point[0]<=last*10)continue;
      visit(point,-1);
      if(span!==stages.at(-1))break;
    }
    cache={stages,next};intervals.set(points,cache);
  }
  return cache.stages[index];
}

// Per-flight binary lookup makes reverse scrubbing independent of previous frames.
// Do not bridge missing samples, an arrival or a change to a new flight.
export function projectTrack(points,time){
  const t=time*10;
  let lo=0,hi=points.length;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(points[mid][0]<=t)lo=mid+1;else hi=mid;
  }
  const a=points[lo-1],b=points[lo];
  if(!a||t-a[0]>20)return null;
  const ratio=b&&b[0]-a[0]<=30?(t-a[0])/(b[0]-a[0]):0;
  const lerp=i=>a[i]+(ratio?(b[i]-a[i])*ratio:0);
  const heading=a[4]+(ratio?(wrap(b[4]-a[4]+1800,3600)-1800)*ratio:0);
  return {lon:lerp(1)/1e7,lat:lerp(2)/1e7,alt:lerp(3)/10,hdg:wrap(heading,3600)/10,
    speed:lerp(5)/10,battery:lerp(6)/10,phase:a[7],points,index:lo-1,
    pose:replayPose(a[8],b?.[8],ratio)};
}

export function trafficAt(day,rows,time,following){
  const traffic=[];
  for(const [key,points] of Object.entries(rows)){
    const flight=day.flights[key];
    if(!flight||(flight.in_block!=null&&time>=flight.in_block))continue;
    const state=projectTrack(points,time);
    if(!state)continue;
    const phase=day.phases[state.phase],ground=phase==='gate_out'||phase==='gate_in';
    const interval=(!state.pose&&(ground||phase==='climb'||phase==='descent'))
      ?stageInterval(points,state.index,following?.[key]):null;
    traffic.push({...state,phase,ground,flight,interval});
  }
  return traffic;
}

// Stand samples also cover the quiet period after the last arrival. A seek
// must not start a local charging clock or infer energy from the next flight.
function standEnergy(samples,time){
  const i=samples?.findLastIndex(point=>point[0]<=time)??-1;
  if(i<0)return;
  const [at,soc,chargeState]=samples[i],next=samples[i+1];
  const battery=chargeState==='charging'&&next&&next[0]>at
    ?soc+(next[1]-soc)*(time-at)/(next[0]-at):soc;
  return {battery,chargeState};
}

// Only a recorded arrival can put an aircraft on a stand. During the next
// boarding/taxi its live track takes precedence, even before stand clearance.
export function parkedAt(day,time,traffic){
  const moving=new Set(traffic.map(r=>r.flight.aircraft)),parked=[];
  for(const flight of day.flights){
    if(!flight.stand_pose||flight.in_block==null||time<flight.in_block||
       (flight.released_at!=null&&time>=flight.released_at)||moving.has(flight.aircraft))continue;
    const [lon,lat,hdg]=flight.stand_pose,alt=day.ports[flight.destination]?.deck_m;
    if(Number.isFinite(alt))parked.push({flight,phase:'parked',ground:true,lon,lat,alt,hdg,speed:0,
      ...standEnergy(flight.stand_energy,time)});
  }
  return parked;
}

export function totalsAt(day,time){
  let departures=0,arrivals=0,onTime=0,reported=0,lateSeconds=0;
  const counts=new Map();
  function visit(id){
    counts.set(id,(counts.get(id)??0)+1);
  }
  for(const flight of day.flights){
    if(flight.departure!=null&&flight.departure<=time){departures++;visit(flight.origin);}
    if(flight.arrival==null||flight.arrival>time)continue;
    arrivals++;visit(flight.destination);
    if(flight.delay!=null){
      reported++;
      if(flight.delay<=300)onTime++;
      lateSeconds+=Math.max(0,flight.delay);
    }
  }
  return {departures,arrivals,onTimePct:reported?100*onTime/reported:null,
    delayMinutes:reported?lateSeconds/60/reported:null,ports:[...counts].sort((a,b)=>b[1]-a[1])};
}

// Only this screen's current chunk and its successor are needed. A seek cancels
// obsolete requests. Old responses can never replace a newer view.
export class WatchSlices{
  constructor(day,read){
    this.day=day;this.read=read;this.slots=new Map();
  }
  at(time,now){
    const index=Math.floor((time-this.day.start)/this.day.step);
    const next=(index+1)%((this.day.playback_seconds??DAY)/this.day.step);
    const end=this.day.last_in_block??Infinity,closed=time>=end;
    const prefetch=next===0||this.day.start+next*this.day.step<end;
    for(const [key,slot] of this.slots){
      if((!closed&&key===index)||(prefetch&&key===next))continue;
      slot.controller.abort();this.slots.delete(key);
    }
    if(closed){
      if(next===0)this.load(0,now);
      return {rows:{}};
    }
    const current=this.load(index,now);
    if(current.rows&&prefetch)current.following=this.load(next,now).rows;
    return current;
  }
  load(key,now){
    const existing=this.slots.get(key);
    if(existing&&(!existing.failed||now<existing.retry))return existing;
    const slot={controller:new AbortController()};
    this.slots.set(key,slot);
    this.read(key,slot.controller.signal).then(rows=>{slot.rows=rows;}).catch(()=>{
      slot.failed=true;slot.retry=Date.now()+4000;
    });
    return slot;
  }
  close(){for(const slot of this.slots.values())slot.controller.abort();this.slots.clear();}
}

