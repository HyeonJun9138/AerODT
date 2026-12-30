import {standFor,padFor} from './flight_path.js';
import {terrainField,groundSurface} from './film_terrain.js';
import {cityLighting,nightDistrict} from './city_lighting.js';
import {blendWeather,filmWeather} from './film_weather.js';
import {DISSOLVE_S,weatherProgress} from '/visualization/weather_change.js';

// The aircraft stays near the origin for the turntable and the cabin camera.
// Geography is east (+X), up (+Y), south (+Z), in metres. A moving shot tracks it.
export const LANDSCAPES={studio:'실내와 조명',city:'도심 상공',clouds:'구름 위',apron:'버티포트'};
const DEG=Math.PI/180;
// The streaks or flakes round the camera at the amount a weather comes with.
const FALLING=11000;
export const noiseGLSL=`
float hash(vec2 p){
  vec3 q=fract(vec3(p.xyx)*.1031);
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
`;
const skyShader=`
varying vec3 dir;
uniform vec3 zenith,horizon,cloud;
uniform float cover,clock,cloudFraction;
${noiseGLSL}
#ifdef STILL_SKY
uniform vec3 sunDirection,sunColour;
uniform float sunPower,evening;
// Resolve the lighting on the same cloud field as the preview. Samples
// towards the sun shade the cloud base without moving the layer in time.
float cloudField(vec2 p){
  float sum=0.,amplitude=.54;
  for(int i=0;i<9;i++){
    sum+=noise(p)*amplitude;
    p=mat2(1.67,1.21,-1.21,1.67)*p+1.23;
    amplitude*=.51;
  }
  return sum;
}
vec3 cloudLight(vec2 uv,vec3 view,vec3 background,float shine){
  float here=cloudField(uv);
  vec2 ray=normalize(sunDirection.xz+vec2(.0001));
  float shade=cloudField(uv+ray*.045)*.65+cloudField(uv+ray*.17)*.35;
  float thickness=smoothstep(cover-.14,cover+.15,here);
  float direct=clamp(.68+(here-shade)*2.5-.38*thickness,.08,1.);
  vec3 base=mix(zenith,horizon,.46)*.68;
  vec3 clouds=mix(base,cloud*1.24,direct);
  clouds+=cloud*shine*(1.-thickness)*.8;
  float layer=smoothstep(.005,.145,abs(view.y));
  if(view.y<0.){
    layer=smoothstep(0.,.15,-view.y);
    thickness=.72+.28*thickness;
  }
  layer*=smoothstep(0.,.14,cloudFraction);
  float streak=smoothstep(.6,.86,cloudField(vec2(uv.x*.38,uv.y)*1.25+vec2(14.,32.)));
  float facing=max(dot(view,sunDirection),0.);
  float sunsetBand=smoothstep(0.,.24,view.y);
  vec3 dusk=mix(horizon,mix(zenith,vec3(.48,.305,.39),.52),sunsetBand);
  dusk=mix(dusk,zenith,smoothstep(.19,.67,view.y));
  vec3 upper=mix(background,dusk,evening);
  upper=mix(upper,cloud,streak*layer*.22);
  float halo=pow(facing,24.)*.24+pow(facing,380.)*.52;
  upper+=sunColour*sunPower*halo;
  clouds=mix(clouds,clouds*vec3(1.03,.79,.72),evening*sunsetBand);
  float disk=1.-smoothstep(.0039,.0054,length(view-sunDirection));
  float transmission=exp(-3.35*thickness*layer);
  vec3 veil=sunColour*sunPower*(.28*pow(facing,98.)+.41*pow(facing,620.));
  return mix(upper,clouds,thickness*layer)+veil+sunColour*disk*sunPower*transmission*12.;
}
#endif
void main(){
  vec3 d=normalize(dir);
  vec2 uv=d.xz/(abs(d.y)+.08)*2.4+vec2(clock*.022,0.);
  vec3 background=mix(horizon,zenith,pow(max(0.,d.y),.55));
  float shine=pow(max(0.,dot(d,normalize(vec3(.5,.22,-.7)))),24.);
#ifdef STILL_SKY
  vec3 colour=cloudLight(uv,d,background,sunPower*pow(max(0.,dot(d,sunDirection)),24.));
  shine=0.;
#else
  float n=0.,a=.55;
  for(int i=0;i<6;i++){n+=noise(uv)*a;uv=mat2(1.67,1.21,-1.21,1.67)*uv+1.23;a*=.5;}
  // A soft shelf drifts behind the brighter, taller cells. Both use the shot's coordinates.
  float shear=noise(uv*.52+2.8);
  vec2 stretched=vec2(uv.x*.56,uv.y*2.6+shear*1.3);
  float wisps=smoothstep(.42,.83,.66*noise(stretched)+.34*noise(stretched*2.3));
  float density=smoothstep(cover-.12,cover+.18,n);
  if(d.y<0.)density=.62+.38*density;
  float layer=smoothstep(.0,.22,abs(d.y))*smoothstep(0.,.14,cloudFraction);
  vec3 upper=mix(background,cloud,layer*.28*wisps);
  vec3 colour=mix(upper,cloud*(.54+.63*n+.17*shear),density*layer);
#endif
  gl_FragColor=vec4(colour+shine*horizon*.55,1.);
}`;

