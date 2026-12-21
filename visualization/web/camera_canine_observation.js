// A classified RGB crop supplies both the identity and the image template.
// Following exposures can update its measured ground position for a short time.
const rad=Math.PI/180, slots=[-.45,-.23,0,.23,.45];
function patch(image,size,cam,x,y,width,height){
  if(x-width/2<0||y-height/2<0||x+width/2>=size||y+height/2>=size)return null;
  const samples=[],ox=cam%2*size,oy=Math.floor(cam/2)*size;
  for(const v of slots)for(const u of slots){
    const i=4*((oy+Math.floor(y+v*height))*2*size+ox+Math.floor(x+u*width));
    samples.push(image[i],image[i+1],image[i+2]);
  }
  return samples;
}
const separation=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);

function match(seed,camera,pose,rgb,local){
  const lens=camera.lensGeometry(seed.cam,pose),size=camera.size,uv=lens.pixel(local);
  if(!uv)return null;
  const range=Math.hypot(...local),scale=seed.range/range;
  if(scale<.55||scale>1.8)return null;
  const width=seed.width*scale,height=seed.height*scale,dt=pose.time_s-seed.last;
  const radius=Math.min(15,Math.max(3,Math.ceil(size*(.25+2.2*dt)/(3.42*range))));
  const scores=[];
  for(let dy=-radius;dy<=radius;dy+=2)for(let dx=-radius;dx<=radius;dx+=2){
    const x=uv[0]+dx+.5,y=uv[1]+dy+.5,p=patch(rgb,size,seed.cam,x,y,width,height);
    if(!p)continue;
    const error=p.reduce((sum,value,i)=>sum+Math.abs(value-seed.pixels[i]),0)/p.length;
    scores.push({x,y,error});
  }
  scores.sort((a,b)=>a.error-b.error);
  const best=scores[0];
  if(!best||best.error>20)return null;
  if(scores.some(s=>s.error<best.error+3.5&&Math.hypot(s.x-best.x,s.y-best.y)>.48*Math.max(width,height)))return null;
  const ray=lens.directionAt(best.x,best.y);
  if(!ray||ray[1]>-.16)return null;
  const distance=-(pose.height_m+lens.origin[1]-.32)/ray[1];
  const centre=ray.map((v,k)=>lens.origin[k]+v*distance);
  if(separation(centre,local)>.38+2.8*dt)return null;
  return {p:centre,cam:seed.cam,label:14,reliable:true,instance:false,q:1-best.error/75,
    range:distance,groundContact:true,positionKind:'canine_patch',surfaceIds:[],
    measurement:{kind:'silhouette',center:centre,dimensions:{length:0,width:0,height:.64}}};
}
export class CameraCanineHistory {
  constructor(){this.seeds=[];}
  observe(camera,pose,rgb,objects){
    const time=pose.time_s;
    this.seeds=this.seeds.filter(s=>time>s.last&&time-s.stamp<=1.35);
    if(!rgb)return;
    const h=pose.heading_deg*rad,c=Math.cos(h),s=Math.sin(h);
    const world=p=>[pose.east_m+c*p[0]-s*p[2],p[1]+pose.height_m,-pose.north_m+s*p[0]+c*p[2]];
    const direct=objects.filter(o=>o.label===14&&o.reliable&&o.groundContact);
    for(const dog of direct){
      const crops=(dog.detectorCrops??[]).filter(crop=>crop.cam<4&&crop.box&&
        (crop.detector==='canine_zoom'||dog.cameras?.size>=2||crop.q>=.80)).sort((a,b)=>b.q-a.q);
      const crop=crops[0],p=dog.measurement?.center??dog.p;
      if(!crop)continue;
      const [l,t,r,b]=crop.box,w=r-l,height=b-t;
      if(Math.min(w,height)<5||Math.max(w,height)>camera.size*.25)continue;
      const pixels=patch(rgb,camera.size,crop.cam,(l+r)/2,(t+b)/2,w,height);
      if(!pixels||Math.max(...pixels)-Math.min(...pixels)<45)continue;
      const position=world(p);
      this.seeds=this.seeds.filter(v=>separation(v.position,position)>.95);
      this.seeds.push({stamp:time,last:time,position,cam:crop.cam,width:w,height,range:Math.hypot(...p),pixels});
    }
    for(const seed of this.seeds){
      if(seed.last===time)continue;
      const [x,y,z]=seed.position,dx=x-pose.east_m,dz=z+pose.north_m;
      const local=[c*dx+s*dz,y-pose.height_m,-s*dx+c*dz];
      if(direct.some(o=>separation(o.p,local)<1.0))continue;
      const observation=match(seed,camera,pose,rgb,local);
      if(observation){seed.position=world(observation.p);seed.last=time;objects.push(observation);}
    }
  }
}
