import {RotorSpray,SPRAY_SHADER} from './rotor_spray.js';

// Falling rain and snow round the eye, shared by the single-flight and operations viewers.
// Three boxes of drops, one inside the other, stand ahead of the lens and are drawn after the air and
// the grade (Pass.OVERLAY). A drop two metres off has no air in front of it: drawn with the city it was
// hazed and graded like a wall five kilometres away wherever the engine keeps no transparent layers
// (phones), and where it does, every streak went through the whole transparency compositor.
// The scene's own depth still hides what is behind a wall, an aircraft or the cockpit's frames.
// No entities, no per-drop callbacks and no vertex uploads in flight: one draw of instances.
export const PRECIPITATION_CELL=108;            // the widest box; the others are 1/3 and 1/9 of it
// All boxes, and the lower ones of a wide picture, fit whole into this many metres, and a quarter of a
// metre per second is whole boxes after four times as many seconds.
const COMMON=2*PRECIPITATION_CELL;
export const PRECIPITATION_WRAP=4*COMMON;
const wrap=value=>value-COMMON*Math.floor(value/COMMON);
const clip=(a,b,x)=>Math.max(a,Math.min(b,x));
const smooth=(a,b,x)=>{const t=clip(0,1,(x-a)/(b-a));return t*t*(3-2*t);};
const mix=(a,b,t)=>a+(b-a)*t;

// How fast an average drop and an average flake fall, in quarters of a metre per second (the clock wraps on those).
export const RAIN_FALL=8,SNOW_FALL=1.25;
// What the falling shows of the eye's own way. Left as it is, rain stands still in the picture of an aircraft that sinks
// as fast as it falls and runs upwards in a faster one, and in cruise it comes level out of one point ahead. Seen
// through a lens that travels with the aircraft both look like a fault. So the boxes are carried along with the eye by all
// but a part of its way: slow moves count almost whole, fast ones come up against a limit, and it always falls.
const ACROSS=11,CLIMB=10,SINK=.4;              // limits: m/s over the ground, m/s up, share of the fall down
const limited=(speed,most)=>speed/(1+Math.abs(speed)/most);
export function feltMotion(motion,felt={x:0,y:0,z:0,w:0}){
  const k=1/(1+Math.hypot(motion.x,motion.y)/ACROSS),{z}=motion;
  felt.x=motion.x*k;felt.y=motion.y*k;
  felt.z=limited(z,z>0?CLIMB:SINK*RAIN_FALL);felt.w=limited(z,z>0?CLIMB*.3:SINK*SNOW_FALL);
  return felt;
}

// Four numbers a drop: where it is in its box, and what tells it from its neighbours. The whole part of
// the second says which box; quads seeded above one in the first belong to the rotor's spray.
const SHARE=[.12,.44];                          // near, middle; the rest is far
export function precipitationSeeds(drops,spray=0){
  if(!Number.isInteger(drops)||!Number.isInteger(spray)||drops<1||spray<0||drops+spray>32768)throw new RangeError('precipitation count');
  const seeds=new Float32Array((drops+spray)*4);
  let state=0x37ac3f1;
  const rnd=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
  // A float32 keeps the fraction of a seed below the next whole number only if it is not rounded up to it.
  const part=()=>Math.min(rnd(),.9999);
  for(let i=0;i<drops+spray;i++){
    // Interleave ranges; each prefix has all three. Order by the acceptance
    // threshold so the GPU needn't run a vertex shader for every invisible drop.
    const band=(i*61%100)/100;
    const layer=i>=drops||band<SHARE[0]?0:band<SHARE[0]+SHARE[1]?1:2;
    seeds[4*i]=(i<drops?0:1)+part();seeds[4*i+1]=layer+part();seeds[4*i+2]=part();
    seeds[4*i+3]=i<drops?(i+part())/drops:part();
  }
  return seeds;
}

// Upper end of activeAmount in the shader, plus one stratum for float rounding.
// Spray, when visible, occupies the tail of the same instance buffer.
export function fallingCount(drops,rain,snow){
  return Math.min(drops,1+Math.ceil(drops*(.28+.98*Math.max(rain,snow))));
}

