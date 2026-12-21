// The detector reports independent outlines in the original lens orientation.
// Source coordinates are 0..640 in each square fisheye. No simulator geometry is used.
import {roadUserObservation,rangeRoadUser} from './camera_road_user_range.js';
import {vehicleShapes} from './camera_vehicle_fit.js';
import {outlineAppearance} from './camera_object_appearance.js';

const degrees=180/Math.PI;
const ranges=Float32Array.from({length:256},(_,i)=>Math.expm1(i/255*Math.log(129)));
const quantile=(values,q)=>values.slice().sort((a,b)=>a-b)[Math.floor((values.length-1)*q)];

function addPerspectiveCrops(crops,detail,cam,size){
  if(!detail)return crops;
  const perspective=[];
  const near=Array.isArray(detail.people)?detail.people:[];
  const parse=(row,label,index,widthSlope=null)=>{
    if(!Array.isArray(row)||row.length!==10||!row.every(Number.isFinite))return;
    const [camera,q,l,t,r,b,...points]=row;
    if(camera!==cam||q<({1:89,2:153,9:69,12:114,14:92})[label]||q>255||l>=r||t>=b||row.slice(2).some(v=>v<0||v>640))return;
    const box=[l,t,r,b].map(v=>v*size/640),p=points.map(v=>v*size/640);
    perspective.push({cam,label,q:q/255,box,u:(l+r)/1280,v:(t+b)/1280,width:(r-l)/640,height:(b-t)/640,widthSlope,
      area:(r-l)*(b-t)*size*size/(640*640*4),head:p.slice(0,2),foot:p.slice(2),
      perspectiveRows:[index],source:'instance',detector:index>=near.length?'horizon':'perspective'});
  };
  near.forEach((row,i)=>parse(row,1,i));
  if(Array.isArray(detail.distant))for(const [i,row] of detail.distant.entries()){
    if(Array.isArray(row)&&[11,12].includes(row.length)&&[1,2,9,12,14].includes(row[1]))
      parse([row[0],...row.slice(2,11)],row[1],near.length+i,Number.isFinite(row[11])&&row[11]>0?row[11]:null);
  }
  const overlap=(a,b)=>{
    const [x,y,r,t]=a.box,[i,j,s,k]=b.box;
    const area=Math.max(0,Math.min(r,s)-Math.max(x,i))*Math.max(0,Math.min(t,k)-Math.max(y,j));
    return area/((r-x)*(t-y)+(s-i)*(k-j)-area);
  };
  const distinct=[];
  for(const p of perspective.sort((a,b)=>b.q-a.q)){
    const duplicate=distinct.find(o=>p.label===o.label&&overlap(p,o)>.55&&Math.hypot(p.foot[0]-o.foot[0],p.foot[1]-o.foot[1])<
      .20*Math.hypot(p.height*size,p.width*size));
    if(duplicate)duplicate.perspectiveRows.push(...p.perspectiveRows);
    else distinct.push(p);
  }
  if(!distinct.length)return crops;
  const extra=distinct.filter(p=>{
    if(p.label===1)return true;
    const same=crops.find(c=>c.label===p.label&&overlap(c,p)>.35);
    if(!same)return true;
    same.head=p.head;same.foot=p.foot;same.widthSlope=p.widthSlope;
    same.perspectiveRows=[...(same.perspectiveRows??[]),...p.perspectiveRows];
    return false;
  });
  return [...extra,...crops.filter(c=>{
    if(c.label!==1)return true;
    const [l,t,r,b]=c.box;
    return !distinct.some(p=>p.label===1&&overlap(c,p)>.35)&&distinct.filter(p=>p.label===1&&
      p.u*size>l&&p.u*size<r&&p.v*size>t&&p.v*size<b).length<2;
  })];
}

