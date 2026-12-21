// The MUMT maps' camera moves (임무 수행 and FighterSim): flights that ease in and out instead of
// cuts (2026-11-20 user request: scene changes that move smoothly), and glides for what a click
// asks for. Clicking an aircraft (to follow it) or a site or target (to go to it) zoomed in
// abruptly, as if from far off (2026-11-20 user report): the view turned onto it in one frame and
// closed tens of kilometres in about a second while sliding with a fast aircraft. A glide now
// starts from where the view is and the way it looks: it turns onto the target over the first
// part, closes the distance evenly in proportion, takes longer the further it zooms, and only
// gradually rides with a moving aircraft; Cesium's entity view takes over at the end. A drag or the
// wheel takes the camera back at once. Under reduced motion (the page's setting, asked through
// `reduced()`) every move is a cut. Display only.
// A glide's time: GLIDE_MIN_MS, and GLIDE_PER_TENFOLD_MS more for each tenfold it zooms, at most GLIDE_MAX_MS.
export const GLIDE_MIN_MS=1200,GLIDE_PER_TENFOLD_MS=450,GLIDE_MAX_MS=2600;
// The share of a glide by which the view has turned onto its target: most of it, so the turn is
// slow, yet the aircraft is in the middle of the view well before the end.
export const TURN_SHARE=.75;
// The most of a glide one frame may take: a frame that stalls (ground being read in as the view
// closes) slows the glide for a moment instead of making it jump.
export const GLIDE_STEP_MAX_MS=40;
// Slow out, quick through, slow in (cubic).
export const easeInOut=t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;
const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
// How long a glide from `fromM` to `toM` away takes.
export function glideMs(fromM,toM){
  const tenfolds=Math.log10(Math.max(1,Number(fromM)/Math.max(1,Number(toM)||1))||1);
  return Math.round(Math.min(GLIDE_MAX_MS,GLIDE_MIN_MS+GLIDE_PER_TENFOLD_MS*Math.max(0,tenfolds)));
}

// Behind an aircraft heading `headingDeg` (compass), as far back and as high as the `chase` vector
// [east, north, up] reaches, in the aircraft's east-north-up frame.
export function chaseOffset(C,[east,north,up],headingDeg=0){
  const back=Math.hypot(east,north),heading=(Number(headingDeg)||0)*Math.PI/180;
  return new C.Cartesian3(-Math.sin(heading)*back,-Math.cos(heading)*back,up);
}

