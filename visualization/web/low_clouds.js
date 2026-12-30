// Clouds one flies through.
//
// The painted sky (sky_dome.js) is right for a cloud well above the eye. In bad weather the lowest clouds hang where the
// aircraft fly: torn scraps under the deck of rain and snow, a few under a grey sky, and the sheet of a fog that the towers
// stand out of. These are a volume in the world. A small picture of it is walked once a frame (low_clouds_shader.js) and laid
// over the finished one with the depth of what stands there, so that a tower or a hill hides what is behind it and an
// aircraft goes in, sees mist drift past for some seconds, and comes out again. Heaps of cumulus that a person hangs as low as
// aircraft fly stand in the air in the same way, up to where the painted ones begin.
//
// Where they are is a choice of the look (scene_look.js cloud.low), no weather that a flight is flown in. From the height of a
// map they thin out: the map is never hidden. The followed aircraft is never lost in them either. In weather without them,
// and high above them, nothing here is drawn, loaded or linked.
import {HEAP_VOLUME,dropField,heapWeather,holdField,skinShift} from './cloud_field.js';
import {handheld} from './memory_class.js';
import {prelinkViewport} from './parallel_shader_compile.js';
import {LOW_HEAPS_SHADER,LOW_LAY_SHADER,LOW_MARCH_SHADER,LOW_PLATES,LOW_SMOOTH_SHADER} from './low_clouds_shader.js';
import {SCRAPS,WISPS,holdScraps,dropScraps} from './low_clouds_volume.js';

export const LOW_CLOUDS_STAGE='aerodt_low_clouds';
const MARCH=LOW_CLOUDS_STAGE+'_march',SMOOTH=LOW_CLOUDS_STAGE+'_smooth',LAY=LOW_CLOUDS_STAGE+'_lay';
// The small picture's share of the finished one, each way. Below a third the torn edges of the scraps come out as a mosaic of
// single rays; a machine on the light setting has a coarser one. A heap has a firm skin with knobs on it.
export const LOW_SCALE=Object.freeze({scraps:Object.freeze({desktop:.4,light:1/3,handheld:1/4}),heaps:Object.freeze({desktop:.3,light:.3,handheld:1/5})});
const LINGER_MS=2500;            // switching a stage rebuilds the picture's buffers: it goes a little after the last use
const JUMP_M=2500;               // an eye that moved this far between two pictures was put there
const GROUND_EVERY_MS=300;
const SIDE_M=60;                 // how far on the slope of a fog's wave is measured
const DEEPEST_M=-120;            // no land of the map lies lower: a height below it was read from a tile of the whole globe
const SUBJECT_MS=700;
const ARRIVE_MS=1500;            // what is loaded or linked while one looks fades in, and what is let go of fades out
const SLOW_MS=60;
const FREE_MS=1600;              // from an eye that flies to one that looks at the map, and back
const PATIENCE_S=5.5,PARTING_S=2.5;   // how long one flies blind, and how long it then takes to see through
const CLEAR_M=1500,CLEAR_MOST_M=2400; // how far round a free eye the clouds part, and at most, down to what it looks at
// The share of a level way through the scraps that lies in cloud, and how far their skin is moved for it (m).
const RIMS=[[0,-110],[.01,-80],[.031,-60],[.081,-40],[.114,-30],[.155,-20],[.197,-10],[.238,0],[.293,10],[.352,20],[.452,30],[.591,40],[.77,60],[.872,80],[.963,120]];

const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const smooth=(low,high,value)=>{const t=clamp((value-low)/(high-low),0,1);return t*t*(3-2*t);};
const wrap=(value,side)=>value-side*Math.floor(value/side);
const set=(target,...n)=>{[target.x,target.y,target.z,target.w]=n;};

