import {updateVehicleFootprint} from './camera_vehicle_footprint.js';
import {appearanceDistance,observedAppearance} from './camera_object_appearance.js';
import {wallHides} from './camera_motion_estimate.js';
import {StaticLandmarkEstimate} from './camera_static_landmarks.js';

const rad = Math.PI / 180;
const staticLabels = new Set([4,5,8]);
const roadUsers = new Set([1,2,9,11,12,14]);
const vehicles = new Set([2,11,12]);
const dotDistance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const compass = yaw => ((180-yaw/rad)%360+360)%360;
const mix = (a,b,gain) => a.map((v,i) => v+gain*(b[i]-v));
const coast = track => staticLabels.has(track.label)?7:track.label===14&&track.instance?2.35:track.hits>=3?3.25:vehicles.has(track.label)&&track.instance?1.6:1.1;
const canReacquire = track => track.hits>=4&&track.appearance?.pixels>=24&&track.appearance.colour>=.15&&
  ['moving','stationary'].includes(track.motion)&&roadUsers.has(track.label);
const busCovered=(track,t)=>track.coveredFrames>=2&&t-track.lastCovered<=2.5;
const wallCovered=(track,t)=>track.wallFrames>=2&&t-track.lastWall<=2.5;
const recentlyCovered=(track,t)=>busCovered(track,t)||wallCovered(track,t);

// Rectangular shortest augmenting path assignment. Each row has an independent
// unmatched column. A camera-list ordering change cannot let a weak match steal
// a stronger match later in the frame.
export function assignTrackCosts(costs) {
  const n=costs.length, m=costs[0].length+n, u=new Float64Array(n+1), v=new Float64Array(m+1);
  const row=new Int32Array(m+1), previous=new Int32Array(m+1);
  for(let i=1;i<=n;i++){
    row[0]=i;
    let j=0;
    const used=new Uint8Array(m+1), slack=new Float64Array(m+1).fill(Infinity);
    do {
      used[j]=1;
      const source=row[j], values=costs[source-1];
      let next=0,delta=Infinity;
      for(let k=1;k<=m;k++){
        if(used[k])continue;
        const score=(k<=values.length?values[k-1]:1)-u[source]-v[k];
        if(score<slack[k]){slack[k]=score;previous[k]=j;}
        if(slack[k]<delta){delta=slack[k];next=k;}
      }
      for(let k=0;k<=m;k++){
        if(used[k]){u[row[k]]+=delta;v[k]-=delta;}
        else slack[k]-=delta;
      }
      j=next;
    }while(row[j]!==0);
    do {const k=previous[j];row[j]=row[k];j=k;}while(j);
  }
  const answer=new Int32Array(n).fill(-1);
  for(let j=1;j<=m-n;j++)if(row[j] && costs[row[j]-1][j-1]<1)answer[row[j]-1]=j-1;
  return answer;
}

function prediction(track,t) {
  const dt=Math.max(0,t-track.seen);
  return track.world.map((v,k)=>v+track.velocity[k]*dt);
}

function vehicleMotionWindow(track,range){
  const history=track.history;
  if(history.length<4||!track.velocityKnown)return;
  const [a,b,c]=history.slice(-3),dt=b.time-a.time,next=c.time-b.time;
  if(Math.min(dt,next)<.15||Math.max(dt,next)>1.15)return;
  const v=(p,q,d)=>[(q.p[0]-p.p[0])/d,(q.p[2]-p.p[2])/d];
  const before=v(a,b,dt),after=v(b,c,next);
  const noise=.25+.012*Math.min(30,range);
  const stopped=[before,after].every(([x,z])=>Math.hypot(x,z)<.55);
  const agreement=Math.hypot(after[0]-before[0],after[1]-before[1])*Math.min(dt,next);
  const change=Math.hypot(after[0]-track.velocity[0],after[1]-track.velocity[2]);
  // Two consistent changes of position can resolve a turn or stop. One displaced box cannot.
  if((stopped||agreement<noise)&&change>Math.max(1,.25*Math.hypot(...track.velocity))){
    track.history=history.slice(-3);
  }
}

