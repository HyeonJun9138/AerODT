// The moving part of the FighterSim map (on mumt_scene.js): fighters, loyal wingmen, the EW UAV
// and the swarm as models, and what the electronic war looks like: each radar's detection range
// in every direction (a notch opens where it is jammed), the EW beam, GNSS and datalink jamming
// zones, the datalink from each UAV to its fighter, the swarm's bearing lines and the threat
// estimate shrinking, shots in flight. Drawn from the run's status a few times a second and moved
// smoothly between. Display only.
//
// Everything on the map keeps its entities while it is in the status and reads its latest entry
// through callbacks, so nothing is rebuilt as it changes and nothing flickers.
//
// The red sites, targets and ground jammers stand on the ground as models (mumt_ground_models.js),
// and weapons fly as models with flame and smoke, hit or miss with a blast, and bring an aircraft
// down burning (mumt_weapon_effects.js); the marks and lines here stay for the view from afar.
import {MumtCamera,chaseOffset} from './mumt_camera.js';
import {attachMovingParts} from './moving_parts.js';
import {attachPropulsionEffects} from './propulsion_effects.js';
import {MumtGroundModels} from './mumt_ground_models.js';
import {MumtWeaponEffects} from './mumt_weapon_effects.js';

const RAD=Math.PI/180;
const M_PER_DEG=111320;
const EASE_S=.12,MAX_CARRY_S=.6;const TRAIL_STEP_M=60,TRAIL_S=180,TRAIL_POINTS=240;
const PICK_EVERY_MS=90;
const LIFT_M=120;
const DARK='#0d1312';
const FONT='600 11px "Segoe UI","Malgun Gothic",sans-serif';
// The library's procedural models (+X forward, metres): project_support/tools/visual_assets/build_mumt_air_models.py.
const BASE='/visual-assets/aircraft/military/';
export const AIR_MODELS=Object.freeze({
  kf21:{uri:`${BASE}kf21_like/model.glb`,scale:1,pixels:46,chase:[-60,-90,32]},
  lowus:{uri:`${BASE}lowus_like/model.glb`,scale:1,pixels:40,chase:[-50,-75,28]},
  ew_uav:{uri:`${BASE}ew_uav_like/model.glb`,scale:1,pixels:40,chase:[-50,-75,28]},
  swarm_drone:{uri:`${BASE}swarm_drone/model.glb`,scale:2,pixels:22,chase:[-10,-14,6]},
  bandit_fighter:{uri:`${BASE}kf21_like/model.glb`,scale:1,pixels:46,chase:[-60,-90,32],tint:'#ff6b6b'},
});
export const ROLE_COLORS=Object.freeze({lead:'#ffd166',wingman:'#4cc9f0',ew:'#b392f0',swarm:'#80ffdb',bandit:'#ff6b6b'});
const LINK_COLORS=Object.freeze({good:'#7ee08a',degraded:'#f2d55c',lost:'#ff6b6b'});
const THREAT_COLORS=Object.freeze({unknown:'#ff8a8a',located:'#ff5252',jammed:'#b392f0',suppressed:'#f4a261',destroyed:'#9aa3a8'});
const TARGET_COLORS=Object.freeze({unknown:'#ffb3b3',found:'#ff5252',assigned:'#ffd166',destroyed:'#9aa3a8'});
const JAMMER_COLORS=Object.freeze({blue:'#b392f0',red:'#ff6bd5',gnss:'#f4a261'});
const SHOT_COLORS=Object.freeze({flying:'#ffffff',hit:'#ffb347',miss:'#9aa3a8'});
export const wrap180=a=>((a+540)%360)-180;
const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
// Direction finding: each drone measures each emitter once a second with ±2° of noise
// (runtime/mumt_air/run.py _direction_finding). Drawn as measured, a 20 km line jumped hundreds of
// metres every second (2026-11-20 user report). A line now starts at the drone as drawn and points
// from there at the emitter, turned by the measurements' noise averaged over the last several
// (about `tauS` of the run, never more than `maxAlpha` of a new one), and eased between statuses:
// it sways a little, as averaged bearings do, and does not jump. One that stops being measured
// (terrain in the way) fades over `graceS` instead of blinking.
export const DF=Object.freeze({tauS:8,maxAlpha:.12,graceS:4,length:1.15,minM:3000,maxM:30000});
// The averaged noise after a new measurement whose noise is `noise` (deg), `dtS` after the last.
export function dfNoise(previous,noise,dtS){
  if(!Number.isFinite(previous))return 0;
  const alpha=Math.min(DF.maxAlpha,1-Math.exp(-Math.max(0,dtS)/DF.tauS));
  return previous+wrap180(noise-previous)*alpha;
}