export function instanceCrops(encoded,cam,size){
  const make=(rows,detector)=>{
    if(!Array.isArray(rows))return [];
    const street=detector==='street';
    const facings=new Map(),source=street?encoded?.street?.facings:detector==='legacy'?encoded?.street?.legacy_facings:null;
    if(encoded?.street?.version===1&&Array.isArray(source))for(const row of source){
      if(Array.isArray(row)&&row.length===3&&row.every(Number.isFinite)&&Number.isInteger(row[0])&&
         row[0]>=0&&row[0]<rows.length&&row[1]>=0&&row[1]<=360&&row[2]>0&&row[2]<=1)facings.set(row[0],row);
    }
    const crops=[];
    for(const [index,row] of rows.entries()){
      if(!Array.isArray(row)||row.length!==(street?14:7)||!row.every(Number.isFinite))continue;
      const [camera,label,q,l,t,r,b,u,v,d,h,w,err,support]=row;
      if(detector==='bus_proposal'&&label!==12)continue;
      if(detector==='person_proposal'&&label!==1)continue;
      if(camera!==cam||!(street?[1,2,3,9,11,12]:[1,2,9,12,14]).includes(label)||q<0||q>255||
        !(0<=l&&l<r&&r<=640&&0<=t&&t<b&&b<=640))continue;
      const crop={cam,label,q:q/255,box:[l,t,r,b].map(x=>x*size/640),
        u:(l+r)/1280,v:(t+b)/1280,width:(r-l)/640,height:(b-t)/640,
        area:(r-l)*(b-t)*size*size/(640*640*4),source:'instance',detector};
      const facing=facings.get(index);
      if(detector==='person_proposal')crop.proposalRun=encoded.street.person_proposal_model;
      if(facing&&vehicleShapes.has(label))crop.facing={yaw:Math.PI-facing[1]/degrees,weight:facing[2]};
      if(street&&u>=0&&u<=640&&v>=0&&v<=640&&d>=60&&d<=2600&&
        h>0&&h<=1500&&w>0&&w<=2200&&err>0&&err<=2600&&support>=140&&support<=255){
        crop.optical={u:u/640,v:v/640,d:d/100,height:h/100,breadth:w/100,error:err/100,
          calibrated:Array.isArray(encoded?.street?.calibrated_labels)&&encoded.street.calibrated_labels.includes(label)};
      }
      crops.push(crop);
      if(crops.length===(cam>=4?32:16))break;
    }
    return crops;
  };
  const legacy=make(Array.isArray(encoded)?encoded:encoded?.legacy,'legacy');
  legacy.push(...make(encoded?.detail?.dogs,'canine_zoom').filter(c=>c.label===14&&
    !legacy.some(other=>other.label===14&&Math.abs(c.u-other.u)<.28*Math.max(c.width,other.width)&&
      Math.abs(c.v-other.v)<.28*Math.max(c.height,other.height))));
  const learned=encoded?.street?.version===1?make(encoded.street.rows,'street'):[];
  if(encoded?.street?.version===1){
    legacy.push(...make(encoded.street.bus_proposals,'bus_proposal'),...make(encoded.street.person_proposals,'person_proposal'));
  }
  const distinct=legacy.filter(a=>!learned.some(b=>{
    if(a.label!==b.label)return false;
    const [x,y,r,t]=a.box,[i,j,s,k]=b.box;
    const overlap=Math.max(0,Math.min(r,s)-Math.max(x,i))*Math.max(0,Math.min(t,k)-Math.max(y,j));
    return overlap>.35*((r-x)*(t-y)+(s-i)*(k-j)-overlap);
  }));
  return addPerspectiveCrops([...learned,...distinct],encoded?.detail,cam,size);
}

export function instancePartitions(boxes,labels,n,step){
  const groups=new Map();
  for(const b of boxes){
    if(!groups.has(b.label))groups.set(b.label,[]);
    groups.get(b.label).push(b);
  }
  const crowded=[...groups].filter(([,v])=>v.length>=2);
  if(!crowded.length)return null;
  const tags=new Uint8Array(labels.length);
  for(const [label,group] of crowded)for(let at=0;at<labels.length;at++){
    if(labels[at]!==label)continue;
    const u=(at%n)*step,v=Math.floor(at/n)*step;
    let best=Infinity;
    for(let i=0;i<group.length;i++){
      const [l,t,r,b]=group[i].box;
      const dx=(2*u-l-r)/(r-l),dy=(2*v-t-b)/(b-t);
      if(Math.abs(dx)>1.15||Math.abs(dy)>1.15)continue;
      const score=dx*dx+dy*dy;
      if(score<best){tags[at]=i+1;best=score;}
    }
  }
  return tags;
}

function boxScore(crop,obj,lens){
  const [l,t,r,b]=crop.box;
  const uv=lens.pixel(obj.measurement?.center??obj.p);
  if(!uv)return Infinity;
  let coverage=0;
  if(obj.box){
    const [x,y,u,v]=obj.box;
    coverage=Math.max(0,Math.min(r,u)-Math.max(l,x))*Math.max(0,Math.min(b,v)-Math.max(t,y))/
      Math.max(1,(u-x)*(v-y));
  }
  const dx=(2*uv[0]-l-r)/(r-l),dy=(2*uv[1]-t-b)/(b-t);
  if(coverage<.58&&(Math.abs(dx)>1.08||Math.abs(dy)>1.08))return Infinity;
  return dx*dx+dy*dy+.40*(1-coverage);
}

