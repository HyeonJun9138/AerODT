import {RotorSpray,SPRAY_SHADER} from './rotor_spray.js';

// A local ENU volume, shared by the single-flight and operations viewers.
// The camera travels through the volume. Positions wrap only on its invisible
// outer boundary. No entities, per-drop callbacks, or CPU vertex uploads in flight.
const CELL=48;
const wrap=value=>value-CELL*Math.floor(value/CELL);
const clip=(a,b,x)=>Math.max(a,Math.min(b,x));

export function precipitationMesh(anchor,drops,spray=0){
  const count=drops+spray;
  if(!Number.isInteger(drops)||!Number.isInteger(spray)||drops<1||spray<0||count>(spray?16383:16384))throw new RangeError('precipitation quad count');
  const positions=new Float64Array(count*12),seeds=new Float32Array(count*16);
  const corners=new Int8Array(count*8),indices=new Uint16Array(count*6);
  let state=0x37ac3f1;
  const rnd=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
  const square=[-1,-1,1,-1,1,1,-1,1];
  for(let i=0;i<count;i++){
    const x=(i<drops?0:1)+rnd(),y=rnd(),z=rnd(),w=rnd(),base=i*4;
    for(let j=base;j<base+4;j++){
      positions[3*j]=anchor.x;positions[3*j+1]=anchor.y;positions[3*j+2]=anchor.z;
      seeds[4*j]=x;seeds[4*j+1]=y;seeds[4*j+2]=z;seeds[4*j+3]=w;
    }
    corners.set(square,i*8);
    const k=i*6;
    indices[k]=base;indices[k+1]=base+1;indices[k+2]=base+2;
    indices[k+3]=base;indices[k+4]=base+2;indices[k+5]=base+3;
  }
  return {positions,seeds,corners,indices};
}

// Project the velocity at the drop, not an assumed vertical screen direction.
// Streak length follows exposure, range, relative airspeed and the lens.
export const RAIN_VERTEX=`
in vec3 position3DHigh;
in vec3 position3DLow;
in float batchId;
in vec4 weatherSeed;
in vec2 weatherCorner;
uniform vec3 u_localEast;
uniform vec3 u_localNorth;
uniform vec4 u_particleOrigin;
uniform vec4 u_particleFlow;
uniform vec4 u_particleLight;
uniform vec4 u_particleEye;
out vec4 v_drop;
out vec4 v_shape;
out float v_beam;
${SPRAY_SHADER}
void main(){
  v_beam=0.;
  vec4 seed=weatherSeed;
  vec3 up=cross(u_localEast,u_localNorth);
  mat3 localToEye=czm_viewRotation*mat3(u_localEast,u_localNorth,up);
  if(seed.x>=1.){
    seed.x-=1.;
    sprayMotion(seed,localToEye);
    return;
  }
  float rain=u_particleFlow.z,snow=u_particleFlow.w;
  float flake=step(rain/max(.0001,rain+snow),fract(seed.y*77.87+seed.x*35.73));
  float amount=mix(rain,snow,flake);
  float activeAmount=smoothstep(seed.w-.12,seed.w+.035,.16+amount*.98);
  v_drop=vec4(weatherCorner,0.,0.);
  v_shape=vec4(0.);
  gl_Position=vec4(2.,2.,2.,1.);
  if(activeAmount<.003)return;
  float nearField=step(.64,fract(seed.z*8.31+seed.w));
  float span=48.-24.*nearField;
  float phase=seed.w*6.2831853+seed.z*4.8;
  float clock=u_particleLight.w;
  vec3 offset=vec3(u_particleOrigin.xy,mix(u_particleOrigin.z,u_particleOrigin.w,flake));
  vec3 pos=seed.xyz*span-offset;
  float size=fract(dot(seed.xyz,vec3(93.37,51.27,38.21)));
  // Size-dependent settling. 192 seconds times a quarter metre
  // per second wraps exactly once in either of the nested grids.
  float rateOffset=.25*floor(.5+(size-.5)*mix(14.,4.,flake));
  pos.z-=rateOffset*u_particleLight.z;
  vec3 flutter=vec3(0.);
  if(flake>.5){
    // The same flutter moves the flake and tilts its short exposure.
    // Quarter-frequency steps keep the path and its tangent continuous
    // across the eight-pi wrap, without synchronising all the flakes.
    float rate=.75+.25*floor(4.*seed.y);
    vec3 angle=clock*vec3(rate,rate+.25,rate+.5)+vec3(phase,phase+size*4.,phase);
    float drift=.09+size*.26;
    pos+=vec3(drift*sin(angle.x),drift*cos(angle.y),.12*cos(angle.z));
    flutter=vec3(rate*drift*cos(angle.x),-(rate+.25)*drift*sin(angle.y),-.12*(rate+.5)*sin(angle.z));
  }else{
    pos.xy+=vec2(.03*sin(clock+phase),.017*cos(clock+phase));
  }
  pos=mod(pos+span*.5,span)-span*.5;
  float d=length(pos);
  float edge=(1.-smoothstep(.37,.497,d/span))*smoothstep(1.65,3.8,d);
  float alpha=activeAmount*edge*sqrt(amount)*u_particleLight.x;
  if(alpha<.003)return;
  vec4 clipPos=czm_projection*vec4(localToEye*pos,1.);
  if(clipPos.w<.08||any(greaterThan(abs(clipPos.xy),vec2(clipPos.w*1.08))))return;
  v_beam=precipitationBeam(pos);
  vec3 speed=vec3(u_particleFlow.xy,-mix(6.5,1.2,flake)-rateOffset)+flutter-u_particleEye.xyz;
  vec4 shift=czm_projection*vec4(localToEye*speed,0.);
  vec2 flow=(clipPos.w*shift.xy-shift.w*clipPos.xy)*czm_viewport.zw/(2.*clipPos.w*clipPos.w);
  float defocus=1.-smoothstep(1.8,5.8,d);
  float pixelsPerMeter=czm_viewport.w*czm_projection[1][1]/(2.*clipPos.w);
  float pixelScale=clamp(czm_viewport.w/850.,.78,2.4);
  float r=mix(.00068+.00092*size,.0022+.011*size*size,flake)*pixelsPerMeter;
  float softness=mix(1.13,.99,flake)*pixelScale;
  float radius=clamp(r+softness*(1.+defocus*1.75),.76,mix(2.25,6.,flake)*pixelScale);
  // A short shutter at high speed keeps rain fine instead of drawing a fan.
  float exposure=mix(.018,.0045,flake)/(1.+.025*length(u_particleEye.xyz));
  float trail=min(26.*pixelScale,length(flow)*exposure*(.53+seed.x*.44));
  vec2 along=length(flow)>.01?normalize(flow):vec2(0.,1.);
  vec2 across=vec2(-along.y,along.x);
  float halfLength=radius+trail*.5;
  vec2 px=across*weatherCorner.x*radius+along*(weatherCorner.y*halfLength-trail*.5);
  clipPos.xy+=px*clipPos.w*2./czm_viewport.zw;
  gl_Position=clipPos;
  // A wide, defocused particle and a fast streak spread their light
  // over more pixels. Distant drops contribute to the curtain instead.
  float glint=.86+.14*sin(phase*17.+clock*(1.5+flake));
  float weight=mix(.44+.27*size,.49+.48*size,flake)*glint;
  weight*=1.-mix(.44,.29,flake)*smoothstep(7.,22.,d);
  weight*=inversesqrt(1.+.036*trail/pixelScale);
  v_drop=vec4(weatherCorner,alpha*weight*(1.-.58*defocus),flake);
  v_shape=vec4(halfLength/radius,size,d,defocus);
}`;

