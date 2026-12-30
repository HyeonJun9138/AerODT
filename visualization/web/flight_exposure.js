// The short exposure of a camera that flies.
//
// The shutter of a film camera stands open for half of every picture. What passes close to it in that time is drawn out
// along its way: the ground under a low flight, the wall of a tower, the trees beside a deck. The city two kilometres off
// does not move at all, which is why the eye feels the speed. Here each pixel of the finished picture finds that way from
// its own depth and from where the camera stood a picture ago, and gathers the light that lay along it.
//
// What flies with the camera stays sharp: a ball round the followed aircraft, or round the eye in a cockpit, and whatever is
// drawn on the front layer (names, route lines, turning rotors). Navigation has a shorter shutter of its own, measured
// in display time. A cut, a second eye and a system that asks for less motion leave the picture alone.

import {ATMOSPHERE_STAGE,frontLayers,groundDepthCleared} from './atmosphere_pass.js';
import {prelinkViewport} from './parallel_shader_compile.js';
import {LOW_CLOUDS_STAGE} from './low_clouds.js';

export const EXPOSURE_STAGE='aerodt_flight_exposure';
export const EXPOSURE_TAPS=8;
// The longest trail, as a share of the picture's width: past it the ground would be a smear and not a ground.
export const LONGEST_TRAIL=.015;
// A film camera takes 24 pictures a second, this display shows 20 to 30. A longer gap is a hitch, and no shutter stays open
// for one.
const PICTURE_MS=Object.freeze({least:1000/24,most:50,gap:170});
// One picture never carries a flying camera farther or turns it more than this: that is a cut.
const CUT=Object.freeze({metres:45,cosine:Math.cos(7*Math.PI/180)});
// Under this an eye stands still for every part of the picture: a third of a pixel ten metres off (m, squared sine).
const REST=Object.freeze({metres:.005,sine2:9e-8});
const RISE_MS=500,LINGER_MS=2500;
const NAVIGATION={riseMs:95,trailPx:6,share:.35};

export const EXPOSURE_SHADER=`
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;
uniform mat4 u_before;     // from this picture's eye axes to the place on the screen one picture ago
uniform vec4 u_subject;    // the ball that flies along: centre in eye axes, radius (m)
uniform vec4 u_reach;      // the part of the screen it can be met on: left, bottom, right, top
uniform vec3 u_shutter;    // share of the way since the last picture, longest trail (px), front layer
uniform sampler2D u_frontColor;
uniform sampler2D u_frontWeight;
// How much of a place is not on the front layer (atmosphere_pass.js frontLayer).
float behindFront(vec2 at){
  if(u_shutter.z<.5)return 1.;
  return clamp(u_shutter.z>1.5?textureLod(u_frontWeight,at,0.).r:textureLod(u_frontColor,at,0.).a,0.,1.);
}
vec3 eyePlace(vec2 at,float raw){
  vec4 p=czm_windowToEyeCoordinates(at*czm_viewport.zw,min(raw,.9999999));
  return p.xyz/p.w;
}
float beside(vec3 ec){return smoothstep(u_subject.w,u_subject.w*1.3,distance(ec,u_subject.xyz))*step(3.,-ec.z);}
void main(){
  vec4 here=textureLod(colorTexture,v_textureCoordinates,0.);
  out_FragColor=here;
  if(u_shutter.x<=0.)return;
  float raw=textureLod(depthTexture,v_textureCoordinates,0.).r;
  vec3 ec=eyePlace(v_textureCoordinates,raw);
  vec4 was=u_before*(raw>=.9999999?vec4(ec/-ec.z,0.):vec4(ec,1.));
  if(was.w<=0.)return;
  vec2 trail=(v_textureCoordinates-.5-.5*was.xy/was.w)*czm_viewport.zw*u_shutter.x;
  trail*=beside(ec);
  float run=length(trail);
  if(run<.55)return;
  trail*=behindFront(v_textureCoordinates)*min(1.,u_shutter.y/run);
  run=min(run,u_shutter.y);
  // Three steps to four pixels: closer ones would only read the same places twice.
  float taps=clamp(ceil(run*.75),3.,${EXPOSURE_TAPS}.);
  // Where the taps lie farther apart than the pixels they are shifted by a fixed pattern: no steps in a long trail, and
  // nothing crawls.
  float shift=(fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5)*.8*smoothstep(1.1,2.2,run/taps);
  bool close=all(greaterThan(v_textureCoordinates,u_reach.xy))&&all(lessThan(v_textureCoordinates,u_reach.zw));
  // Light adds up, not the numbers of the picture: a lamp draws a bright line and not a grey one.
  vec4 sum=vec4(here.rgb*here.rgb,1.)*.6;
  for(int i=0;i<${EXPOSURE_TAPS};i++){
    if(float(i)>=taps)break;
    vec2 at=v_textureCoordinates+trail*((float(i)+.5+shift)/taps-.5)/czm_viewport.zw;
    if(at.x<0.||at.y<0.||at.x>1.||at.y>1.)continue;
    float keep=behindFront(at);
    if(close)keep*=beside(eyePlace(at,textureLod(depthTexture,at,0.).r));
    vec3 light=textureLod(colorTexture,at,0.).rgb;
    sum+=vec4(light*light,1.)*keep;
  }
  out_FragColor=vec4(sqrt(sum.rgb/sum.a),here.a);
}`;

