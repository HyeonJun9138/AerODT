import {GEAR_BEAM_GLSL} from './airframe_lighting.js';
import {WIDE_ROTOR_CHANNELS} from './rotor_spin.js';
import {deckUnder,rotorDisks,rotorNodes,rotorSmear} from './rotor_disks.js';

export const SPRAY_SHADER=`
${GEAR_BEAM_GLSL}
uniform vec4 u_sprayEye;
uniform vec4 u_sprayNose;
uniform vec4 u_sprayTop;
float precipitationBeam(vec3 pos){
  if(u_sprayEye.w<=0.)return 0.;
  vec3 rel=mat3(u_localEast,u_localNorth,cross(u_localEast,u_localNorth))*pos;
  vec3 f=u_sprayNose.xyz,h=u_sprayTop.xyz;
  vec3 at=u_sprayEye.xyz+vec3(dot(rel,f),dot(rel,h),dot(rel,cross(f,h)))*u_sprayTop.w;
  return u_sprayEye.w*min(1.,gearBeam(at-gearLens,u_sprayNose.w));
}
// Only the extra quads are seeded above one. Keep the bound on the same
// camera-relative sphere as falling precipitation. A short wet sheet and
// lighter snow curls drift with the same wind as the surrounding drops.
// One foot of a wash per rotor, however many: the quads are shared out between them.
uniform vec4 u_washFoot[${WIDE_ROTOR_CHANNELS}];
uniform vec3 u_washRotors;   // how many, and against KP-2A's: their size, and how far off the sheet is seen
void sprayMotion(vec4 seed,mat3 localToEye) {
  gl_Position=vec4(2.,2.,2.,1.);
  v_drop=vec4(0.);
  v_shape=vec4(0.);
  if(u_washRotors.x<1.)return;
  vec4 hub=u_washFoot[int(min(seed.x*u_washRotors.x,u_washRotors.x-1.))];
  if(hub.w<.005)return;
  float rain=u_particleFlow.z,snow=u_particleFlow.w;
  float flake=step(rain/max(.0001,rain+snow),fract(seed.y*77.87+seed.x*35.73));
  float wet=mix(rain,snow,flake);
  float haze=step(.63,seed.w);
  float size=fract(seed.x*53.+seed.z*28.31);
  // Integer cycles over the wrapped weather time, including on pause.
  float rate=(7.+floor(size*6.)+4.*(1.-flake)-2.*haze)*.125;
  float age=fract(u_particleLight.z*rate+seed.z);
  float puff=smoothstep(.0,.19,age)*(1.-smoothstep(.43,1.,age));
  float visibility=puff*sqrt(wet)*hub.w*u_particleLight.x;
  if(visibility<.02)return;
  float turn=mix(-1.,1.,step(.5,fract(seed.x*14.7)));
  float swing=4.*age+seed.x*63.,twist=turn*(.16+.59*flake+.28*haze);
  float angle=seed.y*6.2831853+.21*sin(swing)+twist*age;
  vec2 axis=vec2(cos(angle),sin(angle));
  float travel=age*(1.37-.37*age);
  float lengthM=(3.4+size*2.1)*(.31+.69*hub.w);
  float heightM=(.18+seed.w*.41+.22*haze+flake*(.2+size*.72))*(.17+.83*hub.w);
  vec2 drift=u_particleFlow.xy*mix(.13,.36,flake);
  float dt=age/rate;
  vec3 pos=hub.xyz;
  float radial=(.48+seed.w*.92)*u_washRotors.y+lengthM*travel;
  pos.xy+=axis*radial+drift*dt;
  float lift=4.*age*(1.-age);
  float curl=8.*age+seed.x*34.;
  float loft=.66+.34*age+.27*flake*sin(curl);
  pos.z+=.025+heightM*lift*loft;
  float d=length(pos);
  visibility*=(1.-smoothstep(18.,26.,d/u_washRotors.z))*smoothstep(1.6,4.2,d);
  if(visibility<.018)return;
  vec3 velocity=vec3(drift+axis*(lengthM*(1.37-.74*age)*rate),heightM*(4.-8.*age)*rate);
  if(flake>.5){
    // A grain turns around the rotor and rolls over the crest of the plume.
    // Align its short trail with the tangent of that exact path.
    velocity.xy+=vec2(-axis.y,axis.x)*(radial*(.84*cos(swing)+twist)*rate);
    velocity.z=heightM*rate*((4.-8.*age)*loft+lift*(.34+2.16*cos(curl)));
    velocity-=u_particleEye.xyz;
  }
  vec4 cp=czm_projection*vec4(localToEye*pos,1.);
  if(cp.w<.08||any(greaterThan(abs(cp.xy),vec2(cp.w*1.25))))return;
  vec4 shift=czm_projection*vec4(localToEye*velocity,0.);
  vec2 dir=(cp.w*shift.xy-shift.w*cp.xy)*czm_viewport.zw/(2.*cp.w*cp.w);
  vec2 along=length(dir)>.01?normalize(dir):vec2(0.,1.);
  float ppm=czm_viewport.w*czm_projection[1][1]/(2.*cp.w);
  float scale=clamp(czm_viewport.w/850.,.78,2.4);
  float wetRadius=(.002+.003*size)*mix(1.,1.05+size*.64,flake);
  // Water off the pavement flies in drops as fine as those that fall.
  float r=clamp(ppm*wetRadius*mix(.5,1.,flake)+mix(.56,.96,flake)*scale,mix(.66,1.,flake),mix(1.9,3.6,flake)*scale);
  float span=r+min(mix(.006,.003,flake)*length(dir),mix(6.,2.6,flake)*scale);
  if(haze>.5){
    r=min(52.*scale,ppm*(.21+.31*age+.18*size+flake*.09));
    span=r*(1.1+.49*size+flake*(.24+.58*age));
  }
  vec2 px=vec2(-along.y,along.x)*weatherCorner.x*r+along*weatherCorner.y*span;
  cp.xy+=px*cp.w*2./czm_viewport.zw;
  gl_Position=cp;
  v_beam=precipitationBeam(pos);
  float weight=mix(mix(.34+size*.16,.49+size*.22,flake),.064+.018*flake,haze);
  // Unlit powder scatters very little at night. Keep light in the beam.
  weight*=mix(mix(.53,.275,haze),1.,max(v_beam,u_particleLight.y));
  v_drop=vec4(weatherCorner,visibility*weight,flake);
  v_shape=vec4(mix(span/r,1.,haze),size,d,haze*2.);
}
`;

