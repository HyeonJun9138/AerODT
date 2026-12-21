// The moving part of the MUMT map (mumt_scene.js): the aircraft, their camera footprints and the
// ground targets of a run, drawn from the run's status a few times a second and moved smoothly in
// between. Between two statuses each aircraft is carried on along its own velocity at the run's
// speed; the status always wins.
//
// The aircraft are the library's models drawn as models (as the UAM map draws its aircraft):
// each faces where it flies, the helicopters' main rotors turn while the run plays, and the
// pointer is answered: a model under it lights up and the page is told (a card), a click follows
// it close up. Display only; nothing here feeds the run.
//
// The camera moves as FighterSim's does (mumt_camera.js, 2026-11-20 user request): flights that
// ease in and out, an approach that flies in behind an aircraft before following it, cuts under
// reduced motion. Tracks are laid where the aircraft has been drawn, never ahead of it.
//
// The ground targets stand as models (mumt_ground_models.js: tank, APC, rocket launcher, howitzer,
// AA gun, infantry). The run destroys a target as the LAH fires and does not fly the round, so the
// map flies it (mumt_weapon_effects.js strike): from the LAH that attacked, the weapon DSS_KU's
// planner chose for that target type, and the target is shown destroyed once it arrives.
import {ASSUMED_RADPS,RotorSpin} from './rotor_spin.js';
import {MumtCamera,chaseOffset} from './mumt_camera.js';
import {attachMovingParts} from './moving_parts.js';
import {MumtGroundModels} from './mumt_ground_models.js';
import {MumtWeaponEffects} from './mumt_weapon_effects.js';

const RAD=Math.PI/180;
// LAH: NASA's quiet single-main-rotor helicopter (public domain, +X forward, metres, one main
// rotor node). UAV: a Global Hawk as DSS_KU drew it, now the library's own RQ-4 in service grey
// (+X forward, metres, its published 39.9 m span; build_mumt_uav_models.py, 2026-11-20 user
// request for realistic models). `chase` is where the camera sits when following, metres
// east/north/up of the aircraft.
export const AIRCRAFT_MODELS=Object.freeze({
  lah:{folder:'/visual-assets/aircraft/civilian/nasa_qsmr/',forward:'X',scale:1.6,chase:[-55,-75,32]},
  uav:{folder:'/visual-assets/aircraft/military/rq4_global_hawk/',forward:'X',scale:1,chase:[-120,-160,70]},
});
// The LAH as DSS_KU drew it: its UH-60 (+X forward, metres), when this computer keeps the file
// (the page is told where). Main rotor about its shaft, tail rotor about its 20° canted shaft,
// three times as fast, as DSS_KU turned them.
export const UH60=Object.freeze({forward:'X',scale:1,chase:[-60,-82,34],
  rotors:Object.freeze([{node:'UH60_MainRotor',axis:[0,1,0],turn:-1},
    {node:'UH60_TailRotor',axis:[0,-Math.sin(Math.PI/9),-Math.cos(Math.PI/9)],turn:3}])});
