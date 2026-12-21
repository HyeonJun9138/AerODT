// Measure the image rectangle in gravity-aligned coordinates. Optical range predictions
// and a calibrated detector supply independent evidence when the feet occupy very few pixels.
const metres=Float32Array.from({length:256},(_,i)=>Math.expm1(i*Math.log(129)/255));
const median=(values,q=.5)=>values.length?values[Math.floor((values.length-1)*q)]:0;
const sort=values=>values.sort((a,b)=>a-b);

export function roadUserObservation(crop,lens,size,packed,pose,measureBusContour=true){
  const [left,top,right,bottom]=crop.box,w=right-left,h=bottom-top;
  if(w<2||h<2||!(pose.height_m>0))return null;
  const index=(x,y)=>Math.min(size-1,Math.max(0,Math.floor(y)))*size+
    Math.min(size-1,Math.max(0,Math.floor(x)));
  const ray=lens.direction(index(left+w/2,top+h/2));
  if(!ray)return null;
  const horizontal=Math.hypot(ray[0],ray[2]);
  if(horizontal<.17)return null;
  const nx=ray[0]/horizontal,nz=ray[2]/horizontal;
  const vertical=[],lateral=[];
  for(let iy=0;iy<=4;iy++)for(let ix=0;ix<=4;ix++){
    if(ix!==0&&ix!==4&&iy!==0&&iy!==4)continue;
    const edge=lens.direction(index(left+w*ix/4,top+h*iy/4));
    if(!edge)continue;
    const forward=nx*edge[0]+nz*edge[2];
    if(forward<.13)continue;
    vertical.push(-edge[1]/forward);lateral.push((nz*edge[0]-nx*edge[2])/forward);
  }
  if(vertical.length<6)return null;
  sort(vertical);sort(lateral);
  const foot=vertical.at(-1),head=vertical[0],breadth=lateral.at(-1)-lateral[0];
  if(!(foot>head&&breadth>0))return null;
  const ox=crop.cam%2*size,oy=Math.floor(crop.cam/2)*size;
  const depths=[],foreground=[],ground=[],confidence=[];
  // A long vehicle seen obliquely often occupies only one side of its rectangle.
  // Use the measured vehicle pixels in the gravity-aligned horizontal frame.
  const bus=measureBusContour&&crop.label===12,sideAngles=[],sideDepth=[[],[]],vehicleHeights=[];
  let count=0,agree=0;
  const altitude=pose.height_m+lens.origin[1];
  if(!(altitude>0&&Number.isFinite(altitude)))return null;
  // Sample the whole rectangle and a surrounding ring with bounded work for near objects.
  const dx=Math.max(1,Math.ceil(w/16)),dy=Math.max(1,Math.ceil(h/16));
  for(let y=Math.max(0,Math.floor(top-h*.24));y<=Math.min(size-1,bottom+h*.24);y+=dy){
    for(let x=Math.max(0,Math.floor(left-w*.24));x<=Math.min(size-1,right+w*.24);x+=dx){
      const at=4*((oy+y)*2*size+ox+x),d=metres[packed[at+1]],q=packed[at+2]/255;
      const inside=x>=left&&x<=right&&y>=top&&y<=bottom;
      if(inside){
        count++;
        if(q>.3&&d>.3)depths.push(d);
        if(packed[at]===crop.label&&q>.3){foreground.push(d);confidence.push(q);}
        if(bus&&q>.3&&d>.3&&(packed[at]===2||packed[at]===11||packed[at]===12)){
          const v=lens.direction(y*size+x),forward=v&&nx*v[0]+nz*v[2];
          if(forward>.13){
            const side=(nz*v[0]-nx*v[2])/forward;
            sideAngles.push(side/breadth);
            sideDepth[Number(side>=0)].push(d);
            vehicleHeights.push(altitude+v[1]*d);
          }
        }
      }else if((packed[at]===6||packed[at]===10)&&q>=.58){
        const v=lens.direction(y*size+x);
        if(!v||v[1]>=-.035)continue;
        const contact=-altitude/v[1];
        ground.push(d);
        if(Math.abs(d-contact)<Math.max(.8,.23*contact))agree++;
      }
    }
  }
  [depths,foreground,ground,confidence].forEach(sort);
  const base=Math.max(1,Math.min(40,altitude/(Math.max(.055,foot)*horizontal)));
  const features=[crop.q,crop.cam,Math.log1p(w),Math.log1p(h),Math.log(w/h),ray[1],
    Math.hypot(crop.u-.5,crop.v-.5)*2,foot,head,breadth,foot-head,
    Math.log1p(altitude),Math.log(base),vertical.length/16,foreground.length/Math.max(1,count),
    median(confidence),Math.log1p(median(foreground)),Math.log1p(median(foreground,.2)),
    Math.log1p(median(depths,.2)),Math.log1p(median(depths)),Math.log1p(median(depths,.8)),
    Math.log1p(median(ground)),agree/Math.max(1,ground.length),ground.length/Math.max(1,count)];
  if(bus){
    [sideAngles,...sideDepth,vehicleHeights].forEach(sort);
    features.push(2*crop.u-1,2*crop.v-1,lateral[0]/breadth,lateral.at(-1)/breadth,
      sideAngles.length/Math.max(1,count),median(sideAngles),median(sideAngles,.15),median(sideAngles,.85),
      sideDepth[0].length/Math.max(1,sideAngles.length),
      Math.log1p(median(sideDepth[0])),Math.log1p(median(sideDepth[1])),
      median(vehicleHeights,.15),median(vehicleHeights,.85));
  }
  return {features,ray,origin:lens.origin,base,cam:crop.cam,label:crop.label,box:crop.box,proposalRun:crop.proposalRun};
}