function sillAxis(rays,nx,nz,altitude,shape){
  if(!shape)return null;
  const samples=[];
  for(const v of rays){
    const forward=nx*v[0]+nz*v[2];
    if(forward>.1)samples.push([(nz*v[0]-nx*v[2])/forward,-v[1]/forward,v]);
  }
  samples.sort((a,b)=>a[0]-b[0]);
  const points=[];
  // Within each lateral slice the lowest classified pixels observe the sill or wheels.
  for(let i=0;i<8;i++){
    const slice=samples.slice(Math.floor(i*samples.length/8),Math.floor((i+1)*samples.length/8));
    if(slice.length<3)continue;
    slice.sort((a,b)=>a[1]-b[1]);
    const v=slice[Math.floor(.9*(slice.length-1))][2];
    if(v[1]>=-.07)continue;
    const d=-altitude/v[1];points.push([v[0]*d,v[2]*d]);
  }
  if(points.length<6)return null;
  const mx=quantile(points.map(p=>p[0]),.5),mz=quantile(points.map(p=>p[1]),.5);
  let xx=0,xz=0,zz=0;
  for(const [x,z] of points){xx+=(x-mx)**2;xz+=(x-mx)*(z-mz);zz+=(z-mz)**2;}
  if(Math.hypot(zz-xx,2*xz)<.85*(xx+zz))return null;
  const yaw=.5*Math.atan2(2*xz,zz-xx),s=Math.sin(yaw),c=Math.cos(yaw);
  const along=points.map(([x,z])=>x*s+z*c),across=points.map(([x,z])=>x*c-z*s);
  const span=Math.max(...along)-Math.min(...along),residual=Math.max(...across)-Math.min(...across);
  return span>Math.max(1.4*shape.width,.44*shape.length)&&span<1.3*shape.length&&residual<shape.width*.5?yaw:null;
}

// Recover a foot or wheel location only when neighbouring road observations
// independently agree with the local level-ground plane. The measured span
// across the silhouette and the hidden length of a vehicle are different quantities.
function groundPosition(crop,lens,size,packed,pose,rgb){
  const h=pose.height_m+lens.origin[1];
  if(!(h>.65&&h<26))return null;
  const [l,t,r,b]=crop.box,ox=crop.cam%2*size,oy=Math.floor(crop.cam/2)*size;
  const stride=Math.max(1,Math.floor(Math.max(r-l,b-t)/26)),foreground=[],ground=[];
  const colours=[[],[],[]];
  const border=Math.max(3,Math.ceil(.20*Math.max(r-l,b-t)));
  for(let y=Math.max(0,Math.floor(t-border));y<=Math.min(size-1,b+border);y+=stride){
    for(let x=Math.max(0,Math.floor(l-border));x<=Math.min(size-1,r+border);x+=stride){
      const at=4*((oy+y)*2*size+ox+x),inside=x>=l&&x<=r&&y>=t&&y<=b;
      const ray=lens.direction(y*size+x);
      if(!ray)continue;
      if(inside&&packed[at]===crop.label&&packed[at+2]>=.45*255){
        foreground.push(ray);
        if(rgb)for(let c=0;c<3;c++)colours[c].push(rgb[at+c]);
      }
      else if(!inside&&(packed[at]===6||packed[at]===10)&&packed[at+2]>=.62*255&&ray[1]<-.05){
        const d=-h/ray[1],measured=ranges[packed[at+1]];
        if(d<32&&Math.abs(measured-d)<=Math.max(.75,.22*d))ground.push(ray);
      }
    }
  }
  if(ground.length<4||foreground.length<9)return null;
  const dir=foreground.reduce((a,v)=>[a[0]+v[0],a[1]+v[2]],[0,0]);
  const norm=Math.hypot(...dir);
  if(norm<.16*foreground.length)return null;
  const nx=dir[0]/norm,nz=dir[1]/norm,slopes=[],lateral=[];
  for(const ray of foreground){
    const forward=nx*ray[0]+nz*ray[2];
    if(forward<.1)continue;
    slopes.push(-ray[1]/forward);lateral.push((nz*ray[0]-nx*ray[2])/forward);
  }
  if(slopes.length<9)return null;
  const foot=quantile(slopes,.96),head=quantile(slopes,.04);
  if(foot<=.07)return null;
  const distance=h/foot;
  const supported=ground.some(ray=>{
    const f=nx*ray[0]+nz*ray[2];
    return f>.08 && -ray[1]/f>=foot*.95 && Math.abs((nz*ray[0]-nx*ray[2])/f)<.9;
  });
  if(!supported||distance<.65||distance>24)return null;
  const height=distance*(foot-head),breadth=distance*(quantile(lateral,.96)-quantile(lateral,.04));
  const limit=({1:[3,2],2:[6,9],9:[3.3,4],11:[5,9],12:[6,16]})[crop.label];
  if(height<.2||height>limit[0]||breadth<.10||breadth>limit[1])return null;
  const footPoint=[lens.origin[0]+nx*distance,-pose.height_m,lens.origin[2]+nz*distance];
  const axis=sillAxis(foreground,nx,nz,h,vehicleShapes.get(crop.label));
  return {kind:'silhouette',center:[footPoint[0],footPoint[1]+height/2,footPoint[2]],foot:footPoint,
    colour:rgb?colours.map(values=>quantile(values,.5)):null,
    dimensions:{length:breadth,width:0,height},yaw:Math.atan2(nz,-nx),axisYaw:axis,axisKnown:axis!==null,signed:false};
}

