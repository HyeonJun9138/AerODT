// Camera-relative space sets. All distances and light intensities are for
// cinematography. The satellite's orbital state and the Cesium clock are not used.
import {CESIUM_ASSETS} from '../../../../platform/web/startup_resources.js';
export const SPACE_REGIONS={
  korea:['한반도',127.6,36.5],mediterranean:['지중해',15,38],america:['북미',-89,39],
  pacific:['태평양',-153,18],arctic:['북극권',20,68],sahara:['사하라',14,24],
};

function preset(label,mode,horizon,roll,color,intensity,azimuth,elevation,rim,swatch){
  return {label,space:true,skySet:{mode,horizon,roll},env:'earthlight',envIntensity:.78,
    key:{color,intensity,azimuth,elevation},rim,exposure:0,bloom:.32,reflection:false,shadow:.64,swatch};
}
export const SPACE_LOOKS=Object.freeze({
  earth_day:preset('지구 주간',1,-3,-12,'#fff5df',3.85,-13,46,['#69baff','#b8eaff',.66],
    'linear-gradient(166deg,#020610 35%,#91efff 48%,#2389dd 54%,#e8f5ff 61%,#124d90)'),
  earth_night:preset('지구 야경',2,6,10,'#c8e3ff',2.6,86,18,['#3d88ff','#ffa554',.78],
    'linear-gradient(190deg,#050816 36%,#388edf 44%,#10214c 50%,#ec9431 68%,#101a34 74%)'),
  sunrise:preset('궤도 일출',3,-4,8,'#ffcc88',4.5,-78,9,['#74baff','#ffce95',.86],
    'radial-gradient(circle at 25% 48%,white,#ffa756 9%,transparent 32%),linear-gradient(188deg,#09091a 41%,#ff8b52 49%,#1c3664 54%,#040d21)'),
  aurora:preset('극지 오로라',4,-12,-8,'#d2fffa',2.8,79,42,['#4df5c7','#9d80ff',.96],
    'linear-gradient(157deg,#04061e 29%,#7258b7 45%,#4cfbb8 53%,#0a384c 61%,#081728)'),
  blue_planet:preset('푸른 지구',5,4,0,'#fff3da',3.9,-26,22,['#469cff','#b3ddff',.68],
    'radial-gradient(circle at 65% 45%,#badcff,#166dc7 24%,#071935 42%,#05132c 44%,#010209 46%)'),
  moonrise:preset('달과 지구',6,-20,-5,'#ffe9cd',4.1,99,19,['#b2cbef','#fff0d2',.52],
    'radial-gradient(circle at 74% 31%,#addaff,#2f75af 12%,transparent 13%),linear-gradient(172deg,#000413 56%,#aca9a8 58%,#434249)'),
  galaxy:preset('은하수',7,0,0,'#ffe6d0',3.25,12,44,['#88beff','#d393ff',.85],
    'linear-gradient(135deg,#02010a 20%,#382843 39%,#e2b6a8 50%,#39476b 63%,#040614 84%)'),
});

