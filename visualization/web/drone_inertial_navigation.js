// Receiver-owned local pose from raw angular rate, specific force, magnetic field and an optional GNSS fix.
// The quaternion rotates FRD body vectors into north/east/down.
const rad=Math.PI/180, earthRadius=6378137;
const finite=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite);
const multiply=([a,b,c,d],[e,f,g,h])=>[a*e-b*f-c*g-d*h,a*f+b*e+c*h-d*g,a*g-b*h+c*e+d*f,a*h+b*g-c*f+d*e];
function quaternion(roll,pitch,yaw){
  const cr=Math.cos(roll/2),sr=Math.sin(roll/2),cp=Math.cos(pitch/2),sp=Math.sin(pitch/2),cy=Math.cos(yaw/2),sy=Math.sin(yaw/2);
  return [cr*cp*cy+sr*sp*sy,sr*cp*cy-cr*sp*sy,cr*sp*cy+sr*cp*sy,cr*cp*sy-sr*sp*cy];
}
function euler([w,x,y,z]){
  return [Math.atan2(2*(w*x+y*z),1-2*(x*x+y*y)),Math.asin(Math.max(-1,Math.min(1,2*(w*y-z*x)))),
    Math.atan2(2*(w*z+x*y),1-2*(y*y+z*z))];
}

const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
const unit=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);};
function rotate(q,vector){
  return multiply(multiply(q,[0,...vector]),[q[0],-q[1],-q[2],-q[3]]).slice(1);
}
function integrateRates(q,prior,row){
  const dt=row[1]-prior[1],omega=row.slice(2,5).map((v,i)=>(v+prior[i+2])/2);
  const speed=Math.hypot(...omega),half=speed*dt/2,k=speed?Math.sin(half)/speed:0;
  return unit(multiply(q,[Math.cos(half),...omega.map(v=>k*v)]));
}
function triad(primary,secondary){
  const normal=cross(primary,secondary);
  if(Math.hypot(...normal)<.12)return null;
  const second=unit(normal);
  return [primary,second,cross(primary,second)];
}

// During an IMU outage the aircraft may start accelerating. Two velocity fixes
// give the specific impulse in NED: delta velocity minus gravity times elapsed time.
// Integrate the measured force in the first sample's axes over exactly that interval.
function alignmentInFlight(rows,prior,fix,magnetic){
  const t0=prior[0],t1=fix[0],dt=t1-t0;
  if(!finite(magnetic,4)||!rows.length||rows[0][1]>t0||rows.at(-1)[1]<t1||
     magnetic[0]<t0||magnetic[0]>rows.at(-1)[1]+.005)return null;
  const start=rows.findLastIndex(row=>row[1]<=t0);
  let q=[1,0,0,0],force=rows[start].slice(5),field=null,fieldAge=Infinity;
  const impulse=[0,0,0];
  for(let i=start;i<rows.length;i++){
    const row=rows[i];
    if(i>start){
      const before=rows[i-1],step=row[1]-before[1];
      if(row[0]!==before[0]+1||step<=0||step>.04)return null;
      q=integrateRates(q,before,row);
      const next=rotate(q,row.slice(5));
      const low=Math.max(t0,before[1]),high=Math.min(t1,row[1]);
      if(high>low){
        const fraction=((low+high)/2-before[1])/step;
        for(let j=0;j<3;j++)impulse[j]+=(force[j]+(next[j]-force[j])*fraction)*(high-low);
      }
      force=next;
    }
    const age=Math.abs(row[1]-magnetic[0]);
    if(age<=.025&&age<fieldAge){fieldAge=age;field=rotate(q,magnetic.slice(1));}
  }
  const target=fix.slice(4).map((v,i)=>v-prior[4+i]-(i===2?9.80665*dt:0));
  const magnitude=Math.hypot(...target);
  if(fieldAge>.025||Math.hypot(...field)<1||magnitude<3*dt||
     Math.abs(Math.hypot(...impulse)-magnitude)>.15*magnitude)return null;
  const bodyForce=unit(impulse),nedForce=unit(target),bodyField=unit(field);
  // The compass defines magnetic north. Its inclination is observable from the
  // angle to the force; choose the unique solution with a northward component.
  const forceInMagneticMeridian=Math.hypot(nedForce[0],nedForce[2]);
  if(forceInMagneticMeridian<.15)return null;
  const cosine=dot(bodyForce,bodyField)/forceInMagneticMeridian;
  if(Math.abs(cosine)>1)return null;
  const centre=Math.atan2(nedForce[2],nedForce[0]),angle=Math.acos(cosine);
  const inclinations=[centre+angle,centre-angle].filter(v=>Math.cos(v)>.12);
  if(inclinations.length!==1)return null;
  const dip=inclinations[0];
  const body=triad(bodyForce,bodyField),ned=triad(nedForce,[Math.cos(dip),0,Math.sin(dip)]);
  if(!body||!ned)return null;
  const r=(i,j)=>ned.reduce((sum,axis,k)=>sum+axis[i]*body[k][j],0);
  const basis=quaternion(Math.atan2(r(2,1),r(2,2)),Math.asin(Math.max(-1,Math.min(1,-r(2,0)))),
    Math.atan2(r(1,0),r(0,0)));
  return unit(multiply(basis,q));
}

