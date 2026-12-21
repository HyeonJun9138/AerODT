// Metric envelopes of the representative campus assets, in their native +Z orientation.
export const vehicleShapes = new Map([
  [2, {file:'parked_sedan_near', width:2.10, height:1.45, length:4.91}],
  [11, {file:'delivery_van', width:2.46, height:2.55, length:5.95}],
  [12, {file:'city_bus', width:2.89, height:3.10, length:12.40}],
]);

const sedanEnvelope=[
  [-.46,.32,.39],[-.32,.49,.49],[.11,.48,.47],[.50,.25,.39],
];

// Fit the projected lower edge and horizontal centre together. In the
// calibrated lens, each image coordinate is a plane through the lens origin.
export function fitParkedLowerEdge(crop,centre,axialYaw){
  const {box,camera,axisYaw}=crop,[left,top,right,bottom]=box;
  if(Math.min(right-left,bottom-top)<12||crop.clipped||crop.weak||crop.q<.21)return null;
  const relative=centre.map((value,i)=>value-camera.origin[i]);
  const range=Math.hypot(relative[0],relative[2]);
  if(range<6||range>43)return null;
  const known=Number.isFinite(axisYaw)||Number.isFinite(axialYaw);
  const yaw=axisYaw??(known?axialYaw:0);
  const sine=Math.sin(yaw),cosine=Math.cos(yaw),{width,height,length}=vehicleShapes.get(2);
  const factor=(bottom/320-1)*camera.tangent;
  const floor=camera.up.map((value,i)=>value+factor*camera.axis[i]);
  const lower=Math.min(...sedanEnvelope.map(([rise,along,across])=>
    rise*height*floor[1]-(known?Math.abs(floor[0]*sine+floor[2]*cosine)*length*along+
      Math.abs(floor[0]*cosine-floor[2]*sine)*width*across:
      (2/Math.PI)*(length*along+width*across)*Math.hypot(floor[0],floor[2]))));
  const horizontal=u=>camera.right.map((value,i)=>value-(u/320-1)*camera.tangent*camera.axis[i]);
  const reportedU=640*crop.uv[0],boxU=(left+right)*.5;
  let xx=.027,xz=0,zz=.027,rhsX=.027*relative[0],rhsZ=.027*relative[2];
  for(const [plane,offset,weight] of [[floor,-lower,1.5],[horizontal(reportedU),0,1.1],[horizontal(boxU),0,.16]]){
    const [x,y,z]=plane,rhs=offset-y*relative[1];
    xx+=weight*x*x;
    xz+=weight*x*z;
    zz+=weight*z*z;
    rhsX+=weight*x*rhs;
    rhsZ+=weight*z*rhs;
  }
  const det=xx*zz-xz*xz;
  if(det<.0005)return null;
  const dx=(zz*rhsX-xz*rhsZ)/det-relative[0],dz=(xx*rhsZ-xz*rhsX)/det-relative[2];
  const gain=.84*Math.min(1,5.5/Math.max(.01,Math.hypot(dx,dz)));
  return [gain*dx,0,gain*dz];
}

