// Camera approach flown in the picked object's own east-north-up frame. The
// object keeps moving while the camera closes in, so the path is expressed as
// an offset from the object and re-anchored every frame; a flight towards the
// position at click time would land beside the object and snap. Pure geometry:
// nothing here reads or changes Live Twin state.

// Camera position expressed in the object's east-north-up frame.
export function localOffset(C,center,positionWC,result=new C.Cartesian3()) {
  const frame=C.Transforms.eastNorthUpToFixedFrame(center,C.Ellipsoid.WGS84,new C.Matrix4());
  const inverse=C.Matrix4.inverseTransformation(frame,frame);
  return C.Matrix4.multiplyByPoint(inverse,positionWC,result);
}

// The offset Camera.lookAt derives from a HeadingPitchRange: heading clockwise
// from north, pitch below the horizon negative, so the camera sits behind and
// above the object looking along that heading.
export function offsetFromHeadingPitchRange(heading,pitch,range,result={}) {
  const flat=Math.cos(pitch)*range;
  result.x=-Math.sin(heading)*flat;
  result.y=-Math.cos(heading)*flat;
  result.z=-Math.sin(pitch)*range;
  return result;
}

// Offset at progress t in [0,1]: the distance closes exponentially, so a long
// approach spends its time near the object instead of racing the last metres,
// while the viewing direction turns steadily between the two.
export function approachOffset(start,end,t,result={}) {
  const r0=Math.max(1,Math.hypot(start.x,start.y,start.z)),r1=Math.max(1,Math.hypot(end.x,end.y,end.z));
  const range=Math.exp(Math.log(r0)+(Math.log(r1)-Math.log(r0))*t);
  let x=start.x/r0+(end.x/r1-start.x/r0)*t,y=start.y/r0+(end.y/r1-start.y/r0)*t,z=start.z/r0+(end.z/r1-start.z/r0)*t;
  let length=Math.hypot(x,y,z);
  // Opposite directions have no midpoint; take the destination's.
  if(length<1e-6){x=end.x/r1;y=end.y/r1;z=end.z/r1;length=1;}
  result.x=x/length*range;result.y=y/length*range;result.z=z/length*range;
  return result;
}

// Leaving an aircraft is not an approach in reverse. Starting at the pilot's
// eye and interpolating directions around the model makes the camera corkscrew
// through a large heading change. Rise clear of the airframe first, then move
// in a straight line to the ordinary external framing.
export function departureOffset(start,end,t,clearance=60,result={}) {
  const split=.32,lift={x:start.x,y:start.y,z:Math.max(start.z,end.z,clearance)};
  if(t<=split){
    const u=t/split,e=u*u*(3-2*u);
    result.x=start.x;result.y=start.y;result.z=start.z+(lift.z-start.z)*e;
  }else{
    const u=(t-split)/(1-split),e=u*u*(3-2*u);
    result.x=lift.x+(end.x-lift.x)*e;result.y=lift.y+(end.y-lift.y)*e;result.z=lift.z+(end.z-lift.z)*e;
  }
  return result;
}

// Where the view stops travelling to what is pressed (m). From further off it is a cut: the picture stays until the place
// is there and dissolves into it. A flight over that distance shows nothing but ground and buildings that are still on
// their way, of places nobody asked for. A phone takes in a new neighbourhood slowly and cuts sooner. From nearer the view
// travels, and sets out once the end of the way is loaded (view_ahead.js), or after `waitMs`. `seconds`: the way to a
// place on the ground. The engine's own curve stands still for its first third and then leaps; this one sets out at once.
export const TRAVEL=Object.freeze({metres:2500,handheldMetres:600,waitMs:1200,seconds:1.4});

// Longer when the distance changes more, bounded so a pick always answers
// soon. A long descent crosses many tile levels; the extra time lets more of
// them arrive while the camera is still moving rather than after it stops.
export function approachDuration(startRange,endRange) {
  const ratio=Math.abs(Math.log(Math.max(1,startRange)/Math.max(1,endRange)));
  return Math.min(3200,1200+300*ratio);
}

// A move that turns the picture as well (rideView below) takes as long as the turn needs when that is longer: half way
// round in three seconds, never faster than about 90 degrees a second in its middle.
export function turnDuration(degrees) {
  return Math.min(3060,900+12*Math.abs(Number.isFinite(degrees)?degrees:0));
}

// How much of what the view was riding with is still in its movement, `done` of the way: it leaves the one aircraft as
// gently as it comes to the other, instead of taking on the other's speed at one blow.
export function parting(done) {
  const x=Math.max(0,Math.min(1,done/.45));return 1-x*x*(3-2*x);
}

