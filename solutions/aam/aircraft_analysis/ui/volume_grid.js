import {diskPose} from './section_geometry.js';
import {solveDrives} from './powered_wake.js';

// Body axes throughout (+X nose, +Y up, +Z starboard). Store xy planes
// side by side in a renderable WebGL2 atlas, never interpolate across tiles.
// Physical units are fine-cell widths throughout. Keep the entire swept
// rotor volume, the pressure taps and the immersed surface in a uniform
// block. The mesh is fixed to the airframe, so tilting never resets a wake.
export function volumeBounds(meshes,geometry,diameter){
  const lo=[0,0,0],hi=[0,0,0],span=geometry.extent_m;
  function include(j,q,r=0){
    lo[j]=Math.min(lo[j],q-r);
    hi[j]=Math.max(hi[j],q+r);
  }
  for(const {pos} of meshes)for(let i=0;i<pos.length;i++)include(i%3,pos[i]);
  for(const m of geometry.motors){
    const radius=diameter*.5/span;
    if(m.tilt&&!m.pusher){
      // Sweep about the hinge, including shaft offsets at intermediate angles.
      const arc=Math.hypot(Math.abs(m.shaft_x_m??0)/span+radius,(m.disk_up_m??0)/span);
      include(0,m.x/span,arc);include(1,m.z/span,arc);
    }else{
      const p=diskPose(m,0);
      include(0,p.x/span,radius*p.c);include(1,p.y/span,radius*p.s);
    }
    include(2,m.y/span,radius);
  }
  // Keep a diameter of aft wake and a radius of downwash at full
  // resolution. Limit the extra band on compact, large-disk vehicles.
  if(geometry.motors.length){
    const wake=Math.min(.25,diameter/span);
    lo[0]-=wake;lo[1]-=.5*wake;
  }
  return {lo,hi};
}

// Beyond the block, distance from its face is s + a*s^2. Retain at
// least the original inlet, outlet and lateral extent, including halo.
const stretch=.18;
export function physicalCell(g,i,j){
  if(!g.minus)return i;
  const d=i-Math.max(g.lo[j],Math.min(i,g.hi[j]));
  return i+d*Math.max(-g.minus[j]*d,g.plus[j]*d);
}

export function volumeGrid(n=72,bounds){
  const nx=n*2,ny=n,nz=Math.ceil(n*1.5/8)*8,cols=nz/8;
  const origin=[Math.round(n*1.21),ny/2,nz/2];
  if(!bounds)return {n,nx,ny,nz,cols,width:nx*cols,height:ny*8,origin};
  const lo=[],hi=[],minus=[],plus=[];
  // Match the outermost cell centres even after integer layer rounding
  // and z-tile alignment. Only expand if the aircraft needs more clearance.
  const coefficient=(width,count)=>Math.max(0,width-count)/(count-.5)**2;
  function layers(width){
    const s=Math.max(0,width-.5);
    return Math.max(3,Math.ceil(.5+2*s/(1+Math.sqrt(1+4*stretch*s))));
  }
  const dims=[nx,ny,nz].map((size,j)=>{
    const start=Math.floor(bounds.lo[j]*n)-4,end=Math.ceil(bounds.hi[j]*n)+4;
    const before=layers(origin[j]+start),after=layers(size-origin[j]-end);
    const total=before+end-start+after;
    const pad=j===2?(8-total%8)%8:0;
    const left=before+Math.floor(pad/2),right=after+Math.ceil(pad/2);
    minus.push(coefficient(origin[j]+start,left));
    plus.push(coefficient(size-origin[j]-end,right));
    origin[j]=left-start;
    lo.push(origin[j]+start-.5);hi.push(origin[j]+end-.5);
    return total+pad;
  });
  return {n,nx:dims[0],ny:dims[1],nz:dims[2],cols:dims[2]/8,
    width:dims[0]*dims[2]/8,height:dims[1]*8,origin,minus,plus,lo,hi,bounds};
}
export function cellIndex(g,x,y,z){
  return x+(z%g.cols)*g.nx+g.width*(y+Math.floor(z/g.cols)*g.ny);
}

