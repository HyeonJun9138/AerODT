// A service day starts with the first scheduled off-block, not necessarily midnight.
// All times below are seconds of that day, extended past 24:00 for overnight trips.
import {poseAt,trackOf} from './watch_tracks.js';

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
  // Now, whatever time is being shown.
  present(now){return serviceTime((now+this.offset)/1000+KST,this.start);}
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
  const track=trackOf(points);
  let cache=intervals.get(track);
  if(!cache||cache.next!==next){
    const stages=[];
    let span,last,past,before;
    const visit=(c,at,i)=>{
      const t=c.time[at]/10;
      if(!span||span.phase!==c.phase[at]||t-last>3){
        if(span)span.end=t-last<=3?t:last+1;
        span={phase:c.phase[at],start:t};
      }
      if(i>=0)stages[i]=span;
      if(c.speed[at]>0){
        span.first??=t;span.last=t;
        if(past&&span.reverse==null&&past.phase[before]===c.phase[at]){
          const hdg=past.hdg[before]*Math.PI/1800;
          const north=c.lat[at]-past.lat[before],east=(c.lon[at]-past.lon[before])*Math.cos(c.lat[at]*Math.PI/1.8e9);
          if(Math.hypot(north,east)>5)span.reverse=north*Math.cos(hdg)+east*Math.sin(hdg)<0;
        }
      }
      past=c;before=at;last=t;
    };
    for(let i=0;i<track.length;i++)visit(track.columns,track.from+i,i);
    if(next){
      const {columns,from,length}=trackOf(next);
      for(let at=from;at<from+length;at++){
        if(columns.time[at]<=last*10)continue;
        visit(columns,at,-1);
        if(span!==stages.at(-1))break;
      }
    }
    cache={stages,next};intervals.set(track,cache);
  }
  return cache.stages[index];
}

// Shape-preserving tangents from the recorded positions. At a stop or reversal the slope is zero. Only adjacent
// samples of the same track participate, even when several flights share the same packed columns.
function tangent(left,right,h,k){
  if(left*right<=0)return 0;
  return 3*(h+k)/((h+2*k)/left+(2*h+k)/right);
}
function segment(column,times,a,from,end,f,angle=false){
  if(!f)return column[a];
  const b=a+1,h=times[b]-times[a],prev=a>from?times[a]-times[a-1]:0,next=b+1<end?times[b+1]-times[b]:0;
  const diff=i=>angle?wrap(column[i+1]-column[i]+1800,3600)-1800:column[i+1]-column[i];
  const d=diff(a);
  if(!d)return column[a];
  const v=d/h;
  const u0=prev>0&&prev<=30?tangent(diff(a-1)/prev,v,prev,h):v;
  const u1=next>0&&next<=30?tangent(v,diff(b)/next,h,next):v;
  return column[a]+f*d+f*(1-f)*((1-f)*(h*u0-d)-f*(h*u1-d));
}

// Per-flight binary lookup makes reverse scrubbing independent of previous frames.
// Do not bridge missing samples, an arrival or a change to a new flight.
export function projectTrack(points,time){
  const track=trackOf(points),{columns:c,from}=track,end=from+track.length,t=time*10;
  let lo=from,hi=end;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(c.time[mid]<=t)lo=mid+1;else hi=mid;
  }
  const a=lo-1,b=lo;
  if(a<from||t-c.time[a]>20)return null;
  const ratio=b<end&&c.time[b]-c.time[a]<=30?(t-c.time[a])/(c.time[b]-c.time[a]):0;
  const lerp=column=>column[a]+(ratio?(column[b]-column[a])*ratio:0);
  const path=(column,angle=false)=>segment(column,c.time,a,from,end,ratio,angle);
  return {lon:path(c.lon)/1e7,lat:path(c.lat)/1e7,alt:path(c.alt)/10,hdg:wrap(path(c.hdg,true),3600)/10,
    speed:lerp(c.speed)/10,battery:lerp(c.charge)/10,phase:c.phase[a],points,index:a-from,
    pose:replayPose(poseAt(track,a),ratio?poseAt(track,b):undefined,ratio)};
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

// Before its first flight of the day an aircraft waits where that flight begins (tools/build_aam_watch.py first_pose), as
// one that has arrived there. The scene holds on to what it is given, so it is the same object every time.
const waits=new WeakMap();
function waiting(flight){
  let stay=waits.get(flight);
  if(!stay)waits.set(flight,stay={...flight,destination:flight.origin,stand:flight.departure_stand});
  return stay;
}

// Only a recorded arrival, or the start of its first flight, can put an aircraft on a stand. During the next
// boarding/taxi its live track takes precedence, even before stand clearance.
export function parkedAt(day,time,traffic){
  const moving=new Set(traffic.map(r=>r.flight.aircraft)),parked=[];
  for(const flight of day.flights){
    if(flight.first_pose&&time<flight.first_pose[4]&&!moving.has(flight.aircraft)){
      const [lon,lat,hdg,battery]=flight.first_pose,alt=day.ports[flight.origin]?.deck_m;
      if(Number.isFinite(alt))parked.push({flight:waiting(flight),phase:'parked',ground:true,lon,lat,alt,hdg,speed:0,battery});
      continue;
    }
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

// The following chunk is at hand as soon as the current one is there: a step of five minutes or a faster pace needs it.
// Only until the first view has settled, where it would compete with the first tiles of the map, is it asked for
// no sooner than this long before the clock comes to it. Real seconds, and milliseconds.
export const AHEAD_S=30;
const SETTLE_MS=10000;
// Only this screen's current chunk and its successor are needed. A seek cancels
// obsolete requests. Old responses can never replace a newer view.
export class WatchSlices{
  constructor(day,read){
    this.day=day;this.read=read;this.slots=new Map();
  }
  // `speed` is the clock's. `runsOn`: a stage without a recorded attitude is not over with this chunk, and how far
  // it has come (its tilt, its carrier) can only be told from the next.
  at(time,now,{speed=1,runsOn=false}={}){
    const index=Math.floor((time-this.day.start)/this.day.step);
    const next=(index+1)%((this.day.playback_seconds??DAY)/this.day.step);
    const left=this.day.start+(index+1)*this.day.step-time;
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
    if(current.rows)this.since??=now;
    const due=now-this.since>=SETTLE_MS||runsOn||left<=AHEAD_S*speed||this.slots.has(next);
    if(current.rows&&prefetch&&due)current.following=this.load(next,now).rows;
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
  // The rows of a slice for whoever looks back or ahead of the clock: what is at hand, or read without being kept.
  async peek(key,signal=new AbortController().signal){return this.slots.get(key)?.rows??await this.read(key,signal);}
  // Out of sight: what is still on its way is dropped, what has come stays for the return.
  rest(){for(const [key,slot] of this.slots)if(!slot.rows){slot.controller.abort();this.slots.delete(key);}}
  close(){for(const slot of this.slots.values())slot.controller.abort();this.slots.clear();}
}

