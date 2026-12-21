import {levelPoint} from './fisheye_spatial.js';
import {vehicleShapes} from './camera_vehicle_fit.js';

const ids=['up','down','left','right','front','rear'];
const shapeByLabel=new Map([...vehicleShapes,[1,{height:1.70,width:.52,length:.45}],
  [3,{height:.18,width:.55,length:.32}],[4,{height:6,width:4,length:4}],
  [9,{height:1.68,width:.68,length:1.94}],[10,{height:1.77,width:.58,length:1.25}],
  [13,{height:.25,width:.75,length:.75}],[15,{height:1.14,width:.39,length:.37}]]);
const radians=Math.PI/180;
const lensBearing=[0,0,-Math.PI/2,Math.PI/2,0,Math.PI];
const gap=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0);
const unit=value=>Math.max(0,Math.min(1,value));
const cropReliability=crop=>crop.clipped?1-.65*crop.overhead:1;

export function projectWidePoint(lens,point){
  const delta=point.map((v,i)=>v-lens.origin[i]);
  const scale=dot(lens.axis,delta)*lens.tangent;
  return scale>.005?[.5+.5*dot(lens.right,delta)/scale,.5-.5*dot(lens.up,delta)/scale]:null;
}

export function wideTrafficLenses(pose){
  const mounts=[...pose.rig.vertical_mounts,...pose.rig.lateral_mounts,...pose.rig.axial_mounts];
  return ids.map(id=>{
    const m=mounts.find(l=>l.id===id);
    const axis=levelPoint(m.direction_frd,pose),up=levelPoint(m.image_up_frd,pose),origin=levelPoint(m.offset_frd_m,pose);
    const right=[axis[1]*up[2]-axis[2]*up[1],axis[2]*up[0]-axis[0]*up[2],axis[0]*up[1]-axis[1]*up[0]];
    const tangent=Math.tan(m.hfov_deg*radians/2);
    // The estimated body centre can lie slightly outside the image when its
    // visible fragment touches the sensor edge. Extend the calibrated pinhole.
    const ray=(u,v)=>{
      const x=(2*u-1)*tangent,y=(1-2*v)*tangent;
      const length=Math.hypot(1,x,y);
      return axis.map((component,i)=>(component+x*right[i]+y*up[i])/length);
    };
    return {ray,camera:{axis,up,origin,right,tangent},origin};
  });
}

