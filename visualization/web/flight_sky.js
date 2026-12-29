// Flight borrows the planetarium's decoded catalogue, without its Milky
// Way or orbital exposure. Each visible star is a single point. No cube
// map bake, time-dependent noise, secondary camera or pickable object.
import {loadStarCatalog} from './star_field.js';
import {EARTH_RADIUS_M} from './scene_look.js';

// What the lights of a city leave to be seen, and what is seen from above its air.
const FLIGHT_LIMIT=4.6,HIGH_LIMIT=5.9;
const smooth=(low,high,x)=>{const t=Math.max(0,Math.min(1,(x-low)/(high-low)));return t*t*(3-2*t);};
export function brightStars(stars,limit=FLIGHT_LIMIT){
  const selected=new Float32Array(stars.length);let length=0;
  for(let i=0;i+4<stars.length;i+=5){
    if(stars[i+3]>limit+1e-5)continue;
    selected.set(stars.subarray(i,i+5),length);length+=5;
  }
  return selected.slice(0,length);
}
// Out of the air of the city the stars reach down to the edge of the Earth, which lies the lower the higher one is, and no deck
// hides them.
export function starRim(height){
  const free=smooth(4000,14000,height),edge=-Math.sin(Math.acos(EARTH_RADIUS_M/(EARTH_RADIUS_M+Math.max(0,height))));
  return {free,from:.035+(edge+.01-.035)*free,to:.49+(edge+.15-.49)*free};
}
export function starExposure(p){
  if(p?.look?.style!=='realistic'||p.tones.daylight>.01||p.overcast>=.84)return 0;
  return (1-p.overcast)**2*(1-.45*p.cloud.coverage);
}
const VERTEX=`
in vec3 direction;
in vec2 style;
uniform float u_gain;
uniform float u_scale;
uniform vec3 u_rim;     // between which heights above the horizon a star comes out of the haze (sines), 1: above the city's air
out vec3 v_rgb;
out float v_light;
void main(){
    vec3 wc=czm_temeToPseudoFixed*direction;
    float el=dot(wc,normalize(czm_viewerPositionWC));
    vec4 clip=czm_projection*vec4(czm_viewRotation*wc,0.);
    float bright=clamp(exp2(-.585*(style.x-1.62)),.025,1.38);
    float sky=smoothstep(u_rim.x,u_rim.y,el);
    v_light=sky*u_gain*bright*mix(1.13*step(style.x,4.60001),1.75,u_rim.z);
    float warmth=smoothstep(-.15,1.45,style.y);
    v_rgb=mix(vec3(.68,.81,1.),vec3(1.,.79,.54),warmth);
    gl_PointSize=(4.12+2.86*bright)*u_scale;
    gl_Position=vec4(clip.xy,0.,clip.w);
}`;
const FRAGMENT=`
in vec3 v_rgb;
in float v_light;
void main(){
    vec2 d=gl_PointCoord*2.-1.;
    float radius=dot(d,d);
    float core=exp(-11.*radius),soft=exp(-3.5*radius);
    vec3 tint=mix(v_rgb,vec3(1.),.42*core);
    out_FragColor=vec4(tint,clamp(v_light*(core+.19*soft),0.,1.));
}`;

