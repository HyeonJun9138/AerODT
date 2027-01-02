import {CabinLight} from './cabin_light.js';
import {airframeShadowWeight} from './parallel_shader_compile.js';
import {handheld,HANDHELD} from './memory_class.js';

// The largest sun shadow map this page asks for, settled once for the visit.
const LEAN=handheld();
const SHADOW_LIMIT=LEAN?HANDHELD.shadowMap:2048;

// A display-only, sparse high cloud layer. This is not a weather observation.
// One screen pass, no ray marching or reflection probes. Shadows are bounded
// to the first 220 metres and restored when leaving the cockpit.
// Coordinates are earth-fixed, so clouds do not turn with the pilot's head.
export const CLOUD_SHADER = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float field(vec2 p){float n=0.0,a=.54;mat2 m=mat2(1.6,1.2,-1.2,1.6);
 for(int i=0;i<5;i++){n+=a*noise(p);p=m*p+vec2(13.7,9.2);a*=.48;}return n;}
void main(){
 vec4 base=texture(colorTexture,v_textureCoordinates);out_FragColor=base;
 // Opaque aircraft, signs and ground must never acquire a cloud overlay.
 float depth=czm_readDepth(depthTexture,v_textureCoordinates);
 if(depth<.9999999)return;
 vec4 eye=czm_inverseProjection*vec4(v_textureCoordinates*2.0-1.0,1.0,1.0);
 vec3 ray=normalize(czm_inverseViewRotation*(eye.xyz));
 vec3 origin=czm_viewerPositionWC;
 vec3 radii=vec3(6378137.0,6378137.0,6356752.314);
 vec3 scaled=origin/radii,scaledRay=ray/radii;
 vec3 up=normalize(scaled/radii);
 float altitude=(length(scaled)-1.0)*6378137.0,elevation=dot(ray,up);
 // A thin spherical shell gives a stable horizon, including at polar views.
 float cloudRadius=1.0+4200.0/6378137.0;
 float a=dot(scaledRay,scaledRay),b=dot(scaled,scaledRay),c=dot(scaled,scaled)-cloudRadius*cloudRadius;
 float t=(-b+sqrt(max(0.0,b*b-a*c)))/a;
 float visible=smoothstep(.015,.16,elevation)*(1.0-smoothstep(3000.0,4200.0,altitude));
 if(visible<.001||t<=0.0)return;
 vec3 p=normalize(origin+ray*t);
 // Seoul and other low-latitude flight regions avoid equirectangular seams.
 // Periodicity at the date line is provided by the 3D earth-fixed projection.
 vec2 uv=(p.xy+vec2(p.z*.37,p.z*.21))*1800.0;
 float density=smoothstep(.48,.73,field(uv*vec2(.65,1.5)));
 float veil=smoothstep(.60,.82,field(uv*vec2(.18,2.8)+23.0))*.16;
 float daylight=smoothstep(-.12,.15,dot(normalize(czm_sunDirectionWC),up));
 // Sun-off is an inspection daylight view; use the same convention as sky.
 float light=max(daylight,inspectionDay);
 vec3 lit=mix(vec3(.055,.075,.11),vec3(.91,.93,.94),light);
 lit-=vec3(.12,.115,.10)*density*light;
 out_FragColor=vec4(mix(base.rgb,lit,(density*.72+veil)*visible),base.a);
}`;

const SKY_KEYS=['perFragmentAtmosphere','saturationShift','brightnessShift','atmosphereMieAnisotropy'];
const SHADOW_KEYS=['enabled','size','maximumDistance','softShadows','darkness'];
export class CockpitEnvironment {
 constructor(C,scene){this.C=C;this.scene=scene;this.active=false;this.stage=null;this.cabin=new CabinLight(C);}
 // Only the verified Cesium/D3D path calls this. Reuse the scene's own
 // 4-cascade target. Checking completeness can block the first close view.
 // Never enable the light, change resolution or touch the current depth range.
 prepareExterior(){
  const {shadowMap:shadow,frameState:frame,context}=this.scene;
  if(LEAN||!this.scene.aerodtCovered||!frame?.camera||!frame.shadowState||
    !shadow||shadow.enabled||shadow.size!==SHADOW_LIMIT||shadow._passes?.length!==4||
    shadow._passes[0].framebuffer||!shadow._usesDepthTexture||
    context?._gl?.isContextLost?.())return;
  try{
   shadow.update({...frame,shadowState:{...frame.shadowState,nearPlane:1,farPlane:126}});
  }catch{
   // Optional warming. Normal shadow setup remains in charge on entry.
  }
 }
 // Only the followed or selected aircraft needs self-shadowing and a
 // silhouette on the pad. The wide map keeps its own light budget. Save
 // one original state across outside/pilot transitions and restore it on exit.
 updateShadows(active,economy,preset,exterior,focused){
  const shadow=this.scene.shadowMap;
  if(!shadow)return;
  const air=this.scene.aerodtAtmosphere;
  let strength=0,reach=126;
  if(!active&&preset!=='fleet'&&air?.active&&exterior?.ready&&exterior.show!==false){
   const eye=this.scene.camera?.positionWC,m=exterior.modelMatrix;
   if(eye&&m){
    const range=Math.hypot(eye.x-m[12],eye.y-m[13],eye.z-m[14]);
    // At the usual 25 m orbit the aircraft straddles two shadow cascades
    // with a 126 m reach. Keep the pad past the aircraft in the last one.
    if(focused)reach=Math.min(reach,Math.max(56,range+26));
    const direct=air.parameters?.light?.direct??0;
    const close=Math.min(1,Math.max(0,(108-range)/58));
    strength=direct*close*close*(3-2*close);
   }
  }
  // A sun shadow map draws every caster in reach a second time each frame. A handheld page, whose frame is
  // counted in draw commands (performance_profile.js HANDHELD_FRAME), does without it inside and outside.
  const visible=!LEAN&&strength>(this.shadowMode==='outside' ? .005 : .025);
  const mode=active&&!economy&&!LEAN?'pilot':visible?'outside':null;
  if(mode!==this.shadowMode){
   if(!mode){
    if(this.savedShadow)Object.assign(shadow,this.savedShadow);
    if(this.savedNormals){
     const {bias,smooth}=this.savedNormals;
     bias.normalShadingSmooth=smooth;
     this.savedNormals=null;
    }
    this.savedShadow=null;
   }else{
    this.savedShadow??=Object.fromEntries(SHADOW_KEYS.map(key=>[key,shadow[key]]));
    const inside=mode==='pilot';
    // Cesium 1.143 uses clamp(N.L / smoothness, 0, 1), then a
    // darkness floor. Near sunset or on curved metal the old transition
    // was just .019 in N.L. Use its existing uniform for solid models.
    // Leave terrain, depth offsets and disabled shader variants alone.
    const bias=shadow._primitiveBias;
    if(bias?.normalShading!==false&&bias?.normalShadingSmooth>0&&
       Object.getOwnPropertyDescriptor(bias,'normalShadingSmooth')?.writable){
     this.savedNormals??={bias,smooth:bias.normalShadingSmooth};
     bias.normalShadingSmooth=Math.max(this.savedNormals.smooth,inside ? .27 : .41);
    }
    // Four cascades share one texture twice this size on a side: 2048 asks the graphics card for 64 MB, 1024
    // (a handheld page, memory_class.js) for 16.
    Object.assign(shadow,{enabled:true,size:Math.min(inside?1024:2048,SHADOW_LIMIT),maximumDistance:inside?220:reach,softShadows:true});
   }
   this.shadowMode=mode;
  }
  if(mode==='outside'&&shadow.maximumDistance!==reach)shadow.maximumDistance=reach;
  // The deck still receives diffuse sky illumination when the sun is hidden.
  if(mode)shadow.darkness=mode==='pilot' ? .48 : 1-.32*strength*airframeShadowWeight(exterior);
 }
 // `model` is the aircraft the pilot is in: it gets its cabin light while the cockpit is open.
 update(active,{economy=false,preset,model=null,exterior=null,focused=false}={}){
  this.cabin.update(active&&model?model:null);
  active=Boolean(active&&this.scene.skyAtmosphere);
  // Once a busy cockpit sheds decorative passes, keep them off until exit.
  // Restoring shaders every time FPS recovers causes the next hitch itself.
  economy=active&&Boolean(preset==='balanced'||preset==='fleet'||economy||(this.active&&this.economy));
  // The atmosphere pass (atmosphere_pass.js) already draws the cloud this sky
  // would get here; two decks one over the other is not a thicker sky.
  this.updateShadows(active,economy,preset,exterior,focused);
  const ownSky=Boolean(this.scene.aerodtAtmosphere?.active);
  if(active===this.active&&economy===Boolean(this.economy)&&ownSky===Boolean(this.ownSky))return;
  const wasActive=this.active;this.economy=economy;this.ownSky=ownSky;
  const sky=this.scene.skyAtmosphere;this.active=active;
  if(active){
   if(!wasActive)this.saved=Object.fromEntries(SKY_KEYS.map(key=>[key,sky[key]]));
   // Changing the colour correction alone links a new full-sky shader on the entry frame.
   if(economy)Object.assign(sky,this.saved);
   else Object.assign(sky,{perFragmentAtmosphere:true,saturationShift:-.16,brightnessShift:-.025,atmosphereMieAnisotropy:.86});
   if(!economy&&!ownSky&&!this.stage&&this.C.PostProcessStage&&this.scene.postProcessStages){
    this.stage=this.scene.postProcessStages.add(new this.C.PostProcessStage({
     name:'aerodt_cockpit_high_clouds',fragmentShader:'uniform float inspectionDay;\n'+CLOUD_SHADER,
     uniforms:{inspectionDay:()=>this.scene.globe.enableLighting?0:1}}));
   }
   if(this.stage)this.stage.enabled=!economy&&!ownSky;
  }else{
   if(sky&&this.saved)Object.assign(sky,this.saved);
   if(this.stage)this.stage.enabled=false;this.saved=null;
  }
 }
 destroy(){this.update(false);if(this.stage)this.scene.postProcessStages.remove(this.stage);this.stage=null;}
}
