// FRD calibration. Returned points use +X right, +Y up, -Z forward.
import {CameraPhotoConsistency} from './camera_photo_consistency.js';
import {cameraObjectSurface,cameraObjectCrops,isTrafficLabel} from './camera_object_surface.js';
import {groundContactFrames,locateGroundContacts} from './camera_ground_contact.js';
import {measureComponent,fuseCameraObjects} from './camera_object_measurement.js';
import {canLocateBus,canLocateVan,instanceCrops,instancePartitions,locateInstances,locateAxialInstances,sameLensDetection,reconcileRoadFragments,wheelToBody} from './camera_instance_geometry.js';
import {observeStreetStructures} from './camera_street_structures.js';
import {groupBuildingFaces} from './camera_building_faces.js';
import {FacadeRangeHistory} from './camera_facade_stereo.js';
import {fitOutlineBody} from './camera_vehicle_fit.js';
import {lampObservations,rangeLamps} from './camera_lamp_observations.js';
import {addOutlinePhotos} from './camera_outline_photo.js';
export {SpatialTracks} from './camera_scene_tracks.js';
const degrees=Math.PI/180;
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export function opticalRay(camera,hfov,u,v) {
  const x=2*u-1,y=1-2*v,r=Math.hypot(x,y);
  const axis=camera.direction_frd,up=camera.image_up_frd,right=cross(axis,up);
  if(camera.projection==='rectilinear'){
    if(Math.abs(x)>1||Math.abs(y)>1)return null;
    const k=Math.tan(camera.hfov_deg*degrees/2),norm=Math.hypot(1,k*r);
    return axis.map((a,i)=>(a+k*(x*right[i]+y*up[i]))/norm);
  }
  if(r>1)return null;
  const theta=r*hfov*degrees/2,k=r?Math.sin(theta)/r:0;
  if(camera.measuredTangent!=null&&Math.max(Math.abs(k*x),Math.abs(k*y))>Math.cos(theta)*camera.measuredTangent)return null;
  return axis.map((a,i)=>a*Math.cos(theta)+k*(x*right[i]+y*up[i]));
}
export function levelPoint(frd,pose) {
  const p=pose.pitch_deg*degrees,b=pose.roll_deg*degrees;
  const [f,r,d]=frd, lateral=Math.cos(b)*r-Math.sin(b)*d, down=Math.sin(b)*r+Math.cos(b)*d;
  return [lateral,Math.sin(p)*f-Math.cos(p)*down,-Math.cos(p)*f-Math.sin(p)*down];
}
export function groundIntersection(camera,ray,pose,plane=0){
  if(!ray)return null;
  const origin=levelPoint(camera.offset_frd_m,pose),dir=levelPoint(ray,pose);
  if(dir[1]>-.015)return null;
  const t=(plane-pose.height_m-origin[1])/dir[1];
  return t>0?origin.map((a,i)=>a+t*dir[i]):null;
}

// A peak is an independent observation in its original lens. Two peaks in the
// same lens can be neighbouring birds even when their estimated ranges coincide.
export function addBirdObservations(objects,birds,rig,pose){
  const used=new Map();
  for(const bird of [...birds].sort((a,b)=>b.q-a.q)){
    const cam=rig.mounts[bird.cam];
    if(!cam||!(bird.range>0&&Number.isFinite(bird.range)&&bird.q>0&&bird.q<=1))continue;
    const ray=opticalRay(cam,rig.hfov_deg,bird.u,bird.v);
    if(!ray)continue;
    const p=levelPoint(ray.map((v,k)=>v*bird.range+cam.offset_frd_m[k]),pose);
    if(!p.every(Number.isFinite))continue;
    const matches=[];
    for(const obj of objects){
      if(obj.label!==3||used.get(obj)?.has(bird.cam))continue;
      const center=obj.measurement?.center??obj.p;
      const gap=Math.hypot(...p.map((v,k)=>v-center[k]));
      if(gap<Math.max(.7,.12*bird.range))matches.push({obj,gap});
    }
    matches.sort((a,b)=>a.gap-b.gap);
    let target=matches[0]?.obj;
    if(matches.length>1&&matches[1].gap-matches[0].gap<.20)target=null;
    if(!target){
      target={label:3,p,cam:bird.cam,surfaceIds:[],cameras:new Set(),positionKind:'native_bird'};
      objects.push(target);
    }
    let lenses=used.get(target);
    if(!lenses){
      lenses=new Set();used.set(target,lenses);
      target.p=p;
      if(target.measurement)target.measurement={...target.measurement,center:p};
    }
    lenses.add(bird.cam);
    target.cameras??=new Set([target.cam]);
    target.cameras.add(bird.cam);
    target.range=Math.hypot(...target.p);target.reliable=true;target.q=Math.max(target.q??0,bird.q);
  }
}
export const classColors=[[113,130,139],[236,107,155],[244,164,50],[77,172,250],[87,202,115],
  [157,149,195],[144,159,112],[66,155,200],[246,214,109],[211,135,198],[166,167,164],[221,135,80],[214,99,83]];
