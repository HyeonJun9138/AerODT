// The pilot uses the surveyed boarding path. Only its final turn differs:
// continue down the centre aisle instead of turning towards passenger seat 1.
// A pilot never consumes a passenger slot or changes an on-board timestamp.
import {CAST} from './people_cast.js';
import {movement} from './boarding_motion.js';

export const PILOT_FIGURE=CAST.pilot[0];
export const STAIR_OPEN_S=1.2, UNFOLD_S=1.6;
const runs=new WeakMap();
const clamp=v=>Math.min(1,Math.max(0,v));
const ease=v=>(v=clamp(v),v*v*(3-2*v));

export function stairHold(schedule) {
  return schedule?.alighting ? Math.max(0,Number(schedule.crew?.hold_s)||0) : 0;
}
export function stairTimes(schedule) {
  return {open:Math.max(STAIR_OPEN_S,Number(schedule?.boarding_motion?.stair_open_s??schedule?.crew?.at_post_s)||0),
    close:Number(schedule?.duration_s)-STAIR_OPEN_S+stairHold(schedule)};
}

function pilotRoute(b,r) {
  const heading=b.boarding_motion.heading_deg, angle=heading*Math.PI/180;
  const aisle=r.path.at(-2), along=metres=>[
    aisle[0]+metres*Math.sin(angle)/(111320*Math.cos(aisle[1]*Math.PI/180)),
    aisle[1]+metres*Math.cos(angle)/111320];
  // KP-2A wheel/skid v1: the aisle ends at +1.33 m. The flight deck
  // centre seat is at +2.39 m, facing forward. Sit from just behind it.
  const path=[...r.path.slice(0,-1),along(.72)];
  const marks=r.distances_m.slice(0,-1);
  marks.push(marks.at(-1)+.72);
  const times=r.times_s.slice(0,-1).map(t=>t<=r.foot_s?t:
    r.foot_s+.78*(Math.min(t,r.sill_s)-r.foot_s)+.74*Math.max(0,t-r.sill_s));
  times.push(times.at(-1)+.86);
  const floor=values=>values&&[...values.slice(0,-1),values.at(-2)];
  return {...r,path,distances_m:marks,times_s:times,walk_s:times.at(-1),
    path_height_offsets_m:floor(r.path_height_offsets_m),path_altitudes_m:floor(r.path_altitudes_m),
    seat:{heading_deg:heading,at:along(1.06),figure:PILOT_FIGURE}};
}

function planRun(b) {
  const r=b.passenger_routes?.[0]??b, first=b.release_s?.[0];
  // A timed walk requires a departure lounge, including its actual exit.
  if(!b.lounge?.gather?.length || b.gathering || b.walk_visible===false || b.alighting || !Number.isFinite(first))return null;
  const {open}=stairTimes(b);
  if(b.boarding_motion?.version===1 && r.times_s?.length>=5 && r.seat && r.sill_s>r.foot_s &&
      Number.isFinite(b.boarding_motion.heading_deg) && r.walk_s>r.sill_s) {
    const route=pilotRoute(b,r);
    const foot=Math.max(open+UNFOLD_S+.1,r.foot_s+.55);
    const start=foot-r.foot_s;
    // Give the pilot one flight of steps. The first traveller leaves the
    // queue slightly later and closes the gap gradually once on the steps.
    const delay=Math.max(0,foot+.78*(r.sill_s-r.foot_s)+.14-first-r.foot_s);
    if(delay>=.5*(r.walk_s+b.enter_s-r.foot_s))return null;
    return {route,foot,start,delay,end:start+route.walk_s+b.enter_s};
  }
  // Aircraft with an exterior-only walk hand over at the entry, without
  // assuming the KP-2A aisle or drawing through an unmodelled cabin.
  const limit=b.exterior_limit_m??r.sill_distance_m;
  if(!(limit>0 && b.walk_mps>0 && first>0 && r.path?.length>1))return null;
  const tread=b.distances_m.at(-2), speed=b.walk_mps*1.12;
  // Legacy plans have no pilot approach in the cabin. Meet the open
  // stair first, allowing a short pause in the lounge when necessary.
  const ready=open+(b.passenger_routes?.length?UNFOLD_S+.05:.2);
  const start=Math.max(0,Math.min(first-.55,ready-tread/speed));
  const foot=Math.max(start+tread/speed,ready);
  const end=foot+(limit-tread)/speed;
  const delay=Math.max(0,end+.15-first-tread/b.walk_mps);
  if(delay>=r.walk_s+b.enter_s-tread/b.walk_mps)return null;
  return {start,end,foot,delay,limit,tread};
}

