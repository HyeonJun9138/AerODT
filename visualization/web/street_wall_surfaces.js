import * as T from 'three';
import {wallHides} from './camera_motion_estimate.js';

// All surveyed faces use launch-local east/up/south metres. A single surface
// has no observable rear depth. The thin prism makes its plane legible in plan.
export const wallDisplayThickness=.65;

function matchesPlane(p,f){
  const [x,y,z]=p.start,dx=p.end[0]-x,dz=p.end[2]-z,length=Math.hypot(dx,dz);
  const vx=f.end[0]-f.start[0],vz=f.end[2]-f.start[2],other=Math.hypot(vx,vz);
  if(Math.min(length,other)<1 || Math.abs(dx*vx+dz*vz)<.97*length*other)return false;
  const along=point=>((point[0]-x)*dx+(point[2]-z)*dz)/length;
  const cross=point=>Math.abs((point[0]-x)*dz-(point[2]-z)*dx)/length;
  const a=along(f.start),b=along(f.end);
  const overlap=Math.min(length,Math.max(a,b))-Math.max(0,Math.min(a,b));
  const vertical=Math.min(y+p.height,f.start[1]+f.height)-Math.max(y,f.start[1]);
  return Math.max(cross(f.start),cross(f.end))<1.05 && overlap>.35*Math.min(length,other)
    && vertical>.45*Math.min(p.height,f.height);
}

// Suppress observed strips inside an already confirmed footprint. Small depth
// errors can also put a parallel face just outside that same building.
function onBuilding(a,b,footprint){
  const mid=[(a[0]+b[0])/2,(a[1]+b[1])/2],inside=p=>{
    let odd=false;
    for(let i=0,j=footprint.length-1;i<footprint.length;j=i++){
      const [x,y]=footprint[i],[u,v]=footprint[j];
      if((y>p[1])!==(v>p[1])&&p[0]<(u-x)*(p[1]-y)/(v-y)+x)odd=!odd;
    }
    return odd;
  };
  if(inside(mid)&&(inside(a)||inside(b)))return true;
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
  return footprint.some(([x,y],i)=>{
    const end=footprint[(i+1)%footprint.length],ux=end[0]-x,uy=end[1]-y,edge=Math.hypot(ux,uy);
    if(edge<2||length<2||Math.abs(dx*ux+dy*uy)<.965*length*edge)return false;
    const offset=p=>Math.abs((p[0]-x)*uy-(p[1]-y)*ux)/edge;
    if(Math.max(offset(a),offset(b))>2.5)return false;
    const along=p=>((p[0]-x)*ux+(p[1]-y)*uy)/edge;
    const l=along(a),r=along(b);
    return Math.min(edge,Math.max(l,r))-Math.max(0,Math.min(l,r))>=length*.70;
  });
}

