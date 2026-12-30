// The pictures before, carried on: a moving view that does not tremble.
//
// A window of a wall a kilometre off is a pixel or less, an edge runs between two pixels, a leaf is finer than one. What a
// pixel meets of them changes with every part of a pixel the view moves, so the whole city boiled under the slightest pan
// (Yeouido from 185 m, 2026-12-30). Neither the shadows nor the air had a part in it: a little more than half came from the
// edges of the houses, the rest from the windows in their photographs. Twice the samples of a pixel took an eighth of it
// away, reading the photographs over the whole pixel a tenth. Here each pixel of a moving view finds from its depth where its
// place lay in the picture before, and what it met by chance becomes the mean of the last twenty. Four fifths of the trembling
// go, and far less is left of it than in a picture drawn twice as fine each way. The contrast between neighbouring pixels falls
// by a third while the view moves, and part of that was the chance itself.
//
// The past is believed only as far as it looks like what lies round the pixel now, so a car that passes, an aircraft or a wall
// that comes out from behind another leaves no ghost and keeps its own colours. The followed aircraft is looked for where it
// was itself, with the attitude it had: a tenth of a pixel missed in every picture would have drawn the seams of its skin
// twice. What else goes its own way (cars, boats, the other aircraft) is told of with its place and sought where that was; as
// parts of the ground a boat's name and rails were gone by the third picture. Names, whatever else is all but solid on the
// front layer, and the cabin round an eye that sits in it, are drawn as they are.
//
// A view at rest is the picture it always was, to the last bit: nothing is shifted by parts of a pixel to gather more, for the
// names would tremble with it. The pass goes with the movement (switching it rebuilds the picture's buffers, as that of the
// short exposure, which it comes before), and so does its memory: 8 bytes a pixel for the past and as much for its own.

import {ATMOSPHERE_STAGE,frontLayers,groundDepthCleared} from './atmosphere_pass.js';
import {STEADY_STAGE,carryBack,flown} from './flight_exposure.js';
import {LOW_CLOUDS_STAGE} from './low_clouds.js';
import {prelinkViewport} from './parallel_shader_compile.js';
import {MIRRORED_AT,MIRRORED_BELOW,MIRRORED_FROM_M,MIRRORED_STEP} from './water_surface.js';

// How much of a pixel comes from the past, how far it may be from what lies round the pixel (standard deviations), and how
// strongly it is read: 0.5 is the usual curve through four texels, which leaves a slow pan softer picture by picture. A
// stronger curve gives that back but carries the trembling on as well: with 0.9 the far city and the river kept twice as much
// of it (2026-12-31, "아직도 남아있어"). So what is new in a pixel is lifted from what lies round it instead (LIFT), of which the
// mean of twenty pictures takes the chance out again.
export const KEEP=.95,ROOM=1.25,CRISP=.5,LIFT=1;
// How far beyond that the past stops being believed at all, in brightness and hue taken together (1: black to white). Over a
// road full of cars this leaves 97 parts in a hundred of each instead of 89, and the houses tremble no more for it.
const STRANGE=['.02','.1'];
// Far off, what lies round the pixel now is itself a chance: the walls of a stepped house front are a pixel or two wide there,
// and nine pixels of it were all in the shade in one picture and all in the light in the next. Held to them, the past was
// given up in every second picture and the front flashed. So beyond FAR (m, where it begins and where it is whole) the past is
// kept as it is until it has been too bright, or too dark, for some pictures on end: by chance it is now one and now the other.
// The streets have no cars that far (street_traffic.js), and each pixel of the past says beside its colour how far off it was
// (an aircraft before the city is no wall of it) and how it stood with the doubt.
const FAR=['900.','1300.'],DOUBT=Object.freeze({step:'2.',most:'7.',gone:['4.','6.']});
// How many of the things that go their own way a picture is told of: the largest on the screen, and none below so many pixels
// or that goes along by less than such a part of one.
const MOVERS=24,SMALL=3,STILL=.08;
// A view that has come to rest is itself again after so long, and lets go of the pass and its memory later still.
export const SETTLE_MS=450,LINGER_MS=2500;
// Older than this, or from farther than a flown picture's way (flight_exposure.js), the past is another view.
const STALE_MS=600,CUT=Object.freeze({metres:60,reach:.6,cosine:Math.cos(25*Math.PI/180)});