// Rendering only. Position the near-surface sheet from the visible hubs,
// the pitch of each shaft and the actual pilot-detail pavement.
// This is a visual cue, not a predicted wind field or a force on the vehicle.
const KP2_RADIUS_M=1.133;   // as drawn; the sheet was drawn for it
// A wider aircraft is looked at from further off, and its spray is seen from there. KP-2A's hubs lie 3.3 m round their middle.
const KP2_ROUND_M=3.6,FAR_MOST=2.2;
const smooth=(a,b,x)=>{
  const q=Math.min(1,Math.max(0,(x-a)/(b-a)));
  return q*q*(3-2*q);
};

// How far the furthest hub is from the middle of them all (m).
function roundOf(disks){
  const n=disks.length||1,mid=k=>disks.reduce((sum,{hub})=>sum+hub[k],0)/n,x=mid('x'),y=mid('y'),z=mid('z');
  return disks.reduce((most,{hub})=>Math.max(most,Math.hypot(hub.x-x,hub.y-y,hub.z-z)),0);
}

function intoENU(p,east,north,up){
  const x=p.x,y=p.y,z=p.z;
  p.x=x*east.x+y*east.y+z*east.z;
  p.y=x*north.x+y*north.y+z*north.z;
  p.z=x*up.x+y*up.y+z*up.z;
}