export class StreetWallSurfaces {
  constructor(parent){
    this.layer=new T.Group();this.layer.name='observed-wall-blocks';parent.add(this.layer);
    this.registeredLayer=new T.Group();this.registeredLayer.name='observed-map-buildings';
    this.material=new T.MeshStandardMaterial({color:0x92a8b0,roughness:.95,
      polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-3});
    this.unit=new T.BoxGeometry(1,1,1);
    this.siteFromWall=new T.Matrix4();this.point=new T.Vector3();
    this.surfaces=[];this.registered=new Map();
    this.layer.visible=this.registeredLayer.visible=false;
  }
  setMap(map,buildings){
    map.add(this.registeredLayer);this.buildings=new Map(buildings.map(b=>[b.id,b]));
  }
  get visibleCount(){return this.layer.children.length+this.registeredLayer.children.length;}
  show(value){
    if(this.layer.visible===value)return;
    this.layer.visible=this.registeredLayer.visible=value;
    if(value){
      for(const face of this.surfaces)if(face.confirmed)this.drawFace(face);
      for(const building of this.registered.values())this.drawBuilding(building);
    }else{
      this.layer.clear();this.registeredLayer.clear();
      for(const face of this.surfaces)face.mesh=null;
      for(const building of this.registered.values()){
        building.mesh?.geometry.dispose();building.mesh=null;
      }
    }
  }
  occludes(pose,target,anchor){
    const origin=[pose.east_m,pose.height_m,-pose.north_m],now=pose.time_s;
    if(!origin.every(Number.isFinite))return false;
    for(const face of this.surfaces){
      if(face.confirmed&&now>=face.last&&now-face.last<=45&&wallHides(origin,target,face.start,face.end,face.height))return true;
    }
    if(!anchor)return false;
    const inSite=p=>[p[0]+anchor[1],p[1],p[2]-anchor[0]];
    const eye=inSite(origin),aim=inSite(target);
    // The map contributes a footprint only after the camera has confirmed this building.
    for(const b of this.registered.values()){
      if(now<b.last||now-b.last>45)continue;
      const feet=b.footprint;
      for(let i=0;i<feet.length;i++){
        const [x,z]=feet[i],[ex,ez]=feet[(i+1)%feet.length];
        if(wallHides(eye,aim,[x,0,z],[ex,0,ez],b.height))return true;
      }
    }
    return false;
  }
  mapped(id,time){
    const b=this.buildings?.get(id);
    if(!b || b.footprint.length<3)return false;
    let seen=this.registered.get(id);
    if(!seen){
      seen={faces:[],height:b.height_m,footprint:b.footprint.map(([n,e])=>[e,-n])};this.registered.set(id,seen);
      if(this.registeredLayer.visible)this.drawBuilding(seen);
    }
    seen.last=time;return seen;
  }
  drawBuilding(building){
    const shape=new T.Shape();
    building.footprint.forEach(([x,z],i)=>i?shape.lineTo(x,-z):shape.moveTo(x,-z));
    shape.closePath();
    const geometry=new T.ExtrudeGeometry(shape,{depth:building.height,bevelEnabled:false}).rotateX(-Math.PI/2);
    building.mesh=new T.Mesh(geometry,this.material);
    building.mesh.position.y=.065;this.registeredLayer.add(building.mesh);
  }
  buildingAt(f){
    if(!this.registered.size)return null;
    const inSite=p=>{
      this.point.fromArray(p).applyMatrix4(this.siteFromWall);
      return [this.point.x,this.point.z];
    };
    const a=inSite(f.start),b=inSite(f.end);
    for(const building of this.registered.values()){
      if(f.start[1]<building.height+1.5&&onBuilding(a,b,building.footprint))return building;
    }
    return null;
  }
  face(f,pose){
    const t=pose.time_s,span=Math.hypot(f.end[0]-f.start[0],f.end[2]-f.start[2]);
    if(span<2||f.height<1.5)return;
    const mapped=this.buildingAt(f);
    if(mapped){if(!f.terrainStereo)mapped.last=t;return;}
    // The same physical face can acquire a different optical ID after a turn.
    for(const building of this.registered.values()){
      if(building.faces.some(plane=>matchesPlane(plane,f))){if(!f.terrainStereo)building.last=t;return;}
    }
    let p=this.surfaces.find(s=>matchesPlane(s,f));
    if(p&&Boolean(p.stereoOnly)!==Boolean(f.terrainStereo)){
      if(f.terrainStereo)return;
      // Replace a stereo-only strip when the regular camera pipeline independently observes its extent.
      p.mesh?.removeFromParent();this.surfaces.splice(this.surfaces.indexOf(p),1);p=null;
    }
    if(!p){
      p={start:[...f.start],end:[...f.end],height:f.height,e:pose.east_m,n:pose.north_m,time:t,stereoOnly:Boolean(f.terrainStereo)};this.surfaces.push(p);
    }
    p.last=t;
    if(!p.confirmed){
      // An unconstrained monocular depth first needs another translated look.
      if(f.source!=='wall_ground'&&f.source!=='wall_parallax'&&
          (t-p.time<.12||Math.hypot(pose.east_m-p.e,pose.north_m-p.n)<.65))return;
      p.confirmed=true;
    }
    // Expand only the observed extent along the first established plane.
    const [x,y,z]=p.start,dx=p.end[0]-x,dz=p.end[2]-z,length=Math.hypot(dx,dz),ux=dx/length,uz=dz/length;
    const along=point=>(point[0]-x)*ux+(point[2]-z)*uz;
    const lo=Math.min(0,along(f.start),along(f.end)),hi=Math.max(length,along(f.start),along(f.end));
    const bottom=Math.min(y,f.start[1]),top=Math.max(y+p.height,f.start[1]+f.height);
    p.start=[x+lo*ux,bottom,z+lo*uz];p.end=[x+hi*ux,bottom,z+hi*uz];p.height=top-bottom;
    if(this.layer.visible)this.drawFace(p);
  }
  drawFace(face){
    if(!face.mesh){
      face.mesh=new T.Mesh(this.unit,this.material);this.layer.add(face.mesh);
    }
    const [x,y,z]=face.start,[ex,,ez]=face.end;
    face.mesh.scale.set(Math.hypot(ex-x,ez-z),face.height,wallDisplayThickness);
    face.mesh.position.set((x+ex)/2,y+face.height/2,(z+ez)/2);
    face.mesh.rotation.y=-Math.atan2(ez-z,ex-x);
  }
  observe(tracks,pose){
    const time=pose.time_s;
    if(time<this.time)this.clear();
    this.time=time;
    if(this.buildings){
      this.layer.updateWorldMatrix(true,false);this.registeredLayer.updateWorldMatrix(true,false);
      this.siteFromWall.copy(this.registeredLayer.matrixWorld).invert().multiply(this.layer.matrixWorld);
    }
    let newBuilding=false;
    for(const t of tracks){
      if(t.label!==5||t.age||!t.observedWalls?.length)continue;
      const first=t.building&&!this.registered.has(t.building);
      const registered=t.building&&this.mapped(t.building,time);
      if(first&&registered)newBuilding=true;
      for(const f of t.observedWalls){
        if(!registered){this.face(f,pose);continue;}
        if(!registered.faces.some(plane=>matchesPlane(plane,f))){
          registered.faces.push(f);
          if(registered.faces.length>32)registered.faces.shift();
        }
        // A wall can be seen before the building is identified on the map.
        this.surfaces=this.surfaces.filter(s=>{
          if(!matchesPlane(s,f))return true;
          s.mesh?.removeFromParent();return false;
        });
      }
    }
    this.surfaces=this.surfaces.filter(p=>{
      if(!(newBuilding&&this.buildingAt(p))&&time-p.last<(p.confirmed?45:3.5)&&Math.hypot(p.start[0]-pose.east_m,p.start[2]+pose.north_m)<105)return true;
      p.mesh?.removeFromParent();return false;
    });
    if(this.surfaces.length>80){
      this.surfaces.sort((a,b)=>b.last-a.last);this.surfaces.splice(80).forEach(p=>p.mesh?.removeFromParent());
    }
    for(const [id,p] of this.registered)if(time-p.last>45){
      p.mesh?.removeFromParent();p.mesh?.geometry.dispose();this.registered.delete(id);
    }
  }
  clear(){
    this.layer.clear();this.surfaces=[];
    for(const {mesh} of this.registered.values()){mesh?.removeFromParent();mesh?.geometry.dispose();}
    this.registered.clear();this.time=null;
  }
  clearStereo(){
    this.surfaces=this.surfaces.filter(f=>{if(!f.stereoOnly)return true;f.mesh?.removeFromParent();return false;});
  }
  dispose(){this.clear();this.unit.dispose();this.material.dispose();this.layer.removeFromParent();this.registeredLayer.removeFromParent();}
}
