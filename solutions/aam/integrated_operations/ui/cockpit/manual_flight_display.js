const {interpolateSurfaceAngles}=await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/control_surface_pose.js' : '/visualization/control_surface_pose.js');
const {surfaceDemand}=await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/hand_flown_surfaces.js' : '/visualization/hand_flown_surfaces.js');
// A bounded display projection of native snapshots, never a source of control or logs.
//
// The aircraft is drawn by the clock of its flight, not by when a report happens to come. A report is asked for every 50 ms,
// but a page that is drawing, and a line that carries the city as well, hand them over 2 to 400 ms apart. Set by the last
// arrival, the aircraft stood still in one picture of six and leapt in the next, and only while it was flown by hand: a
// flight that is played back has no reports to wait for (2026-12-30).
//
// The reports of the last second say how the flight's clock runs against this page's: at what pace, and from the ones that
// were handed over soonest, how far ahead. Each picture then shows the next moment of that clock. What the newest report
// does not reach is flown on from its speed, its turn and how both were changing. That is good to millimetres over the
// tenth of a second it takes, where waiting for two reports to stand between would show every key a report later.
export const HAND_CLOCK=Object.freeze({
 windowS:1,          // the reports the clock is read from
 slackS:.03,         // seconds between them that are the line's, not the clock's
 aheadS:.4,          // past the newest report the flight is shown no further: the server carries a silence no further either
 tailS:.1,           // the last of it eased out
 quietS:.25,         // reports further apart than this leave the ones before out of the reading
 easeS:.3,           // how gently the drawn clock goes over to where it belongs
 slowest:.75,fastest:1.35, // and by how much slower or faster than the flight
 snapS:.8,           // further off than this it is put there at once
 slipS:.09,          // what a new report corrects is let go of over this long
});
const angles=['heading_deg','pitch_deg','roll_deg'],rates={heading_deg:'yaw_rate_deg_s',pitch_deg:'pitch_rate_deg_s',roll_deg:'roll_rate_deg_s'};
const places=['longitude','latitude','altitude_m'];
const TURN_MOST=120;  // degrees a second: more than that is not flown
const delta=(a,b)=>((b-a+540)%360)-180,within=(value,most)=>Math.max(-most,Math.min(most,value));
export class ManualFlightDisplay {
 constructor(clock=HAND_CLOCK){this.clock=clock;}
 reset(sample=null,now=0){
  this.latest=sample;this.previous=null;this.display=sample;this.at=now;this.last=now;this.pace=1;
  this.reports=sample?.position&&Number.isFinite(sample.time_s)?[{time:sample.time_s,at:now,sample}]:[];
  this.drawn=null;this.slip=null;
 }
 push(sample,now){
  if(!sample?.position||!Object.values(sample.position).every(Number.isFinite)||!Number.isFinite(sample.time_s))return false;
  const old=this.latest,dt=sample.time_s-(old?.time_s??sample.time_s);
  if(old&&dt<0)return false;
  if(old&&dt===0){
   // A zero-step reply/ground acknowledgement updates status, not the motion
   // clock. Replacing the projected attitude here rewound every ongoing turn.
   this.latest=sample;
   if(this.reports?.length)this.reports.at(-1).sample=sample;else this.reset(sample,now);
   return true;
  }
  const p=sample.position,q=old?.position;
  const metres=q?Math.hypot((p.longitude-q.longitude)*111320*Math.cos(p.latitude*Math.PI/180),(p.latitude-q.latitude)*111320,p.altitude_m-q.altitude_m):Infinity;
  if(!old||!this.reports?.length||dt>.8||metres>Math.max(10,dt*180)||sample.airborne!==old.airborne){this.reset(sample,now);return true;}
  const report={time:sample.time_s,at:now,sample},before=this.reports.at(-1);
  // How the aircraft moves at this report: from the way since the last one, and how that has changed since the way before it.
  report.way=this.way(before,sample,dt);
  const was=this.drawn===null?null:this.poseAt(this.drawn);
  this.reports.push(report);
  // What is drawn goes on from where it is: the new report's correction is let go of over the next few pictures.
  if(was){
   const is=this.poseAt(this.drawn),slip=this.slip??={};
   for(const key of places)slip[key]=(slip[key]??0)+was[key]-is[key];
   for(const key of angles)if(Number.isFinite(was[key])&&Number.isFinite(is[key]))slip[key]=(slip[key]??0)+delta(is[key],was[key]);
  }
  this.readClock(report);
  this.previous=old;this.latest=sample;this.at=now;return true;
 }
 // The speed and the turn at a report, per second, and what each second adds to them.
 way(before,sample,dt){
  const way={speed:{},change:{}},last=before.way,span=last?(dt+last.dt)/2:0;
  const learn=(key,step,most)=>{
   const mean=step/dt,change=last&&Number.isFinite(last.mean[key])?within((mean-last.mean[key])/span,most):0;
   (way.mean??={})[key]=mean;way.change[key]=change;way.speed[key]=mean+change*dt/2;
  };
  way.dt=dt;
  const eastwards=111320*Math.cos(sample.position.latitude*Math.PI/180);
  // 12 m/s2 and 120 degrees a second squared are more than any of these aircraft does with a stick.
  for(const key of places)learn(key,sample.position[key]-before.sample.position[key],12/(key==='altitude_m'?1:key==='latitude'?111320:eastwards));
  for(const key of angles)if(Number.isFinite(sample[key])&&Number.isFinite(before.sample[key]))learn(key,within(delta(before.sample[key],sample[key]),TURN_MOST*dt),120);
  return way;
 }
 readClock(report){
  const {windowS,quietS,slackS}=this.clock,reports=this.reports,from=reports.at(-2);
  // Behind a silence the clock may have lost time: the reports before it no longer say where it stands.
  if(report.at-from.at>1000*quietS)this.since=report.at;
  while(reports.length>3&&report.at-reports[1].at>1000*windowS)reports.shift();
  let first=0;while(first<reports.length-1&&reports[first].at<(this.since??-Infinity))first++;
  // The report handed over soonest in each half of them. The server steps by the time between two messages, so its clock keeps
  // real time, and falls behind only when they come too thinly. What the two say less than that apart is the line's doing.
  const middle=(reports[first].at+report.at)/2,ahead=r=>r.time-r.at/1000;
  let older=null,newer=null;
  for(let i=first;i<reports.length;i++){
   const r=reports[i];
   if(r.at<middle){if(!older||ahead(r)>ahead(older))older=r;}else if(!newer||ahead(r)>ahead(newer))newer=r;
  }
  this.pace=1;
  if(older){
   const lost=ahead(older)-ahead(newer),span=newer.at-older.at,sure=Math.max(0,Math.min(1,lost/slackS-1))*Math.min(1,span/400);
   this.pace=Math.max(.25,1-lost*sure*1000/span);
  }
  let lead=-Infinity;
  for(let i=first;i<reports.length;i++)lead=Math.max(lead,reports[i].time-reports[i].at/1000*this.pace);
  this.lead=lead;
 }
 // The moment of the flight that a picture at `now` shows.
 clockAt(now){
  const {aheadS,tailS,easeS,slowest,fastest,snapS}=this.clock,newest=this.reports.at(-1).time;
  if(this.reports.length<2)return newest;
  const goal=this.lead+now/1000*this.pace,limit=newest+aheadS;
  let time=goal;
  if(this.drawn!==null&&Math.abs(goal-this.drawn)<=snapS){
   const since=Math.max(0,now-this.last)/1000,step=since*this.pace;
   const off=(goal-this.drawn-step)*-Math.expm1(-since/easeS);
   time=this.drawn+step+Math.max(step*(slowest-1),Math.min(step*(fastest-1),off));
  }
  // A silence: what is left to show is spread, and then the aircraft waits.
  const soft=limit-tailS;
  if(time>soft){
   const start=Math.max(soft,Math.min(limit,this.drawn??soft));
   time=limit-(limit-start)*Math.exp(-Math.max(0,time-start)/tailS);
  }
  return Math.max(this.drawn??-Infinity,Math.min(limit,time));
 }
 // Where the flight is at a moment of its clock, by its reports alone.
 poseAt(time){
  const reports=this.reports,last=reports.at(-1),pose={};
  if(time>=last.time||reports.length<2){
   const lead=last.way?Math.max(0,time-last.time):0,s=last.sample,go=(key,value)=>value+(last.way?.speed[key]??0)*lead+(last.way?.change[key]??0)*Math.min(lead,.12)*lead/2;
   for(const key of places)pose[key]=go(key,s.position[key]);
   for(const key of angles)pose[key]=Number.isFinite(s[key])?lead?go(key,s[key]):s[key]:s[key];
   return pose;
  }
  let i=reports.length-2;while(i>0&&reports[i].time>time)i--;
  const a=reports[i],b=reports[i+1],t=Math.max(0,Math.min(1,(time-a.time)/(b.time-a.time)));
  for(const key of places)pose[key]=a.sample.position[key]+(b.sample.position[key]-a.sample.position[key])*t;
  for(const key of angles)pose[key]=Number.isFinite(a.sample[key])&&Number.isFinite(b.sample[key])?a.sample[key]+delta(a.sample[key],b.sample[key])*t:b.sample[key];
  return pose;
 }
 sample(now,active=true,command=null){
  const s=this.latest;if(!s)return null;
  if(!active){
   const held={...s,manual_rotor_live:false};
   if(this.display?.manual_surface_display_deg){held.manual_surface_display_deg=this.display.manual_surface_display_deg.slice();held.control_surface_display_source=this.display.control_surface_display_source;}
   for(const rate of ['roll_rate_deg_s','pitch_rate_deg_s','yaw_rate_deg_s'])held[rate]=this.display?.[rate]??s[rate]??0;
   this.reset(held,now);return held;
  }
  const from=this.display??s,elapsed=Math.max(0,Math.min(.1,(now-this.last)/1000)),age=Math.max(0,(now-this.at)/1000);
  const time=this.reports.length?this.clockAt(now):s.time_s,pose=this.poseAt(time),way=this.reports.at(-1)?.way;
  const shown={...s,position:{...s.position},time_s:time},keep=Math.exp(-elapsed/this.clock.slipS);
  if(this.slip)for(const key in this.slip)pose[key]+=this.slip[key]*=keep;
  for(const key of places)shown.position[key]=pose[key];
  for(const key of angles)if(Number.isFinite(pose[key]))shown[key]=pose[key];
  // Derive the display-only surface indication from received native samples,
  // not from extrapolated attitude, wall time or local stick input.
  for(const key of angles)shown[rates[key]]=Number.isFinite(way?.mean[key])?within(way.mean[key],TURN_MOST):(s[rates[key]]??0);
  // Allow only recent measured rotor speeds to animate across a gap.
  shown.manual_rotor_live=age<=this.clock.aheadS&&!s.paused;
  shown.control_surface_deg=interpolateSurfaceAngles(from.control_surface_deg,s.control_surface_deg,-Math.expm1(-elapsed/.035))??s.control_surface_deg??null;
  // Presentation of pilot demand on representative aircraft. Keep measured
  // control_surface_deg intact: the AirTaxi mixer has zero aileron allocation
  // in hover and is not a KP2/Joby/AMV aircraft-specific actuator model.
  if(s.manual){
   const allowed=command&&age<=.5&&!s.ground_handling?.locked;
   const input=key=>allowed&&Number.isFinite(command[key])?Math.max(-1,Math.min(1,command[key])):0;
   shown.manual_surface_display_deg=surfaceDemand(from.manual_surface_display_deg,{roll:input('roll'),pitch:input('pitch'),yaw:input('yaw')},elapsed);
   shown.control_surface_display_source='manual_input_visualization';
  }
  if(Number.isFinite(shown.heading_deg))shown.heading_deg=(shown.heading_deg%360+360)%360;
  this.drawn=time;this.last=now;this.display=shown;return shown;
 }
}
