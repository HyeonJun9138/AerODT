import {flightDisplacement} from '/visualization/drone_inertial_navigation.js';

const DEG=180/Math.PI;
const HORIZON=3.6;
const TARGET_AGE=.55;
const finitePoint=point=>Array.isArray(point)&&point.length===3&&point.every(Number.isFinite);
const limit=(v,low,high)=>Math.min(high,Math.max(low,v));
const relative=(degrees,heading)=>((degrees-heading+540)%360)-180;

function predictedFlight(pose,target,departure,time){
  const {east_m:e,north_m:n,height_m:h,forecast_motion:motion}=pose;
  if(departure)return [e,h+Math.min(3,1.1*time),-n];
  if(!target){
    if(!motion||![motion.east,motion.north,motion.up,motion.turn].every(Number.isFinite))return [e,h,-n];
    const [dx,dy,dz]=flightDisplacement(motion,time);
    return [e+dx,Math.max(.15,h+dy),-n+dz];
  }
  const dx=target.east_m-e,dz=n-target.north_m,distance=Math.hypot(dx,dz);
  const fraction=distance?Math.min(1,1.45*time/distance):1;
  const descendTime=Math.max(0,time-Math.max(0,distance-.45)/1.45);
  return [e+dx*fraction,Math.max(.15,h-.86*descendTime),-n+dz*fraction];
}

export function landingThreats(pose,tracks,target,departure=false){
  const result=[];
  const steps=Array.from({length:19},(_,i)=>HORIZON*i/18);
  const measured=steps.map(time=>predictedFlight(pose,null,departure,time));
  const aimed=target&&!departure?steps.map(time=>predictedFlight(pose,target,false,time)):null;
  for(const track of tracks){
    const bird=track.label===3,person=track.label===1||track.label===15;
    if((!bird&&!person)||!finitePoint(track.world)||(track.age??0)>(bird?.65:1)||
      (track.displayAlpha??1)<.25)continue;
    const [x,y,z]=track.world,dx=x-pose.east_m,dz=z+pose.north_m;
    const range=Math.hypot(dx,y-pose.height_m,dz);
    if(range>38)continue;
    const moving=finitePoint(track.velocity)?track.velocity:[0,0,0];
    const speed=Math.hypot(...moving);
    const stopped=person&&track.motion==='stationary'&&speed<.18;
    const scale=speed>0?Math.min(1,(bird?15:3.2)/speed):0;
    const uncertainty=limit((track.positionSigma??.35)*.33,0,.7);
    const path=[];
    let collision=null,near=null;
    for(let i=0;i<steps.length;i++){
      const t=steps[i],future=[x+moving[0]*scale*t,bird?Math.max(.18,y+moving[1]*scale*t):y,z+moving[2]*scale*t];
      path.push(future);
      const radius=(bird?1.38:stopped?.91:1.25)+uncertainty+(stopped?.035:.12)*t;
      const vertical=(bird?.98:1.03)+uncertainty+.085*t;
      const conflict=(position,r,h)=>Math.hypot(future[0]-position[0],future[2]-position[2])<=r&&
        Math.abs(future[1]-position[1])<=h;
      const pad=target&&!departure&&person?Math.hypot(future[0]-target.east_m,future[2]+target.north_m):Infinity;
      // Keep a warning on stationary people beside the pad. Moving or
      // unconfirmed observations need the wider crossing envelope.
      const occupied=pad<=(stopped?1.02:1.82)+uncertainty;
      if(collision==null&&(occupied||conflict(measured[i],radius,vertical)||aimed&&conflict(aimed[i],radius,vertical)))collision=t;
      if(near==null&&(pad<=2.18+uncertainty||conflict(measured[i],radius+.52,vertical+.38)||
        aimed&&conflict(aimed[i],radius+.52,vertical+.38)))near=t;
    }
    const bearing_deg=Math.hypot(dx,dz)>.12?Math.atan2(dx,-dz)*DEG:pose.heading_deg;
    const severity=collision!=null&&collision<=2.6?'warning':collision!=null||near!=null?'caution':'info';
    result.push({id:track.id,kind:bird?'bird':'person',severity,bearing_deg,relative_deg:relative(bearing_deg,pose.heading_deg),
      eta_s:collision??near,conflict:collision!=null,range_m:range,path});
  }
  return result;
}

export class LandingApproach {
  constructor(){this.reset();}
  reset(){
    this.selection='AUTO';this.armed=false;this.candidate=null;this.confirmed=null;this.lastOptical=-Infinity;
    this.blockedAt=-Infinity;this.departureBlockedAt=-Infinity;
    this.departureMotion=null;
  }
  choose(selection){
    if(!['AUTO','H','V','point'].includes(selection))return;
    if(selection===this.selection&&selection!=='point')return;
    this.selection=selection;this.armed=false;this.candidate=null;this.confirmed=null;
  }
  arm(enabled){
    this.armed=Boolean(enabled);
  }
  accept(pose,optics){
    const time=pose.time_s;
    if(!optics||time<=this.lastOptical)return;
    this.lastOptical=time;
    this.departureMotion=optics.departure??null;
    const options=this.selection==='point'?[optics.point]:(optics.markers??[]);
    const valid=options.filter(row=>row&&Number.isFinite(row.north_m)&&Number.isFinite(row.east_m)&&
      (row.confidence??0)>=.5&&(this.selection==='AUTO'||row.source===this.selection));
    const previous=this.confirmed??this.candidate;
    const consistent=valid.find(row=>row.source===previous?.source);
    let selected=consistent;
    if(!selected&&(!this.armed||!this.confirmed))for(const item of valid){
      const distance=row=>Math.hypot(row.north_m-pose.north_m,row.east_m-pose.east_m);
      if(!selected||distance(item)<distance(selected))selected=item;
    }
    if(!selected)return;
    const positionError=old=>Math.hypot(selected.north_m-old.north_m,selected.east_m-old.east_m);
    const observation={...selected,time_s:time,sequence:optics.sequence};
    const prior=this.candidate;
    this.candidate=observation;
    if(!prior||selected.source!==prior.source||time-prior.time_s>TARGET_AGE||positionError(prior)>.85)return;
    const stable=this.confirmed?.source===selected.source&&positionError(this.confirmed)<.85?this.confirmed:null;
    this.confirmed=stable?{...observation,north_m:.68*stable.north_m+.32*selected.north_m,
      east_m:.68*stable.east_m+.32*selected.east_m}:observation;
  }
  observe(pose,tracks,optics){
    this.accept(pose,optics);
    const time=pose.time_s;
    const target=time-(this.confirmed?.time_s??-Infinity)<=TARGET_AGE?this.confirmed:null;
    const departure=pose.height_m<.55&&!this.armed;
    const threats=landingThreats(pose,tracks,target,departure);
    if(departure&&time-this.lastOptical<=.30&&Number.isFinite(this.departureMotion?.relative_deg)){
      const relative_deg=this.departureMotion.relative_deg;
      threats.push({id:'departure-motion',kind:'motion',severity:'warning',relative_deg,eta_s:0,conflict:true,
        bearing_deg:(pose.heading_deg+relative_deg+360)%360});
    }
    if(threats.some(row=>row.conflict)){
      this.blockedAt=time;
      if(departure)this.departureBlockedAt=time;
    }
    const targetPending=this.armed&&!target&&pose.height_m>1;
    return {pose,threats,target,selection:this.selection,armed:this.armed,targetPending,
      hold:time-this.blockedAt<=.60,departureClear:departure&&time-this.departureBlockedAt>.60};
  }
}
