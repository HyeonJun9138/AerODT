// Compare the predicted surface with an earlier RGB exposure from a different camera position.
// A textureless or occluded patch supplies no photometric confirmation.
const rad=Math.PI/180;
const clamp=x=>Math.max(0,Math.min(1,x));
const dot=(a,x,y,z)=>a[0]*x+a[1]*y+a[2]*z;
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const luminance=(img,i)=>img[i]*.21+img[i+1]*.72+img[i+2]*.07;
function patchContrast(img,i,step){
  const a=luminance(img,i-8),b=luminance(img,i+8),c=luminance(img,i-step),d=luminance(img,i+step);
  return Math.max(a,b,c,d)-Math.min(a,b,c,d);
}

export class CameraPhotoConsistency {
  constructor(rig,size) {
    this.size=size;this.halfAngle=rig.hfov_deg*rad/2;
    this.mounts=rig.mounts.map(m=>({...m,right:cross(m.direction_frd,m.image_up_frd)}));
  }

  compare(rgb,pose) {
    if(!pose.navigation_source || ![pose.east_m,pose.north_m,pose.height_m,pose.time_s,
      pose.heading_deg,pose.pitch_deg,pose.roll_deg].every(Number.isFinite)){this.previous=null;return null;}
    const previous=this.previous;
    const current={rgb,pose};
    if(!previous){this.previous=current;return null;}
    const old=previous.pose,dt=pose.time_s-old.time_s;
    const dx=pose.east_m-old.east_m,dy=pose.height_m-old.height_m,dz=old.north_m-pose.north_m;
    const baseline=Math.hypot(dx,dy,dz);
    if(dt<=0 || dt>4 || baseline>16){this.previous=current;return null;}
    if(baseline<.55)return null;
    this.previous=current;
    const oldHeading=old.heading_deg*rad,delta=(pose.heading_deg-old.heading_deg)*rad;
    const x0=Math.cos(oldHeading)*dx+Math.sin(oldHeading)*dz,z0=-Math.sin(oldHeading)*dx+Math.cos(oldHeading)*dz;
    const c=Math.cos(delta),s=Math.sin(delta),cp=Math.cos(old.pitch_deg*rad),sp=Math.sin(old.pitch_deg*rad);
    const cr=Math.cos(old.roll_deg*rad),sr=Math.sin(old.roll_deg*rad);
    return (point,pixel)=>{
      const x=x0+c*point[0]-s*point[2],y=point[1]+dy,z=z0+s*point[0]+c*point[2];
      const down=-cp*y-sp*z;
      const uv=this.project(sp*y-cp*z,cr*x+sr*down,-sr*x+cr*down);
      if(!uv)return 0;
      const side=this.size,p=4*(uv.y*side*2+uv.x),prior=previous.rgb;
      const error=(Math.abs(prior[p]-rgb[pixel])+Math.abs(prior[p+1]-rgb[pixel+1])+Math.abs(prior[p+2]-rgb[pixel+2]))/3;
      if(error>=32)return 0;
      const step=side*2*8;
      return clamp((32-error)/22)*clamp((Math.min(patchContrast(rgb,pixel,step),patchContrast(prior,p,step))-5)/15);
    };
  }

  project(f,r,d) {
    let best=0,top=-1,fr,rt,dn;
    for(let i=0;i<this.mounts.length;i++){
      const m=this.mounts[i],o=m.offset_frd_m,x=f-o[0],y=r-o[1],z=d-o[2],length=Math.hypot(x,y,z);
      if(length<.1)continue;
      const axis=dot(m.direction_frd,x,y,z)/length;
      if(axis>best){best=axis;top=i;fr=x;rt=y;dn=z;}
    }
    if(top<0)return null;
    const m=this.mounts[top],radius=Math.acos(Math.min(best,1))/this.halfAngle;
    if(radius>.92)return null;
    const right=dot(m.right,fr,rt,dn),up=dot(m.image_up_frd,fr,rt,dn);
    const scale=radius/Math.max(.00001,Math.hypot(right,up));
    return {x:(top%2)*this.size+Math.floor((1+right*scale)*.5*this.size),
      y:Math.floor(top/2)*this.size+Math.floor((1-up*scale)*.5*this.size)};
  }
}