function uprightContact(crop,sample,origin,altitude){
  if(!crop.foot||!crop.head||altitude+origin[1]<1)return null;
  const foot=sample(...crop.foot),head=sample(...crop.head);
  if(!foot||!head||foot[1]>=-.055)return null;
  const range=-(altitude+origin[1])/foot[1];
  // About two rectified outline pixels and 8 cm of vertical uncertainty, propagated through the ground intersection.
  const rangeError=Math.hypot(.08,.004*range)/-foot[1];
  if(range>58||rangeError>Math.max(.9,.085*range))return null;
  const horizontal=head[0]*head[0]+head[2]*head[2];
  if(horizontal<.035)return null;
  const scale=range*(foot[0]*head[0]+foot[2]*head[2])/horizontal;
  const height=altitude+origin[1]+head[1]*scale;
  const shape=vehicleShapes.get(crop.label),person=crop.label===1;
  if(!person&&!shape&&crop.label!==9&&crop.label!==14)return null;
  const limits=crop.label===14?[.23,1.05]:person?[.85,2.4]:shape?[shape.height*.65,shape.height+1.6]:[.75,2.35];
  if(height<limits[0]||height>limits[1]||Math.hypot(range*foot[0]-scale*head[0],range*foot[2]-scale*head[2])>
     (shape?shape.width:.7))return null;
  let distance=range;
  if(shape){
    // A wheel touches the near edge; the box centre observes the centre of the visible body.
    // Intersect its central ray at half the representative body height and bound the correction by the footprint.
    if(range<6 || (range<16 && (!crop.widthSlope || Math.abs(foot[1])>.58)))return null;
    const up=(head[1]+foot[1])/2;
    const bodyRange=up<-.025?-(altitude+origin[1]-shape.height/2)/up:0;
    if(Math.abs(bodyRange-range)>shape.length+rangeError)return null;
    let depth=shape.width;
    if(crop.widthSlope){
      const breadth=crop.widthSlope*range;
      if(breadth<shape.width*.55||breadth>Math.hypot(shape.length,shape.width)*1.32)return null;
      const yaw=breadth>=shape.length?Math.PI/2:Math.max(0,
        Math.asin(breadth/Math.hypot(shape.length,shape.width))-Math.atan2(shape.width,shape.length));
      depth=shape.length*Math.cos(yaw)+shape.width*Math.sin(yaw);
    }
    distance+=Math.min(depth*.50,Math.max(depth*.32,bodyRange-range));
  }
  const base=[origin[0]+distance*foot[0],-altitude,origin[2]+distance*foot[2]],error=Math.max(.28,rangeError)+(shape?shape.width*.35:0);
  const center=[base[0],base[1]+height/2,base[2]],d=Math.hypot(...center);
  return {q:crop.q,interval_m:[Math.max(0,d-error),d+error],measurement:{kind:'silhouette',center,foot:base,
    dimensions:{length:0,width:0,height},axisKnown:false,signed:false}};
}

// A ground silhouette reports the closest visible wheel. An oblique view of a full vehicle
// puts its body centre at least half a body width behind that contact along the viewing direction.
export function wheelToBody(obj,altitude){
  const g=obj.measurement,shape=vehicleShapes.get(obj.label);
  if(!shape||obj.bodyFit||obj.positionKind!=='ground_silhouette'||g?.kind!=='silhouette'||!g.foot)return;
  const {height,length:span}=g.dimensions;
  if(height<shape.height*.7||height>shape.height*1.4||span<shape.width*.75||span>Math.hypot(shape.width,shape.length)*1.15)return;
  const origin=obj.detectorCrop?.origin??[0,0,0];
  const dx=g.foot[0]-origin[0],dz=g.foot[2]-origin[2],range=Math.hypot(dx,dz);
  if(range<=0||altitude<=0)return;
  const obliqueness=Math.min(1,Math.max(0,range/(altitude+origin[1])-1));
  const shift=shape.width*.5*obliqueness/range;
  const center=[g.foot[0]+dx*shift,g.center[1],g.foot[2]+dz*shift];
  obj.measurement={...g,center};obj.p=center;obj.range=Math.hypot(...center);
}

