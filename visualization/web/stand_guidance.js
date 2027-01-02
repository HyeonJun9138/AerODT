// These are gestures in the scene, never a source of clearance or flight commands.
// A live pilot has C++ deck guidance. A replay has the actual next track sample instead.
import {pathHeading} from './boarding_motion.js';
import {sampleInteractionClip} from './people_cast.js';

const M = 111320, RAD = Math.PI / 180;
const east = (a,b) => (b[0]-a[0])*M*Math.cos(a[1]*RAD);
const north = (a,b) => (b[1]-a[1])*M;
const metres = (a,b) => Math.hypot(east(a,b),north(a,b));
const bearing = (a,b) => Math.atan2(east(a,b),north(a,b))/RAD;
const turn = (a,b) => ((b-a+540)%360+360)%360-180;
const ease = x => (x=Math.max(0,Math.min(1,x)),x*x*(3-2*x));

// Only the small apron immediately beside the door belongs to the replay guide.
// The inside waypoints are those of this room, including on rotated platforms.
// Never cut diagonally through the glazing or stand in the door opening.
export function guidePost(layout, point) {
  const crew=point.lounge?.crew_m, gate=layout.gates?.find(g=>g.id===point.gate);
  if (!crew?.way?.length || !crew.spots?.[1] || !gate?.center_m || !Number.isFinite(crew.bearing_deg)) return null;
  const h=crew.bearing_deg*RAD, exit=crew.way.at(-1);
  // If a lane runs close to the right jamb, try the opposite side. The
  // hallway is offset toward the right, so the left side is farther.
  for(const offset of [1.45,-2.1]){
    const post=[exit[0]+offset*Math.cos(h),exit[1]-offset*Math.sin(h)];
    if(clearOfTraffic(layout,exit,post)){
      const {latitude,longitude}=layout.frame;
      const geo=([x,y])=>[longitude+x/(M*Math.cos(latitude*RAD)),latitude+y/M];
      const path=[crew.spots[1],...crew.way,post].map(geo), d=[0];
      for(let i=1;i<path.length;i++)d.push(d.at(-1)+metres(path[i-1],path[i]));
      return {path,d,gate:geo(gate.center_m),heading:crew.bearing_deg,duration:d.at(-1)/1.4};
    }
  }
  return null;
}

function clearOfTraffic(layout,exit,post){
  // Reject a nonstandard layout that puts traffic, equipment or another gate at this post.
  const span=([x,y])=>{
    const dx=x-exit[0],dy=y-exit[1],sx=post[0]-exit[0],sy=post[1]-exit[1];
    const f=Math.max(0,Math.min(1,(dx*sx+dy*sy)/(sx*sx+sy*sy)));
    return Math.hypot(dx-f*sx,dy-f*sy);
  };
  for(const place of [...layout.gates,...layout.fatos??[],...layout.chargers??[]]){
    if(place.center_m && span(place.center_m)<(place.safety_radius_m??place.radius_m??0)+.6)return null;
  }
  for(const edge of layout.edges??[]){
    const points=edge.points_m??[];
    const clearance=Math.max(edge.width_m??0,layout.dimensions?.vehicle_d_m??0)/2+1;
    for(let i=1;i<points.length;i++){
      const [x,y]=points[i-1],dx=points[i][0]-x,dy=points[i][1]-y;
      for(const p of [exit,post]){
        const t=Math.max(0,Math.min(1,((p[0]-x)*dx+(p[1]-y)*dy)/(dx*dx+dy*dy||1)));
        if(Math.hypot(x+dx*t-p[0],y+dy*t-p[1])<clearance)return null;
      }
    }
  }
  return true;
}

// The existing taxiway-edge and docking indications take priority. Use a short
// corridor in the direction being travelled, not the whole intersection or
// traffic behind the pilot. Parked traffic can also obstruct a route.
export function guideCue(own, others=[]) {
  const drive=own.drive;
  if(!drive||!Number.isFinite(drive.bearing_deg))return null;
  if(drive.blocked||drive.can_dock||drive.remaining_m<=(drive.dock_radius_m??2))return 'stop';
  const h=drive.bearing_deg*RAD,sin=Math.sin(h),cos=Math.cos(h);
  const limit=Math.min(22,Math.max(12,10+Math.abs(drive.speed_mps||0)*2),10+(drive.next_m??Infinity));
  for(const other of others){
    if(other===own||other.id===own.id||other.deck!==own.deck)continue;
    const x=east(own.point,other.point),y=north(own.point,other.point);
    const ahead=x*sin+y*cos;
    if(ahead>0&&ahead<limit&&Math.abs(x*cos-y*sin)<10)return 'stop';
  }
  const angle=turn(own.heading,drive.bearing_deg);
  if(Math.abs(angle)>165)return 'reverse';
  if(Math.abs(angle)>=6)return angle<0?'left':'right';
  return drive.remaining_m<7?'slow':'ahead';
}

