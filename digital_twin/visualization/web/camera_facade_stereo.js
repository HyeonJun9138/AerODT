// Static facade depth from the parallax of two real camera exposures.
// Positions use the same east/up/south navigation frame as the accumulated material map.
import {opticalRay,levelPoint} from './fisheye_spatial.js';
import {frameAt,toWorld} from './drone_observed_map.js';

const rad=Math.PI/180, gridStep=4;
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const minus=(a,b)=>a.map((x,i)=>x-b[i]);
const patch=[[0,0],[-3,-3],[0,-3],[3,-3],[-3,0],[3,0],[-3,3],[0,3],[3,3],[-5,1],[5,-1],[1,5],[-1,-5]];
const rangeCode=Float32Array.from({length:256},(_,i)=>Math.expm1(i/255*Math.log(129)));

function baselineDistance(first,second){
  const dt=second.time_s-first.time_s;
  if(!(dt>0&&dt<=4))return 0;
  const distance=Math.hypot(second.east_m-first.east_m,second.north_m-first.north_m,second.height_m-first.height_m);
  return distance>=1&&distance<=14?distance:0;
}

export function stereoBaseline(first,second){
  return first?.navigation_source==='gnss_imu_compass'&&second?.navigation_source===first.navigation_source?
    baselineDistance(first,second):0;
}

function mountsAt(rig,pose){
  const frame=frameAt(pose);
  function axis(v){
    const [x,y,z]=levelPoint(v,pose);
    return [frame.c*x-frame.s*z,y,frame.s*x+frame.c*z];
  }
  return rig.mounts.map(m=>({origin:toWorld(levelPoint(m.offset_frd_m,pose),frame),axis:axis(m.direction_frd),
    up:axis(m.image_up_frd),right:axis(cross(m.direction_frd,m.image_up_frd))}));
}

export function stereoLuminance(rgba){
  const luma=new Uint8Array(rgba.length/4);
  for(let i=0,k=0;i<luma.length;i++,k+=4)luma[i]=(54*rgba[k]+183*rgba[k+1]+19*rgba[k+2])>>8;
  return luma;
}

export class StereoExposureReader {
  constructor(){
    this.canvas=document.createElement('canvas');
    this.context=this.canvas.getContext('2d',{willReadFrequently:true,alpha:false});
  }
  read(image,pose,size){
    const side=2*size;
    if(this.canvas.width!==side||this.canvas.height!==side)this.canvas.width=this.canvas.height=side;
    this.context.imageSmoothingQuality='high';
    if(image.height>=1.5*image.width){
      this.context.drawImage(image,0,0,image.width,image.width,0,0,side,side);
    }else this.context.drawImage(image,0,0,side,side);
    return {pose,luma:stereoLuminance(this.context.getImageData(0,0,side,side).data)};
  }
}

function interpolate(image,width,x,y){
  const ix=Math.floor(x),iy=Math.floor(y),dx=x-ix,dy=y-iy,i=iy*width+ix;
  return (1-dy)*(image[i]+dx*(image[i+1]-image[i]))+
    dy*(image[i+width]+dx*(image[i+width+1]-image[i+width]));
}

// Camera translation expressed in the older lens, followed by a current ray direction in that lens.
function project(base,direction,inverseDepth,size,halfAngle){
  const x=direction[0]+base[0]*inverseDepth,y=direction[1]+base[1]*inverseDepth,z=direction[2]+base[2]*inverseDepth;
  const norm=Math.hypot(x,y),theta=Math.atan2(norm,z);
  if(theta>halfAngle*.965)return null;
  const scale=(size*.5/halfAngle)*(norm>1e-8?theta/norm:1/Math.max(z,.001));
  return [(size-1)*.5+scale*x,(size-1)*.5-scale*y];
}

