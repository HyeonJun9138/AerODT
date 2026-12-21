// Powered tunnel coordinates are the same as the section solver. Lengths
// are in aircraft envelopes, x is aft, y up, z starboard. Airspeed, induced
// velocity, pressure and force stay in SI units, including at zero wind.
import {chamber,diskPose,inletVector} from './section_geometry.js';

const {abs,min,max,hypot,sqrt,cos,sin,PI}=Math;
const clamp=(x,lo,hi)=>max(lo,min(hi,x));
const quad=[];
for(const radius of [sqrt(.25),sqrt(.75)])for(let i=0;i<8;i++){
  const a=(i+(radius>.6?.5:0))*PI*.25;
  quad.push([radius*cos(a),radius*sin(a)]);
}

export function isDriven(m,i,target){
  return target==='all'||target==='front'&&m.x>0&&!m.pusher||
    target==='rear'&&(m.x<=0||m.pusher)||target==='lift'&&!m.pusher||
    target==='tilt'&&m.tilt||target==='fixed'&&!m.tilt&&!m.pusher||target===String(i);
}

// Preserve the reported motor rating (power_limits) instead of maintaining
// a second catalogue of motor powers, efficiencies and disk loadings here.
export function rotorSetup(d,r,tilt,alpha,settings){
  const g=r.geometry,b=g.extent_m,a=cos(alpha),s=sin(alpha);
  const radius=.5*d.diameter_m/b,area=PI*(radius*b)**2;
  const rated=r.disk_loading*r.thrust_weight;
  const reference=sqrt(rated/(2*r.rho));
  const figure=area*rated*reference/(1000*d.motor_kw*.915);
  const inlet=settings.stand?null:inletVector(r.tunnel,alpha);
  const target=settings.target??'all',flight=settings.flight;
  const hubs=g.motors.map((m,i)=>{
    const p=diskPose(m,tilt);
    const x=-p.x/b,y=p.y/b,z=p.z/b;
    return {x,y,z,radius,sin:p.s,cos:p.c,spin:m.spin||1,i,
      front:m.x>0&&!m.pusher,drive:isDriven(m,i,target),bottom:a*y-s*x-radius*abs(a*p.s-s*p.c)};
  });
  // A raised ground board stays below the gear, tail and tilted disk tips.
  const safe=max((g.clearance_m*a+abs(s)*d.length_m*.48)/b,
    ...hubs.map(h=>-h.bottom),settings.lowerBound??0)+.003;
  const floor=clamp(safe+max(0,settings.gap??0)/b,safe,-chamber.deck);
  return {a,s,b,area,radius,hubs,rho:r.rho,reference,figure,kw:d.motor_kw,
    ...(flight?{flight}:{}),target,gap:settings.gap??0,level:clamp((settings.power??65)/100,0,1),speed:r.tunnel.speed,safe,floor,
    // A floor inlet and an impermeable raised ground board are mutually exclusive.
    inlet,ground:!!settings.ground&&!(inlet?.vertical>0),interact:settings.interact!==false,stand:!!settings.stand};
}