export const STEADY_SHADER=`
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;
uniform sampler2D u_past;
uniform mat4 u_before;     // from this picture's eye axes to the place on the screen of the past one
uniform mat4 u_flown;      // the same for what is fixed to the aircraft the view goes with
uniform vec3 u_steady;     // share of the past, front layer, whether the way of that aircraft is known
uniform vec4 u_subject;    // the ball round it, or round an eye that sits in it: centre in eye axes, radius (m)
uniform vec4 u_movers[${MOVERS}];   // what else goes its own way: its place in eye axes, how far round that it reaches (m)
uniform vec4 u_ways[${MOVERS}];     // from there to where it was, and how far above its place it begins
uniform vec4 u_up;         // up in eye axes, and how many of them there are
uniform sampler2D u_frontColor;
uniform sampler2D u_frontWeight;
// How much of a place is not on the front layer (atmosphere_pass.js frontLayer).
float behindFront(vec2 at){
  if(u_steady.y<.5)return 1.;
  return clamp(u_steady.y>1.5?textureLod(u_frontWeight,at,0.).r:textureLod(u_frontColor,at,0.).a,0.,1.);
}
vec3 eyePlace(vec2 at,float raw){
  vec4 p=czm_windowToEyeCoordinates(at*czm_viewport.zw,min(raw,.9999999));
  return p.xyz/p.w;
}
// Brightness and two hues: what differs in one of them is not hidden by the others.
vec3 apart(vec3 c){return vec3(dot(c,vec3(.25,.5,.25)),dot(c,vec3(.5,0.,-.5)),dot(c,vec3(-.25,.5,-.25)));}
vec3 together(vec3 y){float a=y.x-y.z;return vec3(a+y.y,y.x+y.z,a-y.y);}
// A cubic through sixteen texels of the past, in five reads: the corners weigh next to nothing.
vec3 pastAt(vec2 at){
  vec2 size=vec2(textureSize(u_past,0)),p=at*size,c=floor(p-.5)+.5,f=p-c,f2=f*f,f3=f2*f;
  const float k=${CRISP.toFixed(2)};
  vec2 a=k*(2.*f2-f3-f),b=(2.-k)*f3+(k-3.)*f2+1.,d=k*(f3-f2),e=1.-a-d;
  vec2 low=(c-1.)/size,mid=(c+(e-b)/e)/size,high=(c+2.)/size;
  vec4 sum=vec4(textureLod(u_past,vec2(mid.x,low.y),0.).rgb,1.)*e.x*a.y+vec4(textureLod(u_past,vec2(low.x,mid.y),0.).rgb,1.)*a.x*e.y
    +vec4(textureLod(u_past,mid,0.).rgb,1.)*e.x*e.y
    +vec4(textureLod(u_past,vec2(high.x,mid.y),0.).rgb,1.)*d.x*e.y+vec4(textureLod(u_past,vec2(mid.x,high.y),0.).rgb,1.)*e.x*d.y;
  return max(sum.rgb/sum.a,0.);
}
float unlike(vec3 a,vec3 b){return dot(abs(a-b),vec3(1.));}
// A distance in eighths of a doubling, from four metres on. With a doubt of 7 either way that is a whole number under 2,048,
// which half a float holds to the last digit.
float reach(float metres){return clamp((log2(max(metres,4.))-2.)*8.,0.,124.);}
bool inside(vec2 at){return all(greaterThan(at,vec2(0.)))&&all(lessThan(at,vec2(1.)));}
void main(){
  vec2 at=v_textureCoordinates,texel=1./czm_viewport.zw;
  vec4 here=textureLod(colorTexture,at,0.);
  out_FragColor=here;
  if(u_steady.x<=0.)return;
  // An edge goes with what is nearest of all it touches, or half of it would be sought with the ground behind. The front layer
  // has no depth to be sought with: a line of it, and the pixels beside it, are drawn as they are, or it would grow wider.
  float own=textureLod(depthTexture,at,0.).r,raw=own,clear=behindFront(at);
  vec2 on=at;
  bvec4 level=bvec4(false);
  for(int i=0;i<4;i++){
    vec2 next=at+texel*vec2(i<2?-1.:1.,(i&1)==0?-1.:1.);
    float depth=textureLod(depthTexture,next,0.).r;
    level[i]=abs(depth-own)<1.5e-7;
    if(depth<raw){raw=depth;on=next;}
    clear=min(clear,behindFront(next));
  }
  // A solid plate with a name on it is in the depth as well, but keeps its size and goes with a point beside it. One that is
  // drawn over everything has the depth of the near wall; the others are as far off at one side as at the next to the last
  // digit, which of all else only the ground is, seen from straight above.
  if(raw<1e-6)return;
  if(own<.9999999&&abs(u_up.z)<.99999&&(level.x&&level.y||level.z&&level.w||level.x&&level.z||level.y&&level.w))return;
  float keep=u_steady.x*smoothstep(.1,.45,clear);
  if(keep<=0.)return;
  bool sky=raw>=.9999999,aside=false;
  vec3 ec=eyePlace(on,raw);
  vec4 then=sky?vec4(ec/-ec.z,0.):vec4(ec,1.);
  if(!sky){
    // Of two that stand close together the nearer one; the road under a car and the water round a boat stay where they are.
    float closest=1.;
    for(int i=0;i<${MOVERS};i++){
      if(float(i)>=u_up.w)break;
      vec3 off=ec-u_movers[i].xyz;
      float far=dot(off,off)/(u_movers[i].w*u_movers[i].w);
      if(far<closest&&dot(off,u_up.xyz)>u_ways[i].w){closest=far;aside=true;then.xyz=ec+u_ways[i].xyz;}
    }
  }
  vec4 was=u_before*then;
  if(was.w<=0.)return;
  vec3 place=own>=.9999999?vec3(0.,0.,-1e9):eyePlace(at,own);
  float told=floor(reach(-place.z)),doubt=0.;
  vec2 from=at+.5+.5*was.xy/was.w-on;
  vec3 c=apart(here.rgb),mean=c,square=c*c,low=c,high=c;
  for(int y=-1;y<2;y++)for(int x=-1;x<2;x++){
    if(x==0&&y==0)continue;
    vec3 q=apart(textureLod(colorTexture,at+texel*vec2(float(x),float(y)),0.).rgb);
    mean+=q;square+=q*q;low=min(low,q);high=max(high,q);
  }
  mean/=9.;
  vec3 room=${ROOM.toFixed(2)}*sqrt(max(square/9.-mean*mean,0.));
  low=max(low,mean-room);high=min(high,mean+room);
  bool known=inside(from);
  vec3 past=known?apart(pastAt(from)):c;
  float near=sky||u_subject.w<=0.?0.:1.-smoothstep(u_subject.w,u_subject.w*1.3,distance(ec,u_subject.xyz));
  if(near>0.){
    if(u_steady.z<.5)keep*=1.-near;
    else{
      // The aircraft, or the ground it stands on: the one of the two pasts that looks like what is here.
      vec4 along=u_flown*vec4(ec,1.);
      vec2 other=at+.5+.5*along.xy/max(along.w,1e-6)-on;
      if(along.w>0.&&inside(other)){
        vec3 flying=apart(pastAt(other));
        if(!known||.7*unlike(flying,mean)<unlike(past,mean))past=flying;
        known=true;
      }
    }
  }
  if(here.a<${MIRRORED_BELOW}&&own<.9999999){
    // Water that shows the far bank (water_surface.js waterTold): the bank goes by as its image does, the waves with the water.
    vec3 wet=eyePlace(at,own);
    vec4 image=u_before*vec4(wet*(1.+${MIRRORED_FROM_M}.*exp2((here.a-${MIRRORED_AT})/${MIRRORED_STEP})/max(length(wet),1.)),1.);
    vec2 other=.5+.5*image.xy/max(image.w,1e-6);
    if(image.w>0.&&inside(other)){
      vec3 mirrored=apart(pastAt(other));
      if(!known||.7*unlike(mirrored,mean)<unlike(past,mean))past=mirrored;
      known=true;
    }
  }
  if(!known)return;
  // What was there may be in any colour found round the pixel now. What is far from all of them was something else: a car
  // drives by, and believed even as far as that allows its paint would fade into the road.
  vec3 kept=clamp(past,low,high);
  float off=unlike(past,kept),trust=sky||near>0.||aside?0.:smoothstep(${FAR[0]},${FAR[1]},-ec.z);
  if(trust>0.){
    ivec2 size=textureSize(u_past,0);
    float before=inside(from)?texelFetch(u_past,min(ivec2(from*vec2(size)),size-1),0).a:0.,there=floor(before/16.);
    vec2 due=vec2(reach((u_before*vec4(place,1.)).w),reach(was.w))-there;
    // The same thing at the same place, or it is no past of this one.
    if(before<2.||min(abs(due.x-.5),abs(due.y-.5))>.85)trust=0.;
    else{
      doubt=before-16.*there-${DOUBT.most};
      vec3 by=past-kept;
      float way=abs(by.y)>abs(by.z)?by.y:by.z;
      if(abs(by.x)>=abs(way))way=by.x;
      doubt=off>${STRANGE[0]}?clamp(doubt+${DOUBT.step}*sign(way),-${DOUBT.most},${DOUBT.most}):trunc(.5*doubt);
      trust*=1.-smoothstep(${DOUBT.gone[0]},${DOUBT.gone[1]},abs(doubt));
    }
  }
  keep*=1.-(1.-trust)*smoothstep(${STRANGE[0]},${STRANGE[1]},off);
  kept=mix(kept,past,trust);
  out_FragColor=vec4(max(together(mix(c+${LIFT.toFixed(2)}*keep*(c-mean),kept,keep)),0.),16.*told+${DOUBT.most}+doubt);
}`;

