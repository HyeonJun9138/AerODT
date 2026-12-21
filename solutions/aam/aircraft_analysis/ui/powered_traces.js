// Follow a small ring of air parcels through each driven rotor. The
// velocity is the same one used for the pressure and disk interference
// solves. Neither the tilt nor the direction of the wind is camera-relative.
import {addTrailingVelocity} from './wing_wake.js';
import {wakeAt} from './powered_wake.js';
import {clearStep} from './airframe_clearance.js';
import {chamber,rotorTopRpm} from './section_geometry.js';

const {min,max,abs,sqrt,cos,sin,PI}=Math;

// A vertical panel solve supplies the local flow turning near a wing.
// Return to the full 3-D incident field away from its cut. A second,
// independent triangle test constrains each step, including between cuts.
function localVelocity(planes,field,pair){
  const {a,s,speed,inlet}=field.setup;
  const v=[0,0,0,0],near=[0,0,0];
  const cuts=planes.filter(c=>!c.support);
  return (p,dir)=>{
    const [x,y,z]=p;
    wakeAt(field,x,y,z,v);
    if(pair)addTrailingVelocity(pair,p,v);
    let u=v[0]+(inlet?.u??a)*speed,w=v[1]+(inlet?.v??s)*speed;
    if(inlet)v[2]+=inlet.w*speed;
    if(speed>.04&&cuts.length&&abs(x)<.62){
      let lo=0,hi=cuts.length;
      while(lo<hi){
        const i=(lo+hi)>>1;
        if(cuts[i].z<z)lo=i+1;else hi=i;
      }
      const c=lo===cuts.length||lo>0&&z-cuts[lo-1].z<cuts[lo].z-z?cuts[lo-1]:cuts[lo];
      if(c&&abs(c.z-z)<.032){
        let influence=0;
        for(const b of c.surfaces){
          const j=b.xs.length>>1;
          const dx=max(0,b.front-x,x-b.back),dy=abs(y-.5*(b.lower[j]+b.upper[j]));
          const reach=min(.115,.085*b.chord+.053);
          influence=max(influence,1-(dx*dx+dy*dy)/(reach*reach));
        }
        if(influence>0){
          c.field.traceVelocity(x,y,near);
          const mix=influence*.82*(1-abs(c.z-z)/.032);
          u+=(speed*near[0]-u)*mix;w+=(speed*near[1]-w)*mix;
        }
      }
    }
    const length=sqrt(u*u+w*w+v[2]*v[2]);
    const inverse=1/max(.0001,length);
    dir[0]=u*inverse;dir[1]=w*inverse;dir[2]=v[2]*inverse;
    return length;
  };
}

// Curl of the modeled 3D wake projected onto the downstream motor axis.
// Differentiate in the disk plane so tilt, neighbouring jets and the floor
// all affect the sign. Scale by the disk transit time for display only.
export function rotorCurl(field,m,p,q=[0,0,0,0]){
  if(!(m.vi>0&&m.radius>0))return 0;
  const [x,y,z]=p,h=.065*m.radius,dx=h*m.cos,dy=h*m.sin;
  const cross=wakeAt(field,x+dx,y+dy,z,q)[2]-wakeAt(field,x-dx,y-dy,z,q)[2];
  wakeAt(field,x,y,z+h,q);
  const upper=m.cos*q[0]+m.sin*q[1];
  wakeAt(field,x,y,z-h,q);
  const turn=(cross-upper+m.cos*q[0]+m.sin*q[1])/(2*h);
  return max(-1,min(1,turn*m.radius/max(1,2*m.vi)));
}