// The matrix that carries a place in this picture's eye axes to where it stood on the screen of the picture before.
// `now` and `before` are camera poses {position:[x,y,z], rotation:[9, column by column, world to eye]}; `fx`, `fy` are the
// first two diagonal terms of the projection. Written column by column.
export function carryBack(now,before,fx,fy,result=new Array(16)){
  const a=now.rotation,b=before.rotation,p=now.position,q=before.position;
  const d=[p[0]-q[0],p[1]-q[1],p[2]-q[2]],turn=[],shift=[];
  for(let row=0;row<3;row++){
    shift[row]=b[row]*d[0]+b[3+row]*d[1]+b[6+row]*d[2];
    // b times a turned over: both are pure rotations.
    for(let column=0;column<3;column++)turn[3*column+row]=b[row]*a[column]+b[3+row]*a[3+column]+b[6+row]*a[6+column];
  }
  for(let column=0;column<4;column++){
    const v=column<3?[turn[3*column],turn[3*column+1],turn[3*column+2]]:shift,k=4*column;
    result[k]=fx*v[0];result[k+1]=fy*v[1];result[k+2]=0;result[k+3]=-v[2];
  }
  return result;
}
// The part of the screen a ball in eye axes can be seen on, 0 to 1, with room round it: only there does a step along a trail
// have to ask what it has landed on. The whole screen for a ball round the eye. `fx`, `fy` as above.
export function ballOnScreen({x,y,z,w},fx,fy,roomX,roomY,result={}){
  const r=1.3*w,far=-z;
  if(!(far>1.02*r)){result.x=result.y=-1;result.z=result.w=2;return result;}
  const low=at=>(at-r)/(at>r?far+r:far-r),high=at=>(at+r)/(at>-r?far-r:far+r);
  result.x=.5+.5*fx*low(x)-roomX;result.y=.5+.5*fy*low(y)-roomY;
  result.z=.5+.5*fx*high(x)+roomX;result.w=.5+.5*fy*high(y)+roomY;
  return result;
}
// Whether the way from one pose to the next is flown and not cut.
export function flown(now,before,limit=CUT.metres){
  const p=now.position,q=before.position,a=now.rotation,b=before.rotation;
  if(!(Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2])<=limit))return false;
  // The third row of a view rotation is the axis the eye looks along, the second its up.
  return a[2]*b[2]+a[5]*b[5]+a[8]*b[8]>=CUT.cosine&&a[1]*b[1]+a[4]*b[4]+a[7]*b[7]>=CUT.cosine;
}
// Whether anything can be seen to run past between the two: an eye that hovers draws no trails.
export function travelled(now,before){
  const p=now.position,q=before.position,a=now.rotation,b=before.rotation;
  if(Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2])>REST.metres)return true;
  // How far the axes of the eye have swung, from the small differences of the two rotations.
  let swing=0;for(let i=0;i<9;i++)swing+=(a[i]-b[i])**2;
  return swing*.5>REST.sine2;
}
// The share of the way between two pictures that the open shutter sees: half a picture at the pace the pictures come,
// and in fast replay no more than the aircraft would really fly in that time. In slow motion a camera runs so fast that
// nothing is drawn out.
export function shutterShare(pictureMs,gapMs,rate=1){
  if(!(gapMs>0)||gapMs>PICTURE_MS.gap||!(rate>=.8))return 0;
  const open=.5*Math.max(PICTURE_MS.least,Math.min(PICTURE_MS.most,pictureMs));
  return Math.min(1,open/(gapMs*Math.max(1,rate)));
}

