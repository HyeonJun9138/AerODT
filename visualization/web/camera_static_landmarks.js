const median=values=>{
  const a=values.slice().sort((x,y)=>x-y),i=a.length>>1;
  return a.length%2?a[i]:(a[i-1]+a[i])*.5;
};
const planar=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);

export function crownBehindWall(world,height,eye,hidden){
  if(!hidden)return false;
  const dx=world[0]-eye[0],dz=world[2]-eye[2],range=Math.hypot(dx,dz);
  if(!range)return false;
  return [0,-.24,.24].every(f=>hidden([world[0]+f*height*dz/range,world[1]+.40*height,world[2]-f*height*dx/range]));
}

// Intersect horizontal bearings without treating the network's monocular
// depth as another independent measurement. Recover elevation along each ray.
function intersect(views){
  let xx=0,xz=0,zz=0,bx=0,bz=0;
  for(const {origin,nx,nz} of views){
    const d=nx*origin[0]+nz*origin[2];
    xx+=nx*nx;xz+=nx*nz;zz+=nz*nz;bx+=nx*d;bz+=nz*d;
  }
  const det=xx*zz-xz*xz;
  if(det/(views.length**2)<.0006)return null;
  const x=(bx*zz-bz*xz)/det,z=(bz*xx-bx*xz)/det,ys=[];
  for(const {origin,nx,nz,slope} of views){
    const along=(z-origin[2])*nx-(x-origin[0])*nz;
    if(along<=0)return null;
    ys.push(origin[1]+along*slope);
  }
  return [x,median(ys),z];
}

function residual(point,view){
  return Math.abs(view.nx*(point[0]-view.origin[0])+view.nz*(point[2]-view.origin[2]));
}

// Once acquired, a trunk or post has one position and one silhouette height.
// Only consistent bearings from translated camera centres can revise its first range.
export class StaticLandmarkEstimate{
  constructor(){
    this.initial=[];this.views=[];this.position=null;this.height=null;this.registration=null;
  }
  observe(measured,height,origin,time,published,clear){
    if(this.registration){
      const {world,last}=this.registration;
      const d=Math.hypot(...world.map((v,i)=>v-this.position[i]));
      const step=.8*Math.min(.12,Math.max(0,time-last));
      this.position=d<=step?world:this.position.map((v,i)=>v+(world[i]-v)*step/d);
      this.registration.last=time;
      return;
    }
    if(!this.position||!published&&clear){
      this.initial.push({measured,height});
      if(this.initial.length>7)this.initial.shift();
      this.position=measured.map((_,i)=>median(this.initial.map(s=>s.measured[i])));
      const heights=this.initial.map(s=>s.height).filter(h=>Number.isFinite(h)&&h>0);
      if(heights.length)this.height=median(heights);
    }
    if(!clear||!origin)return;
    const dx=measured[0]-origin[0],dz=measured[2]-origin[2],range=Math.hypot(dx,dz);
    if(range<1)return;
    const last=this.views.at(-1);
    if(last&&(time<=last.time||planar(origin,last.origin)<Math.max(.38,.015*range)))return;
    const view={origin,time,nx:dz/range,nz:-dx/range,slope:(measured[1]-origin[1])/range};
    this.views.push(view);
    if(this.views.length>26)this.views.shift();
    if(!published||this.views.length<8)return;
    const first=this.views[0];
    if(Math.abs(first.nx*(origin[0]-first.origin[0])+first.nz*(origin[2]-first.origin[2]))<Math.max(2,.15*range))return;
    const fit=intersect(this.views);
    if(!fit)return;
    const tolerance=.22+.008*range;
    const inliers=this.views.filter(v=>residual(fit,v)<=tolerance);
    if(inliers.length<Math.max(8,.8*this.views.length))return;
    // Independent, interleaved sets must also resolve the same stem.
    const a=intersect(inliers.filter((_,i)=>i%2===0)),b=intersect(inliers.filter((_,i)=>i%2!==0));
    if(!a||!b||Math.hypot(...a.map((v,i)=>v-b[i]))>tolerance*1.6)return;
    const world=intersect(inliers),displacement=planar(world,this.position);
    if(displacement<.45||displacement>1.2+.24*range||Math.abs(world[1]-this.position[1])>1+.04*range)return;
    const error=p=>inliers.reduce((sum,v)=>sum+residual(p,v)**2,0);
    if(error(world)>.45*error(this.position))return;
    this.registration={world,last:time};this.views.length=0;
  }
}
