// What the height should be, for the displays of the pilot's seat: the height of the plan at this place, the next climb or
// descent of the plan, and the climb that meets both. Read only, as cockpit_route.js is: never a clearance or a command.
import {angleDelta} from './cockpit_route.js';

const finite=Number.isFinite,rad=Math.PI/180,DEGREE_M=111320;
const within=(value,low,high)=>Math.max(low,Math.min(high,value));
export const VERTICAL=Object.freeze({
  grade:.012,          // a part of the plan that rises or falls less than this is level
  still_m:2,           // a climb or a descent on the spot goes less far over the ground
  off_m:1500,          // further to the side of the plan than this it says nothing about the height here
  scale_m:Object.freeze({way:60,near:20}), // what the ends of the deviation scale stand for: on the way, and near the landing place
  near_m:1200,         // from here to the landing place on the finer scale is used
  settle_s:10,         // a height that is off is flown back in about this time
  ahead_s:3,           // the rate already belongs to the part of the plan this far ahead
  steepest_mps:5,rise_mps:3,
  decision_m:60,       // 200 ft: below it the landing place has to be in sight
  lever_deg:55,        // nacelles tilted less than this from the vertical: the lever holds the height, not the nose
  lever_mps:3,bar_deg:8, // what a full deflection of the lever's mark and of the bar stand for
});

const alike=(a,b)=>a?.kind===b.kind&&a.still===b.still;
// The plan as a line of heights over the distance flown. points: [{longitude_deg, latitude_deg, altitude_m, climb_mps?}], the
// ground parts too; climb_mps is the plan's own rate up to that point. null without a height at every point.
export function verticalProfile(points){
  if(!Array.isArray(points)||points.length<2||points.some(p=>!finite(p?.longitude_deg)||!finite(p.latitude_deg)||!finite(p.altitude_m)))return null;
  const {longitude_deg:lon,latitude_deg:lat}=points[0],east=DEGREE_M*Math.cos(lat*rad);
  const place=p=>[angleDelta(p.longitude_deg,lon)*east,(p.latitude_deg-lat)*DEGREE_M],parts=[];
  let along=0;
  for(let i=1;i<points.length;i++){
    const a=place(points[i-1]),b=place(points[i]),from=points[i-1].altitude_m,to=points[i].altitude_m;
    const run=Math.hypot(b[0]-a[0],b[1]-a[1]),rise=to-from,still=run<VERTICAL.still_m;
    if(still&&Math.abs(rise)<.5)continue;
    const kind=still||Math.abs(rise)>run*VERTICAL.grade?rise>0?'climb':'descend':'level';
    parts.push({a,b,run,from,to,start:along,still,kind,slope:still?0:rise/run,climb_mps:points[i].climb_mps});
    along+=run;
  }
  if(!parts.length)return null;
  // Parts that go on climbing or falling are one: what counts is the height they end at. On the spot is another matter than on the way.
  for(let i=parts.length-1;i>=0;i--)parts[i].goal=alike(parts[i+1],parts[i])?parts[i+1].goal:parts[i].to;
  return {parts,place,land:parts.findLast(part=>part.still&&part.kind==='descend')?.start??along};
}

const abeam=(part,[x,y])=>{
  if(part.still)return {t:0,side:Math.hypot(part.a[0]-x,part.a[1]-y)};
  const dx=part.b[0]-part.a[0],dy=part.b[1]-part.a[1],t=within(((x-part.a[0])*dx+(y-part.a[1])*dy)/(part.run*part.run),0,1);
  return {t,side:Math.hypot(part.a[0]+dx*t-x,part.a[1]+dy*t-y)};
};
const heightAt=(part,t)=>part.from+(part.to-part.from)*t;

// Where on the plan the aircraft is. The height counts too, since a lift-off, the way out and the way over the deck share one
// place; `kept`, the distance of the last answer, keeps a plan that crosses itself from being taken up at the other end.
function whereOnPlan(profile,here,altitude_m,kept){
  let best=null;
  profile.parts.forEach((part,index)=>{
    const {t,side}=abeam(part,here),low=Math.min(part.from,part.to),high=Math.max(part.from,part.to);
    const off=part.still?Math.max(low-altitude_m,altitude_m-high,0):Math.abs(altitude_m-heightAt(part,t)),at=part.start+part.run*t;
    const score=Math.hypot(side,off*.5)+(finite(kept)?Math.min(60,Math.abs(at-kept)*.02):0);
    if(!best||score<best.score-1e-6)best={part,index,t,side,at,score};
  });
  return best;
}

