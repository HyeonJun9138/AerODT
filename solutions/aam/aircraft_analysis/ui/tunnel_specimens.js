import {prepareContours} from './potential_flow.js';
import {containsPoint} from './section_wake.js';

// Unit reference length. Body x runs downstream, y up and z across the rig.
// NACA Report 460 and Report 537. Close the small finite trailing-edge gap
// for the Kutta row. The same section drives the solid, Cp, traces and mask.
const meanLines={210:[.058,361.4],220:[.126,51.64],230:[.2025,15.957],240:[.29,6.643],250:[.391,3.23]};
export const foilPresets=['0012','0018','2412','4412','6412','23012','23015'];
export function validFoil(code){
  const t=Number(code.slice(-2));
  return /^(?:00|[1-9][1-9]|2[1-5]0)\d\d$/.test(code)&&t>=6&&t<=24;
}

function camber(code,x){
  if(code.length===5){
    const [r,k]=meanLines[code.slice(0,3)];
    const a=k/6;
    return x<r?[a*(x**3-3*r*x*x+r*r*(3-r)*x),a*(3*x*x-6*r*x+r*r*(3-r))]:
      [a*r**3*(1-x),-a*r**3];
  }
  const m=code[0]/100,p=code[1]/10;
  if(!m)return [0,0];
  const a=m/(x<p?p:1-p)**2;
  return [m-a*(x-p)**2,2*a*(p-x)];
}

export function airfoil(code,n=52){
  if(!validFoil(code))throw RangeError('Unsupported NACA section');
  const t=Number(code.slice(-2))/100,upper=[],lower=[];
  for(let i=0;i<=n;i++){
    const x=(1-Math.cos(Math.PI*i/n))*.5;
    const [y,slope]=camber(code,x);
    const h=i===n?0:5*t*(.2969*Math.sqrt(x)-.126*x-.3516*x*x+.2843*x**3-.1036*x**4);
    const dy=h/Math.hypot(1,slope);
    upper.push([x-.5-slope*dy,y+dy]);lower.push([x-.5+slope*dy,y-dy]);
  }
  return upper.reverse().concat(lower.slice(1));
}

function polygon(corners,count=20){
  const points=[];
  corners.forEach(([x,y],i)=>{
    const [a,b]=corners[(i+1)%corners.length];
    for(let k=0;k<count;k++)points.push([x+(a-x)*k/count,y+(b-y)*k/count]);
  });
  points.push(points[0]);return points;
}
export function sectionShape(kind,code='2412'){
  switch(kind){
    case 'wing':return airfoil(code);
    case 'tetra':{
      const h=Math.sqrt(2/3),a=Math.sqrt(3)/6;
      return polygon([[h/4,-a],[h/4,2*a],[-.75*h,0]]);
    }
    case 'triangle':return polygon([[Math.sqrt(3)/6,-.5],[Math.sqrt(3)/6,.5],[-Math.sqrt(3)/3,0]]);
    case 'cube':return polygon([[.5,-.5],[.5,.5],[-.5,.5],[-.5,-.5]]);
    case 'sphere':case 'cylinder':return Array.from({length:81},(_,i)=>
      [.5*Math.cos(Math.PI*i/40),.5*Math.sin(Math.PI*i/40)]);
    default:throw RangeError('Unknown wind tunnel specimen');
  }
}
export function rotateSection(loop,alpha,scale=1){
  const c=scale*Math.cos(alpha),s=scale*Math.sin(alpha);
  return loop.map(([x,y])=>[c*x+s*y,c*y-s*x]);
}
export function makeSpecimen(kind,code){
  const loop=sectionShape(kind,code),lift=kind==='wing';
  const length=lift?.26:kind==='cube'?.27:.31;
  const span=lift?4:kind==='cylinder'||kind==='triangle'?1.85:1;
  const solve=prepareContours([{loop,lift}]);
  return {kind,code,loop,length,span,solve};
}

