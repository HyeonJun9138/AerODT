import {GEAR_BEAM_GLSL} from './airframe_lighting.js';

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
uniform vec4 u_washFL;
uniform vec4 u_washFR;
uniform vec4 u_washRL;
uniform vec4 u_washRR;
void sprayMotion(vec4 seed,mat3 localToEye) {
  vec4 hub=seed.x<.5?(seed.x<.25?u_washFL:u_washFR):(seed.x<.75?u_washRL:u_washRR);
  gl_Position=vec4(2.,2.,2.,1.);
  v_drop=vec4(0.);
  v_shape=vec4(0.);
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
  float angle=seed.y*6.2831853+.21*sin(4.*age+seed.x*63.)+.34*(age-.5);
  vec2 axis=vec2(cos(angle),sin(angle));
  float travel=age*(1.37-.37*age);
  float lengthM=(3.4+size*2.1)*(.56+.44*hub.w);
  float heightM=(.18+seed.w*.41+.22*haze+flake*(.2+size*.72))*(.28+.72*hub.w);
  vec2 drift=u_particleFlow.xy*mix(.09,.24,flake);
  float dt=age/rate;
  vec3 pos=hub.xyz;
  pos.xy+=axis*(.48+lengthM*travel+seed.w*.92)+drift*dt;
  pos.z+=.025+heightM*(4.*age*(1.-age))*(.66+.34*age);
  float d=length(pos);
  visibility*=(1.-smoothstep(18.,26.,d))*smoothstep(1.6,4.2,d);
  if(visibility<.018)return;
  vec3 velocity=vec3(drift+axis*(lengthM*(1.37-.74*age)*rate),heightM*(4.-8.*age)*rate);
  vec4 cp=czm_projection*vec4(localToEye*pos,1.);
  if(cp.w<.08||any(greaterThan(abs(cp.xy),vec2(cp.w*1.25))))return;
  vec4 shift=czm_projection*vec4(localToEye*velocity,0.);
  vec2 dir=(cp.w*shift.xy-shift.w*cp.xy)*czm_viewport.zw/(2.*cp.w*cp.w);
  vec2 along=length(dir)>.01?normalize(dir):vec2(0.,1.);
  float ppm=czm_viewport.w*czm_projection[1][1]/(2.*cp.w);
  float scale=clamp(czm_viewport.w/850.,.78,2.4);
  float wetRadius=(.002+.003*size)*mix(1.,2.65,flake);
  float r=clamp(ppm*wetRadius+.96*scale,1.,3.6*scale);
  float span=r+min(.007*length(dir),7.*scale);
  if(haze>.5){
    r=min(52.*scale,ppm*(.21+.31*age+.18*size+flake*.21));
    span=r*(1.1+.49*size);
  }
  vec2 px=vec2(-along.y,along.x)*weatherCorner.x*r+along*weatherCorner.y*span;
  cp.xy+=px*cp.w*2./czm_viewport.zw;
  gl_Position=cp;
  v_beam=precipitationBeam(pos);
  float weight=mix(.49+size*.22,.064+.031*flake,haze);
  // Unlit powder scatters very little at night. Keep light in the beam.
  weight*=mix(mix(.53,.275,haze),1.,max(v_beam,u_particleLight.y));
  v_drop=vec4(weatherCorner,visibility*weight,flake);
  v_shape=vec4(mix(span/r,1.,haze),size,d,haze*2.);
}
`;

// Rendering only. Position the near-surface sheet from the visible KP-2
// hubs, the pitch of each shaft and the actual pilot-detail pavement.
// This is a visual cue, not a predicted wind field or a force on the vehicle.
const CHANNEL=['x','y','z','w'];
const smooth=(a,b,x)=>{
  const q=Math.min(1,Math.max(0,(x-a)/(b-a)));
  return q*q*(3-2*q);
};

function attach(rig) {
  const {model,rotors}=rig;
  const spec=(rotors?.legacy??rotors)?.spinning;
  if(spec?.length!==4||!model.getNode)return null;
  const datum=model.getNode('Flight_ground_datum');
  const left=model.getNode('KP2_front_L'),right=model.getNode('KP2_front_R');
  if(!datum||!left||!right)return null;
  const hubs=[];
  for(const {name,exposure_channel:i} of spec){
    const blade=model.getNode(name);
    if(!blade||!Number.isInteger(i)||i<0||i>3||hubs[i])return null;
    hubs[i]={blade,mount:i===0?left:i===1?right:null};
  }
  return {datum,hubs};
}

// The deck material is only alive for the two nearest ports. Guard both its
// actual vertical plane and the bounds in the deck's own, possibly rotated,
// texture coordinates. Never assume that ellipsoid height is AGL.
export function surface(C,decks,m,local) {
  for(const {deck,worldToDeck,turn,painted} of decks.values()){
    if(!deck?.ready||deck.show===false||!worldToDeck||!painted)continue;
    C.Matrix4.getTranslation(m,local);
    C.Matrix4.multiplyByPoint(worldToDeck,local,local);
    if(local.z<-.45||local.z>=8)continue;
    const x=local.x*turn.cos+local.y*turn.sin-painted.origin_m[0];
    const y=local.y*turn.cos-local.x*turn.sin-painted.origin_m[1];
    const margin=Math.min(x,y,painted.width_m-x,painted.depth_m-y);
    if(margin>3)return (1-smooth(.15,8,local.z))*smooth(3,10,margin);
  }
  return 0;
}

// glTF +Y is up and +Z is starboard. Cesium maps them to +Z and -Y.
function intoBody(p,scale){
  const z=p.z;
  p.x*=scale;p.z=p.y*scale;p.y=-z*scale;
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
    this.sources=[new C.Cartesian4(),new C.Cartesian4(),new C.Cartesian4(),new C.Cartesian4()];
    const [u_washFL,u_washFR,u_washRL,u_washRR]=this.sources;
    this.uniforms={u_washFL,u_washFR,u_washRL,u_washRR,
      u_sprayEye:new C.Cartesian4(),u_sprayNose:new C.Cartesian4(),u_sprayTop:new C.Cartesian4()};
    this.bindings=new WeakMap();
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
    for(const h of this.sources)h.w=0;
    const model=rig?.model;
    if(!model?.show||!model.ready||!decks?.size||model.isDestroyed?.())return;
    // Same four filtered per-shaft values as the actual motion-blur meshes.
    const spin=model.customShader?.uniforms?.u_rotorExposure?.value;
    const m=model.modelMatrix,scale=model.scale;
    if(!spin||!m||!(scale>0)||Math.max(spin.x,spin.y,spin.z,spin.w)<=.15)return;
    const x=m[12]-eye.x,y=m[13]-eye.y,z=m[14]-eye.z;
    const fade=1-smooth(22,40,Math.hypot(x,y,z));
    if(!fade)return;
    const {C,point:p,axis,local,up}=this,M=C.Matrix4;
    const amount=fade*surface(C,decks,m,local);
    if(!amount||!rig.rotors)return;
    if(!this.bindings.has(model))this.bindings.set(model,attach(rig));
    const attached=this.bindings.get(model);
    if(!attached)return;
    up.x=east.y*north.z-east.z*north.y;
    up.y=east.z*north.x-east.x*north.z;
    up.z=east.x*north.y-east.y*north.x;
    const ground=x*up.x+y*up.y+z*up.z-local.z;
    for(let i=0;i<4;i++){
      const intensity=smooth(.15,.87,spin[CHANNEL[i]]);
      if(!intensity)continue;
      const {blade,mount}=attached.hubs[i],datum=attached.datum.matrix;
      M.getTranslation(blade.matrix,p);
      axis.x=blade.matrix[4];axis.y=blade.matrix[5];axis.z=blade.matrix[6];
      if(mount) {
        M.multiplyByPoint(mount.matrix,p,p);
        M.multiplyByPointAsVector(mount.matrix,axis,axis);
      }
      M.multiplyByPoint(datum,p,p);
      M.multiplyByPointAsVector(datum,axis,axis);
      intoBody(p,scale);intoBody(axis,1);
      M.multiplyByPointAsVector(m,p,p);
      M.multiplyByPointAsVector(m,axis,axis);
      // Subtract camera and model in double precision, upload metres only.
      p.x+=x;p.y+=y;p.z+=z;
      intoENU(p,east,north,up);intoENU(axis,east,north,up);
      const normal=axis.z/Math.hypot(axis.x,axis.y,axis.z);
      if(!(normal>.72)||!(p.z>ground))continue;
      const ray=(p.z-ground)/axis.z,h=this.sources[i];
      h.x=p.x-ray*axis.x;h.y=p.y-ray*axis.y;h.z=ground;
      h.w=amount*intensity*smooth(.72,.98,normal);
    }
  }
}
