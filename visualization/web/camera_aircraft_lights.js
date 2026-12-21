import {opticalRay,levelPoint} from './fisheye_spatial.js';
import {lampRadius,upperHeight,lowerHeight} from './civil_aircraft_lights.js';

const rad=Math.PI/180;
function colour(r,g,b){
  if(r>142&&r>g+82&&b>g+44&&r>1.16*b&&b>.34*r)return 1;
  if(b>143&&b>g+83&&b>1.26*r&&r>g+32)return 2;
  if(g>143&&b>125&&Math.min(g,b)>r+82&&Math.abs(g-b)<60)return 3;
  if(g>146&&g>r+43&&r>b+49&&g>b+105)return 4;
  if(r>156&&r>g+44&&g>b+60&&g>.39*r)return 5;
  return 0;
}

function regions(rgb,side,cam,mask,stack){
  const width=2*side,left=cam%2*side,top=Math.floor(cam/2)*side;
  for(let y=0;y<side;y++){
    let p=4*((top+y)*width+left);
    for(let x=0;x<side;x++,p+=4)mask[y*side+x]=colour(rgb[p],rgb[p+1],rgb[p+2]);
  }
  const found=[];
  for(let i=0;i<mask.length;i++){
    const kind=mask[i];if(!kind)continue;
    let n=1,read=0,sx=0,sy=0,x0=side,y0=side,x1=0,y1=0;
    mask[i]=0;stack[0]=i;
    while(read<n){
      const at=stack[read++],x=at%side,y=Math.floor(at/side);
      sx+=x;sy+=y;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
      for(let yy=Math.max(0,y-1);yy<=Math.min(side-1,y+1);yy++){
        for(let xx=Math.max(0,x-1);xx<=Math.min(side-1,x+1);xx++){
          const j=yy*side+xx;if(mask[j]===kind){mask[j]=0;stack[n++]=j;}
        }
      }
    }
    const w=x1-x0+1,h=y1-y0+1;
    if(n<4||Math.max(w,h)>side*.07||Math.min(w,h)<2||Math.max(w,h)>2.6*Math.min(w,h)||n/(w*h)<.38)continue;
    found.push({kind,u:(sx/n+.5)/side,v:(sy/n+.5)/side,size:Math.sqrt(n/Math.PI),count:n});
  }
  return found;
}

// Known physical lamp separation gives the metric depth. Both centres must agree with a vertical mast in the camera image.
function rangePair(a,b,mount,fov,pose,side){
  const du=a.u-b.u,dv=a.v-b.v,spacing=Math.hypot(du,dv)*side;
  if(spacing<2||spacing>.14*side||spacing>13*Math.max(a.size,b.size)||Math.min(a.size,b.size)<.34*Math.max(a.size,b.size))return null;
  const ar=opticalRay(mount,fov,a.u,a.v),br=opticalRay(mount,fov,b.u,b.v);if(!ar||!br)return null;
  const u=levelPoint(ar,pose),v=levelPoint(br,pose),dot=u.reduce((s,c,i)=>s+c*v[i],0);
  const det=1-dot*dot,dz=upperHeight-lowerHeight;
  if(det<1e-6)return null;
  const da=dz*(u[1]-dot*v[1])/det,db=dz*(dot*u[1]-v[1])/det;
  if(Math.min(da,db)<1.6||Math.max(da,db)>48)return null;
  const err=Math.hypot(...u.map((c,i)=>da*c-db*v[i]-(i===1?dz:0)));
  const px=lampRadius*side/(rad*fov*(da+db)/2);
  if(err>.16||Math.min(a.size,b.size)<px*.43||Math.max(a.size,b.size)>px*2.1)return null;
  const origin=levelPoint(mount.offset_frd_m,pose);
  const local=origin.map((c,i)=>c+(da*u[i]+db*v[i])/2-(i===1?(upperHeight+lowerHeight)/2:0));
  const yaw=pose.heading_deg*rad,cs=Math.cos(yaw),sn=Math.sin(yaw);
  return {world:[pose.east_m+cs*local[0]-sn*local[2],pose.height_m+local[1],-pose.north_m+sn*local[0]+cs*local[2]],
    quality:Math.min(a.count,b.count)/(1+12*err)};
}