// Intersect the lens rays with spheres. Height is in fractions of the image
// height. The normal at the centre of the visible land is the selected site.
const fragment=`
uniform sampler2D stars,dayMap,nightMap,cloudMap,moonMap;
uniform float horizon,roll,aspect,moonReady,starAmount,cloudAmount;
uniform vec2 site;
uniform int mode;
varying vec2 screen;
const float PI=3.14159265;
float sq(float x){return x*x;}
float hash(vec2 p){
  vec3 a=fract(p.xyx*vec3(.1013,.1031,.1073));
  a+=dot(a,a.yzx+33.33);
  return fract((a.x+a.y)*a.z);
}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
    mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);
}
float detail(vec2 p){
  float result=0.;
  for(int i=0;i<5;i++){
    result+=noise(p)*exp2(-float(i+1));
    p=mat2(1.62,1.17,-1.17,1.62)*p+7.3;
  }
  return result;
}
vec2 geographic(vec3 n){
  return vec2(atan(n.x,n.z)*(.5/PI)+.5,asin(clamp(n.y,-1.,1.))/PI+.5);
}
vec3 normalAt(vec3 ray,vec3 centre,float edge){
  return ray*(dot(ray,centre)-sqrt(max(0.,1.-sq(1.-edge))))-centre;
}
vec3 limb(float level,float range){
  float angle=asin(1./range)-atan(level*.5);
  return range*vec3(0.,-sin(angle),-cos(angle));
}
vec2 mapped(vec3 n,vec3 ref){
  float s=sin(site.y),c=cos(site.y);
  vec3 east=normalize(cross(vec3(0.,1.,0.),ref));
  float z=dot(n,ref),y=dot(n,cross(ref,east));
  vec2 uv=geographic(vec3(dot(n,east),y*c+z*s,z*c-y*s));
  uv.x+=site.x/(2.*PI);
  return uv;
}
vec3 earth(vec3 space,vec3 ray,vec2 p,bool globe){
  bool night=mode==2||mode==4;
  bool dawn=mode==3;
  float r=globe?(mode==6?19.:6.6):1.49;
  float globeX=min(.48,aspect*.25);
  vec3 centre=globe?normalize(vec3(globeX*.5,(mode==6?.21:horizon)*.5,-1.))*r:limb(horizon,r);
  float edge=1.-length(cross(centre,ray));
  float aa=max(fwidth(edge),.00003);
  vec3 focus=normalize(vec3(0.,(horizon-.25)*.5,-1.));
  vec3 ref=globe?-normalize(centre):normalAt(focus,centre,1.-length(cross(centre,focus)));
  vec3 n=normalize(normalAt(ray,centre,edge));
  float facing=max(0.,dot(n,-ray));
  float sx=-min(.46,aspect*.28);
  float solar=exp(-sq((p.x-sx)*2.7));
  vec3 tint=night?vec3(.022,.17,.6):vec3(.09,.51,1.);
  if(dawn)tint=mix(vec3(.115,.29,.88),vec3(1.95,.51,.085),solar);
  float width=globe?.009:.006;
  vec3 halo=tint*(1.6*exp(-abs(edge)/width)+.17*exp(-abs(edge)/(width*4.)));
  if(globe)halo*=.12+.58*smoothstep(-.42,.48,dot(n,normalize(vec3(-.83,.47,.31))));
  vec3 colour=space;
  if(edge> -aa){
    vec2 uv=mapped(n,ref);
    float light=globe?dot(n,normalize(vec3(-.83,.47,.31))):dot(n,normalize(vec3(-.46,.76,.62)));
    if(night)light=-.42;
    if(dawn)light=.07-facing*.42-abs(p.x-sx)*.1;
    float sun=smoothstep(-.14,.16,light),lit=sqrt(max(0.,light));
    vec3 ground=texture2D(dayMap,uv).rgb;
    float sea=1.-smoothstep(.0015,.008,dot(ground,vec3(.4,.55,.05)));
    vec3 ocean=vec3(.003,.042,.134)*(.75+.6*lit);
    ground=mix(ground*1.3,ocean,sea);
    float cloud=texture2D(cloudMap,uv).r;
    float grain=detail(uv*vec2(1350.,675.));
    cloud=cloudAmount*smoothstep(.025,.9,cloud*(.68+.72*grain));
    float shadow=cloudAmount*texture2D(cloudMap,uv+vec2(.00065,.00074)).r;
    vec3 day=mix(ground*(1.-shadow*.56),vec3(.96,.98,1.)*(.57+.68*grain),cloud);
    day*=.16+.99*lit;
    day+=vec3(.04,.22,.64)*pow(1.-facing,3.)*.76;
    vec3 dark=vec3(.0008,.002,.008)+vec3(.012,.027,.066)*cloud+ground*vec3(.021,.043,.08);
    if(mode!=1){
      float lights=texture2D(nightMap,uv).r;
      dark+=vec3(1.,.48,.14)*lights*(.35+lights*2.3)*(1.-cloud*.7);
    }
    if(dawn)day=day*vec3(1.,.48,.29)+tint*exp(-facing*9.)*.2;
    vec3 surface=mix(dark,day,sun);
    if(!globe)surface+=tint*exp(-facing*6.)*(night?.09:.48);
    colour=mix(space,surface,smoothstep(-aa,aa,edge));
  }
  colour+=halo;
  if(dawn){
    float k=r*r-1.,a=centre.y*centre.y-k,b=-2.*centre.y*centre.z;
    float h=centre.z*centre.z-k*(1.+.25*sx*sx);
    float sunY=(-b-sqrt(max(0.,b*b-4.*a*h)))/a+.009;
    vec2 d=vec2(p.x-sx,p.y-sunY);
    float dist=length(d);
    colour+=vec3(1.5,.56,.17)*(.002/(.0006+dist*dist)+1.4*exp(-10.*dist));
    colour+=vec3(1.,.87,.59)*12.*(1.-smoothstep(.012,.016,dist));
    colour+=vec3(1.,.69,.35)*exp(-abs(d.y)*360.-abs(d.x)*6.)*1.9;
  }
  if(mode==4){
    for(int i=0;i<3;i++){
      float x=p.x+.72*float(i);
      float band=edge+.062+.046*sin(x*5.4)+.022*sin(10.*x)+.012*noise(vec2(x*24.,.7));
      float beam=x+.23*band;
      float ribbon=detail(vec2(beam*64.,float(i)))*.76+.24*noise(vec2(beam*417.,15.));
      float glow=exp(-abs(band)*(band>0.?164.:22.))*(.14+ribbon*ribbon*1.8);
      vec3 green=vec3(.018,.88,.37),purple=vec3(.39,.06,.64);
      colour+=mix(green,purple,smoothstep(.012,.112,-band))*glow*(.52+.42*sin(beam*5.9));
    }
  }
  return colour;
}
float relief(vec2 uv){
  float maria=moonReady>.5?texture2D(moonMap,uv).r:detail(uv*27.);
  float result=detail(uv*450.)*.12+maria*.61;
  for(int layer=0;layer<3;layer++){
    vec2 p=uv*vec2(2.,1.)*(27.*exp2(float(layer)*1.75));
    vec2 cell=floor(p),delta=fract(p)-.5;
    float seed=hash(cell);
    delta+=vec2(hash(cell+1.),hash(cell+13.))*.38-.19;
    float d=length(delta)/(.05+.24*seed);
    result+=(.094*exp(-sq((d-1.)*6.))-.14*(1.-smoothstep(.59,1.,d)))*seed;
  }
  return result;
}
vec3 moon(vec3 space,vec3 ray){
  vec3 centre=limb(horizon,1.58);
  float edge=1.-length(cross(ray,centre)),aa=max(.0001,fwidth(edge));
  if(edge< -aa)return space;
  vec3 n=normalize(normalAt(ray,centre,edge));
  vec2 uv=geographic(n);
  float h=relief(uv),du=relief(uv+vec2(.00025,0.)),dv=relief(uv+vec2(0.,.0005));
  vec3 surface=normalize(n+vec3((h-du)*3.,(h-dv)*2.1,(dv-h)*2.1));
  float light=dot(surface,normalize(vec3(.85,.34,.32)));
  vec3 colour=vec3(.88,.85,.81)*(.09+h)*(.032+1.26*max(0.,light));
  return mix(space,colour,smoothstep(-aa,aa,edge));
}
void main(){
  float c=cos(roll),s=sin(roll);
  vec2 p=mat2(c,-s,s,c)*screen;
  vec3 ray=normalize(vec3(p*.5,-1.));
  vec2 coords=p*.43+.5;
  if(mode==7)coords.y-=horizon*.45;
  vec3 sky=texture2D(stars,coords).rgb;
  sky*=sky;
  if(mode==7){
    float fog=detail(coords*11.);
    sky=starAmount*(sky*vec3(2.35,2.7,3.8)+vec3(.016,.019,.065)*fog*fog);
  }else{
    sky*=starAmount*(mode==1?.056:mode==3?.15:.31);
    sky=earth(sky,ray,p,mode==5||mode==6);
    if(mode==6)sky=moon(sky,ray);
  }
  gl_FragColor=vec4(sky,1.);
}`;