// Fit a road-supported vehicle outline. A head-on bus can show both its front
// bumper and the far end of its roof at substantially different optical depths.
function frontVehicleContact(crop,lens,size,altitude){
  const shape=vehicleShapes.get(crop.label);
  if(!shape||!lens.pixel||altitude+lens.origin[1]<1)return null;
  const [l,t,r,b]=crop.box,unit=size/640,w=r-l,h=b-t;
  if(Math.min(l,t,size-r)<2*unit||Math.min(w,h)<7*unit)return null;
  const [ray,head,foot]=crop.rays,ground=-altitude,above=altitude+lens.origin[1];
  const clipped=b>=size-2*unit,near=-above*Math.hypot(foot[0],foot[2])/foot[1];
  const far=(shape.height-above)*Math.hypot(head[0],head[2])/head[1];
  if((clipped&&(!(far>2)||far>45))||(!clipped&&(!(near>1)||near>65)))return null;
  const horizontal=Math.hypot(ray[0],ray[2]),dx=ray[0]/horizontal,dz=ray[2]/horizontal;
  let best=null;
  function inspect(along,side,cs,sn,yaw){
    const x=lens.origin[0]+dx*along-dz*side,z=lens.origin[2]+dz*along+dx*side;
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
    for(const end of [-.5,.5])for(const flank of [-.5,.5]){
      const ex=x+cs*end*shape.length-sn*flank*shape.width,ez=z+sn*end*shape.length+cs*flank*shape.width;
      for(const y of [ground,ground+shape.height]){
        const p=lens.pixel([ex,y,ez],true);if(!p)return;
        left=Math.min(left,p[0]+.5);right=Math.max(right,p[0]+.5);top=Math.min(top,p[1]+.5);bottom=Math.max(bottom,p[1]+.5);
      }
    }
    if(clipped&&bottom<size-unit*2)return;
    const residual=[(left-l)/w,(right-r)/w,(top-t)/h,(Math.min(size,bottom)-b)/h];
    const worst=Math.max(...residual.map(Math.abs)),cost=residual.reduce((s,v)=>s+v*v,0);
    if(!best||cost<best.cost)best={x,z,along,side,cs,sn,yaw,cost,worst};
  }
  const bearing=Math.atan2(dz,dx);
  for(const yaw of [0,-.20,.20,-.43,.43,-.75,.75,-1.12,1.12,Math.PI/2]){
    const depth=shape.length*Math.abs(Math.cos(yaw))+shape.width*Math.abs(Math.sin(yaw));
    const along=clipped?far-.48*depth:near+.46*depth;
    if(along<1.5)continue;
    const cs=Math.cos(bearing+yaw),sn=Math.sin(bearing+yaw);
    for(const scale of [.93,1,1.07])inspect(along*scale,0,cs,sn,yaw);
  }
  if(!best)return null;
  const seed=best;
  for(const scale of [.965,1,1.035])for(const side of [-.24,0,.24]){
    inspect(seed.along*scale,side*shape.width,seed.cs,seed.sn,seed.yaw);
  }
  if(best.worst>.23||best.cost>.075||best.along>55)return null;
  const base=[best.x,ground,best.z],center=[best.x,ground+shape.height/2,best.z];
  const range=Math.hypot(...center),error=Math.max(.55,best.along*(.045+Math.sqrt(best.cost)*.25));
  return {q:crop.q,interval_m:[Math.max(0,range-error),range+error],measurement:{
    kind:'silhouette',center,foot:base,dimensions:{length:0,width:0,height:shape.height},axisKnown:false,signed:false}};
}

export function locateAxialInstances(crops,lens,size,pose,objects,bearings){
  for(const crop of crops){
    const [l,t,r,b]=crop.box,cx=(l+r)/2,cy=(t+b)/2;
    crop.detector='axial';
    if(crop.cam>=6)crop.physicalCam=crop.cam-4;
    crop.head=[cx,t];crop.foot=[cx,b];crop.origin=lens.origin;
    crop.rays=[[cx,cy],crop.head,crop.foot,[l,cy],[r,cy]].map(p=>lens.directionAt(...p));
    if(crop.rays.some(ray=>!ray))continue;
    const [ray,,,left,right]=crop.rays,cos=Math.min(1,Math.max(-1,left.reduce((v,x,i)=>v+x*right[i],0)));
    crop.widthSlope=2*Math.tan(Math.acos(cos)/2);
    const bearing=Math.atan2(ray[0],-ray[2])*degrees;
    // A clipped shoe or roof can supply a bearing, but it cannot locate a ground contact.
    const clipped=Math.min(l,t,size-r,size-b)<size/640*2;
    let fit=clipped?null:uprightContact(crop,lens.directionAt,lens.origin,pose.height_m);
    if(crop.cam===4&&!fit)fit=frontVehicleContact(crop,lens,size,pose.height_m);
    if(!fit){bearings.push({...crop,bearing_deg:bearing});continue;}
    const p=fit.measurement.center;
    objects.push({cam:crop.cam,label:crop.label,q:crop.q,p,range:Math.hypot(...p),bearing_deg:bearing,
      interval_m:fit.interval_m,measurement:fit.measurement,instance:true,reliable:true,area:crop.area,box:crop.box,
      detectorCrop:crop,surfaceIds:[],groundContact:true,needsConfirmation:crop.q<.58,
      positionKind:crop.label===1?'perspective_foot':crop.label===14?'canine_ground':'perspective_wheels'});
  }
}

