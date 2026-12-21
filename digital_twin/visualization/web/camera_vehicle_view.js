const limit=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));

function viewGeometry(ray,axis){
  const [x,y,z]=ray,horizontal=Math.hypot(x,z);
  if(horizontal<.04||Math.abs(y)>.82*Math.hypot(horizontal,y))return {roof:true};
  if(!Number.isFinite(axis))return null;
  return {along:(z*Math.cos(axis)-x*Math.sin(axis))/horizontal,
    right:(-x*Math.cos(axis)-z*Math.sin(axis))/horizontal};
}

export function vehicleObservedFace(observation,axis,sign){
  let selected=null,confidence=0;
  for(const crop of observation.crops){
    if(crop.weak||crop.clipped||!crop.ray)continue;
    const view=viewGeometry(observation.frame.direction(crop.ray),axis);
    if(!view)continue;
    const score=crop.q*Math.min(1,Math.min(crop.box[2]-crop.box[0],crop.box[3]-crop.box[1])/22);
    if(score<=confidence)continue;
    confidence=score;
    const face=view.roof?'roof':Math.abs(view.along)>=.68?
      (sign?view.along*sign>0?'front':'rear':'end'):
      (sign?view.right*sign>0?'side_right':'side_left':'side');
    selected={observedFace:face,faceCamera:crop.cam};
  }
  return selected;
}

function opticalVote(observation,axis,label){
  let sum=0,total=0,primary=null;
  const car=label===2,bus=label===12;
  for(const crop of observation.crops){
    if(crop.weak||crop.clipped||!Number.isFinite(crop.noseYaw)||!crop.ray||
       crop.q<(car?.48:.33)||crop.noseStrength<(bus?.76:car?.70:.65))continue;
    const ray=observation.frame.direction(crop.ray),view=viewGeometry(ray,axis);
    const pixels=Math.min(crop.box[2]-crop.box[0],crop.box[3]-crop.box[1]);
    if(view?.roof||pixels<12)continue;
    const alignment=Math.cos(Math.PI-crop.noseYaw+observation.frame.heading-axis);
    if(Math.abs(alignment)<.79)continue;
    const quality=crop.q*Math.min(1,crop.noseStrength)*Math.min(1,pixels/25)*
      limit(1.13-.82*Math.abs(ray[1]),.38,1);
    // The long bus profile is also a useful signed cue. For passenger cars
    // an oblique end carries more evidence than a near-symmetric silhouette.
    const weight=quality*(bus?1:.52+.48*Math.abs(view.along));
    if(!primary||primary.weight<weight){
      const azimuth=Math.atan2(ray[0],-ray[2]);
      const sharp=pixels>=24&&(bus?Math.abs(ray[1])<.70:
        crop.q>=(car?.73:.53)&&crop.noseStrength>=.91&&Math.abs(view.along)>=.66&&Math.abs(ray[1])<.58);
      primary={azimuth,weight,sharp};
    }
    sum+=Math.sign(alignment)*weight;total+=weight;
  }
  return primary&&total>=.14&&Math.abs(sum)>=.64*total?{...primary,sign:Math.sign(sum)}:null;
}

function opticalRun(previous,vote,time){
  if(!vote)return time-(previous?.last??-Infinity)<.40?previous:null;
  const same=previous?.sign===vote.sign&&time-previous.last<=.40;
  if(!same)return {sign:vote.sign,first:time,last:time,views:1,sharp:Number(vote.sharp),
    azimuth:vote.azimuth,baseline:0,quality:vote.weight};
  const separate=Math.abs(Math.sin(.5*(vote.azimuth-previous.azimuth)))*2;
  return {...previous,last:time,views:previous.views+1,sharp:previous.sharp+Number(vote.sharp),
    baseline:Math.max(previous.baseline,separate),quality:Math.max(previous.quality,vote.weight)};
}

export function observeVehicleFacing(previous,observation,{axis,label,time,stationary,travel,followingRoad}){
  if(!Number.isFinite(axis)||previous?.time===time)return previous;
  const vote=opticalVote(observation,axis,label);
  const optics=opticalRun(previous?.optics,vote,time);
  const straight=followingRoad&&travel?.speed>2.15&&travel.trusted&&Math.abs(travel.yaw)<.33;
  const alignment=straight?Math.cos(travel.course-axis):0;
  let road=null;
  if(Math.abs(alignment)>.92&&!stationary){
    const sign=Math.sign(alignment);
    const before=previous?.road;
    road={sign,first:before?.sign===sign&&time-before.last<=.42?before.first:time,last:time};
  }
  const state={...previous,time,optics,road};
  const steady=road&&time-road.first>=.43;
  const sufficient=vote&&optics.views>=2&&time-optics.first>=.10;
  const distinct=sufficient&&(optics.baseline>.17||optics.sharp>=3&&time-optics.first>=.24);
  const evidence=sufficient&&(distinct||optics.views>=3&&time-optics.first>=.16&&optics.quality>.36);
  if(!state.sign&&evidence){
    state.sign=optics.sign;state.basis=distinct?'rgb':'provisional';state.stamp=time;
  }
  if(state.sign&&sufficient&&optics.sign===state.sign){
    if(distinct){state.basis='rgb';state.stamp=time;}
    else if(state.basis==='rgb')state.stamp=time;
  }
  const busCorrection=label===12&&optics?.sharp>=3&&time-optics.first>=.24;
  if(state.sign&&sufficient&&optics.sign!==state.sign&&distinct&&
     (state.basis!=='rgb'&&time-optics.first>.29||
      state.basis==='rgb'&&(busCorrection||optics.baseline>.22&&optics.views>=6&&time-optics.first>.65))){
    state.sign=optics.sign;state.basis='rgb';state.stamp=time;
  }
  if(steady&&(!state.sign||state.basis==='provisional'&&
      (state.sign===road.sign||time-road.first>.72))){
    state.sign=road.sign;state.basis='motion';state.stamp=time;
  }
  return state;
}
