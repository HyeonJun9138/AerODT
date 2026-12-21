// All room lengths are relative to the larger of span, rotor envelope and length.
// Local +X is the aircraft nose, +Y is up and +Z is starboard.
export const chamber=Object.freeze({
  halfLength:1.88,halfWidth:1.12,halfHeight:.68,bevel:.255,
  screen:2.17,screenRadius:.625,deck:-.68
});

// The same rated tip speed as electric_lab/motion.py for visual and
// acoustic rotor phase. Physical shaft speed is independent of slow motion.
export function rotorTopRpm(diameterM){
  const diameter=Number.isFinite(diameterM)&&diameterM>0?diameterM:.3;
  return 60*Math.min(192,122+2*diameter)/(Math.PI*diameter);
}

// A rotor hub can be off-axis in both directions relative to its tilt
// hinge. The glTF markers, panel wake and thrust stand share this transform.
export function diskPose(m,tilt=0){
  const angle=(m.pusher?90:m.tilt?tilt:0)*Math.PI/180;
  const s=Math.sin(angle),c=angle===Math.PI/2?0:Math.cos(angle);
  const x=m.shaft_x_m??0,y=m.disk_up_m??0;
  return {angle,s,c,x:m.x+c*x+s*y,y:m.z+c*y-s*x,z:m.y};
}

const {halfLength:l,halfWidth:w,halfHeight:h,bevel:c}=chamber;
const walls=[
  [1,0,0,l],[-1,0,0,l],[0,1,0,h],[0,-1,0,h],[0,0,1,w],[0,0,-1,w]
];
for(const y of [-1,1])for(const z of [-1,1])walls.push([0,y,z,h+w-c]);

// The orbit centre is inside the convex test section. Intersect its camera ray
// with the eight panels and both end faces before changing the lens, so that
// the operator can still zoom out and see the aircraft from the ceiling.
export function cameraFraction(from,to,margin=.072){
  let result=1;
  for(const [x,y,z,d] of walls){
    const dot=x*from.x+y*from.y+z*from.z;
    const travel=x*to.x+y*to.y+z*to.z-dot;
    if(travel>0)result=Math.min(result,(d-margin*Math.hypot(x,y,z)-dot)/travel);
  }
  return Math.max(0,result);
}

export function confineCamera(p,margin=.072){
  // Slide along a wall instead of stopping all motion on contact.
  for(const [x,y,z,d] of walls){
    const n=x*x+y*y+z*z;
    const excess=(p.x*x+p.y*y+p.z*z-d+margin*Math.sqrt(n))/n;
    if(excess>0){p.x-=x*excess;p.y-=y*excess;p.z-=z*excess;}
  }
  return p;
}

// Angles specify the source in the level test room, not the velocity.
// The inflow comes from starboard at +90° and from above at +90° elevation.
// Body panel axes are aft, up, starboard. The floor stays level as the rig
// pitches. A null direction preserves the axial tunnel and still-air stand.
export function inletVector(tunnel,alpha){
  const {azimuth=0,elevation=0}=tunnel.inlet??{};
  if(tunnel.speed<=.04||(!azimuth&&!elevation))return null;
  const yaw=azimuth*Math.PI/180,alt=elevation*Math.PI/180;
  const clean=n=>Math.abs(n)<1e-12?0:n;
  const along=clean(Math.cos(alt)*Math.cos(yaw));
  const vertical=clean(-Math.sin(alt));
  const w=clean(-Math.cos(alt)*Math.sin(yaw));
  const a=Math.cos(alpha),s=Math.sin(alpha);
  return {azimuth,elevation,along,vertical,w,u:a*along-s*vertical,v:s*along+a*vertical};
}
