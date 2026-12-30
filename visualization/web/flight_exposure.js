// The short exposure of a camera that flies.
//
// The shutter stands open for most of every picture, longer than a film camera's: that joins one picture to the next. What
// passes close to it in that time is drawn out along its way: the ground under a low flight, the wall of a tower, the trees
// beside a deck. The city two kilometres off does not move at all, which is why the eye feels the speed. Here each pixel of
// the finished picture finds that way from its own depth and from where the camera stood a picture ago, and gathers the light
// that lay along it.
//
// What flies with the camera stays sharp: a ball round the followed aircraft, or round the eye in a cockpit, and whatever is
// drawn on the front layer (names, route lines, turning rotors). A view that is turned, drawn along or sent from one place
// to another by hand or by the page has a shutter of its own, measured in display time. Another view of the same flight, which
// is there at once, opens with the end of the way to it (ARRIVAL). A second eye and a system that asks for less motion leave
// the picture alone.

import {ATMOSPHERE_STAGE,frontLayers,groundDepthCleared} from './atmosphere_pass.js';
import {prelinkViewport} from './parallel_shader_compile.js';
import {LOW_CLOUDS_STAGE} from './low_clouds.js';

export const EXPOSURE_STAGE='aerodt_flight_exposure';
// The pictures before, carried on (steady_picture.js): it asks this file for the way of a camera, and stands before its pass.
export const STEADY_STAGE='aerodt_steady_picture';
export const EXPOSURE_TAPS=14;
// The longest trail, as a share of the picture's width: past it the ground would be a smear and not a ground.
export const LONGEST_TRAIL=.028;
// How much of a picture the shutter stands open for.
const SHUTTER=.8;
// A little more of the way past the ground, with the same distance cap and tap budget.
// The shorter turn exposure is for a hand moving a flight camera, in display time.
const FLIGHT_GAIN=1.18,TURN=Object.freeze({share:.76,trail:.021});
// A film camera takes 24 pictures a second, this display shows 20 to 30. A longer gap is a hitch, and no shutter stays open
// for one.
const PICTURE_MS=Object.freeze({least:1000/24,most:50,gap:170});
// One picture never carries a flying camera farther, or turns it more under a hand that looks round: that is a cut. A view on
// its way to another place crosses the city in a second, and a hand at a height draws the map along by this share of it.
const CUT=Object.freeze({metres:45,cosine:Math.cos(16*Math.PI/180)}),GLIDE_CUT=Object.freeze({metres:1000,cosine:Math.cos(25*Math.PI/180)});
const MAP_REACH=.6;
// Under this an eye stands still for every part of the picture: a third of a pixel ten metres off (m, squared sine).
const REST=Object.freeze({metres:.005,sine2:9e-8});
const RISE_MS=350,LINGER_MS=2500;
// `trail` as LONGEST_TRAIL. From the one shutter to the other in `overMs`: a hand laid on the view of a flight is no jolt.
const NAVIGATION=Object.freeze({riseMs:95,trail:.014,share:.55,overMs:140});
// Another view of the same flight is there at once. Its first pictures show the end of the way to it, as if the eye had just
// come from the view before: `turn` (radians) and `metres` of that way at most, gone after `ms`. Only the light is drawn out,
// the view itself stands. A picture counts for `pictureMs` at most: the first ones of a new view can take long.
const ARRIVAL=Object.freeze({ms:440,turn:.085,metres:16,pictureMs:45});
// So long after a page has said that another view comes (`another`) a smaller step than a cut is taken for it: the
// aircraft's own camera stands near the one behind it.
const ASKED=Object.freeze({ms:700,metres:8,cosine:Math.cos(5*Math.PI/180)});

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
  float visible=behindFront(v_textureCoordinates);
  // A wet glint stays on the glass even when the city behind it travels
  // many pixels. Leave the light tint of the clear pane free to transmit.
  visible*=smoothstep(.56,.91,visible);
  trail*=visible*min(1.,u_shutter.y/run);
  run=visible*min(run,u_shutter.y);
  if(run<.55)return;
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
// first two diagonal terms of the projection, `sx`, `sy` how far its lens is shifted (the first two of the third column: the
// seat beside an open window). Written column by column.
export function carryBack(now,before,fx,fy,result=new Array(16),sx=0,sy=0){
  const a=now.rotation,b=before.rotation,p=now.position,q=before.position;
  const d=[p[0]-q[0],p[1]-q[1],p[2]-q[2]],turn=[],shift=[];
  for(let row=0;row<3;row++){
    shift[row]=b[row]*d[0]+b[3+row]*d[1]+b[6+row]*d[2];
    // b times a turned over: both are pure rotations.
    for(let column=0;column<3;column++)turn[3*column+row]=b[row]*a[column]+b[3+row]*a[3+column]+b[6+row]*a[6+column];
  }
  for(let column=0;column<4;column++){
    const v=column<3?[turn[3*column],turn[3*column+1],turn[3*column+2]]:shift,k=4*column;
    result[k]=fx*v[0]+sx*v[2];result[k+1]=fy*v[1]+sy*v[2];result[k+2]=0;result[k+3]=-v[2];
  }
  return result;
}
// The part of the screen a ball in eye axes can be seen on, 0 to 1, with room round it: only there does a step along a trail
// have to ask what it has landed on. The whole screen for a ball round the eye. `fx`, `fy`, `sx`, `sy` as above.
export function ballOnScreen({x,y,z,w},fx,fy,roomX,roomY,result={},sx=0,sy=0){
  const r=1.3*w,far=-z;
  if(!(far>1.02*r)){result.x=result.y=-1;result.z=result.w=2;return result;}
  const low=at=>(at-r)/(at>r?far+r:far-r),high=at=>(at+r)/(at>-r?far-r:far+r);
  result.x=.5+.5*(fx*low(x)-sx)-roomX;result.y=.5+.5*(fy*low(y)-sy)-roomY;
  result.z=.5+.5*(fx*high(x)-sx)+roomX;result.w=.5+.5*(fy*high(y)-sy)+roomY;
  return result;
}
// Whether the way from one pose to the next is flown and not cut.
export function flown(now,before,limit=CUT.metres,cosine=CUT.cosine){
  const p=now.position,q=before.position,a=now.rotation,b=before.rotation;
  if(!(Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2])<=limit))return false;
  // The third row of a view rotation is the axis the eye looks along, the second its up.
  return a[2]*b[2]+a[5]*b[5]+a[8]*b[8]>=cosine&&a[1]*b[1]+a[4]*b[4]+a[7]*b[7]>=cosine;
}
// The end of the way from one view to another, in the axes and at the place of the new one: which way the eye has turned (an
// axis across its look), how far (radians) and what is left of the distance (m).
export function arrival(now,before,{turn:mostTurn,metres}=ARRIVAL){
  const r=now.rotation,b=before.rotation,look=[-b[2],-b[5],-b[8]],p=now.position,q=before.position;
  const x=r[0]*look[0]+r[3]*look[1]+r[6]*look[2],y=r[1]*look[0]+r[4]*look[1]+r[7]*look[2],z=r[2]*look[0]+r[5]*look[1]+r[8]*look[2];
  const side=Math.hypot(x,y),angle=Math.atan2(side,-z),way=[q[0]-p[0],q[1]-p[1],q[2]-p[2]],far=Math.hypot(...way),part=far>metres?metres/far:1;
  return {axis:side>1e-6?[y/side,-x/side]:[0,1],turn:Math.min(mostTurn,angle),way:way.map(v=>v*part)};
}
// The pose `share` of that way before `from`.
export function onTheWay(from,{axis:[x,y],turn,way},share,result={position:[0,0,0],rotation:new Array(9)}){
  const a=-turn*share,c=Math.cos(a),s=Math.sin(a),k=1-c,r=from.rotation;
  // A turn by `a` about the axis (x, y, 0) of the eye, set before the rotation of the view.
  const m=[c+k*x*x,k*x*y,-s*y, k*x*y,c+k*y*y,s*x, s*y,-s*x,c];
  for(let i=0;i<3;i++)result.position[i]=from.position[i]+way[i]*share;
  for(let column=0;column<3;column++)for(let row=0;row<3;row++)
    result.rotation[3*column+row]=m[row]*r[3*column]+m[3+row]*r[3*column+1]+m[6+row]*r[3*column+2];
  return result;
}
// Whether anything can be seen to run past between the two: an eye that hovers draws no trails.
export function travelled(now,before){
  const p=now.position,q=before.position,a=now.rotation,b=before.rotation;
  if(Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2])>REST.metres)return true;
  // How far the axes of the eye have swung, from the small differences of the two rotations.
  let swing=0;for(let i=0;i<9;i++)swing+=(a[i]-b[i])**2;
  return swing*.5>REST.sine2;
}
// The share of the way between two pictures that the open shutter sees, at the pace the pictures come. In fast replay the way
// from one picture to the next is long: its trail grows with the root of the pace, so that the pictures still join and the
// ground is still a ground. In slow motion a camera runs so fast that nothing is drawn out. A flight by hand whose clock runs
// a little behind for a moment (manual_flight_display.js) is none.
export function shutterShare(pictureMs,gapMs,rate=1){
  if(!(gapMs>0)||gapMs>PICTURE_MS.gap||!(rate>=.6))return 0;
  const open=SHUTTER*Math.max(PICTURE_MS.least,Math.min(PICTURE_MS.most,pictureMs));
  return Math.min(1,open/(gapMs*Math.sqrt(Math.max(1,rate))));
}