// Fit the bus envelope to the visible edges of a calibrated wide-angle box.
// Keep the search local because an occluded bus can cast a much smaller box.
export function fitWideBusCentre(crop,centre){
  const {box,camera,axisYaw,axisStrength,q}=crop;
  const [l,t,r,b]=box.map(x=>x/640);
  const width=r-l,height=b-t;
  if(crop.clipped||crop.weak||q<.29||axisStrength<.41||!Number.isFinite(axisYaw)||width<.028||height<.028)return null;
  const shape=vehicleShapes.get(12);
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cs=Math.cos(axisYaw),sn=Math.sin(axisYaw);
  const corners=[];
  for(const along of [-shape.length/2,shape.length/2]){
    for(const across of [-shape.width/2,shape.width/2]){
      for(const y of [-shape.height/2,shape.height/2]){
        const vertex=[along*sn+across*cs,y,along*cs-across*sn];
        corners.push([dot(vertex,camera.axis),dot(vertex,camera.right),dot(vertex,camera.up)]);
      }
    }
  }
  const sx=Math.max(.025,width*.50),sy=Math.max(.025,height*.50);
  const scale=.5/camera.tangent;
  const error=(x,z)=>{
    const anchor=[x-camera.origin[0],centre[1]-camera.origin[1],z-camera.origin[2]];
    const depth=dot(anchor,camera.axis),side=dot(anchor,camera.right),vertical=dot(anchor,camera.up);
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const [da,dr,du] of corners){
      if(depth+da<.25)return Infinity;
      const f=scale/(depth+da),u=.5+(side+dr)*f,v=.5-(vertical+du)*f;
      left=Math.min(left,u);right=Math.max(right,u);
      top=Math.min(top,v);bottom=Math.max(bottom,v);
    }
    return ((left-l)/sx)**2+((right-r)/sx)**2+((top-t)/sy)**2+((bottom-b)/sy)**2+
      .030*((x-centre[0])**2+(z-centre[2])**2);
  };
  let [x,,z]=centre;
  const initial=error(x,z);
  if(!Number.isFinite(initial)||initial<.038)return null;
  let best=initial;
  for(const step of [1.4,.70,.35,.175]){
    let nextX=x,nextZ=z;
    for(const [dx,dz] of [[step,0],[-step,0],[0,step],[0,-step],[step,step],[-step,step],[step,-step],[-step,-step]]){
      const candidateX=x+dx,candidateZ=z+dz;
      if(Math.hypot(candidateX-centre[0],candidateZ-centre[2])>3.6)continue;
      const score=error(candidateX,candidateZ);
      if(score<best){best=score;nextX=candidateX;nextZ=candidateZ;}
    }
    x=nextX;z=nextZ;
  }
  if(best>.48||best>initial*.80)return null;
  return [centre[0]+.87*(x-centre[0]),centre[1],centre[2]+.87*(z-centre[2])];
}

function extent(points, x, z) {
  const values=points.map(p=>x*p[0]+z*p[1]).sort((a,b)=>a-b);
  return [values[Math.floor(.02*values.length)],values[Math.floor(.98*(values.length-1))]];
}

// First intersection of a calibrated optical ray and a level, oriented vehicle envelope.
function frontRange(origin, ray, x, z, cs, sn, ground, shape) {
  const dx=origin[0]-x, dz=origin[2]-z;
  const local=[cs*dx-sn*dz,origin[1]-ground-shape.height/2,sn*dx+cs*dz];
  const dir=[cs*ray[0]-sn*ray[2],ray[1],sn*ray[0]+cs*ray[2]];
  const half=[shape.width/2,shape.height/2,shape.length/2];
  let near=0,far=Infinity;
  for(let k=0;k<3;k++){
    if(Math.abs(dir[k])<1e-7){if(Math.abs(local[k])>half[k])return 0;continue;}
    const a=(-half[k]-local[k])/dir[k],b=(half[k]-local[k])/dir[k];
    near=Math.max(near,Math.min(a,b));far=Math.min(far,Math.max(a,b));
    if(far<=near)return 0;
  }
  return near;
}

// Use the classified bus and unoccluded road/sky pixels inside the detector crop.
// A rectangle alone cannot distinguish its near bumper from the middle of a long side.
function busSupport(crops,lenses,atlas,size){
  const views=[];
  for(const crop of crops){
    if(crop.cam>=4)continue;
    const lens=lenses[crop.cam];
    if(!lens.direction||!lens.origin)continue;
    const [l,t,r,b]=crop.box, w=r-l,h=b-t;
    // Small distant boxes provide too few independent cross-sections at mask resolution.
    if(Math.max(w,h)<40||Math.min(w,h)<20)continue;
    const fg=[],bg=[],ox=crop.cam%2*size,oy=Math.floor(crop.cam/2)*size;
    const dx=Math.max(1,Math.ceil(w/15)),dy=Math.max(1,Math.ceil(h/13));
    for(let y=Math.max(0,Math.floor(t));y<=Math.min(size-1,b);y+=dy){
      for(let x=Math.max(0,Math.floor(l));x<=Math.min(size-1,r);x+=dx){
        const k=4*((oy+y)*2*size+ox+x),label=atlas[k];
        if(atlas[k+2]<166||!(label===12||label===6||label===7||label===10))continue;
        const ray=lens.direction(y*size+x);
        if(ray)(label===12?fg:bg).push(ray);
      }
    }
    if(fg.length>=12&&bg.length>=8)views.push({origin:lens.origin,fg,bg});
  }
  return views;
}