// A representative blade-tip filament is a streakline, not the path of
// one parcel. Release parcels from successively earlier shaft angles and
// advect each to the same instant using the disk field in tunnel time.
// This is a fixed-phase view: only the moving highlights are slowed down.
function tipFilaments(field,m,pair,guard,room,stop){
  const {setup}=field,{a,s,b,speed,inlet}=setup,R=m.radius;
  const omega=rotorTopRpm(2*R*b)*PI/30*Math.cbrt(setup.level);
  if(!omega||setup.flight)return [];
  const U=speed*(inlet?.u??a),V=speed*(inlet?.v??s),W=speed*(inlet?.w??0);
  const rate=max(1,Math.hypot(U,V,W)+2*m.vi);
  const step=PI/18,points=[],velocity=[0,0,0,0],mid=[0,0,0],p=[0,0,0],next=[0,0,0];
  function at(point){
    wakeAt(field,point[0],point[1],point[2],velocity);
    velocity[0]+=U;velocity[1]+=V;velocity[2]+=W;
    if(pair)addTrailingVelocity(pair,point,velocity);
  }
  const sections=[];
  const finish=()=>{
    if(points.length>=5)sections.push(points.slice());
    points.length=0;
  };
  // Keep the integration step independent of the release time. Changing
  // the step on every parcel creates a jump when the step count changes.
  const interval=max(.26*R,1.06/48)/rate;
  function parcel(i){
    const age=i*step/(omega*b);
    const phi=m.spin*(.28-i*step),r=R*.975*cos(phi);
    p[0]=m.x+r*m.cos;p[1]=m.y+r*m.sin;p[2]=m.z+R*.975*sin(phi);
    for(let j=0;j<48&&j*interval<age;j++){
      const dt=min(interval,age-j*interval);
      at(p);
      for(let k=0;k<3;k++)mid[k]=p[k]+dt*.5*velocity[k];
      at(mid);
      for(let k=0;k<3;k++)next[k]=p[k]+dt*velocity[k];
      // End the coherent strand on impingement. Never draw a chord from
      // a parcel on one side of the aircraft to a parcel on the other.
      if(a*next[1]-s*next[0]<stop||guard?.hit(p,next))return null;
      for(let k=0;k<3;k++)p[k]=next[k];
    }
    const pt=room(p,rate,age*rate);
    if(pt[1]<stop||pt[1]>.658||abs(pt[2])>1.06||abs(pt[1])+abs(pt[2])>1.48||abs(pt[0])>1.80)return null;
    pt[3]=i?rotorCurl(field,m,p,velocity):0;
    return {i,position:p.slice(),pt};
  }
  // A strong velocity gradient can stretch a ten-degree interval well
  // beyond a blade radius. Resolve only these intervals by releasing extra
  // parcels. If the strand separates or hits the skin, leave a real gap.
  const limit=.36*R,limit2=limit*limit;
  const distance2=(p,q)=>(p[0]-q[0])**2+(p[1]-q[1])**2+(p[2]-q[2])**2;
  // A tightly wound strand may turn quickly even at small separations.
  // Bisect the two intervals around a sharp bend, using their actual
  // release phases rather than splining through the airframe.
  function bends(a,b,c){
    if(!a||!b||!c)return false;
    const u=a.position,v=b.position,w=c.position;
    const dot=(v[0]-u[0])*(w[0]-v[0])+(v[1]-u[1])*(w[1]-v[1])+(v[2]-u[2])*(w[2]-v[2]);
    return dot<.92*sqrt(distance2(u,v)*distance2(v,w));
  }
  const nodes=[];
  for(let i=0;i<=64&&i*step*rate<=1.06*omega*b;i++)nodes.push(parcel(i));
  let budget=40;
  for(let pass=0;pass<4&&budget;pass++){
    const n=nodes.length;
    for(let i=n-1;i>0&&budget;i--){
      const l=nodes[i-1],r=nodes[i];
      if(!l||!r)continue;
      if(distance2(l.position,r.position)>limit2||
          bends(nodes[i-2],l,r)||bends(l,r,nodes[i+1])){
        nodes.splice(i,0,parcel((l.i+r.i)*.5));
        budget--;
      }
    }
    if(nodes.length===n)break;
  }
  let last=null;
  for(const node of nodes){
    if(!node){finish();last=null;continue;}
    const pt=node.position;
    if(last&&(distance2(last,pt)>limit2||guard?.hit(last,pt)))finish();
    points.push(node.pt);last=pt;
  }
  finish();return sections;
}

