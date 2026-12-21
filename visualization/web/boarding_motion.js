// A shared, random-access sampler for a plan and the compact day observation.
// The body follows the surveyed waypoints. Easing a turn changes the gaze and
// shoulders, never shortcuts the ground route through a nacelle or a staircase.
const profiles = new WeakMap();
const clamp = u => Math.max(0, Math.min(1, u));
const mix = (a,b,t) => a+(b-a)*t;
const turn = (a,b) => ((b-a+540)%360+360)%360-180;
const smooth = u => (u=clamp(u),u*u*(3-2*u));
const DEG = Math.PI/180;
function heading(a,b) {
  return Math.atan2((b[0]-a[0])*Math.cos(a[1]*DEG), b[1]-a[1])/DEG;
}

// The path and cumulative distances belong to one immutable schedule. Resolve
// more than one bend at once on short legs, including paths with a repeated
// anchor, and always sample by distance so a seek has no frame history.
const bearings = new WeakMap();
function pathAngles(path, marks) {
  const known=bearings.get(path);
  if (known?.marks===marks) return known;
  const bends=[];
  let first, last;
  for (let i=1; i<path.length; i++) {
    if (!(marks[i]>marks[i-1])) continue;
    const angle=heading(path[i-1],path[i]);
    if (first===undefined) first=angle;
    else bends.push({at:marks[i-1],delta:turn(last,angle)});
    last=angle;
  }
  const result={marks,first:first??0,last:last??0,bends};
  bearings.set(path,result);
  return result;
}

// Start/end offsets use a fixed reference, so crossing north, or a turn of
// 180 degrees into a lift, cannot change the sign of a turn part way round.
function facing(angle, goal, remaining, duration) {
  if (!Number.isFinite(goal) || remaining>=1.05) return 0;
  const delta=turn(angle,goal);
  const seconds=Math.min(duration,.33+Math.abs(delta)/255);
  return seconds>0 ? delta*smooth(1-remaining/seconds) : 0;
}
export function turnFromRest(start,heading,t,duration) {
  return heading+facing(heading,start,t,duration);
}
export function pathHeading(path,marks,at,mps,startFace,endFace) {
  const {first,last,bends}=pathAngles(path,marks);
  const end=marks.at(-1), pace=mps>0?mps:1.15;
  let yaw=first;
  for (const {at:corner,delta} of bends) {
    const span=Math.min(corner,end-corner,pace*(.34+Math.abs(delta)/475));
    yaw+=delta*smooth(.5+.5*(at-corner)/span);
  }
  return yaw+facing(first,startFace,at/pace,end/pace)
    +facing(last,endFace,(end-at)/pace,end/pace);
}

// Older KP2 recordings have the same measured aisle, but no per-leg clock.
// Keep their release times, seat count and walk duration. Allocate only the
// time left after stair deployment, even when seeking partway into a flight.
function recorded(b,r) {
  if (b.walk_width_m!==.42 || b.walk_height_m!==1.22 || !b.door_side || r.path.length<6) return;
  const k=b.alighting?0:b.path.length-1, adj=b.alighting?1:k-1;
  const run=Math.abs(b.distances_m[k]-b.distances_m[adj]),sill=b.path[k];
  if (!(run>1 && run<2) || !(b.path_height_offsets_m?.[k]>1.2)) return;
  const yaw=heading(sill,b.path[adj])-90*b.door_side;
  const i=r.seat_index??0, fore=(i<2?2.268:.412)-.853;
  const right=(i%2?1:-1)*(i<2?.575:.569)-b.door_side*.988;
  const c=Math.cos(yaw*DEG),s=Math.sin(yaw*DEG);
  return {run_m:run,treads:6,seat_top_m:.356,
    seat:{at:[sill[0]+(s*fore+c*right)/(111320*Math.cos(sill[1]*DEG)),sill[1]+(c*fore-s*right)/111320],
      heading_deg:yaw+(i<2?180:0),figure:['aerodt_person_01','aerodt_person_02','aerodt_person_05','aerodt_person_07'][i]}};
}