// Glauert oblique momentum theory with the shaft-work split of
// electric_loads.power. Unknown is the equivalent out-of-ground-effect vi.
// The descending/vortex-ring branch is outside the working envelope. Limit
// reverse flow in the power inversion, retain the signed air in the field.
function operatingPoint(set,m,u,v,w,enabled){
  const {rho,reference,area,level,figure}=set;
  const axial=u*m.sin-v*m.cos,tangent=u*m.cos+v*m.sin;
  const edge2=tangent*tangent+w*w;
  const height=set.floor+set.a*m.y-set.s*m.x;
  const normal=set.a*m.cos+set.s*m.sin;
  const drive=enabled?level:0;
  const hover=reference*Math.cbrt(drive);
  // Cheeseman–Bennett induced-power factor. The wall-normal projection
  // and the washout in translation are bounded engineering approximations.
  const g=set.ground&&drive>0?
    (m.radius/(4*max(height,.6*m.radius)))**2*max(0,normal)**2/
    (1+edge2/max(.01,hover*hover)):0;
  const loss=(1-g)**1.5;
  const through=max(0,axial);
  let vi=0,pressure=0;
  if(set.flight){
    // The closed-loop 6-DOF run already set each load, including a
    // failed or feathered drive. Never re-trim at the stand's power.
    pressure=set.flight.thrust[m.i]/area;
    vi=set.flight.induced[m.i];
    enabled=pressure>0;
  }else if(drive>0){
    const demand=hover**3,work=through*figure/.82;
    let lo=0,hi=hover/(1-g);
    for(let j=0;j<24;j++){
      const k=.5*(lo+hi),speed=sqrt(edge2+(through+k)**2);
      if(k*speed*(loss*k+work)<demand)lo=k;
      else hi=k;
    }
    const k=.5*(lo+hi);
    pressure=2*rho*k*sqrt(edge2+(through+k)**2);
    vi=k*loss;
  }
  const transport=max(.35*vi,axial+1.65*vi,.05);
  const length=hypot(transport,tangent,w);
  return {...m,drive:enabled,axial,edge:sqrt(edge2),height:height*set.b,
    pressure,thrust:set.flight?.thrust[m.i]??area*pressure,vi,kw:set.flight?null:drive*set.kw,loss,u,v,w,
    // Wake length measured along the skewed jet axis, including crosswind.
    advance:1/max(.18,transport/length),drift:tangent/transport,lateral:w/transport,
    contraction:sqrt((through+vi+.01)/(through+2*vi+.01)),
    // The full jump applies across the disk. In edgewise flow the wake
    // mixes with entrained air. Match far-field total head to the kinetic
    // increment between Vn and Vn + 2vi instead of transporting T/A through
    // the entire skew cylinder. Both expressions coincide in axial OGE.
    farHead:2*rho*vi*(through+vi)};
}

// Evaluate a skewed, contracting actuator streamtube. All recipients use
// this routine, from another disk's quadrature to a surface panel or tracer.
// Entries 0..2 are velocity increments, 3 is the total pressure added by
// passage through the disk. The latter matters in Bernoulli's equation.
function addWake(m,x,y,z,out){
  const X=x-m.x,Y=y-m.y,Z=z-m.z,R=m.radius;
  const along=(X*m.sin-Y*m.cos)/R;
  const side=(X*m.cos+Y*m.sin)/R;
  const span=Z/R;
  const h=along*m.advance,down=max(0,h);
  if(h< -5)return;
  // Wind advects the downstream jet. Upstream suction stays centred
  // near the disk instead of extending as an infinite upstream cylinder.
  const A=side-max(0,along)*m.drift;
  const B=span-max(0,along)*m.lateral;
  const blend=down/sqrt(1+down*down);
  const width=1+(m.contraction-1)*blend+.063*down+.14*max(0,-h);
  const r2=(A*A+B*B)/(width*width);
  if(r2>8)return;
  const profile=1/(1+1.07*r2*r2*r2);
  const decay=1/(1+.029*down+.0028*down*down);
  const ramp=1+h/sqrt(1+h*h);
  const jet=m.vi*ramp*profile*decay;
  // The radial inlet contracts into the disk. Farther downstream the
  // shear layer widens. Swirl sense follows the model's handedness.
  const radial=jet*(.048*blend-.22/(1+h*h));
  const spin=jet*m.spin*(.025+.19*blend)/(1+.13*down);
  const transverse=(radial*A-spin*B)/width;
  out[0]+=m.sin*jet+m.cos*transverse;
  out[1]+=-m.cos*jet+m.sin*transverse;
  out[2]+=(radial*B+spin*A)/width;
  const crossed=clamp(.5+5*along,0,1);
  const head=m.pressure+blend*(m.farHead-m.pressure);
  out[3]+=head*profile*crossed*crossed*(3-2*crossed)*decay;
}

