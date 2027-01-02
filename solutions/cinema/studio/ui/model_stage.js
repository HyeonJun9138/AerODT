// The stage a library model is shown on: one model on a turntable, lit by a look (stage_looks.js), drawn in HDR and
// refined while nothing moves. The same drawing makes the stills and the films, so what is saved is what was seen.
//
// How a picture is made: the scene is drawn into a float buffer (light occlusion and bloom added there), each new
// drawing is averaged into what was drawn before, and the average is shown through the tone curve. A drawing that
// moves is one sample; left alone, the view gathers more, each with the camera moved by a fraction of a pixel, the key
// light moved a little across its own width and, with depth of field on, the eye moved across the lens. That is
// where the smooth edges, the soft shadows and the blur come from. The floor's shadow is the one exception: it is
// gathered into the floor's own picture (ground_shadow.js), so turning the view does not start it again. Nothing here
// knows about the page around it.
import {LOOKS,DEFAULT_SETTINGS,direction,makeEnvironment,makeSky,addStageGround,alignFloorReflection,showRotorBlades,disposeScene} from './stage_looks.js';
import {AirframeMotion} from './airframe_motion.js';
import {BoardingWalk} from './boarding_walk.js';
import {rotationRate,rotorExposure} from './rotor_exposure.js';
import {FlightScenery} from './flight_scenery.js';
import {openAir} from './film_weather.js';
import {FLIGHT_GROUPS,renderJourney} from './flight_shots.js';
import {PngStrips} from '../../export/cinema_export.js';
import {ShotFraming} from './shot_framing.js';
import {studioSet} from './studio_sets.js';
import {SpaceSet} from './space_sets.js';
import {MotorEffect,motorLabels} from './motor_effect.js';
import {GroundShadow,GROUND_BUDGET} from './ground_shadow.js';

const DEG=Math.PI/180,TAU=Math.PI*2;
const TONE={aces:'ACESFilmicToneMapping',agx:'AgXToneMapping',neutral:'NeutralToneMapping'};
// How many samples a view left alone gathers, and how a still or a film frame names its quality.
export const LIVE_SAMPLES=48;
// Largest side drawn in one piece; a larger still is drawn as overlapping tiles.
const TILE=3840,TILE_OVERLAP=160,PHONE_TILE=1536;
const TURNTABLE_RAD_S=.42;
// Low-discrepancy points: the same sample number always moves the camera and the light the same way.
function halton(index,base){let fraction=1,result=0;while(index>0){fraction/=base;result+=fraction*(index%base);index=Math.floor(index/base);}return result;}
const ease=t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;

const QUAD_VERTEX='varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
const BLEND_FRAGMENT='uniform sampler2D tPrev;uniform sampler2D tNew;uniform float weight;varying vec2 vUv;void main(){gl_FragColor=mix(texture2D(tPrev,vUv),texture2D(tNew,vUv),weight);}';
const PRESENT_FRAGMENT='uniform sampler2D tDiffuse;varying vec2 vUv;void main(){gl_FragColor=texture2D(tDiffuse,vUv);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}';
const BACKDROP_VERTEX='varying vec3 vDir;void main(){vDir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
const BACKDROP_FRAGMENT='uniform vec3 top;uniform vec3 mid;uniform vec3 low;varying vec3 vDir;void main(){float h=normalize(vDir).y;vec3 c=h>=0.0?mix(mid,top,pow(h,.55)):mix(mid,low,pow(-h,.45));gl_FragColor=vec4(c,1.0);}';
const GRID_VERTEX='varying vec2 vPlane;void main(){vec4 world=modelMatrix*vec4(position,1.0);vPlane=world.xz;gl_Position=projectionMatrix*viewMatrix*world;}';
const GRID_FRAGMENT=`uniform float cell;uniform float radius;uniform vec3 color;varying vec2 vPlane;
float lines(float size){vec2 c=vPlane/size;vec2 g=abs(fract(c-.5)-.5)/fwidth(c);return 1.0-min(min(g.x,g.y),1.0);}
void main(){float a=max(lines(cell)*.32,lines(cell*5.0)*.7);float fade=1.0-smoothstep(radius*.2,radius*.9,length(vPlane));gl_FragColor=vec4(color,a*fade);}`;
// The floor's mirror: the model's reflection laid over the floor, fading out away from the middle.
const MIRROR={name:'LibraryFloorMirror',
  uniforms:{color:{value:null},tDiffuse:{value:null},textureMatrix:{value:null},strength:{value:.4}},
  vertexShader:'uniform mat4 textureMatrix;varying vec4 vUv;varying vec2 vLocal;void main(){vUv=textureMatrix*vec4(position,1.0);vLocal=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
  fragmentShader:'uniform sampler2D tDiffuse;uniform float strength;varying vec4 vUv;varying vec2 vLocal;void main(){vec4 base=texture2DProj(tDiffuse,vUv);float fade=1.0-smoothstep(.3,1.0,length(vLocal));gl_FragColor=vec4(base.rgb,base.a*strength*fade);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}'};

function radialAlpha(THREE,document){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
  const context=canvas.getContext('2d'),gradient=context.createRadialGradient(128,128,0,128,128,128);
  gradient.addColorStop(0,'#fff');gradient.addColorStop(.42,'#fff');gradient.addColorStop(1,'#000');
  context.fillStyle=gradient;context.fillRect(0,0,256,256);
  return new THREE.CanvasTexture(canvas);
}
function disposeModel(root){
  root?.traverse?.(node=>{
    node.geometry?.dispose?.();
    for(const material of [].concat(node.material??[])){
      for(const value of Object.values(material??{}))if(value?.isTexture)value.dispose();
      material?.dispose?.();
    }
  });
}

// What the stage asks of the graphics card besides the picture itself. A desktop's are sized for the picture; a
// handheld page's (a phone or tablet browser closes a page that keeps a desktop's: visualization/memory_class.js,
// 2026-12-16 this page alone held 2.6 GB at a phone's size) for what such a page can keep. `ratio` is the most device
// pixels a point is drawn with, `samples` the buffer's own edge smoothing while the view moves (a view left alone gets
// its smooth edges from the samples it gathers either way), `shadow` the key light's shadow map, `mirror` the floor
// reflection's side and smoothing, `environments` how many looks' lighting is kept once made, `texture` the longest
// side a model's own picture is given to the card at (the engine makes a larger one smaller as it hands it over).
// The floor shadow's own picture has its budget beside it (ground_shadow.js GROUND_BUDGET).
export const STAGE_BUDGET=Object.freeze({
  desktop:Object.freeze({ratio:2,samples:4,shadow:4096,mirror:2048,mirrorSamples:4,environments:Infinity,texture:Infinity}),
  handheld:Object.freeze({ratio:1.5,samples:0,shadow:1024,mirror:1024,mirrorSamples:0,environments:1,texture:1024}),
});

// A program that does not come (a driver that never says so) keeps the picture waiting no longer than this.
const HOLD_MS=6000;

export class ModelStage{
  constructor({parts,host,window=globalThis,document=host.ownerDocument,onSamples=()=>{},handheld=false}){
    Object.assign(this,{parts,host,window,document,onSamples});
    const budget=this.budget=handheld?STAGE_BUDGET.handheld:STAGE_BUDGET.desktop;
    const {THREE,OrbitControls,EffectComposer,RenderPass,GTAOPass,UnrealBloomPass,FullScreenQuad,Reflector,GLTFLoader,DRACOLoader}=parts;
    this.settings={...DEFAULT_SETTINGS};this.theme='dark';
    this.width=this.height=2;this.inset={left:0,right:0,top:0,bottom:0};this.samples=0;this.dirty=true;this.busy=false;this.active=false;
    this.radius=1;this.modelSize=new THREE.Vector3(1,1,1);this.forward='+Z';this.ticket=0;
    this.model=null;this.mixer=null;this.action=null;this.playing=false;this.spin=[];this.spinAngle=0;this.environments=new Map();
    this.rig=null;this.pose={tilt:0,door:0,boarded:0};this.seatView=null;
    // The landing gear and control surfaces (airframe_motion.js), the people walking aboard (boarding_walk.js), and
    // the figures those people are drawn with (set by the page from the library's index).
    this.extra=null;this.walk=null;this.people=[];

    const renderer=this.renderer=new THREE.WebGLRenderer({antialias:false,alpha:true,powerPreference:'high-performance'});
    renderer.setPixelRatio(1);renderer.outputColorSpace=THREE.SRGBColorSpace;
    if(Number.isFinite(budget.texture)&&renderer.capabilities)renderer.capabilities.maxTextureSize=Math.min(renderer.capabilities.maxTextureSize,budget.texture);
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x000000,0);
    this.canvas=renderer.domElement;this.canvas.className='mg-canvas';this.canvas.tabIndex=0;
    this.canvas.setAttribute('role','img');this.canvas.setAttribute('aria-label','3D 모델');
    host.append(this.canvas);