// One small mosaic per camera location, all via the dashboard's own tile source.
// Missing coverage is reported to the operator.
export async function aerial(document,site,signal,zoom,{side=4,shiftX=0,shiftY=0,visible=null,tick=()=>{}}={}){
  const n=2**zoom;
  const x=(site.longitude+180)/360*n,y=(1-Math.asinh(Math.tan(site.latitude*DEG))/Math.PI)/2*n;
  const left=Math.round(x+shiftX)-side/2,top=Math.round(y+shiftY)-side/2;
  const span=40075016.7*Math.cos(site.latitude*DEG)/n;
  const tiles=[];
  for(let dy=0;dy<side;dy++)for(let dx=0;dx<side;dx++){
    const west=span*(left+dx-x),north=-span*(top+dy-y);
    if(!visible||visible({w:west,n:north,e:west+span,s:north-span}))tiles.push([dx,dy]);
  }
  if(!tiles.length)return null;
  const total=tiles.length;
  const canvas=document.createElement('canvas');canvas.width=canvas.height=side*256;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  let loaded=0,done=0;
  const worker=async()=>{
    while(tiles.length&&!signal.aborted){
      const [dx,dy]=tiles.shift();
      const url='/api/visualization/vworld/tiles/Satellite/'+zoom+'/'+(top+dy)+'/'+(left+dx)+'.jpeg';
      try{
        const response=await fetch(url,{signal});
        if(!response.ok)continue;
        const bitmap=await createImageBitmap(await response.blob());
        try{ctx.drawImage(bitmap,dx*256,dy*256,256,256);loaded++;}finally{bitmap.close();}
      }catch{signal.throwIfAborted();}
      finally{tick(++done/total);}
    }
  };
  await Promise.all(Array.from({length:visible?5:2},worker));
  signal.throwIfAborted();
  return loaded?{canvas,x:x-left,y:y-top,zoom,side,loaded}:null;
}