function refineBusSilhouette(fit,views,altitude,shape){
  if(!views.length)return fit;
  const initial=fit.center;
  function cost(x,z,yaw){
    const c=Math.cos(yaw),s=Math.sin(yaw);
    let score=0;
    for(const {origin,fg,bg} of views){
      let hit=0,spill=0;
      for(const ray of fg)if(frontRange(origin,ray,x,z,c,s,-altitude,shape))hit++;
      for(const ray of bg)if(frontRange(origin,ray,x,z,c,s,-altitude,shape))spill++;
      score+=1-hit/(fg.length+spill);
    }
    return score/views.length+.04*((x-initial[0])**2+(z-initial[2])**2)+.25*(yaw-fit.yaw)**2;
  }
  let [x,,z]=initial,yaw=fit.yaw,score=cost(x,z,yaw);
  for(const step of [.8,.4,.2]){
    for(let n=0;n<3;n++){
      let best=null;
      for(const [a,b,r] of [[step,0,0],[-step,0,0],[0,step,0],[0,-step,0],[0,0,step*.16],[0,0,-step*.16]]){
        const candidate=cost(x+a,z+b,yaw+r);
        if(candidate<score){score=candidate;best=[x+a,z+b,yaw+r];}
      }
      if(!best)break;
      [x,z,yaw]=best;
    }
  }
  return {...fit,center:[x,initial[1],z],yaw};
}

// Fit an upright representative body to the detected outlines in their calibrated lenses.
// The measured surface stays available for tracking, even when it is only a bus side.
export function fitOutlineBody(label, surface, crops, lenses, altitude, axis, centreError=null,atlas=null,size=0) {
  const shape=vehicleShapes.get(label);
  if(!shape||!(altitude>0)||!crops.length)return null;
  const usable=crops.filter(c=>c.detector&&c.box&&lenses[c.cam]);
  if(!usable.length)return null;
  const halfW=shape.width/2,halfL=shape.length/2;
  const error=(x,z,yaw)=>{
    const shift=Math.hypot(x-surface[0],z-surface[2]);
    if(shift>halfL+1)return Infinity;
    const sn=Math.sin(yaw),cs=Math.cos(yaw);
    let sum=0;
    for(const crop of usable){
      const [l,t,r,b]=crop.box,width=r-l,height=b-t;
      if(width<6||height<6)return Infinity;
      const lens=lenses[crop.cam];
      let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,seen=0;
      for(const along of [-halfL,0,halfL])for(const across of [-halfW,halfW]){
        const px=x+along*sn+across*cs,pz=z+along*cs-across*sn;
        for(const py of [-altitude,shape.height-altitude]){
          const uv=lens.pixel([px,py,pz]);
          if(!uv)continue;
          seen++;
          left=Math.min(left,uv[0]);right=Math.max(right,uv[0]);
          top=Math.min(top,uv[1]);bottom=Math.max(bottom,uv[1]);
        }
      }
      if(seen<9)return Infinity;
      sum+=((l-left)/width)**2+((r-right)/width)**2+((t-top)/height)**2+((b-bottom)/height)**2;
    }
    return sum/usable.length+.0006*shift**2;
  };
  let best=null;
  const seeds=Number.isFinite(axis)?[axis,axis+.35,axis-.35]:
    [0,Math.PI/4,Math.PI/2,3*Math.PI/4];
  for(const start of seeds){
    let x=surface[0],z=surface[2],yaw=start,cost=error(x,z,yaw);
    for(const step of [2,1,.5,.25]){
      for(let pass=0;pass<4;pass++){
        let next=null;
        for(const [dx,dz,angle] of [[step,0,0],[-step,0,0],[0,step,0],[0,-step,0],[0,0,step*.15],[0,0,-step*.15]]){
          const score=error(x+dx,z+dz,yaw+angle);
          if(score<cost){cost=score;next=[x+dx,z+dz,yaw+angle];}
        }
        if(!next)break;
        [x,z,yaw]=next;
      }
    }
    if(Number.isFinite(cost)&&(!best||cost<best.cost))best={center:[x,shape.height/2-altitude,z],yaw,cost};
  }
  // Gate set on held-out calibration flights. The score combines normalized image-edge
  // residuals with a displacement penalty relative to the observed surface.
  const limit=label===12?.05:.20;
  if(!best||best.cost>limit)return null;
  if(label===12&&Number.isFinite(centreError)&&centreError>0){
    // A long bus can slide along the viewing ray and still fit a small image box.
    // An independently ranged body centre constrains that ambiguous displacement.
    const span=Math.max(...usable.map(c=>Math.max(c.box[2]-c.box[0],c.box[3]-c.box[1])));
    const range=Math.hypot(surface[0],surface[2]);
    const outlineError=shape.width*.35+range*2/span+shape.length*Math.sqrt(best.cost);
    const weight=outlineError**2/(outlineError**2+centreError**2);
    for(const k of [0,2])best.center[k]+=(surface[k]-best.center[k])*weight;
  }
  return label===12&&atlas?refineBusSilhouette(best,busSupport(usable,lenses,atlas,size),altitude,shape):best;
}