export function specimenSolution(body,angle){
  const {loop,kind,length}=body,wing=kind==='wing';
  const alpha=angle*Math.PI/180,c=Math.cos(alpha),s=Math.sin(alpha);
  const field=body.solve((x,y,out)=>{out[0]=c;out[1]=s;});
  const cut=rotateSection(loop,alpha,length);
  const panels=field.panels;
  const cp=loop.map(([x,y],i)=>kind==='sphere'?1-2.25*(1-4*(c*x+s*y)**2):
    (panels[(i+panels.length-1)%panels.length].cp+panels[i%panels.length].cp)*.5);
  const cl=wing?panels.reduce((sum,p)=>sum+p.cp*(p.nx*s-p.ny*c)*p.length,0):null;
  const half=(cp.length-1)/2;
  const profile=wing?{wing:true,x:loop.slice(0,half+1).reverse().map((_,i)=>(1-Math.cos(Math.PI*i/half))*.5),
    upper:cp.slice(0,half+1).reverse(),lower:cp.slice(half),offset:0}:null;
  return {field,body,alpha,cut,cp,cl,profile};
}

// A tetrahedron's slices shrink toward the two lateral vertices.
// The sphere uses the analytic 3D doublet rather than a cylinder field.
export function specimenPaths(solution){
  const {field,alpha,body,cut}=solution,{kind,length,span}=body;
  const c=Math.cos(alpha),s=Math.sin(alpha),lines=[],v=[0,0],a=[0,0],b=[0,0];
  const sphere=kind==='sphere',tetra=kind==='tetra',wing=kind==='wing';
  for(const station of [-.72,0,.72]){
    const z=station*span*.5;
    const f=tetra?1-Math.abs(station):1;
    const cx=(1-f)*Math.sqrt(2/3)/4,cy=-(1-f)*Math.sqrt(3)/6;
    const ox=c*cx+s*cy,oy=c*cy-s*cx;
    const local=cut.map(([x,y])=>[x*f/length+ox,y*f/length+oy]);
    const inside=(x,y,lateral)=>sphere?x*x+y*y+lateral*lateral<=.25:containsPoint(local,x,y);
    function flow(x,y,lateral,out){
      out[2]=0;
      if(sphere){
        const r2=x*x+y*y+lateral*lateral,k=.0625/r2**1.5;
        out[0]=1+k*(1-3*x*x/r2);out[1]=-3*k*x*y/r2;out[2]=-3*k*x*lateral/r2;
      }else{
        // The panel influence rapidly decays outside the measurement area.
        if(Math.abs(x)>3){out[0]=1;out[1]=0;return;}
        field.traceVelocity(((x-ox)*c-(y-oy)*s)/f,((x-ox)*s+(y-oy)*c)/f,v);
        out[0]=c*v[0]+s*v[1];out[1]=c*v[1]-s*v[0];
      }
    }
    for(let k=-4;k<=4;k++){
      if(k===0||station&&Math.abs(k)>3)continue;
      const points=[];
      let x=-1.82/length,lateral=z,y=(wing?.079:.174)*(k-Math.sign(k)*.48);
      for(let i=0;i<260&&x<1.82/length&&Math.abs(y*length)<.62;i++){
        if(inside(x,y,lateral))break;
        flow(x,y,lateral,a);
        const speed=Math.hypot(...a);
        if(!(speed>.005))break;
        points.push([-x*length,y*length,lateral*length,1,Math.min(2.3,Math.max(.25,speed))]);
        const ds=Math.abs(x)<.84?.019:Math.abs(x)<1.5?.061:.134;
        const mx=x+ds*.5*a[0]/speed,my=y+ds*.5*a[1]/speed;
        const mz=lateral+ds*.5*a[2]/speed;
        if(inside(mx,my,mz))break;
        flow(mx,my,mz,b);
        const step=ds/Math.max(.001,Math.hypot(...b));
        x+=step*b[0];y+=step*b[1];lateral+=step*b[2];
      }
      if(points.length>3)lines.push({points,rake:wing?'wing':'body',zi:z*length,yi:y*length,bright:!station,phase:lines.length*.381966%1});
    }
  }
  if(wing&&Math.abs(solution.cl)>.025)tipPaths(lines,solution);
  return lines;
}

