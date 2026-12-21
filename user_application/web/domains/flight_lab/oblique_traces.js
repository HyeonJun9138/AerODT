import {cameraFraction,chamber} from './section_geometry.js';
import {wakeAt} from './powered_wake.js';
import {clearStep} from './airframe_clearance.js';

const {abs,max,min,sqrt,hypot}=Math;

// The two families of measured cuts share an axial component. Blend the
// perturbations near their real stations, without adding freestream twice.
export function obliqueRakes(planes,sides,state,guard,floor){
  const {inlet:d,speed,alpha,propulsion}=state;
  const a=Math.cos(alpha),s=Math.sin(alpha),inv=1/speed;
  const cuts=planes.filter(p=>!p.support);
  const across=[];
  for(const key of ['cabin','fin','left','right','rootLeft','rootRight']){
    const group=sides[key];
    if(group?.length)across.push(group[Math.floor(group.length*.56)]);
  }
  const induced=[0,0,0,0],vertical=[0,0,0],lateral=[0,0,0];
  const bottom=max(chamber.deck+.009,floor);
  function weight(cut,x,y,z){
    const dz=abs(cut.z-z);
    if(dz>.12)return 0;
    let best=0;
    for(const b of cut.surfaces){
      const j=b.xs.length>>1;
      const dx=max(0,b.front-x,x-b.back),dy=max(0,b.lower[j]-y,y-b.upper[j]);
      const reach=min(.16,.042+.29*b.chord);
      best=max(best,1-(dx*dx+dy*dy+dz*dz)/(reach*reach));
    }
    return best*min(1,best*2);
  }
  let inletPlane;
  function velocity(p,dir){
    const x=p[0],y=p[1],z=p[2];
    if(propulsion)wakeAt(propulsion,x,y,z,induced);
    let u=d.u+inv*induced[0],v=d.v+inv*induced[1],w=d.w+inv*induced[2];
    if(abs(x)<.71&&abs(z)<.65&&abs(y)<.58){
      let i=0,j=cuts.length;
      while(i<j){
        const mid=(i+j)>>1;
        if(cuts[mid].z<z)i=mid+1;else j=mid;
      }
      const cut=i===cuts.length||i>0&&z-cuts[i-1].z<cuts[i].z-z?cuts[i-1]:cuts[i];
      const h=cut?weight(cut,x,y,z):0;
      let side,k=0;
      for(const row of across){
        const f=weight(row,x,z,y);
        if(f>k){k=f;side=row;}
      }
      let dx=0;
      if(h){
        cut.field.traceVelocity(x,y,vertical);
        dx=h*(vertical[0]-u);
        v+=h*(vertical[1]-v);
      }
      if(k){
        side.field.traceVelocity(x,z,lateral);
        dx+=k*(lateral[0]-u);
        w+=k*(lateral[1]-w);
      }
      u+=dx/max(1,h+k);
    }
    // A raised board turns the incoming stream along the deck. The open
    // floor inlet never has an impermeable board above it.
    const gap=a*y-s*x-bottom;
    if(Number.isFinite(floor)&&gap<.075&&d.vertical<0){
      const f=(1-max(0,gap)/.075)**2;
      const deflect=min(0,a*v-s*u)*f;
      const along=x*a+y*s;
      const spread=-deflect/max(.055,hypot(along,z));
      u+=s*deflect+a*spread*along;v+=-a*deflect+s*spread*along;w+=spread*z;
    }
    // Enforce the specified inward velocity at the inlet. In hover, the
    // opposing wake can otherwise erase the floor nozzles at the first step.
    const depth=x*d.u+y*d.v+z*d.w-inletPlane;
    if(depth<.10){
      const k=max(0,depth*10),f=k*k*(3-2*k);
      u=d.u+f*(u-d.u);v=d.v+f*(v-d.v);w=d.w+f*(w-d.w);
    }
    const length=sqrt(u*u+v*v+w*w),q=1/max(.0001,length);
    dir[0]=u*q;dir[1]=v*q;dir[2]=w*q;
    return length;
  }

  // Project a point on the chosen part back to the duct wall. Advect from
  // that inlet using arc length, including vertical and reverse flow where
  // integrating dy/dx or extending an axial rake would be singular.
  const mid=[0,0,0],dir=[0,0,0];
  return (x,y,z)=>{
    const start={x:-a*x-s*y,y:max(bottom+.012,a*y-s*x),z};
    const source={x:start.x+5*d.along,y:start.y-5*d.vertical,z:z-5*d.w};
    let distance=5*cameraFraction(start,source,.012);
    if(d.vertical>0)distance=min(distance,(start.y-bottom)/d.vertical);
    let p=[-a*start.x-s*start.y-d.u*distance,-s*start.x+a*start.y-d.v*distance,z-d.w*distance];
    inletPlane=p[0]*d.u+p[1]*d.v+p[2]*d.w;
    const path=[];
    let length=0,rate=1;
    for(let i=0;i<210&&length<4.8;i++){
      const X=-a*p[0]-s*p[1],Y=a*p[1]-s*p[0],Z=p[2];
      if(Y<bottom-.00001||Y>.674||abs(Z)>1.114||abs(X)>1.875||abs(Y)+abs(Z)>1.54)break;
      const width=min(guard?.clearance?.(p,.016)??.016,max(0,Y-bottom));
      path.push([X,Y,Z,min(1,abs(rate-1)*1.55),max(.15,min(2.3,rate)),0,width]);
      const step=max(.006,min(length<.105?.022:.056,.016+.42*max(0,abs(X)-.47,abs(Z)-.50,abs(Y)-.30))*
        (.46+.54*width/.016));
      if(velocity(p,dir)<.002)break;
      for(let k=0;k<3;k++)mid[k]=p[k]+.5*step*dir[k];
      rate=velocity(mid,dir);
      if(rate<.002)break;
      const q=[p[0]+step*dir[0],p[1]+step*dir[1],p[2]+step*dir[2]];
      if(!clearStep(guard,p,q,1,d))break;
      const ds=hypot(q[0]-p[0],q[1]-p[1],q[2]-p[2]);
      const prev=path.at(-2);
      if(ds<.00015||prev&&hypot(-a*q[0]-s*q[1]-prev[0],a*q[1]-s*q[0]-prev[1],q[2]-prev[2])<.24*step)break;
      length+=ds;p=q;
    }
    return path;
  };
}