export function sameVehicleSurface(frame,component,fit){
  const shape=fit.dimensions??vehicleShapes.get(component.label),{center,yaw}=fit,sn=Math.sin(yaw),cs=Math.cos(yaw);
  const pixels=component.pixels,step=Math.max(1,Math.floor(pixels.length/72));
  let count=0,agree=0;
  for(let j=0;j<pixels.length;j+=step){
    const pixel=pixels[j],ray=frame.direction(pixel);
    if(!ray)continue;
    count++;
    const expected=frontRange(frame.origin,ray,center[0],center[2],cs,sn,center[1],shape);
    if(expected&&Math.abs(expected-frame.ranges[pixel])<Math.max(1.1,.22*expected))agree++;
  }
  return count>=10&&agree>=.72*count;
}

// On a light roof, a dark transverse windscreen supplies a heading cue at rest.
// Similar ends or a dark vehicle leave the direction unresolved.
function windscreenHeading(points,fit,shape){
  const s=Math.sin(fit.yaw),c=Math.cos(fit.yaw),bins=[[],[],[]];
  for(const [px,pz,value] of points){
    if(!Number.isFinite(value))continue;
    const x=px-fit.center[0],z=pz-fit.center[2],along=(s*x+c*z)/shape.length;
    if(Math.abs(c*x-s*z)>.30*shape.width||Math.abs(along)>.47)continue;
    bins[along<-.17?0:along>.17?2:1].push(value);
  }
  if(bins.some(b=>b.length<6))return false;
  const [rear,roof,front]=bins.map((b,i)=>b.sort((x,y)=>x-y)[Math.floor((i===1?.58:.23)*b.length)]);
  if(roof<.42||roof-Math.min(front,rear)<.24||Math.abs(rear-front)<.20)return false;
  if(rear<front)fit.yaw+=Math.PI;
  return true;
}