export class RotorSpray {
  constructor(C) {
    this.C=C;
    this.sources=Array.from({length:WIDE_ROTOR_CHANNELS},()=>new C.Cartesian4());
    this.rotors={x:0,y:1,z:1};
    this.uniforms={u_washFoot:this.sources,u_washRotors:this.rotors,
      u_sprayEye:new C.Cartesian4(),u_sprayNose:new C.Cartesian4(),u_sprayTop:new C.Cartesian4()};
    this.point=new C.Cartesian3();this.axis=new C.Cartesian3();
    this.local=new C.Cartesian3();this.up=new C.Cartesian3();
  }

  light(lamps) {
    const u=this.uniforms;
    u.u_sprayEye.w=0;
    if(!(lamps?.eye.w>0&&lamps.nose.w>0))return;
    Object.assign(u.u_sprayEye,lamps.eye);
    if(lamps.skid)u.u_sprayEye.y-=.15364;
    u.u_sprayEye.w=Math.min(1.55,u.u_sprayEye.w*lamps.nose.w);
    Object.assign(u.u_sprayNose,lamps.nose);
    Object.assign(u.u_sprayTop,lamps.top);
    u.u_sprayNose.w=lamps.bank.z;
  }

  update(rig,decks,eye,east,north) {
    this.rotors.x=0;
    const model=rig?.model;
    if(!model?.show||!model.ready||!decks?.size||model.isDestroyed?.())return;
    const nodes=rotorNodes(rig.rotors),m=model.modelMatrix;
    // The filtered per-shaft values of the actual motion-blur meshes.
    if(!m||nodes.length>WIDE_ROTOR_CHANNELS||!nodes.some(n=>rotorSmear(model,n.exposure_channel)>.15))return;
    const x=m[12]-eye.x,y=m[13]-eye.y,z=m[14]-eye.z;
    const away=Math.hypot(x,y,z);
    if(away>40*FAR_MOST)return;
    const {C,point:p,axis,local,up}=this;
    const deck=deckUnder(C,decks,m,local);
    if(!deck||deck.height>=8)return;
    const drawn=rotorDisks(C,model,nodes),far=Math.min(FAR_MOST,Math.max(1,roundOf(drawn)/KP2_ROUND_M));
    const amount=(1-smooth(22,40,away/far))*(1-smooth(.15,8,deck.height))*smooth(3,10,deck.margin);
    if(!amount)return;
    up.x=east.y*north.z-east.z*north.y;
    up.y=east.z*north.x-east.x*north.z;
    up.z=east.x*north.y-east.y*north.x;
    const ground=x*up.x+y*up.y+z*up.z-deck.height;
    let count=0,radius=0;
    for(const rotor of drawn){
      const h=this.sources[count++];
      h.w=0;radius=Math.max(radius,rotor.radius_m);
      const intensity=smooth(.15,.87,rotorSmear(model,rotor.channel));
      if(!intensity)continue;
      // Subtract the camera in double precision, upload metres only.
      p.x=rotor.hub.x-eye.x;p.y=rotor.hub.y-eye.y;p.z=rotor.hub.z-eye.z;
      axis.x=rotor.axis.x;axis.y=rotor.axis.y;axis.z=rotor.axis.z;
      intoENU(p,east,north,up);intoENU(axis,east,north,up);
      if(!(axis.z>.72)||!(p.z>ground))continue;
      const ray=(p.z-ground)/axis.z;
      h.x=p.x-ray*axis.x;h.y=p.y-ray*axis.y;h.z=ground;
      h.w=amount*intensity*smooth(.72,.98,axis.z);
    }
    this.rotors.x=count;this.rotors.z=far;
    const size=radius/KP2_RADIUS_M;
    this.rotors.y=!(size>0)||Math.abs(size-1)<.02?1:Math.min(4,Math.max(.6,size));
  }
}