// here: {longitude_deg, latitude_deg, altitude_m, ground_speed_mps, vertical_mps}. planned_m is the height of the plan here,
// or the height a climb or descent on the spot goes to; off_m how much higher than it the aircraft is; next where the plan
// leaves this height; rate_mps the climb that meets it all.
export function verticalGuidance(profile,here,{kept=null,height_m=null}={}){
  if(!profile||![here?.longitude_deg,here?.latitude_deg,here?.altitude_m].every(finite))return null;
  const at=whereOnPlan(profile,profile.place(here),here.altitude_m,kept);
  if(!at||at.side>VERTICAL.off_m)return null;
  // A lift-off that has reached its height is over, wherever the aircraft still stands.
  if(at.part.still&&at.part.kind==='climb'&&here.altitude_m>at.part.to-5&&profile.parts[at.index+1])
    Object.assign(at,{part:profile.parts[at.index+1],index:at.index+1,t:0});
  const {part,index,t}=at,{parts,land}=profile,planned_m=part.still?part.to:heightAt(part,t);
  // A climb is flown to a height, not along a path: above the slope is no fault before the height is passed.
  const over=here.altitude_m-planned_m,off_m=part.kind==='climb'&&over>0?Math.max(0,here.altitude_m-part.goal):over;
  let next=null;
  for(let i=index+1;i<parts.length;i++)if(!alike(parts[i],part)){next={kind:parts[i].kind,still:parts[i].still,goal_m:parts[i].goal,distance_m:parts[i].start-at.at};break;}
  const speed=finite(here.ground_speed_mps)?Math.max(0,here.ground_speed_mps):0,left_m=land-at.at;
  let rate_mps;
  if(part.still){
    // On the spot at the plan's own rate, down the slower the nearer the ground, and gently into the height it ends at.
    const own=Math.abs(part.climb_mps)||VERTICAL.rise_mps,down=finite(height_m)?within(.5+height_m*.05,.5,own):own/2;
    rate_mps=within(-off_m/4,-down,own);
  }else{
    const reach=at.at+speed*VERTICAL.ahead_s,ahead=parts.find((p,i)=>i>=index&&!p.still&&p.start+p.run>=reach)??part;
    rate_mps=within(ahead.slope*speed+within(-off_m/VERTICAL.settle_s,-4,4),-VERTICAL.steepest_mps,VERTICAL.steepest_mps);
    if(part.kind==='descend')rate_mps=Math.min(rate_mps,0); // under a way down level until it comes
  }
  // A climb that is better than the plan's is left to go on, gently into the height it ends at.
  if(part.kind==='climb')rate_mps=Math.min(Math.max(rate_mps,finite(here.vertical_mps)?here.vertical_mps:-Infinity),(part.goal-here.altitude_m)/4);
  return {planned_m,off_m,kind:part.kind,still:part.still,goal_m:part.kind==='level'?planned_m:part.goal,next,rate_mps,
    at_m:at.at,left_m,near:left_m<VERTICAL.near_m&&at.at>land/2};
}

// A flight that was calculated beforehand follows its own calculation, not the drawn plan: the aircraft may come down
// earlier, to turn its rotors up in level flight. states: the recorded ones, [{time_s, position}]. Cut into climbs, level
// parts and ways down where its height leaves the straight line between two ends by more than 6 m.
export function recordedProfile(states){
  const flown=(states??[]).filter(({time_s,position:p}={})=>[time_s,p?.latitude,p?.longitude,p?.altitude_m].every(finite));
  if(flown.length<2)return null;
  const line=[];
  let along=0,last=null;
  for(const {time_s,position:p} of flown){
    if(last&&time_s<=line.at(-1).time_s)continue;
    if(last)along+=Math.hypot(p.latitude-last.latitude,angleDelta(p.longitude,last.longitude)*Math.cos(p.latitude*rad))*DEGREE_M;
    line.push({time_s,along,altitude_m:p.altitude_m});last=p;
  }
  const ends=[0,line.length-1],open=[[0,line.length-1]];
  while(open.length){
    const [i,j]=open.pop(),a=line[i],b=line[j];
    let far=6,at=0;
    for(let k=i+1;k<j;k++){
      const off=Math.abs(line[k].altitude_m-a.altitude_m-(b.altitude_m-a.altitude_m)*(line[k].time_s-a.time_s)/(b.time_s-a.time_s));
      if(off>far){far=off;at=k;}
    }
    if(at){ends.push(at);open.push([i,at],[at,j]);}
  }
  ends.sort((a,b)=>a-b);
  const parts=[];
  for(let i=1;i<ends.length;i++){
    const a=line[ends[i-1]],b=line[ends[i]],rise=b.altitude_m-a.altitude_m,run=b.along-a.along;
    const kind=Math.abs(rise)>15&&Math.abs(rise)>(b.time_s-a.time_s)*.6?rise>0?'climb':'descend':'level',still=kind!=='level'&&run<Math.abs(rise)*.5;
    const before=parts.at(-1);
    if(before&&before.kind===kind&&before.still===still)Object.assign(before,{until_s:b.time_s,end:b.along,goal:b.altitude_m});
    else parts.push({kind,still,from_s:a.time_s,until_s:b.time_s,start:a.along,end:b.along,goal:b.altitude_m});
  }
  return {line,parts};
}