// The share of the past in a view that has stood still for so long (ms): all of it while it moves, then gently none.
export function shareAfter(restMs){
  if(!(restMs<SETTLE_MS))return 0;
  const t=Math.max(0,restMs)/SETTLE_MS;
  return KEEP*(1-t*t*(3-2*t));
}

// `lens`: the first two diagonal terms of the projection and how far the lens is shifted. One that zooms moves the picture too.
const pose=()=>({position:[0,0,0],rotation:[1,0,0,0,1,0,0,0,1],lens:[1,1,0,0]});
const read=(camera,{position,rotation,lens})=>{
  const p=camera.positionWC,m=camera.viewMatrix,l=camera.frustum.projectionMatrix;
  position[0]=p.x;position[1]=p.y;position[2]=p.z;
  for(let column=0;column<3;column++)for(let row=0;row<3;row++)rotation[3*column+row]=m[4*column+row];
  lens[0]=l[0];lens[1]=l[5];lens[2]=l[8]??0;lens[3]=l[9]??0;
};
// A turn of a hundred-thousandth of a pixel is none, nor is a tenth of a millimetre on the way. Between the moment a picture
// is told of and the one it is drawn in the last digits of a camera change, and nobody would see a few centimetres.
const same=(a,b,metres=1e-4,turn=1e-8)=>{
  for(let i=0;i<3;i++)if(!(Math.abs(a.position[i]-b.position[i])<=metres))return false;
  for(let i=0;i<9;i++)if(!(Math.abs(a.rotation[i]-b.rotation[i])<=turn))return false;
  for(let i=0;i<4;i++)if(!(Math.abs(a.lens[i]-b.lens[i])<=turn*a.lens[1]))return false;
  return true;
};