function bodyDirection(track,obj,heading,t){
  const g=obj.measurement;
  if(obj.positionKind==='wide_rgb'&&g?.signed&&g.axisKnown){
    const observed=g.yaw-heading,dt=t-track.bodySeen;
    if(Number.isFinite(track.bodyYaw)&&dt>0&&dt<1.45){
      const turn=Math.atan2(Math.sin(observed-track.bodyYaw),Math.cos(observed-track.bodyYaw));
      // A single incorrect front/rear vote must not rotate a moving vehicle by 180 degrees.
      if(Math.abs(turn)>Math.PI/2){
        if(!Number.isFinite(track.noseCandidate)||Math.cos(observed-track.noseCandidate)<.85){
          track.noseCandidate=observed;track.noseCandidateSince=t;
        }
        if(t-track.noseCandidateSince<.45){track.bodySeen=t;return;}
      }else track.noseCandidate=null;
      const maxTurn=(obj.label===12?.82:1.35)*dt;
      track.bodyYaw+=Math.max(-maxTurn,Math.min(maxTurn,turn*(1-Math.exp(-dt/.19))));
    }else track.bodyYaw=observed;
    track.bodySeen=t;track.bodySource='rgb';return;
  }
  // Work in the local world frame. Neither the direction of travel nor the
  // 180-degree ambiguity of an outline supplies a front/rear observation.
  if(g?.signed&&g.axisKnown&&Number.isFinite(g.axisYaw??g.yaw)){
    track.bodyYaw=(g.axisYaw??g.yaw)-heading;
    track.bodySeen=t;track.bodySource='windscreen';return;
  }
  const directions=(obj.detectorCrops??[]).filter(c=>c.label===obj.label&&c.facing).map(c=>c.facing);
  if(!directions.length)return;
  let x=0,z=0,weight=0;
  for(const v of directions){
    x+=v.weight*Math.sin(v.yaw-heading);z+=v.weight*Math.cos(v.yaw-heading);weight+=v.weight;
  }
  if(Math.hypot(x,z)<.9*weight){
    track.bodySeen=-Infinity;return;
  }
  let yaw=Math.atan2(x,z);
  const dt=t-track.bodySeen;
  if(dt>0&&dt<=.65&&Math.cos(yaw-track.bodyYaw)>.5){
    const memory=Math.exp(-dt/.25);
    yaw=Math.atan2(memory*Math.sin(track.bodyYaw)+(1-memory)*Math.sin(yaw),
                   memory*Math.cos(track.bodyYaw)+(1-memory)*Math.cos(yaw));
  }
  track.bodyYaw=yaw;track.bodySeen=t;track.bodySource='rgb';
}

function facadeCost(previous,current){
  let best=Infinity;
  for(const a of previous)for(const b of current){
    const dx=a.end[0]-a.start[0],dz=a.end[2]-a.start[2],length=Math.hypot(dx,dz);
    const bx=b.end[0]-b.start[0],bz=b.end[2]-b.start[2],span=Math.hypot(bx,bz);
    if(Math.min(length,span)<2)continue;
    const ux=dx/length,uz=dz/length,along=ux*bx+uz*bz;
    if(Math.abs(along)<.97*span)continue;
    const vertical=Math.min(a.start[1]+a.height,b.start[1]+b.height)-Math.max(a.start[1],b.start[1]);
    if(vertical<.55*Math.min(a.height,b.height))continue;
    const x=b.start[0]-a.start[0],z=b.start[2]-a.start[2],first=x*ux+z*uz;
    const low=Math.max(0,Math.min(first,first+along)),high=Math.min(length,Math.max(first,first+along));
    const overlap=(high-low)/Math.min(length,span);
    if(high-low<1.5||overlap<.45)continue;
    // Compare the planes where both finite strips were actually seen.
    const offset=u=>Math.abs(x*uz-z*ux+(u-first)/along*(bx*uz-bz*ux));
    const normal=Math.max(offset(low),offset(high));
    if(normal<=1.1)best=Math.min(best,.12+.30*normal/1.1+.26*(1-overlap));
  }
  return best;
}