export function scrapRim(share){
  const s=clamp(Number.isFinite(share)?share:0,0,RIMS.at(-1)[0]);
  let i=1;while(RIMS[i][0]<s)i++;
  const [a,b]=RIMS[i-1],[c,d]=RIMS[i];
  return b+(d-b)*(s-a)/(c-a);
}
// How much of them an eye at a height gets (both above the ground): all of it below and inside, nothing from where one
// looks down on a map.
export function lowCloudFade(height,top){return (1-smooth(260,600,height-top))*(1-smooth(1500,2050,height));}
// Heaps are kilometres high: one looks down past them from half way up.
export const heapsTop=base=>base+30;
// Scraps and fog, or heaps: a change of weather from one to the other lets the first go before the second comes.
export function lowKind(low){
  const heaps=low?.heaps??0;
  return heaps>.5?{kind:'heaps',share:smooth(.5,1,heaps)}:{kind:'scraps',share:low?.share>0||low?.fog>0?1-smooth(0,.5,heaps):0};
}
const topOf=({cloud:{base,low}},kind)=>kind==='heaps'?heapsTop(base):Math.max(low.share>0?low.base+low.thickness:0,low.fog>0?low.top:0);
// The film of the painted sky, turned round: the light that gives a colour of the picture.
export const lightOf=colour=>colour.map(c=>-Math.log(1-Math.min(.97,Math.max(0,c))**2.2));

