// The vertiports seen from high up: a small light each, with a soft ring on the ground and a slender beam that fades
// upwards. Calm by day, glowing in the dark.
//
// The beam stands on the vertiport and is as high as it is drawn, so it leans and shortens with the view as a real one
// would. It is a kilometre or two high from map height, a little higher where more aircraft are, and shrinks as the camera
// comes down: where the building itself can be seen there is no light left (overview_share.js). Nothing here blinks. When
// an aircraft lands or takes off, that one light takes a single slow breath.
//
// All vertiports are one draw. Every place is worked out against the eye of the picture being drawn, so the second picture
// of a cockpit's camera screen is right as well. The shapes are worked out in the shader: no pictures, no textures.
import {overviewShare,unveiled} from './overview_share.js';
import {cameraGroundHeight} from './overlay_reach.js';
import {clearShare,lampLevel} from './far_aircraft.js';

// How high a beam is (m), from the lowest height that shows it whole and from far up.
export const BEAM_METRES=Object.freeze({near:1250,far:2300,heights:Object.freeze([7000,30000])});
// The ring on the ground in CSS pixels: at rest, under the pointer, selected.
export const RING_PIXELS=Object.freeze({rest:8,hover:12.5,selected:15});
// One breath, and how long a light stays calm after it.
export const BREATH_MS=2800,CALM_MS=1400;
const FOCUS_MS=160,PASSING_MS=260,BUSY_MS=1600;
const FLOATS=20,FIRST_ROOM=64,CORNERS=18;
const TINT=Object.freeze({rest:'#8fe6f5',hover:'#d9f8ff',selected:'#6fdcf5',scope:'#8af2b8',from:'#87f3d3',to:'#ffcf85'});

const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const smooth=(low,high,value)=>{const t=clamp((value-low)/(high-low),0,1);return t*t*(3-2*t);};
const toward=(from,to,step)=>from<to?Math.min(to,from+step):Math.max(to,from-step);

// How large a light is drawn where a CSS pixel is this many metres: whole over a city, and smaller once the whole region
// lies on a phone and its vertiports stand a finger's breadth apart.
export const lightSize=metres=>clamp((52/Math.max(1,metres))**.6,.56,1);
// How high the beam of a vertiport stands for a camera this high over the ground. `busy` is how many aircraft are there,
// as a share of the most at one vertiport.
export function beamMetres(height,busy=0){
  if(!Number.isFinite(height))return 0;
  const {near,far,heights}=BEAM_METRES;
  return overviewShare(height)*(near+(far-near)*smooth(heights[0],heights[1],height))*(.8+.4*clamp(busy,0,1));
}
// The vertiports where an aircraft has come down or gone up between two readings: fewer on their way there, or more that
// left it. Numbers that jump because the clock did are not asked about.
export function movedPorts(before,after){
  const moved=[];
  for(const [id,now] of after){
    const was=before.get(id);
    if(was&&((now.inbound??0)<(was.inbound??0)||(now.outbound??0)>(was.outbound??0)))moved.push(id);
  }
  return moved;
}
// A reading of who is where, whoever gives it: a Map or a plain object of {here, inbound, outbound}.
export function presenceMap(presence){
  if(!presence)return new Map();
  return presence instanceof Map?presence:new Map(Object.entries(presence));
}

export const PORT_VERTEX=`
in vec3 corner;    // across and along, and which of the three it is: ring, beam, light
in vec4 place;     // the foot in eye axes (m), metres a CSS pixel there
in vec4 up;        // up in eye axes, height of the beam (m)
in vec4 east;      // east in eye axes, how much of it is there
in vec4 state;     // radius of the ring (CSS px), breath (0 none), darkness, how much it is meant
in vec4 tint;      // colour, share of the light that comes through the air
in vec4 pick;
uniform vec2 u_screen;   // drawn pixels to a CSS pixel; 1 while a point is asked about
out vec3 v_at;           // where on the ring (CSS px), on the beam (CSS px, share of its height), round the light (CSS px)
flat out float v_part;
flat out vec4 v_state;
flat out vec4 v_tint;
flat out vec2 v_there;   // how much of it is there, how far the beam is seen from the side
flat out vec4 v_pick;
void main(){
  vec3 eye=normalize(-place.xyz),at;
  float css=place.w;
  v_part=corner.z;v_state=state;v_tint=tint;v_pick=pick;v_there=vec2(east.w,1.);
  if(corner.z<.5){
    float reach=max(state.x*3.1,24.);
    v_at=vec3(corner.xy*reach,0.);
    at=place.xyz+(east.xyz*v_at.x+cross(up.xyz,east.xyz)*v_at.y)*css;
  }else if(corner.z<1.5){
    vec3 side=cross(up.xyz,eye);
    float seen=length(side);
    v_at=vec3(corner.x*9.,corner.y*.5+.5,0.);
    v_there.y=smoothstep(.06,.34,seen);
    at=place.xyz+up.xyz*up.w*v_at.y+side/max(seen,.0001)*v_at.x*css;
  }else{
    vec3 across=normalize(cross(vec3(0.,1.,0.),eye));
    v_at=vec3(corner.xy*21.,0.);
    at=place.xyz+(across*v_at.x+cross(eye,across)*v_at.y)*css;
  }
  // Nearer to the eye by the folds of the ground and the roofs round it, on the same line of sight: a hill in front still
  // hides it. From far away by the size of the light itself, or the ground would take its lower half.
  float far=length(at),room=min(.24*far,max(170.,20.*css)/max(.09,dot(up.xyz,eye)));
  at*=1.-room/max(far,1.);
  gl_Position=czm_projection*vec4(at,1.);
  czm_vertexLogDepth();
}`;