export function fitCameraVehicle(frame,component,side,height) {
  const shape=vehicleShapes.get(component.label),pixels=component.pixels;
  if(!shape||!frame.direction||!(height>shape.height+.6)||pixels.length<36)return null;
  const ground=-height,origin=frame.origin,points=[];
  let x0=side,x1=-1,y0=side,y1=-1;
  const sampling=Math.max(1,Math.floor(pixels.length/160));
  for(let i=0;i<pixels.length;i++){
    const pixel=pixels[i],u=pixel%side,v=Math.floor(pixel/side);
    x0=Math.min(x0,u);x1=Math.max(x1,u);y0=Math.min(y0,v);y1=Math.max(y1,v);
    if(i%sampling)continue;
    const ray=frame.direction(pixel);
    if(!ray||ray[1]>-.25)continue;
    const t=(ground+.78*shape.height-origin[1])/ray[1],range=frame.ranges[pixel];
    if(Math.abs(t-range)>Math.max(2,.32*range))continue;
    points.push([origin[0]+t*ray[0],origin[2]+t*ray[2],frame.luminance?.(pixel)]);
  }
  if(points.length<24)return null;
  const mean=points.reduce(([a,b],[x,z])=>[a+x/points.length,b+z/points.length],[0,0]);
  let xx=0,xz=0,zz=0;
  for(const p of points){
    const x=p[0]-mean[0],z=p[1]-mean[1];xx+=x*x;xz+=x*z;zz+=z*z;
  }
  // The longitudinal axis alone cannot tell the front from the rear.
  const yaw=.5*Math.atan2(2*xz,zz-xx),sn=Math.sin(yaw),cs=Math.cos(yaw);
  const along=extent(points,sn,cs),across=extent(points,cs,-sn);
  const length=along[1]-along[0],width=across[1]-across[0];
  if(length<shape.length*.47||length>shape.length*1.55||
     width<shape.width*.42||width>shape.width*1.65||length<1.32*width)return null;
  const midL=(along[0]+along[1])/2,midW=(across[0]+across[1])/2;
  const mask=new Set(pixels),samples=[];
  const pad=Math.max(3,Math.ceil(.24*Math.max(x1-x0,y1-y0)));
  const stride=Math.max(1,Math.floor(Math.max(x1-x0,y1-y0)/22));
  for(let v=Math.max(0,y0-pad);v<=Math.min(side-1,y1+pad);v+=stride){
    for(let u=Math.max(0,x0-pad);u<=Math.min(side-1,x1+pad);u+=stride){
      const pixel=v*side+u,ray=frame.direction(pixel);
      if(ray)samples.push({ray,range:mask.has(pixel)?frame.ranges[pixel]:0});
    }
  }
  const roof=[];
  for(let i=0;i<pixels.length;i+=sampling){
    const px=pixels[i],ray=frame.direction(px);
    if(ray)roof.push(origin[1]+frame.ranges[px]*ray[1]-ground);
  }
  roof.sort((a,b)=>a-b);
  const bounded=(value,prior)=>Math.max(.55*prior,Math.min(1.55*prior,value));
  const observed={length:bounded(length*1.06,shape.length),width:bounded(width*1.06,shape.width),
    height:bounded(roof[Math.floor(.86*roof.length)],shape.height)};
  let best=null;
  function evaluate(x,z,angle,dimensions){
    const s=Math.sin(angle),c=Math.cos(angle);
    let hits=0,union=0,positive=0,agree=0,depthError=0;
    for(const {ray,range} of samples){
      const predicted=frontRange(origin,ray,x,z,c,s,ground,dimensions);
      if(!range&&!predicted)continue;
      union++;
      if(range)positive++;
      if(range&&predicted){
        hits++;depthError+=Math.abs(range-predicted);
        if(Math.abs(range-predicted)<=Math.max(1.1,.22*range))agree++;
      }
    }
    if(hits<18||hits<.66*positive||agree<.72*hits)return;
    const iou=hits/union,error=depthError/hits,score=iou-.07*Math.min(3,error);
    if(iou>=.50&&(!best||score>best.score)){
      best={center:[x,ground,z],yaw:angle,dimensions:{length:dimensions.length,width:dimensions.width,height:dimensions.height},
        iou,error,score,samples:hits};
    }
  }
  for(const delta of [-.13,0,.13]){
    const angle=yaw+delta;
    for(const shiftL of [-.12,0,.12])for(const shiftW of [-.16,0,.16]){
      const l=midL+shiftL*shape.length,w=midW+shiftW*shape.width;
      const x=l*sn+w*cs,z=l*cs-w*sn;
      evaluate(x,z,angle,observed);
      evaluate(x,z,angle,shape);
    }
  }
  if(best){
    for(const key of ['height','length','width']){
      const {center,yaw,dimensions}=best;
      for(const value of [observed[key],dimensions[key]*.91,dimensions[key]*1.09]){
        evaluate(center[0],center[2],yaw,{...dimensions,[key]:bounded(value,shape[key])});
      }
    }
    best.windscreen=component.label!==12&&windscreenHeading(points,best,best.dimensions);
  }
  return best;
}