// Remove the wall-normal velocity smoothly at the physical ground plane.
// The redistributed component flows radially away from the impingement
// point and can reach the inboard side of a neighbouring rotor.
function wall(set,x,y,z,out,disks,exclude){
  if(!set.ground)return;
  const {a,s,radius}=set;
  const gap=set.floor+y*a-x*s;
  if(gap>=2.6*radius)return;
  const h=max(0,gap/radius);
  const weight=(1-h/2.6)**2;
  const normal=(a*out[1]-s*out[0])*weight;
  out[0]+=normal*s;out[1]-=normal*a;
  for(const m of disks){
    if(!m.vi||m.i===exclude)continue;
    const fall=(m.cos*a+m.sin*s)*1.75*m.vi;
    if(fall<.05)continue;
    const distance=(m.height/set.b)/(fall-set.speed*(set.inlet?.vertical??0));
    const fwd=set.speed*(set.inlet?.along??1)+(a*m.sin-s*m.cos)*1.75*m.vi;
    const dx=((x-m.x)*a+(y-m.y)*s-fwd*distance)/radius;
    const dz=(z-m.z-set.speed*(set.inlet?.w??0)*distance)/radius;
    const r2=dx*dx+dz*dz;
    if(r2>36)continue;
    const wallJet=fall*weight*(1-r2/36)**2/(1+.85*r2);
    out[0]+=wallJet*dx*a;out[1]+=wallJet*dx*s;out[2]+=wallJet*dz;
  }
}

export function wakeAt(field,x,y,z,out,exclude=-1){
  const {setup,disks}=field;
  out[0]=out[1]=out[2]=out[3]=0;
  for(const m of disks)if(m.vi>0&&m.i!==exclude)addWake(m,x,y,z,out);
  wall(setup,x,y,z,out,disks,exclude);
  return out;
}

function incidentDisk(set,disks,m){
  const q=[0,0,0,0],field={setup:set,disks};
  let u=0,v=0,w=0,intensity=0;
  for(const [t,h] of quad){
    wakeAt(field,m.x+t*m.cos*m.radius,m.y+t*m.sin*m.radius,m.z+h*m.radius,q,m.i);
    u+=q[0];v+=q[1];w+=q[2];intensity+=hypot(q[0],q[1],q[2]);
  }
  const k=1/quad.length;
  return {u:set.speed*(set.inlet?.u??set.a)+k*u,v:set.speed*(set.inlet?.v??set.s)+k*v,
    w:set.speed*(set.inlet?.w??0)+k*w,exposure:intensity*k};
}

export function solveDrives(set,omitFront=false){
  const U=set.speed*(set.inlet?.u??set.a),V=set.speed*(set.inlet?.v??set.s),W=set.speed*(set.inlet?.w??0);
  let disks=set.hubs.map(m=>operatingPoint(set,m,U,V,W,m.drive&&!(omitFront&&m.front)));
  let residual=0,iterations=0;
  if(!set.flight&&set.interact&&set.level>0){
    // Simultaneous relaxed updates avoid dependence on the motor order.
    // With opposing inlet and rotor flow, a large fixed-point step can
    // alternately over- and under-predict the neighbouring disk inflow.
    // Keep the usual fast path and relax only unresolved oblique cases.
    const limit=set.inlet?128:14;
    for(;iterations<limit;iterations++){
      residual=0;
      const next=disks.map((old,i)=>{
        const m=set.hubs[i],a=incidentDisk(set,disks,m);
        const du=a.u-old.u,dv=a.v-old.v,dw=a.w-old.w;
        residual=max(residual,hypot(du,dv,dw));
        const k=iterations<14?.64:iterations<54?.22:.09;
        const result=operatingPoint(set,m,old.u+k*du,old.v+k*dv,old.w+k*dw,old.drive);
        result.exposure=a.exposure;
        return result;
      });
      disks=next;
      if(residual<.006){iterations++;break;}
    }
  }
  let forward=0,up=0,kw=0,peak=0;
  for(const m of disks){
    forward+=m.sin*m.thrust;up+=m.cos*m.thrust;kw+=m.kw;peak=max(peak,m.vi);
  }
  return {setup:set,disks,forward,up,net:hypot(forward,up),kw:set.flight?.kw??kw,peak,iterations,residual};
}

// Compare the front bank with that bank switched off at the same wind,
// incidence and power setting. Any rear motors keep their original command.
export function withoutSource(field){
  const front=field.disks.some(m=>m.front&&m.drive)&&field.disks.some(m=>!m.front);
  const baseline=front?solveDrives(field.setup,true):null;
  return {front,baseline};
}