export function propellerTraces(field,planes,guard,compact=false,lane=0,lanes=1,pair=null){
  const {setup,disks,peak}=field;
  const {a,s,radius:R,ground,floor,speed}=setup;
  if(!peak)return [];
  const ref=max(.001,speed+2*peak);
  const velocity=localVelocity(planes,field,pair);
  const dir=[0,0,0],mid=[0,0,0],sample=[0,0,0,0],traces=[];
  const floorY=ground?-floor:chamber.deck,stop=floorY+.003;
  const room=(p,length,distance)=>[-a*p[0]-s*p[1],a*p[1]-s*p[0],p[2],
    0,max(.09,min(1.6,length/ref)),distance,
    min(guard?.clearance?.(p,.016)??.016,max(0,a*p[1]-s*p[0]-floorY))];

  function leg(seed,sign,extent,motor){
    let p=seed,travel=0;
    const points=[];
    // Resolve the rotor and nearby airfoil sections with finer steps than
    // the settling duct. Set a hard upper bound for separated/stalled cases.
    for(let i=0;i<138&&travel<extent;i++){
      const step=sign*min(.028,max(.006,.11*R,extent/124)+max(0,abs(p[0])-.46)*.14);
      if(velocity(p,dir)<.0001)break;
      for(let j=0;j<3;j++)mid[j]=p[j]+.5*step*dir[j];
      const speedHere=velocity(mid,dir);
      if(speedHere<.0001)break;
      const next=[p[0]+step*dir[0],p[1]+step*dir[1],p[2]+step*dir[2]];
      const dy=next[1]*a-next[0]*s;
      if(dy<stop){
        next[0]-=s*(stop-dy);next[1]+=a*(stop-dy);
      }
      if(!clearStep(guard,p,next,sign,setup.inlet))break;
      const dist=Math.hypot(next[0]-p[0],next[1]-p[1],next[2]-p[2]);
      if(dist<.0001||i>5&&Math.hypot(next[0]-seed[0],next[1]-seed[1],next[2]-seed[2])<.33*abs(step))break;
      travel+=dist;
      const pt=room(next,speedHere,travel*sign);
      if(pt[1]<stop-.0001||pt[1]>.658||abs(pt[2])>1.06||abs(pt[1])+abs(pt[2])>1.48||abs(pt[0])>1.80)break;
      // Avoid a bouncing polyline when an eddy is too small to resolve.
      const prev=points.at(-2);
      if(prev&&Math.hypot(pt[0]-prev[0],pt[1]-prev[1],pt[2]-prev[2])<.28*dist)break;
      // Preserve all clearance-checked positions. Sample curl more sparsely
      // downstream, then interpolate between the measured stations.
      if(motor){
        if(i%3===0){
          pt[3]=rotorCurl(field,motor,next,sample);
          if(i)for(let k=1;k<3;k++)points[i-k][3]=pt[3]+(points[i-3][3]-pt[3])*k/3;
        }else pt[3]=points[i-1][3];
      }
      points.push(pt);p=next;
    }
    return points;
  }

  const count=compact?6:8;
  for(const m of disks){
    if(!m.vi)continue;
    for(let j=0;j<count;j++){
      const order=m.i*count+j;
      if(order%lanes!==lane)continue;
      // Keep the inner samples outside the projected hub in edgewise flow.
      // The phase is fixed through tilt and across detail levels to avoid
      // jumping to different source points when the nacelle occludes a line.
      const phase=2*PI*j/count+PI/8,r=R*(j%2?.62:.82);
      const span=r*sin(phase),across=r*cos(phase);
      const seed=[m.x+across*m.cos,m.y+across*m.sin,m.z+span];
      const inlet=leg(seed,-1,min(.60,3.4*R+.10));
      const exit=leg(seed,1,min(1.55,max(.88,10*R)),m);
      if(exit.length<2&&inlet.length<3)continue;
      const points=[...inlet.reverse(),room(seed,velocity(seed,dir),0),...exit];
      traces.push({points,jet:true,curl:true,...(lanes>1?{order}:{}),rake:'rotor',front:m.front,motor:m.i,phase:(.318*j+.37*m.i)%1,
        zi:2*m.z,yi:2*m.y,bright:false,secondary:count===8&&j%4===2,detail:j%2===1,sparse:j%3===2});
    }
  }
  // Keep the near-wake strand in the usual trace batch, with a fixed
  // slot per motor so repeated solves do not shuffle source identities.
  for(const m of disks){
    const order=disks.length*count+m.i;
    if(!m.vi||order%lanes!==lane)continue;
    for(const points of tipFilaments(field,m,pair,guard,room,stop))traces.push({points,jet:true,curl:true,filament:true,...(lanes>1?{order}:{}),
      rake:'rotor',front:m.front,motor:m.i,phase:(.37*m.i)%1,zi:2*m.z,yi:2*m.y,bright:true});
  }
  return traces;
}