function profile(b,r) {
  const known=profiles.get(r);
  if (known?.schedule===b) return known.value;
  const save=value=>{profiles.set(r,{schedule:b,value});return value;};
  const motion=b.boarding_motion?.version===1 ? b.boarding_motion : recorded(b,r);
  if (!motion) return save(null);
  const out=b.alighting, d=r.distances_m, end=d.length-1;
  const sill=d.findIndex(x=>Math.abs(x-r.sill_distance_m)<1e-6),foot=sill+(out?1:-1);
  const seat=r.seat??motion.seat, rise=r.path_height_offsets_m?.[sill];
  if (!seat || !rise || !(motion.treads>0 && motion.run_m>0) || !(d[foot]>=0)) return save(null);
  let times=r.times_s, sit=b.enter_s;
  if (!times) {
    const first=b.release_s[0], ready=Math.max(1.2,b.crew?.at_post_s||0)+1.6;
    const stairs=out ? 2.18 : Math.max(1.02,Math.min(2.42,r.walk_s-Math.max(0,ready-first)-1.96));
    const cabin=out ? d[sill]/b.walk_mps : Math.min(3,r.walk_s-stairs-Math.max(0,ready-first));
    if (!(cabin>.6) || cabin+stairs>=r.walk_s) return save(null);
    if(out)sit=Math.min(cabin*.44,b.enter_s);
    const deck=r.walk_s-stairs-cabin;
    times=d.map((x,i)=>out ?
      (i<=sill ? i?sit+(cabin-sit)*x/d[sill]:0 : cabin+stairs+deck*(x-d[foot])/(d[end]-d[foot])) :
      (i<=foot ? deck*x/d[foot] : deck+stairs+cabin*(x-d[sill])/(d[end]-d[sill])));
  }
  if (out) times=[sit,...times.slice(1)];
  const speed=[],yaw=[],turns=[];
  for(let i=1;i<=end;i++) {
    speed.push((d[i]-d[i-1])/(times[i]-times[i-1]));
    yaw.push(heading(r.path[i-1],r.path[i]));
    if(i>1) {
      const angle=turn(yaw[i-2],yaw[i-1]);
      turns.push({angle,at:times[i-1],span:.33+Math.abs(angle)/405});
    }
  }
  // Harmonic mean keeps progress monotone through changes in pace. The flight
  // plan fixes cadence on the stairs and a full stop at the seat approach.
  const slope=d.map((_,i)=>{
    if (i===sill || i===foot) return speed[Math.min(sill,foot)];
    if (i===0) return out?0:speed[0];
    if (i===end) return out?speed[end-1]:0;
    return 2/(1/speed[i-1]+1/speed[i]);
  });
  const seatTurn=turn(out?yaw[0]:yaw.at(-1),seat.heading_deg);
  return save({motion,sill,foot,sit,seat,seatTurn,rise,times,turns,yaw:yaw[0],slope});
}

export function boardingBody(b,i) {
  const r=b?.passenger_routes?.[i];
  return r && profile(b,r)?.seat.figure;
}

export function stairCount(b) {
  const r=b?.passenger_routes?.[0];
  return r && profile(b,r)?.motion.treads;
}

export function movement(b,r,elapsed,startFace) {
  const profileData=profile(b,r);
  if(!profileData)return;
  const {motion,sill,foot,sit,seat,rise,times,turns,slope}=profileData;
  const d=r.distances_m, path=r.path, out=b.alighting;
  let j=1;
  while(j<d.length-1 && times[j]<elapsed)j++;
  const dt=times[j]-times[j-1],u=clamp((elapsed-times[j-1])/dt),span=d[j]-d[j-1];
  const f=span>0?clamp(smooth(u)+u*(1-u)*dt*((1-u)*slope[j-1]-u*slope[j])/span):0;
  const distance=mix(d[j-1],d[j],f);
  const inside=(distance-d[sill])*(out?-1:1);
  const {run_m:run,treads}=motion;
  const step=(1+inside/run)*treads;
  const offsets=r.path_height_offsets_m,altitudes=r.path_altitudes_m;
  const lift=mix(offsets[j-1],offsets[j],f);
  let yaw=profileData.yaw+facing(profileData.yaw,startFace,elapsed,times[foot]);
  for(const {angle,at,span} of turns)yaw+=angle*smooth(.5+.5*(elapsed-at)/span);
  const seatProgress=clamp(out?1-elapsed/sit:(elapsed-r.walk_s)/sit);
  const sitWeight=smooth((seatProgress-.21)/.79);
  const rotation=smooth(seatProgress/.72);
  const at=seat.at,a=path[j-1],z=path[j],travel=mix(a[0],z[0],f),lat=mix(a[1],z[1],f);
  // Start lowering the head below the wing at the first tread. Waiting
  // until the upper half clips the headset on the low KP-2A wing.
  const posture=smooth((inside+run+.05)/(run-.12));
  const weight=smooth((inside+run+1.16)/.93);
  return {
    walking:seatProgress<.01, waiting:seatProgress>=.01,
    height_scale:1,width_scale:1,posture,
    longitude:mix(travel,at[0],sitWeight),latitude:mix(lat,at[1],sitWeight),
    heading:yaw+profileData.seatTurn*rotation,height_offset_m:lift,
    altitude_m:altitudes?mix(altitudes[j-1],altitudes[j],f):undefined,
    stride_s:distance/b.walk_mps,
    pose:{step,rise,run,treads,weight,inside,sit:sitWeight,turn:rotation,
      seatHeight:motion.seat_top_m,down:!!out,side:b.door_side,duck:posture,distance}
  };
}