// Project the velocity at the drop, not an assumed vertical screen direction.
// Streak length follows exposure, range, relative airspeed and the lens.
export const RAIN_VERTEX=`
in vec2 weatherCorner;
in vec4 weatherSeed;
uniform vec3 u_localEast;
uniform vec3 u_localNorth;
uniform vec4 u_particleOrigin;
uniform vec4 u_particleFlow;
uniform vec4 u_particleLight;
uniform vec4 u_particleEye;  // what the falling shows of the eye's own speed: east, north, up for rain, up for snow
out vec4 v_drop;   // across, along, opacity, 1 for snow
out vec4 v_shape;  // spray: aspect, size, range, mist. Rain: spacing, seed, softness, 2 + columns + 32 rows. Snow: rotation, aspect, 3.
out vec3 v_run;    // rain: half quad, half trail and scatter (px). Snow: relative trail, detail, shape seed.
out float v_beam;
out float v_depth; // metres in front of the lens
out float v_above; // seen against the sky or against the ground
${SPRAY_SHADER}
void main(){
  v_beam=0.;v_depth=1.;v_above=0.;v_run=vec3(0.);
  vec4 seed=weatherSeed;
  vec3 up=cross(u_localEast,u_localNorth);
  mat3 localToEye=czm_viewRotation*mat3(u_localEast,u_localNorth,up);
  if(seed.x>=1.){
    seed.x-=1.;
    sprayMotion(seed,localToEye);
    v_depth=gl_Position.w;
    return;
  }
  float layer=floor(seed.y);
  seed.y-=layer;
  float rain=u_particleFlow.z,snow=u_particleFlow.w;
  float flake=step(rain/max(.0001,rain+snow),fract(seed.y*77.87+seed.x*35.73));
  float amount=mix(rain,snow,flake);
  // Above the weather's own amount no more drops are drawn but larger ones: long thick streaks, flakes in clumps.
  float heavy=mix(smoothstep(.65,.97,rain),smoothstep(.72,.97,snow),flake);
  float activeAmount=smoothstep(seed.w-.12,seed.w+.035,.16+amount*.98);
  v_drop=vec4(weatherCorner,0.,flake);
  v_shape=vec4(1.,seed.z,1.,3.);
  gl_Position=vec4(2.,2.,2.,1.);
  if(activeAmount<.003)return;
  // The boxes stand ahead of the lens, so that few drops are spent behind it. A drop keeps its place in
  // the world: only which copy of the box is drawn changes, at faces where nothing is shown.
  // A picture wider than high needs less height of them.
  float reach=layer<.5?${PRECIPITATION_CELL/9}.:(layer<1.5?${PRECIPITATION_CELL/3}.:${PRECIPITATION_CELL}.);
  vec3 span=reach*vec3(1.,1.,czm_viewport.w>czm_viewport.z?1.:2./3.);
  vec3 centre=-vec3(localToEye[0].z,localToEye[1].z,localToEye[2].z)*span*.38;
  float phase=seed.w*6.2831853+seed.z*4.8;
  float clock=u_particleLight.w;
  float size=fract(dot(seed.xyz,vec3(93.37,51.27,38.21)));
  vec3 pos=seed.xyz*span-vec3(u_particleOrigin.xy,mix(u_particleOrigin.z,u_particleOrigin.w,flake));
  // Large drops fall faster, and none falls quite like the next. Whole quarters of a metre per second,
  // so that every one of them is back in its box when the time starts again.
  float rateOffset=.25*floor(.5+(size-.5)*mix(14.,4.,flake));
  pos.z-=rateOffset*u_particleLight.z;
  vec2 stray=.25*floor(fract(vec2(seed.w*91.7,seed.z*63.1))*5.-2.);
  pos.xy+=stray*u_particleLight.z;
  vec3 flutter=vec3(stray,0.);
  if(flake>.5){
    // The same flutter moves the flake and tilts its short exposure.
    // Quarter-frequency steps keep the path and its tangent continuous
    // across the eight-pi wrap, without synchronising all the flakes.
    float rate=.75+.25*floor(4.*seed.y);
    vec3 angle=clock*vec3(rate,rate+.25,rate+.5)+vec3(phase,phase+size*4.,phase);
    float drift=.09+size*(.26+.16*heavy);
    pos+=vec3(drift*sin(angle.x),drift*cos(angle.y),.12*cos(angle.z));
    flutter+=vec3(rate*drift*cos(angle.x),-(rate+.25)*drift*sin(angle.y),-.12*(rate+.5)*sin(angle.z));
  }
  pos=mod(pos-centre+span*.5,span)-span*.5;
  vec3 face=abs(pos)/(span*.5);
  pos+=centre;
  // A rolling gust moves neighbours together. A second, slower eddy
  // carries the light flakes further, even when the snowfall is sparse.
  float gustPhase=dot(pos.xy+u_particleOrigin.xy,vec2(1.,-1.)*(6.2831853/24.))+clock*1.5;
  float gustScale=heavy*mix(.105,.51,flake);
  vec2 across=vec2(.76,.65);
  pos.xy+=across*(gustScale*sin(gustPhase));
  flutter.xy+=across*(gustScale*1.5*cos(gustPhase));
  if(flake>.5){
    vec2 side=vec2(-across.y,across.x);
    float eddy=dot(pos.xy+u_particleOrigin.xy,vec2(1.,1.)*(6.2831853/12.))+.75*clock;
    float sweep=(.16+.22*heavy)*(1.2-.55*size);
    pos.xy+=side*(sweep*sin(eddy));
    flutter.xy+=side*(sweep*.75*cos(eddy));
  }
  float d=length(pos);
  // Each box hands over to the next. Nothing is drawn nearer than the cockpit's glass and frames.
  float edge=1.-smoothstep(.76,.98,max(face.x,max(face.y,face.z)));
  edge*=layer<.5?smoothstep(mix(2.4,1.65,flake),mix(4.4,3.1,flake),d)*(1.-smoothstep(6.4,9.6,d)):
       (layer<1.5?smoothstep(6.,10.,d)*(1.-smoothstep(22.,30.,d)):smoothstep(19.,31.,d)*(1.-smoothstep(68.,92.,d)));
  float alpha=activeAmount*edge*sqrt(amount)*u_particleLight.x;
  if(alpha<.003)return;
  vec4 clipPos=czm_projection*vec4(localToEye*pos,1.);
  if(clipPos.w<.08||any(greaterThan(abs(clipPos.xy),vec2(clipPos.w*1.08))))return;
  v_beam=precipitationBeam(pos);
  v_above=smoothstep(-.03,.16,pos.z/d);
  vec3 speed=vec3(u_particleFlow.xy,-mix(${RAIN_FALL}.,${SNOW_FALL},flake)-rateOffset)+flutter-vec3(u_particleEye.xy,mix(u_particleEye.z,u_particleEye.w,flake));
  vec4 shift=czm_projection*vec4(localToEye*speed,0.);
  vec2 flow=(clipPos.w*shift.xy-shift.w*clipPos.xy)*czm_viewport.zw/(2.*clipPos.w*clipPos.w);
  float pace=length(flow),flying=length(u_particleEye.xyz);
  vec2 along=pace>.01?flow/pace:vec2(0.,1.);
  float pixelsPerMeter=czm_viewport.w*czm_projection[1][1]/(2.*clipPos.w);
  float pixelScale=clamp(czm_viewport.w/850.,.78,2.4);
  // A phone held upright is tall and not wide: a drop measured by its height alone would be a dash there.
  pixelScale=mix(min(pixelScale,max(.78,czm_viewport.z*1.3/850.)),pixelScale,flake);
  // A shutter of a film camera for rain; a shorter one for snow, which else draws a tunnel in flight.
  float exposure=mix(.0165,.0045,flake)/(1.+mix(.012,.02,flake)*flying);
  float trail=pace*exposure*(.62+.6*seed.x);
  // Beyond ten metres the eye reads the direction rather than the length.
  trail=max(trail,mix(mix(0.,5.6,smoothstep(5.,14.,d)),0.,flake)*(.6+.8*seed.x)*pixelScale);
  trail=min(trail,mix(44.,8.,flake)*pixelScale);
  vec2 acrossFlow=vec2(-along.y,along.x);
  if(flake>.5){
    // Give each flake its own world position. Several points on one
    // billboard would rotate in formation when the camera banks.
    float grain=fract(seed.z*41.9+seed.y*139.5);
    float aggregate=size*size*size;
    float extent=(.004+.012*aggregate)*(1.+.28*heavy)*pixelsPerMeter;
    float footprint=(1.36+.58*grain+.27*heavy)*pixelScale;
    float defocus=(1.-smoothstep(2.,5.4,d))*pixelScale;
    float radius=min(6.8*pixelScale,length(vec2(extent,footprint))+defocus);
    float detail=smoothstep(1.75,3.6,radius/pixelScale);
    float spin=phase+clock*(.5+.25*floor(grain*6.))*sign(seed.x-.5);
    vec2 axis=vec2(cos(spin),sin(spin));
    float faceOn=abs(sin(phase*3.+clock*(.75+.25*floor(5.*seed.y))));
    float aspect=1.+detail*(.12+.86*(1.-faceOn));
    float streak=min(.5*trail,radius*1.25);
    vec2 px=acrossFlow*weatherCorner.x*radius+along*weatherCorner.y*(radius+streak);
    clipPos.xy+=px*clipPos.w*2./czm_viewport.zw;
    gl_Position=clipPos;
    v_depth=clipPos.w;
    float opacity=(.49+.36*grain+.18*size)*(.78+.22*faceOn)*(1.+.32*heavy);
    opacity*=1.-.52*smoothstep(14.,76.,d);
    opacity*=1.-.55*smoothstep(12.,60.,flying)*(1.-smoothstep(5.,16.,d));
    opacity*=inversesqrt(1.+.16*trail/pixelScale+defocus/pixelScale);
    v_drop.z=alpha*min(opacity,.9);
    v_shape=vec4(dot(axis,acrossFlow),dot(axis,along),aspect,3.);
    v_run=vec3(streak/radius,detail,grain);
    return;
  }
  // A drop is a millimetre or two across: never more than a hair in the picture, and there are very many of them.
  // So a quad further off is a little window of drops in columns and rows, each with a place of its own in its cell.
  float broad=(.0008+.0013*size*size)*(1.+.1*heavy)*pixelsPerMeter;
  float soft=max(max(.5*broad,.6*pixelScale),.66)+max(0.,1.5/d-.34)*pixelScale;
  trail*=1.+.15*heavy;
  float columns=layer<.5?1.:(layer<1.5?2.:8.),rows=layer<.5?1.:(layer<1.5?2.:3.);
  float column=layer<.5?2.*soft:clamp((layer<1.5?.24:.27)*pixelsPerMeter,3.2*soft,(layer<1.5?15.:8.5)*pixelScale);
  float halfWidth=.5*column*columns;
  // How far a drop may stand from the middle of its cell, so that no rows are seen.
  float room=layer<.5?0.:(layer<1.5?22.:14.)*pixelScale;
  float halfLength=.5*rows*(trail+2.*soft+room);
  vec2 px=acrossFlow*weatherCorner.x*halfWidth+along*weatherCorner.y*halfLength;
  clipPos.xy+=px*clipPos.w*2./czm_viewport.zw;
  gl_Position=clipPos;
  v_depth=clipPos.w;
  // Light spread over a long streak or a wide soft disc is thinner. Few are bright, most are faint.
  float glint=.88+.12*sin(phase*17.+clock*1.5);
  float weight=mix(.40,.25,smoothstep(3.,60.,d));
  weight*=(.5+.4*seed.x*seed.x+.3*size)*glint*(1.-.16*heavy);
  weight*=inversesqrt(1.+.030*trail/pixelScale);
  weight*=1.-.35*smoothstep(12.,60.,flying)*(1.-smoothstep(5.,16.,d));
  v_drop.z=alpha*min(weight,.92);
  v_shape=vec4(column,seed.z,soft,2.+columns+32.*rows);
  v_run=vec3(halfLength,.5*trail,room);
}`;