export function canLocateBus(obj){
  if(obj.label!==12||obj.measurement?.kind!=='visible'||obj.bodyFit)return true;
  // A bumper and a strip of road paint can both carry the bus semantic label.
  // Without a fitted body or wheel contact, require a metric side of a large vehicle.
  const {length,height}=obj.measurement.dimensions, bus=vehicleShapes.get(12);
  return length>=.52*bus.length&&length<=1.5*bus.length&&height>=.5*bus.height;
}

// The semantic head also labels patches of cars, windows and road surfaces as
// vans. Repeated class pixels alone don't locate a particular vehicle body.
export function canLocateVan(obj){
  return obj.label!==11 || Boolean(obj.instance || obj.groundContact || obj.bodyFit || obj.measurement?.kind==='vehicle');
}

export function locateInstances(crops,lens,size,packed,pose,objects,rgb=null,roadModel=null){
  const bearings=[],assigned=new Map();
  for(const obj of objects){
    if(obj.cam!==crops[0]?.cam||!obj.reliable)continue;
    let best,cost=Infinity;
    for(const crop of crops){
      if(obj.label!==crop.label)continue;
      const score=boxScore(crop,obj,lens);
      if(score<cost){best=crop;cost=score;}
    }
    if(best){if(!assigned.has(best))assigned.set(best,[]);assigned.get(best).push(obj);}
  }
  for(const crop of crops){
    const i=Math.min(size-1,Math.floor(crop.v*size))*size+Math.min(size-1,Math.floor(crop.u*size));
    const ray=lens.direction(i);if(!ray)continue;
    const bearing=Math.atan2(ray[0],-ray[2])*degrees;
    const sample=(u,v)=>lens.direction(Math.min(size-1,Math.max(0,Math.floor(v)))*size+
      Math.min(size-1,Math.max(0,Math.floor(u))));
    const [l,t,r,b]=crop.box;
    crop.rays=[ray,sample((l+r)/2,t),sample((l+r)/2,b),sample(l,(t+b)/2),sample(r,(t+b)/2)].filter(Boolean);
    crop.origin=lens.origin;
    crop.appearance=outlineAppearance(crop,size,packed,rgb);
    const roadClass=roadModel?.classes?.[crop.label];
    const horizon=crop.detector==='horizon';
    let fitted=roadClass&&!horizon?rangeRoadUser(roadUserObservation(crop,lens,size,packed,pose,
      roadClass.feature_count>24||roadClass.contour_calibration?.feature_count>24),
      roadModel,pose.height_m):null;
    let source='road_user_optical';
    if(crop.optical){
      const g=crop.optical,centreRay=sample(g.u*size,g.v*size);
      if(centreRay){
        const center=centreRay.map((v,k)=>lens.origin[k]+v*g.d);
        crop.opticalCenter=center;
        fitted={q:crop.q,interval_m:[Math.max(0,g.d-g.error),g.d+g.error],
          measurement:{kind:'optical_extent',center,dimensions:{length:g.breadth,width:0,height:g.height},
            yaw:Math.atan2(centreRay[2],-centreRay[0]),axisKnown:false,signed:false}};
        source='street_centre';
      }
    }
    let contact=uprightContact(crop,lens.directionAt??sample,lens.origin,pose.height_m);
    if(crop.label===14&&!contact){
      // A raw fisheye rectangle need not be upright. Intersect its central
      // optical ray at half a dog's representative height and reject boxes
      // whose measured angular extent is incompatible with a dog.
      const horizontal=Math.hypot(ray[0],ray[2]),drop=pose.height_m+lens.origin[1]-.32;
      const d=-drop/ray[1],span=Math.max(crop.width,crop.height)*3.42*d;
      if(drop>.4&&ray[1]<-.16&&d>1&&d<34&&span>.28&&span<1.55){
        const center=ray.map((v,k)=>lens.origin[k]+v*d),error=.20+.13*horizontal/-ray[1];
        contact={q:crop.q,interval_m:[Math.max(0,d-error),d+error],
          measurement:{kind:'silhouette',center,dimensions:{length:0,width:0,height:.64},axisKnown:false,signed:false}};
      }
    }
    const standing=contact&&(!crop.optical?.calibrated||crop.label===1)?contact:null;
    if(standing){fitted=standing;source=crop.label===14?'canine_ground':crop.label===1?'perspective_foot':'perspective_wheels';}
    const matches=assigned.get(crop);
    if(matches?.length){
      if(!fitted){
        for(const obj of matches){obj.instance=true;obj.detectorCrop=crop;}
        continue;
      }
      const center=fitted.measurement.center;
      const gap=obj=>Math.hypot(...(obj.measurement?.center??obj.p).map((v,k)=>v-center[k]));
      const ranked=matches.slice().sort((a,b)=>Number(b.measurement?.kind==='vehicle')-
        Number(a.measurement?.kind==='vehicle')||gap(a)-gap(b));
      const main=ranked[0],estimate=fitted.interval_m;
      main.instance=true;main.detectorCrop=crop;
      if(main.measurement?.kind!=='vehicle'&&(standing||gap(main)>Math.max(.45,(estimate[1]-estimate[0])/2))){
        main.measurement={...fitted.measurement,colour:main.measurement?.colour};
        main.p=center;main.range=Math.hypot(...center);main.positionKind=source;
        main.interval_m=estimate;main.groundContact=Boolean(standing);main.q=fitted.q;
      }
      // A single verified outline often splits into a head, torso and a pavement
      // proposal at incompatible depths. Keep separately resolved large silhouettes.
      for(const part of ranked.slice(1)){
        const dims=part.measurement?.dimensions,whole=fitted.measurement.dimensions;
        if(part.measurement?.kind==='vehicle'||!dims||dims.height>.72*whole.height&&dims.length>.65*whole.length)continue;
        part.reliable=false;
        main.surfaceIds.push(...(part.surfaceIds??[]));
        part.surfaceIds=[];
      }
      continue;
    }
    // Weak fisheye proposals can cover a bus side or roof without its wheels.
    // Keep an unsupported box as a bearing until calibrated range or another lens locates it.
    let grounded=standing||horizon||crop.label===3||crop.label===14||crop.detector==='bus_proposal'?null:groundPosition(crop,lens,size,packed,pose,rgb);
    const calibratedError=crop.optical?.calibrated?crop.optical.error:
      source==='road_user_optical'&&roadModel?.classes?.[crop.label]?.lateral_center?
        fitted?.range_error_p90_m:null;
    if(grounded&&fitted&&calibratedError!=null){
      const gap=Math.hypot(...grounded.center.map((v,k)=>v-fitted.measurement.center[k]));
      if(gap>Math.max(.55,Math.min(1.5,calibratedError))){
        fitted.measurement.colour=grounded.colour;
        grounded=null;
      }
    }
    const measurement=grounded??fitted?.measurement;
    if(measurement){
      const p=measurement.center;
      const obs={cam:crop.cam,label:crop.label,p,range:Math.hypot(...p),q:grounded?crop.q:fitted.q,box:crop.box,measurement,
        interval_m:grounded?undefined:fitted.interval_m,area:crop.area,surfaceIds:[],groundContact:Boolean(grounded||standing),instance:true,
        detectorCrop:crop,positionKind:grounded?'ground_silhouette':source,reliable:true,bearing_deg:bearing,
        needsConfirmation:crop.detector==='horizon'&&Math.hypot(...p)>27&&crop.q<.58};
      objects.push(obs);
    }else bearings.push({...crop,bearing_deg:bearing});
  }
  return bearings;
}