// How fast the blades are drawn turning: legible on a 60 Hz display, not the real rate.
const ROTOR_TURNS_PER_S=3;
// Rotors turned about any shaft: each node's authored matrix with the turn added, never the last
// frame's result with more added.
class NodeSpin{
  constructor(C,model,rotors){
    this.C=C;this.angle=0;
    this.parts=rotors.map(rotor=>{
      const node=model.getNode?.(rotor.node);
      if(!node)return null;
      return {node,turn:rotor.turn,axis:C.Cartesian3.normalize(new C.Cartesian3(...rotor.axis),new C.Cartesian3()),
        authored:C.Matrix4.clone(node.originalMatrix??node.matrix),q:new C.Quaternion(),m3:new C.Matrix3(),out:new C.Matrix4()};
    }).filter(Boolean);
  }
  advance(dt){
    if(!this.parts.length||!(dt>0))return false;
    const C=this.C;
    this.angle=(this.angle+dt*ROTOR_TURNS_PER_S*2*Math.PI)%(2*Math.PI);
    for(const part of this.parts){
      C.Quaternion.fromAxisAngle(part.axis,this.angle*part.turn,part.q);
      part.node.matrix=C.Matrix4.multiplyByMatrix3(part.authored,C.Matrix3.fromQuaternion(part.q,part.m3),part.out);
    }
    return true;
  }
  detach(){for(const part of this.parts)part.node.matrix=part.authored;this.parts=[];}
}
const EASE_S=.12;
const MAX_CARRY_S=.6;
// The track behind each aircraft: a point every TRAIL_STEP_M flown, the last TRAIL_POINTS of them.
const TRAIL_STEP_M=40;
const TRAIL_POINTS=240;
const M_PER_DEG=111320;
const MIN_PIXELS=44;
const PICK_EVERY_MS=90;
const wrap180=a=>((a+540)%360)-180;
// DSS_KU's planner's weapon for a target type (runtime/mumt/run.py ATTACK_WEAPON_FOR_TARGET_TYPE:
// 1 rocket, 2 guided missile, 3 gun) and how the map draws it: the round and how many.
const STRIKE_WEAPON=Object.freeze({1:2,2:2,3:1,4:1,5:2,6:3});
export const STRIKE_LOOKS=Object.freeze({1:{kind:'ROCKET70',count:4,gapS:.35},2:{kind:'ATGM',count:1},3:{kind:'GUN20',count:9,gapS:.09}});
// Who fired: the aircraft the run names for the attack if it carries weapons (an LAH), else the
// nearest LAH still flying. Null when there is none.
export function striker(target,aircraft){
  const lah=[...aircraft.values()].filter(item=>!item.unmanned&&item.alive&&item.shown);
  const named=[target?.assignedTo,target?.watcher?.aircraftID,target?.trackedBy].map(Number).find(id=>lah.some(item=>item.id===id));
  if(named!==undefined)return lah.find(item=>item.id===named);
  const c=target?.coordinate??{};
  if(!Number.isFinite(c.latitude))return null;
  const far=item=>Math.hypot(item.shown.lat-c.latitude,(item.shown.lon-c.longitude)*Math.cos(c.latitude*RAD));
  return lah.sort((a,b)=>far(a)-far(b))[0]??null;
}
// Ground target marks: one round mark per state, drawn once and reused.
function targetMark(state){
  const size=28,c=size/2,canvas=globalThis.document?.createElement?.('canvas');
  if(!canvas)return undefined;
  canvas.width=canvas.height=size;
  const g=canvas.getContext('2d');
  if(!g)return undefined;
  g.lineWidth=2.4;
  g.beginPath();g.arc(c,c,9,0,Math.PI*2);
  g.fillStyle=state==='hidden'?'rgba(20,24,26,.35)':state==='destroyed'?'rgba(70,74,78,.85)':'rgba(255,77,77,.9)';
  g.fill();g.strokeStyle=state==='hidden'?'rgba(255,120,120,.75)':state==='destroyed'?'#b8bec2':'#fff';g.stroke();
  if(state==='destroyed'){g.beginPath();g.moveTo(c-5,c-5);g.lineTo(c+5,c+5);g.moveTo(c+5,c-5);g.lineTo(c-5,c+5);g.strokeStyle='#e9eef0';g.stroke();}
  else if(state==='found'){g.beginPath();g.arc(c,c,3.2,0,Math.PI*2);g.fillStyle='#fff';g.fill();}
  return canvas;
}