    const scene=this.scene=new THREE.Scene();
    this.motorEffect=new MotorEffect(THREE,scene);
    const camera=this.camera=new THREE.PerspectiveCamera(this.settings.fov,1,.05,500);
    camera.position.set(4,2,6);
    this.turntable=new THREE.Group();scene.add(this.turntable);
    this.scenery=new FlightScenery(THREE,document,scene,()=>{this.dirty=true;},handheld,(object,shown=false)=>shown?this.hold():this.warm(object));
    this.keyLight=new THREE.DirectionalLight('#ffffff',2);this.keyLight.castShadow=true;
    this.keyLight.shadow.mapSize.set(budget.shadow,budget.shadow);this.keyLight.shadow.bias=-.0002;
    this.lightHome=new THREE.Vector3(1,1,1);
    scene.add(this.keyLight,this.keyLight.target);
    this.rims=[new THREE.DirectionalLight(),new THREE.DirectionalLight()];
    scene.add(...this.rims);

    const colour=value=>new THREE.Color(value);
    this.backdrop=new THREE.Mesh(new THREE.SphereGeometry(1,48,24),new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,
      uniforms:{top:{value:colour('#222')},mid:{value:colour('#111')},low:{value:colour('#000')}},vertexShader:BACKDROP_VERTEX,fragmentShader:BACKDROP_FRAGMENT}));
    this.backdrop.renderOrder=-10;scene.add(this.backdrop);
    const disc=()=>{const mesh=new THREE.Mesh(new THREE.CircleGeometry(1,96));mesh.rotation.x=-Math.PI/2;return mesh;};
    // The floor is the ground's own colour, not a lit surface: it runs into the backdrop without a seam, and the
    // shadow and the reflection laid over it are what say it is a floor.
    this.floor=disc();this.floor.material=new THREE.MeshBasicMaterial({color:'#222',transparent:true,depthWrite:false,alphaMap:radialAlpha(THREE,document)});
    this.ground=new GroundShadow(THREE,renderer,scene,this.keyLight,handheld?GROUND_BUDGET.handheld:GROUND_BUDGET.desktop);
    this.catcher=this.ground.mesh;
    this.grid=disc();this.grid.material=new THREE.ShaderMaterial({transparent:true,depthWrite:false,
      uniforms:{cell:{value:1},radius:{value:1},color:{value:colour('#9fb3bf')}},vertexShader:GRID_VERTEX,fragmentShader:GRID_FRAGMENT});
    this.mirror=new Reflector(new THREE.CircleGeometry(1,64),{textureWidth:budget.mirror,textureHeight:budget.mirror,clipBias:.0005,shader:MIRROR,multisample:budget.mirrorSamples});
    alignFloorReflection(this.mirror);
    this.mirror.rotation.x=-Math.PI/2;this.mirror.material.transparent=true;this.mirror.material.depthWrite=false;
    addStageGround(scene,this.floor,this.catcher,this.grid,this.mirror);
    this.sky=null;this.stars=this.makeStars();scene.add(this.stars);

    this.pmrem=new THREE.PMREMGenerator(renderer);
    const target=new THREE.WebGLRenderTarget(2,2,{type:THREE.HalfFloatType,samples:budget.samples});
    this.composer=new EffectComposer(renderer,target);this.composer.renderToScreen=false;
    this.gtao=new GTAOPass(scene,camera,2,2);
    // Only what is brighter than lit white paint glows: lamps, the sun's glint, lit signs.
    this.bloom=new UnrealBloomPass(new THREE.Vector2(2,2),.2,.5,2.4);
    this.composer.addPass(new RenderPass(scene,camera));this.composer.addPass(this.gtao);this.composer.addPass(this.bloom);
    const store=()=>new THREE.WebGLRenderTarget(2,2,{type:THREE.HalfFloatType,depthBuffer:false});
    this.gathered=store();this.gathering=store();
    const flat={blending:THREE.NoBlending,depthTest:false,depthWrite:false,vertexShader:QUAD_VERTEX};
    this.blend=new FullScreenQuad(new THREE.ShaderMaterial({...flat,toneMapped:false,fragmentShader:BLEND_FRAGMENT,
      uniforms:{tPrev:{value:null},tNew:{value:null},weight:{value:1}}}));
    this.show=new FullScreenQuad(new THREE.ShaderMaterial({...flat,fragmentShader:PRESENT_FRAGMENT,uniforms:{tDiffuse:{value:null}}}));

    const draco=this.draco=new DRACOLoader();draco.setDecoderPath(parts.dracoPath);
    this.loader=new GLTFLoader();this.loader.setDRACOLoader(draco);
    this.scenery.loader=this.loader;

    const controls=this.controls=new OrbitControls(camera,this.canvas);
    controls.enableDamping=true;controls.dampingFactor=.09;controls.zoomToCursor=true;controls.rotateSpeed=.85;
    this.framing=new ShotFraming();
    this.guidesEnabled=true;
    this.onPointerDown=event=>{
      if(!this.model||this.seatView||this.busy||!controls.enabled)return;
      const touch=event.pointerType==='touch',modifier=event.ctrlKey||event.metaKey||event.shiftKey;
      const pan=touch?this.panMode||!event.isPrimary:
        (event.button===0||event.button===2)&&Boolean(event.button===2||this.panMode)!==Boolean(modifier);
      if(!pan||this.framing.origin)return;
      this.framing.begin(this.liveWindow(),this.height,touch);
      // Pan without inertia, so lifting a finger leaves the guide exactly
      // where it was. Orbit damping is restored on release.
      controls.enableDamping=false;
    };
    this.canvas.addEventListener('pointerdown',this.onPointerDown,true);
    controls.addEventListener('change',()=>{
      this.viewMoved();
      if(this.framing.origin&&!this.busy){
        const lock=this.framing.align(camera,this.centre(),this.canvas.clientHeight,this.guidesEnabled);
        this.onGuide?.(lock);
      }
    });
    controls.addEventListener('end',()=>this.endPan());
    // Which fitted view the eye still stands at (refit); the operator's own hand on the view ends it.
    this.fitted=null;controls.addEventListener('start',()=>{this.fitted=null;this.move=null;});
    this.raycaster=new THREE.Raycaster();this.move=null;
    this.onDouble=event=>this.focusAt(event);
    this.canvas.addEventListener('dblclick',this.onDouble);
    this.clock=0;this.tick=time=>this.step(time);this.frame=null;
    this.applyLook();
  }
  // The picture must be drawn again. Anything but the eye moving may have changed what throws a shadow or the light,
  // so the floor's shadow is gathered again as well; the eye's own moves say viewMoved() instead.
  get dirty(){return this.redraw;}
  set dirty(value){this.redraw=Boolean(value);if(value)this.ground?.stale();}
  viewMoved(){this.redraw=true;}
  makeStars(){
    const {THREE}=this.parts,count=1800,positions=new Float32Array(count*3),colours=new Float32Array(count*3);
    // A fixed scatter: the same sky every time, so a still can be made again.
    let seed=20261125;const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
    for(let i=0;i<count;i++){
      const z=random()*2-1,angle=random()*TAU,ring=Math.sqrt(1-z*z),shine=.35+Math.pow(random(),3)*1.9,warm=random();
      positions.set([ring*Math.cos(angle),z,ring*Math.sin(angle)],i*3);
      colours.set([shine*(.86+.14*warm),shine*.92,shine*(1-.12*warm)],i*3);
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));geometry.setAttribute('color',new THREE.BufferAttribute(colours,3));
    const stars=new THREE.Points(geometry,new THREE.PointsMaterial({size:1.7,sizeAttenuation:false,vertexColors:true,depthWrite:false}));
    stars.renderOrder=-9;stars.frustumCulled=false;
    return stars;
  }

  // ---- what the operator sets ----
  set(changes){
    const before=this.settings;this.settings={...before,...changes};
    const changed=key=>key in changes&&changes[key]!==before[key];
    if(changed('fault')||changed('motor')){
      this.motorEffect.select(this.spin,this.settings,this.spinAngle);this.turnRotors(this.spinAngle);
    }
    if(changed('background')||changed('landscape'))this.extra?.updateWeather?.(0,this.settings);
    const weather=['time','weather','amount','coverage','neon'].some(changed);
    if(['look','background','landscape','time','weather','neon'].some(changed))this.applyLook(weather&&!this.busy);
    else if(weather&&this.scenery.visible)this.scenery.show(this.settings.landscape,this.settings,!this.busy);
    else{
      if(['environment','key','azimuth','exposure','shadow','bloom','reflection','grid','tone','occlusion'].some(changed))this.applyLight();
      if(changed('fov')){this.camera.fov=this.settings.fov;this.camera.updateProjectionMatrix();}
    }
    // Leave a hand-framed shot alone. Only the default city view should
    // make room for the skyline above the aircraft.
    if((changed('landscape')||changed('look'))&&this.fitted==='home'&&this.model&&!this.seatView&&!this.busy)this.fit('home');
    this.dirty=true;
  }
  setTheme(theme){if(this.theme===theme)return;this.theme=theme;this.applyLook();this.dirty=true;}
  // The part of the view the open panels leave free, in CSS pixels: the model is framed into it. Above and below are
  // the phone's (a sheet along the foot, the scene's tools over the head). Says whether it changed.
  setInset(left,right,top=0,bottom=0){
    const inset=this.inset;
    if(inset.left===left&&inset.right===right&&inset.top===top&&inset.bottom===bottom)return false;
    this.inset={left,right,top,bottom};this.viewMoved();
    return true;
  }
  // A fitted view the operator has not moved since is fitted again into the room now free (a phone's sheet changing).
  refit(){if(this.fitted&&this.model&&!this.seatView&&!this.busy)this.fit(this.fitted,{animate:true});}
  get look(){return LOOKS[this.settings.look]??LOOKS.studio;}
  environment(id){
    if(LOOKS[id].skySet)id='earth_day';
    const open=openAir({...this.settings,look:id}),key=open??id;
    let target=this.environments.get(key);
    if(!target){
      // Where only so many looks' lighting is kept, the ones before give way to the one asked for.
      if(this.environments.size>=this.budget.environments){for(const old of this.environments.values())old.dispose();this.environments.clear();}
      const look=open?{...LOOKS[id],env:open}:LOOKS[id],scene=makeEnvironment(this.parts,look,direction(look.key.azimuth,look.key.elevation));
      target=this.pmrem.fromScene(scene,look.env==='room'?.04:.02,.1,120);
      disposeScene(scene);this.environments.set(key,target);
    }
    return target.texture;
  }
  applyLook(animate=false){
    const {THREE}=this.parts,{look,settings,scene}=this,scenic=settings.background==='look';
    scene.environment=this.environment(settings.look);
    const tones=look.backdrop&&(Array.isArray(look.backdrop)?look.backdrop:look.backdrop[this.theme]??look.backdrop.dark);
    if(tones){const uniforms=this.backdrop.material.uniforms;uniforms.top.value.set(tones[0]);uniforms.mid.value.set(tones[1]);uniforms.low.value.set(tones[2]);}
    if(this.sky){scene.remove(this.sky);this.sky.material.dispose();this.sky.geometry.dispose();this.sky=null;}
    if(look.env==='sky'){this.sky=makeSky(this.parts,look,[0,1,0]);this.sky.renderOrder=-10;scene.add(this.sky);}
    if(look.floor){
      const tone=look.floor.color??look.floor[this.theme]??look.floor.dark;
      this.floor.material.color.set(tone);
    }
    this.backdrop.visible=scenic&&Boolean(tones);
    if(this.sky)this.sky.visible=scenic;
    this.stars.visible=scenic&&Boolean(look.space);
    if(look.skySet&&settings.landscape==='studio'){
      if(!this.space){this.space=new SpaceSet(this);this.hold();}
      if(scenic)this.space.select(look.skySet.mode);
      this.space.show();
    }else if(this.space){
      this.space.dispose();this.space=null;
    }
    const set=scenic&&settings.landscape==='studio'?look.set:null;
    if(this.setPiece?.id!==set){
      this.setPiece?.dispose();this.setPiece=null;
      if(set){
        this.setPiece=studioSet(THREE,this.document,set,this.budget===STAGE_BUDGET.handheld);
        scene.add(this.setPiece.root);
        this.hold();
      }
    }
    this.floor.visible=scenic&&Boolean(look.floor)&&!this.setPiece;
    // A plain white ground is far brighter than white paper so that any tone curve still gives pure white.
    const clear={white:[40,40,40,1],clear:[0,0,0,0]}[settings.background]??[0,0,0,1];
    this.renderer.setClearColor(new THREE.Color(clear[0],clear[1],clear[2]),clear[3]);
    this.host.dataset.ground=settings.background;
    this.scenery.show(scenic?settings.landscape:null,settings,animate);
    if(this.scenery.visible){
      this.backdrop.visible=this.stars.visible=this.floor.visible=false;
      if(this.sky)this.sky.visible=false;
    }
    if(!this.seatView)this.controls.maxPolarAngle=Math.PI;
    this.applyLight();this.applyScale();this.rest();
  }
  applyLight(){
    const {THREE}=this.parts,{look,settings,scene}=this,plain=settings.background==='white'||settings.background==='clear';
    // Light is placed from the model's nose, so every model is lit from the same side of its own first view.
    const turn=(this.facing+settings.azimuth)*DEG;
    const rim=look.rim??{hangar:['#e5f4ff','#ffdeb3',.65],hangar_night:['#3c92ff','#ffa359',1.55],
      neon:['#00efff','#ff2293',1.95],tunnel:['#60faff','#bb6eff',2.5]}[settings.look];
    // A look without them leaves them dark, not away: every surface's program is written for a number of lights, and
    // another number at each change of the place had them all built anew (two to three seconds without a picture).
    this.rims.forEach((light,i)=>{
      if(!rim){light.intensity=0;return;}
      light.color.set(rim[i]);light.intensity=rim[2]*settings.key;
      light.position.set(...direction(this.facing+settings.azimuth+(i?139:-64),i?15:27));
    });
    scene.environmentIntensity=settings.environment;scene.environmentRotation.set(0,turn,0);
    this.keyLight.color.set(look.key.color);this.keyLight.intensity=look.key.intensity*settings.key;
    this.sun=new THREE.Vector3(...direction(look.key.azimuth+this.facing+settings.azimuth,look.key.elevation));
    if(this.sky)this.sky.material.uniforms.sunPosition.value.copy(this.sun);
    this.renderer.toneMapping=THREE[TONE[settings.tone]??TONE.aces];
    this.renderer.toneMappingExposure=Math.pow(2,settings.exposure);
    this.ground.setOpacity(settings.shadow*.85);
    const floor=!look.space&&!this.scenery.visible&&settings.background!=='clear';
    this.catcher.visible=floor&&settings.shadow>0;this.keyLight.castShadow=settings.shadow>0;
    this.mirror.visible=floor&&settings.reflection;
    this.mirror.material.uniforms.strength.value=look.floor?Math.max(.12,.62-look.floor.roughness*.5):.35;
    this.grid.visible=settings.grid&&floor;
    this.grid.material.uniforms.color.value.set(this.theme==='light'&&settings.look==='studio'&&settings.background==='look'||settings.background==='white'?'#3f505d':'#c0d7df');
    // A satellite has no contact surface. A ground occlusion pass can black
    // out a whole flat-shaded panel when its normal is absent from the GLB.
    this.gtao.enabled=settings.occlusion&&!look.space&&settings.background!=='clear'&&!this.scenery.visible;
    // Bloom writes over the picture's transparency, and a white ground would bloom whole: neither gets it.
    this.bloom.enabled=settings.bloom>0&&!plain;this.bloom.strength=settings.bloom*.85;
    this.placeLight();
  }
  // Everything that follows the model's size: the eye's range, the grounds, the light's reach.
  applyScale(){
    // Indoors the floor is a pool round the model; outdoors it runs to the horizon.
    const R=this.radius,{camera,keyLight}=this,ground=R*(this.look.env==='sky'?42:7);
    this.setPiece?.fit(R,this.facing);
    // A weather change re-applies the look while the eye may be inside the cockpit.
    camera.near=R*(this.seatView ? .004 : .02);camera.far=this.scenery.visible?Math.max(R*100,60000):R*70;camera.updateProjectionMatrix();
    this.controls.minDistance=this.seatView?0:R*.2;this.controls.maxDistance=this.scenery.visible?Math.max(1200,R*14):R*14;
    this.backdrop.scale.setScalar(R*44);this.stars.scale.setScalar(R*40);this.sky?.scale.setScalar(R*60);
    for(const [mesh,lift,scale] of [[this.floor,0,ground],[this.grid,.0012,ground],[this.mirror,.0018,R*3.85]]){
      mesh.scale.setScalar(scale);mesh.position.y=R*lift;
    }
    // The floor's shadow lies at R x 0.0006 over the floor (ground_shadow.js) and no farther out than the floor.
    this.ground.setReach(ground);
    // Grid cells are a round length near a quarter of the model: 0.1 m under a drone, 1 m under an air taxi, 10 m under an airliner.
    this.cell=Math.pow(10,Math.round(Math.log10(Math.max(R*2,.001)/4)));
    this.grid.material.uniforms.cell.value=this.cell;this.grid.material.uniforms.radius.value=R*7;
    const shadow=keyLight.shadow,reach=R*1.25;
    Object.assign(shadow.camera,{left:-reach,right:reach,top:reach,bottom:-reach,near:R*.2,far:R*9});
    shadow.camera.updateProjectionMatrix();shadow.normalBias=R*.004;
    this.gtao.updateGtaoMaterial({radius:R*.14,distanceExponent:1,thickness:1,scale:1.05,samples:16,distanceFallOff:1,screenSpaceRadius:false});
    this.placeLight();
  }
  placeLight(){
    if(!this.sun)return;
    const centre=this.centre();
    this.keyLight.target.position.copy(centre);this.keyLight.target.updateMatrixWorld();
    this.lightHome.copy(this.sun).multiplyScalar(this.radius*4.5).add(centre);this.keyLight.position.copy(this.lightHome);
  }
  get facing(){return {'+Z':0,'+X':90,'-Z':180,'-X':-90}[this.forward]??0;}
  centre(){return new this.parts.THREE.Vector3(0,this.look.space?0:this.modelSize.y/2,0);}

  // ---- the model ----
  async load(entry,variant,onProgress=()=>{}){
    const ticket=++this.ticket;
    const gltf=await this.loader.loadAsync(variant.uri,event=>{if(ticket===this.ticket&&event.total)onProgress(event.loaded/event.total);});
    if(ticket!==this.ticket){disposeModel(gltf.scene);return null;}
    // The model before stays on the picture, and its programs with the card, until the new one can be drawn.
    const before=this.model,facts=this.place(gltf,entry);
    if(before)this.leaving=[...this.leaving??[],before];
    await this.hold();
    return ticket===this.ticket?facts:null;
  }
  // The programs of `object` (all that stands in the scene, without one) are built beside the page, not in the middle
  // of a picture: until they are there the picture before stays. The programs are those of the stage's own buffer.
  async build(object=this.scene){
    const {renderer,scene,camera}=this;
    if(!renderer.compileAsync||this.disposed)return;
    const target=renderer.getRenderTarget();
    let ready;
    renderer.setRenderTarget(this.composer.renderTarget1);
    try{ready=Promise.all([renderer.compileAsync(object,camera,scene),this.buildGlow()]);}finally{renderer.setRenderTarget(target);}
    let timer;
    try{await Promise.race([ready,new Promise(resolve=>{timer=this.window.setTimeout(resolve,HOLD_MS);})]);}
    finally{this.window.clearTimeout(timer);}
  }
  // The glow has seven programs of its own, drawn without the scene's lights and air. Most places have it, the first
  // one opened (the studio) may not.
  buildGlow(){
    if(this.glowBuilt)return null;
    this.glowBuilt=true;
    const {THREE}=this.parts,{bloom}=this,shape=new THREE.PlaneGeometry(),set=new THREE.Group();
    for(const material of [bloom.materialHighPassFilter,...bloom.separableBlurMaterials??[],bloom.compositeMaterial,bloom.blendMaterial])
      if(material)set.add(new THREE.Mesh(shape,material));
    return this.renderer.compileAsync(set,this.camera).finally(()=>shape.dispose());
  }
  hold(){
    const ticket=this.holding={};
    return this.build().catch(()=>{}).then(()=>{
      if(this.holding!==ticket)return;
      this.release();this.dirty=true;
    });
  }
  // Nothing is waited for any more, and the model before goes.
  release(){
    this.holding=null;
    for(const model of this.leaving??[])disposeModel(model);
    this.leaving=null;
  }
  // What a place is made of reaches the card part by part while the place is on its way, not all in its first picture.
  async warm(object){
    if(!object||this.disposed||!this.renderer.initTexture)return;
    const maps=new Set();
    object.traverse(node=>{for(const material of [].concat(node.material??[]))for(const value of [...Object.values(material),...Object.values(material.uniforms??{}).map(item=>item?.value)])if(value?.isTexture&&value.image)maps.add(value);});
    for(const map of maps)this.renderer.initTexture(map);
    await this.build(object).catch(()=>{});
  }
  clear({keep=false}={}){
    this.motorEffect.dispose();
    if(!this.model)return;
    for(const rotor of this.spin)rotor.exposure?.dispose();
    this.mixer?.stopAllAction();this.mixer=null;this.action=null;this.playing=false;this.spin=[];this.rig=null;
    this.walk?.dispose();this.walk=null;this.extra?.powder?.dispose();this.extra=null;
    if(this.seatView){this.seatView=null;this.controls.enableZoom=true;this.controls.rotateSpeed=.85;this.camera.fov=this.settings.fov;}
    this.turntable.remove(this.model);if(!keep)disposeModel(this.model);this.model=null;
  }
  place(gltf,entry){
    const {THREE}=this.parts;
    this.clear({keep:true});
    const holder=this.model=new THREE.Group(),root=gltf.scene;holder.add(root);
    this.ground.reset();
    this.turntable.rotation.y=0;this.turntable.add(holder);holder.updateMatrixWorld(true);
    const box=new THREE.Box3().setFromObject(holder,true),size=box.getSize(new THREE.Vector3());
    const longest=Math.max(size.x,size.y,size.z)||1;
    // Models authored in metres stay as they are; the others are brought to the size their record gives.
    const scale=entry.metres?1:entry.extent_m?entry.extent_m/longest:longest>400||longest<.02?10/longest:1;
    const middle=box.getCenter(new THREE.Vector3());
    holder.scale.setScalar(scale);
    const lift=this.look.space?-middle.y:-box.min.y;
    holder.position.set(-middle.x*scale,lift*scale,-middle.z*scale);
    this.modelSize.copy(size).multiplyScalar(scale);this.radius=Math.max(this.modelSize.length()/2,.01);
    this.lifted=Boolean(this.look.space);this.forward=entry.forward??'+Z';this.group=entry.group;
    const anisotropy=this.renderer.capabilities.getMaxAnisotropy();
    let triangles=0;
    root.traverse(node=>{
      if(!node.isMesh)return;
      const materials=[].concat(node.material??[]);
      // Glass lets the light through: a canopy does not shade the seats under it.
      const glass=materials.length>0&&materials.every(material=>(material.transparent&&material.opacity<.6)||material.transmission>0);
      node.castShadow=!glass;node.receiveShadow=true;
      if(node.isSkinnedMesh)node.frustumCulled=false;
      const index=node.geometry?.index,positions=node.geometry?.attributes?.position;
      triangles+=Math.floor((index?index.count:positions?.count??0)/3);
      for(const material of materials)for(const value of Object.values(material))if(value?.isTexture&&value.anisotropy<anisotropy){value.anisotropy=anisotropy;value.needsUpdate=true;}
    });
    const solidBlades=new Map();
    for(const part of entry.spin?.nodes??[]){
      const node=root.getObjectByName(part.node);
      if(node)this.spin.push({node,turn:part.turn??1,axis:part.axis??entry.spin.axis??'y',home:node.quaternion.clone(),blur:part.blur});
      if(part.blur)showRotorBlades(root,part.blur,solidBlades);
    }
    for(const rotor of this.spin)rotor.exposure=rotorExposure(THREE,root,rotor);
    this.spinAngle=0;this.spinSpeed=0;
    this.motorEffect.select(this.spin,this.settings,0);
    this.rig=this.buildRig(root,entry.motion);
    this.extra=new AirframeMotion(root,entry.motion??{},scale,
      FLIGHT_GROUPS.has(entry.group)||entry.category==='aircraft/military',
      {THREE,asset:entry.id,compact:this.budget===STAGE_BUDGET.handheld});
    // The page hears the wheels come down (model_gallery_studio.js sets onTouchdown).
    this.extra.onTouchdown=sink=>this.onTouchdown?.(sink);
    this.walk=this.buildWalk(holder,entry,scale,box.min.y);
    this.pose={tilt:this.settings.tilt,door:this.settings.door?1:0,boarded:this.settings.boarded?1:0};this.applyRig();
    this.clips=gltf.animations??[];
    if(this.clips.length)this.mixer=new THREE.AnimationMixer(root);
    this.applyLight();this.applyScale();this.fit();this.dirty=true;
    return {size:[this.modelSize.x,this.modelSize.y,this.modelSize.z].sort((a,b)=>b-a),triangles,
      clips:this.clips.map(clip=>clip.name),rotors:this.spin.length,scale,
      motors:motorLabels(this.spin,this.turntable,this.facing),
      motion:{...this.extra.facts,walk:Boolean(this.walk),tilt:this.rig.tilt.length>0,doors:this.rig.doors.length>0,occupants:this.rig.occupants.length,
        views:this.rig.views.map(({id,label})=>({id,label})),rpm:this.rig.rpm}};
  }
  // The model stands on the ground in every look but orbit, where it hangs about its own middle.
  rest(){
    if(!this.model||this.lifted===Boolean(this.look.space))return;
    const shift=(this.look.space?-1:1)*this.modelSize.y/2;
    this.model.position.y+=shift;this.lifted=Boolean(this.look.space);
    this.controls.target.y+=shift;this.camera.position.y+=shift;this.placeLight();this.dirty=true;
  }
  setClip(name,playing=this.playing){
    if(!this.mixer)return;
    this.mixer.stopAllAction();this.action=null;
    const clip=this.clips.find(item=>item.name===name);
    if(clip){this.action=this.mixer.clipAction(clip);this.action.play();this.mixer.update(0);}
    this.playing=Boolean(clip)&&playing;this.dirty=true;
  }
  setPlaying(playing){this.playing=Boolean(this.action)&&playing;this.dirty=true;}
  turnRotors(angle){
    const {THREE}=this.parts,axes={x:new THREE.Vector3(1,0,0),y:new THREE.Vector3(0,1,0),z:new THREE.Vector3(0,0,1)};
    const rotation=new THREE.Quaternion();
    for(const part of this.spin){
      const stopped=this.motorEffect.part===part;
      part.node.quaternion.copy(part.home).multiply(rotation.setFromAxisAngle(axes[part.axis]??axes.y,(stopped?this.motorEffect.angle:angle)*part.turn));
      part.exposure?.update(stopped?0:this.spinSpeed);
    }
  }
  advanceRotors(dt,share){
    if(!this.spin.length||(!share&&!this.spinSpeed))return;
    const target=rotationRate(this.rig.rpm,this.group,share),before=this.spinSpeed;
    this.spinSpeed=target+(before-target)*Math.exp(-dt*4);
    if(Math.abs(this.spinSpeed-target)<.05)this.spinSpeed=target;
    this.spinAngle=(this.spinAngle+dt*(before+this.spinSpeed)/2)%TAU;
    this.turnRotors(this.spinAngle);this.dirty=true;
  }

  // People who walk to their seats, when the record says where the hatch and the seats are and the model has seated
  // figures and a door on that side. `groundY` is the floor in the holder's own units.
  buildWalk(holder,entry,scale,groundY){
    const spec=entry.motion?.boarding,rig=this.rig;
    if(!spec?.seats?.length||!rig?.occupants.length||!rig.doors.length||this.people.length<1)return null;
    const {THREE}=this.parts,ahead={'+X':[1,0,0],'-X':[-1,0,0],'+Z':[0,0,1],'-Z':[0,0,-1]}[entry.forward??'+X']??[1,0,0];
    const right=[-ahead[2],0,ahead[0]];
    // Which side the first door is on, read off the model: the walk goes to that one.
    holder.updateMatrixWorld(true);
    const centre=holder.worldToLocal(new THREE.Box3().setFromObject(rig.doors[0].node).getCenter(new THREE.Vector3()));
    const sideOf=node=>{const c=holder.worldToLocal(new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()));return c.x*right[0]+c.z*right[2]<0?-1:1;};
    const side=centre.x*right[0]+centre.z*right[2]<0?-1:1,sides=[...new Set(rig.doors.map(door=>sideOf(door.node)))],count=Math.min(rig.occupants.length,spec.seats.length);
    this.walkRight=right;
    const people=Array.from({length:count},(_,index)=>this.people[(index*3+1)%this.people.length]);
    return new BoardingWalk(this.parts,holder,{scale,groundY,forward:ahead,right},spec,people,{side,sides,count});
  }
  // Nobody walks beside an aircraft that rolls or flies.
  endWalk(aboard){this.walk?.finish(aboard);this.dirty=true;}
  // Lift the airframe and set it down, to show the gear take a landing.
  touchdown(){this.extra?.touchdown();this.dirty=true;}
  // The parts a flown airframe can move, found by the names its record gives (gallery_index.json `motion`).
  buildRig(root,motion={}){
    const find=name=>name?root.getObjectByName(name)??null:null;
    const rig={tilt:[],doors:[],occupants:[],pilot:null,views:[],rpm:motion.rpm??null,grow:motion.occupants?.grow??1};
    for(const part of motion.tilt??[]){
      const node=find(part.node);
      if(node)rig.tilt.push({node,home:node.quaternion.clone(),axis:part.axis,sign:part.sign,offset:(part.offset_deg??0)*DEG});
    }
    // The first door is the starboard one; the two swing opposite ways about their own up axis (cabin_passengers.js).
    (motion.doors?.nodes??[]).forEach((name,index)=>{
      const node=find(name);
      if(node)rig.doors.push({node,home:node.quaternion.clone(),swing:(index===0?1:-1)*(motion.doors.open_deg??75)*DEG});
    });
    for(const name of motion.occupants?.nodes??[]){const node=find(name);if(node)rig.occupants.push({node,home:node.scale.clone()});}
    const pilot=find(motion.occupants?.pilot);if(pilot)rig.pilot={node:pilot,home:pilot.scale.clone()};
    rig.views=(motion.views??[]).map(view=>({...view,hideNode:find(view.hide)}));
    return rig;
  }
  // Writes the pose: tilt is nought lifting and ninety pulling, turned outside each part's own orientation as the
  // dashboard turns it (rotor_spin.js); people aboard are the model's own figures brought up from their folded size.
  applyRig(){
    const rig=this.rig;if(!rig)return;
    const {THREE}=this.parts,axes={x:new THREE.Vector3(1,0,0),y:new THREE.Vector3(0,1,0),z:new THREE.Vector3(0,0,1)},turn=new THREE.Quaternion();
    for(const part of rig.tilt){
      turn.setFromAxisAngle(axes[part.axis]??axes.z,this.pose.tilt*DEG*part.sign+part.offset);
      part.node.quaternion.copy(turn).multiply(part.home);
      const spinner=this.spin.find(item=>item.node===part.node);if(spinner)spinner.home.copy(part.node.quaternion);
    }
    this.extra?.tilt(this.pose.tilt);
    for(const door of rig.doors)door.node.quaternion.copy(door.home).multiply(turn.setFromAxisAngle(axes.y,door.swing*ease(this.pose.door)));
    const seated=this.pose.boarded*rig.occupants.length,own=this.seatView?.hideNode??null;
    rig.occupants.forEach((part,index)=>{
      const share=Math.min(Math.max(seated-index,0),1),shown=share>0&&part.node!==own;
      part.node.scale.copy(part.home).multiplyScalar(shown?rig.grow*(.7+.3*ease(share)):1);
    });
    if(rig.pilot)rig.pilot.node.scale.copy(rig.pilot.home).multiplyScalar(rig.pilot.node!==own?rig.grow:1);
    this.turnRotors(this.spinAngle);this.dirty=true;
  }
  // The eye of someone aboard: at their seat, looking the way they face, free to look round. `null` goes back outside.
  seat(view){
    if(!view||!this.model){if(this.seatView){this.leaveSeat();this.fit('home');}return;}
    this.resetFraming();
    const {THREE}=this.parts,root=this.model.children[0];
    this.move=null;this.fitted=null;this.turntable.rotation.y=0;this.model.updateMatrixWorld(true);
    this.seatView=this.rig?.views.find(item=>item.id===view.id)??{...view,hideNode:null};
    const eye=root.localToWorld(new THREE.Vector3(...view.eye)),ahead=new THREE.Vector3(...view.forward).transformDirection(root.matrixWorld);
    this.camera.fov=64;this.camera.near=this.radius*.004;this.camera.updateProjectionMatrix();
    Object.assign(this.controls,{minDistance:0,enableZoom:false,rotateSpeed:-.35,maxPolarAngle:Math.PI});
    this.controls.target.copy(eye).addScaledVector(ahead,this.radius*.02);
    this.camera.position.copy(eye);this.camera.lookAt(this.controls.target);this.controls.update();
    this.applyRig();
  }
  leaveSeat(){
    this.seatView=null;
    Object.assign(this.controls,{enableZoom:true,rotateSpeed:.85,maxPolarAngle:Math.PI});
    this.camera.fov=this.settings.fov;this.applyScale();this.applyRig();
  }

  // ---- the eye ----
  setPanMode(enabled){
    const {MOUSE,TOUCH}=this.parts.THREE;
    this.panMode=enabled;
    this.controls.mouseButtons.LEFT=enabled?MOUSE.PAN:MOUSE.ROTATE;
    this.controls.touches.ONE=enabled?TOUCH.PAN:TOUCH.ROTATE;
    this.canvas.style.cursor=enabled?'move':'';
  }
  endPan(){
    if(!this.framing.origin)return;
    this.framing.end();this.controls.enableDamping=true;
    this.onGuide?.(null);
  }
  resetFraming(){
    this.endPan();this.framing.reset();this.onGuide?.(null,true);
  }
  centerShot(){
    if(this.busy||!this.model||this.seatView)return;
    this.endPan();this.framing.center();this.fitted=null;this.move=null;
    const {camera,controls}=this;
    const arm=camera.position.clone().sub(controls.target);
    // Drain a previous orbit's damping before moving the pivot and eye together.
    controls.enableDamping=false;controls.update();controls.enableDamping=true;
    controls.target.copy(this.centre());
    camera.position.copy(controls.target).add(arm);controls.update();
    this.viewMoved();
    this.onGuide?.({x:true,y:true});this.onGuide?.(null);
  }
  // Free width over height once the open panels are taken off, never narrower than a third of the view.
  freeAspect(){
    const ratio=this.width/Math.max(this.host.clientWidth,1),free=Math.max(this.width-(this.inset.left+this.inset.right)*ratio,this.width/3);
    return free/Math.max(this.height,1);
  }
  // The share of the height left free (a phone's sheet and tools), never less than a fifth: on a small phone a list's
  // sheet and the tools leave about a quarter.
  freeHeight(){
    const ratio=this.width/Math.max(this.host.clientWidth,1),cover=(this.inset.top+this.inset.bottom)*ratio;
    return cover>0?Math.max(this.height-cover,this.height/5)/Math.max(this.height,1):1;
  }
  fitDistance(){
    const half=this.camera.fov*DEG/2,across=Math.atan(Math.tan(half)*this.freeAspect()),free=this.freeHeight();
    const tall=free<1?Math.atan(Math.tan(half)*free):half;
    // The radius is that of the box's corners, which no model fills: the eye stands a little inside it.
    return this.radius/Math.sin(Math.min(tall,across))*.84;
  }
  viewAngles(view){
    const facing=this.facing;
    return {home:[facing+38,this.setPiece?6:this.settings.landscape==='city'?7:17],front:[facing,0],
      // On a stand the charger is behind the aircraft: the eye looks over it.
      back:[facing+180,this.settings.landscape==='apron'?26:0],left:[facing+90,0],right:[facing-90,0],
      side:[facing+90,4],top:[facing,89.999],bottom:[facing,-89.999],rear:[facing+142,17]}[view]??[facing+38,17];
  }
  fit(view='home',{animate=false}={}){
    if(this.seatView)this.leaveSeat();
    this.resetFraming();
    this.fitted=view;
    const [azimuth,elevation]=this.viewAngles(view),centre=this.centre(),distance=this.fitDistance();
    const {THREE}=this.parts,eye=new THREE.Vector3(...direction(azimuth,elevation)).multiplyScalar(distance).add(centre);
    if(!animate){
      this.move=null;this.controls.target.copy(centre);this.camera.position.copy(eye);this.camera.lookAt(centre);this.controls.update();this.viewMoved();return;
    }
    this.move={from:this.camera.position.clone(),to:eye,targetFrom:this.controls.target.clone(),targetTo:centre,started:null,duration:520};
  }
  framePort(){
    const {scenery,controls,camera}=this;
    if(!scenery.port||this.busy)return;
    this.resetFraming();
    if(this.seatView)this.leaveSeat();
    this.fitted=null;this.move=null;
    const size=scenery.site.layout.platform.size_m;
    const radius=Math.hypot(...size)/2;
    const range=this.fitDistance()/this.radius*radius*1.12;
    const target=scenery.world.position.clone();target.y=0;
    controls.target.copy(target);
    camera.position.set(...direction(this.facing-42,42)).multiplyScalar(range).add(target);
    camera.lookAt(target);controls.update();this.viewMoved();
  }
  focusAt(event){
    if(!this.model||this.busy)return;
    const {THREE}=this.parts,box=this.canvas.getBoundingClientRect();
    const pointer=new THREE.Vector2((event.clientX-box.left)/box.width*2-1,-((event.clientY-box.top)/box.height*2-1));
    this.raycaster.setFromCamera(pointer,this.camera);
    const hit=this.raycaster.intersectObject(this.model,true)[0];if(!hit)return;
    this.fitted=null;
    const offset=this.camera.position.clone().sub(this.controls.target);
    this.move={from:this.camera.position.clone(),to:hit.point.clone().add(offset.multiplyScalar(.55)),targetFrom:this.controls.target.clone(),targetTo:hit.point.clone(),started:null,duration:420};
  }

  // ---- drawing ----
  setSize(cssWidth,cssHeight){
    const ratio=Math.min(this.window.devicePixelRatio||1,this.budget.ratio);
    this.resize(Math.max(2,Math.round(cssWidth*ratio)),Math.max(2,Math.round(cssHeight*ratio)));
    this.camera.aspect=this.width/this.height;this.camera.updateProjectionMatrix();this.viewMoved();
  }
  resize(width,height){
    this.width=width;this.height=height;
    this.renderer.setSize(width,height,false);this.composer.setSize(width,height);
    this.gathered.setSize(width,height);this.gathering.setSize(width,height);
  }
  // Edge smoothing in the buffer itself for a moving view; a still gets its smooth edges from its samples instead.
  setMultisample(samples){
    for(const target of [this.composer.renderTarget1,this.composer.renderTarget2]){
      if(target.samples===samples)continue;
      target.samples=samples;target.dispose();
    }
  }
  // Where the key light stands for sample `index`. The light has a width: the first sample sees it from its middle,
  // each next one from another point of that width (the view's soft edges and the floor's shadow use the same points).
  lightAt(index,target){
    const {THREE}=this.parts,softness=this.settings.softness;
    target.copy(this.lightHome);
    if(index&&softness>0){
      const reach=Math.sqrt(halton(index,5))*softness*.11*this.radius*4.5,angle=halton(index,7)*TAU;
      const side=new THREE.Vector3().crossVectors(this.sun,new THREE.Vector3(0,1,0));
      if(side.lengthSq()<1e-6)side.set(1,0,0);
      side.normalize();const up=new THREE.Vector3().crossVectors(side,this.sun).normalize();
      target.addScaledVector(side,Math.cos(angle)*reach).addScaledVector(up,Math.sin(angle)*reach);
    }
    return target;
  }
  // One sample of the picture, averaged into the ones before it. `index` 0 starts again.
  sample(index,{width=this.width,height=this.height,fullWidth=width,fullHeight=height,x=0,y=0,tileX=0,tileY=0}={}){
    const {camera,settings,keyLight}=this,{THREE}=this.parts;
    const jitterX=index?halton(index,2)-.5:0,jitterY=index?halton(index,3)-.5:0;
    camera.setViewOffset(fullWidth,fullHeight,x+jitterX,y+jitterY,width,height);
    this.space?.tile(tileX+jitterX,tileY+jitterY,width,height,fullWidth,fullHeight);
    this.lightAt(index,keyLight.position);
    let home=null;
    if(this.stillScene)this.stillScene.tile(x+jitterX,y+jitterY,height);
    if(index&&settings.depth>0&&!this.stillScene){
      // The lens has a width too: the eye moves across it and keeps looking at the same point.
      home={position:camera.position.clone(),quaternion:camera.quaternion.clone()};
      const focus=this.controls.target,reach=Math.sqrt(halton(index,11))*settings.depth*.035*camera.position.distanceTo(focus),angle=halton(index,13)*TAU;
      const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0),up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1);
      camera.position.addScaledVector(right,Math.cos(angle)*reach).addScaledVector(up,Math.sin(angle)*reach);
      camera.lookAt(focus);camera.updateMatrixWorld();
    }
    this.setPiece?.view(camera);
    this.motorEffect.pose(this.radius);
    this.composer.render();
    if(home){camera.position.copy(home.position);camera.quaternion.copy(home.quaternion);camera.updateMatrixWorld();}
    const uniforms=this.blend.material.uniforms;
    uniforms.tPrev.value=this.gathered.texture;uniforms.tNew.value=this.composer.readBuffer.texture;uniforms.weight.value=1/(index+1);
    this.renderer.setRenderTarget(this.gathering);this.blend.render(this.renderer);
    [this.gathered,this.gathering]=[this.gathering,this.gathered];
  }
  present(){
    this.show.material.uniforms.tDiffuse.value=this.gathered.texture;
    this.renderer.setRenderTarget(null);this.show.render(this.renderer);
  }
  // Where the model's middle is drawn: the middle of what the panels leave free.
  liveWindow(){
    if(this.framing.shift)return this.framing.window(this.height);
    const ratio=this.width/Math.max(this.host.clientWidth,1);
    return {x:-(this.inset.left-this.inset.right)*ratio/2,y:(this.inset.bottom-this.inset.top)*ratio/2};
  }
  step(time){
    this.frame=this.window.requestAnimationFrame(this.tick);
    // About thirty pictures a second at most, as every scene of the app (visualization/frame_pace.js). Not exactly a
    // thirtieth of a second: a remote desktop refreshes 32 times a second and would then be shown every other one.
    if(time-(this.paced??-Infinity)<880/30)return;
    this.paced=time;
    const elapsed=Math.min((time-(this.clock||time))/1000,.1);this.clock=time;
    if(this.busy||this.holding)return;
    if(this.move){
      const move=this.move;move.started??=time;
      const t=Math.min((time-move.started)/move.duration,1),k=ease(t);
      this.camera.position.lerpVectors(move.from,move.to,k);this.controls.target.lerpVectors(move.targetFrom,move.targetTo,k);
      if(t>=1)this.move=null;
      this.viewMoved();
    }
    this.controls.update();
    if(this.settings.turntable&&this.model){this.turntable.rotation.y+=elapsed*TURNTABLE_RAD_S;this.dirty=true;}
    // Tilt, doors and people move toward what was asked at their own pace: 30°/s, about a second, a seat at a time.
    const pose=this.pose,settings=this.settings;let moved=false;
    const toward=(key,target,rate)=>{
      const gap=target-pose[key];if(gap===0)return;
      pose[key]=Math.abs(gap)<=rate*elapsed?target:pose[key]+Math.sign(gap)*rate*elapsed;moved=true;
    };
    if(this.rig){
      toward('tilt',settings.tilt,30);toward('door',settings.door?1:0,.9);
      // People walk to their seats where the airframe says how (boarding_walk.js); elsewhere they are seated in turn.
      // They use the door on the side being looked at, so the walk is in view.
      if(this.walk&&Boolean(settings.boarded)!==this.walk.target&&!this.seatView){
        const eye=this.model.worldToLocal(this.camera.position.clone());
        this.walk.face(eye.x*this.walkRight[0]+eye.z*this.walkRight[2]<0?-1:1);
      }
      this.walk?.set(Boolean(settings.boarded));
      const seated=this.walk?this.walk.update(elapsed):null;
      if(seated===null)toward('boarded',settings.boarded?1:0,.3);
      else{
        const share=seated/this.walk.count;
        if(share!==pose.boarded){pose.boarded=share;moved=true;}
        if(this.walk.busy)this.dirty=true;
      }
    }
    const move=this.scenery.move;
    const parked=settings.landscape==='apron'&&move?.action==='taxi'&&(move.paused||move.metres>=move.path.length);
    if(this.extra?.update(elapsed,parked?{...settings,taxi:0}:settings))this.dirty=true;
    if(moved)this.applyRig();
    this.advanceRotors(elapsed,settings.rpm);
    // Smoke and flame throw no shadow, and a live recording draws every frame: neither gathers the floor again.
    if(this.motorEffect.animated){this.motorEffect.time+=elapsed;this.viewMoved();}
    if(this.scenery.visible){
      if(this.scenery.advanceWeather(elapsed))this.dirty=true;
      const city=this.scenery.landscape==='city';
      this.scenery.fly(elapsed,city?this.facing:this.facing+this.turntable.rotation.y/DEG,settings);
      if(!city&&this.scenery.move?.action==='taxi')this.onTaxi?.(this.scenery.move);
      if(!city||this.scenery.fall.visible)this.dirty=true;
    }
    if(this.recording)this.viewMoved();
    if(this.playing&&this.mixer){this.mixer.update(elapsed);this.dirty=true;}
    // The floor's shadow gathers on its own; a finished one is drawn again from the first sample, and while one is
    // being gathered the view keeps its first sample (it would otherwise average two floors).
    const ground=this.ground.frame(this);
    if(ground.changed)this.viewMoved();
    if(this.dirty){this.samples=0;this.redraw=false;}
    if(this.samples>=LIVE_SAMPLES||ground.busy&&this.samples>0)return;
    this.sample(this.samples,this.liveWindow());this.present();this.samples+=1;
    if(this.samples===1||this.samples===LIVE_SAMPLES)this.onSamples(this.samples);
  }
  start(){if(this.active)return;this.active=true;this.clock=0;this.dirty=true;this.frame=this.window.requestAnimationFrame(this.tick);}
  stop(){this.endPan();this.active=false;if(this.frame!==null)this.window.cancelAnimationFrame(this.frame);this.frame=null;}

  // ---- saving ----
  // Runs `draw` with the stage given over to it, then gives the view back as it was.
  async takeover(draw){
    if(this.busy)throw new Error('이미 저장 중');
    this.release();
    this.endPan();
    // A still or exported frame always uses the selected sky, even during a preview dissolve.
    if(this.scenery.transition)this.scenery.advanceWeather(Infinity);
    this.busy=true;
    const before={width:this.width,height:this.height,aspect:this.camera.aspect,turn:this.turntable.rotation.y,spin:this.spinAngle,
      speed:this.spinSpeed,effectTime:this.motorEffect.time,enabled:this.controls.enabled,eye:this.camera.position.clone(),target:this.controls.target.clone(),
      quaternion:this.camera.quaternion.clone(),seat:this.seatView,near:this.camera.near,fov:this.camera.fov,
      minDistance:this.controls.minDistance,coating:{...this.extra?.finish?.cover},screen:this.extra?.screen?.snapshot(),fallTime:this.scenery.fallClock?.value};
    this.controls.enabled=false;
    this.setMultisample(0);
    try{return await draw(before);}
    finally{
      this.busy=false;
      if(!this.disposed){
        this.motorEffect.time=before.effectTime;
        this.camera.position.copy(before.eye);this.camera.quaternion.copy(before.quaternion);
        this.controls.target.copy(before.target);this.controls.enabled=before.enabled;this.controls.minDistance=before.minDistance;
        this.camera.fov=before.fov;this.camera.near=before.near;
        this.seatView=before.seat;this.applyRig();
        if(before.screen)this.extra.screen.restore(before.screen);
        if(this.extra?.finish){
          Object.assign(this.extra.finish.cover,before.coating);
          this.extra.updateWeather(0,this.settings);
        }
        if(before.fallTime!=null)this.scenery.fallClock.value=before.fallTime;
        this.camera.aspect=before.aspect;this.resize(before.width,before.height);this.setMultisample(this.budget.samples);
        this.camera.clearViewOffset();this.camera.updateProjectionMatrix();
        this.turntable.rotation.y=before.turn;this.spinSpeed=before.speed;this.spinAngle=before.spin;this.turnRotors(this.spinAngle);
        this.dirty=true;
      }
    }
  }
  nextFrame(signal){
    return new Promise((resolve,reject)=>{
      const cancel=()=>{
        if(frame!=null)this.window.cancelAnimationFrame(frame);
        reject(new DOMException('취소','AbortError'));
      };
      let frame;
      if(signal?.aborted){cancel();return;}
      frame=this.window.requestAnimationFrame(time=>{signal?.removeEventListener('abort',cancel);resolve(time);});
      signal?.addEventListener('abort',cancel,{once:true});
    });
  }
  // Fit all eight corners into the export frame, independent of the panel insets.
  framePreset(view,width,height,fov){
    const {THREE}=this.parts,target=this.centre();
    this.seatView=null;this.turntable.rotation.y=0;this.applyRig();
    this.camera.near=this.radius*.02;this.camera.fov=fov;
    const eye=new THREE.Vector3(...direction(...this.viewAngles(view)));
    const horizontal=new THREE.Vector3().crossVectors(this.camera.up,eye).normalize();
    const vertical=new THREE.Vector3().crossVectors(eye,horizontal);
    const slope=Math.tan(fov*DEG/2)*.89;
    const corner=new THREE.Vector3();
    let distance=0;
    for(const x of [-.5,.5])for(const y of [-.5,.5])for(const z of [-.5,.5]){
      corner.set(x,y,z).multiply(this.modelSize);
      const reach=Math.max(Math.abs(corner.dot(horizontal))*height/width,Math.abs(corner.dot(vertical)));
      distance=Math.max(distance,corner.dot(eye)+reach/slope);
    }
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(eye,distance);
    this.camera.lookAt(target);
  }
  // A still of any size, as a PNG. Larger than one piece, it is drawn as tiles that overlap and are cut to fit.
  capture({width,height,view='current',clear=false,detail=true,samples=64,onProgress=()=>{},signal=null}={}){
    return this.takeover(async before=>{
      const saved=this.settings;
      const windowOffset=this.liveWindow();
      let out;
      try{
        if(!clear&&this.space?.pending)await this.space.ready;
        signal?.throwIfAborted();
        if(clear){
          // Hiding the scenery resets the lens to studio range. An overview can be farther away than that.
          const far=this.camera.far;
          this.set({background:'clear'});
          if(view==='current')this.camera.far=far;
        }
        if(view!=='current')this.framePreset(view,width,height,saved.fov);
        const shiftX=view==='current'?windowOffset.x*(this.framing?.shift?height/before.height:width/before.width):0;
        const shiftY=view==='current'?windowOffset.y*height/before.height:0;
        const refine=detail&&!clear&&this.scenery.visible;
        if(refine){
          const {renderStillScenery}=await import('./still_scenery.js');
          signal?.throwIfAborted();
          this.stillScene=await renderStillScenery(this,{width,height,shiftX,shiftY,samples,
            signal:signal??new AbortController().signal,onProgress:(f,label)=>onProgress(f*.7,label)});
        }
        // The composer holds several half-float buffers at the padded tile
        // size. Bound that allocation separately from the saved resolution.
        const phone=this.budget===STAGE_BUDGET.handheld;
        const gl=this.renderer?.getContext();
        const limit=gl?Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE),gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)):Infinity;
        const side=Math.max(width,height);
        const pad=side>Math.min(phone?1920:TILE,limit)?TILE_OVERLAP:0;
        const tile=pad?Math.min(phone?PHONE_TILE:TILE,limit-2*pad):side;
        if(!(tile>0)||gl?.isContextLost())throw new Error('3D 화면에 다시 연결한 뒤 촬영해 주세요.');
        const columns=Math.ceil(width/tile),rows=Math.ceil(height/tile);
        this.ground.settle(this);
        const tileWidth=Math.ceil(width/columns),tileHeight=Math.ceil(height/rows),total=columns*rows*samples;
        const strips=phone&&width*height>3840*2160
          ?new PngStrips(width,height,tileHeight,(await import('three/addons/libs/fflate.module.js')).Zlib):null;
        signal?.throwIfAborted();
        out=this.document.createElement('canvas');
        out.width=strips?tileWidth:width;out.height=strips?tileHeight:height;
        const context=out.getContext('2d',{willReadFrequently:Boolean(strips)});
        if(!context)throw new Error('이미지 저장 공간이 부족합니다. 해상도를 낮춰 다시 촬영해 주세요.');
        if(strips)context.globalCompositeOperation='copy';
        this.camera.aspect=width/height;
        let done=0;
        for(let row=0;row<rows;row++)for(let column=0;column<columns;column++){
          const x=column*tileWidth,y=row*tileHeight,w=Math.min(tileWidth,width-x),h=Math.min(tileHeight,height-y);
          this.resize(w+pad*2,h+pad*2);
          for(let index=0;index<samples;index++){
            this.sample(index,{width:w+pad*2,height:h+pad*2,fullWidth:width,fullHeight:height,x:x-pad+shiftX,y:y-pad+shiftY,tileX:x-pad,tileY:y-pad});
            done+=1;
            if(index%4===3||index===samples-1){onProgress(refine?.7+.3*done/total:done/total);await this.nextFrame(signal);if(signal?.aborted)throw new DOMException('취소','AbortError');}
          }
          if(gl?.isContextLost())throw new Error('3D 화면에 다시 연결한 뒤 촬영해 주세요.');
          this.present();
          if(strips){
            context.drawImage(this.canvas,pad,pad,w,h,0,0,w,h);
            strips.tile(x,w,h,context.getImageData(0,0,w,h).data);
          }else context.drawImage(this.canvas,pad,pad,w,h,x,y,w,h);
        }
        if(strips)return strips.finish();
        return await new Promise((resolve,reject)=>out.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG 생성 실패')),'image/png'));
      }finally{
        if(out)out.width=out.height=0;
        this.stillScene?.dispose();this.stillScene=null;
        if(!this.disposed&&clear)this.set(saved);
      }
    });
  }
  // One full turn of the turntable as an MP4, every frame drawn with its own samples: the length is exact whatever
  // the drawing takes. Within a frame the samples are spread over half its time, so what turns is blurred as film is.
  record({width,height,fps=30,seconds=8,samples=12,loadMuxer,onProgress=()=>{},signal=null}={}){
    return this.takeover(async before=>{
      let failure=null;
      const check=()=>{
        if(signal?.aborted)throw new DOMException('취소','AbortError');
        if(failure)throw failure;
      };
      check();
      const Encoder=this.window.VideoEncoder,Frame=this.window.VideoFrame;
      if(!Encoder||!Frame)throw new Error('이 브라우저는 영상 저장 미지원');
      width-=width%2;height-=height%2;
      const bitrate=Math.round(width*height*fps*.16),choice=await pickCodec(Encoder,{width,height,fps,bitrate});
      check();
      const {Muxer,ArrayBufferTarget}=await loadMuxer();
      check();
      const muxer=new Muxer({target:new ArrayBufferTarget(),video:{codec:choice.container,width,height,frameRate:fps},fastStart:'in-memory'});
      const encoder=new Encoder({output:(chunk,meta)=>muxer.addVideoChunk(chunk,meta),error:error=>{failure=error;}});
      try{
        encoder.configure(choice.config);
        this.camera.aspect=width/height;this.resize(width,height);
        this.spinSpeed=rotationRate(this.rig.rpm,this.group,this.settings.rpm);
        const frames=Math.round(fps*seconds),turnPerFrame=TAU/frames,spinPerFrame=this.spinSpeed/fps;
        for(let frame=0;frame<frames;frame++){
          this.motorEffect.time=before.effectTime+frame/fps;
          this.extra?.screen?.update(1/fps,this.settings);
          this.extra?.updateWeather?.(1/fps,this.settings);
          if(this.scenery.visible&&this.scenery.fall.visible)this.scenery.fallClock.value=before.fallTime+frame/fps;
          // The floor's shadow of this frame, gathered over the same half frame of turning as the picture.
          this.ground.settle(this,{samples:Math.max(16,samples*2),pose:(index,count)=>{
            const within=index/count*.5;
            this.turntable.rotation.y=before.turn+(frame+within)*turnPerFrame;
            if(this.settings.rpm>0&&this.spin.length)this.turnRotors(before.spin+(frame+within)*spinPerFrame);
            this.turntable.updateMatrixWorld(true);
          }});
          for(let index=0;index<samples;index++){
            const within=index/samples*.5;
            this.turntable.rotation.y=before.turn+(frame+within)*turnPerFrame;
            if(this.settings.rpm>0&&this.spin.length)this.turnRotors(before.spin+(frame+within)*spinPerFrame);
            if(this.playing&&this.mixer&&index===0)this.mixer.update(1/fps);
            this.sample(index,{width,height});
          }
          this.present();
          const picture=new Frame(this.canvas,{timestamp:Math.round(frame*1e6/fps),duration:Math.round(1e6/fps)});
          try{encoder.encode(picture,{keyFrame:frame%(fps*2)===0});}finally{picture.close();}
          check();
          onProgress((frame+1)/frames);
          do{await this.nextFrame(signal);check();}while(encoder.encodeQueueSize>4);
        }
        await encoder.flush();check();
        muxer.finalize();
        return new Blob([muxer.target.buffer],{type:'video/mp4'});
      }finally{if(encoder.state!=='closed')encoder.close();}
    });
  }
  async journey(options){
    const {width,height,fps}=options;
    const Encoder=this.window.VideoEncoder;
    if(!Encoder||!this.window.VideoFrame)throw new Error('영상 생성은 HTTPS 또는 localhost에서 지원');
    const choice=await pickCodec(Encoder,{width,height,fps,bitrate:Math.round(width*height*fps*.22)});
    options.signal.throwIfAborted();
    return this.takeover(()=>renderJourney(this,{...options,choice}));
  }
  destroy(){
    this.space?.dispose();
    this.setPiece?.dispose();
    this.ground.dispose();
    this.disposed=true;this.scenery.dispose();
    this.stop();this.ticket+=1;this.clear();this.release();
    this.canvas.removeEventListener('pointerdown',this.onPointerDown,true);
    this.canvas.removeEventListener('dblclick',this.onDouble);this.controls.dispose();
    for(const target of this.environments.values())target.dispose();
    this.environments.clear();this.pmrem.dispose();this.draco.dispose();
    for(const target of [this.gathered,this.gathering,this.composer.renderTarget1,this.composer.renderTarget2])target.dispose();
    this.mirror.dispose?.();disposeModel(this.scene);
    this.renderer.dispose();this.renderer.forceContextLoss?.();this.canvas.remove();
  }
}

// The first codec this machine can encode at this size: H.264 where it can (it opens anywhere), then VP9, then AV1.
export async function pickCodec(Encoder,{width,height,fps,bitrate}){
  const large=width*height>1920*1088;
  const candidates=[['avc',large?'avc1.640034':'avc1.64002a'],['avc',large?'avc1.4d0034':'avc1.4d002a'],['vp9','vp09.00.51.08'],['av1','av01.0.12M.08']];
  for(const [container,codec] of candidates){
    const config={codec,width,height,bitrate,framerate:fps,...(container==='avc'?{avc:{format:'avc'}}:{})};
    try{if((await Encoder.isConfigSupported(config)).supported)return {container,config};}catch{}
  }
  throw new Error('이 크기를 담을 수 있는 영상 코덱 없음');
}