// The same B3DM path, photographic materials and anchor transform as the street camera.
// Select one disjoint district level for a moving view. A missing tile stays absent.
export async function neighbourhood(T,site,signal,onProgress,port,handheld,field,shot=null){
  const {SiteFrame,buildingIndex,distance,load,decodeBuilding,disposeMeshes}=await import('/visualization/photo_buildings.js');
  const source={id:'cinema/'+site.latitude+'/'+site.longitude,range_m:shot?shot.radius-1750:360,
    origin:{...site,orthometric_height_m:field.base}};
  const frame=new SiteFrame(source,[0,0]);
  const [rows,mask]=await Promise.all([buildingIndex(source,frame,signal,{refineWithin:shot?.near??(handheld?180:330),middleWithin:shot?.middle??0}),
    port?.deckMask(site.layout,signal)]);
  const queue=rows
    .map(row=>({...row,distance:distance(row.b,0,0)}))
    .filter(row=>row.distance<=(shot?.radius??1700)&&(!shot||shot.visible(row.b)))
    .sort((a,b)=>a.distance-b.distance).slice(0,shot?.maxTiles??(handheld?36:106));
  const group=new T.Group(),total=queue.length;
  let finished=0,loaded=0,renderError;
  // A high resolution still may see hundreds of textured blocks. Keep the
  // same depth buffer between batches and release each batch immediately.
  function flush(){
    if(!group.children.length)return;
    try{shot.render(group);}
    finally{disposeMeshes(group);group.clear();}
  }
  async function worker(){
    while(queue.length&&!signal.aborted&&!renderError){
      const row=queue.shift();
      try{
        let response;
        try{response=await load(row.url,signal);}
        catch(error){
          if(!shot||signal.aborted||row.background)throw error;
          response=await load(row.url.replace('texture=full','texture=overview'),signal);
        }
        const near=mask&&row.distance<=mask.radius;
        const tile=await decodeBuilding(await response.arrayBuffer(),frame,field.elevation,near?{keepIds:true}:null);
        if(near)port.clearDeck(T,tile,frame,mask);
        const materials=new Set();
        tile.traverse(mesh=>{if(mesh.material?.map)materials.add(mesh.material);});
        if(!materials.size){disposeMeshes(tile);continue;}
        group.add(tile);loaded++;
      }catch{
        // A coverage gap must not replace the neighbouring photographs.
      }finally{onProgress(++finished/total);}
      if(shot&&group.children.length>=shot.batch&&!signal.aborted&&!renderError){
        try{flush();}catch(error){renderError=error;}
      }
    }
  }
  await Promise.all(Array.from({length:6},worker));
  if(shot){
    if(signal.aborted||renderError){disposeMeshes(group);signal.throwIfAborted();throw renderError;}
    flush();
    return {loaded,total};
  }
  if(!group.children.length)return null;
  return {group,mask,dispose:()=>disposeMeshes(group)};
}