export class MumtCamera{
  constructor(C,viewer,{reduced=()=>false}={}){
    Object.assign(this,{C,viewer,reduced});
    this.glide=null;
  }
  seconds(value){return this.reduced()?0:value;}
  // True while a glide goes on (the page keeps its frames coming and calls step()).
  get approaching(){return Boolean(this.glide);}
  // ---- flights
  // Flies to see `points` ({latitude, longitude, altitude}) at `pitch`, keeping the way the view
  // faces so nothing turns for no reason. The distance is the sphere's radius times `spread`, or
  // with `fit` whatever the narrower of the view's two angles needs to hold all of it (a wide screen
  // sees far less from top to bottom than from side to side).
  frame(points,{duration=1.4,pitch=-.95,geoid=0,minRange=12000,spread=2.4,fit=false,margin=1.12}={}){
    const C=this.C,viewer=this.viewer;
    const good=(points??[]).filter(item=>finite(item?.latitude)&&finite(item?.longitude));
    if(!viewer||!good.length)return false;
    const sphere=C.BoundingSphere.fromPoints(good.map(item=>
      C.Cartesian3.fromDegrees(Number(item.longitude),Number(item.latitude),(Number(item.altitude)||0)+geoid)));
    const heading=viewer.trackedEntity?0:viewer.camera.heading,frustum=viewer.camera.frustum;
    const narrow=Math.min(Number(frustum?.fov)||Math.PI/3,Number(frustum?.fovy)||Number(frustum?.fov)||Math.PI/3);
    const range=fit?sphere.radius/Math.sin(narrow/2)*margin:sphere.radius*spread;
    viewer.camera.flyToBoundingSphere(sphere,{offset:new C.HeadingPitchRange(heading,pitch,Math.max(minRange,range)),
      duration:this.seconds(duration),easingFunction:C.EasingFunction?.CUBIC_IN_OUT});
    viewer.scene.requestRender();
    return true;
  }
  // One spot on the ground (a Cartesian3): glides there from where the view is, ending `range`
  // away at `pitch`, still facing the way the view faced.
  visit(position,{pitch=-.55,range=9000}={}){
    const C=this.C,viewer=this.viewer;
    if(!viewer||!position)return false;
    this.release();
    const heading=viewer.camera.heading;
    const offset=new C.Cartesian3(-Math.sin(heading)*Math.cos(pitch)*range,-Math.cos(heading)*Math.cos(pitch)*range,-Math.sin(pitch)*range);
    const endOf=target=>this.enu(target,offset);
    if(this.reduced())this.place(position,C.Cartesian3.add(position,endOf(position),new C.Cartesian3()));
    else this.begin({targetOf:()=>position,endOf});
    viewer.scene.requestRender();
    return true;
  }
  // ---- following
  // Follows `entity` from `offset` (east-north-up metres). `positionOf()` is where the aircraft is
  // drawn now, or undefined once it is gone. With no entity, lets go where the view is.
  follow(entity,positionOf,offset){
    if(!this.viewer)return;
    this.release();
    if(!entity)return;
    if(!positionOf()||this.reduced()){this.track(entity,offset);return;}
    this.begin({targetOf:positionOf,endOf:target=>this.enu(target,offset),done:()=>this.track(entity,offset),entity});
  }
  // Cesium's own entity view keeps the camera at `offset` from here on.
  track(entity,offset){
    entity.viewFrom=offset;
    if(this.C.TrackingReferenceFrame)entity.trackingReferenceFrame=this.C.TrackingReferenceFrame.ENU;
    this.viewer.trackedEntity=entity;
  }
  // Stops whatever the camera was doing and leaves it where it is, in the world's frame.
  release(){
    const viewer=this.viewer;
    this.glide=null;
    viewer.camera.cancelFlight();
    viewer.trackedEntity=undefined;
    viewer.camera.lookAtTransform(this.C.Matrix4.IDENTITY);
  }
  // `offset` (east-north-up metres) at `target`, as a world vector.
  enu(target,offset){
    const C=this.C;
    return C.Matrix4.multiplyByPointAsVector(C.Transforms.eastNorthUpToFixedFrame(target),offset,new C.Cartesian3());
  }
  // The camera at `position` looking at `target`, upright.
  place(target,position){
    const C=this.C,direction=C.Cartesian3.normalize(C.Cartesian3.subtract(target,position,new C.Cartesian3()),new C.Cartesian3());
    this.viewer.camera.setView({destination:position,orientation:{direction,up:this.upright(direction,position)}});
  }
  // The sky's up at `position`, square to `direction` (or `fallback` where they line up).
  upright(direction,position,from=null,fallback=null){
    const C=this.C,sky=C.Ellipsoid.WGS84.geodeticSurfaceNormal(position,new C.Cartesian3());
    const up=from?C.Cartesian3.lerp(from.up,sky,from.share,new C.Cartesian3()):sky;
    C.Cartesian3.subtract(up,C.Cartesian3.multiplyByScalar(direction,C.Cartesian3.dot(direction,up),new C.Cartesian3()),up);
    if(C.Cartesian3.magnitude(up)<1e-6){
      if(fallback)return C.Cartesian3.clone(fallback);
      C.Cartesian3.cross(direction,C.Cartesian3.UNIT_Z,up);
    }
    return C.Cartesian3.normalize(up,up);
  }
  begin({targetOf,endOf,done=null,entity=null}){
    const C=this.C,camera=this.viewer.camera,target=targetOf();
    const P0=C.Cartesian3.clone(camera.positionWC),from=C.Cartesian3.subtract(P0,target,new C.Cartesian3());
    const r0=Math.max(1,C.Cartesian3.magnitude(from)),r1=Math.max(1,C.Cartesian3.magnitude(endOf(target)));
    const started=performance.now();
    this.glide={targetOf,endOf,done,entity,T0:C.Cartesian3.clone(target),D0:C.Cartesian3.clone(camera.directionWC),U0:C.Cartesian3.clone(camera.upWC),
      up:C.Cartesian3.clone(camera.upWC),from,r0,started,last:started,elapsed:0,ms:glideMs(r0,r1)};
  }
  // One frame of a glide (for a moving target, after it has moved this frame). True while it goes on.
  step(now=performance.now()){
    const g=this.glide;
    if(!g)return false;
    const C=this.C,viewer=this.viewer,target=g.targetOf();
    if(!target||!viewer||viewer.isDestroyed?.()){this.glide=null;return false;}
    g.elapsed+=Math.min(GLIDE_STEP_MAX_MS,Math.max(0,now-g.last));g.last=Math.max(g.last,now);
    const t=Math.min(1,g.elapsed/g.ms),k=easeInOut(t);
    const end=g.endOf(target),r1=Math.max(1,C.Cartesian3.magnitude(end));
    // Around the target from the side the view was on to the end's side, the distance closing evenly
    // in proportion all the way in (no rush at the end).
    const way=C.Cartesian3.lerp(C.Cartesian3.normalize(g.from,new C.Cartesian3()),C.Cartesian3.normalize(end,new C.Cartesian3()),k,new C.Cartesian3());
    if(C.Cartesian3.magnitude(way)<1e-6)C.Ellipsoid.WGS84.geodeticSurfaceNormal(target,way);
    C.Cartesian3.normalize(way,way);
    // Around where the target was at first, then more and more around where it is: the view does
    // not slide off with a fast aircraft at the start, and rides with it by the end. At the start
    // this is exactly where the view was, so nothing jumps.
    const anchor=C.Cartesian3.lerp(g.T0,target,k,new C.Cartesian3());
    const position=C.Cartesian3.add(anchor,C.Cartesian3.multiplyByScalar(way,Math.exp(Math.log(g.r0)+(Math.log(r1)-Math.log(g.r0))*k),
      new C.Cartesian3()),new C.Cartesian3());
    // Its own way of looking at first, turned onto the target over the first part.
    const share=easeInOut(Math.min(1,t/TURN_SHARE));
    const toward=C.Cartesian3.normalize(C.Cartesian3.subtract(target,position,new C.Cartesian3()),new C.Cartesian3());
    const direction=C.Cartesian3.lerp(g.D0,toward,share,new C.Cartesian3());
    if(C.Cartesian3.magnitude(direction)<1e-6)C.Cartesian3.clone(toward,direction);
    C.Cartesian3.normalize(direction,direction);
    const up=this.upright(direction,position,{up:g.U0,share},g.up);
    g.up=up;
    viewer.camera.setView({destination:position,orientation:{direction,up}});
    if(t>=1){this.glide=null;g.done?.();}
    return true;
  }
  // The person took the camera (a drag, the wheel): a flight or glide gives way at once, and a
  // follow then holds the view where it is.
  noteUser(){
    const C=this.C,viewer=this.viewer,g=this.glide;
    viewer?.camera.cancelFlight();
    if(!g)return;
    this.glide=null;
    const target=g.entity?g.targetOf():null;
    if(target)this.track(g.entity,C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(C.Transforms.eastNorthUpToFixedFrame(target),new C.Matrix4()),
      viewer.camera.positionWC,new C.Cartesian3()));
  }
  stop(){this.glide=null;}
}