function cropOverlap(a,b){
  const w=Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]));
  const h=Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));
  const intersection=w*h;
  return intersection/Math.max(1,(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-intersection);
}
function cost(track,obs,t,previousFrame) {
  const {obj,pos}=obs, dt=t-track.seen;
  const gate=Math.min(4,.7+.095*obj.range)+(staticLabels.has(obj.label)?0:Math.min(4,dt*(track.hits<3?3:1.2)));
  const forecast=prediction(track,t),d=dotDistance(forecast,pos);
  let normalized=d/gate;
  if(dt<=2&&track.wallFaces?.length&&obs.wallFaces?.length){
    normalized=Math.min(normalized,facadeCost(track.wallFaces,obs.wallFaces)+.08*Math.min(1,d/8)+.05*dt);
  }
  if(dt<=1&&obs.ray&&track.radialError){
    // A range fluctuation can move a measurement along its ray without moving
    // its image centre. Keep the ordinary gate across the ray and for older tracks.
    const radial=forecast.reduce((sum,p,i)=>sum+(p-pos[i])*obs.ray[i],0);
    const lateral=Math.sqrt(Math.max(0,d*d-radial*radial));
    const radialGate=Math.max(gate,Math.min(4.5,Math.hypot(gate,track.radialError,obs.radialError)));
    const lateralGate=obj.label===1?Math.min(gate,.7+1.8*dt):gate;
    normalized=Math.hypot(lateral/lateralGate,radial/radialGate);
  }
  if(vehicles.has(obj.label)&&!track.velocityKnown&&dt>0&&dt<=1.55&&track.instance&&obj.instance){
    // With only one exposure there is no velocity yet. Allow displacement along the
    // visible vehicle axis in either direction, without widening the gate across lanes.
    const axis=track.outlineAxis??track.yaw??track.bodyYaw??obs.axis;
    if(Number.isFinite(axis)&&(!Number.isFinite(obs.axis)||Math.abs(Math.cos(obs.axis-axis))>.70)){
      const dx=pos[0]-forecast[0],dz=pos[2]-forecast[2],sn=Math.sin(axis),cs=Math.cos(axis);
      const along=(dx*sn+dz*cs)/Math.min(12,gate+6.5*dt);
      const across=(dx*cs-dz*sn)/Math.min(2.1,.75+.033*obj.range);
      normalized=Math.min(normalized,Math.hypot(along,across,(pos[1]-forecast[1])/2.0));
    }
  }
  const wide=obj.positionKind==='wide_rgb'&&track.positionKind==='wide_rgb';
  if(wide&&dt<=.25&&normalized<1.85&&track.wideRegions){
    let overlap=0;
    for(const crop of obj.detectorCrops??[]){
      const oldBox=track.wideRegions.get(crop.cam);
      if(oldBox)overlap=Math.max(overlap,cropOverlap(oldBox,crop.box));
    }
    // The raw rectangle remains identifiable across a short depth fluctuation.
    // Requiring the same physical lens and a bounded 3D innovation protects neighbouring vehicles.
    if(overlap>.30)normalized*=1-.72*overlap;
  }
  if(normalized>1)return 2;
  let penalty=obj.label===1&&dt<coast(track)?.22*Math.min(1,Math.max(0,previousFrame-track.seen)/.6):0;
  if(wide){
    const missed=Math.max(0,previousFrame-track.seen);
    penalty+=.40*(1-Math.exp(-missed/.30))+(track.hits<3?.045:0);
  }
  const difference=appearanceDistance(track.appearance,obs.appearance);
  if(dt>=coast(track)){
    const opticalMatch=canReacquire(track)&&difference!=null&&difference<=.20&&obs.appearance.pixels>=24&&
      d<=Math.min(2.2,.6+.075*obj.range);
    if(!opticalMatch){
      if(!recentlyCovered(track,t)||!obj.instance||!track.velocityKnown||d>3||Math.abs(forecast[1]-pos[1])>.7||
         (difference!=null?difference>.24:new Set(obj.detectorCrops?.map(c=>c.physicalCam??c.cam)).size<2))return 2;
      const [vx,,vz]=track.velocity,speed=Math.hypot(vx,vz);
      const lateral=speed>.28?Math.abs((pos[0]-forecast[0])*vz-(pos[2]-forecast[2])*vx)/speed:d;
      if(lateral>Math.min(2,.45+.34*dt))return 2;
    }
    penalty+=.25;
  }
  if(difference!=null)penalty+=.24*difference;
  const g=obj.measurement;
  if(track.colour&&g?.colour)penalty+=.17*Math.min(1,dotDistance(track.colour,g.colour)/145);
  if(track.dimensions && g?.dimensions){
    const a=track.dimensions.length,b=g.dimensions.length;
    if(a>.1&&b>.1)penalty+=.11*Math.min(1,Math.abs(Math.log(a/b)));
  }
  return normalized+penalty;
}