export const RAIN_FRAGMENT=`
in vec4 v_drop;
in vec4 v_shape;
in float v_beam;
uniform vec4 u_particleLight;
void main(){
  vec2 q=abs(v_drop.xy);
  q.y=max(0.,q.y*v_shape.x-(v_shape.x-1.));
  float r2=dot(q,q);
  float core=1.-smoothstep(.03,1.,r2);
  float fringe=1.-smoothstep(.0,.87,abs(v_drop.x));
  float taper=.48+.52*smoothstep(-1.,.88,v_drop.y);
  float drop=core*(.34+.66*fringe)*taper;
  float flake=core*(.67+.33*core);
  float a=v_drop.z*mix(drop,flake,v_drop.w);
  if(v_shape.w>1.) {
    float grain=sin(v_drop.x*7.+v_shape.y*17.)*sin(v_drop.y*5.+v_shape.y*35.);
    a=v_drop.z*core*core*(.92+.15*grain);
  }
  a*=1.+v_beam*.8;
  if(a<.007)discard;
  vec3 sky=mix(vec3(.54,.68,.84),vec3(.82,.89,.96),u_particleLight.y);
  vec3 tint=mix(sky,vec3(1.,.992,.985),v_drop.w*.72+v_shape.y*.23);
  tint*=mix(.68,1.,u_particleLight.y);
  tint=mix(tint,vec3(1.,.97,.90),v_beam);
  out_FragColor=vec4(tint,min(a,.87));
}`;