const pose=()=>({position:[0,0,0],rotation:[1,0,0,0,1,0,0,0,1]});

// How far round the followed aircraft everything flies along with it, by its size: a small drone's trails begin close
// beside it. One rule for the map (globe.js) and the flight rooms (drone_scene.js).
export const alongRadius=size=>Math.max(1.5,.8*(size||12));
export class FlightExposure{
  constructor(C,scene,{off=false}={}){
    Object.assign(this,{C,scene,off:off||!C.PostProcessStage||!C.Matrix4||!scene?.postProcessStages});
    this.now=pose();this.last=pose();this.known=false;this.level=0;this.share=0;this.at=0;this.seconds=0;this.rate=1;this.pictureMs=40;this.wantedAt=-Infinity;
    this.stage=null;this.pending=null;this.ready=false;
    this.values=this.off?null:{before:new C.Matrix4(),subject:new C.Cartesian4(),reach:new C.Cartesian4(),shutter:new C.Cartesian3(),columns:new Array(16)};
  }
  // Called once a picture, when the camera has the pose it is drawn from. `seconds` is the time of the flight, `centre` the
  // followed aircraft (world), left out in a cockpit; `radius` how far round it, or round the eye, everything flies along.
  step(now,{flying=true,seconds=now/1000,centre=null,radius=12,hand=false,navigating=false,still=this.still,lean=false}={}){
    if(this.off)return;
    const {scene}=this,camera=scene.camera,gap=now-this.at,passed=(seconds-this.seconds)*1000;
    this.at=now;this.seconds=seconds;this.share=0;
    const wanted=(flying||navigating)&&!still&&!lean&&scene.aerodtAtmosphere?.active===true&&scene.mode===this.C.SceneMode?.SCENE3D&&
      !groundDepthCleared(scene.globe)&&Number.isFinite(camera?.frustum?.fovy);
    if(!wanted){this.rest(now);return;}
    this.rate=!this.known?1:passed>0&&passed<3000&&gap>0?this.rate+.2*(passed/gap-this.rate):.8*this.rate;
    if(gap>0&&gap<PICTURE_MS.gap)this.pictureMs+=.1*(gap-this.pictureMs);
    [this.last,this.now]=[this.now,this.last];
    this.read(camera,this.now);
    const known=this.known;this.known=true;
    // A pan at map scale covers more ground than a chase. A discontinuous camera switch still closes the shutter.
    const limit=navigating?Math.min(1000,Math.max(CUT.metres,(camera.positionCartographic?.height??0)*.10)):CUT.metres;
    const continuous=known&&(navigating||!hand)&&flown(this.now,this.last,limit);
    const share=continuous?(navigating?Math.min(NAVIGATION.share,.5*shutterShare(this.pictureMs,gap)):shutterShare(this.pictureMs,gap,this.rate)):0;
    if(!share){this.level=0;this.settle(now);return;}
    if(!travelled(this.now,this.last)){this.settle(now);return;}
    this.wantedAt=now;
    if(!this.prepare())return;
    this.level=Math.min(1,this.level+gap/(navigating?NAVIGATION.riseMs:RISE_MS));
    this.share=share*this.level*this.level*(3-2*this.level);
    const {C,values:v}=this,projection=camera.frustum.projectionMatrix;
    C.Matrix4.fromArray(carryBack(this.now,this.last,projection[0],projection[5],v.columns),0,v.before);
    v.subject.w=radius;
    if(centre)C.Matrix4.multiplyByPoint(camera.viewMatrix,centre,v.subject);
    else v.subject.x=v.subject.y=v.subject.z=0;
    v.shutter.y=LONGEST_TRAIL*scene.drawingBufferWidth;
    if(navigating)v.shutter.y=Math.min(NAVIGATION.trailPx,v.shutter.y);
    // The steps reach half a trail to either side.
    ballOnScreen(v.subject,projection[0],projection[5],.52*LONGEST_TRAIL,.52*LONGEST_TRAIL*scene.drawingBufferWidth/Math.max(1,scene.drawingBufferHeight),v.reach);
    this.place();
    this.settle(now);
  }
  get still(){return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);}
  rest(now=this.at){
    if(this.off)return;
    this.known=false;this.level=0;this.share=0;this.settle(now);
  }
  read(camera,result){
    const p=camera.positionWC,m=camera.viewMatrix,{position,rotation}=result;
    position[0]=p.x;position[1]=p.y;position[2]=p.z;
    for(let column=0;column<3;column++)for(let row=0;row<3;row++)rotation[3*column+row]=m[4*column+row];
  }
  // The program is linked beside the pictures before the first flight needs it (parallel_shader_compile.js).
  prepare(){
    if(this.ready)return true;
    const {C,scene}=this;
    if(!this.pending&&C.ShaderSource){
      this.pending=prelinkViewport(C,scene,new C.ShaderSource({defines:[scene.logarithmicDepthBuffer?'LOG_DEPTH':''],sources:[EXPOSURE_SHADER]}));
      if(!this.pending){this.ready=true;return true;}
    }
    if(this.pending&&!this.pending.warm())return false;
    this.ready=true;return true;
  }
  // After the pass that draws the air: the light a camera catches has come through it.
  place(){
    const {C,scene}=this,stages=scene.postProcessStages;
    if(this.stage){
      let air=-1,mine=-1;
      for(let i=0;i<stages.length;i++){const stage=stages.get(i);if(stage===this.stage)mine=i;else if(stage.name===ATMOSPHERE_STAGE||stage.name===LOW_CLOUDS_STAGE)air=i;}
      if(mine>air)return;
      stages.remove(this.stage);this.stage=null;
    }
    const v=this.values,front=()=>frontLayers(scene);
    this.stage=stages.add(new C.PostProcessStage({name:EXPOSURE_STAGE,fragmentShader:EXPOSURE_SHADER,uniforms:{
      u_before:()=>v.before,u_subject:()=>v.subject,u_reach:()=>v.reach,
      u_shutter:()=>{
        // The way was measured for one eye. Any other that draws this scene gets its picture untouched.
        const p=scene.camera.positionWC,q=this.now.position,pair=front();
        v.shutter.x=p.x===q[0]&&p.y===q[1]&&p.z===q[2]?this.share:0;
        v.shutter.z=pair?(pair._translucentMRTSupport?1:2):0;
        return v.shutter;
      },
      u_frontColor:()=>front()?._accumulationTexture??scene.context.defaultTexture,
      u_frontWeight:()=>front()?._revealageTexture??scene.context.defaultTexture}}));
  }
  // The stage costs a full pass even where it changes nothing, and switching it rebuilds the picture's buffers: it goes a
  // little after the last use.
  settle(now){
    if(!this.stage)return;
    const on=now-this.wantedAt<LINGER_MS;
    if(this.stage.enabled!==on)this.stage.enabled=on;
  }
  destroy(){
    this.pending?.release();this.pending=null;
    if(this.stage)this.scene.postProcessStages.remove(this.stage);
    this.stage=null;this.off=true;
  }
}