export class CameraAircraftLights {
  constructor(){this.previous=new Map();}
  reset(){this.previous.clear();this.time=null;}
  observations(pixels,side,pose){
    if(!pose.rig?.mounts||!Number.isFinite(pose.time_s))return [];
    if(this.time!=null&&(pose.time_s<this.time||pose.time_s-this.time>3))this.reset();
    this.time=pose.time_s;
    if(this.mask?.length!==side*side){this.mask=new Uint8Array(side*side);this.stack=new Int32Array(side*side);}
    const byId=new Map();
    for(let cam=0;cam<4;cam++){
      const spots=regions(pixels,side,cam,this.mask,this.stack);
      const lower=spots.filter(r=>r.kind>=3);
      const mount=pose.rig.mounts[cam],fov=pose.rig.hfov_deg;
      for(const a of spots){
        if(a.kind>2)continue;
        for(const b of lower){
          const upright=rangePair(a,b,mount,fov,pose,side);
          const hit=upright??rangePair(b,a,mount,fov,pose,side);
          if(!hit)continue;
          const id=(a.kind-1)*3+b.kind-2+(upright?0:6);
          if(!byId.has(id))byId.set(id,[]);
          byId.get(id).push({...hit,cam});
        }
      }
    }
    const tracks=[];
    for(const [number,hits] of byId){
      hits.sort((a,b)=>b.quality-a.quality);
      const best=hits[0],seen=new Set([best.cam]);
      // A second plausible, distant pair of the same code in one lens is ambiguous.
      if(hits.some(h=>h.cam===best.cam&&h!==best&&h.quality>best.quality*.6&&Math.hypot(...h.world.map((x,i)=>x-best.world[i]))>2.5))continue;
      let weight=best.quality;
      const sum=best.world.map(x=>x*weight);
      for(const h of hits){
        if(seen.has(h.cam)||Math.hypot(...h.world.map((x,i)=>x-best.world[i]))>2.5)continue;
        seen.add(h.cam);weight+=h.quality;sum.forEach((v,i)=>sum[i]=v+h.quality*h.world[i]);
      }
      const world=sum.map(x=>x/weight);
      const prev=this.previous.get(number),dt=prev?pose.time_s-prev.time:0;
      let velocity=null;
      if(prev&&dt>.08&&dt<1.5){
        const v=world.map((x,i)=>(x-prev.world[i])/dt);
        if(Math.hypot(...v)<13)velocity=prev.velocity?v.map((x,i)=>.45*x+.55*prev.velocity[i]):v;
      }
      this.previous.set(number,{world,time:pose.time_s,velocity});
      const speed=velocity?Math.hypot(velocity[0],velocity[2]):0;
      tracks.push({id:'air-'+number,displayId:number,label:13,age:0,world,cameras:[...seen],velocity,speed,
        courseDeg:speed>.6?(Math.atan2(velocity[0],-velocity[2])/rad+360)%360:null,
        motion:speed>.6?'moving':'unknown',positionKind:'optical_lamp_pair'});
    }
    return tracks;
  }
  readPixels(image){
    const side=Math.min(896,image.width/2);
    this.image??=typeof OffscreenCanvas==='function'?new OffscreenCanvas(2*side,2*side):document.createElement('canvas');
    if(this.image.width!==side*2){this.image.width=this.image.height=side*2;}
    this.ctx??=this.image.getContext('2d',{willReadFrequently:true});
    this.ctx.drawImage(image,0,0,side*2,side*2);
    return {pixels:this.ctx.getImageData(0,0,side*2,side*2).data,side};
  }
  read(image,pose){
    const {pixels,side}=this.readPixels(image);
    return this.observations(pixels,side,pose);
  }
}