// Trace the centre rake through the same instantaneous field as the curl
// colours. Keep the original 3D paths off-plane, including wingtip roll-up.
// Reuse the point arrays across worker frames and never alter the Cp solve.
export function specimenWakePaths(lines,cut,grid){
  const {x0,y0,cell,width:w,height:h}=grid;
  const xs=cut.map(p=>p[0]),ys=cut.map(p=>p[1]),seeds=[];
  const front=Math.min(...xs),back=Math.max(...xs),low=Math.min(...ys),high=Math.max(...ys);
  const paths=lines.map(line=>{
    if(line.zi!==0)return line;
    const i=line.points.findIndex(p=>-p[0]>x0+4*cell);
    if(i<1)return line;
    const points=line.points.slice(0,i+1);
    seeds.push({points,start:i+1,tail:[]});
    return {...line,points};
  });
  function channel(bytes,i,fx,fy){
    const a=bytes[i]*(1-fx)+bytes[i+4]*fx;
    const b=bytes[i+w*4]*(1-fx)+bytes[i+w*4+4]*fx;
    return (a+(b-a)*fy-128)/54;
  }
  const dir=[0,0];
  function velocity(bytes,x,y){
    const gx=(x-x0)/cell-.5,gy=(y-y0)/cell-.5;
    if(gx<0||gx>=w-1||gy<0||gy>=h-1){dir[0]=1;dir[1]=0;return 1;}
    if(x>=front&&x<=back&&y>=low&&y<=high&&containsPoint(cut,x,y))return 0;
    const ix=Math.floor(gx),iy=Math.floor(gy),n=4*(iy*w+ix);
    const blend=Math.max(0,Math.min(1,(gx-4)/8,(w-1-gx)/14,gy/6,(h-1-gy)/6));
    const u=1+blend*(channel(bytes,n+1,gx-ix,gy-iy)-1),v=blend*channel(bytes,n+2,gx-ix,gy-iy);
    const speed=Math.hypot(u,v);
    if(speed<.025)return 0;
    dir[0]=u/speed;dir[1]=v/speed;
    return speed;
  }
  return bytes=>{
    for(const {points,start,tail} of seeds){
      points.length=start;
      let x=-points[start-1][0],y=points[start-1][1];
      for(let j=0;j<425&&x<1.82&&Math.abs(y)<.62;j++){
        const rate=velocity(bytes,x,y);
        if(!rate)break;
        if(j){
          const q=tail[j]??=[0,0,0,1,1];
          q[0]=-x;q[1]=y;q[4]=Math.max(.12,rate);
          points.push(q);
        }
        const ds=x>=x0+w*cell?.047:cell*(x>front-2*cell&&x<back+cell?.48:.86);
        if(!velocity(bytes,x+dir[0]*ds*.5,y+dir[1]*ds*.5))break;
        x+=ds*dir[0];y+=ds*dir[1];
      }
    }
    return paths;
  };
}

// Counter-rotating trailing vortices of the isolated rectangular wing.
// Estimate circulation from section lift with a finite-span correction.
// Shed downstream of the trailing edge so the paths cannot pierce the wing.
function tipPaths(lines,{body,alpha,cl}){
  const {length,span}=body;
  const circulation=.5*cl/(1+2/span);
  const start=.5*Math.cos(alpha)+.055;
  for(const side of [-1,1])for(const offset of [-1,1]){
    const points=[];
    let y=-.5*Math.sin(alpha)+offset*.095,z=side*span/2;
    for(let x=start;x<1.78/length;x+=.024){
      points.push([-x*length,y*length,z*length,1,1]);
      let vy=0,vz=0;
      for(const tip of [-1,1]){
        const dz=z-tip*span/2,dy=y+Math.sin(alpha)*.5+(x-start)*circulation/(2*Math.PI*span);
        const r2=dz*dz+dy*dy;
        const omega=tip*circulation/(2*Math.PI*(r2+.003+.0015*x));
        vy+=omega*dz;vz-=omega*dy;
      }
      y+=vy*.024;z+=vz*.024;
    }
    lines.push({points,rake:'wing',bright:true,phase:.1*offset+.25*side});
  }
}
