// Hess-Smith sections. x is downstream (-X of the aircraft), y is up.
// Contours run counterclockwise from the trailing edge along the upper
// surface, around the nose and back along the underside. Source density
// is constant per panel. Each lifting contour gets one sheet circulation
// and a Kutta row. All contours in one cut interact in the same solve.
import {wakeAt} from './powered_wake.js';

const tau=2*Math.PI;
const {atan2,abs,hypot,log,max,min}=Math;

function factor(a){
  // Partial pivoting, once per section geometry. Angle of attack, induced
  // velocity and rotor state only change the right-hand side.
  const n=a.length,order=Int32Array.from({length:n},(_,i)=>i);
  for(let i=0;i<n;i++){
    let p=i;
    for(let j=i+1;j<n;j++)if(abs(a[j][i])>abs(a[p][i]))p=j;
    if(abs(a[p][i])<1e-10)return null;
    const row=a[p];a[p]=a[i];a[i]=row;
    const k=order[p];order[p]=order[i];order[i]=k;
    for(let j=i+1;j<n;j++){
      const r=a[j],f=r[i]/row[i];
      r[i]=f;
      if(!f)continue;
      for(let k=i+1;k<n;k++)r[k]-=f*row[k];
    }
  }
  return rhs=>{
    const x=new Float64Array(n);
    for(let i=0;i<n;i++){
      const row=a[i];
      let value=rhs[order[i]];
      for(let j=0;j<i;j++)value-=row[j]*x[j];
      x[i]=value;
    }
    for(let j=n-1;j>=0;j--){
      const r=a[j];
      let value=x[j];
      for(let k=j+1;k<n;k++)value-=r[k]*x[k];
      x[j]=value/r[j];
      if(!Number.isFinite(x[j])||abs(x[j])>1e4)return null;
    }
    return x;
  };
}

// Exterior limit of the analytic integral over one straight source panel.
// Rotating this velocity by +90 degrees gives the vortex influence.
function unit(p,x,y,self,out){
  if(self){out[0]=.5*p.nx;out[1]=.5*p.ny;return;}
  const dx=x-p.x,dy=y-p.y;
  const s=dx*p.tx+dy*p.ty,h=dx*p.nx+dy*p.ny;
  const e=s-p.length;
  const vt=.5/tau*log(max(1e-24,s*s+h*h)/max(1e-24,e*e+h*h));
  const vn=atan2(h*p.length,s*e+h*h)/tau;
  out[0]=vt*p.tx+vn*p.nx;
  out[1]=vt*p.ty+vn*p.ny;
}

export function prepareContours(contours){
  const panels=[],lifting=[],bodies=[];
  for(const section of contours){
    const {loop,lift}=section;
    const start=panels.length,index=lift?lifting.length:-1;
    for(let k=0;k<loop.length-1;k++){
      const [x,y]=loop[k],[x2,y2]=loop[k+1],length=hypot(x2-x,y2-y);
      if(length<1.e-9)continue;
      const tx=(x2-x)/length,ty=(y2-y)/length;
      panels.push({source:0,gamma:0,speed:0,cp:0,head:0,x,y,length,tx,ty,nx:ty,ny:-tx,mx:(x+x2)*.5,my:(y+y2)*.5,index});
    }
    const count=panels.length-start;
    if(count<6)return null;
    bodies.push({section,start,count});
    if(lift)lifting.push([start,start+count-1]);
  }
  if(!panels.length)return null;
  const n=panels.length,total=n+lifting.length;
  const matrix=[],tangent=[],vel=[0,0];
  for(let i=0;i<n;i++){
    const p=panels[i],a=new Float64Array(total),t=new Float64Array(total);
    for(let j=0;j<n;j++){
      const q=panels[j];
      unit(q,p.mx,p.my,i===j,vel);
      const u=vel[0],v=vel[1];
      a[j]=p.nx*u+p.ny*v;
      t[j]=p.tx*u+p.ty*v;
      if(q.index>=0){
        a[n+q.index]-=t[j];
        t[n+q.index]+=a[j];
      }
    }
    matrix.push(a);tangent.push(t);
  }
  for(const [first,last] of lifting){
    const row=new Float64Array(total);
    for(let j=0;j<total;j++)row[j]=tangent[first][j]+tangent[last][j];
    matrix.push(row);
  }
  const solve=factor(matrix);
  if(!solve)return null;
  const basis=panels;
  return incident=>applyFlow(basis,bodies,lifting,tangent,solve,incident);
}