function mark(shape,fill,stroke){
  const size=26,c=size/2,canvas=globalThis.document?.createElement?.('canvas');
  if(!canvas)return undefined;
  canvas.width=canvas.height=size;
  const g=canvas.getContext('2d');if(!g)return undefined;
  g.lineWidth=2.2;g.fillStyle=fill;g.strokeStyle=stroke;g.beginPath();
  if(shape==='triangle'){g.moveTo(c,4);g.lineTo(size-4,size-5);g.lineTo(4,size-5);g.closePath();}
  else if(shape==='diamond'){g.moveTo(c,3);g.lineTo(size-3,c);g.lineTo(c,size-3);g.lineTo(3,c);g.closePath();}
  else g.arc(c,c,8.5,0,Math.PI*2);
  g.fill();g.stroke();
  return canvas;
}
// The point `distance` metres from (lat, lon) toward `bearing`: [lon, lat]. Flat earth, fine at these ranges.
export function destination(lat,lon,bearing,distance){
  const b=bearing*RAD;
  return [lon+distance*Math.sin(b)/(M_PER_DEG*Math.max(.01,Math.cos(lat*RAD))),lat+distance*Math.cos(b)/M_PER_DEG];
}
export function distanceM(a,b){
  return Math.hypot((b.latitude-a.latitude)*M_PER_DEG,(b.longitude-a.longitude)*M_PER_DEG*Math.cos(a.latitude*RAD));
}
export function bearingDeg(a,b){
  const north=(b.latitude-a.latitude)*M_PER_DEG,east=(b.longitude-a.longitude)*M_PER_DEG*Math.cos(a.latitude*RAD);
  return (Math.atan2(east,north)/RAD+360)%360;
}
// What a jammer aims at, when the status names it: a radar site or an aircraft.
export function jammed(jammer,status){
  if(jammer?.targetID===undefined||jammer?.targetID===null)return null;
  return [...(status?.threats??[]),...(status?.aircraft??[])].find(item=>String(item.id)===String(jammer.targetID)&&finite(item.latitude))??null;
}
// How far a jammer's beam reaches on the map: just past what it jams when that is known.
export function beamReach(jammer,status){
  const target=jammed(jammer,status);
  if(target)return Math.max(1500,distanceM(jammer,target)*1.08);
  return finite(jammer?.radiusM)?Number(jammer.radiusM):25000;
}
// An airborne jammer's beam as [lon, lat, alt] corners: from where its carrier is drawn
// (`from`), toward where what it jams is drawn (`aim`), just past it. Without an aim the
// status's bearing and reach stand. Drawn each frame from these, the wedge stays on the
// aircraft as it flies between statuses (2026-11-20 user report: the purple wedge stayed
// where the last status left it while the EW UAV flew on).
export function beamFan(from,aim,{half=3,bearing=null,reach=25000}={}){
  if(!from||!finite(from.lat)||!finite(from.lon))return null;
  const here={latitude:from.lat,longitude:from.lon};
  const there=aim&&finite(aim.lat)&&finite(aim.lon)?{latitude:aim.lat,longitude:aim.lon}:null;
  const b=there?bearingDeg(here,there):finite(bearing)?Number(bearing):null;
  if(b===null)return null;
  const r=there?Math.max(1500,distanceM(here,there)*1.08):Number(reach);
  const farAlt=there&&finite(aim.alt)?Number(aim.alt):Number(from.alt)||0;
  return [[from.lon,from.lat,Number(from.alt)||0],
    ...[-half,-half/2,0,half/2,half].map(offset=>{const [x,y]=destination(from.lat,from.lon,b+offset,r);return [x,y,farAlt];})];
}

