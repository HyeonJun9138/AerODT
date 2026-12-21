// Unsteady, dimensionless section experiment. D2Q9 BGK, unit lattice
// spacing, bounce-back on the sampled contour. This deliberately runs
// at low model Reynolds number. It does not replace the flight polar.
const width=240,height=112,N=width*height;
const dx=[0,1,0,-1,0,1,-1,-1,1],dy=[0,0,1,0,-1,1,1,-1,-1];
const weights=[4/9,1/9,1/9,1/9,1/9,1/36,1/36,1/36,1/36];
const opposite=[0,3,4,1,2,7,8,5,6];
// Fixed lattice viscosity. The model Reynolds number depends on grid scale and inlet.
const viscosity=.014;

export function containsPoint(loop,x,y){
  let inside=false;
  for(let i=1;i<loop.length;i++){
    const [a,b]=loop[i-1],[c,d]=loop[i];
    if((b>y)!==(d>y)&&x<a+(c-a)*(y-b)/(d-b))inside=!inside;
  }
  return inside;
}

export function wakeGrid(loop,speed){
  const xs=loop.map(p=>p[0]),ys=loop.map(p=>p[1]);
  const left=Math.min(...xs),right=Math.max(...xs),low=Math.min(...ys),high=Math.max(...ys);
  const cell=Math.max((right-left)/56,(high-low)/20);
  if(!(cell>0&&Number.isFinite(cell)&&speed>0))throw Error('Invalid wake section');
  const inlet=.05+.035*Math.min(1,speed/60);
  return {width,height,cell,inlet,x0:(left+right)/2-67*cell,y0:(low+high)/2-height*cell/2,
    re:Math.round(inlet*(right-left)/cell/viscosity)};
}

export function sectionWake(loop,speed){
  const grid=wakeGrid(loop,speed);
  const omega=1/(.5+3*viscosity);
  let inlet=grid.inlet;
  const solid=new Uint8Array(N),u=new Float32Array(N),v=new Float32Array(N);
  let a=new Float32Array(9*N),b=new Float32Array(9*N),steps=0;
  // Precompute pull streaming links, including mid-link wall reflection.
  const links=new Int32Array(N*9);
  // The wind-aligned grid always fits the body in 56 x 20 cells about
  // (67, height/2). Only links crossing this band can change on a tilt.
  function link(n,i,j){
    for(let k=0;k<9;k++){
      const from=(j-dy[k]+height)%height*width+i-dx[k];
      links[9*n+k]=solid[from]?9*n+opposite[k]:9*from+k;
    }
  }
  function retarget(contour,wind){
    Object.assign(grid,wakeGrid(contour,wind));
    inlet=grid.inlet;
    const {x0,y0,cell}=grid;
    let changed=false;
    for(let j=height/2-10;j<height/2+10;j++)for(let i=39;i<95;i++){
      const n=j*width+i;
      const wall=Number(containsPoint(contour,x0+(i+.5)*cell,y0+(j+.5)*cell));
      if(wall===solid[n])continue;
      solid[n]=wall;changed=true;
      // No velocity inside a wall. Uncovered cells start at rest at the
      // no-slip boundary. Keep all other populations, including the wake.
      u[n]=v[n]=0;
      if(!wall)for(let k=0;k<9;k++)a[9*n+k]=weights[k];
    }
    if(changed)for(let j=height/2-11;j<=height/2+10;j++){
      for(let i=38;i<=95;i++)link(j*width+i,i,j);
    }
  }
  retarget(loop,speed);
  function equilibrium(k,ux,uy){
    const p=dx[k]*ux+dy[k]*uy;
    return weights[k]*(1+3*p+4.5*p*p-1.5*(ux*ux+uy*uy));
  }
  for(let n=0;n<N;n++){
    const i=n%width,j=Math.floor(n/width);
    // A short transverse perturbation in the initial condition only,
    // so a symmetric bluff body can shed without persistent forcing.
    const kick=.24*inlet*Math.exp(-(((i-91)/16)**2+((j-height/2)/10)**2));
    link(n,i,j);
    for(let k=0;k<9;k++)a[9*n+k]=equilibrium(k,inlet,kick);
  }
  function step(){
    for(let j=0;j<height;j++){
      const first=j*width,end=first+width-1;
      for(let n=first+1;n<end;n++){
        if(solid[n])continue;
        const p=n*9;
        const f0=a[p],f1=a[links[p+1]],f2=a[links[p+2]],f3=a[links[p+3]],f4=a[links[p+4]];
        const f5=a[links[p+5]],f6=a[links[p+6]],f7=a[links[p+7]],f8=a[links[p+8]];
        const rho=f0+f1+f2+f3+f4+f5+f6+f7+f8;
        if(!(rho>.5&&rho<1.5))throw Error('Wake outside stability envelope');
        const x=(f1+f5+f8-f3-f6-f7)/rho,y=(f2+f5+f6-f4-f7-f8)/rho;
        u[n]=x;v[n]=y;
        const t=1-1.5*(x*x+y*y),q=omega*rho/9,r=1-omega;
        const xx=t+4.5*x*x,yy=t+4.5*y*y,plus=x+y,minus=x-y;
        const pp=t+4.5*plus*plus,mm=t+4.5*minus*minus;
        b[p]=r*f0+4*q*t;
        b[p+1]=r*f1+q*(xx+3*x);b[p+3]=r*f3+q*(xx-3*x);
        b[p+2]=r*f2+q*(yy+3*y);b[p+4]=r*f4+q*(yy-3*y);
        b[p+5]=r*f5+.25*q*(pp+3*plus);b[p+7]=r*f7+.25*q*(pp-3*plus);
        b[p+6]=r*f6+.25*q*(mm-3*minus);b[p+8]=r*f8+.25*q*(mm+3*minus);
      }
      // Uniform reservoir, periodic lateral boundaries, zero-gradient exit.
      for(let k=0;k<9;k++){
        b[first*9+k]=equilibrium(k,inlet,0);
        b[end*9+k]=b[(end-1)*9+k];
      }
      u[first]=inlet;u[end]=u[end-1];v[end]=v[end-1];
    }
    const swap=a;a=b;b=swap;steps++;
  }
  function sample(bytes){
    for(let n=width+1;n<N-width-1;n++){
      const curl=.5*(v[n+1]-v[n-1]+u[n-width]-u[n+width]);
      bytes[4*n]=128+555*curl/inlet;
      bytes[4*n+1]=128+54*u[n]/inlet;
      bytes[4*n+2]=128+54*v[n]/inlet;
      bytes[4*n+3]=solid[n]?0:255;
    }
    return steps;
  }
  return {grid,solid,u,v,step,sample,retarget};
}