const pose=()=>({position:[0,0,0],rotation:[1,0,0,0,1,0,0,0,1]});

// How far round the followed aircraft everything flies along with it, by its size: a small drone's trails begin close
// beside it. One rule for the map (globe.js) and the flight rooms (drone_scene.js).
export const alongRadius=size=>Math.max(1.5,.8*(size||12));
export class FlightExposure{
  constructor(C,scene,{off=false}={}){
    Object.assign(this,{C,scene,off:off||!C.PostProcessStage||!C.Matrix4||!scene?.postProcessStages});
    this.now=pose();this.last=pose();this.known=false;this.arriving=null;this.along=null;this.askedUntil=-Infinity;this.level=0;this.open=0;this.trail=0;this.share=0;this.at=0;this.seconds=0;this.rate=1;this.pictureMs=40;this.wantedAt=-Infinity;
    this.stage=null;this.pending=null;this.ready=false;
    this.values=this.off?null:{before:new C.Matrix4(),subject:new C.Cartesian4(),reach:new C.Cartesian4(),shutter:new C.Cartesian3(),columns:new Array(16)};
  }
  // Another view of the flight is on its way: what comes next is no flight from the one to the other.
  another(now=performance.now()){this.askedUntil=now+ASKED.ms;}
  // Called once a picture, when the camera has the pose it is drawn from. `seconds` is the time of the flight, `centre` the
  // followed aircraft (world), left out in a cockpit; `radius` how far round it, or round the eye, everything flies along.
  // `navigating`: the view is moved as well, by a `hand` or, `gliding`, by the page.
  step(now,{flying=true,seconds=now/1000,centre=null,radius=12,hand=false,navigating=false,gliding=false,still=this.still,lean=false}={}){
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
    // Out of the seat, or into it, is another view even where the two are near each other.
    const along=Boolean(centre),seat=this.along!==null&&along!==this.along,asked=now<this.askedUntil;this.along=along;
    // Fast replay carries the eye as much farther as it is faster.
    const cut=navigating?(gliding?GLIDE_CUT:CUT):asked?ASKED:CUT;
    const limit=navigating?Math.max(cut.metres,(camera.positionCartographic?.height??0)*MAP_REACH):cut.metres*Math.max(1,this.rate);
    const continuous=known&&(navigating||!hand&&!seat)&&flown(this.now,this.last,limit,cut.cosine);
    // A leap straight ahead that nobody asked for is a hitch, or a clock that was set.
    if(navigating||hand)this.arriving=null;
    else if(!continuous&&(asked||known&&(seat||!flown(this.now,this.last,Infinity,cut.cosine)))){
      this.arriving={...(known?arrival(this.now,this.last):{axis:[0,1],turn:ARRIVAL.turn,way:[0,0,0]}),left:1};
      this.askedUntil=-Infinity;
    }
    const {arriving}=this;
    const turn=flying?TURN:NAVIGATION;
    const seen=!continuous?0:navigating?Math.min(turn.share,shutterShare(this.pictureMs,gap)):
      FLIGHT_GAIN*shutterShare(this.pictureMs,gap,this.rate);
    const share=seen||(arriving?SHUTTER:0);
    if(!share){this.level=this.open=0;this.arriving=null;this.settle(now);return;}
    const longest=navigating?turn.trail:LONGEST_TRAIL,over=this.open?Math.min(1,gap/NAVIGATION.overMs):1;
    this.open+=(share-this.open)*over;this.trail+=(longest-this.trail)*over;
    if(!arriving&&!travelled(this.now,this.last)){this.settle(now);return;}
    this.wantedAt=now;
    if(!this.prepare())return;
    this.level=arriving?1:Math.min(1,this.level+gap/(navigating?NAVIGATION.riseMs:RISE_MS));
    this.share=this.open*this.level*this.level*(3-2*this.level);
    const {C,values:v}=this,projection=camera.frustum.projectionMatrix;
    let from=continuous?this.last:this.now;
    if(arriving){
      from=onTheWay(from,arriving,arriving.left*arriving.left,this.from??={position:[0,0,0],rotation:new Array(9)});
      arriving.left-=Math.min(ARRIVAL.pictureMs,Math.max(0,gap))/ARRIVAL.ms;
      if(!(arriving.left>0))this.arriving=null;
    }
    const sx=projection[8]??0,sy=projection[9]??0;
    C.Matrix4.fromArray(carryBack(this.now,from,projection[0],projection[5],v.columns,sx,sy),0,v.before);
    v.subject.w=radius;
    if(centre)C.Matrix4.multiplyByPoint(camera.viewMatrix,centre,v.subject);
    else v.subject.x=v.subject.y=v.subject.z=0;
    v.shutter.y=this.trail*scene.drawingBufferWidth;
    // The steps reach half a trail to either side.
    const room=.52*LONGEST_TRAIL,high=scene.drawingBufferWidth/Math.max(1,scene.drawingBufferHeight);
    ballOnScreen(v.subject,projection[0],projection[5],room,room*high,v.reach,sx,sy);
    this.place();
    this.settle(now);
  }
  get still(){return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);}
  rest(now=this.at){
    if(this.off)return;
    this.known=false;this.arriving=this.along=null;this.level=this.open=this.share=0;this.settle(now);
  }
  read(camera,result){
    const p=camera.positionWC,m=camera.viewMatrix,{position,rotation}=result;
    position[0]=p.x;position[1]=p.y;position[2]=p.z;
    for(let column=0;column<3;column++)for(let row=0;row<3;row++)rotation[3*column+row]=m[4*column+row];
  }
  // Cesium re-expresses a following eye in the aircraft's frame before drawing.
  // The round trip through Earth coordinates costs a few nanometres. A different
  // direction from that same seat still belongs to a different picture.
  sameEye(camera){
    const p=camera.positionWC,m=camera.viewMatrix,{position:q,rotation:r}=this.now;
    if(!(Math.abs(p.x-q[0])<1e-6&&Math.abs(p.y-q[1])<1e-6&&Math.abs(p.z-q[2])<1e-6))return false;
    for(let c=0;c<3;c++)for(let i=0;i<3;i++)if(!(Math.abs(m[c*4+i]-r[c*3+i])<1e-8))return false;
    return true;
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
  // After the pass that draws the air: the light a camera catches has come through it. And after the one that carries the
  // pictures before on, which would take its trails for walls that are not there any more.
  place(){
    const {C,scene}=this,stages=scene.postProcessStages;
    if(this.stage){
      let air=-1,mine=-1;
      for(let i=0;i<stages.length;i++){const stage=stages.get(i);if(stage===this.stage)mine=i;else if(stage.name===ATMOSPHERE_STAGE||stage.name===LOW_CLOUDS_STAGE||stage.name===STEADY_STAGE)air=i;}
      if(mine>air)return;
      stages.remove(this.stage);this.stage=null;
    }
    const v=this.values,front=()=>frontLayers(scene);
    this.stage=stages.add(new C.PostProcessStage({name:EXPOSURE_STAGE,fragmentShader:EXPOSURE_SHADER,uniforms:{
      u_before:()=>v.before,u_subject:()=>v.subject,u_reach:()=>v.reach,
      u_shutter:()=>{
        // The way was measured for one eye. Any other that draws this scene gets its picture untouched.
        const pair=front();
        v.shutter.x=this.share&&this.sameEye(scene.camera)?this.share:0;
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