export class MumtRunLayer{
  // `models` is {lah: url} for display models this computer keeps (the UH-60), or {}. `reduced()`
  // says whether the screen should keep still (the page's motion setting).
  constructor(scene,{colors={},names={},targetNames={},models={},onFollow=()=>{},onHover=()=>{},fetch=(...args)=>globalThis.fetch(...args),
    reduced=()=>false}={}){
    Object.assign(this,{scene,C:scene.C,colors,names,targetNames,models,onFollow,onHover,fetch,reduced});
    const viewer=scene.viewer;
    this.source=new this.C.CustomDataSource('mumt-run');
    this.ready=viewer.dataSources.add(this.source);
    this.primitives=viewer.scene.primitives.add(new this.C.PrimitiveCollection());
    this.aircraft=new Map();this.targets=new Map();this.marks={};this.rotorSpecs=new Map();
    this.geoid=0;this.speed=1;this.playing=false;this.followed=null;this.hovered=null;
    this.raf=null;this.last=null;this.closed=false;this.pickAt=0;this.pointer=null;
    this.camera=new MumtCamera(this.C,viewer,{reduced});
    const drawn=id=>this.aircraft.get(Number(id))??null;
    this.weapons=new MumtWeaponEffects(this.C,viewer,{geoid:()=>this.geoid,aircraft:drawn});
    this.ground=new MumtGroundModels(this.C,viewer,{geoid:()=>this.geoid,effects:this.weapons,aircraft:drawn});
    this.destroyedSeen=new Map();
    this.layers={labels:true,footprints:true,targets:true,trails:true};
    this.simTime=null;
  }
  setGeoid(metres){this.geoid=Number.isFinite(metres)?metres:0;}
  // What is drawn: {labels, footprints, targets, trails} (the page's 시각화 tool).
  setLayers(layers){
    Object.assign(this.layers,layers);
    for(const item of this.aircraft.values()){item.entity.label.show=this.layers.labels;item.trailEntity.show=this.layers.trails;this.showFootprint(item);}
    for(const item of this.targets.values())item.entity.show=this.layers.targets;
    this.ground.setShow(this.layers.targets);
    this.scene.viewer?.scene.requestRender();
  }
  // ---- from a status
  update(status,{speed=1,playing=false}={}){
    if(this.closed)return;
    const now=performance.now();
    this.speed=speed;this.playing=playing;
    // A run taken back to its start (or another run) starts its tracks again.
    const time=Number(status?.run?.simTimeS);
    const rewound=Number.isFinite(time)&&this.simTime!==null&&time<this.simTime-.5;
    if(rewound)for(const item of this.aircraft.values())item.trail=[];
    if(Number.isFinite(time))this.simTime=time;
    const seen=new Set();
    for(const agent of status?.agentStateList??[]){
      const id=Number(agent.aircraftID),c=agent.coordinate??{};
      if(!Number.isFinite(c.latitude)||!Number.isFinite(c.longitude))continue;
      seen.add(id);
      const item=this.aircraft.get(id)??this.addAircraft(id,Boolean(agent.isUnmanned));
      const v=agent.velocity??{},a=agent.attitude??{};
      item.target={lat:c.latitude,lon:c.longitude,alt:Number(c.altitude)||0,heading:Number(v.heading)||0,
        speed:Number(v.speed)||0,pitch:Number(a.pitch)||0,roll:Number(a.roll)||0,at:now};
      if(!item.shown)item.shown={...item.target};
      item.alive=Number(agent.health??1)!==2;item.phase=agent.phase??null;
      const corners=agent.unmannedInfo?.sensorInfo?.footprintCornerList;
      item.footprint=Array.isArray(corners)&&corners.length>=3?corners.map(p=>this.C.Cartesian3.fromDegrees(p.longitude,p.latitude,(Number(p.altitude)||0)+this.geoid+4)):null;
      this.showFootprint(item);
    }
    for(const [id,item] of this.aircraft)if(!seen.has(id))this.removeAircraft(id,item);
    this.updateTargets(status?.targetList??[]);
    // The targets as models, a strike flown to each the run has just destroyed, and its burnt-out
    // look held until that strike arrives.
    this.weapons.update(status,{speed,playing,rewound});
    this.strikes(status?.targetList??[],rewound);
    this.ground.updateMission(status?.targetList??[],{rewound,held:target=>this.weapons.inbound(`mission:${target.targetID}`)});
    this.start();
  }
  strikes(list,rewound){
    const C=this.C;
    if(rewound)this.destroyedSeen.clear();
    for(const target of list){
      const id=Number(target.targetID),destroyed=Boolean(Number(target.isDestroyed));
      const before=this.destroyedSeen.get(id);
      this.destroyedSeen.set(id,destroyed);
      // Only a target seen standing and now destroyed: one destroyed before the page opened is not struck again.
      if(!destroyed||before!==false)continue;
      const from=striker(target,this.aircraft),c=target.coordinate??{};
      if(!from?.position||!Number.isFinite(c.latitude))continue;
      const ground=this.scene.viewer?.scene.globe.getHeight(C.Cartographic.fromDegrees(c.longitude,c.latitude));
      const to=C.Cartesian3.fromDegrees(c.longitude,c.latitude,(Number.isFinite(ground)?ground:(Number(c.altitude)||0)+this.geoid)+1.5);
      const look=STRIKE_LOOKS[STRIKE_WEAPON[Number(target.targetType)]??2];
      // Off the LAH's stub wing, a little below and beside the fuselage.
      const under=C.Cartesian3.add(from.position,C.Cartesian3.multiplyByScalar(
        C.Ellipsoid.WGS84.geodeticSurfaceNormal(from.position,new C.Cartesian3()),-1.2,new C.Cartesian3()),new C.Cartesian3());
      this.weapons.strike({key:`mission:${id}`,from:under,to,...look});
    }
  }
  showFootprint(item){const show=Boolean(item.footprint)&&this.layers.footprints;item.footprintEntity.show=show;item.footprintEdge.show=show;}
  extendTrail(item,at){
    const C=this.C,last=item.trailLast;
    if(last){
      const north=(at.lat-last.lat)*M_PER_DEG,east=(at.lon-last.lon)*M_PER_DEG*Math.cos(at.lat*RAD);
      if(Math.hypot(north,east,at.alt-last.alt)<TRAIL_STEP_M)return;
    }
    item.trailLast={lat:at.lat,lon:at.lon,alt:at.alt};
    item.trail.push(C.Cartesian3.fromDegrees(at.lon,at.lat,at.alt+this.geoid));
    if(item.trail.length>TRAIL_POINTS)item.trail.splice(0,item.trail.length-TRAIL_POINTS);
  }
  addAircraft(id,unmanned){
    const C=this.C,kind=unmanned?'uav':'lah',color=C.Color.fromCssColorString(this.colors[id]??'#e8f0ed');
    const spec=kind==='lah'&&this.models.lah?{...UH60,url:this.models.lah}:AIRCRAFT_MODELS[kind];
    const item={id,unmanned,kind,spec,color,shown:null,target:null,footprint:null,alive:true,phase:null,
      position:undefined,orientation:undefined,model:null,spin:null,hpr:new C.HeadingPitchRoll(),trail:[],trailLast:null};
    // The track flown, ending at the aircraft as drawn now.
    // In the aircraft's own colour, half see-through: a glow would draw a white core that reads as
    // a line in the sky.
    item.trailEntity=this.source.entities.add({show:this.layers.trails,polyline:{width:2,
      positions:new C.CallbackProperty(()=>item.position&&item.trail.length?[...item.trail,item.position]:[],false),
      material:color.withAlpha(.5)}});
    // The entity carries the name, the camera's hold when following, and the footprint.
    item.entity=this.source.entities.add({id:`mumt-aircraft-${id}`,position:new C.CallbackProperty(()=>item.position,false),
      label:{text:this.names[id]??`#${id}`,font:'600 11px "Segoe UI","Malgun Gothic",sans-serif',fillColor:color,show:this.layers.labels,
        outlineColor:C.Color.fromCssColorString('#0d1312').withAlpha(.92),outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset:new C.Cartesian2(0,-30),verticalOrigin:C.VerticalOrigin.BOTTOM,disableDepthTestDistance:Number.POSITIVE_INFINITY,
        translucencyByDistance:new C.NearFarScalar(6e4,1,1.6e5,.35)}});
    item.footprintEntity=this.source.entities.add({show:false,polygon:{hierarchy:new C.CallbackProperty(()=>new C.PolygonHierarchy(item.footprint??[]),false),
      perPositionHeight:true,material:color.withAlpha(.22)}});
    item.footprintEdge=this.source.entities.add({show:false,polyline:{positions:new C.CallbackProperty(()=>item.footprint?[...item.footprint,item.footprint[0]]:[],false),
      width:1.5,material:color.withAlpha(.9)}});
    this.aircraft.set(id,item);
    item.loading=this.loadModel(item);
    return item;
  }
  // Resolves once every aircraft's model is in (or has failed): the heavy part of opening a plan is
  // done, so a camera flight started now does not stutter.
  settled(){return Promise.all([...this.aircraft.values()].map(item=>item.loading));}
  async loadModel(item){
    const C=this.C,spec=item.spec;
    try{
      const model=await C.Model.fromGltfAsync({url:spec.url??`${spec.folder}model.glb`,scale:spec.scale,minimumPixelSize:MIN_PIXELS,maximumScale:20000,
        forwardAxis:C.Axis[spec.forward],upAxis:C.Axis.Y,id:{mumtAircraft:item.id},environmentMapOptions:{enabled:false},
        silhouetteColor:item.color,silhouetteSize:1,incrementallyLoadTextures:true,show:false});
      if(this.closed||!this.aircraft.has(item.id)){model.destroy();return;}
      item.model=this.primitives.add(model);
      if(item.kind==='lah'){
        // The UH-60 names its rotor nodes; the library's helicopter records them in its asset.json.
        const rotors=spec.rotors?null:await this.rotorSpec(spec.folder);
        const attach=()=>{
          if(item.spin||this.closed)return;
          if(spec.rotors){const spin=new NodeSpin(C,model,spec.rotors);if(spin.parts.length)item.spin=spin;}
          else if(rotors){const spin=new RotorSpin(C,rotors);if(spin.attach(model))item.spin=spin;}
        };
        if(model.ready)attach();else model.readyEvent?.addEventListener(attach);
      }else{
        // The UAV's control surfaces and engine fan move as it flies (moving_parts.js, 2026-11-20).
        const url=spec.url??`${spec.folder}model.glb`;
        void attachMovingParts(C,model,url,parts=>{if(item.model===model&&!this.closed)item.parts=parts;},this.fetch);
      }
      this.place(item);
    }catch{/* a model that will not load leaves the name and the footprint */}
  }
  // The library's record of which nodes are rotors (asset.json), read once per model.
  rotorSpec(folder){
    if(!this.rotorSpecs.has(folder))this.rotorSpecs.set(folder,this.fetch(`${folder}asset.json`,{cache:'force-cache'})
      .then(response=>response.ok?response.json():null).then(asset=>asset?.rotors??null).catch(()=>null));
    return this.rotorSpecs.get(folder);
  }
  removeAircraft(id,item){
    this.source.entities.remove(item.entity);this.source.entities.remove(item.footprintEntity);this.source.entities.remove(item.footprintEdge);
    this.source.entities.remove(item.trailEntity);
    if(item.model)this.primitives.remove(item.model);
    item.spin?.detach?.();this.aircraft.delete(id);
    if(this.followed===id)this.follow(null);
  }
  updateTargets(list){
    const C=this.C,seen=new Set();
    for(const target of list){
      const id=Number(target.targetID),c=target.coordinate??{};
      if(!Number.isFinite(c.latitude)||!Number.isFinite(c.longitude))continue;
      seen.add(id);
      const destroyed=Boolean(Number(target.isDestroyed)),state=destroyed?'destroyed':target.detected?'found':'hidden';
      let item=this.targets.get(id);
      if(!item){
        item={entity:this.source.entities.add({id:`mumt-target-${id}`,show:this.layers.targets,position:C.Cartesian3.fromDegrees(c.longitude,c.latitude),
          billboard:{heightReference:C.HeightReference.CLAMP_TO_GROUND,disableDepthTestDistance:Number.POSITIVE_INFINITY,
            verticalOrigin:C.VerticalOrigin.CENTER,scaleByDistance:new C.NearFarScalar(2e3,1.15,8e4,.7),
            // Faint up close, where the target's model shows what it is.
            translucencyByDistance:new C.NearFarScalar(900,.2,4000,1)},
          label:{text:this.targetNames[target.targetType]??'',font:'600 10.5px "Segoe UI","Malgun Gothic",sans-serif',fillColor:C.Color.fromCssColorString('#ffd9d9'),
            outlineColor:C.Color.fromCssColorString('#0d1312').withAlpha(.92),outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset:new C.Cartesian2(0,15),verticalOrigin:C.VerticalOrigin.TOP,heightReference:C.HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance:Number.POSITIVE_INFINITY,show:false,distanceDisplayCondition:new C.DistanceDisplayCondition(0,4e4)}}),
          state:null,lon:null,lat:null,type:target.targetType};
        this.targets.set(id,item);
      }
      if(item.lon!==c.longitude||item.lat!==c.latitude){item.entity.position=C.Cartesian3.fromDegrees(c.longitude,c.latitude);item.lon=c.longitude;item.lat=c.latitude;
        item.altitude=Number(c.altitude)||null;}
      if(item.state!==state){
        item.state=state;
        this.marks[state]??=targetMark(state);
        item.entity.billboard.image=this.marks[state];
        item.entity.label.show=state!=='hidden';
      }
    }
    for(const [id,item] of this.targets)if(!seen.has(id)){this.source.entities.remove(item.entity);this.targets.delete(id);}
  }
  // ---- every frame
  start(){
    if(this.raf||this.closed)return;
    const loop=time=>{this.raf=null;if(this.closed)return;
      // A camera coming in behind an aircraft keeps the frames coming (after the aircraft moved).
      const moving=this.tick(time),approaching=this.camera.step(time);this.scene.viewer?.scene.requestRender();
      if(moving||approaching||this.playing)this.raf=requestAnimationFrame(loop);};
    this.raf=requestAnimationFrame(loop);
  }
  tick(now=performance.now()){
    const dt=this.last===null?0:Math.min(.1,(now-this.last)/1000);this.last=now;
    const ease=dt>0?1-Math.exp(-dt/EASE_S):1;
    let moving=false;
    for(const item of this.aircraft.values()){
      const t=item.target,s=item.shown;
      if(!t||!s)continue;
      // Where the aircraft is now: the last status carried on along its velocity.
      const carry=this.playing?Math.min(MAX_CARRY_S,(now-t.at)/1000)*this.speed:0;
      const h=t.heading*RAD,dist=t.speed*carry,lat=t.lat+dist*Math.cos(h)/M_PER_DEG,
        lon=t.lon+dist*Math.sin(h)/(M_PER_DEG*Math.max(.01,Math.cos(t.lat*RAD)));
      const jump=Math.abs(lat-s.lat)*M_PER_DEG>4000||Math.abs(lon-s.lon)*M_PER_DEG>4000;
      const k=jump?1:ease;
      if(jump){item.trail=[];item.trailLast=null;}
      s.lat+=(lat-s.lat)*k;s.lon+=(lon-s.lon)*k;s.alt+=(t.alt-s.alt)*k;
      s.heading=(s.heading+wrap180(t.heading-s.heading)*k+360)%360;s.pitch+=(t.pitch-s.pitch)*k;s.roll+=(t.roll-s.roll)*k;
      moving||=Math.abs(lat-s.lat)>1e-7||Math.abs(lon-s.lon)>1e-7||Math.abs(wrap180(t.heading-s.heading))>.05;
      this.place(item);
      // The track is where the aircraft has been drawn: from the statuses it ran ahead of it.
      if(item.alive)this.extendTrail(item,s);
      // The main rotor turns while the run plays and the helicopter is whole.
      if(item.spin&&this.playing&&item.alive&&item.spin.advance(dt,ASSUMED_RADPS,0,true))moving=true;
      if(item.parts?.update(dt,s,this.playing&&item.alive))moving=true;
    }
    if(this.ground.tick(now))moving=true;
    if(this.weapons.tick(now))moving=true;
    return moving;
  }
  place(item){
    const C=this.C,s=item.shown;
    if(!s)return;
    item.position=C.Cartesian3.fromDegrees(s.lon,s.lat,s.alt+this.geoid,undefined,item.position);
    if(!item.model)return;
    // Models face +X once their file's forward axis is given: a compass heading is that heading less 90°.
    item.hpr.heading=(s.heading-90)*RAD;item.hpr.pitch=s.pitch*RAD;item.hpr.roll=s.roll*RAD;
    C.Transforms.headingPitchRollToFixedFrame(item.position,item.hpr,C.Ellipsoid.WGS84,undefined,item.model.modelMatrix);
    item.model.color=item.alive?C.Color.WHITE:C.Color.GRAY;
    item.model.show=true;
  }
  // ---- the pointer: what is under it, lit up; a click follows an aircraft
  pick(screen){
    const scene=this.scene.viewer?.scene;
    if(!scene||!screen)return null;
    const picked=scene.pick(new this.C.Cartesian2(screen.x,screen.y),6,6);
    const id=picked?.id;
    if(id?.mumtAircraft!==undefined)return {kind:'aircraft',id:Number(id.mumtAircraft)};
    if(id?.mumtGround?.kind==='mission_target')return {kind:'target',id:Number(id.mumtGround.id)};
    const name=typeof id?.id==='string'?id.id:typeof id==='string'?id:null;
    const match=name?.match(/^mumt-(aircraft|target)-(\d+)$/);
    return match?{kind:match[1],id:Number(match[2])}:null;
  }
  hover(screen){
    const now=performance.now();
    this.pointer=screen;
    if(now-this.pickAt<PICK_EVERY_MS)return;
    this.pickAt=now;
    const hit=screen?this.pick(screen):null;
    const key=hit?`${hit.kind}:${hit.id}`:null;
    if(key!==this.hovered){
      const before=this.hovered;this.hovered=key;
      this.light(before,false);this.light(key,true);
      this.scene.viewer?.scene.requestRender();
    }
    this.onHover(hit,screen);
  }
  light(key,on){
    if(!key)return;
    const [kind,id]=key.split(':');
    if(kind==='aircraft'){const item=this.aircraft.get(Number(id));if(item?.model)item.model.silhouetteSize=on?2.6:1;
      if(item)item.entity.label.scale=on?1.18:1;}
    else{const item=this.targets.get(Number(id));if(item){item.entity.billboard.scale=on?1.35:1;item.entity.label.show=on||item.state!=='hidden';}}
  }
  click(screen){
    const hit=this.pick(screen);
    if(hit?.kind==='aircraft'){this.follow(this.followed===hit.id?null:hit.id);return hit;}
    if(hit?.kind==='target'){this.lookAtTarget(hit.id);return hit;}
    return null;
  }
  // Following: the camera flies in behind the aircraft (as it heads now), close enough to see it
  // and where it looks, and holds there.
  follow(id){
    const viewer=this.scene.viewer;
    if(!viewer)return;
    const item=id===null||id===undefined?null:this.aircraft.get(Number(id));
    this.followed=item?item.id:null;
    if(item)this.place(item);
    this.camera.follow(item?.entity,()=>this.aircraft.get(item.id)===item?item.position:undefined,
      item?chaseOffset(this.C,item.spec.chase,item.shown?.heading):null);
    if(this.camera.approaching)this.start();
    this.onFollow(this.followed);
    viewer.scene.requestRender();
  }
  // A target: flown to, from the way the view faces, a little above the ground it stands on.
  lookAtTarget(id){
    const C=this.C,item=this.targets.get(Number(id)),viewer=this.scene.viewer;
    if(!item||!viewer||!Number.isFinite(item.lon))return;
    if(this.followed!==null)this.follow(null);
    const ground=viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(item.lon,item.lat))??item.altitude??0;
    // Glides there from where the view is (mumt_camera.js), so the frames keep coming meanwhile.
    this.camera.visit(C.Cartesian3.fromDegrees(item.lon,item.lat,ground),{pitch:-.65,range:1800});
    if(this.camera.approaching)this.start();
  }
  // Flies to see `points` ({latitude, longitude, altitude}); the page's director and round button.
  frame(points,options={}){return this.camera.frame(points,{geoid:this.geoid,...options});}
  // Where the aircraft are now, for the director.
  aircraftPoints(ids=null){
    return [...this.aircraft.values()].filter(item=>item.shown&&item.alive&&(ids===null||ids.has(item.id)))
      .map(item=>({latitude:item.shown.lat,longitude:item.shown.lon,altitude:item.shown.alt}));
  }
  // The person took the camera (a drag, the wheel): any flight gives way at once.
  noteUser(){this.camera.noteUser();}
  close(){
    if(this.closed)return;
    this.closed=true;
    if(this.raf)cancelAnimationFrame(this.raf);
    this.camera.stop();
    this.weapons.close();this.ground.close();
    for(const item of this.aircraft.values())item.spin?.detach?.();
    const viewer=this.scene.viewer;
    if(viewer&&!viewer.isDestroyed()){viewer.trackedEntity=undefined;viewer.dataSources.remove(this.source,true);viewer.scene.primitives.remove(this.primitives);}
  }
}