const vertex=`
  uniform vec4 viewport;
  varying vec2 screen;
  void main(){
    screen=viewport.xy+uv*viewport.zw;
    gl_Position=vec4(position.xy,.9999,1.);
  }`;

// Tile origins are in top-down pixels; the shader works in heights above
// the centre. Never add the subject's pan or panel insets to the sky.
export function spaceViewport(x,y,w,h,fullWidth,fullHeight){
  return [(x-fullWidth*.5)/fullHeight,.5-(y+h)/fullHeight,w/fullHeight,h/fullHeight];
}

const root='/space-assets/';
const DEG=Math.PI/180;
async function image(url,signal,options={}){
  const response=await fetch(url,{signal});
  if(!response.ok)throw new Error('우주 배경 자료 수신 실패');
  return createImageBitmap(await response.blob(),options);
}

async function earthTiles(document,manifest,limit,signal){
  const {months,tile,levels}=manifest.day;
  const entry=months[String(new Date().getUTCMonth()+1).padStart(2,'0')]??Object.values(months)[0];
  const z=Math.min(levels-1,Math.max(0,Math.floor(Math.log2(limit/(2*tile)))));
  const rows=2**z,cols=rows*2;
  const canvas=document.createElement('canvas');
  canvas.width=cols*tile;canvas.height=rows*tile;
  const ctx=canvas.getContext('2d');
  let next=0;
  const draw=async()=>{
    while(next<cols*rows){
      signal.throwIfAborted();
      const i=next++,x=i%cols,y=Math.floor(i/cols);
      const url=entry.tiles.replace('{z}',z).replace('{x}',x).replace('{y}',y);
      const bitmap=await image(root+url,signal);
      try{ctx.drawImage(bitmap,x*tile,y*tile);}finally{bitmap.close();}
    }
  };
  await Promise.all(Array.from({length:4},draw));
  return createImageBitmap(canvas,{imageOrientation:'flipY'});
}