export class MumtAirLayer{
  // `reduced()` says whether the screen should keep still (the page's motion setting).
  constructor(scene,{onFollow=()=>{},onHover=()=>{},reduced=()=>false}={}){
    Object.assign(this,{scene,C:scene.C,onFollow,onHover,reduced});
    const viewer=scene.viewer;
    this.source=new this.C.CustomDataSource('mumt-air');
    this.effects=new this.C.CustomDataSource('mumt-air-effects');
    this.ready=Promise.all([viewer.dataSources.add(this.source),viewer.dataSources.add(this.effects)]);
    this.primitives=viewer.scene.primitives.add(new this.C.PrimitiveCollection());
    this.aircraft=new Map();
    this.things={threat:new Map(),target:new Map(),jammer:new Map(),shot:new Map(),bearing:new Map(),link:new Map()};
    this.marks={};this.colors={};
    this.speed=1;this.playing=false;this.followed=null;this.hovered=null;this.geoid=0;this.ease=1;this.easing=false;
    this.raf=null;this.last=null;this.closed=false;this.pickAt=0;this.simTime=null;this.status=null;
    this.camera=new MumtCamera(this.C,viewer,{reduced});
    const drawn=id=>this.aircraft.get(id)??this.find(id);
    this.weapons=new MumtWeaponEffects(this.C,viewer,{geoid:()=>this.geoid,aircraft:drawn,launcher:shot=>this.ground?.launch(shot)});
    this.ground=new MumtGroundModels(this.C,viewer,{geoid:()=>this.geoid,effects:this.weapons,aircraft:drawn});
    this.layers={trails:true,coverage:true,jamming:true,links:true,labels:true,bearings:true};
  }
  color(css,alpha=1){
    const key=`${css}|${alpha}`;
    return this.colors[key]??=this.C.Color.fromCssColorString(css).withAlpha(alpha);
  }
  icon(shape,fill){return this.marks[`${shape}|${fill}`]??=mark(shape,fill,'#ffffff');}
  setGeoid(metres){this.geoid=Number.isFinite(metres)?metres:0;}
  setLayers(layers){
    Object.assign(this.layers,layers);
    this.scene.viewer?.scene.requestRender();
  }
  // ---- from a status
  update(status,{speed=1,playing=false}={}){
    if(this.closed)return;
    const now=performance.now();
    this.status=status;this.speed=speed;this.playing=playing;
    const time=Number(status?.run?.simTimeS);
    const rewound=Number.isFinite(time)&&this.simTime!==null&&time<this.simTime-.5;
    if(Number.isFinite(time))this.simTime=time;
    const seen=new Set();
    for(const plane of status?.aircraft??[]){
      if(!finite(plane.latitude)||!finite(plane.longitude))continue;
      seen.add(plane.id);
      const item=this.aircraft.get(plane.id)??this.addAircraft(plane);
      if(rewound){item.trail=[];item.trailTimes=[];item.trailLast=null;item.shown=null;}
      item.target={lat:Number(plane.latitude),lon:Number(plane.longitude),alt:Number(plane.altitude)||0,heading:Number(plane.heading)||0,
        speed:Number(plane.speed)||0,pitch:Number(plane.pitch)||0,roll:Number(plane.roll)||0,at:now};
      if(!item.shown)item.shown={...item.target};
      item.alive=plane.state!=='lost';item.plane=plane;
      item.radar=this.radarFan(plane);
      if(item.radar&&!item.radarEntities)item.radarEntities=this.addRadarFan(item);
    }
    for(const [id,item] of this.aircraft)if(!seen.has(id))this.removeAircraft(id,item);
    this.syncEffects(status,rewound);
    // The weapons first: a site's round leaves its rail before the site's count of rounds is read.
    this.weapons.update(status,{speed,playing,rewound});
    this.ground.update(status,{rewound});
    const floors=[...(status?.threats??[]),...(status?.targets??[])].map(item=>Number(item.altitude)).filter(Number.isFinite);
    if(floors.length)this.weapons.setFloor(Math.min(...floors));
    this.start();
  }
  addAircraft(plane){
    const C=this.C,spec=AIR_MODELS[plane.model]??AIR_MODELS.lowus;
    const css=plane.side==='red'?ROLE_COLORS.bandit:ROLE_COLORS[plane.role]??'#e8f0ed',color=this.color(css);
    const swarm=plane.role==='swarm'||plane.model==='swarm_drone';
    // Enemy aircraft are drawn in red whatever their model.
    const tint=spec.tint??(plane.side==='red'?ROLE_COLORS.bandit:null);
    const item={id:plane.id,spec,tint,color,shown:null,target:null,alive:true,plane,model:null,position:undefined,hpr:new C.HeadingPitchRoll(),
      trail:[],trailTimes:[],trailLast:null,lit:false};
    item.entity=this.source.entities.add({id:`mumt-air-aircraft-${plane.id}`,position:new C.CallbackProperty(()=>item.position,false),
      point:{pixelSize:swarm?5:7,color,outlineColor:this.color(DARK),outlineWidth:1.5,
        show:new C.CallbackProperty(()=>!item.model?.ready,false),disableDepthTestDistance:Number.POSITIVE_INFINITY},
      // An enemy aircraft our sensors do not hold is drawn faint: it is there, but not seen.
      label:{text:plane.callsign??String(plane.id),font:FONT,fillColor:new C.CallbackProperty(()=>!item.alive?this.color('#9aa3a8')
        :item.plane?.side==='red'&&!item.plane?.tracked?this.color(css,.5):color,false),
        show:new C.CallbackProperty(()=>this.layers.labels||item.lit||this.followed===item.id,false),
        outlineColor:this.color(DARK,.92),outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset:new C.Cartesian2(0,swarm?-14:-28),verticalOrigin:C.VerticalOrigin.BOTTOM,disableDepthTestDistance:Number.POSITIVE_INFINITY,
        // The swarm's names only show close in; the fighters' always.
        translucencyByDistance:swarm?new C.NearFarScalar(2.5e4,1,6e4,0):new C.NearFarScalar(8e4,1,2.4e5,.45),
        scale:new C.CallbackProperty(()=>item.lit?1.15:swarm?.85:1,false)}});
    item.trailEntity=this.source.entities.add({polyline:{width:swarm?1.2:2,material:color.withAlpha(.5),
      show:new C.CallbackProperty(()=>this.layers.trails,false),
      positions:new C.CallbackProperty(()=>item.position&&item.trail.length?[...item.trail,item.position]:[],false)}});
    this.aircraft.set(plane.id,item);
    void this.loadModel(item,plane);
    return item;
  }
  async loadModel(item,plane){
    const C=this.C,spec=item.spec;
    try{
      const model=await C.Model.fromGltfAsync({url:spec.uri,scale:spec.scale,minimumPixelSize:spec.pixels,maximumScale:20000,
        forwardAxis:C.Axis.X,upAxis:C.Axis.Y,id:{mumtAirAircraft:plane.id},environmentMapOptions:{enabled:false},
        silhouetteColor:item.color,silhouetteSize:1,incrementallyLoadTextures:true,show:false,
        ...(item.tint?{color:this.color(item.tint),colorBlendMode:C.ColorBlendMode.MIX,colorBlendAmount:.45}:{})});
      if(this.closed||this.aircraft.get(item.id)!==item){model.destroy();return;}
      item.model=this.primitives.add(model);
      this.place(item);
      // Control surfaces and propellers the library records for this model move as it flies
      // (moving_parts.js, 2026-11-20 user request).
      void attachMovingParts(C,model,spec.uri,parts=>{if(item.model===model&&!this.closed)item.parts=parts;});
      // The flame at a jet's nozzles and the blur where a propeller turns (propulsion_effects.js).
      void attachPropulsionEffects(C,this.scene.viewer.scene,model,spec.uri,effects=>{
        if(item.model===model&&!this.closed)item.effects=effects;else effects.destroy();},undefined,this.primitives);
    }catch{/* without the model the aircraft is a dot with its callsign */}
  }
  // An airborne radar's reach ahead of the nose, as offsets from the heading it was measured at,
  // so the fan turns with the aircraft between statuses. A jammer shows as a notch in it.
  radarFan(plane){
    const radar=plane.radar,heading=Number(plane.heading)||0;
    if(!radar?.on||!Array.isArray(radar.coverage)||plane.state==='lost')return null;
    const fan=radar.coverage.filter(pair=>Number(pair?.[1])>0).map(([bearing,range])=>[wrap180(Number(bearing)-heading),Number(range)])
      .sort((a,b)=>a[0]-b[0]);
    return fan.length>=3?fan:null;
  }
  // The arc is what the radar reaches (its notch is the jamming); the two sides back to the
  // aircraft stay faint so six fans do not net the map.
  addRadarFan(item){
    const C=this.C,css=item.plane?.side==='red'?ROLE_COLORS.bandit:ROLE_COLORS[item.plane?.role]??'#e8f0ed';
    const show=new C.CallbackProperty(()=>this.layers.coverage&&Boolean(item.radar)&&item.alive,false);
    return [
      this.source.entities.add({polyline:{width:1.4,material:this.color(css,.6),show,
        positions:new C.CallbackProperty(()=>this.fanArc(item),false)}}),
      this.source.entities.add({polyline:{width:1,material:this.color(css,.16),show,
        positions:new C.CallbackProperty(()=>{const arc=this.fanArc(item);return arc.length?[arc[0],item.position,arc.at(-1)]:[];},false)}}),
    ];
  }
  fanArc(item){
    const C=this.C,s=item.shown,fan=item.radar;
    if(!s||!fan||!item.position)return [];
    // Worked out once a frame, however many lines ask.
    if(item.fanFrame===this.last&&item.fanArc)return item.fanArc;
    const alt=s.alt+this.geoid,points=item.fanPoints??=[];
    fan.forEach(([offset,range],i)=>{const [x,y]=destination(s.lat,s.lon,s.heading+offset,range);
      points[i]=C.Cartesian3.fromDegrees(x,y,alt,undefined,points[i]);});
    points.length=fan.length;
    item.fanFrame=this.last;item.fanArc=[...points];
    return item.fanArc;
  }
  // An airborne jammer's wedge, from its carrier as drawn toward what it jams as drawn, worked
  // out once a frame. A jammer without a carrier on the map stays where the status puts it.
  beamWedge(thing){
    const C=this.C,j=thing.data,cache=thing.cache;
    if(cache.wedgeFrame!==undefined&&cache.wedgeFrame===this.last)return cache.wedge;
    const carrier=j.carrier!==undefined&&j.carrier!==null?this.aircraft.get(j.carrier)??this.find(j.carrier):null,s=carrier?.shown;
    const from=s?{lat:s.lat,lon:s.lon,alt:s.alt}:{lat:Number(j.latitude),lon:Number(j.longitude),alt:Number(j.altitude)||0};
    const fan=beamFan(from,this.aimOf(cache.targetID),{half:cache.half,bearing:cache.bearing,reach:cache.reach});
    cache.wedgeFrame=this.last;
    cache.wedge=fan?new C.PolygonHierarchy(fan.map(([x,y,alt])=>C.Cartesian3.fromDegrees(x,y,alt+this.geoid))):null;
    return cache.wedge;
  }
  // Where what a jammer aims at is drawn: an aircraft where the map has it, a radar site where it stands.
  aimOf(id){
    if(id===undefined||id===null)return null;
    const plane=this.aircraft.get(id)??this.find(id);
    if(plane?.shown)return {lat:plane.shown.lat,lon:plane.shown.lon,alt:plane.shown.alt};
    const site=this.things.threat.get(String(id))?.data;
    return site&&finite(site.latitude)?{lat:Number(site.latitude),lon:Number(site.longitude),alt:Number(site.altitude)||0}:null;
  }
  removeAircraft(id,item){
    this.source.entities.remove(item.entity);this.source.entities.remove(item.trailEntity);
    for(const entity of item.radarEntities??[])this.source.entities.remove(entity);
    item.effects?.destroy();item.effects=null;
    if(item.model)this.primitives.remove(item.model);
    this.aircraft.delete(id);
    if(this.followed===id)this.follow(null);
  }
  extendTrail(item,at){
    const last=item.trailLast,time=this.simTime??0;
    while(item.trailTimes.length&&item.trailTimes[0]<time-TRAIL_S){item.trailTimes.shift();item.trail.shift();}
    if(last){const north=(at.lat-last.lat)*M_PER_DEG,east=(at.lon-last.lon)*M_PER_DEG*Math.cos(at.lat*RAD);
      if(Math.hypot(north,east,at.alt-last.alt)<TRAIL_STEP_M)return;}
    item.trailLast={lat:at.lat,lon:at.lon,alt:at.alt};
    item.trail.push(this.C.Cartesian3.fromDegrees(at.lon,at.lat,at.alt+this.geoid));item.trailTimes.push(time);
    if(item.trail.length>TRAIL_POINTS){item.trail.splice(0,item.trail.length-TRAIL_POINTS);item.trailTimes.splice(0,item.trailTimes.length-TRAIL_POINTS);}
  }
  // ---- threats, targets, jammers, shots and bearing lines
  // One set of entities per id of `kind`: `build(thing)` makes them once, `refresh(thing)`
  // recomputes what their callbacks read whenever the entry comes again.
  sync(kind,items,{key=item=>String(item.id),build,refresh}){
    const map=this.things[kind],seen=new Set();
    for(const item of items){
      const id=key(item);seen.add(id);
      let thing=map.get(id);
      if(!thing){thing={id,data:item,cache:{},entities:[]};map.set(id,thing);refresh(thing);thing.entities=build(thing).filter(Boolean);}
      else{thing.data=item;refresh(thing);}
    }
    for(const [id,thing] of map)if(!seen.has(id)){for(const entity of thing.entities)this.effects.entities.remove(entity);map.delete(id);}
  }
  ring(lat,lon,alt,points){
    const C=this.C;
    return points.map(([bearing,range])=>{const [x,y]=destination(lat,lon,bearing,range);return C.Cartesian3.fromDegrees(x,y,alt+this.geoid);});
  }
  circle(lat,lon,alt,radius,step=5){return this.ring(lat,lon,alt,Array.from({length:Math.round(360/step)+1},(_,i)=>[i*step,radius]));}
  label(text,css,{show,offset=15,far=null}={}){
    const C=this.C;
    return {text,font:'600 10.5px "Segoe UI","Malgun Gothic",sans-serif',
      fillColor:typeof css==='function'?new C.CallbackProperty(css,false):this.color(css),
      outlineColor:this.color(DARK,.92),outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,pixelOffset:new C.Cartesian2(0,offset),
      verticalOrigin:offset?C.VerticalOrigin.TOP:C.VerticalOrigin.CENTER,heightReference:C.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance:Number.POSITIVE_INFINITY,show:show?new C.CallbackProperty(show,false):undefined,
      distanceDisplayCondition:far?new C.DistanceDisplayCondition(0,far):undefined};
  }
  syncEffects(status,rewound=false){
    if(!status)return;
    const C=this.C,add=spec=>this.effects.entities.add(spec),layers=this.layers;
    if(rewound)for(const thing of this.things.shot.values())thing.cache.trail=[];
    // Radars: the site, the detection range in every direction (a notch where it is jammed), the
    // engagement ring, and where the swarm thinks it is, with the error circle.
    // A threat no one knows of yet (a pop-up site before it shows itself) is not drawn.
    this.sync('threat',(status.threats??[]).filter(t=>finite(t.latitude)&&!t.hidden),{
      refresh:thing=>{
        const t=thing.data,cache=thing.cache,ground=Number(t.altitude)||0;
        cache.css=THREAT_COLORS[t.state]??THREAT_COLORS.located;cache.live=t.state!=='destroyed';
        const coverage=t.radar?.on&&Array.isArray(t.radar.coverage)&&t.radar.coverage.length>=8?t.radar.coverage:null;
        const signature=coverage?coverage.map(([,range])=>Math.round(range/25)).join(','):'';
        if(signature!==cache.signature){
          cache.signature=signature;
          const ring=coverage?this.ring(t.latitude,t.longitude,ground+LIFT_M,coverage):null;
          cache.hierarchy=ring?new C.PolygonHierarchy(ring):null;
          cache.outline=ring?[...ring,ring[0]]:null;
        }
        // Where the swarm thinks it is: the circle glides to each new fix rather than hopping.
        const e=t.estimate;
        cache.estimate=e&&finite(e.errorM)&&finite(e.latitude)?{lat:Number(e.latitude),lon:Number(e.longitude),
          alt:(Number(e.altitude)||ground)+40,r:Math.max(20,Number(e.errorM))}:null;
        if(!cache.estimate)cache.estimateShown=null;
        if(cache.engagementFor!==t.engagementRangeM){
          cache.engagementFor=t.engagementRangeM;
          cache.engagement=finite(t.engagementRangeM)?this.circle(t.latitude,t.longitude,ground+LIFT_M,Number(t.engagementRangeM)):null;
        }
      },
      build:thing=>{
        const t=thing.data,cache=thing.cache;
        return [
          add({id:`mumt-air-threat-${t.id}`,position:C.Cartesian3.fromDegrees(t.longitude,t.latitude),
            billboard:{image:new C.CallbackProperty(()=>this.icon('triangle',cache.css),false),heightReference:C.HeightReference.CLAMP_TO_GROUND,
              // Faint up close, where the site's model shows what it is.
              translucencyByDistance:new C.NearFarScalar(2500,.18,9000,1),
              disableDepthTestDistance:Number.POSITIVE_INFINITY,
              color:new C.CallbackProperty(()=>thing.data.state==='unknown'?this.color('#ffffff',.55):C.Color.WHITE,false)},
            label:this.label(t.name??t.type??'',()=>this.color(cache.css),{show:()=>layers.labels&&thing.data.state!=='unknown'})}),
          add({polygon:{hierarchy:new C.CallbackProperty(()=>cache.hierarchy,false),perPositionHeight:true,
            material:new C.ColorMaterialProperty(new C.CallbackProperty(()=>this.color(cache.css,.12),false)),
            show:new C.CallbackProperty(()=>layers.coverage&&cache.live&&Boolean(cache.hierarchy),false)}}),
          add({polyline:{positions:new C.CallbackProperty(()=>cache.outline??[],false),width:1.6,
            material:new C.ColorMaterialProperty(new C.CallbackProperty(()=>this.color(cache.css,.85),false)),
            show:new C.CallbackProperty(()=>layers.coverage&&cache.live&&Boolean(cache.outline),false)}}),
          add({polyline:{positions:new C.CallbackProperty(()=>cache.engagement??[],false),width:1.2,
            material:new C.PolylineDashMaterialProperty({color:new C.CallbackProperty(()=>this.color(cache.css,.7),false),dashLength:14}),
            show:new C.CallbackProperty(()=>layers.coverage&&cache.live&&Boolean(cache.engagement)&&thing.data.state!=='unknown',false)}}),
          add({polyline:{positions:new C.CallbackProperty(()=>this.estimateRing(cache),false),width:2,
            material:new C.PolylineDashMaterialProperty({color:this.color('#f2d55c'),dashLength:10}),
            show:new C.CallbackProperty(()=>cache.live&&Boolean(cache.estimate),false)}}),
        ];
      }});
    // Targets: a diamond, and its name once found. A launcher on the move moves.
    this.sync('target',(status.targets??[]).filter(t=>finite(t.latitude)),{
      refresh:thing=>{
        const t=thing.data;thing.cache.css=TARGET_COLORS[t.state]??TARGET_COLORS.found;
        thing.cache.position=C.Cartesian3.fromDegrees(Number(t.longitude),Number(t.latitude),0,undefined,thing.cache.position);
      },
      build:thing=>{
        const t=thing.data,cache=thing.cache;
        return [add({id:`mumt-air-target-${t.id}`,position:new C.CallbackProperty(()=>cache.position,false),
          billboard:{image:new C.CallbackProperty(()=>this.icon('diamond',cache.css),false),heightReference:C.HeightReference.CLAMP_TO_GROUND,
            translucencyByDistance:new C.NearFarScalar(2000,.18,8000,1),
            disableDepthTestDistance:Number.POSITIVE_INFINITY},
          label:this.label(t.name??t.type??'',()=>this.color(cache.css),{show:()=>layers.labels&&thing.data.state!=='unknown'})})];
      }});
    // Jamming: the EW UAV's beam on a radar, an enemy fighter's beam on our radar, and the
    // ground jammers' GNSS and datalink zones.
    this.sync('jammer',(status.jammers??[]).filter(j=>finite(j.latitude)),{
      refresh:thing=>{
        const j=thing.data,cache=thing.cache;
        cache.on=Boolean(j.on);
        if(!cache.on)return;
        const alt=Number(j.altitude)||0;
        if(j.kind==='radar'){
          // What the status says; the wedge itself is drawn every frame (beamWedge).
          const target=jammed(j,status);
          const bearing=finite(j.bearingDeg)?Number(j.bearingDeg):target?bearingDeg(j,target):null;
          if(bearing===null){cache.on=false;return;}
          Object.assign(cache,{half:Math.max(1.5,(Number(j.beamwidthDeg)||6)/2),bearing,reach:beamReach(j,status),
            targetID:j.targetID??null,wedgeFrame:undefined});
        }else if(finite(j.radiusM)){
          const key=`${Number(j.latitude).toFixed(4)},${Number(j.longitude).toFixed(4)},${j.radiusM}`;
          if(key!==cache.key){
            cache.key=key;cache.zone=this.circle(j.latitude,j.longitude,alt+LIFT_M,Number(j.radiusM));
            cache.position=C.Cartesian3.fromDegrees(j.longitude,j.latitude);
          }
        }
      },
      build:thing=>{
        const j=thing.data,cache=thing.cache;
        if(j.kind==='radar'){
          const css=j.side==='blue'?JAMMER_COLORS.blue:JAMMER_COLORS.red;
          return [add({polygon:{hierarchy:new C.CallbackProperty(()=>this.beamWedge(thing),false),perPositionHeight:true,material:this.color(css,.2),
            show:new C.CallbackProperty(()=>layers.jamming&&cache.on&&Boolean(this.beamWedge(thing)),false)}})];
        }
        const css=j.kind==='gnss'?JAMMER_COLORS.gnss:JAMMER_COLORS.red,word=j.kind==='gnss'?'GPS 재밍':'데이터링크 재밍';
        return [
          add({polyline:{positions:new C.CallbackProperty(()=>cache.zone??[],false),width:1.6,
            material:new C.PolylineDashMaterialProperty({color:this.color(css),dashLength:12}),
            show:new C.CallbackProperty(()=>layers.jamming&&cache.on&&Boolean(cache.zone),false)}}),
          add({position:new C.CallbackProperty(()=>cache.position,false),
            label:this.label(word,css,{show:()=>layers.jamming&&cache.on&&Boolean(cache.position),offset:0,far:1.5e5})}),
        ];
      }});
    this.syncBearings(status,rewound);
    // Shots: a small dot that shows where each weapon is when the map is far out; up close the
    // weapon is its model with flame and smoke, and its end a blast (mumt_weapon_effects.js).
    this.sync('shot',(status.shots??[]).filter(shot=>finite(shot.latitude)&&shot.state==='flying'),{
      refresh:thing=>{
        const s=thing.data,cache=thing.cache;
        cache.css=SHOT_COLORS[s.state]??SHOT_COLORS.flying;
        cache.position=C.Cartesian3.fromDegrees(Number(s.longitude),Number(s.latitude),(Number(s.altitude)||0)+this.geoid);
      },
      build:thing=>{
        const cache=thing.cache;
        return [add({position:new C.CallbackProperty(()=>cache.position,false),
          point:{pixelSize:4,color:new C.CallbackProperty(()=>this.color(cache.css),false),outlineColor:this.color('#ff5a1f'),outlineWidth:1,
            translucencyByDistance:new C.NearFarScalar(2.5e4,0,6e4,1),disableDepthTestDistance:Number.POSITIVE_INFINITY}})];
      }});
  }
  // ---- the swarm's direction finding (see DF at the top)
  syncBearings(status,rewound){
    const time=Number(status?.run?.simTimeS)||0,lines=this.things.bearing,seen=new Set();
    for(const line of status?.bearings??[]){
      if(!finite(line.bearingDeg))continue;
      const plane=(status.aircraft??[]).find(item=>String(item.id)===String(line.from));
      const threat=(status.threats??[]).find(item=>String(item.id)===String(line.threat));
      if(!plane||!finite(plane.latitude)||!threat||!finite(threat.latitude))continue;
      const key=`${line.from}|${line.threat}`;seen.add(key);
      let thing=lines.get(key);
      if(!thing){thing={id:key,cache:{from:line.from,shownNoise:0},entities:[]};lines.set(key,thing);thing.entities=[this.addBearingLine(thing.cache)];}
      const c=thing.cache;
      c.threat={latitude:Number(threat.latitude),longitude:Number(threat.longitude)};c.seenS=time;
      // A new measurement (one a second of the run) adds its noise to the average; the same one
      // seen again in the next status does not.
      if(c.measured!==line.bearingDeg){
        c.noise=dfNoise(c.noise,wrap180(Number(line.bearingDeg)-bearingDeg(plane,c.threat)),Number.isFinite(c.measuredS)?time-c.measuredS:0);
        c.measured=line.bearingDeg;c.measuredS=time;
      }
    }
    for(const [key,thing] of lines){
      if(seen.has(key))continue;
      if(rewound||!(time-thing.cache.seenS<=DF.graceS)){for(const entity of thing.entities)this.effects.entities.remove(entity);lines.delete(key);}
    }
  }
  addBearingLine(c){
    const C=this.C;
    // Fades out over the grace time once it is no longer measured.
    const alpha=()=>{const age=Math.max(0,(this.simTime??0)-(c.seenS??0)),fade=age<=1.5?1:Math.max(0,1-(age-1.5)/(DF.graceS-1.5));
      return Math.round(.6*fade*20)/20;};
    return this.effects.entities.add({polyline:{width:1.2,
      material:new C.ColorMaterialProperty(new C.CallbackProperty(()=>this.color('#f2d55c',alpha()),false)),
      show:new C.CallbackProperty(()=>this.layers.bearings&&alpha()>0,false),
      positions:new C.CallbackProperty(()=>this.bearingLine(c),false)}});
  }
  // From the drone as drawn, toward the emitter turned by the averaged noise, a little past it.
  bearingLine(c){
    const C=this.C,item=this.aircraft.get(c.from)??this.find(c.from),s=item?.shown;
    if(!s||!item.position||!c.threat)return [];
    if(c.frame!==this.last||!c.positions){
      c.frame=this.last;
      const target=Number.isFinite(c.noise)?c.noise:0,step=wrap180(target-c.shownNoise)*this.ease;
      c.shownNoise+=step;
      if(Math.abs(step)>1e-3)this.easing=true;
      const here={latitude:s.lat,longitude:s.lon};
      const reach=Math.min(DF.maxM,Math.max(DF.minM,distanceM(here,c.threat)*DF.length));
      const [x,y]=destination(s.lat,s.lon,bearingDeg(here,c.threat)+c.shownNoise,reach);
      c.far=C.Cartesian3.fromDegrees(x,y,s.alt+this.geoid,undefined,c.far);
      c.positions=[item.position,c.far];
    }
    return c.positions;
  }
  // The estimate's error circle, eased toward the latest fix a little every frame.
  estimateRing(cache){
    const target=cache.estimate;
    if(!target)return [];
    if(cache.estimateFrame!==this.last||!cache.estimateRing){
      cache.estimateFrame=this.last;
      const shown=cache.estimateShown;
      if(!shown||Math.abs(shown.lat-target.lat)*M_PER_DEG>5000)cache.estimateShown={...target};
      else{
        const k=this.ease,before=shown.r;
        shown.lat+=(target.lat-shown.lat)*k;shown.lon+=(target.lon-shown.lon)*k;shown.alt=target.alt;shown.r+=(target.r-shown.r)*k;
        if(Math.abs(before-shown.r)>.5||Math.abs(target.lat-shown.lat)*M_PER_DEG>.5)this.easing=true;
      }
      const s=cache.estimateShown;
      cache.estimateRing=this.circle(s.lat,s.lon,s.alt,s.r,7.5);
    }
    return cache.estimateRing;
  }
  // ---- every frame: aircraft and the datalinks between them
  start(){
    if(this.raf||this.closed)return;
    const loop=time=>{this.raf=null;if(this.closed)return;
      // Lines and circles still gliding in the last render keep the frames coming too, and so
      // does a camera coming in behind an aircraft (after the aircraft has moved this frame).
      const easing=this.easing;this.easing=false;
      const moving=this.tick(time),approaching=this.stepApproach(time);
      this.paintLinks();this.scene.viewer?.scene.requestRender();
      if(moving||approaching||this.playing||easing)this.raf=requestAnimationFrame(loop);};
    this.raf=requestAnimationFrame(loop);
  }
  tick(now=performance.now()){
    const dt=this.last===null?0:Math.min(.1,(now-this.last)/1000);this.last=now;
    const ease=this.ease=dt>0?1-Math.exp(-dt/EASE_S):1;
    let moving=false;
    for(const item of this.aircraft.values()){
      const t=item.target,s=item.shown;
      if(!t||!s)continue;
      // Carried on along its heading between statuses, so a jet doesn't stop and jump.
      const carry=this.playing&&item.alive?Math.min(MAX_CARRY_S,(now-t.at)/1000)*this.speed:0;
      const h=t.heading*RAD,run=t.speed*carry,ground=run*Math.cos(t.pitch*RAD);
      const lat=t.lat+ground*Math.cos(h)/M_PER_DEG,lon=t.lon+ground*Math.sin(h)/(M_PER_DEG*Math.max(.01,Math.cos(t.lat*RAD)));
      const alt=t.alt+run*Math.sin(t.pitch*RAD);
      const jump=Math.abs(lat-s.lat)*M_PER_DEG>8000||Math.abs(lon-s.lon)*M_PER_DEG>8000,k=jump?1:ease;
      if(jump){item.trail=[];item.trailTimes=[];item.trailLast=null;}
      s.lat+=(lat-s.lat)*k;s.lon+=(lon-s.lon)*k;s.alt+=(alt-s.alt)*k;
      s.heading=(s.heading+wrap180(t.heading-s.heading)*k+360)%360;s.pitch+=(t.pitch-s.pitch)*k;s.roll+=(t.roll-s.roll)*k;
      moving||=Math.abs(lat-s.lat)>1e-7||Math.abs(lon-s.lon)>1e-7||Math.abs(wrap180(t.heading-s.heading))>.05;
      this.place(item);
      if(item.parts?.update(dt,s,this.playing&&item.alive))moving=true;
      item.effects?.update(dt,{speed:t.speed,pitch:s.pitch},{alive:item.alive,playing:this.playing,rate:this.speed,show:item.model?.show!==false});
      // The trail is where the aircraft has been drawn, so it never runs ahead of it (2026-11-20
      // user report: from the statuses it was laid out before the aircraft got there).
      if(item.alive)this.extendTrail(item,s);
    }
    // The enemy's moving parts, and weapons, blasts, fire and smoke, on their own clocks.
    if(this.ground.tick(now,dt))moving=true;
    if(this.weapons.tick(now,dt))moving=true;
    return moving;
  }
  place(item){
    const C=this.C,s=item.shown;
    if(!s)return;
    item.position=C.Cartesian3.fromDegrees(s.lon,s.lat,s.alt+this.geoid,undefined,item.position);
    if(!item.model)return;
    item.hpr.heading=(s.heading-90)*RAD;item.hpr.pitch=s.pitch*RAD;item.hpr.roll=s.roll*RAD;
    C.Transforms.headingPitchRollToFixedFrame(item.position,item.hpr,C.Ellipsoid.WGS84,undefined,item.model.modelMatrix);
    if(!item.tint)item.model.color=item.alive?C.Color.WHITE:C.Color.GRAY;
    item.model.silhouetteSize=item.lit||this.followed===item.id?2.6:item.alive?1:0;
    // One shot down falls burning as the weapon effects draw it; this one stays hidden.
    item.model.show=!this.weapons?.downed(item.id);
  }
  // The datalink from each UAV to its fighter, coloured by how well it holds.
  paintLinks(){
    const C=this.C,map=this.things.link,wanted=new Set();
    if(this.layers.links)for(const item of this.aircraft.values()){
      const plane=item.plane,link=plane?.link;
      if(!link||plane.side!=='blue'||!item.alive||!item.position)continue;
      const leader=this.aircraft.get(plane.leaderID)??[...this.aircraft.values()]
        .filter(other=>other.plane?.role==='lead'&&other.plane?.side==='blue'&&other.alive)
        .sort((a,b)=>this.distance(a,item)-this.distance(b,item))[0];
      if(!leader?.position)continue;
      const key=String(item.id);wanted.add(key);
      let thing=map.get(key);
      if(!thing){
        thing={ends:[],state:null};
        thing.entity=this.effects.entities.add({polyline:{width:1.4,positions:new C.CallbackProperty(()=>thing.ends,false)}});
        map.set(key,thing);
      }
      thing.ends=[leader.position,item.position];
      if(thing.state!==link.state){
        thing.state=link.state;
        // The swarm's many links stay faint while they hold; a weak or lost one always shows.
        const css=LINK_COLORS[link.state]??LINK_COLORS.good,faint=plane.role==='swarm';
        thing.entity.polyline.material=link.state==='good'?this.color(css,faint?.2:.4)
          :new C.PolylineDashMaterialProperty({color:this.color(css,.85),dashLength:10});
      }
    }
    for(const [key,thing] of map)if(!wanted.has(key)){this.effects.entities.remove(thing.entity);map.delete(key);}
  }
  distance(a,b){
    const p=a.shown,q=b.shown;
    if(!p||!q)return Infinity;
    return Math.hypot((p.lat-q.lat)*M_PER_DEG,(p.lon-q.lon)*M_PER_DEG*Math.cos(p.lat*RAD));
  }
  // ---- the pointer and the camera
  pick(screen){
    const scene=this.scene.viewer?.scene;
    if(!scene||!screen)return null;
    const picked=scene.pick(new this.C.Cartesian2(screen.x,screen.y),6,6),id=picked?.id;
    if(id?.mumtAirAircraft!==undefined)return {kind:'aircraft',id:String(id.mumtAirAircraft)};
    const ground=id?.mumtGround;
    if(ground&&(ground.kind==='threat'||ground.kind==='target'))return {kind:ground.kind,id:String(ground.id)};
    const name=typeof id?.id==='string'?id.id:typeof id==='string'?id:null;
    const match=name?.match(/^mumt-air-(aircraft|threat|target)-(.+)$/);
    return match?{kind:match[1],id:match[2]}:null;
  }
  find(id){return [...this.aircraft.values()].find(item=>String(item.id)===String(id))??null;}
  hover(screen){
    const now=performance.now();
    if(now-this.pickAt<PICK_EVERY_MS)return;
    this.pickAt=now;
    const hit=screen?this.pick(screen):null,key=hit?`${hit.kind}:${hit.id}`:null;
    if(key!==this.hovered){
      const before=this.hovered;this.hovered=key;
      this.light(before,false);this.light(key,true);
      this.scene.viewer?.scene.requestRender();
    }
    this.onHover(hit,screen);
  }
  light(key,on){
    if(!key?.startsWith('aircraft:'))return;
    const item=this.find(key.slice(9));
    if(!item)return;
    item.lit=on;this.place(item);
  }
  click(screen){
    const hit=this.pick(screen);
    if(hit?.kind==='aircraft'){const item=this.find(hit.id);if(item)this.follow(this.followed===item.id?null:item.id);}
    else if(hit)this.lookAt(hit.kind,hit.id);
    return hit;
  }
  // ---- the camera (mumt_camera.js): every move a flight that eases in and out, never a cut; a
  // followed aircraft approached from where the view was; cuts under reduced motion.
  follow(id){
    const viewer=this.scene.viewer;
    if(!viewer)return;
    const item=id===null||id===undefined?null:this.aircraft.get(id)??this.find(id);
    const before=this.followed===null?null:this.aircraft.get(this.followed);
    this.followed=item?item.id:null;
    if(before)this.place(before);
    if(item)this.place(item);
    this.camera.follow(item?.entity,()=>this.aircraft.get(item.id)===item?item.position:undefined,
      item?chaseOffset(this.C,item.spec.chase,item.shown?.heading):null);
    if(this.camera.approaching)this.start();
    this.onFollow(this.followed);
    viewer.scene.requestRender();
  }
  stepApproach(now){return !this.closed&&this.camera.step(now);}
  // The person took the camera (a drag, the wheel): any flight gives way at once.
  noteUser(){this.camera.noteUser();}
  // Where everything of the scenario is (`kind` 'all'), or only what is still in play ('action'):
  // our aircraft in the air, enemy aircraft our sensors hold, sites and targets known and standing.
  points(kind='all',status=this.status){
    const all=kind==='all',keep=[];
    for(const a of status?.aircraft??[])if(all||(a.state!=='lost'&&a.state!=='done'&&(a.side!=='red'||a.tracked)))keep.push(a);
    for(const t of status?.threats??[])if(!t.hidden&&(all||(t.state!=='unknown'&&t.state!=='destroyed')))keep.push(t);
    for(const t of status?.targets??[])if(all||(t.state!=='unknown'&&t.state!=='destroyed'))keep.push(t);
    return keep.filter(item=>finite(item.latitude)&&finite(item.longitude));
  }
  // Flies to see `points` from a slant, keeping the way the view faces (no needless turn).
  frame(points,{duration=1.4,pitch=-.95}={}){return this.camera.frame(points,{duration,pitch,geoid:this.geoid});}
  // The whole scenario: the round button and a scenario just opened.
  overview({duration=1.4}={}){
    if(!this.status)return false;
    this.follow(null);
    return this.frame(this.points('all'),{duration});
  }
  // Brings a radar site or a target into view from the south, a little above.
  lookAt(kind,id){
    const C=this.C,viewer=this.scene.viewer;
    const entry=(kind==='threat'?this.status?.threats:this.status?.targets)?.find(item=>String(item.id)===String(id));
    if(!viewer||!entry||!finite(entry.latitude))return false;
    this.follow(null);
    const ground=Number(entry.altitude)||0;
    // Glides there from where the view is (mumt_camera.js), so the frames keep coming meanwhile.
    const going=this.camera.visit(C.Cartesian3.fromDegrees(Number(entry.longitude),Number(entry.latitude),ground+this.geoid),
      {range:kind==='threat'?26000:9000});
    if(this.camera.approaching)this.start();
    return going;
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    if(this.raf)cancelAnimationFrame(this.raf);
    this.camera.stop();
    this.weapons.close();this.ground.close();
    const viewer=this.scene.viewer;
    if(viewer&&!viewer.isDestroyed()){
      viewer.trackedEntity=undefined;
      viewer.dataSources.remove(this.source,true);viewer.dataSources.remove(this.effects,true);
      viewer.scene.primitives.remove(this.primitives);
    }
  }
}