export const PORT_FRAGMENT=`
in vec3 v_at;
flat in float v_part;
flat in vec4 v_state;
flat in vec4 v_tint;
flat in vec2 v_there;
flat in vec4 v_pick;
uniform vec2 u_screen;
vec4 over(vec4 top,vec4 below){
  float a=top.a+below.a*(1.-top.a);
  return vec4((top.rgb*top.a+below.rgb*below.a*(1.-top.a))/max(a,.0001),a);
}
void main(){
  float r=v_state.x,dark=v_state.z,meant=v_state.w,pixel=1./u_screen.x,size=min(1.,r/8.);
  float breath=v_state.y,swell=sin(3.14159265*breath);
  swell*=swell;
  vec3 tint=v_tint.rgb,shade=vec3(.02,.07,.12);
  vec4 sum=vec4(0.);
  if(v_part<.5){
    // Seen aslant, a pixel is as much farther on the ground as the ring is flattened.
    float d=length(v_at.xy),step=max(fwidth(d),pixel);
    if(u_screen.y>.5&&d>r+4.)discard;
    float line=clamp((mix(.98,.72,dark)+.22*meant+.5*step-abs(d-r))/step,0.,1.)*min(1.,1.6/step+.35);
    float inside=1.-smoothstep(r-1.,r+.6,d);
    float glow=(exp(-d*d/(r*r*.32))*mix(.30,.58,dark)+exp(-d*d/(r*r*(2.4+meant)))*mix(.14,.34,dark))*(1.+.6*swell);
    float rim=exp(-pow(max(0.,abs(d-r)-.4)/(2.2+.6*step),2.))*mix(.52,.22,dark);
    sum=vec4(shade,rim+.20*inside*(1.-dark));
    sum=over(vec4(tint,min(.86,glow+inside*mix(.12,.05,dark)*(1.+meant))),sum);
    sum=over(vec4(mix(tint,vec3(1.),mix(.62,.5,dark)),line*.94),sum);
    if(breath>0.){
      float wave=r*(1.+1.9*(1.-(1.-breath)*(1.-breath))),wide=1.1+1.6*breath;
      sum=over(vec4(mix(tint,vec3(1.),.4),exp(-pow((d-wave)/(wide+.5*step),2.))*(1.-breath)*(1.-breath)*smoothstep(0.,.12,breath)*.85),sum);
    }
  }else if(v_part<1.5){
    // It narrows and thins towards the top, and its light lies round it.
    float x=abs(v_at.x)/max(.72,size),t=v_at.y,thin=1.-t;
    if(u_screen.y>.5&&(x>4.||t>.8))discard;
    float half_=mix(.4,1.2,thin*thin)+.25*meant+mix(.34,.3*thin,dark);
    float core=clamp((half_+.5*pixel-x)/pixel,0.,1.)*min(1.,2.*half_/pixel)*pow(thin,.72);
    float glow=exp(-x*x/(4.5+17.*dark*thin))*pow(thin,1.15);
    float aside=exp(-x*x/11.)*pow(thin,.95)*(1.-dark)*.5;
    sum=vec4(shade,aside);
    sum=over(vec4(tint,min(.9,glow*mix(.34,.62,dark)*(1.+.7*swell))),sum);
    sum=over(vec4(mix(tint,vec3(1.),mix(.72,.74*thin+.1,dark)*thin),core*mix(.86,.98,dark)),sum);
    sum.a*=v_there.y;
  }else{
    float d=length(v_at.xy)/size,bead=2.7+.4*dark+.5*meant+.9*swell;
    if(u_screen.y>.5)discard;
    float core=clamp((bead+.5*pixel-d)/pixel,0.,1.);
    float halo=exp(-d*d/(16.+34.*dark))*mix(.12,.74,dark)+exp(-d*d/150.)*(.30*dark+.2*swell);
    sum=over(vec4(mix(tint,vec3(1.),.86),core),vec4(mix(tint,vec3(1.),.2+.14*dark),min(.9,halo)));
  }
  sum.a*=v_there.x*v_tint.a;
  if(sum.a<.004)discard;
  out_FragColor=sum;
  czm_writeLogDepth();
}`;
const ATTRIBUTES=['corner','place','up','east','state','tint','pick'];