export function spaceMaps(mode){
  if(mode===7)return ['stars'];
  const maps=['stars','dayMap','cloudMap'];
  if(mode!==1)maps.push('nightMap');
  if(mode===6)maps.push('moonMap');
  return maps;
}

export function regionFor(settings){
  return Object.hasOwn(SPACE_REGIONS,settings.spaceRegion)?settings.spaceRegion:
    settings.look==='aurora'?'arctic':'korea';
}

// At most one active set on a stage. Reuse shared textures across space
// presets, then release CPU bitmaps as well as GPU textures when leaving.
export class SpaceSet{
  constructor(stage){
    const T=stage.parts.THREE;
    this.stage=stage;this.T=T;
    this.limit=Math.min(stage.renderer.capabilities.maxTextureSize,stage.scenery.handheld?2048:4096);
    this.u={viewport:{value:new T.Vector4()},site:{value:new T.Vector2()},horizon:{value:0},roll:{value:0},
      mode:{value:1},aspect:{value:1},moonReady:{value:0},starAmount:{value:1},cloudAmount:{value:1}};
    for(const map of spaceMaps(6))this.u[map]={value:null};
    const mat=new T.ShaderMaterial({vertexShader:vertex,fragmentShader:fragment,uniforms:this.u,
      depthWrite:false,depthTest:false});
    const mesh=this.mesh=new T.Mesh(new T.PlaneGeometry(2,2),mat);
    mesh.frustumCulled=false;mesh.visible=false;mesh.renderOrder=-12;
    stage.scene.add(mesh);
  }
  async load(key,signal){
    const {T,limit,manifest}=this;
    const moon='Assets/Textures/moonSmall.jpg';
    const path=key==='moonMap'?(this.stage.window.Cesium?.buildModuleUrl?.(moon)??CESIUM_ASSETS+moon):
      root+({stars:manifest.sky.faces.negativeY,nightMap:manifest.lights.image,cloudMap:manifest.clouds.image})[key];
    if(!path)return;
    const width=key==='stars'?Math.min(limit,manifest.sky.size):limit;
    const options=key==='moonMap'?{}:{resizeWidth:width,resizeHeight:key==='stars'?width:width/2,resizeQuality:'high'};
    const bitmap=key==='dayMap'?await earthTiles(this.stage.document,manifest,limit,signal)
      :await image(path,signal,{...options,imageOrientation:'flipY'});
    if(signal.aborted){bitmap.close();return;}
    const texture=new T.Texture(bitmap);
    texture.flipY=false;
    texture.wrapS=key==='stars'?T.MirroredRepeatWrapping:T.RepeatWrapping;
    if(key==='stars')texture.wrapT=T.MirroredRepeatWrapping;
    if(key==='dayMap')texture.colorSpace=T.SRGBColorSpace;
    texture.needsUpdate=true;
    this.u[key].value=texture;
  }
  release(key){
    const texture=this.u[key].value;
    if(!texture)return;
    texture.dispose();texture.image.close();this.u[key].value=null;
  }
  select(mode){
    if(this.mode===mode&&!this.error)return;
    this.request?.abort();
    const {signal}=this.request=new AbortController();
    this.mode=mode;this.u.mode.value=mode;this.error=false;
    const keys=spaceMaps(mode);
    for(const key of spaceMaps(6))if(!keys.includes(key))this.release(key);
    this.mesh.visible=false;this.pending=true;
    this.ready=(async()=>{
      const timer=setTimeout(()=>this.request?.signal===signal&&this.request.abort(),30000);
      try{
        this.manifest??=await fetch(root+'manifest.json',{signal}).then(r=>r.json());
        signal.throwIfAborted();
        // Phones unpack the large single-channel maps one after another; a desktop has room for all of them at once.
        const bring=async key=>{
          if(!this.u[key].value){
            try{await this.load(key,signal);}catch(error){if(key!=='moonMap')throw error;}
          }
          signal.throwIfAborted();
        };
        if(this.stage.scenery.handheld)for(const key of keys)await bring(key);
        else await Promise.all(keys.map(bring));
        this.u.moonReady.value=this.u.moonMap.value?1:0;
      }catch{
        if(this.request?.signal===signal)this.error=true;
      }finally{
        clearTimeout(timer);
        if(this.request?.signal===signal){
          this.pending=false;
          this.show();this.stage.dirty=true;this.stage.onSpace?.();
        }
      }
    })();
  }
  show(){
    const scenic=this.stage.settings.background==='look';
    this.mesh.visible=scenic&&!this.pending&&!this.error;
    this.stage.stars.visible=scenic&&!this.mesh.visible;
  }
  tile(x,y,w,h,fullWidth,fullHeight){
    const {horizon,skyRoll,starLight,cloudCover}=this.stage.settings;
    const [,lon,lat]=SPACE_REGIONS[regionFor(this.stage.settings)];
    this.u.starAmount.value=starLight/100;this.u.cloudAmount.value=cloudCover/100;
    this.u.site.value.set(lon*DEG,lat*DEG);
    this.u.horizon.value=horizon/100;this.u.roll.value=skyRoll*DEG;
    this.u.aspect.value=fullWidth/fullHeight;
    this.u.viewport.value.set(...spaceViewport(x,y,w,h,fullWidth,fullHeight));
  }
  dispose(){
    this.request?.abort();this.request=null;
    this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();
    for(const key of spaceMaps(6))this.release(key);
  }
}