export class SteadyPicture{
  constructor(C,scene,{off=false}={}){
    const context=scene?.context;
    Object.assign(this,{C,scene,off:off||!C.PostProcessStage||!C.Matrix4||!C.Texture||!scene?.postProcessStages||!context?.webgl2||
      !context.halfFloatingPointTexture||!(context.colorBufferHalfFloat||context.colorBufferFloat)});
    // `eye`: the camera of the picture that comes; `last`: of the one before; `drawn`: of the one the past holds.
    this.eye=pose();this.drawn=pose();this.last=pose();this.view=pose();this.body=null;this.bodied=false;
    this.seen=false;this.known=false;this.share=0;this.movedAt=this.wantedAt=-Infinity;this.at=0;this.drawnAt=0;
    this.stage=this.past=this.pending=null;this.ready=false;
    this.values=this.off?null:{before:new C.Matrix4(),flown:new C.Matrix4(),steady:new C.Cartesian3(),subject:new C.Cartesian4(),
      centre:new C.Cartesian3(),at:new C.Cartesian3(),was:new C.Matrix4(),there:new C.Matrix4(),here:new C.Matrix4(),columns:new Array(16),
      movers:Array.from({length:MOVERS},()=>new C.Cartesian4()),ways:Array.from({length:MOVERS},()=>new C.Cartesian4()),up:new C.Cartesian4()};
    // What goes its own way: where it is in the picture that comes (`turn`), and where it was in the one the past holds.
    this.going=new Map();this.turn=this.heldTurn=0;this.large=[];this.movers=null;
    this.goes=(key,at,reach,floor)=>{
      if(!at)return;
      let one=this.going.get(key);
      if(!one)this.going.set(key,one={now:[0,0,0],was:[0,0,0],turn:0,held:0,reach:0,floor:0,size:0});
      one.now[0]=at.x;one.now[1]=at.y;one.now[2]=at.z;one.reach=reach;one.floor=floor;one.turn=this.turn;
    };
  }
  // Called once a picture, when the camera has the pose it is drawn from. `centre`: the aircraft that is followed from
  // outside (world), left out in a cockpit and where there is none; `body`: the matrix it is drawn with, without which it is
  // left as it is; `radius`: how far round it, or round the eye, things go along; `movers`: names all else that goes its own
  // way to the function it is given, by key, place (world), reach and how far above that place it begins (m).
  step(now,{centre=null,body=null,radius=12,lean=false,movers=null}={}){
    if(this.off)return;
    const {C,scene}=this,camera=scene.camera;
    this.at=now;
    if(lean||scene.mode!==C.SceneMode?.SCENE3D||groundDepthCleared(scene.globe)||!Number.isFinite(camera?.frustum?.fovy)){this.rest(now);return;}
    [this.last,this.eye]=[this.eye,this.last];read(camera,this.eye);
    if(!this.seen)this.movedAt=-Infinity;else if(!same(this.eye,this.last))this.movedAt=now;
    this.seen=true;
    this.share=shareAfter(now-this.movedAt);
    if(!this.share){this.known=false;this.settle(now);return;}
    this.wantedAt=now;
    if(!this.prepare())return;
    const limit=Math.max(CUT.metres,(camera.positionCartographic?.height??0)*CUT.reach);
    if(this.known&&(now-this.drawnAt>STALE_MS||!flown(this.eye,this.drawn,limit,CUT.cosine)))this.known=false;
    const v=this.values;
    this.followed=Boolean(centre);this.body=centre?body:null;
    if(centre)C.Cartesian3.clone(centre,v.centre);
    v.subject.w=radius;
    this.movers=movers;
    this.place();this.settle(now);
    // The last pictures on the way to rest have to be drawn, whether anything else asks for them or not.
    if(now!==this.movedAt)scene.requestRender?.();
  }
  rest(now=this.at){
    if(this.off)return;
    this.seen=this.known=false;this.share=0;this.body=null;this.settle(now);
  }
  // The program is linked beside the pictures before the first movement needs it (parallel_shader_compile.js).
  prepare(){
    if(this.ready)return true;
    const {C,scene}=this;
    if(!this.pending&&C.ShaderSource){
      this.pending=prelinkViewport(C,scene,new C.ShaderSource({defines:[scene.logarithmicDepthBuffer?'LOG_DEPTH':''],sources:[STEADY_SHADER]}));
      if(!this.pending){this.ready=true;return true;}
    }
    if(this.pending&&!this.pending.warm())return false;
    this.ready=true;return true;
  }
  // After the passes that draw the air and the clouds in it, before the short exposure: that finds its place by itself.
  place(){
    const {C,scene}=this,stages=scene.postProcessStages;
    if(this.stage){
      let air=-1,mine=-1;
      for(let i=0;i<stages.length;i++){const stage=stages.get(i);if(stage===this.stage)mine=i;else if(stage.name===ATMOSPHERE_STAGE||stage.name===LOW_CLOUDS_STAGE)air=i;}
      if(mine>air)return;
      stages.remove(this.stage);this.stage=null;this.known=false;
    }
    const v=this.values,front=()=>frontLayers(scene),empty=()=>scene.context.defaultTexture;
    const stage=new C.PostProcessStage({name:STEADY_STAGE,fragmentShader:STEADY_SHADER,pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.HALF_FLOAT,uniforms:{
      u_past:()=>this.past??empty(),u_before:()=>v.before,u_steady:()=>v.steady,u_subject:()=>v.subject,u_flown:()=>v.flown,u_movers:()=>v.movers,u_ways:()=>v.ways,u_up:()=>v.up,
      u_frontColor:()=>front()?._accumulationTexture??empty(),u_frontWeight:()=>front()?._revealageTexture??empty()}});
    // The past is taken in the moment it is drawn: a later stage may be given the same buffer (Cesium 1.143 hands them round).
    const draw=stage.execute;
    stage.execute=(...given)=>{
      const mine=this.aim();
      draw.apply(stage,given);
      if(mine)this.hold(stage);
    };
    this.stage=stages.add(stage);
  }
  // What the pass needs to know of the camera it is drawn from. The way was measured for one eye: any other that draws this
  // scene gets its picture untouched, and leaves the past alone.
  aim(){
    const {C,scene,values:v,view,drawn}=this,{Matrix4}=C,camera=scene.camera,pair=frontLayers(scene);
    read(camera,view);
    const mine=this.share>0&&same(view,this.eye,.05,1e-4);
    // Asked for only now: whatever moves has taken its step for this picture, before or after this one's.
    if(mine){this.turn++;this.movers?.(this.goes);}
    v.steady.x=mine&&this.known&&this.past?this.share:0;
    v.steady.y=pair?(pair._translucentMRTSupport?1:2):0;
    v.steady.z=0;
    if(!v.steady.x)return mine;
    this.ways(camera,view,view.lens[1]);
    // Through the lens the past was drawn with.
    Matrix4.fromArray(carryBack(view,drawn,drawn.lens[0],drawn.lens[1],v.columns,drawn.lens[2],drawn.lens[3]),0,v.before);
    if(!this.followed){v.subject.x=v.subject.y=v.subject.z=0;return mine;}
    Matrix4.multiplyByPoint(camera.viewMatrix,v.centre,v.at);
    v.subject.x=v.at.x;v.subject.y=v.at.y;v.subject.z=v.at.z;
    const {body}=this,{was}=v;
    // Farther than that from one picture to the next is not a way but another aircraft that has been chosen.
    if(body&&this.bodied&&Math.hypot(body[12]-was[12],body[13]-was[13],body[14]-was[14])<CUT.metres){
      // From the eye onto the aircraft, and with the aircraft back to where it was: both short ways, in full digits.
      Matrix4.multiply(Matrix4.inverse(body,v.here),camera.inverseViewMatrix,v.here);
      Matrix4.multiply(camera.viewMatrix,was,v.there);
      Matrix4.multiply(v.before,Matrix4.multiply(v.there,v.here,v.there),v.flown);
      v.steady.z=1;
    }
    return mine;
  }
  // The largest of what goes its own way, each with its way back since the past was drawn.
  ways(camera,{position:eye,rotation:r},fy){
    const {values:v,large}=this,{Matrix4}=this.C,half=(this.past?.height??0)/2*fy,far=Math.hypot(...eye)||1;
    const turned=(x,y,z,out)=>{out.x=r[0]*x+r[3]*y+r[6]*z;out.y=r[1]*x+r[4]*y+r[7]*z;out.z=r[2]*x+r[5]*y+r[8]*z;return out;};
    large.length=0;
    for(const one of this.going.values()){
      if(one.turn!==this.turn||one.held!==this.heldTurn)continue;
      const {now:n,was:w}=one,way=Math.hypot(n[0]-w[0],n[1]-w[1],n[2]-w[2]),x=n[0]-eye[0],y=n[1]-eye[1],z=n[2]-eye[2];
      const pixel=Math.max(1,Math.hypot(x,y,z)-one.reach)/half;
      one.size=one.reach/pixel;
      // Farther than that at once it did not go, and behind the eye it is not seen.
      if(way<STILL*pixel||way>CUT.metres||one.size<SMALL||r[2]*x+r[5]*y+r[8]*z>one.reach)continue;
      large.push(one);
    }
    if(large.length>MOVERS){large.sort((a,b)=>b.size-a.size);large.length=MOVERS;}
    large.forEach(({now:n,was:w,reach,floor},i)=>{
      const place=v.movers[i],way=v.ways[i];
      v.at.x=n[0];v.at.y=n[1];v.at.z=n[2];Matrix4.multiplyByPoint(camera.viewMatrix,v.at,v.at);
      place.x=v.at.x;place.y=v.at.y;place.z=v.at.z;place.w=reach;
      turned(w[0]-n[0],w[1]-n[1],w[2]-n[2],way).w=floor;
    });
    turned(eye[0]/far,eye[1]/far,eye[2]/far,v.up).w=large.length;
  }
  hold(stage){
    const {C,scene}=this,made=stage.outputTexture;
    if(!made||!stage.ready||!stage.enabled)return;
    if(this.past&&(this.past.width!==made.width||this.past.height!==made.height))this.forget();
    const {LINEAR}=C.TextureMinificationFilter,edge=C.TextureWrap.CLAMP_TO_EDGE;
    this.past??=new C.Texture({context:scene.context,width:made.width,height:made.height,pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.HALF_FLOAT,
      sampler:new C.Sampler({wrapS:edge,wrapT:edge,minificationFilter:LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
    // The buffer the stage has drawn into is still the bound one.
    this.past.copyFromFramebuffer(0,0,0,0,made.width,made.height);
    read(scene.camera,this.drawn);
    this.bodied=Boolean(this.body);if(this.body)C.Matrix4.clone(this.body,this.values.was);
    for(const [key,one] of this.going){
      if(one.turn===this.turn){for(let i=0;i<3;i++)one.was[i]=one.now[i];one.held=this.turn;}
      else if(this.turn-one.turn>60)this.going.delete(key);
    }
    this.heldTurn=this.turn;this.known=true;this.drawnAt=this.at;
  }
  forget(){this.past?.destroy();this.past=null;this.known=false;}
  settle(now){
    if(!this.stage)return;
    const on=now-this.wantedAt<LINGER_MS;
    if(this.stage.enabled!==on)this.stage.enabled=on;
    if(!on)this.forget();
  }
  destroy(){
    this.pending?.release();this.pending=null;
    if(this.stage)this.scene.postProcessStages.remove(this.stage);
    this.stage=null;if(!this.off)this.forget();
    this.off=true;
  }
}
