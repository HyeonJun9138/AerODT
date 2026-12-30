import {onboardMount} from './watch_lens.js';
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const n=Math.hypot(...v);return n>1e-9?v.map(x=>x/n):null;};
const corrected=v=>[v[0],-v[2],v[1]];

// Frame-relative mounts; around is one elevated, own-aircraft top view. The forward camera of an aircraft that carries
// one by its record stands there, on the map as in the flight room.
export function airframeCameraPose(matrix,profile,mode,radius=6,surfaceUp=null){
  if(!matrix||!Array.from({length:16},(_,i)=>matrix[i]).every(Number.isFinite))return null;
  const f=profile?.forward&&unit(corrected(profile.forward)),u=profile?.up&&unit(corrected(profile.up));
  const r=f&&u&&unit(cross(f,u));if(!r)return null;
  radius=Number.isFinite(radius)?Math.max(2,Math.min(40,radius)):6;
  let direction,up=u,offset;
  const side=mode==='left'?r.map(x=>-x):mode==='right'?r:mode==='rear'?f.map(x=>-x):f;
  if(mode==='around'){direction=u.map(x=>-x);up=f;offset=u.map(x=>x*radius*3);}
  else if(mode==='down'){direction=u.map(x=>-x);up=f;offset=u.map(x=>x*.5);}
  else if(mode==='front'&&onboardMount(profile)){
    const {position_m:[ahead,above,right],pitch_deg}=profile.onboard_camera,tilt=pitch_deg*Math.PI/180;
    direction=f.map((x,i)=>x*Math.cos(tilt)+u[i]*Math.sin(tilt));offset=f.map((x,i)=>x*ahead+u[i]*above+r[i]*right);
  }
  else{direction=unit(side.map((x,i)=>x*.94-u[i]*.342));offset=side.map((x,i)=>x*radius+u[i]*(mode==='front'?Math.max(1.2,radius*.35):.25));}
  const transform=(v,point)=>[0,1,2].map(i=>matrix[i]*v[0]+matrix[4+i]*v[1]+matrix[8+i]*v[2]+(point?matrix[12+i]:0));
  let worldDirection=unit(transform(direction,false)),worldUp=unit(transform(up,false)),position=transform(offset,true);
  if(mode==='around'&&surfaceUp){
    const vertical=unit(surfaceUp);if(!vertical)return null;
    position=vertical.map((x,i)=>matrix[12+i]+x*radius*3);
    worldDirection=vertical.map(x=>-x);
    const forward=transform(f,false),dot=forward.reduce((v,x,i)=>v+x*vertical[i],0);
    worldUp=unit(forward.map((x,i)=>x-dot*vertical[i]))??unit(transform(r,false));
  }
  const right=worldDirection&&worldUp&&unit(cross(worldDirection,worldUp));
  return right?{position,direction:worldDirection,up:cross(right,worldDirection)}:null;
}

// The least time between two pictures of a view drawn beside the map in the same turn (shared_view_camera.js).
export const FRAME_MIN_MS=200;
// Cockpit viewing has no detector throughput requirement: preserve map headroom.
export function cockpitFramePacing(costMs,mapFrameMs){
  const cost=Number.isFinite(costMs)?Math.max(0,costMs):60;
  return Math.max(200,Math.min(1500,Math.max(cost/.12,(mapFrameMs||0)*3)));
}
// Read loaded DEM tiles only: no network request or terrain sampling per frame.
// The aircraft centre is a safe fallback for the downward lens, including decks.
export function protectCameraSurface(C,pose,frame,mainGlobe,cameraGlobe){
  if(!C.Cartographic?.fromCartesian||!C.Cartesian3?.fromRadians)return pose;
  const c=C.Cartographic.fromCartesian(new C.Cartesian3(...pose.position));if(!c)return pose;
  const heights=[mainGlobe?.getHeight?.(c),cameraGlobe?.getHeight?.(c)].filter(Number.isFinite);
  if(pose.mode==='down'){
    const origin=C.Cartographic.fromCartesian(new C.Cartesian3(frame.matrix[12],frame.matrix[13],frame.matrix[14]));
    if(Number.isFinite(origin?.height))heights.push(origin.height);
  }
  if(heights.length&&c.height<Math.max(...heights)+.5){
    const p=C.Cartesian3.fromRadians(c.longitude,c.latitude,Math.max(...heights)+.5);
    return {...pose,position:[p.x,p.y,p.z]};
  }
  return pose;
}