export class CameraNavigation {
  constructor(){this.last=null;this.q=null;this.gaps=0;this.motionFix=null;this.needsAlignment=true;}

  align(row,magnetic) {
    if(!finite(magnetic,4)||Math.abs(magnetic[0]-row[1])>.15)return false;
    const [, , , , ,ax,ay,az]=row, magnitude=Math.hypot(ax,ay,az);
    if(magnitude<7.4||magnitude>12)return false;
    const roll=Math.atan2(-ay,-az),pitch=Math.atan2(ax,Math.hypot(ay,az));
    const [,mx,my,mz]=magnetic;
    const north=Math.cos(pitch)*mx+Math.sin(pitch)*(Math.sin(roll)*my+Math.cos(roll)*mz);
    const east=Math.cos(roll)*my-Math.sin(roll)*mz;
    if(Math.hypot(north,east)<1)return false;
    this.q=quaternion(roll,pitch,Math.atan2(-east,north));
    return true;
  }

  estimate(sensors,rows,time){
    const gps=sensors.gnss,ref=sensors.reference;
    const freshFix=finite(gps,7)&&gps[0]<=time&&time-gps[0]<=.45;
    for(const row of rows){
      if(this.last && row[0]<=this.last[0])continue;
      if(this.last && (row[0]!==this.last[0]+1||row[1]-this.last[1]>.04)){
        this.q=null;this.gaps++;this.motionFix=null;this.forecastFix=null;this.needsAlignment=true;
      }
      if(!this.q){
        if(this.align(row,sensors.magnetic)&&!this.gaps&&freshFix&&Math.hypot(...gps.slice(4))<.08)
          this.needsAlignment=false;
      }else if(this.last)this.q=integrateRates(this.q,this.last,row);
      this.last=row;
    }
    if(this.needsAlignment&&freshFix){
      const span=this.motionFix?gps[0]-this.motionFix[0]:Infinity;
      // Wait for a useful change in velocity without extending beyond the IMU window.
      if(span>=.18){
        const aligned=span<1.55&&alignmentInFlight(rows,this.motionFix,gps,sensors.magnetic);
        if(aligned){this.q=aligned;this.needsAlignment=false;}
        this.motionFix=gps;
      }
    }
    if(!this.q||!freshFix||!finite(ref,3)||!this.last||time-this.last[1]>.06)return null;
    const dt=time-gps[0],[roll,pitch,yaw]=euler(this.q);
    this.forecastFix=forecastVelocity(this.forecastFix,gps[0],gps.slice(4,7));
    // The FRD gyro measures body rates. Convert them to rotation of the
    // horizontal nose direction. Near vertical that direction is undefined.
    const cosPitch=Math.cos(pitch);
    const yawRate=Math.abs(cosPitch)>.15?(this.last[3]*Math.sin(roll)+this.last[4]*Math.cos(roll))/cosPitch:0;
    return {roll_deg:roll/rad,pitch_deg:pitch/rad,heading_deg:(yaw/rad+360)%360,
      heading_rate_dps:yawRate/rad,
      north_m:(gps[1]-ref[0])*rad*earthRadius+dt*gps[4],
      east_m:(gps[2]-ref[1])*rad*earthRadius*Math.cos(ref[0]*rad)+dt*gps[5],
      height_m:Math.max(0,gps[3]-ref[2]-dt*gps[6]),
      forecast_motion:this.forecastFix,
      navigation_source:'gnss_imu_compass',imu_sequence:this.last[0],imu_gaps:this.gaps};
  }
}

// GNSS course follows the velocity vector even when a quad yaws independently.
export function forecastVelocity(previous,time,[north,east,down]){
  if(previous?.time===time)return previous;
  const speed=Math.hypot(north,east),course=Math.atan2(east,north);
  const dt=previous?time-previous.time:0;
  let turn=0;
  if(dt>0&&dt<=.65&&speed>=1&&previous.speed>=1){
    const delta=course-previous.course,rate=Math.atan2(Math.sin(delta),Math.cos(delta))/dt;
    const gain=1-Math.exp(-dt/.4);
    turn=previous.turn+gain*(Math.max(-.65,Math.min(.65,rate))-previous.turn);
  }
  return {time,north,east,up:-down,speed,course,turn};
}

export function flightDisplacement(motion,t){
  const {north,east,turn,up}=motion;
  // Integral of the measured velocity when the horizontal turn rate stays constant.
  const a=turn*t,along=Math.abs(a)<1e-5?t:Math.sin(a)/turn;
  const across=Math.abs(a)<1e-5?t*a/2:2*Math.sin(a/2)**2/turn;
  return [east*along+north*across,up*t,-north*along+east*across];
}