// Rasterise actual exterior triangles in the worker. Sub-cell spacing on
// both edges preserves wings thinner than one cell and non-indexed seams.
export function voxelHull(g,meshes,wing){
  const {n,nx,ny,nz,origin:[ox,oy,oz]}=g;
  const mask=new Uint8Array(nx*ny*nz);
  for(const {pos,idx,role} of meshes){
    const part=role==='tail'?3:role==='wing'?2:role==='boom'?4:1;
    for(let i=0;i+2<(idx?.length??pos.length/3);i+=3){
      const a=3*(idx?idx[i]:i),b=3*(idx?idx[i+1]:i+1),c=3*(idx?idx[i+2]:i+2);
      const x=pos[a]*n+ox,y=pos[a+1]*n+oy,z=pos[a+2]*n+oz;
      const u=(pos[b]-pos[a])*n,v=(pos[b+1]-pos[a+1])*n,w=(pos[b+2]-pos[a+2])*n;
      const r=(pos[c]-pos[a])*n,s=(pos[c+1]-pos[a+1])*n,t=(pos[c+2]-pos[a+2])*n;
      const steps=Math.max(1,Math.ceil(2*Math.sqrt(Math.max(u*u+v*v+w*w,r*r+s*s+t*t,
        (r-u)**2+(s-v)**2+(t-w)**2))));
      for(let j=0;j<=steps;j++)for(let k=0;k<=steps-j;k++){
        const X=Math.floor(x+(j*u+k*r)/steps),Y=Math.floor(y+(j*v+k*s)/steps),Z=Math.floor(z+(j*w+k*t)/steps);
        if(X<1||Y<1||Z<1||X>=nx-1||Y>=ny-1||Z>=nz-1)continue;
        const code=role!=='joined'?part:!wing||(Y+.5-oy)/n>wing.y+Math.abs(Z+.5-oz)/n*wing.dihedral+wing.chord*.36?3:2;
        mask[cellIndex(g,X,Y,Z)]=code;
      }
    }
  }
  // Mark exterior by six-connected fill. Isolated cavities must not
  // contribute pressure taps, Q or spurious internal recirculation.
  const queue=new Uint32Array(mask.length);
  let first=0,last=0;
  function visit(x,y,z){
    const i=cellIndex(g,x,y,z);
    if(mask[i])return;
    mask[i]=255;queue[last++]=(z*ny+y)*nx+x;
  }
  visit(0,0,0);
  while(first<last){
    const p=queue[first++],x=p%nx,y=Math.floor(p/nx)%ny,z=Math.floor(p/(nx*ny));
    if(x>0)visit(x-1,y,z);
    if(x+1<nx)visit(x+1,y,z);
    if(y>0)visit(x,y-1,z);
    if(y+1<ny)visit(x,y+1,z);
    if(z>0)visit(x,y,z-1);
    if(z+1<nz)visit(x,y,z+1);
  }
  for(let i=0;i<mask.length;i++)mask[i]=mask[i]===255?0:mask[i]||1;
  const probes=[[],[]];
  for(let z=1;z<nz-1;z++)for(let x=1;x<nx-1;x++)for(let y=1;y<ny-1;y++){
    const id=mask[cellIndex(g,x,y,z)];
    if(id!==2&&id!==3||mask[cellIndex(g,x,y-1,z)])continue;
    let hi=y+1;
    while(hi<ny-1&&mask[cellIndex(g,x,hi,z)])hi++;
    if(hi-y<=.073*n&&mask[cellIndex(g,x,hi-1,z)]===id)probes[id-2].push([x,y-1,hi,z]);
    y=hi;
  }
  return {mask,probes};
}

export function volumeInputs(g,stats,result,field,design){
  const span=stats.geometry.extent_m,h=span/g.n,rho=stats.rho;
  const setup=field?.setup,alpha=result.alpha??0;
  const speed=setup?.speed??stats.tunnel.speed,air=result.inlet;
  const wind=[-speed*(air?.u??Math.cos(alpha)),speed*(air?.v??Math.sin(alpha)),speed*(air?.w??0)];
  // Do not superpose the steady analytic wake. Start from the isolated
  // disk loads. Neighbouring drives interact through the evolving grid.
  const disks=setup?.interact?solveDrives({...setup,interact:false,ground:false}).disks:field?.disks??[];
  const drives=disks.map(m=>({
    position:[-m.x,m.y,m.z],axis:[-m.sin,-m.cos,0],radius:m.radius,spin:m.spin,front:m.front,
    pressure:m.pressure,vi:m.vi,axial:m.axial??0,edge:m.edge??0
  }));
  if(!field&&design)for(const m of stats.geometry.motors){
    const p=diskPose(m,result.tilt);
    drives.push({position:[p.x/span,p.y/span,p.z/span],axis:[-p.s,-p.c,0],radius:design.diameter_m/(2*span),
      spin:m.spin||1,front:m.x>0&&!m.pusher,pressure:0,vi:0,axial:0,edge:0});
  }
  const jet=Math.max(0,...drives.map(d=>2*d.vi));
  const bound=Math.max(speed+jet,Math.sqrt(Math.max(0,...drives.map(d=>d.pressure/rho))),1);
  return {wind,drives,span,h,rho,alpha,parked:!field,shaftFactor:(setup?.figure??.82)/.82,feedback:!!setup?.interact,active:speed>.04||jet>0,
    dt:.78*h/bound,limit:1.9*bound,floor:setup?.ground?setup.floor:2};
}

// `alone` is the thrust the same rear disks have in free air, away from
// the other rotors, the airframe and the floor. It is known only while
// the grid trims the disk loads. Tap rows also carry a running mean.
export function volumeReadings({drives,span,parked,feedback},pixels){
  let count=0,total=0,flow=0,alone=0;
  drives.forEach((d,i)=>{
    if(parked||d.front)return;
    const area=Math.PI*(d.radius*span)**2;
    count++;total+=pixels[i*4]*area;flow+=pixels[i*4+1];alone+=d.pressure*area;
  });
  const k=4*drives.length;
  const tap=i=>pixels[i+1]?{now:pixels[i],mean:pixels[i+3]>0?pixels[i+2]/pixels[i+3]:pixels[i]}:null;
  const wing=tap(k),tail=tap(k+4);
  return {through:count?flow/count:null,thrust:count?total:null,alone:count&&feedback&&alone>0?alone:null,
    wing:wing?wing.now:null,tail:tail?tail.now:null,wingMean:wing?wing.mean:null,tailMean:tail?tail.mean:null};
}