export const RAIN_FRAGMENT=`
in vec4 v_drop;
in vec4 v_shape;
in vec3 v_run;
in float v_beam;
in float v_depth;
in float v_above;
uniform vec4 u_particleLight;
uniform vec3 u_dropLight;
uniform vec3 u_flakeLight;
uniform sampler2D u_sceneDepth;
// Metres from the drop to what stands behind it in the picture.
float openBehind(){
  float raw=textureLod(u_sceneDepth,gl_FragCoord.xy/czm_viewport.zw,0.).r;
  if(raw>=.9999999)return 1000.;
#ifdef LOG_DEPTH_READ_ONLY
  return exp2(raw*czm_log2FarDepthFromNearPlusOne)-1.+czm_currentFrustum.x-v_depth;
#else
  vec4 at=czm_windowToEyeCoordinates(vec4(gl_FragCoord.xy,raw,1.));
  return -at.z/at.w-v_depth;
#endif
}
void main(){
  float a,through=1.;
  if(v_shape.w<2.5){
    // Thrown up by the rotors: a drop, or a soft ball of mist that ends on no hard line.
    vec2 q=abs(v_drop.xy);
    q.y=max(0.,q.y*v_shape.x-(v_shape.x-1.));
    float core=1.-smoothstep(.03,1.,dot(q,q));
    float drop=core*(.34+.66*(1.-smoothstep(.0,.87,abs(v_drop.x))))*(.48+.52*smoothstep(-1.,.88,v_drop.y));
    a=v_drop.z*mix(drop,core*(.67+.33*core),v_drop.w);
    if(v_shape.w>1.) {
      float grain=sin(v_drop.x*7.+v_shape.y*17.)*sin(v_drop.y*5.+v_shape.y*35.);
      if(v_drop.w>.5){
        // A broken leading edge and a softer wake for lofted powder.
        float edge=dot(q,q)+.15*grain+.12*v_drop.y;
        core=1.-smoothstep(.0,1.,edge);
      }
      a=v_drop.z*core*core*(.92+.15*grain);
      through=.45;
    }
  }else if(v_drop.w>.5){
    // Preserve a soft, stable footprint below a few pixels. Only the
    // closest flakes resolve into a tumbling, uneven cluster of crystals.
    vec2 p=vec2(v_drop.x,v_drop.y*(1.+v_run.x));
    p.y-=clamp(p.y,-v_run.x,v_run.x);
    float r2=dot(p,p);
    if(r2>=1.)discard;
    float density=1.-smoothstep(.015,.94,r2);
    if(v_run.y>.0){
      vec2 q=vec2(dot(p,v_shape.xy),dot(p,vec2(-v_shape.y,v_shape.x))*v_shape.z);
      vec2 lobe=q-vec2(.39,.54*(v_run.z-.5));
      vec2 tail=q+vec2(.35,.18);
      float clump=max(1.-smoothstep(.01,.49,dot(q,q)),
        max(.84*(1.-smoothstep(.0,.24,dot(lobe,lobe))),.68*(1.-smoothstep(.0,.32,dot(tail,tail)))));
      density=mix(density,clump,v_run.y*.82);
    }
    a=v_drop.z*density;
  }else{
    float code=floor(v_shape.w-1.5);
    vec2 cells=vec2(mod(code,32.),floor(code/32.)),at=(v_drop.xy*.5+.5)*cells,cell=min(floor(at),cells-1.);
    vec2 chance=cells.x>1.5?fract(vec2(dot(cell,vec2(.618,.377))+v_shape.y*47.31,dot(cell,vec2(.377,.731))+v_shape.y*91.7)):vec2(.5);
    float y=(at.y-cell.y-.5)*2.*v_run.x/cells.y-(chance.y-.5)*v_run.z;
    float own=fract(chance.x*7.+chance.y*3.),reach=v_run.y*(cells.x>1.5?.5+.5*fract(own*5.3+chance.y):1.);
    vec2 q=vec2((at.x-cell.x-mix(.14,.86,chance.x))*v_shape.x,max(0.,abs(y)-reach))/v_shape.z;
    float core=1.-smoothstep(0.,1.,dot(q,q));
    // Clear water on its way: no head and no tail, it only thins out towards both ends.
    float along=clamp(y/(reach+v_shape.z),-1.,1.);
    a=v_drop.z*core*(1.-.72*along*along)*(cells.x>1.5?.3+.9*own*own:.91);
  }
  a*=1.+v_beam*.8;
  // Most of a quad is empty: what stands behind it is only asked where there is a drop.
  if(a<.005)discard;
  a*=clamp(openBehind()*through*4.,0.,1.);
  if(a<.005)discard;
  a=min(a,.87);
  vec3 tint;
  if(v_shape.w<2.5){
    vec3 sky=mix(vec3(.54,.68,.84),vec3(.82,.89,.96),u_particleLight.y);
    tint=mix(sky,vec3(1.,.992,.985),v_drop.w*.72+v_shape.y*.23)*mix(.68,1.,u_particleLight.y);
  }else tint=mix(u_dropLight,u_flakeLight*(1.-.25*v_above*u_particleLight.y),v_drop.w);
  tint=mix(tint,vec3(1.,.97,.90),min(1.,v_beam));
  out_FragColor=vec4(tint*a,a);
}`;