export function solveContours(contours,incident){
  return prepareContours(contours)?.(incident)??null;
}

// Evaluate the *same* sources and vortices at the many off-wall RK points.
// In the complex plane u-iv = integral (sigma-i gamma) / (z-z') ds / 2pi.
// Nearby panels use the exact segment kernel. Beyond five group radii the
// first six moments have a geometric tail <= .2^6/.8 before cancellation.
// The pressure solve above always uses the full influence matrix.
function panelGroups(panels){
  const groups=[];
  for(let start=0;start<panels.length;start+=12){
    const end=min(start+12,panels.length);
    let cx=0,cy=0,r2=0;
    for(let i=start;i<end;i++){cx+=panels[i].mx;cy+=panels[i].my;}
    cx/=end-start;cy/=end-start;
    const coeff=new Float64Array(12);
    for(let i=start;i<end;i++){
      const p=panels[i],x=p.x-cx,y=p.y-cy,dx=p.tx*p.length,dy=p.ty*p.length;
      r2=max(r2,x*x+y*y,(x+dx)**2+(y+dy)**2);
      // Three Gauss nodes integrate all six polynomial moments exactly.
      for(let j=-1;j<=1;j++){
        const t=.5+j*.3872983346207417;
        const a=x+t*dx,b=y+t*dy,w=(j?5:8)*p.length/(18*tau);
        let re=p.source*w,im=-p.gamma*w;
        for(let k=0;k<12;k+=2){
          coeff[k]+=re;coeff[k+1]+=im;
          const real=re*a-im*b;
          im=re*b+im*a;re=real;
        }
      }
    }
    groups.push({start,end,cx,cy,limit:25*r2,coeff});
  }
  return groups;
}

function applyFlow(basis,bodies,lifting,tangent,solve,incident){
  const n=basis.length,total=n+lifting.length;
  const vel=[0,0],rhs=new Float64Array(total),free=new Float64Array(n);
  const panels=new Array(n);
  for(let i=0;i<n;i++){
    const {x,y,length,tx,ty,nx,ny,mx,my,index}=basis[i];
    const p=panels[i]={source:0,gamma:0,speed:0,cp:0,head:0,x,y,length,tx,ty,nx,ny,mx,my,index};
    incident(mx,my,vel);
    // Additional stagnation head in a powered slipstream. The third
    // component also subtracts kinetic energy normal to this section.
    p.head=vel[2]??0;
    rhs[i]=-vel[0]*p.nx-vel[1]*p.ny;
    free[i]=vel[0]*p.tx+vel[1]*p.ty;
  }
  for(const [i,[first,last]] of lifting.entries())rhs[n+i]=-free[first]-free[last];
  const strengths=solve(rhs);
  if(!strengths)return null;
  for(let i=0;i<n;i++){
    const p=panels[i],t=tangent[i];
    p.source=strengths[i];
    p.gamma=p.index>=0?strengths[n+p.index]:0;
    let speed=free[i];
    for(let j=0;j<total;j++)speed+=t[j]*strengths[j];
    p.speed=speed;
    p.cp=1+p.head-speed*speed;
  }
  return {panels,bodies,...panelField(panels,incident)};
}