function incorporate(track,obs,t,heading) {
  const {obj}=obs, prev=track.lastMeasurement, dt=t-track.seen;
  let pos=obs.pos;
  const g=obj.measurement, fixed=staticLabels.has(obj.label);
  if(prev && dt>0){
    const forecast=prediction(track,t);
    if(obj.label===1&&obs.ray&&dt<=.65&&track.hits>=2){
      // A change of lens or a partially visible leg shifts monocular depth
      // much more than image bearing. Keep the cross-ray displacement.
      const delta=pos.reduce((sum,v,i)=>sum+(v-forecast[i])*obs.ray[i],0);
      const partial=g?.kind==='silhouette'&&track.dimensions&&obj.q<.55&&
        g.dimensions.height<.55*track.dimensions.height;
      const depthWeight=partial?.92:obj.positionKind==='perspective_foot'?
        Math.min(.72,obs.radialError/(.85+obs.radialError)):.55;
      pos=pos.map((v,i)=>v-depthWeight*delta*obs.ray[i]);
      if(partial)pos[1]=forecast[1];
    }
    if(obj.positionKind==='wide_rgb'&&dt<=1&&roadUsers.has(obj.label)){
      const delta=pos.map((v,k)=>v-forecast[k]);
      if(vehicles.has(obj.label)&&track.hits>=3&&Number.isFinite(track.bodyYaw)&&t-track.bodySeen<.65){
        const lateralX=Math.cos(track.bodyYaw),lateralZ=-Math.sin(track.bodyYaw);
        const cross=delta[0]*lateralX+delta[2]*lateralZ;
        // Tyres constrain sideways motion. A partly occluded box can move several
        // pixels sideways even while its nose and previous centres agree.
        const excess=cross-Math.max(-.38,Math.min(.38,cross));
        delta[0]-=.70*excess*lateralX;delta[2]-=.70*excess*lateralZ;
      }
      const error=Math.hypot(...delta);
      const gain=1-Math.exp(-dt/(track.velocityKnown?.20:.14));
      const maxStep=(track.velocityKnown?4.5:10)*dt;
      track.world=forecast.map((v,k)=>v+delta[k]*Math.min(gain,maxStep/Math.max(.001,error)));
    }else track.world=mix(forecast,pos,fixed?Math.max(.12,1/(track.hits+1)):
      vehicles.has(obj.label)&&track.hits===1?1:.78);
    track.history=track.history.filter(s=>t-s.time<=3.5);
  }else track.world=pos.slice();
  if(obj.label===4||obj.label===8){
    const estimate=track.landmark??=new StaticLandmarkEstimate();
    estimate.observe(pos,g?.dimensions?.height,obs.origin,t,track.confirmed,
      !obj.detectorCrop?.clipped&&(obj.q??1)>=.45);
    track.world=estimate.position;
  }
  track.history.push({time:t,p:pos});
  if(vehicles.has(obj.label))vehicleMotionWindow(track,obj.range);
  track.hits++;track.seen=t;track.lastMeasurement=pos;
  track.coveredFrames=0;track.lastCovered=-Infinity;
  track.wallFrames=0;track.lastWall=-Infinity;
  if(!obj.needsConfirmation||track.hits>=2)track.confirmed=true;
  // Regress several observations in the local world frame. Never use drone
  // displacement as target velocity or flip a car's nose from its travel vector.
  const history=track.history, duration=t-history[0].time;
  track.velocityKnown=false;track.velocity=[0,0,0];track.motion='unknown';
  const startup=vehicles.has(obj.label)&&history.length===2&&duration>=.23&&duration<=1.55&&obj.instance&&track.instance&&
    Math.hypot(pos[0]-history[0].p[0],pos[2]-history[0].p[2])>Math.max(1.05,.045*obj.range);
  if(!fixed&&(startup||history.length>=3&&duration>=.45)){
    const tm=history.reduce((sum,s)=>sum+(s.time-t),0)/history.length;
    const denominator=history.reduce((sum,s)=>sum+(s.time-t-tm)**2,0);
    // A road user's observed surface can shift between roof and wheels at a
    // lens handoff. Ground speed and course use its horizontal displacement.
    const axes=roadUsers.has(obj.label)?[0,2]:[0,1,2];
    const velocity=[0,0,0],centre=[0,0,0];
    for(const k of axes){
      centre[k]=history.reduce((sum,s)=>sum+s.p[k],0)/history.length;
      velocity[k]=history.reduce((sum,s)=>sum+(s.time-t-tm)*(s.p[k]-centre[k]),0)/denominator;
    }
    const ceiling=({1:4,2:38,3:24,9:16,11:32,12:28,14:6})[obj.label]??25;
    const speed=Math.hypot(...velocity);
    if(speed<=(startup?Math.min(ceiling,18):ceiling)){
      const residual=Math.sqrt(history.reduce((sum,s)=>sum+axes.reduce((error,k)=>
        error+(s.p[k]-centre[k]-velocity[k]*(s.time-t-tm))**2,0),0)/history.length);
      if(obj.positionKind==='wide_rgb'&&vehicles.has(obj.label)&&Number.isFinite(track.bodyYaw)&&t-track.bodySeen<.65&&speed>.7){
        const lateralX=Math.cos(track.bodyYaw),lateralZ=-Math.sin(track.bodyYaw);
        const cross=velocity[0]*lateralX+velocity[2]*lateralZ;
        if(Math.abs(cross)<.7*speed){
          const limit=.35+.14*speed,excess=cross-Math.max(-limit,Math.min(limit,cross));
          velocity[0]-=excess*lateralX;velocity[2]-=excess*lateralZ;
        }
      }
      track.velocity=velocity;track.velocityKnown=true;
      track.motion=speed*duration>Math.max(.28,2.5*residual)&&speed>.28?'moving':
        speed<.25&&residual<.65?'stationary':'uncertain';
      if(track.motion!=='moving')track.velocity=[0,0,0];
    }
  }
  if(fixed){track.motion='static';track.velocityKnown=true;}
  track.q=obj.q;track.interval_m=obj.interval_m;track.surfaceIds=obj.surfaceIds??[];
  track.groundContact=Boolean(obj.groundContact);
  track.positionKind=obj.positionKind??'center';track.instance=Boolean(obj.instance);
  track.radialError=obs.radialError;
  if(obs.appearance){
    const a=obs.appearance;
    track.appearance=track.appearance?{bins:mix(track.appearance.bins,a.bins,.32),
      pixels:a.pixels,colour:.68*track.appearance.colour+.32*a.colour}:a;
  }
  track.cameras=[...(obj.cameras??(Number.isInteger(obj.cam)?[obj.cam]:[]))];
  if(obj.positionKind==='wide_rgb')track.wideRegions=new Map((obj.detectorCrops??[]).map(c=>[c.cam,c.box]));
  if(roadUsers.has(obj.label))track.perspectiveRows=(obj.detectorCrops??[obj.detectorCrop]).flatMap(crop=>crop?.perspectiveRows??[]);
  if(vehicles.has(obj.label)){
    track.surfaceOffset=obs.surface?.map((v,i)=>v-obs.pos[i])??null;
    if(obj.bodyFit)track.outlineAxis=obj.bodyFit.yaw-heading;
    if(obj.label===12&&obj.positionKind!=='tracked_outline')track.lastBusShape=t;
  }
  const crop=obj.detectorCrops?.reduce((best,v)=>!best||v.area>best.area?v:best,null)??obj;
  track.imageRegion=Number.isInteger(crop.cam)&&crop.box?{cam:crop.cam,box:[...crop.box],detector:crop.detector}:null;
  if([2,11,12].includes(obj.label))bodyDirection(track,obj,heading,t);
  if(track.footprint&&t-track.footprint.time>1.2){
    track.footprint=null;
    if(track.axisSource==='multiview'){track.yaw=null;track.axisSource=null;}
  }
  if([2,11,12].includes(obj.label)&&track.motion==='moving'&&!g?.axisKnown&&
      (!Number.isFinite(track.yaw)||track.axisSource==='course')){
    let axis=Math.atan2(track.velocity[0],track.velocity[2]);
    if(Number.isFinite(track.yaw)&&Math.cos(axis-track.yaw)<0)axis+=Math.PI;
    track.yaw=axis;track.axisSource='course';
  }
  if(!g)return;
  if(g.colour)track.colour=g.colour.slice();
  const updateShape=!track.dimensions||g.kind==='vehicle'||track.shapeKind!=='vehicle';
  if(updateShape){
    track.dimensions={...g.dimensions};track.shapeKind=g.kind;
    if(track.landmark?.height)track.dimensions.height=track.landmark.height;
    track.geometryYaw=Number.isFinite(g.yaw)?g.yaw-heading:null;
  }
  if(g.axisKnown&&updateShape){
    let yaw=obj.positionKind==='wide_rgb'&&Number.isFinite(track.bodyYaw)?track.bodyYaw:(g.axisYaw??g.yaw)-heading;
    if(!g.signed&&Number.isFinite(track.yaw)&&Math.cos(yaw-track.yaw)<0)yaw+=Math.PI;
    track.yaw=yaw;
    if(obj.positionKind==='wide_rgb')track.geometryYaw=yaw;
    track.axisSource='outline';
  }
  updateVehicleFootprint(track,obj,heading,t);
  const footprint=track.footprint;
  if(footprint&&t-footprint.time<=1.2&&updateShape&&g.kind!=='vehicle'&&!g.signed){
    let axis=footprint.yaw;
    if(Number.isFinite(track.yaw)&&Math.cos(axis-track.yaw)<0)axis+=Math.PI;
    track.yaw=track.geometryYaw=axis;track.axisSource='multiview';
    track.shapeKind='multiview_vehicle';
    track.dimensions={length:footprint.length,width:footprint.width,height:footprint.height};
  }
}