// The network measures a visible rectangle, its projected 3D centre, slant range and nose direction.
// Terrain contact adds a second range observation when the optical ray looks down at a road user.
export function wideTrafficObjects(rows,pose,birthThresholds,lenses=wideTrafficLenses(pose)){
  const candidates=[];
  for(const [cam,label,q,l,t,r,b,u,v,slant,sin,cos,axisSin,axisCos,parking] of rows){
    const lens=lenses[cam],shape=shapeByLabel.get(label);
    const opticalParking=parking===true&&label===2&&slant===0;
    if(!lens||!shape||!(r>l&&b>t&&u>=-.20&&u<=1.20&&v>=-.20&&v<=1.20&&(slant>0||opticalParking)))continue;
    const vehicle=vehicleShapes.has(label),weak=!parking&&q<(birthThresholds?.[label]??0);
    const dir=lens.ray(u,v),air=label===3||label===13,freeHeight=air||label===4;
    const ground=shape.height/2-pose.height_m;
    const clipped=Math.min(l,t,1-r,1-b,u,v,1-u,1-v)<.015;
    const overhead=vehicle&&!parking?unit((pose.height_m-18)/10)*unit((-dir[1]-.24)/.18):0;
    let range=slant,contactRange=null;
    if(opticalParking&&(clipped||dir[1]>-.10))continue;
    if(!freeHeight&&dir[1]<-.035){
      const intersect=(ground-lens.origin[1])/dir[1];
      if(intersect>.4&&intersect<70){
        let gain=Math.min(.99,Math.max(.05,(-dir[1]-.025)*3.4));
        if(label===1||label===15||label===2||label===12){
          // Propagate centre-pixel and height uncertainty through the calibrated
          // ground intersection. A shallow cropped ray still has weak depth.
          const walking=label===1||label===15;
          const angularSigma=clipped?.016:.007;
          const groundSigma=Math.hypot(walking?.12:.24,angularSigma*intersect)/-dir[1];
          const rangeSigma=.4+(parking?.22:.14)*intersect;
          const contactGain=Math.min(.99,Math.max(gain,rangeSigma**2/(rangeSigma**2+groundSigma**2)));
          if(label===12)contactRange=contactGain*intersect+(1-contactGain)*slant;
          else gain=contactGain;
        }
        range=opticalParking?intersect:gain*intersect+(1-gain)*slant;
      }
    }
    if(opticalParking&&!(range>=.5&&range<=46))continue;
    // With a steep view from many body heights above the road, the plane
    // intersection remains well conditioned past the learned range window.
    // The complete compact silhouette also locates the body at this scale.
    let centreRay=dir;
    if(overhead>0){
      const midpointWeight=label!==12&&!clipped&&!weak?.72*overhead:0;
      if(midpointWeight){
        const silhouette=lens.ray(u+midpointWeight*((l+r)/2-u),v+midpointWeight*((t+b)/2-v));
        if(silhouette[1]<-.24)centreRay=silhouette;
      }
      const planeRange=(ground-lens.origin[1])/centreRay[1];
      range+=overhead*(planeRange-range);
      if(label===12)contactRange=range;
    }
    const center=lens.origin.map((x,i)=>x+range*centreRay[i]);
    if(!freeHeight)center[1]=ground;
    const strength=Math.hypot(sin,cos);
    const yaw=Math.PI-Math.atan2(sin,cos)-lensBearing[cam];
    const axialStrength=Math.hypot(axisSin??0,axisCos??0);
    const seenNose=vehicle&&strength>.52;
    const seenAxis=vehicle&&axialStrength>.32;
    const axisYaw=seenAxis?Math.PI-.5*Math.atan2(axisSin,axisCos)-lensBearing[cam]:seenNose?yaw:null;
    const crop={cam,physicalCam:cam,label,q,origin:lens.origin,area:(r-l)*(b-t),
      box:[l,t,r,b].map(x=>x*640),detector:'wide_rgb',camera:lens.camera,
      uv:[u,v],ray:dir,clipped,weak,parking,opticalParking,overhead,axisYaw,axisStrength:seenAxis?axialStrength:strength*.67,
      noseYaw:seenNose?yaw:null,noseStrength:strength};
    if(overhead>0)crop.vehicleCentre=center;
    // A long, partly hidden bus can share a bearing with another vehicle.
    // The footprint fit independently checks the ground fix before display.
    if(contactRange!=null){
      crop.contactCentre=lens.origin.map((x,i)=>x+contactRange*centreRay[i]);
      crop.contactCentre[1]=ground;
    }
    const dimensions=label===4?{...shape,height:Math.max(2.2,Math.min(13,slant*(b-t)*2.2))}:shape;
    const measurement={center,dimensions,kind:vehicle?'vehicle':'wide_rgb',
      yaw:seenNose?yaw:axisYaw,axisYaw,signed:seenNose,axisKnown:seenAxis||seenNose};
    candidates.push({cam,label,q,p:center,range,instance:true,reliable:true,measurement,detectorCrop:crop,
      detectorCrops:[crop],cameras:new Set([cam]),surfaceIds:[],groundContact:!freeHeight,area:crop.area,
      needsConfirmation:q<(air?.72:.58),positionKind:'wide_rgb',box:crop.box,weak,
      interval_m:[Math.max(0,range*(air?.78:.88)),range*(air?1.22:1.12)],bearing_deg:Math.atan2(dir[0],-dir[2])/radians});
  }
  const owners=[];
  const projects=(p,crop)=>{
    const uv=projectWidePoint(crop.camera,p);
    if(!uv)return false;
    const [l,t,r,b]=crop.box.map(x=>x/640);
    const marginX=.022+.40*(r-l),marginY=.022+.36*(b-t);
    // The network estimates the body's centre, including a partially visible
    // body whose centre falls outside its reported visible rectangle.
    return Math.abs(uv[0]-crop.uv[0])<marginX&&Math.abs(uv[1]-crop.uv[1])<marginY;
  };
  for(const obj of candidates.sort((a,b)=>Number(a.weak)-Number(b.weak)||
    Number(Boolean(a.detectorCrop.parking))-Number(Boolean(b.detectorCrop.parking))||
    b.q*cropReliability(b.detectorCrop)-a.q*cropReliability(a.detectorCrop))){
    if(obj.weak&&obj.label===2&&owners.some(owner=>owner.label===2&&owner.detectorCrop.parking&&
      owner.cam===obj.cam&&projects(owner.p,obj.detectorCrop)&&projects(obj.p,owner.detectorCrop)))continue;
    const gate=[1,15].includes(obj.label)?.65:vehicleShapes.has(obj.label)?Math.min(3.8,1.04+.051*obj.range):Math.min(2.2,.42+.035*obj.range);
    let owner=null,best=gate;
    for(const v of owners){
      if(v.label!==obj.label||v.cameras.has(obj.cam))continue;
      const d=gap(v.p,obj.p);
      if(d<best&&projects(v.p,obj.detectorCrop)&&v.detectorCrops.every(crop=>projects(obj.p,crop))){owner=v;best=d;}
    }
    if(!owner){owners.push(obj);continue;}
    const supplementary=obj.detectorCrop.parking&&!owner.detectorCrop.parking;
    const support=obj.q*cropReliability(obj.detectorCrop);
    const weight=(supplementary?.23:obj.weak?.32:.76)*support/(owner.q*cropReliability(owner.detectorCrop)+support);
    owner.p=owner.p.map((x,i)=>x+weight*(obj.p[i]-x));
    owner.range=Math.hypot(...owner.p);owner.measurement.center=owner.p;
    owner.cameras.add(obj.cam);owner.detectorCrops.push(obj.detectorCrop);
    if(!obj.weak)owner.needsConfirmation=false;
  }
  return owners;
}