function starPoints(C,scene,catalogue,rim){
  const context=scene.context,stars=brightStars(catalogue.vertices,HIGH_LIMIT);
  const credit=new C.Credit(catalogue.credit);
  let array,program,buffer,scale=1;
  try{
    buffer=C.Buffer.createVertexBuffer({context,typedArray:stars,usage:C.BufferUsage.STATIC_DRAW});
    const attribute=(index,componentsPerAttribute,offsetInBytes)=>({index,componentsPerAttribute,offsetInBytes,
      strideInBytes:20,componentDatatype:C.ComponentDatatype.FLOAT,vertexBuffer:buffer});
    array=new C.VertexArray({context,attributes:[attribute(0,3,0),attribute(1,2,12)]});
    program=C.ShaderProgram.fromCache({context,attributeLocations:{direction:0,style:1},
      vertexShaderSource:new C.ShaderSource({sources:[VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[FRAGMENT]})});
    const field={
      show:true,count:stars.length/5,gain:0,
      update(frame){
        if(!this.show||!frame.passes?.render||frame.mode!==C.SceneMode.SCENE3D||!array)return;
        scale=Math.max(.82,Math.min(1.8,Math.sqrt(context.drawingBufferHeight/900)));
        frame.creditDisplay?.addCreditToNextFrame?.(credit);
        return command;
      },
      isDestroyed(){return !array;},
      destroy(){array?.destroy();program?.destroy();array=program=null;},
    };
    // They leave the opacity of the picture alone: it tells the air pass what stands before the sky.
    const renderState=C.RenderState.fromCache({depthTest:{enabled:false},depthMask:false,
      blending:{...C.BlendingState.ALPHA_BLEND,functionSourceAlpha:C.BlendFunction.ZERO,functionDestinationAlpha:C.BlendFunction.ONE}});
    const command=new C.DrawCommand({owner:field,vertexArray:array,shaderProgram:program,renderState,
      count:field.count,primitiveType:C.PrimitiveType.POINTS,pass:C.Pass.ENVIRONMENT,modelMatrix:C.Matrix4.IDENTITY,
      uniformMap:{u_gain:()=>field.gain,u_scale:()=>scale,u_rim:()=>rim}});
    return field;
  }catch(error){
    if(array)array.destroy();else buffer?.destroy();
    program?.destroy();throw error;
  }
}

// The engine already ships a small 256 x 128 lunar albedo image for
// Cesium.Moon. Use that same asset with the simulation light, not the OS
// wall clock. Until it arrives the sky shader draws a smooth lunar sphere.
export class FlightSky {
  constructor(C,scene,{
    loadStars=loadStarCatalog,
    loadMoon=()=>C.Resource.fetchImage({url:C.buildModuleUrl('Assets/Textures/moonSmall.jpg')}),
    createStars=cat=>starPoints(C,scene,cat,this.rim),
    createMoon=image=>new C.Texture({context:scene.context,source:image,flipY:false}),
  }={}){
    Object.assign(this,{C,scene,loadStars,loadMoon,createStars,createMoon});
    this.climate=new C.Cartesian4();this.rim={x:.035,y:.49,z:0};this.free=0;
    this.uniforms={u_climate:()=>this.climate,u_lunarMap:()=>this.texture??scene.context?.defaultTexture};
  }
  request(){
    const id=this.token={};
    // Independent fallbacks. A missing texture must not blank the stars
    // and a catalogue outage must not stall a frame or retry every tick.
    Promise.resolve().then(()=>this.loadStars()).then(cat=>{
      if(id!==this.token)return;
      this.field=this.createStars(cat);
      this.field.aerodtStars=true;   // not the engine's own sky, which the air pass hides
      this.scene.requestRender();
    }).catch(()=>{if(id===this.token)this.noStars=true;});
    Promise.resolve().then(()=>this.loadMoon()).then(image=>{
      try{
        if(id!==this.token||!image)return;
        this.texture=this.createMoon(image);this.scene.requestRender();
      }finally{image?.close?.();}
    }).catch(()=>{if(id===this.token)this.noMoon=true;});
  }
  apply(p,enabled,height=0,share=1){
    const rim=starRim(height);
    this.rim.x=rim.from;this.rim.y=rim.to;this.rim.z=rim.free;
    if(this.look!==p||this.free!==rim.free){
      this.look=p;this.free=rim.free;
      const state=this.climate,above=p.look?.style==='realistic'&&p.tones.daylight<=.01?1:0,own=starExposure(p);
      state.x=p.overcast*(1-rim.free);state.y=own+(above-own)*rim.free;
      state.z=p.precipitation.wind[0];state.w=p.precipitation.wind[1];
    }
    const gain=enabled?this.climate.y*share:0;
    if(!gain){this.restore();return;}
    if(!this.token)this.request();
    if(this.field){
      this.field.gain=gain;
      if(!this.installed){
        this.original=this.scene.skyBox;this.installed=true;
        this.scene.skyBox=this.field;
      }
    }
  }
  restore(){
    if(this.installed&&this.scene.skyBox===this.field)this.scene.skyBox=this.original;
    this.installed=false;this.original=null;
  }
  clear(){
    this.restore();
    this.token=this.look=null;this.noStars=this.noMoon=false;
    this.field?.destroy();this.texture?.destroy();
    this.field=this.texture=null;
  }
}