export class SpatialTracks {
  constructor(){this.next=1;this.items=[];}
  update(objects,pose,busInFront=null,fitBus=null) {
    const t=pose.time_s,h=pose.heading_deg*rad,c=Math.cos(h),s=Math.sin(h);
    if(t<this.time){this.items=[];this.next=1;}
    const previousFrame=this.time,repeat=t===previousFrame;
    this.time=t;
    const faces=repeat?[]:this.items.filter(v=>v.label===5&&v.confirmed&&t-v.seen<5)
      .flatMap(v=>(v.wallFaces??[]).filter(f=>f.source==='wall_ground'||f.source==='wall_parallax'||v.hits>=3));
    const eye=[pose.east_m,pose.height_m,-pose.north_m];
    if(!repeat&&(faces.length||busInFront))for(const track of this.items){
      const age=t-track.seen;
      if(!roadUsers.has(track.label)||age<=0||age>=6||track.hits<4||!['moving','stationary'].includes(track.motion))continue;
      const forecast=prediction(track,t),[wx,y,wz]=forecast,x=wx-pose.east_m,z=wz+pose.north_m;
      if(track.label===1&&busInFront?.([c*x+s*z,y-pose.height_m,-s*x+c*z])){
        track.coveredFrames=t-track.lastCovered<=1?track.coveredFrames+1:1;track.lastCovered=t;
      }
      if(faces.some(f=>wallHides(eye,forecast,f.start,f.end,f.height))){
        track.wallFrames=t-track.lastWall<=1?track.wallFrames+1:1;track.lastWall=t;
      }
    }
    this.items=this.items.filter(v=>t-v.seen<(canReacquire(v)||recentlyCovered(v,t)?6:coast(v)));
    const world=(x,y,z)=>[pose.east_m+c*x-s*z,pose.height_m+y,-pose.north_m+s*x+c*z];
    const groups=new Map();
    if(!repeat)for(const obj of objects){
      if(!obj.reliable)continue;
      const surface=obj.measurement?.center??obj.p;
      const [x,y,z]=obj.bodyFit?.center??surface;
      const pos=world(x,y,z);
      if(!pos.every(Number.isFinite))continue;
      if(!groups.has(obj.label))groups.set(obj.label,[]);
      let ray=null,radialError=0;
      const crop=obj.detectorCrop;
      if(obj.positionKind==='wide_rgb'&&obj.interval_m){
        radialError=Math.min(obj.label===1?2:4,Math.max(.25,(obj.interval_m[1]-obj.interval_m[0])/2));
      }else if(obj.positionKind==='perspective_foot'&&obj.interval_m){
        radialError=Math.min(3,Math.max(.25,(obj.interval_m[1]-obj.interval_m[0])/2));
      }else if(obj.label===1&&(obj.instance||obj.groundContact)){
        radialError=Math.min(3,.27*obj.range);
      }else if(crop?.optical?.calibrated){
        if(obj.positionKind==='street_centre'&&obj.interval_m)radialError=(obj.interval_m[1]-obj.interval_m[0])/2;
        else if(obj.positionKind==='ground_silhouette'&&crop.opticalCenter&&
          dotDistance([x,y,z],crop.opticalCenter)<=crop.optical.error)radialError=crop.optical.error;
      }
      if(radialError>0){
        const origin=crop?.origin??[0,0,0];
        const dx=x-origin[0],dy=obj.label===1?0:y-origin[1],dz=z-origin[2],length=Math.hypot(dx,dy,dz);
        if(length>0)ray=[(c*dx-s*dz)/length,dy/length,(s*dx+c*dz)/length];
      }
      const wallFaces=obj.wallFaces?.map(f=>({start:world(f.x,f.base,f.z),
        end:world(f.endX,f.base,f.endZ),height:f.top-f.base,source:f.source}));
      const g=obj.measurement;
      const axis=obj.bodyFit?.yaw??(g?.axisKnown?g.axisYaw??g.yaw:obj.detectorCrops?.find(c=>c.facing)?.facing.yaw);
      const origin=obj.label===4||obj.label===8?world(...(crop?.origin??[0,0,0])):null;
      groups.get(obj.label).push({obj,pos,ray,origin,radialError,wallFaces,axis:Number.isFinite(axis)?axis-h:null,
        surface:obj.bodyFit?world(...surface):null,appearance:observedAppearance(obj)});
    }
    for(const [label,observations] of groups){
      const candidates=this.items.filter(v=>v.label===label);
      const costs=observations.map(obs=>candidates.map(v=>cost(v,obs,t,previousFrame)));
      // A hidden object may reclaim its old ID only if both the incoming observation
      // and the retained identity have a unique match among the nearby candidates.
      const guarded=costs.map((row,i)=>row.map((value,j)=>{
        const track=candidates[j],gap=t-track.seen;
        if(value>=1||gap<coast(track)&&!(gap>=.45&&wallCovered(track,t)))return value;
        const covered=recentlyCovered(track,t);
        if(covered&&busCovered(track,t)&&busInFront?.(observations[i].obj.measurement?.center??observations[i].obj.p))return 2;
        const limit=covered?1:value+.14;
        return row.some((v,k)=>k!==j&&v<limit)||costs.some((r,k)=>k!==i&&r[j]<limit)?2:value;
      }));
      const matches=assignTrackCosts(guarded);
      observations.forEach((obs,i)=>{
        let track=candidates[matches[i]];
        if(!track){
          track={id:this.next++,label,hits:0,velocity:[0,0,0],motion:'unknown',history:[]};
          this.items.push(track);
        }else if(track.seen<previousFrame&&t-track.seen>=.6){
          track.reobservedAt=t;
          track.observationGap=t-track.seen;
        }
        incorporate(track,obs,t,h);
        if(label===5)track.wallFaces=obs.wallFaces;
      });
    }
    if(!repeat&&fitBus){
      const proposals=[],seen=this.items.filter(v=>v.label===12&&v.seen===t);
      for(const v of this.items){
        const axis=v.outlineAxis??v.yaw;
        if(v.label!==12||v.seen===t||!v.confirmed||t-v.lastBusShape>2.5||!Number.isFinite(axis))continue;
        const [east,y,south]=prediction(v,t),x=east-pose.east_m,z=south+pose.north_m;
        const obj=fitBus([c*x+s*z,y-pose.height_m,-s*x+c*z],axis+h);
        if(!obj)continue;
        const pos=world(...obj.bodyFit.center),obs={obj,pos,surface:pos,axis:obj.bodyFit.yaw-h,appearance:observedAppearance(obj)};
        if(!seen.some(other=>dotDistance(other.world,pos)<2)&&cost(v,obs,t,previousFrame)<1)proposals.push({v,obs});
      }
      for(const {v,obs} of proposals){
        // A single image box eligible for two previous identities resolves neither.
        if(!proposals.some(p=>p.v!==v&&p.obs.obj.detectorCrops[0]===obs.obj.detectorCrops[0]))incorporate(v,obs,t,h);
      }
    }
    return this.items.filter(v=>v.confirmed&&t-v.seen<coast(v)).map(v=>{
      const centre=prediction(v,t),bodyWorld=v.surfaceOffset?centre:null;
      const world=v.surfaceOffset?centre.map((value,i)=>value+v.surfaceOffset[i]):centre;
      const x=world[0]-pose.east_m,z=world[2]+pose.north_m,age=t-v.seen;
      const local=([x,y,z])=>[c*(x-pose.east_m)+s*(z+pose.north_m),y-pose.height_m,
        -s*(x-pose.east_m)+c*(z+pose.north_m)];
      const directed=t-v.bodySeen<=1.2&&Number.isFinite(v.bodyYaw);
      return {id:v.id,label:v.label,world,p:[c*x+s*z,world[1]-pose.height_m,-s*x+c*z],
        bodyWorld,bodyCenter:bodyWorld?local(bodyWorld):null,bodyAxisYaw:bodyWorld?v.outlineAxis+h:null,
        observedWalls:age===0?v.wallFaces:undefined,
        wallFaces:v.wallFaces?.map(f=>({start:local(f.start),end:local(f.end),height:f.height,source:f.source})),
        age,seen:v.seen,hits:v.hits,q:v.q,groundContact:v.groundContact,interval_m:v.interval_m,
        busOnPredictedSightline:age>0&&v.coveredFrames>=2&&v.lastCovered===t,
        wallOnPredictedSightline:age>0&&v.wallFrames>=2&&v.lastWall===t,
        reobservedAfterS:age===0&&t-v.reobservedAt<1?v.observationGap:null,
        cameras:v.cameras,positionKind:v.positionKind,instance:v.instance,surfaceIds:age===0?v.surfaceIds:[],
        ...(age===0&&v.perspectiveRows?.length?{perspectiveRows:v.perspectiveRows}:{}),
        imageRegion:age===0?v.imageRegion:null,dimensions:v.dimensions,shapeKind:v.shapeKind,colour:v.colour,
        yaw:Number.isFinite(v.yaw)?v.yaw+h:null,geometryYaw:Number.isFinite(v.geometryYaw)?v.geometryYaw+h:null,
        axisDeg:Number.isFinite(v.yaw)?compass(v.yaw)%180:null,axisSource:v.axisSource??null,
        bodyYaw:directed?v.bodyYaw+h:null,bodyObservedAt:directed?v.bodySeen:null,bodySource:directed?v.bodySource:null,
        bodyHeadingDeg:directed?compass(v.bodyYaw):null,courseDeg:v.motion==='moving'&&Math.hypot(v.velocity[0],v.velocity[2])>.28?
          compass(Math.atan2(v.velocity[0],v.velocity[2])):null,
        speed:v.velocityKnown&&v.motion!=='uncertain'?Math.hypot(...v.velocity):null,motion:v.motion,velocity:[...v.velocity]};
    });
  }
}