// The same answer as verticalGuidance for a moment of such a flight. It is on its own path, so nothing asks for a correction.
export function recordedGuidance(profile,time_s,{altitude_m,vertical_mps}={}){
  if(!profile||![time_s,altitude_m].every(finite))return null;
  const {line,parts}=profile;
  let low=0,high=line.length-1;
  while(low<high){const middle=(low+high)>>1;if(line[middle].time_s<time_s)low=middle+1;else high=middle;}
  const at_m=line[low].along;
  let index=Math.max(0,parts.findIndex(part=>time_s<part.until_s));
  if(time_s>=parts.at(-1).until_s)index=parts.length-1;
  // Standing still or gathering speed before a climb or a landing already belongs to it.
  if(parts[index].kind==='level'&&parts[index+1]&&parts[index].end-at_m<120)index++;
  const part=parts[index],next=parts[index+1],left_m=(parts.findLast(p=>p.still&&p.kind==='descend')??parts.at(-1)).start-at_m;
  return {planned_m:altitude_m,off_m:0,kind:part.kind,still:part.still,goal_m:part.goal,
    next:next?{kind:next.kind,still:next.still,goal_m:next.goal,distance_m:Math.max(0,next.start-at_m)}:null,
    rate_mps:finite(vertical_mps)?vertical_mps:null,at_m,left_m,near:left_m<VERTICAL.near_m&&time_s>line.at(-1).time_s/2};
}

// Which control answers for the height, and how much of it: the lever while the rotors carry the aircraft, the nose once
// the wing does. Positive is more lever, or the nose up; 1 is a full deflection. Measured against the climb the aircraft
// has, so the mark is back in the middle as soon as the control is where it has to be.
export function heightCue({rate_mps,vertical_mps,speed_mps,tilt_deg,wing=true}){
  if(!finite(rate_mps)||!finite(vertical_mps))return null;
  const speed=finite(speed_mps)?speed_mps:0;
  if(!wing||(finite(tilt_deg)?tilt_deg<VERTICAL.lever_deg:speed<25)||speed<10)
    return {axis:'lever',share:within((rate_mps-vertical_mps)/VERTICAL.lever_mps,-1,1)};
  const degrees=(Math.atan2(rate_mps,speed)-Math.atan2(vertical_mps,speed))/rad;
  return {axis:'nose',degrees:within(degrees,-VERTICAL.bar_deg,VERTICAL.bar_deg),share:within(degrees/VERTICAL.bar_deg,-1,1)};
}

// Off the height of a level part it was already on by more than 60 m: `was` is the last answer, {on, off}.
export function heightAlert(guide,was={}){
  if(guide?.kind!=='level')return {on:false,off:false};
  const away=Math.abs(guide.off_m),on=was.on||away<30;
  return {on,off:on&&away>(was.off?45:60)};
}

// Below the decision height on the way down. `was` keeps the answer while the aircraft neither climbs nor falls.
export function belowDecision({height_m,airborne,vertical_mps,kind,was=false}){
  if(!airborne||!finite(height_m)||height_m>=VERTICAL.decision_m||kind==='climb')return false;
  return finite(vertical_mps)&&vertical_mps<-.3?true:finite(vertical_mps)&&vertical_mps>.3?false:was;
}