export class FlightScenery{
  constructor(THREE,document,scene,onChange,handheld=false){
    Object.assign(this,{THREE,document,scene,onChange,handheld});
    this.elapsed=0;this.precipitationTime=0;this.visible=false;this.photos=new Map();this.site=null;
  }
  build(){
    const {THREE:T,scene}=this;
    this.root=new T.Group();scene.add(this.root);
    this.world=new T.Group();this.root.add(this.world);
    this.cityFrame=new T.Matrix4();
    this.sky=new T.Mesh(new T.SphereGeometry(50000,40,24),new T.ShaderMaterial({
      side:T.BackSide,depthWrite:false,
      uniforms:{zenith:{value:new T.Color()},horizon:{value:new T.Color()},cloud:{value:new T.Color()},cover:{value:.6},cloudFraction:{value:0},clock:{value:0}},
      vertexShader:'varying vec3 dir;void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:skyShader,
    }));
    this.sky.renderOrder=-12;this.root.add(this.sky);
    this.fog=new T.FogExp2(0xffffff,.00033);
    this.tint=new T.Color();
    this.city=null;
    const geometry=new T.BufferGeometry();
    // Four times what falls at a weather's own amount; how many of them are drawn follows the amount (show()).
    const dots=new Float32Array(4*FALLING*3);
    let seed=217;
    for(let i=0;i<dots.length;i++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      dots[i]=(seed/4294967296-.5)*46;
    }
    geometry.setAttribute('position',new T.BufferAttribute(dots,3));
    // Keep the landscape locked. Streaks and flakes have their own clock,
    // and wrap individually so a whole sheet never jumps back to the top.
    this.fall=new T.Points(geometry,new T.PointsMaterial({color:0xe5f6ff,transparent:true,depthWrite:false}));
    this.fallClock={value:0};this.snow={value:0};
    this.fall.material.onBeforeCompile=shader=>{
      shader.uniforms.fallTime=this.fallClock;shader.uniforms.snowfall=this.snow;
      shader.vertexShader='uniform float fallTime,snowfall; varying float fade;\n'+shader.vertexShader
        .replace('#include <begin_vertex>',`#include <begin_vertex>
          float seed=fract(position.x*7.37);
          transformed.y=mod(position.y-fallTime*mix(14.,2.1,snowfall)*(.78+.44*seed)+23.,46.)-23.;
          transformed.x+=snowfall*.5*sin(fallTime+position.z);`)
        .replace('#include <project_vertex>',`#include <project_vertex>
          fade=smoothstep(1.2,3.2,-mvPosition.z)*(1.-smoothstep(15.,23.,-mvPosition.z));`);
      shader.fragmentShader='uniform float snowfall; varying float fade;\n'+shader.fragmentShader
        .replace('#include <opaque_fragment>',`
          vec2 p=gl_PointCoord*2.-1.;
          p.x+=.12*p.y;
          p.x*=mix(8.,1.,snowfall);
          diffuseColor.a*=fade*(1.-smoothstep(.22,1.,length(p)));
          #include <opaque_fragment>`);
    };
    this.root.add(this.fall);
  }
  // `weather`: the settings of the stage (time, weather, amount, neon), or what was already worked out of them.
  show(landscape,weather,animate=false){
    const prior=this.visible&&this.landscape===landscape?this.mood:null;
    this.transition=null;
    this.visible=Boolean(landscape&&landscape!=='studio');
    if(this.visible&&!this.root)this.build();
    if(!this.root)return;
    this.root.visible=this.visible;
    this.scene.fog=this.visible?this.fog:null;
    if(!this.visible)return;
    const mood=filmWeather(weather);
    this.landscape=landscape;
    if(animate&&prior){
      this.transition={from:prior,to:mood,elapsed:0,follows:prior.time===mood.time&&prior.weather===mood.weather};
    }else this.paintWeather(mood);
  }
  advanceWeather(dt){
    const change=this.transition;
    if(!change)return false;
    change.elapsed+=dt;
    const part=weatherProgress(change.elapsed/DISSOLVE_S,change.follows);
    this.paintWeather(blendWeather(change.from,change.to,part));
    if(part===1)this.transition=null;
    return true;
  }
  paintWeather(mood){
    this.mood=mood;
    const [top,mid,cloud]=mood.palette;
    const u=this.sky.material.uniforms;
    u.zenith.value.set(top);u.horizon.value.set(mid);u.cloud.value.set(cloud);
    u.cover.value=mood.field;u.cloudFraction.value=mood.cover;
    this.fog.color.set(mid);
    this.haze=mood.haze;
    this.fog.density=Math.max(.00019,this.haze);
    // More falls as more, longer and denser streaks, or larger flakes.
    this.fall.visible=mood.fall>0;
    this.fall.geometry.setDrawRange(0,Math.round(FALLING*Math.min(4,mood.fall<1?Math.max(.08,mood.fall):3*mood.fall-2)));
    const snow=this.snow.value=mood.snow/Math.max(.00001,mood.snow+mood.rain);
    this.fall.material.size=(.25-.155*snow)*(.78+.22*mood.fall);
    this.fall.material.opacity=Math.min(.95,(.34+.39*snow)*(.7+.3*mood.fall))*Math.min(1,mood.fall/.08);
    // By night only what the lamps reach is seen of it.
    this.fall.material.color.set(mood.night?mood.snow>0?'#b9b2a8':'#9d968c':'#e5f6ff');
    this.world.visible=this.landscape!=='clouds';
    this.tint.set(mood.ground);
    this.terrain?.setLight(this.tint,this.fog.color,this.haze,mood.lie);
    this.tintBuildings();
  }
  tintBuildings(){
    const mood=this.mood??=filmWeather();
    cityLighting(this.city,this.tint,mood,this.cityFrame);
    if(this.night){
      this.night.visible=mood.night;
      cityLighting(this.night,this.tint,mood,this.cityFrame);
    }
    this.port?.setWeather?.(mood);
  }
  async prepare(sites,signal,onProgress=()=>{},weather=this.mood){
    const dark=filmWeather(weather).night;
    for(const [index,site] of sites.entries()){
      signal.throwIfAborted();
      const ready=this.photos.get(site);
      if(ready&&(!dark||ready.night!==undefined))continue;
      const abort=new AbortController();
      const stop=()=>abort.abort();
      signal.addEventListener('abort',stop,{once:true});
      const timer=setTimeout(stop,45000);
      try{
        if(ready){
          const lights=await nightDistrict(this.THREE,site,ready.terrain.field,abort.signal).catch(()=>null);
          signal.throwIfAborted();
          ready.night=lights;
          if(this.site===site&&this.root)this.location(site);
          continue;
        }
        const progress=fraction=>onProgress((index+fraction)/sites.length);
        const port=site.layout?await import('./film_vertiport.js'):null;
        const relief=terrainField(site,abort.signal,this.handheld).catch(()=>null);
        const aerials=Promise.all([10,12,14,16].map(zoom=>aerial(this.document,site,abort.signal,zoom).catch(()=>null)));
        const [field,images,buildings,model,night]=await Promise.all([
          relief,aerials,
          relief.then(field=>field&&neighbourhood(this.THREE,site,abort.signal,progress,port,this.handheld,field)).catch(()=>null),
          port?.filmVertiport(this.THREE,this.document,this.loader,site,signal,this.handheld).catch(error=>({error})),
          dark?relief.then(field=>field&&nightDistrict(this.THREE,site,field,abort.signal)).catch(()=>null):undefined,
        ]);
        if(signal.aborted||model?.error||!field){
          buildings?.dispose();model?.dispose?.();signal.throwIfAborted();
          throw model?.error??new Error('지형 고도 자료 수신 실패');
        }
        const terrain=groundSurface(this.THREE,field,images,this.handheld);
        if(this.photos.size>=(this.handheld?Math.max(1,sites.length):4)){
          const first=[...this.photos.keys()].find(key=>!sites.includes(key)&&key!==this.site);
          if(first){this.release(this.photos.get(first));this.photos.delete(first);}
        }
        this.photos.set(site,{terrain,buildings,model,night});
        if(this.site===site&&this.root)this.location(site);
      }finally{stop();clearTimeout(timer);signal.removeEventListener('abort',stop);}
    }
  }
  location(site){
    this.site=site;
    this.stand=site?.layout?(this.pad?padFor(site,this.pad):standFor(site,this.gate)):null;
    if(!this.root)return;
    const imagery=this.photos.get(site);
    this.port?.group.removeFromParent();
    this.port=imagery?.model;
    if(this.port)this.world.add(this.port.group);
    this.city?.removeFromParent();
    this.city=imagery?.buildings?.group??null;
    if(this.city)this.world.add(this.city);
    this.night?.removeFromParent();
    this.night=imagery?.night;
    if(this.night)this.world.add(this.night);
    this.tintBuildings();
    this.terrain?.mesh.removeFromParent();
    this.terrain=imagery?.terrain;
    if(this.terrain){
      this.world.add(this.terrain.mesh);
      this.terrain.setLight(this.tint,this.fog.color,this.haze,this.mood?.lie);
    }
    this.onChange();
  }
  frame({facing,heading,east,north,height,time}){
    this.world.rotation.y=(facing-180+heading)*DEG;
    const datum=this.landscape==='apron'?(this.port?.height??0):0;
    this.world.position.set(-east,-height-datum,north)
      .applyAxisAngle(this.world.up,this.world.rotation.y);
    if(this.cityFrame){this.world.updateMatrix();this.cityFrame.copy(this.world.matrix).invert();}
    this.sky.rotation.y=this.world.rotation.y;
    this.sky.material.uniforms.clock.value=time;
    this.port?.setTime?.(time);
    this.fallClock.value=time;
  }
  fly(dt,facing,settings){
    // Manual city stills and live recordings share an unmoving world. Only
    // the film timeline calls frame() with an advancing cruise position.
    const overhead=this.landscape==='city';
    if(!overhead)this.elapsed+=dt;
    const parked=this.landscape==='apron'&&this.stand;
    const heading=settings.heading??(this.mood?.neon?225:90);
    let position=parked?{...this.stand,height:0}:{heading,east:0,north:0,height:settings.altitude??400};
    if(parked&&this.move){
      const {path,action,hover}=this.move;
      if(action==='taxi'){
        if(!this.move.paused)this.move.metres=Math.min(path.length,this.move.metres+dt*(settings.taxi??0));
        position={...path.at(this.move.metres/path.length),height:0};
      }else{
        this.move.metres=Math.min(hover,this.move.metres+dt*3);
        position={...path.at(1),height:this.move.metres};
      }
    }
    this.frame({facing,...position,time:overhead?0:this.elapsed});
    if(this.fall?.visible)this.fallClock.value=(this.precipitationTime+=dt);
  }
  release(photo){
    photo.night?.removeFromParent();
    photo.night?.traverse(node=>{node.geometry?.dispose();node.material?.dispose();});
    photo.model?.dispose();
    photo.terrain.dispose();photo.buildings?.dispose();
  }
  dispose(){
    this.night?.removeFromParent();
    this.city?.removeFromParent();
    this.port?.group.removeFromParent();
    this.terrain?.mesh.removeFromParent();
    this.root?.traverse(node=>{node.geometry?.dispose();node.material?.dispose();});
    for(const photo of this.photos.values())this.release(photo);
    this.photos.clear();
  }
}