// The built-in scene depth hides drops behind the aircraft and surrounding
// buildings. Only the primitive's bounding sphere follows the eye. Position
// within the sphere comes from the world meter offsets above.
export class PrecipitationVolume {
  constructor(C,scene,count=15360){
    this.C=C;this.scene=scene;this.count=count;
    this.primitive=null;this.lastTime=null;
    this.spray=new RotorSpray(C);
  }
  follow(rig,decks,lamps){
    if(!this.focus&&!rig)return;
    this.spray.light(rig?lamps:null);
    this.focus=rig;
    this.decks=rig?decks:null;
  }
  create(eye){
    const C=this.C;
    // Stay below the fixed restart index in a single 16-bit buffer.
    const extra=Math.min(16383-this.count,Math.floor(this.count*1008/15360));
    const anchor=this.anchor=C.Cartesian3.clone(eye),data=precipitationMesh(anchor,this.count,extra);
    const attribute=(values,componentsPerAttribute,componentDatatype)=>
      new C.GeometryAttribute({componentDatatype,componentsPerAttribute,values});
    const geometry=new C.Geometry({
      attributes:{
        position:attribute(data.positions,3,C.ComponentDatatype.DOUBLE),
        weatherSeed:attribute(data.seeds,4,C.ComponentDatatype.FLOAT),
        weatherCorner:attribute(data.corners,2,C.ComponentDatatype.BYTE),
      },
      indices:data.indices,primitiveType:C.PrimitiveType.TRIANGLES,
      boundingSphere:new C.BoundingSphere(anchor,28),
    });
    const appearance=new C.Appearance({
      translucent:true,closed:false,vertexShaderSource:RAIN_VERTEX,fragmentShaderSource:RAIN_FRAGMENT,
      renderState:C.Appearance.getDefaultRenderState(true,false,{
        depthTest:{enabled:true},depthMask:false,cull:{enabled:false},
      }),
    });
    this.offset=new C.Cartesian3();
    this.uniforms=appearance.uniforms={
      ...this.spray.uniforms,
      u_localEast:new C.Cartesian3(),u_localNorth:new C.Cartesian3(),
      u_particleOrigin:new C.Cartesian4(),u_particleFlow:new C.Cartesian4(),
      u_particleLight:new C.Cartesian4(),u_particleEye:new C.Cartesian4(),
    };
    this.primitive=this.scene.primitives.add(new C.Primitive({
      geometryInstances:new C.GeometryInstance({geometry}),appearance,asynchronous:false,
      compressVertices:false,allowPicking:false,releaseGeometryInstances:true,
    }));
  }
  update(p,v,height,visible){
    if(!this.place(p,v,height,visible)){this.lastTime=null;return;}
    const t=v.view.z,x=v.view.x,y=v.view.y;
    const motion=this.uniforms.u_particleEye;
    const dt=this.lastTime==null?0:t-this.lastTime;
    const dx=x-this.lastX,dy=y-this.lastY,dz=height-this.lastZ;
    if(dt>.0001&&dt<.25&&Math.hypot(dx,dy,dz)<dt*115){
      const f=1-Math.exp(-dt*14);
      motion.x+=f*(dx/dt-motion.x);motion.y+=f*(dy/dt-motion.y);motion.z+=f*(dz/dt-motion.z);
    }else motion.x=motion.y=motion.z=0;
    this.lastX=x;this.lastY=y;this.lastZ=height;this.lastTime=t;
  }
  // The volume round the scene's eye as it stands, without learning how
  // that eye moves. A second picture of the same scene from another eye
  // (the cockpit's camera view, shared_view_camera.js) asks for this before
  // it is drawn and again once the camera is back: its rain then falls
  // round its own lens, with the streaks of the flight the first picture
  // has measured, and the jump between the two eyes is never taken for
  // speed. Returns whether there is rain or snow to draw.
  place(p,v,height,visible){
    const {rain,snow,wind}=p.precipitation;
    const C=this.C,eye=this.scene.camera?.positionWC;
    const layer=p.cloud.base;
    const fade=clip(0,1,(layer+200-height)/280);
    if(!visible||!eye||!fade||!(rain+snow)||!C.Primitive||!this.scene.primitives){
      if(this.primitive)this.primitive.show=false;
      return false;
    }
    if(!this.primitive)this.create(eye);
    const volume=this.primitive;
    volume.show=true;
    C.Cartesian3.subtract(eye,this.anchor,this.offset);
    C.Matrix4.fromTranslation(this.offset,volume.modelMatrix);
    const u=this.uniforms,t=v.view.z,x=v.view.x,y=v.view.y;
    C.Cartesian3.clone(v.east,u.u_localEast);C.Cartesian3.clone(v.north,u.u_localNorth);
    this.spray.update(this.focus,this.decks,eye,v.east,v.north);
    // x/y are in whole metres in JS doubles until the final modulo. The
    // two nested volumes are 48 m and 24 m across, so either wraps exactly.
    const origin=u.u_particleOrigin;
    origin.x=wrap(x+v.weather.x);origin.y=wrap(y+v.weather.y);
    origin.z=wrap(height+t*6.5);origin.w=wrap(height+t*1.2);
    const flow=u.u_particleFlow;
    flow.x=wind[0];flow.y=wind[1];flow.z=rain;flow.w=snow;
    const light=u.u_particleLight;
    light.x=fade;light.y=p.tones.daylight;light.z=t%192;light.w=t%(8*Math.PI);
    return true;
  }
  destroy(){
    this.follow(null,null);
    if(this.primitive)this.scene.primitives.remove(this.primitive);
    this.primitive=null;this.uniforms=null;this.lastTime=null;
  }
}