export function pilotRun(b) {
  if(!b || b.alighting)return null;
  if(!runs.has(b))runs.set(b,planRun(b));
  return runs.get(b);
}

export function pilotAboard(b,time) {
  if(b?.gathering)return false;
  const run=pilotRun(b);
  return !run || time>=run.end;
}

export function firstTravellerTime(b,elapsed) {
  const run=pilotRun(b);
  if(!run?.delay)return elapsed;
  const route=b.passenger_routes?.[0]??b, foot=(route.foot_s??run.tread/b.walk_mps)+run.delay;
  const finish=route.walk_s+b.enter_s;
  return elapsed-run.delay*(1-clamp((elapsed-foot)/(finish-foot)));
}

export function walkingPilot(b,time,along) {
  const run=pilotRun(b);
  if(!run || time<run.start || time>=run.end)return null;
  const elapsed=time-run.start;
  if(run.route) {
    const person=movement(b,run.route,elapsed);
    return person && {...person,visible:true,elapsed,stride_m:person.pose.distance};
  }
  const r=b.passenger_routes?.[0]??b;
  const distance=time<=run.foot?run.tread*elapsed/(run.foot-run.start)
    :run.tread+(run.limit-run.tread)*(time-run.foot)/(run.end-run.foot);
  const at=along(r.path,r.distances_m,distance,b.walk_mps);
  const z=r.path_height_offsets_m, i=at.segment;
  return {...at,elapsed,visible:true,walking:true,stride_m:distance,stride_s:distance/b.walk_mps,
    height_offset_m:z?z[i-1]+at.f*(z[i]-z[i-1]):0};
}

// The same schedule drives the folding stair, the hand's reach and each
// invitation. No wall clock, random gestures or remembered animation phase.
export function assistanceAt(b,time) {
  if(!b?.release_s?.length || (!b.passenger_routes?.length && !b.exterior_limit_m) || b.walk_visible===false)return null;
  const {open,close}=stairTimes(b);
  if(time<open || time>=close)return null;
  const side=b.door_side<0?-1:1;
  const unfold=time-open,fold=close-time;
  const reach=Math.min(unfold,fold)/(UNFOLD_S+.35);
  if(reach<1)return {action:unfold<fold?'deploy':'stow',side,progress:ease(reach),
    weight:ease(reach/.24)*ease((1-reach)/.24)};
  let nearest=Infinity;
  const guide=at=>{if(Math.abs(time-at)<Math.abs(nearest))nearest=time-at;};
  const pilot=pilotRun(b);
  if(pilot)guide(pilot.foot);
  for(let i=0;i<b.release_s.length;i++) {
    const route=b.passenger_routes?.[i]??b;
    const foot=route.foot_s??(b.alighting
      ?(route.sill_distance_m??0)+b.distances_m[1]
      :b.distances_m.at(-2))/b.walk_mps;
    guide(b.release_s[i]+stairHold(b)+foot+(i===0&&pilot?pilot.delay:0));
  }
  const t=(nearest+1.65)/3.45;
  if(!(t>0 && t<1))return null;
  return {action:b.alighting?'welcome':'guide',side,progress:ease(t),
    weight:ease(t/.29)*ease((1-t)/.36)*ease((reach-1)*5)};
}