export function sameLensDetection(a,b,distance,project){
  if(!a||!b||a.label!==b.label)return false;
  if(a.cam===b.cam)return a===b;
  if(!project||!a.rays?.length||!b.rays?.length)return false;
  const contains=(src,dest)=>{
    const [l,t,r,b]=dest.box,margin=1.5;
    let inside=0,center=false;
    src.rays.forEach((ray,i)=>{
      const p=project(dest.cam,ray.map((v,k)=>src.origin[k]+v*distance));
      if(p&&p[0]>=l-margin&&p[0]<=r+margin&&p[1]>=t-margin&&p[1]<=b+margin){
        inside++;if(i===0)center=true;
      }
    });
    return center&&inside>=3;
  };
  if(contains(a,b)&&contains(b,a))return true;
  if(a.label===1&&(a.detector==='person_proposal'||b.detector==='person_proposal')){
    // An upright pedestrian in a side lens may run diagonally across the lower
    // image. Compare its projected angular extent in both directions.
    const agrees=(src,dest)=>{
      const points=src.rays.map(ray=>project(dest.cam,ray.map((v,k)=>src.origin[k]+v*distance)));
      if(points.length!==5||points.some(p=>!p))return false;
      const [l,t,r,b]=dest.box,[x,y]=points[0],w=r-l,h=b-t;
      if(Math.abs(x-(l+r)/2)>.22*w||Math.abs(y-(t+b)/2)>.22*h)return false;
      const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
      const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
      const intersection=Math.max(0,Math.min(r,right)-Math.max(l,left))*Math.max(0,Math.min(b,bottom)-Math.max(t,top));
      return intersection>.35*(w*h+(right-left)*(bottom-top)-intersection);
    };
    return agrees(a,b)&&agrees(b,a);
  }
  if(![2,11,12].includes(a.label)||!a.optical?.calibrated||!b.optical?.calibrated||!a.opticalCenter||!b.opticalCenter)return false;
  // A rectangular crop on the rim can become a curved outline in a side lens.
  // Check the estimated physical centre in both lenses and their empirical range intervals.
  const nearCentre=(src,dest)=>{
    const pixel=project(dest.cam,src.opticalCenter);
    if(!pixel)return false;
    const [l,t,r,b]=dest.box;
    const measuredX=dest.optical.u*(r-l)/dest.width,measuredY=dest.optical.v*(b-t)/dest.height;
    return Math.hypot((pixel[0]-measuredX)/(r-l),(pixel[1]-measuredY)/(b-t))<.42;
  };
  return Math.abs(a.optical.d-b.optical.d)<=a.optical.error+b.optical.error&&nearCentre(a,b)&&nearCentre(b,a);
}