// A tracing lane needs only the solved strengths and contour geometry,
// never another copy of the factored influence matrix.
export function panelField(panels,incident){
  const vel=[0,0];
  function velocity(x,y,out){
    incident(x,y,out);
    let u=out[0],v=out[1];
    for(const p of panels){
      unit(p,x,y,false,vel);
      u+=p.source*vel[0]-p.gamma*vel[1];
      v+=p.source*vel[1]+p.gamma*vel[0];
    }
    out[0]=u;out[1]=v;
    return out;
  }
  let groups;
  function traceVelocity(x,y,out){
    groups??=panelGroups(panels);
    incident(x,y,out);
    let u=out[0],v=out[1];
    for(const g of groups){
      const dx=x-g.cx,dy=y-g.cy,d2=dx*dx+dy*dy;
      if(d2<=g.limit){
        for(let i=g.start;i<g.end;i++){
          const p=panels[i];
          unit(p,x,y,false,vel);
          u+=p.source*vel[0]-p.gamma*vel[1];
          v+=p.source*vel[1]+p.gamma*vel[0];
        }
      }else{
        const a=dx/d2,b=-dy/d2,c=g.coeff;
        let re=c[10],im=c[11];
        for(let k=8;k>=0;k-=2){
          const real=re*a-im*b+c[k];
          im=re*b+im*a+c[k+1];re=real;
        }
        u+=re*a-im*b;v-=re*b+im*a;
      }
    }
    out[0]=u;out[1]=v;
    return out;
  }
  return {velocity,traceVelocity};
}

// A thin, finite reference wing induces a downwash. A separate downstream
// transition is applied to the tail. Rotor wakes are actuator-disk estimates.
// Velocities are normalized by the undisturbed tunnel speed.
export function incidentField(state,station){
  const {alpha,speed,wake,disks,wing,ar,cl,span}=state;
  const c=state.inlet?.u??Math.cos(alpha),s=state.inlet?.v??Math.sin(alpha);
  const spanwise=state.inlet?.w??0;
  const induced=wing&&ar>0?max(-.22,min(.22,cl/(Math.PI*ar*.81))):0;
  const spanWeight=induced*Math.sqrt(max(0,1-(2*station/span)**2))*max(0,state.inlet?.along??1)**2;
  const power=state.propulsion;
  const incoming=[0,0,0,0],inverse=1/(state.normalizer||max(speed,.05));
  const ambient=state.normalizer?0:1;
  const jets=power?[]:disks.filter(p=>abs(station-p.z)<1.8*p.radius);
  const gain=2*wake/max(.05,speed);
  return (x,y,out)=>{
    let u=c*ambient,v=s*ambient;
    // Retain the velocity normal to the slice in Bernoulli's equation.
    out[2]=ambient-1-spanwise*spanwise;
    if(spanWeight){
      const dx=(x-wing.x)/wing.chord,dy=(y-wing.y)/wing.chord;
      const field=.5+.5*Math.tanh(dx*1.35+.3);
      v-=spanWeight*field*(1.4+.6*Math.tanh(dx-1))*Math.exp(-dy*dy*.44);
    }
    if(power){
      wakeAt(power,x,y,station,incoming);
      u+=incoming[0]*inverse;v+=incoming[1]*inverse;
      out[2]+=(2*incoming[3]/power.setup.rho-incoming[2]*incoming[2])*inverse*inverse
        -2*spanwise*incoming[2]*inverse;
    }
    for(const disk of jets){
      const a=(x-disk.x)/disk.radius,b=(y-disk.y)/disk.radius;
      const along=a*disk.sin-b*disk.cos,near=a*disk.cos+b*disk.sin;
      const offset=(station-disk.z)/disk.radius;
      const radius2=(near*near+offset*offset)/(1+.06*max(0,along));
      const jet=gain*disk.rate*(.5+.5*Math.tanh(along*1.7))*Math.exp(-1.22*radius2);
      u+=disk.sin*jet;v-=disk.cos*jet;
    }
    out[0]=u;out[1]=v;
  };
}