// A leaf begins with -1. This representation supports the scalar probability model
// and the joint range/vertical-centre/visible-size model with the same traversal.
function forestValue(forest,features){
  let sum;
  for(const tree of forest){
    let node=tree[0];
    while(node[0]>=0)node=tree[features[node[0]]<=node[1]?node[2]:node[3]];
    if(!sum)sum=new Array(node.length-1).fill(0);
    for(let k=0;k<sum.length;k++)sum[k]+=node[k+1];
  }
  return sum.map(x=>x/forest.length);
}

export function rangeRoadUser(observation,model,height){
  const fit=model?.version===1&&model.classes?.[observation?.label];
  const supplement=fit?.proposal_calibration;
  if(observation?.proposalRun&&observation.proposalRun===supplement?.proposal_run)
    return applyRangeFit(observation,supplement,height);
  return applyRangeFit(observation,fit,height)??applyRangeFit(observation,fit?.contour_calibration,height);
}

function applyRangeFit(observation,fit,height){
  if(!fit||height<fit.altitude_m[0]||height>fit.altitude_m[1])return null;
  const {features,ray,origin,base}=observation;
  if(fit.feature_count&&features.length<fit.feature_count)return null;
  const [q]=forestValue(fit.quality,features);
  if(q<fit.threshold)return null;
  const [logRatio,centreAGL,extent,breadth,lateral]=forestValue(fit.geometry,features);
  const distance=base*Math.exp(logRatio);
  if(!(distance>=fit.range_m[0]&&distance<=fit.range_m[1]&&extent>0&&breadth>0))return null;
  const center=ray.map((v,i)=>origin[i]+v*distance);
  if(fit.lateral_center){
    const horizontal=Math.hypot(ray[0],ray[2]);
    if(!(horizontal>0&&Number.isFinite(lateral)))return null;
    center[0]+=lateral*ray[2]/horizontal;
    center[2]-=lateral*ray[0]/horizontal;
  }
  center[1]=centreAGL-height;
  const error=fit.range_error_p90_m;
  return {q,range_error_p90_m:error,interval_m:[Math.max(0,distance-error),distance+error],
    measurement:{kind:'calibrated_outline',center,dimensions:{length:breadth,width:0,height:extent},
      yaw:Math.atan2(ray[2],-ray[0]),axisKnown:false,signed:false}};
}