export class LowClouds{
  // `frame` is what the air pass knows of the engine's picture: the name of its stage, the copy of the ground's depth, the
  // transparent layer, the numbers it hands its own shader, and the painted sky (`dome`).
  constructor(C,scene,frame,{small=handheld(),read}={}){
    Object.assign(this,{C,scene,frame,small,read});
    const c3=()=>new C.Cartesian3(),c4=()=>new C.Cartesian4(),c2=()=>C.Cartesian2?new C.Cartesian2():{x:0,y:0};
    this.values={eye:c4(),layer:c4(),fog:c4(),reach:c4(),subject:c4(),open:c4(),side:c3(),lit:c3(),shade:c3(),night:c4(),noSun:c4(),
      place:c4(),sun:c4(),deck:c4(),grain:c4(),creep:c2(),
      plates:Array.from({length:LOW_PLATES},c4),marks:Array.from({length:LOW_PLATES},c2),plateCount:0};
    this.scratch={to:c3(),at:c2()};
    this.plates=null;              // the map's names that are only partly there (infrastructure_label_fade.js)
    this.stage=null;this.links={};this.wantedAt=-Infinity;this.ground=null;this.groundAt=-Infinity;
    this.amount=0;this.share=0;this.arrived=0;this.kind='scraps';this.heaps=null;this.subject=null;this.subjectShare=0;
    this.flownAt=-Infinity;this.free=1;this.within=0;
  }
  scale(kind){return LOW_SCALE[kind][this.small?'handheld':this.light?'light':'desktop'];}
  get off(){const {C,scene}=this;return !C.Texture3D||!C.PostProcessStageComposite||!C.ShaderSource||scene.context?.webgl2!==true;}
  // The aircraft the view follows from outside (world), or nothing; whether the eye flies at all, with one or in one.
  // Asked for again every picture.
  follow(centre,now=performance.now(),flown=Boolean(centre)){
    this.flownAt=flown?now:-Infinity;
    if(centre){this.subject=this.C.Cartesian3.clone(centre,this.subject??undefined);this.subjectAt=now;}
    else this.subjectAt=-Infinity;
  }
  // Once a picture. `place` is the eye on the globe, `eye` its place on the field of cloud, `look` the numbers on screen.
  update(now,{place,eye,look,fade,horizon,night=0}){
    const {low}=look.cloud,{kind,share}=lowKind(low),passed=now-(this.stepAt??now);
    this.stepAt=now;
    if(kind!==this.kind){this.kind=kind;this.arrived=0;}
    this.share=share;
    this.last={place,eye,look};
    this.free=clamp(this.free+(now-this.flownAt<400?-1:1)*passed/FREE_MS,0,1);
    const heaps=low?.heaps>0,wanted=fade>0&&!this.off&&(share>0||heaps);
    if(wanted)this.level(now,place,eye);
    this.amount=wanted?fade*share*lowCloudFade(place.height-this.ground,topOf(look,kind)):0;
    if(!(this.amount>0)){
      if(!heaps)this.letHeapsGo();
      this.arrived=this.within=0;this.settle(now);return;
    }
    this.colours(look,horizon,night);
    const followed=now-(this.subjectAt??-Infinity)<400?1:0;
    this.subjectShare=clamp(this.subjectShare+Math.sign(followed-this.subjectShare)*passed/SUBJECT_MS,0,1);
    // What is shown stays what it was until it has faded: the sky lets go of its heaps as soon as others are asked for.
    const ready=this.prepare(kind)&&(kind!=='heaps'||this.takeHeaps());
    // They come up only once their stage is drawn, and by no more in a picture that took long than in any other.
    const drawn=Boolean(this.stage)&&this.stageKind===kind&&this.stage.ready!==false;
    this.arrived=clamp(this.arrived+(ready?drawn?1:0:-1)*Math.min(passed,SLOW_MS)/ARRIVE_MS,0,1);
    if(this.arrived<1)this.scene.requestRender?.();
    this.bind(place,eye,look);
    const lost=this.free<.5&&this.arrived===1&&this.inside()>20;
    this.within=clamp(this.within+(lost?passed:-1.6*passed)/1000,0,PATIENCE_S+PARTING_S+1);
    this.light=look.quality?.skyTiles===1;
    if(ready||this.arrived>0){this.wantedAt=now;this.install(kind);}
    this.settle(now);
  }
  // The clouds keep their height over the land about them. Hills stand up into them: the level follows the ground down
  // quickly and up slowly.
  level(now,place,eye){
    const jumped=!this.at||Math.hypot(eye.x-this.at.x,eye.y-this.at.y)>JUMP_M;
    this.at={x:eye.x,y:eye.y};
    if(!jumped&&this.ground!==null&&now-this.groundAt<GROUND_EVERY_MS)return;
    const seconds=Math.min(2,(now-this.groundAt)/1000),height=this.scene.globe?.getHeight?.(place);
    this.groundAt=now;
    if(!(height>DEEPEST_M)){if(this.ground===null){this.ground=0;this.unsure=true;}return;}
    // As long as nothing of them is in sight the level is set outright: the terrain gets finer while a page opens.
    if(jumped||this.ground===null||this.unsure||!(this.arrived>0)){this.ground=height;this.unsure=false;return;}
    const gap=height-this.ground;
    this.ground+=clamp(gap,-6*seconds,1.2*seconds);
  }
  // Whether the heaps in hand are the sky's of now. Others are taken once those in hand are out of sight.
  takeHeaps(){
    const next=this.frame.dome.heaps;
    if(this.heaps&&this.heaps.key===next?.key)return true;
    if(this.heaps&&next&&this.heaps.name===next.name&&this.heaps.shift===next.shift){
      // A slider moved the base or the rim within this same field. Keep its texture and arrival.
      Object.assign(this.heaps,next);
      return true;
    }
    if(this.arrived>0)return false;
    this.letHeapsGo();
    if(!next)return false;
    this.heaps={...next,held:holdField(this.C,this.scene,next.name)};
    return true;
  }
  letHeapsGo(){
    if(this.heaps)dropField(this.scene.context,this.heaps.held);
    this.heaps=null;
  }
  colours(look,horizon,night){
    const v=this.values;
    v.night.x=night;v.night.y=smooth(.4,1,look.cloud.coverage);
    if(this.kind==='heaps'){
      const {lit,shade}=this.frame.dome.values;
      v.lit.x=lit.x*1.6;v.lit.y=lit.y*1.6;v.lit.z=lit.z*1.6;v.shade.x=shade.x;v.shade.y=shade.y;v.shade.z=shade.z;
      return;
    }
    // Half of what lights a scrap is the deck above it, half the ground below, which gives back a sixth, or most under snow.
    // When the sun stands low its warmth stays on the horizon: what hangs under the deck gets the blue of the sky above it.
    const light=lightOf(horizon??look.tones.horizon),above=1.02,below=.13+.22*look.precipitation.snow;
    const cool=look.tones.daylight*(1-smooth(6,24,look.sun.elevation));
    [v.lit.x,v.lit.y,v.lit.z]=light.map((c,i)=>c*above*(1+cool*[-.17,-.04,.16][i]));
    [v.shade.x,v.shade.y,v.shade.z]=light.map((c,i)=>c*below*[1,.99,.95][i]);
  }
  // How far inside a cloud the eye is (m), by what the page keeps of the two volumes. Knobs and shreds are not in it.
  inside(){
    const v=this.values,none=-1e3;
    const read=(cells,side,layers,step,x,y,z)=>{
      const [i,j,k]=[wrap(x,1)*side,wrap(y,1)*side,z*layers].map(Math.floor);
      return cells&&k>=0&&k<layers?cells[step*((k*side+j)*side+i)]/127.5-1:NaN;
    };
    if(this.kind==='heaps'){
      const {bytes,n,layers}=this.heaps?.held?.cells??{},{side,high,low,reach}=HEAP_VOLUME,{x,y,z}=v.place;
      const at=read(bytes,n,layers,2,x/side,y/side,(z-v.deck.y+low)/high);
      return Number.isFinite(at)?at*reach+v.deck.x+heapWeather(x,y):none;
    }
    const {bytes,size,layers}=this.volume?.coarse??{};
    const at=v.layer.w>0?read(bytes,size,layers,1,v.eye.x/SCRAPS.side,v.eye.y/SCRAPS.side,v.eye.z/v.layer.x):NaN;
    return Number.isFinite(at)?at*SCRAPS.range+v.layer.y:none;
  }
  // What depends on where the eye is: also called for the second picture of a scene (SceneAtmosphere.bindView).
  bind(place,eye,look=this.last?.look){
    if(!look||this.ground===null)return;
    const v=this.values,height=place.height-this.ground;
    const amount=this.amount>0?this.share*this.frame.fade()*lowCloudFade(height,topOf(look,this.kind))*smooth(0,1,this.arrived):0;
    if(this.kind==='heaps')this.bindHeaps(place,eye,amount,look.cloud);else this.bindScraps(height,eye,look,amount);
    this.bindOpen(height,look);
    v.night.z=this.scene.logarithmicDepthBuffer?420:4000;v.night.w=this.frame.fade();
    this.bindPlates();
    v.subject.w=0;
    if(this.subject&&this.subjectShare>0){
      const {C}=this,to=C.Cartesian3.subtract(this.subject,this.scene.camera.positionWC,this.scratch.to),{east,north}=this.frame.values;
      const e=C.Cartesian3.dot(to,east),n=C.Cartesian3.dot(to,north),up=this.upward(to);
      if(Math.hypot(e,n,up)<4000&&Math.hypot(e,n,up)>1)set(v.subject,e,n,up,this.subjectShare);
    }
  }
  upward(to){
    const {east,north}=this.frame.values;
    return (east.y*north.z-east.z*north.y)*to.x+(east.z*north.x-east.x*north.z)*to.y+(east.x*north.y-east.y*north.x)*to.z;
  }
  // Who looks at the map wants to see it: round an eye that nobody flies the clouds part as soon as it comes up among them,
  // down to what it looks at. Who flies goes through them; what is about him parts, a little less, when it lasts for long.
  bindOpen(height,look){
    const {low,base}=look.cloud,heaps=this.kind==='heaps',floor=heaps?base:low.base,way=this.scene.camera?.directionWC;
    const free=smooth(0,1,this.free)*smooth(floor-60,floor+60,height);
    const worn=(1-free)*smooth(PATIENCE_S,PATIENCE_S+PARTING_S,this.within),part=free+worn>0?free/(free+worn):1;
    const mix=(a,b)=>a+(b-a)*part;
    // Of heaps the one about the eye goes, however large, until there is open air: its neighbours stand as they were.
    if(heaps){set(this.values.open,Math.max(free,worn),20,220,mix(.05,.02));return;}
    const down=way?-this.upward(way):0,aim=down>.05?height/down:CLEAR_MOST_M;
    const reach=CLEAR_M+(clamp(aim*1.15,CLEAR_M,CLEAR_MOST_M)-CLEAR_M)*smooth(.07,.22,down);
    set(this.values.open,Math.max(free,worn),mix(500,.7*reach),mix(1400,1.6*reach),mix(.10,.05));
  }
  bindPlates(){
    const {scene,plates}=this,v=this.values,width=scene.canvas?.clientWidth,height=scene.canvas?.clientHeight;
    let n=0;
    if(width>0&&height>0)for(const {position,dx,dy,w,h,alpha,distance} of plates??[]){
      if(n===LOW_PLATES)break;
      const at=scene.cartesianToCanvasCoordinates(position,this.scratch.at);
      if(!at)continue;
      const x=(at.x+dx)/width,y=1-(at.y+dy)/height,half=[(w/2+3)/width,(h/2+3)/height];
      if(Math.abs(x-.5)>.5+half[0]||Math.abs(y-.5)>.5+half[1])continue;
      set(v.plates[n],x,y,...half);v.marks[n].x=alpha;v.marks[n].y=distance;n++;
    }
    v.plateCount=n;
  }
  bindScraps(height,eye,look,amount){
    const v=this.values,{low}=look.cloud,{side}=SCRAPS,x=wrap(eye.x,side),y=wrap(eye.y,side),far=WISPS.broad*WISPS.cells;
    set(v.eye,x,y,height-low.base,height);
    set(v.layer,low.thickness,scrapRim(low.share),low.density,amount*smooth(0,.03,low.share));
    // Who looks down on the map through a fog sees a little of what lies in it.
    const thin=1-.45*smooth(0,1,this.free)*smooth(low.top,low.top+220,height);
    set(v.fog,low.top,low.waves,low.mist*thin,amount*smooth(0,1,low.fog));
    // The lower the sun, the more a slope of the fog's waves makes of its light; below the horizon it makes nothing.
    const {sun,east,north}=this.frame.values,dot=this.C.Cartesian3.dot,e=dot(sun,east),n=dot(sun,north),up=this.upward(sun),flat=Math.hypot(e,n);
    const slant=flat>0&&low.fog>0?smooth(.01,.07,up)*Math.min(7,flat/Math.max(up,.01)):0;
    Object.assign(v.side,{x:flat>0?SIDE_M*e/flat:0,y:flat>0?SIDE_M*n/flat:0,z:slant/SIDE_M});
    // Past 3.3 the haze has taken all but a thirtieth of it.
    set(v.reach,Math.min(this.small?8000:11000,3.3/look.haze.extinction),.55,wrap(eye.x,far)-x,wrap(eye.y,far)-y);
  }
  bindHeaps(place,eye,amount,cloud){
    const v=this.values,{heaps,scene}=this;
    set(v.reach,heaps?.deck.numbers[3]??0,heaps?amount:0,0,0);
    if(!heaps)return;
    const at=this.frame.dome.heapPlace(eye,this.frame.values.view.z,heaps.shift),{numbers:[shift,base,tops,near],grain,light}=heaps.deck;
    const high=scene.drawingBufferHeight*this.scale('heaps');
    set(v.place,at.x,at.y,place.height,2*Math.tan((scene.camera.frustum?.fovy??.8)/2)/Math.max(1,high));
    const moving=cloud?.form==='heaps'&&cloud.near>0&&heaps.held.rims;
    set(v.deck,moving?skinShift(heaps.held.rims,cloud.share):shift,(moving?cloud.base:base)+this.ground,tops,near);
    set(v.grain,...grain);set(v.sun,...light,0);
    [v.creep.x,v.creep.y]=at.creep;
  }
  // The programs are linked beside the pictures and the volume is there before the first cloud is.
  prepare(kind){
    const {C,scene,links}=this;
    if(kind==='scraps')this.volume??=holdScraps(C,scene,{half:this.small,...(this.read?{read:this.read}:{})});
    const source=text=>new C.ShaderSource({defines:[scene.logarithmicDepthBuffer?'LOG_DEPTH':''],sources:[text]});
    const wanted={[kind]:kind==='heaps'?LOW_HEAPS_SHADER:LOW_MARCH_SHADER,lay:LOW_LAY_SHADER,soft:LOW_SMOOTH_SHADER};
    let linked=true;
    for(const name in wanted){
      const held=links[name]??={link:prelinkViewport(C,scene,source(wanted[name])),done:false};
      held.done||=!held.link||held.link.warm();
      linked&&=held.done;
    }
    return linked&&(kind==='heaps'||Boolean(this.volume.ready));
  }
  // Stands in for a field that has been let go of: air without a cloud.
  get nothing(){
    const {C,scene}=this;
    return this.blank??=new C.Texture3D({context:scene.context,width:1,height:1,depth:1,flipY:false,pixelFormat:C.PixelFormat.RGBA,
      pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,source:{width:1,height:1,depth:1,arrayBufferView:new Uint8Array(4)}});
  }
  // After the pass that draws the air, which is put at the end anew whenever its program changes.
  install(kind){
    const {C,scene,frame}=this,stages=scene.postProcessStages;
    if(this.stage&&(this.stageKind!==kind||this.stageScale!==this.scale(kind))){stages.remove(this.stage);this.stage=null;}
    if(this.stage){
      let air=-1,mine=-1;
      for(let i=0;i<stages.length;i++){const stage=stages.get(i);if(stage===this.stage)mine=i;else if(stage.name===frame.stage)air=i;}
      if(mine>air)return;
      stages.remove(this.stage);this.stage=null;
    }
    this.stageKind=kind;this.stageScale=this.scale(kind);
    const v=this.values,none=()=>scene.context.defaultTexture,way={u_east:()=>frame.values.east,u_north:()=>frame.values.north};
    const seen={u_groundDepth:()=>frame.groundDepth(),u_groundKept:()=>frame.groundKept()?1:0,u_plates:()=>v.plates,u_plateCount:()=>v.plateCount};
    const small={textureScale:this.scale(kind),...(scene.context.colorBufferHalfFloat?{pixelDatatype:C.PixelDatatype.HALF_FLOAT}:{})};
    const volume=kind==='heaps'?{u_heapField:()=>this.heaps?.held.texture??this.nothing,u_cloudDetail:()=>this.heaps?.detail??this.nothing,
        u_heapSun:()=>this.heaps?.sunlight??none(),u_paintEye:()=>v.place,u_paintSun:()=>v.sun,u_deck:()=>v.deck,u_grain:()=>v.grain,u_age:()=>v.creep}
      :{u_scraps:()=>this.volume?.scraps??this.nothing,u_wisps:()=>this.volume?.wisps??this.nothing,
        u_lowEye:()=>v.eye,u_lowLayer:()=>v.layer,u_lowFog:()=>v.fog,u_lowSide:()=>v.side};
    const march=new C.PostProcessStage({name:MARCH,fragmentShader:kind==='heaps'?LOW_HEAPS_SHADER:LOW_MARCH_SHADER,...small,
      uniforms:{...seen,...way,...volume,u_lowReach:()=>v.reach,u_lowSubject:()=>v.subject,u_lowOpen:()=>v.open}});
    const firm=()=>kind==='heaps'?1:0,rays={...seen,u_lowNight:()=>v.night,u_lowFirm:firm};
    const soft=new C.PostProcessStage({name:SMOOTH,fragmentShader:LOW_SMOOTH_SHADER,...small,
      uniforms:{...rays,...way,...frame.dome.uniforms,u_lowPicture:MARCH,u_lowLit:()=>v.lit,u_lowShade:()=>v.shade,
        u_sunDirection:()=>frame.values.sun,u_haze:()=>frame.values.haze,u_cloud:()=>frame.values.cloud,u_grade:()=>frame.values.grade,
        u_lowSun:()=>frame.lowSun?.()??v.noSun}});
    const lay=new C.PostProcessStage({name:LAY,fragmentShader:LOW_LAY_SHADER,uniforms:{...rays,u_lowPicture:SMOOTH,u_lowRays:MARCH,u_plateMarks:()=>v.marks,
      u_frontMode:()=>{const pair=frame.front();return pair?(pair._translucentMRTSupport?1:2):0;},
      u_frontColor:()=>frame.front()?._accumulationTexture??none(),u_frontWeight:()=>frame.front()?._revealageTexture??none()}});
    this.stage=stages.add(new C.PostProcessStageComposite({name:LOW_CLOUDS_STAGE,inputPreviousStageTexture:false,stages:[march,soft,lay]}));
  }
  settle(now){
    if(!this.stage)return;
    const on=now-this.wantedAt<LINGER_MS;
    if(this.stage.enabled!==on)this.stage.enabled=on;
  }
  clear(){
    if(this.stage)this.scene.postProcessStages.remove(this.stage);
    for(const {link} of Object.values(this.links))link?.release();
    this.letHeapsGo();dropScraps(this.scene.context,this.volume);this.blank?.destroy();
    this.stage=this.volume=this.blank=this.at=this.ground=this.subject=null;this.links={};this.arrived=this.amount=0;this.wantedAt=-Infinity;
  }
}