const meter=Float32Array.from({length:256},(_,i)=>Math.expm1(i/255*Math.log(129)));
const campusStatic=new Set([4,5,6,8,10]),campusObjects=new Set([1,2,3,4,5,8,9,11,12]);
const deployedBodyLabels=[2,12];

export class MetricProjection {
  constructor(rig,size){
    this.facadeHistory=new FacadeRangeHistory();
    if(rig.lateral_mounts?.length){
      rig={...rig,mounts:rig.mounts.map(m=>{
        const native=rig.lateral_mounts.find(n=>n.id===m.id)??rig.vertical_mounts?.find(n=>n.id===m.id);
        return native?{...m,measuredTangent:Math.tan(native.hfov_deg*degrees/2)}:m;
      })};
    }
    this.size=size;this.rig=rig;this.step=2;this.samples=Math.ceil(size/this.step);
    this.appearance=new CameraPhotoConsistency(rig,size);
    this.directions=rig.mounts.map(m=>{
      const out=new Float32Array(this.samples**2*3).fill(NaN);
      for(let j=0;j<this.samples;j++)for(let i=0;i<this.samples;i++){
        const ray=opticalRay(m,rig.hfov_deg,(i*this.step+.5)/size,(j*this.step+.5)/size);
        if(ray)out.set(ray,(j*this.samples+i)*3);
      }
      return out;
    });
  }
  lensGeometry(cam,pose){
    const w=this.size,m=this.rig.mounts[cam]??this.rig.axial_mounts?.[cam-4]??this.rig.lateral_mounts?.[cam-6];
    const pitch=pose.pitch_deg*degrees,roll=pose.roll_deg*degrees,sp=Math.sin(pitch),cp=Math.cos(pitch),
      sr=Math.sin(roll),cr=Math.cos(roll);
    const rotate=(f,r,d)=>{
      const down=sr*r+cr*d;
      return [cr*r-sr*d,sp*f-cp*down,-cp*f-sp*down];
    };
    this.objectDirections??=[];
    const rays=this.objectDirections[cam]??=new Float32Array(3*w*w).fill(NaN);
    const direction=i=>{
      if(!Number.isFinite(rays[3*i])){
        const ray=opticalRay(m,this.rig.hfov_deg,(i%w+.5)/w,(Math.floor(i/w)+.5)/w);
        if(!ray)return null;
        rays.set(ray,3*i);
      }
      return rotate(rays[3*i],rays[3*i+1],rays[3*i+2]);
    };
    const [f,r,d]=m.offset_frd_m;
    const point=(i,range)=>rotate(f+range*rays[3*i],r+range*rays[3*i+1],d+range*rays[3*i+2]);
    const origin=levelPoint(m.offset_frd_m,pose),axes=[m.direction_frd,m.image_up_frd,cross(m.direction_frd,m.image_up_frd)]
      .map(axis=>levelPoint(axis,pose));
    const [forwardAxis,upAxis,rightAxis]=axes;
    const pixel=(p,unbounded=false)=>{
      const x=p[0]-origin[0],y=p[1]-origin[1],z=p[2]-origin[2];
      const along=forwardAxis[0]*x+forwardAxis[1]*y+forwardAxis[2]*z;
      const up=upAxis[0]*x+upAxis[1]*y+upAxis[2]*z;
      const right=rightAxis[0]*x+rightAxis[1]*y+rightAxis[2]*z;
      if(m.projection==='rectilinear'){
        const scale=along*Math.tan(m.hfov_deg*degrees/2);
        if(scale<=0||(!unbounded&&(Math.abs(right)>scale||Math.abs(up)>scale)))return null;
        return [w*(1+right/scale)/2-.5,w*(1-up/scale)/2-.5];
      }
      if(m.measuredTangent!=null&&Math.max(Math.abs(right),Math.abs(up))>along*m.measuredTangent)return null;
      const radius=Math.acos(Math.max(-1,Math.min(1,along/Math.hypot(x,y,z))))/(this.rig.hfov_deg*degrees/2);
      if(radius>=1||!Number.isFinite(radius))return null;
      const scale=radius/Math.max(1e-6,Math.hypot(up,right));
      return [w*(1+right*scale)/2-.5,w*(1-up*scale)/2-.5];
    };
    // Detector outlines are continuous edge coordinates, even when the semantic tile is small.
    const directionAt=(u,v)=>{
      const ray=opticalRay(m,this.rig.hfov_deg,u/w,v/w);
      return ray&&levelPoint(ray,pose);
    };
    return {rays,direction,directionAt,point,pixel,origin};
  }
  objectFrame(cam,components,coarseRanges,packed,intervals,lens,rgb){
    if(!components.length)return null;
    const w=this.size,n=this.samples,step=this.step,{rays}=lens;
    const ranges=new Float32Array(w*w),conf=new Float32Array(w*w),widths=new Float32Array(w*w);
    const ox=cam%2*w,oy=Math.floor(cam/2)*w;
    // Keep whole-resolution class/depth samples between coarse detector seeds. An edge
    // retains its original 2048-square texture coordinates, including thin three-corner tips.
    const refined=components.map(({id,label,pixels})=>{
      const found=[];
      for(const seed of pixels){
        const cx=seed%n*step,cy=Math.floor(seed/n)*step;
        for(let y=Math.max(0,cy-1);y<=Math.min(w-1,cy+1);y++)for(let x=Math.max(0,cx-1);x<=Math.min(w-1,cx+1);x++){
          const i=y*w+x,k=4*((oy+y)*2*w+ox+x);
          if(ranges[i]||packed[k]!==label||packed[k+2]<.65*255)continue;
          const depth=meter[packed[k+1]],span=meter[intervals[k+1]]-meter[intervals[k]];
          if(depth<.25||depth>35||span>Math.max(1.5,.34*depth)||
              Math.abs(depth-coarseRanges[seed])>Math.max(.38,.085*depth))continue;
          if(!Number.isFinite(rays[3*i])&&!lens.direction(i))continue;
          ranges[i]=depth;conf[i]=packed[k+2]/255;widths[i]=span;found.push(i);
        }
      }
      return {id,label,pixels:found};
    });
    const luminance=i=>{
      const k=4*((oy+Math.floor(i/w))*2*w+ox+i%w);
      return (.2126*rgb[k]+.7152*rgb[k+1]+.0722*rgb[k+2])/255;
    };
    return {...lens,components:refined,ranges,conf,widths,luminance};
  }
  observe(packed,rgb,pose,intervals=null,contactModel=null,instances=[],includeStreetPhoto=false,lampModel=null,roadModel=null,bodyLabels=deployedBodyLabels,objectsOnly=false,movingObjectsOnly=false,trafficTiles=false,terrain=null){
    const w=this.size,n=this.samples,positions=[],colors=[],objects=[],staticRays=[];
    const parallax=intervals&&!movingObjectsOnly?this.facadeHistory.observe(this.rig,w,rgb,packed,pose):null;
    const photoPositions=[],photoUv=[],photoSupport=[],photoIndices=[],materialLabels=[];
    const objectFrames=[],cameraObjects=[],contacts=[],lenses=[],detected=[],bearingOnly=[],wallMasks=[];
    const streetPhoto=intervals&&includeStreetPhoto?{positions:[],uv:[],indices:[]}:null;
    const axes=streetPhoto?this.rig.mounts.map(m=>levelPoint(m.direction_frd,pose)):null;
    let elevation=null;
    if(terrain?.heights?.length&&terrain.time<=pose.time_s&&pose.time_s-terrain.time<4){
      const {width,heights}=terrain,angle=pose.heading_deg*degrees,c=Math.cos(angle),s=Math.sin(angle);
      const e=pose.east_m-terrain.west,south=-pose.north_m-terrain.north;
      elevation=(x,z)=>{
        const i=Math.floor(e+c*x-s*z),j=Math.floor(south+s*x+c*z);
        return i>=0&&j>=0&&i<width&&j<width?heights[j*width+i]:NaN;
      };
    }
    const compare=objectsOnly?null:this.appearance.compare(rgb,pose);
    let matchedTriangles=0;
    for(let cam=0;cam<4;cam++){
      const rays=this.directions[cam], m=this.rig.mounts[cam], map=new Uint8Array(n*n);
      const imageObjects=intervals?new Uint8Array(n*n):null;
      const ranges=new Float32Array(n*n),conf=new Float32Array(n*n),widths=intervals?new Float32Array(n*n):null;
      const ox=(cam%2)*w,oy=Math.floor(cam/2)*w;
      const point=(i,d)=>levelPoint(m.offset_frd_m.map((a,k)=>a+d*rays[i*3+k]),pose);
      const components=[];
      for(let j=0;j<n;j++)for(let i=0;i<n;i++){
        const s=j*n+i, k=4*((oy+j*this.step)*2*w+ox+i*this.step);
        if(!Number.isFinite(rays[s*3]))continue;
        if(trafficTiles&&!isTrafficLabel(packed[k]))continue;
        const c=packed[k],d=meter[packed[k+1]],q=packed[k+2]/255;
        if(imageObjects&&q>=.60&&isTrafficLabel(c))imageObjects[s]=c;
        if(d<.25||d>40||q<.56||(intervals&&c===0))continue;
        const span=intervals?meter[intervals[k+1]]-meter[intervals[k]]:0;
        if(widths)widths[s]=span;
        map[s]=c;ranges[s]=d;conf[s]=q;
        if(objectsOnly)continue;
        const fixed=intervals?campusStatic.has(c):c===0||c===4;
        if(fixed&&q>=.8&&d<=32&&span<=Math.max(.9,.2*d)&&i%6===0&&j%6===0){
          staticRays.push({cam,point:point(s,d),rgb:[rgb[k],rgb[k+1],rgb[k+2]]});
        }
        if((j%2 || i%2) && (intervals?fixed:!c))continue;
        positions.push(...point(s,d));
        const tint=classColors[c]??classColors[0];
        for(let a=0;a<3;a++)colors.push((c?.47*tint[a]+.53*rgb[k+a]:rgb[k+a])/255);
      }
      // Sample metric geometry on the smaller depth grid. UVs refer to the original full-size RGB atlas.
      const stride=4, cols=Math.ceil(n/stride), vertex=new Int32Array(cols*cols).fill(-1);
      for(let j=0;!objectsOnly&&j<n;j+=stride)for(let i=0;i<n;i+=stride){
        const s=j*n+i,d=ranges[s];
        if(conf[s]<.68||d<.35||d>40||(widths&&widths[s]>Math.max(2,.40*d)))continue;
        const ray=rays.subarray(s*3,s*3+3),dot=axis=>axis[0]*ray[0]+axis[1]*ray[1]+axis[2]*ray[2];
        if(this.rig.mounts.some((other,k)=>k!==cam&&dot(other.direction_frd)>dot(m.direction_frd)+.10))continue;
        const k=(j/stride)*cols+i/stride;
        const surface=point(s,d);
        vertex[k]=photoPositions.length/3;photoPositions.push(...surface);
        const sourcePixel=4*((oy+j*this.step)*2*w+ox+i*this.step);
        const interior=i*this.step>=2&&j*this.step>=2&&i*this.step<w-2&&j*this.step<w-2;
        photoSupport.push(compare&&interior?compare(surface,sourcePixel):0);
        photoUv.push(((cam%2)+(i*this.step+.5)/w)/2,(Math.floor(cam/2)+(j*this.step+.5)/w)/2);
        if(!i||!j)continue;
        const left=s-stride,up=s-stride*n,diagonal=up-stride;
        const triangle=(a,b,va,vb)=>{
          if(va<0||vb<0||map[a]!==map[s]||map[b]!==map[s])return;
          if(intervals&&isTrafficLabel(map[s]))return;
          const depths=[ranges[a],ranges[b],d];
          if(Math.max(...depths)-Math.min(...depths)>Math.max(.48,.1*d))return;
          photoIndices.push(va,vb,vertex[k]);
          const label=map[s];
          const material=intervals&&(label===5||label===6||label===10)&&Math.max(...depths)<=30&&
            [a,b,s].every(i=>conf[i]>=.73&&widths[i]<=Math.max(1.8,.36*ranges[i]));
          materialLabels.push(material?label:0);
          if(Math.min(photoSupport[va],photoSupport[vb],photoSupport[vertex[k]])>=.45)matchedTriangles++;
        };
        triangle(left,diagonal,vertex[k-1],vertex[k-cols-1]);
        triangle(diagonal,up,vertex[k-cols-1],vertex[k-cols]);
      }
      const queue=new Int32Array(n*n);
      detected[cam]=instanceCrops(instances,cam,w);
      const instanceTags=instancePartitions(detected[cam],map,n,this.step);
      for(let s=0;s<map.length;s++){
        const label=map[s];if(!label||(movingObjectsOnly?!isTrafficLabel(label):intervals&&!campusObjects.has(label)))continue;
        let tail=1,head=0,sumX=0,sumY=0,total=0;const ds=[],box=[w,w,0,0];
        queue[0]=s;map[s]=0;
        while(head<tail){
          const at=queue[head++],x=at%n,y=Math.floor(at/n);
          sumX+=x;sumY+=y;total+=conf[at];ds.push(ranges[at]);
          box[0]=Math.min(box[0],x*this.step);box[1]=Math.min(box[1],y*this.step);
          box[2]=Math.max(box[2],x*this.step);box[3]=Math.max(box[3],y*this.step);
          for(const next of [x>0?at-1:-1,x<n-1?at+1:-1,at-n,at+n]){
            if(next<0||next>=map.length||map[next]!==label)continue;
            if(instanceTags&&instanceTags[at]!==instanceTags[next])continue;
            if(intervals&&(isTrafficLabel(label)||label===5||label===8)&&Math.abs(ranges[next]-ranges[at])>
              Math.max(.38,.085*Math.min(ranges[next],ranges[at])))continue;
            map[next]=0;queue[tail++]=next;
          }
        }
        if(tail<(label===3?2:label===5?45:5))continue;
        ds.sort((a,b)=>a-b);const d=ds[Math.floor(tail/2)], q=total/tail;
        let pixel=Math.round(sumY/tail)*n+Math.round(sumX/tail);
        if(intervals){
          const cx=sumX/tail,cy=sumY/tail;
          let best=Infinity;
          for(let j=0;j<tail;j++){
            const at=queue[j];
            if(ranges[at]!==d)continue;
            const score=(at%n-cx)**2+(Math.floor(at/n)-cy)**2;
            if(score<best){best=score;pixel=at;}
          }
        }
        if(!Number.isFinite(rays[3*pixel]))continue;
        const p=point(pixel,d), reliable=q>=.70 && d<=35 && (!widths||widths[pixel]<=Math.max(2,.35*d))
          && ds[Math.floor(.8*tail)]-ds[Math.floor(.2*tail)]<Math.max(3,.5*d);
        const surfaceIds=[];
        if(intervals&&reliable&&isTrafficLabel(label)){
          const id=cam*n*n+components.length;
          components.push({id,label,pixels:queue.slice(0,tail)});surfaceIds.push(id);
        }
        const direction=levelPoint(rays.slice(3*pixel,3*pixel+3),pose);
        const k=4*((oy+Math.floor(pixel/n)*this.step)*2*w+ox+(pixel%n)*this.step);
        const measurement=intervals&&reliable?measureComponent(queue,tail,ranges,point,at=>{
          const start=4*((oy+Math.floor(at/n)*this.step)*2*w+ox+(at%n)*this.step);
          return rgb.subarray(start,start+3);
        }):null;
        objects.push({label,p,range:d,q,reliable,cam,area:tail,surfaceIds,measurement,box,
          interval_m:intervals?[meter[intervals[k]],meter[intervals[k+1]]]:null,
          bearing_deg:Math.atan2(direction[0],-direction[2])/degrees});
      }
      if(intervals){
        const lens=this.lensGeometry(cam,pose),crops=cameraObjectCrops(imageObjects,n,cam,this.step,w);
        lenses[cam]=lens;
        const structures=movingObjectsOnly?[]:observeStreetStructures(cam,w,packed,intervals,lens,pose,streetPhoto,axes,wallMasks,parallax,elevation);
        for(const surface of structures){
          const prior=['wall_depth','wall_parallax'].includes(surface.positionKind)&&objects.find(o=>o.label===5&&o.cam===cam&&
            o.reliable&&!o.wallFace&&o.measurement&&wallMasks[cam](surface.wallFace.seed,o.measurement.center)&&
            Math.hypot(...o.measurement.center.map((p,k)=>p-surface.p[k]))<Math.max(.8,.10*surface.range));
          if(prior)Object.assign(prior,surface,{surfaceIds:prior.surfaceIds});
          else objects.push(surface);
        }
        if(!movingObjectsOnly&&lampModel?.version===2){
          const silhouettes=lampObservations(cam,w,packed,intervals,lens,pose);
          objects.push(...rangeLamps(silhouettes,lampModel,pose.height_m));
        }
        if(!trafficTiles)objectFrames[cam]=this.objectFrame(cam,components,ranges,packed,intervals,lens,rgb);
        else if(detected[cam].some(box=>box.label===12)){
          const buses=components.filter(component=>component.label===12);
          if(buses.length)objectFrames[cam]=this.objectFrame(cam,buses,ranges,packed,intervals,lens,rgb);
        }
        cameraObjects.push(...crops);
        for(const box of detected[cam]){
          if(!crops.some(c=>c.label===box.label&&Math.abs(c.u-box.u)<box.width/2&&Math.abs(c.v-box.v)<box.height/2)){
            cameraObjects.push(box);
          }
        }
        if(!trafficTiles&&contactModel&&crops.some(c=>contactModel.classes[c.label])){
          contacts.push(...locateGroundContacts(w,cam,lens,pose.height_m,packed,intervals,contactModel));
        }
      }
    }
    const objectPhoto=intervals&&(!trafficTiles||objectFrames.some(Boolean))?cameraObjectSurface(this.rig,objectFrames,w,1,pose.height_m):null;
    let contactPhoto=null;
    if(contacts.length){
      const {frames,properties,proposals}=groundContactFrames(contacts,objectPhoto,objectFrames,w,packed,rgb);
      contactPhoto=cameraObjectSurface(this.rig,frames,w,1);
      const ids=new Set(contactPhoto.regions.map(r=>r.id));
      for(const region of contactPhoto.regions)Object.assign(region,properties.get(region.id));
      objects.push(...proposals.filter(o=>ids.has(o.surfaceIds[0])));
    }
    if(objectPhoto){
      const regions=new Map([...objectPhoto.regions,...(contactPhoto?.regions??[])].map(r=>[r.id,r]));
      const fitted=new Map(objectPhoto.groups.map(group=>[group.id,group.fit]));
      for(const obj of objects){
        const region=regions.get(obj.surfaceIds[0]);
        const fit=fitted.get(region?.group)??region?.fit;
        if(fit){
          obj.vehicleGroup=region.group;
          const dimensions=fit.dimensions;
          obj.measurement={kind:'vehicle',center:[fit.center[0],fit.center[1]+dimensions.height/2,fit.center[2]],
            dimensions,yaw:fit.yaw,axisKnown:true,signed:fit.windscreen,colour:obj.measurement?.colour};
        }else if(!obj.measurement&&region?.dimensions){
          obj.measurement={kind:'visible',center:region.center,dimensions:region.dimensions,yaw:0,axisKnown:false};
        }
      }
    }
    if(intervals)for(let cam=0;cam<4;cam++){
      bearingOnly.push(...locateInstances(detected[cam],lenses[cam],w,packed,pose,objects,rgb,roadModel));
    }
    if(intervals&&instances?.legacy?.some(row=>row[0]>=4)&&this.rig.axial_mounts?.length===2){
      const pinholes=this.rig.lateral_mounts?.length===2?[4,5,6,7]:[4,5];
      for(const cam of pinholes){
        const lens=lenses[cam]=this.lensGeometry(cam,pose);
        const crops=instanceCrops(instances.legacy,cam,w);
        cameraObjects.push(...crops);
        locateAxialInstances(crops,lens,w,pose,objects,bearingOnly);
      }
    }
    const project=intervals?(cam,p)=>lenses[cam].pixel(p):null;
    const merged=fuseCameraObjects(intervals?groupBuildingFaces(objects,wallMasks):objects,project);
    // A rectified side view and its raw pinhole image share one physical pupil.
    if(this.rig.lateral_mounts?.length)for(const obj of merged){
      for(const cam of [6,7])if(obj.cameras.delete(cam))obj.cameras.add(cam-4);
    }
    if(intervals)reconcileRoadFragments(merged,lenses,w,pose.height_m);
    for(const obj of merged){
      if(!bodyLabels.includes(obj.label)||!obj.reliable||!obj.detectorCrops?.length||obj.measurement?.kind==='vehicle')continue;
      const axis=obj.detectorCrops.find(c=>c.facing)?.facing.yaw??
        (obj.measurement?.axisKnown?obj.measurement.axisYaw??obj.measurement.yaw:null);
      const interval=obj.interval_m;
      const rangedCentre=['perspective_wheels','street_centre','road_user_optical'].includes(obj.positionKind);
      const centreError=rangedCentre&&interval?Math.max(.6,(interval[1]-interval[0])/2):null;
      obj.bodyFit=fitOutlineBody(obj.label,obj.measurement?.center??obj.p,obj.detectorCrops,lenses,pose.height_m,axis,centreError,packed,w);
    }
    for(const obj of merged)if(obj.reliable){
      // A small isolated semantic patch cannot establish the centre of a bus.
      if(trafficTiles&&obj.label===12&&!obj.instance&&!obj.bodyFit&&obj.measurement?.kind!=='vehicle'&&
        (!obj.measurement||obj.cameras.size<2)){obj.reliable=false;continue;}
      if(canLocateBus(obj)&&(!intervals||canLocateVan(obj)))wheelToBody(obj,pose.height_m);
      else obj.reliable=false;
    }
    const qualified=instances?.street?.calibrated_labels;
    if(intervals&&Array.isArray(qualified))for(const o of merged){
      // An isolated patch of road paint or a window reflection can share a vehicle class.
      // A second exposure can confirm this observation when the detector saw no outline.
      if([2,9,11,12].includes(o.label)&&qualified.includes(o.label)&&o.cameras.size===1&&
        !o.instance&&!o.groundContact&&o.measurement?.kind==='visible')o.needsConfirmation=true;
      if([2,11,12].includes(o.label)&&qualified.includes(o.label)&&o.detectorCrops.length===1&&o.detectorCrops[0].optical?.calibrated&&
        !o.groundContact&&o.measurement?.kind==='optical_extent'&&o.detectorCrops[0].q<.80)o.needsConfirmation=true;
    }
    if(intervals&&includeStreetPhoto)contactPhoto=addOutlinePhotos(contactPhoto,merged,lenses,w,packed);
    const unresolved=bearingOnly.filter(crop=>!merged.some(o=>o.reliable&&
      o.detectorCrops.some(c=>sameLensDetection(c,crop,o.range,project))));
    if(!objectsOnly&&objectPhoto?.mask){
      for(let k=0;k<packed.length;k+=4){
        if((packed[k]===6||packed[k]===10)&&packed[k+2]>=.65*255)objectPhoto.mask[k+3]=255;
      }
    }
    // A detector box without a depth estimate can still measure a previously seen bus.
    // Reproject its body at the predicted position and require agreement with this exposure.
    const unusedBusBoxes=detected.flat().filter(crop=>crop.label===12&&
      !merged.some(o=>o.label===12&&o.reliable&&o.detectorCrops.includes(crop)));
    const {busInFront,fitBus}=this.busEvidence(packed,intervals,pose,lenses,unusedBusBoxes);
    return {positions:new Float32Array(positions),colors:new Float32Array(colors),objects:merged,busInFront,fitBus,unusedBusBoxes,staticRays,campus:Boolean(intervals),
      objectPhoto,contactPhoto,streetPhoto,bearingOnly:unresolved,cameraObjects:cameraObjects.sort((a,b)=>b.area-a.area),
      photo:{positions:new Float32Array(photoPositions),uv:new Float32Array(photoUv),support:new Float32Array(photoSupport),
        indices:new Uint32Array(photoIndices),materialLabels:new Uint8Array(materialLabels),matchedTriangles}};
  }
  busEvidence(packed,intervals,pose,lenses,unusedBusBoxes){
    const w=this.size;
    const fitBus=unusedBusBoxes.length?(predicted,yaw)=>{
      const proposals=[];
      for(const crop of unusedBusBoxes){
        const uv=lenses[crop.cam].pixel(predicted);
        if(!uv)continue;
        const [l,t,r,b]=crop.box;
        if(uv[0]<l-(r-l)*.5||uv[0]>r+(r-l)*.5||uv[1]<t-(b-t)*.5||uv[1]>b+(b-t)*.5)continue;
        const fit=fitOutlineBody(12,predicted,[crop],lenses,pose.height_m,yaw);
        if(fit&&fit.cost<.045)proposals.push({crop,fit});
      }
      proposals.sort((a,b)=>a.fit.cost-b.fit.cost);
      const best=proposals[0];
      if(!best||proposals.some(p=>p!==best&&Math.hypot(p.fit.center[0]-best.fit.center[0],p.fit.center[2]-best.fit.center[2])>2))return null;
      return {label:12,cam:best.crop.cam,p:best.fit.center,range:Math.hypot(...best.fit.center),q:best.crop.q,
        reliable:true,instance:true,bodyFit:best.fit,detectorCrops:[best.crop],positionKind:'tracked_outline'};
    }:null;
    const busInFront=intervals?p=>{
      let visible=0;
      for(const [cam,lens] of lenses.slice(0,4).entries()){
        const uv=lens.pixel(p);if(!uv)continue;
        const x=Math.round(uv[0]),y=Math.round(uv[1]);
        if(x<0||y<0||x>=w||y>=w)continue;
        visible++;
        const k=4*((Math.floor(cam/2)*w+y)*2*w+cam%2*w+x);
        const distance=Math.hypot(...p.map((v,i)=>v-lens.origin[i]));
        if(packed[k]!==12||packed[k+2]<.8*255||!intervals[k+1]||
            meter[intervals[k+1]]+.25>=distance)return false;
      }
      return visible>0;
    }:null;
    return {busInFront,fitBus};
  }
}