// What a falling drop shows: it gathers the light of half the sky, so it is about as bright as the air
// behind it. Bright before a dark wall, next to nothing before a bright sky. At night the lamps of the
// streets reach the lowest hundred metres or so.
export function dropLight(p,height,drop,flake){
  const {rain,snow}=p.precipitation,day=p.tones.daylight,sky=p.tones.horizon??[.6,.68,.76];
  const wet=[mix(.085,.48,day),mix(.117,.578,day),mix(.17,.669,day)],white=[mix(.143,.846,day),mix(.17,.894,day),mix(.23,.935,day)];
  const low=(1-day)*Math.exp(-Math.max(0,height-60)/140);
  const glow=[.17,.105,.045],night=[.17,.185,.215],keys=['x','y','z'];
  keys.forEach((k,i)=>{
    const air=mix(mix(sky[i],wet[i],rain*.79),white[i],snow*.87);
    drop[k]=Math.min(.98,air*1.13+.055+(1-day)*night[i]+low*glow[i]);
    flake[k]=Math.min(1,Math.max(air*1.04,mix(.40+.05*i,.93+.02*i,day))+low*glow[i]);
  });
}

// The depth the air pass was given in this frame. A resize replaces it: read inside the uniform
// callback, never kept.
function sceneDepth(scene){
  const own=scene.context?.defaultTexture;
  try{
    const view=scene._view,buffers=scene._environmentState?.useGlobeDepthFramebuffer?
      view?.globeDepth?.colorFramebufferManager:view?.sceneFramebuffer?._colorFramebuffer;
    const texture=buffers?.getDepthStencilTexture?.()??buffers?.getDepthTexture?.();
    return texture&&!texture.isDestroyed?.()?texture:own;
  }catch{return own;}
}