// A distant range assigned to a sliver of the same outline can put a second
// full-size model on the road. Associate its optical support before tracking.
export function reconcileRoadFragments(objects,lenses,size,height){
  const anchors=objects.filter(o=>o.reliable&&o.instance&&o.measurement&&o.detectorCrops.length);
  // A ground-contact region has actual foreground pixels even when its
  // monocular depth differs from an outline in a second lens. Reject competing
  // owners on either side before absorbing these pixels into the instance.
  const contactMatches=new Map();
  for(const part of objects){
    if(part.label!==1||!part.reliable||part.instance||!part.groundContact||!part.contactSamples?.length)continue;
    const candidates=anchors.filter(a=>{
      if(a.label!==1||Math.hypot(...a.measurement.center.map((v,i)=>v-part.p[i]))>
          Math.min(4.5,.75+.42*Math.min(part.range,a.range)))return false;
      return a.detectorCrops.some(crop=>{
        if(crop.cam===part.cam)return false;
        const [l,t,r,b]=crop.box,lens=lenses[crop.cam];
        let hits=0,central=0;
        for(const p of part.contactSamples){
          const uv=lens.pixel(p);
          if(!uv||uv[0]<l-1||uv[0]>r+1||uv[1]<t-1||uv[1]>b+1)continue;
          hits++;
          if(Math.abs(2*uv[0]-r-l)<=.7*(r-l)&&Math.abs(2*uv[1]-t-b)<=.7*(b-t))central++;
        }
        return hits>=.75*part.contactSamples.length&&central>=.2*part.contactSamples.length;
      });
    });
    if(candidates.length!==1)continue;
    const owner=candidates[0];
    if(!contactMatches.has(owner))contactMatches.set(owner,[]);
    contactMatches.get(owner).push(part);
  }
  for(const [owner,parts] of contactMatches)for(const part of parts){
    if(parts.some(p=>p!==part&&p.cam===part.cam))continue;
    owner.cameras.add(part.cam);
    owner.surfaceIds.push(...part.surfaceIds);
    part.reliable=false;
    part.positionKind='outline_fragment';
  }
  for(const part of objects){
    if(!part.reliable||part.instance||part.groundContact||part.measurement?.kind!=='visible'||
        ![1,2,9,11,12].includes(part.label)||!part.box)continue;
    const g=part.measurement,d=g.dimensions;
    const candidates=anchors.filter(a=>{
      if(a.label!==part.label||g===a.measurement)return false;
      const whole=a.measurement.dimensions;
      if(d.height>.68*whole.height&&d.length>.55*whole.length)return false;
      const lens=lenses[part.cam],dist=Math.hypot(...a.measurement.center.map((v,i)=>v-lens.origin[i]));
      return a.detectorCrops.some(crop=>{
        const [l,t,r,b]=crop.box,[x,y,u,v]=part.box;
        let hits=0,n=0,center=false;
        for(const h of [.1,.5,.9])for(const k of [.1,.5,.9]){
          const ray=lens.direction(Math.round(y+k*(v-y))*size+Math.round(x+h*(u-x)));
          if(!ray)continue;
          n++;
          const uv=lenses[crop.cam].pixel(ray.map((a,i)=>lens.origin[i]+dist*a));
          if(uv&&uv[0]>=l-1&&uv[0]<=r+1&&uv[1]>=t-1&&uv[1]<=b+1){
            hits++;if(h===.5&&k===.5)center=true;
          }
        }
        return center&&n>=5&&hits/n>=.75;
      });
    });
    const pavement=g.center[1]+height+d.height/2<.28&&d.height<.26;
    // A bicycle wheel or a partially hidden bumper may be the only visible
    // part. The large-vehicle ambiguity applies when a bus outline is present.
    const busInView=part.label===12&&anchors.some(a=>a.label===12);
    if(candidates.length===1){
      const a=candidates[0];for(const cam of part.cameras)a.cameras.add(cam);
      if(Math.hypot(...g.center.map((v,i)=>v-a.measurement.center[i]))<Math.max(.6,.12*a.range)){
        a.surfaceIds.push(...part.surfaceIds);
      }
      part.reliable=false;part.positionKind='outline_fragment';
    }else if(!candidates.length&&pavement&&(part.label===1||busInView)){
      part.reliable=false;part.positionKind='road_surface_fragment';
    }else if(busInView&&d.height<vehicleShapes.get(part.label).height*.5){
      part.needsConfirmation=true;
    }
  }
}