function measure(lens,prior,cam,x,y,size,halfAngle,src,reference,lo,hi,labels){
  const width=2*size,ox=cam%2*size,oy=Math.floor(cam/2)*size;
  const rays=[],values=[];
  let sum=0,sum2=0;
  for(const [dx,dy] of patch){
    const rx=(2*(x+dx+.5)/size-1),ry=1-2*(y+dy+.5)/size,r=Math.hypot(rx,ry);
    if(r>.955)return null;
    const theta=r*halfAngle,s=r?Math.sin(theta)/r:0,c=Math.cos(theta);
    rays.push(lens.axis.map((a,i)=>a*c+s*(rx*lens.right[i]+ry*lens.up[i])));
    const value=src[(oy+y+dy)*width+ox+x+dx];values.push(value);sum+=value;sum2+=value*value;
  }
  const count=patch.length,variance=sum2/count-(sum/count)**2;
  if(variance<55)return null;
  const dir=rays[0];
  let camera=-1,bestAlignment=.12;
  for(let i=0;i<prior.length;i++){
    const alignment=dot(dir,prior[i].axis);
    if(alignment>bestAlignment){camera=i;bestAlignment=alignment;}
  }
  if(camera<0)return null;
  const other=prior[camera],shift=minus(lens.origin,other.origin),perpendicular=Math.hypot(...cross(shift,dir));
  if(perpendicular<.85)return null;
  const axes=v=>[dot(v,other.right),dot(v,other.up),dot(v,other.axis)];
  const base=axes(shift),directions=rays.map(axes),far=1/hi,near=1/lo;
  const focal=size/(2*halfAngle);
  const steps=Math.min(82,Math.max(14,Math.ceil((near-far)*focal*perpendicular/.7)));
  const step=(near-far)/steps;
  const left=camera%2*size,top=Math.floor(camera/2)*size;
  const cost=(inv,precise)=>{
    const uv=project(base,directions[0],inv,size,halfAngle);
    if(!uv||uv[0]<11||uv[1]<11||uv[0]>size-12||uv[1]>size-12)return Infinity;
    const du=project(base,directions[5],inv,size,halfAngle),dv=project(base,directions[7],inv,size,halfAngle);
    if(!du||!dv)return Infinity;
    let err=0,bias=0;
    for(let k=0;k<count;k++){
      const loc=precise?project(base,directions[k],inv,size,halfAngle):null;
      if(precise&&!loc)return Infinity;
      const [dx,dy]=patch[k];
      const px=loc?loc[0]:uv[0]+((du[0]-uv[0])*dx+(dv[0]-uv[0])*dy)/3;
      const py=loc?loc[1]:uv[1]+((du[1]-uv[1])*dx+(dv[1]-uv[1])*dy)/3;
      if(px<0||py<0||px>=size-1||py>=size-1)return Infinity;
      const dif=values[k]-interpolate(reference,width,left+px,top+py);
      err+=dif*dif;bias+=dif;
    }
    return Math.sqrt(Math.max(0,err/count-.65*(bias/count)**2));
  };
  const scores=new Float32Array(steps+1);
  let best=Infinity,id=-1;
  for(let i=0;i<=steps;i++){
    const inv=far+i*step;
    const value=cost(inv,false);scores[i]=value;
    if(value<best){best=value;id=i;}
  }
  if(id<1||id>=steps||best>13)return null;
  const inv=far+id*step,depth=1/inv;
  if(perpendicular/depth<.048)return null;
  let alternative=Infinity;
  for(let i=0;i<=steps;i++)if(Math.abs(i-id)*step>Math.max(2.4*step,.13*inv))alternative=Math.min(alternative,scores[i]);
  if(alternative<best*1.40+2)return null;
  const curvature=scores[id-1]+scores[id+1]-2*best;
  if(!(curvature>.18))return null;
  const fit=inv+step*Math.max(-.5,Math.min(.5,.5*(scores[id-1]-scores[id+1])/curvature));
  const refined=cost(fit,true);
  if(refined>Math.min(14,.58*Math.sqrt(variance))||1/fit>45)return null;
  if(labels){
    const uv=project(base,directions[0],fit,size,halfAngle);
    if(!uv||labels[(top+Math.round(uv[1]))*width+left+Math.round(uv[0])]!==5)return null;
  }
  return 1/fit;
}