// A seek re-evaluates the job and the gait from the recorded clock. No wall
// time, speculative flight, or trailing worker survives a jump in the day.
export function watchGuide(post, track, time, project, nearby) {
  const {flight,phase}=track,out=phase==='gate_out';
  const start=out?flight.departure:flight.arrival, end=out?(flight.stand_cleared??flight.takeoff):flight.in_block;
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return null;
  const on=out?start-1:Math.max(start+post.duration,end-20);
  const off=end+1, t=time-on;
  if(t < -post.duration || time>=off+post.duration || on>=off)return null;
  const target=[track.lon,track.lat],stand=post.path.at(-1),look=bearing(stand,target);
  const going=t<0,back=time>=off;
  if(going||back){
    const at=Math.min(post.d.at(-1),1.4*(going?post.duration+t:post.duration-(time-off)));
    let i=1;
    while(i<post.path.length-1&&post.d[i]<at)i++;
    const a=post.path[i-1],b=post.path[i],f=(at-post.d[i-1])/(post.d[i]-post.d[i-1]||1);
    const heading=pathHeading(post.path,post.d,at,1.4,post.heading-(back?180:0),look-(back?180:0))+(back?180:0);
    return {longitude:a[0]+f*(b[0]-a[0]),latitude:a[1]+f*(b[1]-a[1]),heading,walking:true,
      action:going?'out':'home',stride_m:going?at:post.d.at(-1)-at,stride_s:going?t+post.duration:time-off};
  }
  const point=track.points&&project?.(track.points,time+1.5),next=point&&[point.lon,point.lat];
  const moving=next&&metres(target,next)>.2;
  const cue=guideCue({point:target,heading:track.hdg,id:flight.aircraft,deck:out?flight.origin:flight.destination,
    drive:{bearing_deg:moving?bearing(target,next):track.hdg, speed_mps:track.speed,
      remaining_m:out?Infinity:metres(target,post.gate),can_dock:!moving&&track.speed<.1}},nearby);
  return {longitude:stand[0],latitude:stand[1],heading:look,walking:false,action:'signal',cue,
    seconds:t,weight:ease(t/.45)*ease((off-time)/.45),stride_s:0};
}

export function facePilot(place,pilot,others,time) {
  if(!pilot?.drive||place.walking||!['idle','signal'].includes(place.action))return place;
  const from=[place.longitude,place.latitude],dist=metres(from,pilot.point);
  // A marshal at the gate does not beckon an aircraft already at a distant pad.
  if(dist>55)return {...place,action:'idle'};
  return {...place,action:'signal',heading:bearing(from,pilot.point),
    cue:dist<6?'stop':guideCue(pilot,others),seconds:time,weight:ease((55-dist)/6)};
}

// Match the rig in build_people.py. On a turn, hold the arm on the
// corresponding pilot side out and wave with the other. Stop crosses both
// wrists overhead. All rotations are local to the authored joint pivots.
export function guidePose(C,slot,signal) {
  if(!signal?.cue||!slot.model.ready||!slot.model.getNode){
    if(slot.signalling){for(const node of slot.guideArms)node.matrix=undefined;slot.signalling=false;}
    return;
  }
  const arms=slot.guideArms??=['shoulder_l','elbow_l','shoulder_r','elbow_r'].map(name=>slot.model.getNode(name));
  if(!arms.every(Boolean))return;
  sampleInteractionClip(slot);
  const {cue,seconds,weight=1}=signal;
  const wave=Math.sin(seconds*2*Math.PI/(cue==='slow'?2.3:1.3));
  const M4=C.Matrix4,M3=C.Matrix3;
  const set=(node,x,z)=>{
    const rotation=M3.fromRotationX(x*weight*RAD);
    if(z)M3.multiply(rotation,M3.fromRotationZ(z*weight*RAD),rotation);
    const transform=M4.fromRotationTranslation(rotation);
    node.matrix=M4.multiply(node.originalMatrix,transform,transform);
  };
  for(const [i,sign] of [[0,1],[2,-1]]){
    if(cue==='stop'){
      // Cancel the rig's nine-degree resting spread. Slightly stagger the
      // forearms in depth so the crossed gloves do not occupy one point.
      set(arms[i],-161,-sign*9);set(arms[i+1],-17+sign*9,-sign*60);
    }else if(cue===(i===0?'right':'left')){
      set(arms[i],-15,sign*88);set(arms[i+1],-5,0);
    }else if(cue==='reverse'){
      set(arms[i],-55+12*wave,sign*17);set(arms[i+1],-25+17*wave,0);
    }else if(cue==='slow'){
      set(arms[i],-54+14*wave,sign*48);set(arms[i+1],-9,0);
    }else{
      set(arms[i],-68-6*wave,sign*12);set(arms[i+1],-72-30*wave,0);
    }
  }
  slot.signalling=true;
}