// Plain {x,y,z} vector helpers: no engine objects, no allocation beyond result.
const sub=(a,b,r)=>{r.x=a.x-b.x;r.y=a.y-b.y;r.z=a.z-b.z;return r;};
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const cross=(a,b,r)=>{const x=a.y*b.z-a.z*b.y,y=a.z*b.x-a.x*b.z,z=a.x*b.y-a.y*b.x;r.x=x;r.y=y;r.z=z;return r;};
function normalize(v,r,fallback) {
  const length=Math.hypot(v.x,v.y,v.z);
  if(length<1e-12){r.x=fallback.x;r.y=fallback.y;r.z=fallback.z;return r;}
  r.x=v.x/length;r.y=v.y/length;r.z=v.z/length;return r;
}
// The part of v perpendicular to the unit vector d, normalised.
function orthonormal(v,d,r) {
  const k=dot(v,d);r.x=v.x-d.x*k;r.y=v.y-d.y*k;r.z=v.z-d.z*k;
  // v along d has no perpendicular part; any perpendicular will do.
  return normalize(r,r,Math.abs(d.z)<.9?{x:-d.y,y:d.x,z:0}:{x:0,y:-d.z,z:d.y});
}
const blend=(a,b,w,r)=>{r.x=a.x+(b.x-a.x)*w;r.y=a.y+(b.y-a.y)*w;r.z=a.z+(b.z-a.z)*w;return r;};
const scratchA={},scratchB={},scratchC={};

// How far off the view centre the object sits when the approach starts: an
// angle, and the axis of that offset expressed in the frame of the line of
// sight (up and right around the aim), so the same screen direction can be
// reproduced from any later camera position.
export function approachView(position,direction,up,target,upReference) {
  const aim=normalize(sub(target,position,scratchA),scratchA,direction);
  const theta=Math.acos(Math.max(-1,Math.min(1,dot(aim,direction))));
  const upAtAim=orthonormal(upReference,aim,scratchB);
  const right=cross(aim,upAtAim,scratchC);
  const axis=normalize(cross(aim,direction,{}),{},{x:0,y:0,z:0});
  return {theta,axisUp:dot(axis,upAtAim),axisRight:dot(axis,right),
    direction0:{x:direction.x,y:direction.y,z:direction.z},up0:{x:up.x,y:up.y,z:up.z}};
}

// Camera pose at progress t. The position follows the offset path around the
// object. The view keeps the object at its starting screen offset shrunk by
// (1-t): it slides in a straight line to the centre while the camera closes
// in, instead of being swung there on the first frame, and at t=1 the pose is
// exactly the anchored one, so the orbit takes over without a snap.
export function approachPose(approach,t,target,toWorld,upReference,result) {
  const offset=approach.departure
    ?departureOffset(approach.start,approach.end,t,approach.clearance,result.offset)
    :approachOffset(approach.start,approach.end,t,result.offset);
  const position=toWorld(offset,result.position);
  const aim=normalize(sub(target,position,result.aim),result.aim,{x:0,y:0,z:-1});
  const upAtAim=orthonormal(upReference,aim,result.upAtAim);
  if(approach.departure){
    const viewT=Math.max(0,Math.min(1,(t-.32)/.68));
    normalize(blend(approach.direction0,aim,viewT,result.direction),result.direction,aim);
    orthonormal(blend(approach.up0,upAtAim,viewT,result.up),result.direction,result.up);
    return {position,direction:result.direction,up:result.up};
  }
  const right=cross(aim,upAtAim,result.right);
  const theta=approach.theta*(1-t);
  const axis=result.axis;
  axis.x=approach.axisUp*upAtAim.x+approach.axisRight*right.x;
  axis.y=approach.axisUp*upAtAim.y+approach.axisRight*right.y;
  axis.z=approach.axisUp*upAtAim.z+approach.axisRight*right.z;
  // Rodrigues about an axis perpendicular to the aim.
  const turned=cross(axis,aim,result.direction),cos=Math.cos(theta),sin=Math.sin(theta);
  const direction=result.direction;
  direction.x=aim.x*cos+turned.x*sin;direction.y=aim.y*cos+turned.y*sin;direction.z=aim.z*cos+turned.z*sin;
  normalize(direction,direction,aim);
  const up=orthonormal(blend(approach.up0,upAtAim,t,result.up),direction,result.up);
  return {position,direction,up};
}