// Keep a few camera exposures far enough apart for parallax during a turn.
// A stationary camera or a pure rotation supplies no metric depth.
export class FacadeRangeHistory {
  constructor(){this.frames=[];}
  observe(rig,size,rgba,packed,pose){
    const source=pose.navigation_source;
    if(!['gnss_imu_compass','calibrated_simulation_pose'].includes(source)||!Number.isFinite(pose.time_s)){
      this.frames=[];this.lastPose=null;this.matcher=null;return null;
    }
    const last=this.lastPose;
    if(last?.time_s===pose.time_s&&['navigation_source','east_m','north_m','height_m','heading_deg','pitch_deg','roll_deg']
        .every(key=>pose[key]===last[key]))return this.matcher;
    if(last&&(pose.time_s<=last.time_s||source!==last.navigation_source))this.frames=[];
    this.lastPose={...pose};this.matcher=null;
    this.frames=this.frames.filter(f=>pose.time_s-f.pose.time_s<=4);
    let prior,best=Infinity;
    for(const frame of this.frames){
      const distance=baselineDistance(frame.pose,pose),cost=Math.abs(distance-2.5);
      if(distance&&cost<best){prior=frame;best=cost;}
    }
    const save=!this.frames.length||pose.time_s-this.frames.at(-1).pose.time_s>=.45;
    if(!prior&&!save)return null;
    const luma=stereoLuminance(rgba);
    if(save){
      const labels=new Uint8Array(luma.length);
      for(let i=0;i<labels.length;i++)labels[i]=packed[4*i];
      this.frames.push({pose:{...pose},luma,labels});
    }
    if(!prior)return null;
    const mounts=mountsAt(rig,pose),previous=mountsAt(rig,prior.pose),half=rig.hfov_deg*rad/2;
    this.matcher=(cam,x,y)=>measure(mounts[cam],previous,cam,x,y,size,half,luma,prior.luma,2.2,36,prior.labels);
    return this.matcher;
  }
}

function join(left,right,Type){
  const result=new Type(left.length+right.length);result.set(left);result.set(right,left.length);return result;
}

// Delaunay faces join measured corners across small textureless patches such as a window pane.
// Every face stays within a single building silhouette at all sampled interior pixels.
function triangulateFacade(samples,start,cam,size,packed,positions){
  const points=samples.slice(start).map(([,x,y])=>[x,y]),count=points.length;
  if(count<3)return [];
  points.push([-4*size,-3*size],[5*size,-3*size],[.5*size,5*size]);
  function circle(i,j,k){
    const [x,y]=points[i],bx=points[j][0]-x,by=points[j][1]-y,cx=points[k][0]-x,cy=points[k][1]-y;
    const det=2*(bx*cy-by*cx);
    if(!det)return null;
    const b=bx*bx+by*by,c=cx*cx+cy*cy,dx=(b*cy-c*by)/det,dy=(c*bx-b*cx)/det;
    return {i,j,k,x:x+dx,y:y+dy,r2:dx*dx+dy*dy};
  }
  let faces=[circle(count,count+1,count+2)];
  for(let k=0;k<count;k++){
    const [x,y]=points[k],keep=[],rim=new Map();
    for(const f of faces){
      if((f.x-x)**2+(f.y-y)**2>f.r2+.0001){keep.push(f);continue;}
      for(const [a,b] of [[f.i,f.j],[f.j,f.k],[f.k,f.i]]){
        const key=Math.min(a,b)*(count+3)+Math.max(a,b);
        if(rim.has(key))rim.delete(key);else rim.set(key,[a,b]);
      }
    }
    for(const [a,b] of rim.values()){const f=circle(a,b,k);if(f)keep.push(f);}
    faces=keep;
  }
  const result=[],width=2*size,ox=cam%2*size,oy=Math.floor(cam/2)*size;
  for(const {i,j,k} of faces){
    if(i>=count||j>=count||k>=count)continue;
    const ids=[i,j,k].map(v=>v+start),ds=ids.map(v=>samples[v][3]);
    if(Math.max(...ds)-Math.min(...ds)>Math.max(.55,.15*Math.min(...ds)))continue;
    let longest=0,metres=0;
    for(const [a,b] of [[i,j],[j,k],[k,i]]){
      longest=Math.max(longest,Math.hypot(points[a][0]-points[b][0],points[a][1]-points[b][1]));
      const pa=3*(a+start),pb=3*(b+start);
      metres=Math.max(metres,Math.hypot(positions[pa]-positions[pb],positions[pa+1]-positions[pb+1],positions[pa+2]-positions[pb+2]));
    }
    if(longest>22||metres>4.5)continue;
    const slices=Math.max(2,Math.ceil(longest/3)),[a,b,c]=[points[i],points[j],points[k]];
    let inside=true;
    for(let u=0;u<=slices&&inside;u++)for(let v=0;v<=slices-u;v++){
      const x=Math.round(a[0]+((b[0]-a[0])*u+(c[0]-a[0])*v)/slices);
      const y=Math.round(a[1]+((b[1]-a[1])*u+(c[1]-a[1])*v)/slices);
      const q=4*((oy+y)*width+ox+x);
      if(packed[q]!==5||packed[q+2]<.70*255){inside=false;break;}
    }
    if(inside)result.push(...ids);
  }
  return result;
}