export class PrecipitationVolume {
  constructor(C,scene,count=15360){
    this.C=C;this.scene=scene;this.count=count;
    this.primitive=null;this.lastTime=null;
    // The eye's own speed (m/s), and how far the boxes have come along with it (m; fourth: those of the snow, upwards).
    this.motion={x:0,y:0,z:0};this.carried={x:0,y:0,z:0,w:0};
    this.spray=new RotorSpray(C);
  }
  follow(rig,decks,lamps){
    if(!this.focus&&!rig)return;
    this.spray.light(rig?lamps:null);
    this.focus=rig;
    this.decks=rig?decks:null;
  }
  // Submit only the seed buffer and the shared rain/snow program. No weather
  // draw or camera history until the first actual wet picture.
  prepare(){
    const {C,scene}=this;
    if(this.primitive||!scene.aerodtCovered||!scene.primitives?.add||
      !C.Buffer?.createVertexBuffer||!C.ShaderProgram?.fromCache||
      !C.DrawCommand?.prototype?.aerodtParallelCompile?.warm)return;
    this.create();
    this.primitive.show=false;
    this.primitive.preparing=true;
    scene.requestRender?.();
  }
  create(){
    const C=this.C,scene=this.scene;
    const own={
      ...this.spray.uniforms,
      u_localEast:new C.Cartesian3(),u_localNorth:new C.Cartesian3(),
      u_particleOrigin:new C.Cartesian4(),u_particleFlow:new C.Cartesian4(),
      u_particleLight:new C.Cartesian4(),u_particleEye:new C.Cartesian4(),
      u_dropLight:new C.Cartesian3(),u_flakeLight:new C.Cartesian3(),
    };
    this.uniforms=own;
    const uniformMap={u_sceneDepth:()=>sceneDepth(scene)};
    for(const name in own)uniformMap[name]=()=>own[name];
    let command=null,linked=false,logDepth;
    const drop=()=>{
      command?.vertexArray?.destroy();command?.shaderProgram?.destroy();
      command=null;linked=false;
    };
    // The depth is written either in logarithms or not, for the whole scene: the program reads it the same way.
    const make=frame=>{
      const {context}=frame,extra=Math.floor(this.count*1008/15360),count=this.count+extra;
      const buffer=typedArray=>C.Buffer.createVertexBuffer({context,typedArray,usage:C.BufferUsage.STATIC_DRAW});
      const {FLOAT}=C.ComponentDatatype;
      logDepth=Boolean(frame.useLogDepth);
      command=new C.DrawCommand({owner:this.primitive,pass:C.Pass.OVERLAY,cull:false,occlude:false,
        vertexArray:new C.VertexArray({context,attributes:[
          {index:0,vertexBuffer:buffer(new Float32Array([-1,-1,1,-1,-1,1,1,1])),componentsPerAttribute:2,componentDatatype:FLOAT},
          {index:1,vertexBuffer:buffer(precipitationSeeds(this.count,extra)),componentsPerAttribute:4,componentDatatype:FLOAT,instanceDivisor:1},
        ]}),
        shaderProgram:C.ShaderProgram.fromCache({context,attributeLocations:{weatherCorner:0,weatherSeed:1},
          vertexShaderSource:new C.ShaderSource({sources:[RAIN_VERTEX]}),
          fragmentShaderSource:new C.ShaderSource({defines:logDepth?['LOG_DEPTH_READ_ONLY']:[],sources:[RAIN_FRAGMENT]})}),
        primitiveType:C.PrimitiveType.TRIANGLE_STRIP,count:4,instanceCount:count,uniformMap,
        renderState:C.RenderState.fromCache({depthTest:{enabled:false},depthMask:false,cull:{enabled:false},
          blending:{enabled:true,equationRgb:C.BlendEquation.ADD,equationAlpha:C.BlendEquation.ADD,
            functionSourceRgb:C.BlendFunction.ONE,functionDestinationRgb:C.BlendFunction.ONE_MINUS_SOURCE_ALPHA,
            functionSourceAlpha:C.BlendFunction.ZERO,functionDestinationAlpha:C.BlendFunction.ONE}}),
      });
    };
    this.primitive=scene.primitives.add({
      show:true,aerodtName:'Precipitation',
      update(frame){
        if(!this.show&&!(this.preparing&&scene.aerodtCovered)||!frame.passes.render||frame.mode!==C.SceneMode.SCENE3D)return;
        if(command&&logDepth!==Boolean(frame.useLogDepth))drop();
        if(!command)make(frame);
        // Translated in the background; the first drops fall when the program is there, and no frame waits for it.
        if(!linked){
          const compiler=C.DrawCommand.prototype.aerodtParallelCompile,gl=frame.context._gl;
          linked=!compiler?.warm||compiler.warm(gl,command.shaderProgram,frame.frameNumber);
          if(!linked){scene.requestRender?.();return;}
        }
        this.preparing=false;
        if(this.show){
          command.instanceCount=this.instances;
          frame.commandList.push(command);
        }
      },
      isDestroyed:()=>false,
      destroy:drop,
    });
  }
  update(p,v,height,visible){
    if(!this.place(p,v,height,visible)){this.lastTime=null;return;}
    const t=v.view.z,x=v.view.x,y=v.view.y;
    const {motion,carried}=this,felt=this.uniforms.u_particleEye;
    const fresh=this.lastTime==null,dt=fresh?0:t-this.lastTime;
    const dx=x-this.lastX,dy=y-this.lastY,dz=height-this.lastZ;
    if(dt>.0001&&dt<.25){
      // A jump to another view, or a flight on fast forward, is no speed: the falling stays as it stands before the lens.
      const f=1-Math.exp(-dt*9),flown=(1-smooth(90,180,Math.hypot(dx,dy,dz)/dt))/dt;
      motion.x+=f*(dx*flown-motion.x);motion.y+=f*(dy*flown-motion.y);motion.z+=f*(dz*flown-motion.z);
      feltMotion(motion,felt);
      // The rest of the way the boxes come along, so that the drops move as their streaks say.
      carried.x+=dx-felt.x*dt;carried.y+=dy-felt.y*dt;carried.z+=dz-felt.z*dt;carried.w+=dz-felt.w*dt;
      this.stand(x,y,height,t,v.weather);
    }else if(dt||fresh){motion.x=motion.y=motion.z=0;feltMotion(motion,felt);}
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
    // As strong as the picture is at the moment, which may be on its way from one weather to the next.
    const {wind}=p.precipitation,{z:rain=p.precipitation.rain,w:snow=p.precipitation.snow}=v.weather;
    const C=this.C,eye=this.scene.camera?.positionWC;
    const layer=p.cloud.base;
    const fade=1-smooth(layer-80,layer+200,height);
    if(!visible||!eye||!fade||!(rain+snow)||!this.scene.primitives){
      if(this.primitive)this.primitive.show=false;
      return false;
    }
    if(!this.primitive)this.create();
    this.primitive.show=true;
    const u=this.uniforms,t=v.view.z,x=v.view.x,y=v.view.y;
    C.Cartesian3.clone(v.east,u.u_localEast);C.Cartesian3.clone(v.north,u.u_localNorth);
    this.spray.update(this.focus,this.decks,eye,v.east,v.north);
    this.primitive.instances=this.spray.rotors.x?this.count+Math.floor(this.count*1008/15360):fallingCount(this.count,rain,snow);
    // x/y are in whole metres in JS doubles until the final modulo. The
    // boxes are 108, 36 and 12 m across, so each wraps exactly.
    this.stand(x,y,height,t,v.weather);
    const flow=u.u_particleFlow;
    flow.x=wind[0];flow.y=wind[1];flow.z=rain;flow.w=snow;
    const light=u.u_particleLight;
    light.x=fade;light.y=p.tones.daylight;light.z=t%PRECIPITATION_WRAP;light.w=t%(8*Math.PI);
    dropLight(p,height,u.u_dropLight,u.u_flakeLight);
    return true;
  }
  stand(x,y,height,t,drift){
    const origin=this.uniforms.u_particleOrigin,{carried}=this;
    origin.x=wrap(x-carried.x+drift.x);origin.y=wrap(y-carried.y+drift.y);
    origin.z=wrap(height-carried.z+t*RAIN_FALL);origin.w=wrap(height-carried.w+t*SNOW_FALL);
  }
  destroy(){
    this.follow(null,null);
    if(this.primitive)this.scene.primitives.remove(this.primitive);
    this.primitive=null;this.uniforms=null;this.lastTime=null;
  }
}
