import * as T from 'three';
import {classColors} from './fisheye_spatial.js';

// The same metric tracks draw in the orbit and overhead cameras. Body axes
// follow optical shape cues. The separate cyan segment is one second of motion.
export class CameraObjectLayer {
  constructor(scene,nameFor){
    this.nameFor=nameFor;
    this.group=new T.Group();scene.add(this.group);
    const box=new T.BoxGeometry(1,1,1);
    this.edges=new T.EdgesGeometry(box);box.dispose();
    this.items=new Map();
    this.materials=classColors.map(rgb=>new T.LineBasicMaterial({color:new T.Color('rgb('+rgb.join(',')+')')}));
    this.predictedMaterial=new T.LineDashedMaterial({color:0xa4acb1,transparent:true,opacity:.55,dashSize:.13,gapSize:.10});
    new T.LineSegments(this.edges,this.predictedMaterial).computeLineDistances();
    this.vector=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({color:0x6ffff7}));
    this.noses=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({color:0xffdc82,depthTest:false}));
    this.noses.renderOrder=4;
    this.facades=new T.LineSegments(new T.BufferGeometry(),this.materials[5]);
    this.lastSeenFacades=new T.LineSegments(new T.BufferGeometry(),this.predictedMaterial);
    this.group.add(this.vector,this.facades,this.lastSeenFacades,this.noses);
  }
  label(track){
    const uncertain=[2,11,12].includes(track.label)&&!Number.isFinite(track.bodyYaw);
    return (track.age>0?'≈ ':track.reobservedAfterS?'↺ ':'')+this.nameFor(track)+' #'+track.id+(uncertain?' ↔':'');
  }
  marker(track){
    const node=new T.Group(),shape=new T.LineSegments(this.edges,this.materials[track.label]);
    const canvas=document.createElement('canvas');canvas.width=236;canvas.height=62;
    const ctx=canvas.getContext('2d');
    ctx.font='600 30px sans-serif';
    const name=this.label(track);
    const width=Math.ceil(Math.min(232,ctx.measureText(name).width+25));
    ctx.fillStyle='rgba(12,28,39,.90)';ctx.fillRect((236-width)/2,3,width,53);
    ctx.fillStyle='rgb('+classColors[track.label].join(',')+')';ctx.fillRect((236-width)/2,4,5,51);
    ctx.textAlign='center';ctx.fillStyle='#f5fafc';ctx.fillText(name,119,40);
    const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;
    const tag=new T.Sprite(new T.SpriteMaterial({map,transparent:true,sizeAttenuation:false,depthTest:false,depthWrite:false}));
    tag.renderOrder=5;tag.scale.set(.132,.035,1);node.add(shape,tag);this.group.add(node);
    const item={node,shape,tag,name};this.items.set(track.id,item);return item;
  }
  remove(id,item){
    item.node.removeFromParent();item.tag.material.map.dispose();item.tag.material.dispose();this.items.delete(id);
  }
  projectLabels(metersPerPixel){
    for(const {shape,tag} of this.items.values()){
      if(metersPerPixel){
        const yaw=shape.rotation.y;
        const footprintDepth=Math.abs(Math.sin(yaw))*shape.scale.x+Math.abs(Math.cos(yaw))*shape.scale.z;
        tag.position.z=-footprintDepth/2-3*metersPerPixel;
        tag.center.y=0;
        tag.scale.set(104*metersPerPixel,27*metersPerPixel,1);
      }else{
        tag.position.z=0;tag.center.y=.5;tag.scale.set(.132,.035,1);
      }
    }
  }
  update(tracks,pose,visible,selectedId=null){
    this.group.visible=visible;
    if(!visible&&!this.items.size)return;
    const used=new Set(),segments=[],walls=[],lastSeen=[],noses=[];
    if(visible){
      const h=pose.heading_deg*Math.PI/180,c=Math.cos(h),s=Math.sin(h);
      for(const t of tracks){
        used.add(t.id);
        const existing=this.items.get(t.id);
        if(existing&&existing.name!==this.label(t))this.remove(t.id,existing);
        const {node,shape,tag}=this.items.get(t.id)??this.marker(t);
        const center=t.bodyCenter??t.p;
        node.position.fromArray(center);
        shape.position.fromArray(t.p).sub(node.position);
        const d=t.dimensions;
        shape.visible=Boolean(d)&&!t.wallFaces?.length;
        shape.material=t.age>0?this.predictedMaterial:this.materials[t.label];
        for(const {start,end,height} of t.wallFaces??[]){
          const topA=[start[0],start[1]+height,start[2]],topB=[end[0],end[1]+height,end[2]];
          (t.age>0?lastSeen:walls).push(...start,...end,...end,...topB,...topB,...topA,...topA,...start);
        }
        if(d){
          shape.scale.set(Math.max(.05,d.width),Math.max(.05,d.height),Math.max(.05,d.length));
          shape.rotation.y=t.geometryYaw??t.yaw??0;
        }
        tag.position.y=(d?.height??.6)/2+.35;
        tag.visible=t.label!==5||!t.age||t.id===selectedId;
        tag.material.opacity=t.age>0?.5:1;
        if(Number.isFinite(t.bodyYaw)){
          const dx=Math.sin(t.bodyYaw),dz=Math.cos(t.bodyYaw),[x,y,z]=center;
          const h=y+(d?.height??1)/2+.12;
          const tip=Math.max(.68,Math.min(2.8,(d?.length??2)*.46)),back=tip-.55;
          noses.push(x+back*dx-.30*dz,h,z+back*dz+.30*dx,x+tip*dx,h,z+tip*dz,
                     x+tip*dx,h,z+tip*dz,x+back*dx+.30*dz,h,z+back*dz-.30*dx);
        }
        if(t.motion==='moving'){
          const [x,y,z]=center,[vx,vy,vz]=t.velocity;
          segments.push(x,y,z,x+c*vx+s*vz,y+vy,z-s*vx+c*vz);
        }
      }
    }
    for(const [id,item] of this.items)if(!used.has(id)){
      this.remove(id,item);
    }
    this.vector.geometry.dispose();this.vector.geometry=new T.BufferGeometry();
    this.vector.geometry.setAttribute('position',new T.Float32BufferAttribute(segments,3));
    this.noses.geometry.dispose();this.noses.geometry=new T.BufferGeometry();
    this.noses.geometry.setAttribute('position',new T.Float32BufferAttribute(noses,3));
    this.facades.geometry.dispose();this.facades.geometry=new T.BufferGeometry();
    this.facades.geometry.setAttribute('position',new T.Float32BufferAttribute(walls,3));
    this.lastSeenFacades.geometry.dispose();this.lastSeenFacades.geometry=new T.BufferGeometry();
    this.lastSeenFacades.geometry.setAttribute('position',new T.Float32BufferAttribute(lastSeen,3));
    this.lastSeenFacades.computeLineDistances();
  }
  dispose(){
    this.update([],{},false);this.group.removeFromParent();this.edges.dispose();
    this.vector.geometry.dispose();this.vector.material.dispose();this.facades.geometry.dispose();
    this.lastSeenFacades.geometry.dispose();
    this.noses.geometry.dispose();this.noses.material.dispose();
    this.materials.forEach(m=>m.dispose());
    this.predictedMaterial.dispose();
  }
}