// The light of one vertiport, as its layer tells it: where it stands and how it is meant.
class PortLight{
  constructor(id){
    Object.assign(this,{id,position:null,shown:true,faint:1,role:'rest',here:0,presence:null,
      // What is drawn, on its way to that.
      there:0,focus:0,ring:RING_PIXELS.rest,busy:0,breathAt:-Infinity,colour:null,pickId:null});
  }
}

export class VertiportLights{
  static fits(C,scene){
    return Boolean(scene?.context?.webgl2&&scene.primitives?.add&&C.Buffer&&C.DrawCommand&&C.ShaderProgram&&C.VertexArray&&C.BoundingSphere);
  }
  constructor(C,scene,{atmosphere=()=>scene.aerodtAtmosphere}={}){
    Object.assign(this,{C,scene,atmosphere});
    this.ports=new Map();this.visible=true;this.closed=false;this.broken=false;
    // How much of the lights is there: the old round marks make room by the same share (infrastructure_label_fade.js).
    this.share=0;this.height=Infinity;this.dark=0;this.drawnAt=0;this.most=1;
    this.presence=new Map();
    this.values=new Float32Array(FLOATS*FIRST_ROOM);this.count=0;this.shownPorts=[];
    this.bounds=new C.BoundingSphere(new C.Cartesian3(),1);this.screen=new C.Cartesian2(1,0);
    this.tints=Object.fromEntries(Object.entries(TINT).map(([name,css])=>[name,C.Color.fromCssColorString(css)]));
    this.motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')??null;
    this.commands=[];
    this.primitive=scene.primitives.add({update:frame=>this.update(frame),isDestroyed:()=>this.closed,destroy:()=>this.release()});
  }
  get still(){return Boolean(this.motion?.matches||globalThis.document?.documentElement?.classList?.contains?.('reduce-motion'));}
  // Where the light of a vertiport stands. One that is new comes up out of nothing.
  set(id,position){
    let port=this.ports.get(id);
    if(!port)this.ports.set(id,port=new PortLight(id));
    port.position=position;port.presence=this.presence.get(id)??null;
    return port;
  }
  remove(id){
    const port=this.ports.get(id);
    if(!port)return;
    port.pickId?.destroy?.();this.ports.delete(id);
  }
  // `role`: rest, hover, selected, scope, from or to. `faint` under 1 for the one that is being edited.
  mark(id,{role='rest',faint=1,shown=true}={}){
    const port=this.ports.get(id);
    if(port)Object.assign(port,{role,faint,shown});
  }
  // Who is at every vertiport, on the way there and gone from it. `jump`: the clock was moved, so nobody has come or gone.
  setPresence(presence,{jump=false,now=performance.now()}={}){
    const next=presenceMap(presence);
    if(!jump&&!this.still&&this.share>.02)for(const id of movedPorts(this.presence,next)){
      const port=this.ports.get(id);
      if(port&&now-port.breathAt>BREATH_MS+CALM_MS)port.breathAt=now;
    }
    this.presence=next;this.most=1;
    for(const {here} of next.values())this.most=Math.max(this.most,here??0);
    for(const port of this.ports.values())port.presence=next.get(port.id)??null;
  }
  update(frame){
    if(this.closed||this.broken)return;
    const {passes}=frame;
    if(passes.pick&&!passes.render){
      // The elevated shaft is an overview overlay. Only when the pointer
      // is on an aircraft bead can it stand aside for the actual depth test.
      if(this.scene.aerodtBeadPick)return;
      this.screen.y=1;for(const command of this.commands)frame.commandList.push(command);return;
    }
    if(!passes.render)return;
    this.commands.length=0;this.screen.y=0;
    try{
      this.collect(frame);
      if(this.count)this.upload(frame.context);
    }catch{this.broken=true;this.share=0;this.commands.length=0;return;}
    for(const command of this.commands)frame.commandList.push(command);
  }
  collect(frame){
    const {C,scene}=this,camera=frame.camera,now=performance.now(),still=this.still;
    this.count=0;this.shownPorts.length=0;
    if(frame.mode!==C.SceneMode.SCENE3D){this.share=0;return;}
    const passed=clamp(now-this.drawnAt,0,250);this.drawnAt=now;
    const height=cameraGroundHeight(C,{scene,camera});
    this.height=height;
    // While the map opens the lights come up out of the ground (map_opening.js). Their places are theirs from the start:
    // no round mark stands in for one that is still on its way. Under the cover they are drawn too, too faint to be seen,
    // so that their program is linked by the time they rise (parallel_shader_compile.js).
    const risen=unveiled(scene,'ports'),share=(this.share=this.visible?overviewShare(height):0)*clamp(1.6*risen,.005,1);
    if(!(share>.004)||!this.ports.size)return;
    const air=this.atmosphere(),sky=air?.active?air.parameters:null;
    this.dark=lampLevel(sky?.tones?.daylight??1,sky?.overcast??0);
    const {drawingBufferHeight,canvas}=scene;
    this.screen.x=Math.max(.5,drawingBufferHeight/(canvas?.clientHeight||drawingBufferHeight));
    const pixel=2*Math.tan((camera.frustum.fovy??1)/2)/Math.max(1,canvas?.clientHeight||drawingBufferHeight);
    const view=camera.viewMatrix,eye=camera.positionWC,eyeHeight=camera.positionCartographic?.height??height;
    const length=Math.hypot(eye.x,eye.y,eye.z)||1;
    const ease=passed/FOCUS_MS;
    let far=0;
    if(this.ports.size*FLOATS>this.values.length){this.values=new Float32Array(FLOATS*this.ports.size*2);this.batch?.release();this.batch=null;}
    const v=this.values;
    for(const port of this.ports.values()){
      const p=port.position;
      if(!p)continue;
      port.there=still?Number(port.shown):toward(port.there,Number(port.shown),passed/PASSING_MS);
      if(!(port.there>.004))continue;
      const chosen=port.role!=='rest',ring=RING_PIXELS[port.role==='hover'?'hover':chosen?'selected':'rest'];
      port.focus=still?Number(chosen):toward(port.focus,Number(chosen),ease);
      port.ring=still?ring:toward(port.ring,ring,ease*7);
      const busy=clamp((port.presence?.here??0)/this.most,0,1);
      port.busy=still?busy:toward(port.busy,busy,passed/BUSY_MS);
      const dx=p.x-eye.x,dy=p.y-eye.y,dz=p.z-eye.z;
      const x=view[0]*dx+view[4]*dy+view[8]*dz,y=view[1]*dx+view[5]*dy+view[9]*dz,z=view[2]*dx+view[6]*dy+view[10]*dz;
      if(z>-50)continue;
      const d=Math.hypot(x,y,z),across=Math.hypot(p.x,p.y)||1,lift=p.z*1.0067395,n=Math.hypot(across,lift);
      const a=p.x/n,b=p.y/n,c=lift/n,oe=-p.y/across,on=p.x/across;
      const colour=this.tints[port.role]??this.tints.rest;
      if(!port.colour)port.colour=[colour.red,colour.green,colour.blue];
      else for(let i=0;i<3;i++)port.colour[i]=still||!passed?port.colour[i]+(still?[colour.red,colour.green,colour.blue][i]-port.colour[i]:0):
        toward(port.colour[i],[colour.red,colour.green,colour.blue][i],ease);
      const breath=(now-port.breathAt)/BREATH_MS,k=FLOATS*this.count++,size=lightSize(pixel*-z);
      v[k]=x;v[k+1]=y;v[k+2]=z;v[k+3]=pixel*-z;
      v[k+4]=view[0]*a+view[4]*b+view[8]*c;v[k+5]=view[1]*a+view[5]*b+view[9]*c;v[k+6]=view[2]*a+view[6]*b+view[10]*c;
      v[k+7]=beamMetres(height,port.busy)*(.2+.8*risen);
      v[k+8]=view[0]*oe+view[4]*on;v[k+9]=view[1]*oe+view[5]*on;v[k+10]=view[2]*oe+view[6]*on;
      v[k+11]=port.there*share*port.faint;
      v[k+12]=port.ring*(size+(1-size)*.6*port.focus);v[k+13]=!still&&breath>0&&breath<1?breath:0;v[k+14]=this.dark;v[k+15]=port.focus;
      v[k+16]=port.colour[0];v[k+17]=port.colour[1];v[k+18]=port.colour[2];
      v[k+19]=sky?.5+.5*clearShare(eyeHeight,Math.hypot(p.x,p.y,p.z)-length+eyeHeight,d,air.values?.haze,air.values?.view?.w??1):1;
      port.pickId??=frame.context.createPickId?.({primitive:port,id:`vertiport:${port.id}:light`})??null;
      this.shownPorts.push(port);
      far=Math.max(far,d);
    }
    C.Cartesian3.clone(eye,this.bounds.center);this.bounds.radius=far+3000;
    if(this.moving)scene.requestRender?.();
  }
  // Whether something here is still on its way: a breath, a ring that opens, a light that comes or goes.
  get moving(){
    if(!(this.share>.004)||this.still)return false;
    const now=performance.now();
    for(const port of this.ports.values()){
      if(now-port.breathAt<BREATH_MS||port.there!==Number(port.shown)||port.focus!==Number(port.role!=='rest'))return true;
    }
    return false;
  }
  upload(context){
    const batch=this.batch??=this.createBatch(context),length=this.count*FLOATS;
    if(this.view?.length!==length||this.view.buffer!==this.values.buffer)this.view=this.values.subarray(0,length);
    batch.instances.copyFromArrayView(this.view);
    for(let i=0;i<this.count;i++){
      const c=this.shownPorts[i].pickId?.color;
      batch.picks[4*i]=c?Math.round(c.red*255):0;batch.picks[4*i+1]=c?Math.round(c.green*255):0;
      batch.picks[4*i+2]=c?Math.round(c.blue*255):0;batch.picks[4*i+3]=c?Math.round(c.alpha*255):0;
    }
    batch.pickBuffer.copyFromArrayView(batch.picks.subarray(0,this.count*4));
    batch.command.instanceCount=this.count;
    this.commands.push(batch.command);
  }
  createBatch(context){
    const {C}=this,layer=this,room=this.values.length/FLOATS,corners=new Float32Array(CORNERS*3);
    for(let part=0;part<3;part++)corners.set([-1,-1,part,1,-1,part,1,1,part,-1,-1,part,1,1,part,-1,1,part],part*18);
    const mesh=C.Buffer.createVertexBuffer({context,typedArray:corners,usage:C.BufferUsage.STATIC_DRAW});
    const instances=C.Buffer.createVertexBuffer({context,sizeInBytes:this.values.byteLength,usage:C.BufferUsage.DYNAMIC_DRAW});
    const pickBuffer=C.Buffer.createVertexBuffer({context,sizeInBytes:4*room,usage:C.BufferUsage.DYNAMIC_DRAW});
    const array=new C.VertexArray({context,attributes:ATTRIBUTES.map((name,index)=>index===0
      ?{index,vertexBuffer:mesh,componentsPerAttribute:3,componentDatatype:C.ComponentDatatype.FLOAT,offsetInBytes:0,strideInBytes:12}
      :name==='pick'?{index,vertexBuffer:pickBuffer,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.UNSIGNED_BYTE,normalize:true,
        offsetInBytes:0,strideInBytes:4,instanceDivisor:1}
        :{index,vertexBuffer:instances,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT,
          offsetInBytes:16*(index-1),strideInBytes:4*FLOATS,instanceDivisor:1})});
    const program=C.ShaderProgram.fromCache({context,attributeLocations:Object.fromEntries(ATTRIBUTES.map((name,i)=>[name,i])),
      vertexShaderSource:new C.ShaderSource({sources:[PORT_VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[PORT_FRAGMENT]})});
    const command=new C.DrawCommand({owner:layer,vertexArray:array,shaderProgram:program,primitiveType:C.PrimitiveType.TRIANGLES,
      count:CORNERS,instanceCount:1,pass:C.Pass.TRANSLUCENT,boundingVolume:this.bounds,pickId:'v_pick',
      renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,blending:C.BlendingState.ALPHA_BLEND}),
      uniformMap:{u_screen:()=>layer.screen}});
    return {command,instances,pickBuffer,picks:new Uint8Array(4*room),
      release:()=>{array.destroy();for(const buffer of [mesh,instances,pickBuffer])if(!buffer.isDestroyed())buffer.destroy();program.destroy();}};
  }
  release(){
    if(this.closed)return;
    this.closed=true;this.commands.length=0;this.batch?.release();this.batch=null;
    for(const port of this.ports.values())port.pickId?.destroy?.();
    this.ports.clear();
  }
  destroy(){
    if(this.closed)return;
    this.scene.primitives.remove(this.primitive);this.release();
  }
}