// The way to an aircraft that the camera then rides with (globe.js focus). It carries the view itself, not only the
// camera's place: the way it looks, how steeply, how far off the aircraft is and where in the picture it stands all go
// from where they are to where they end together, and the place follows from them. So the picture turns once, the short
// way round and no more abruptly than the distance closes, the aircraft crosses it in a straight line, the horizon
// stays level, and the last frame is the one the follow camera goes on from. (Blending the two places instead turned the
// picture in a moment where they lay on opposite sides, and left the turn in behind the aircraft for after the arrival.)
//
// Measured east, north and up from the aircraft, which goes on flying and turning meanwhile. Angles are in radians:
// `heading` clockwise from north, `pitch` above level, `across` and `above` where the aircraft stands in the picture,
// to the right of its middle and over it.
const level=(heading,pitch)=>{
  const s=Math.sin(heading),c=Math.cos(heading),k=Math.cos(pitch),h=Math.sin(pitch);
  return {direction:{x:s*k,y:c*k,z:h},up:{x:-s*h,y:-c*h,z:k}};
};
// Express the final off-centre line of sight in the same coordinates used at departure.
// Keep the aircraft's bearing continuous even as the direction crosses north.
export function rideDestination(offset, side, lift, facing, turn) {
  const x=side.x-offset.x,y=side.y-offset.y;
  const heading=Math.atan2(x,y),pitch=Math.atan2(lift-offset.z,Math.hypot(x,y));
  const {direction,up}=level(heading,pitch);
  const {range,across,above}=rideView(offset,direction,up);
  const relative=heading-facing;
  return {range,turn:turn+Math.atan2(Math.sin(relative),Math.cos(relative)),pitch,across,above};
}

export function rideView(offset,direction,up) {
  const range=Math.max(1,Math.hypot(offset.x,offset.y,offset.z)),flat=Math.hypot(direction.x,direction.y);
  // Looking straight down (or up) the top of the picture says which way it faces.
  const steep=flat<.02,sign=direction.z>0?-1:1;
  const heading=steep?Math.atan2(sign*up.x,sign*up.y):Math.atan2(direction.x,direction.y),pitch=Math.atan2(direction.z,flat);
  // What a level view of that heading and pitch leaves over (a tilted horizon, the hair's breadth from straight down).
  const flush=level(heading,pitch),right=cross(direction,up,{});
  const toward={x:-offset.x/range,y:-offset.y/range,z:-offset.z/range};
  const side=dot(toward,right),over=dot(toward,up),aside=Math.hypot(side,over),angle=Math.atan2(aside,dot(toward,direction));
  const scale=aside>1e-9?angle/aside:0;
  return {range,heading,pitch,across:side*scale,above:over*scale,
    rest:{direction:sub(direction,flush.direction,{}),up:sub(up,flush.up,{})}};
}
// The view at progress t from `start` (rideView) to `end`: {range, turn (from the start's heading, the way round it
// goes), pitch, across, above}. The camera's offset from the aircraft, and the directions it looks and holds up.
export function ridePose(start,end,t,result={}) {
  const left=1-t,view=level(start.heading+end.turn*t,start.pitch+(end.pitch-start.pitch)*t);
  const direction=normalize(blendIn(view.direction,start.rest.direction,left),result.direction??={},view.direction);
  const up=orthonormal(blendIn(view.up,start.rest.up,left),direction,result.up??={});
  const right=cross(direction,up,{}),across=start.across*left+(end.across??0)*t,above=start.above*left+(end.above??0)*t;
  const angle=Math.hypot(across,above),share=angle>1e-9?Math.sin(angle)/angle:1,ahead=Math.cos(angle);
  const range=Math.exp(Math.log(start.range)+(Math.log(Math.max(1,end.range))-Math.log(start.range))*t);
  const offset=result.offset??={};
  offset.x=-range*(direction.x*ahead+(right.x*across+up.x*above)*share);
  offset.y=-range*(direction.y*ahead+(right.y*across+up.y*above)*share);
  offset.z=-range*(direction.z*ahead+(right.z*across+up.z*above)*share);
  return {offset,direction,up,above};
}
// Where a line of sight passes an aircraft, measured from it: a camera at `offset` that looks along `direction` can turn
// round that point without the picture moving. It is the place on the line straight above or below the aircraft or, looking
// steeply, the nearest one. Null where the aircraft is out of the picture altogether.
export function sightPast(offset,direction) {
  const flat=Math.hypot(direction.x,direction.y),range=Math.hypot(offset.x,offset.y,offset.z);
  const seen=ahead=>ahead>range*.3&&ahead<range*3;
  let ahead=flat>.5?-(offset.x*direction.x+offset.y*direction.y)/(flat*flat):NaN;
  if(!seen(ahead))ahead=-dot(offset,direction);
  if(!seen(ahead))return null;
  return {x:offset.x+direction.x*ahead,y:offset.y+direction.y*ahead,z:offset.z+direction.z*ahead};
}
const blendIn=(a,b,w)=>({x:a.x+b.x*w,y:a.y+b.y*w,z:a.z+b.z*w});
