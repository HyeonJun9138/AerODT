import * as T from 'three';

// Only the external observer may use the simulator's photographed building meshes.
export class CampusChaseCamera {
  constructor(frameLandmark=false,lakeside=false){
    this.tiles=new WeakMap();this.ray=new T.Raycaster();this.hit=new T.Vector3();
    this.bounds=[];this.time=-Infinity;this.side=0;
    this.frameLandmark=frameLandmark;
    this.lakeside=lakeside;
  }
  nearBuildings(photos,position){
    this.bounds.length=0;
    this.landmark=null;
    this.tileCount=photos.loaded.size;
    for(const [url,tile] of photos.loaded){
      if(!url.includes('texture=full'))continue;
      let entry=this.tiles.get(tile);
      if(!entry){
        tile.updateMatrixWorld(true);const parts=[],area=new T.Box3();
        tile.traverse(mesh=>{
          if(!mesh.isMesh)return;
          const bounds=mesh.isInstancedMesh?mesh:mesh.geometry;
          if(!bounds.boundingBox)bounds.computeBoundingBox();
          const box=bounds.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
          parts.push({box,mesh});area.union(box);
        });
        entry={area,parts};this.tiles.set(tile,entry);
      }
      if(this.frameLandmark&&tile.userData.photographedLandmark===this.frameLandmark&&!entry.area.isEmpty()){
        this.landmark=entry.area.getCenter(new T.Vector3());
      }
      if(entry.area.distanceToPoint(position)>17)continue;
      for(const part of entry.parts)if(part.box.distanceToPoint(position)<=17)this.bounds.push(part);
    }
  }
  clearDistance(origin,direction,limit){
    this.ray.set(origin,direction);this.ray.near=.025;this.ray.far=limit;
    const hits=[];
    for(const {box,mesh} of this.bounds){
      if(!this.ray.ray.intersectBox(box,this.hit)||
          (!box.containsPoint(origin)&&this.hit.distanceToSquared(origin)>this.ray.far**2))continue;
      this.ray.intersectObject(mesh,false,hits);
      if(hits.length){this.ray.far=Math.min(this.ray.far,hits[0].distance);hits.length=0;}
    }
    return this.ray.far;
  }
  place(camera,target,yaw,t,photos){
    const dt=t-this.time;
    if(dt<0||dt>.5||!this.offset){this.side=0;this.offset=null;}
    this.time=t;
    const eye=target.clone().add(new T.Vector3(0,.07,0));
    const waitingForLandmark=this.frameLandmark&&!this.landmark&&this.tileCount!==photos.loaded.size;
    const due=this.checkedAt==null||t<this.checkedAt||t-this.checkedAt>=.16||!this.offset||waitingForLandmark;
    if(due){
      const hadLandmark=Boolean(this.landmark);
      this.nearBuildings(photos,eye);
      if(!hadLandmark&&this.landmark)this.offset=null;
    }
    const azimuth=this.landmark
      ?Math.atan2(eye.x-this.landmark.x,eye.z-this.landmark.z)
      :yaw+.19;
    const reach=this.lakeside?7.5:2.8,lift=this.lakeside?3.7:.75;
    const boomLimit=this.lakeside?Math.hypot(reach,lift):2.85;
    if(due){
      const options=[0,-.9,.9,-1.65,1.65,2.55,-2.55];
      let highest=-Infinity,bestSide=0;
      for(const side of options){
        const angle=azimuth+side,back=new T.Vector3(Math.sin(angle),this.lakeside?lift/reach:.25,Math.cos(angle)).normalize();
        const boom=this.clearDistance(eye,back,boomLimit);
        const through=this.clearDistance(eye,new T.Vector3(-Math.sin(angle),-.10,-Math.cos(angle)).normalize(),14);
        const score=2*Math.min(1,boom/boomLimit)+Math.min(1,through/14)-.15*Math.abs(side)+(side===this.side ? .10 : 0);
        if(score>highest){highest=score;bestSide=side;}
        if(side===0&&boom===boomLimit&&through===14)break;
      }
      this.side=bestSide;this.checkedAt=t;
    }
    const angle=azimuth+this.side,wanted=new T.Vector3(Math.sin(angle)*reach,lift,Math.cos(angle)*reach);
    if(!this.offset)this.offset=wanted;
    else this.offset.lerp(wanted,1-Math.exp(-5*Math.max(0,dt)));
    const distance=this.offset.length(),dir=this.offset.clone().normalize();
    const clearance=Math.max(.09,this.clearDistance(eye,dir,distance)-.12);
    camera.position.copy(eye).addScaledVector(dir,clearance);
    if(this.landmark){
      // Keep the aircraft in the lower part of the picture while the facade fills the horizon.
      const body=target.clone().sub(camera.position).normalize();
      const subject=this.landmark.clone().sub(camera.position).normalize();
      camera.lookAt(camera.position.clone().add(body.lerp(subject,.67)));
    }else if(this.lakeside)camera.lookAt(target.x-6*Math.sin(yaw),target.y-2.3,target.z-6*Math.cos(yaw));
    else camera.lookAt(target);
  }
}