export function addFacadeStereo(photo,rig,size,packed,intervals,current,prior){
  if(!stereoBaseline(prior?.pose,current.pose)||!intervals||size<48)return photo;
  const mounts=mountsAt(rig,current.pose),previous=mountsAt(rig,prior.pose),half=rig.hfov_deg*rad/2;
  const positions=[],uv=[],indices=[],samples=[],base=photo.positions.length/3;
  for(let cam=0;cam<mounts.length;cam++){
    const first=samples.length;
    const ox=cam%2*size,oy=Math.floor(cam/2)*size,m=rig.mounts[cam];
    const at=(x,y)=>4*((oy+y)*2*size+ox+x);
    for(let y=gridStep;y<size-gridStep;y+=gridStep)for(let x=gridStep;x<size-gridStep;x+=gridStep){
      const k=at(x,y);
      if(packed[k]!==5||packed[k+2]<.82*255)continue;
      const ray=opticalRay(m,rig.hfov_deg,(x+.5)/size,(y+.5)/size);
      if(!ray||rig.mounts.some((other,i)=>i!==cam&&dot(ray,other.direction_frd)>dot(ray,m.direction_frd)+.10))continue;
      const lo=Math.max(2.2,rangeCode[intervals[k]]*.85),hi=Math.min(54,rangeCode[intervals[k+1]]*1.15);
      if(hi<=lo+1)continue;
      const depth=measure(mounts[cam],previous,cam,x,y,size,half,current.luma,prior.luma,lo,hi);
      if(!depth)continue;
      samples.push([cam,x,y,depth]);
      positions.push(...levelPoint(m.offset_frd_m.map((a,i)=>a+depth*ray[i]),current.pose));
      uv.push((ox+x+.5)/(2*size),(oy+y+.5)/(2*size));
    }
    indices.push(...triangulateFacade(samples,first,cam,size,packed,positions));
  }
  const triangles=indices.length/3,originalCount=photo.indices.length;
  return {...photo,positions:join(photo.positions,positions,Float32Array),uv:join(photo.uv,uv,Float32Array),
    support:join(photo.support,new Float32Array(samples.length).fill(1),Float32Array),
    indices:join(photo.indices,indices.map(i=>base+i),Uint32Array),materialLabels:join(photo.materialLabels,new Uint8Array(triangles).fill(5),Uint8Array),
    matchedTriangles:photo.matchedTriangles+triangles,facadeStereo:{vertices:samples.length,triangles,originalCount,priorTime:prior.pose.time_s}};
}

