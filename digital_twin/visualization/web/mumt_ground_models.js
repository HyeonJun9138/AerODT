// The enemy on the ground, as 3D models from the library (ground/military, built by
// build_mumt_threat_models.py, build_mumt_target_models.py and build_mumt_ground_force_models.py):
// the air-defence sites, the launchers and positions that are targets, the ground jammers, and
// the MissionSim targets. Each stands on the ground where the run puts it.
//
// The parts the library records for a model (asset.json `ground_parts`) move with what the run
// says: a radar sweeps while it emits and swings onto the aircraft its site is firing at, a
// launcher turns and raises its rails toward that aircraft, a round leaves its rail (and the
// missile is drawn from there, mumt_weapon_effects.js) as the run spends a missile, a ballistic
// missile is raised while its launcher stands still. Destroyed equipment is drawn burnt out with
// fire and smoke over it; a site whose radar was knocked out (suppressed) has its antenna askew and
// burning. Display only: angles and rates are for the eye.
//
// A part is written as its authored matrix with the movement added, never last frame's result
// with more added, so nothing drifts (as moving_parts.js does for aircraft).

const RAD=Math.PI/180;
const M_PER_DEG=111320;
const BASE='/visual-assets/ground/military/';
const EASE_S=.6;                                  // a moving launcher eases between statuses
const RATE=Object.freeze({train:45,elevate:22,erect:9,track:60});   // deg/s
const ENGAGE_HOLD_S=12;                           // a launcher stays on its target this long after a launch
const CHARRED='#161514';
const SITE_JAMMER_M=Object.freeze([95,-70]);       // a site's jammer truck: north, east of the site (m)

// Visual id -> how big it is drawn at least (px) and how far a fire spreads over it.
export const GROUND_MODELS=Object.freeze({
  sam_site_a_like:{pixels:22,fire:1.6},sam_site_b_like:{pixels:24,fire:1.8},sam_battery_c_like:{pixels:22,fire:1.5},
  manpads_team_like:{pixels:10,fire:.35},tel_ballistic_like:{pixels:18,fire:1.1},lra_gun_like:{pixels:18,fire:1.1},
  lra_mrl_like:{pixels:18,fire:1.1},command_post_like:{pixels:20,fire:1.4},gnss_jammer_like:{pixels:14,fire:.8},
  datalink_jammer_like:{pixels:14,fire:.8},tank_like:{pixels:14,fire:.8},apc_like:{pixels:14,fire:.8},
  mrl_truck_like:{pixels:14,fire:.8},howitzer_like:{pixels:14,fire:.8},aa_gun_like:{pixels:12,fire:.6},
  infantry_squad_like:{pixels:10,fire:.3},
});
// What a run's type is drawn as when its status does not name a model (digital_twin/contracts:
// mumt_air.py THREAT_TYPES, TARGET_TYPES, JAMMER_KINDS; mumt.py TARGET_TYPES).
export const THREAT_VISUALS=Object.freeze({'SAM-A':'sam_site_a_like','SAM-B':'sam_site_b_like','SAM-C':'sam_battery_c_like','SAM-P':'manpads_team_like'});
export const TARGET_VISUALS=Object.freeze({TEL:'tel_ballistic_like',LRA:'lra_gun_like',CP:'command_post_like'});
export const JAMMER_VISUALS=Object.freeze({gnss:'gnss_jammer_like',datalink:'datalink_jammer_like'});
export const MISSION_TARGET_VISUALS=Object.freeze({1:'tank_like',2:'apc_like',3:'mrl_truck_like',4:'howitzer_like',5:'aa_gun_like',6:'infantry_squad_like'});

const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
const wrap180=a=>((a+540)%360)-180;
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
// A steady small turn per id, so sites laid out alike do not all face exactly the same way.
export function jitter(id,spread=24){
  let h=0;for(const ch of String(id))h=(h*31+ch.charCodeAt(0))|0;
  return ((Math.abs(h)%1000)/1000-.5)*spread;
}
// The way a site faces (compass degrees): toward the side its threat comes from (the south, where
// the blue aircraft come from in the shipped scenarios), unless the status gives a vehicle's
// heading (a launcher on the road; a heading of exactly 0 is a target that never moved).
export function facing(entry,kind){
  if(kind!=='threat'&&finite(entry?.heading)&&Number(entry.heading)!==0)return Number(entry.heading);
  return (180+jitter(entry?.id)+360)%360;
}
// Which model a status entry is drawn with.
export function visualFor(kind,entry){
  if(entry?.visual&&GROUND_MODELS[entry.visual])return entry.visual;
  if(kind==='threat')return THREAT_VISUALS[entry?.type]??null;
  if(kind==='target')return TARGET_VISUALS[entry?.type]??null;
  if(kind==='jammer')return entry?.carrier?null:JAMMER_VISUALS[entry?.kind]??null;
  if(kind==='mission_target')return MISSION_TARGET_VISUALS[entry?.targetType]??null;
  return null;
}
// How many of a model's `rounds` show when the run says `remaining` missiles are left.
export function roundsShown(rounds,remaining){
  if(!finite(remaining))return rounds;
  return clamp(Math.round(Number(remaining)),0,rounds);
}
// The angle (radians) a part turned about +Y must take for its +X to point at compass `bearing`
// when the model faces `heading`: positive about +Y turns +X toward port (anticlockwise from above).
export function trainAngle(bearing,heading){return -wrap180(bearing-heading)*RAD;}

// The asset's ground_parts, read once per model from the asset.json beside it.
const records=new Map();
export function groundPartsRecord(id,fetch=(...args)=>globalThis.fetch(...args)){
  const url=`${BASE}${id}/asset.json`;
  if(!records.has(url))records.set(url,Promise.resolve().then(()=>fetch(url,{cache:'force-cache'}))
    .then(response=>response?.ok?response.json():null).then(asset=>asset?.ground_parts?.parts??null).catch(()=>null));
  return records.get(url);
}

export class MumtGroundModels{
  // `geoid()` lifts heights above sea level onto the ellipsoid; `effects` (MumtWeaponEffects) draws
  // the fires; `aircraft(id)` gives an aircraft's drawn position ({position}) to aim at.
  constructor(C,viewer,{geoid=()=>0,effects=null,aircraft=()=>null,fetch=(...args)=>globalThis.fetch(...args),pickId=null}={}){
    Object.assign(this,{C,viewer,geoid,effects,aircraftOf:aircraft,fetch,pickId});
    this.primitives=viewer.scene.primitives.add(new C.PrimitiveCollection());
    this.items=new Map();this.closed=false;this.show=true;
    this.charred=C.Color.fromCssColorString(CHARRED);
  }
  // Working values, made when first needed.
  get scratch(){const C=this.C;return this._scratch??={hpr:new C.HeadingPitchRoll(),q:new C.Quaternion(),m3:new C.Matrix3(),m4:new C.Matrix4(),a:new C.Cartesian3()};}
  setShow(show){
    this.show=Boolean(show);
    for(const item of this.items.values())if(item.model)item.model.show=this.show;
    this.viewer.scene.requestRender();
  }
  // ---- from a FighterSim status: threats, targets and ground jammers.
  update(status,{rewound=false}={}){
    if(this.closed)return;
    const wanted=[];
    for(const t of status?.threats??[])if(!t.hidden)wanted.push(['threat',t]);
    for(const t of status?.targets??[])wanted.push(['target',t]);
    for(const j of status?.jammers??[]){
      if(j.carrier)continue;
      // A jammer the run stands at a site is parked a little behind it, not inside the battery.
      wanted.push(['jammer',j.site&&finite(j.latitude)?{...j,latitude:Number(j.latitude)+SITE_JAMMER_M[0]/M_PER_DEG,
        longitude:Number(j.longitude)+SITE_JAMMER_M[1]/(M_PER_DEG*Math.cos(Number(j.latitude)*RAD))}:j]);
    }
    this.sync(wanted,status,rewound);
  }
  // ---- from a MissionSim status: its targetList ({targetID, targetType, coordinate, isDestroyed}).
  updateMission(targets,{rewound=false,held=()=>false}={}){
    if(this.closed)return;
    const wanted=[];
    for(const t of targets??[]){
      const c=t.coordinate??{};
      // A destroyed target's look waits while the round that destroys it is still on its way.
      const destroyed=Boolean(Number(t.isDestroyed))&&!held(t);
      wanted.push(['mission_target',{id:t.targetID,targetType:t.targetType,latitude:c.latitude,longitude:c.longitude,altitude:c.altitude,
        heading:c.heading??t.heading,state:destroyed?'destroyed':'alive',visual:t.visual}]);
    }
    this.sync(wanted,null,rewound);
  }
  sync(wanted,status,rewound){
    const seen=new Set(),now=performance.now();
    for(const [kind,entry] of wanted){
      if(!finite(entry.latitude)||!finite(entry.longitude))continue;
      const visual=visualFor(kind,entry);
      if(!visual)continue;
      const key=`${kind}:${entry.id}`;seen.add(key);
      let item=this.items.get(key);
      if(item&&item.visual!==visual){this.remove(key,item);item=null;}
      if(!item)item=this.add(key,kind,entry,visual);
      if(rewound)this.rewind(item);
      item.data=entry;
      const lat=Number(entry.latitude),lon=Number(entry.longitude);
      if(item.target&&!finite(entry.heading)){
        const north=(lat-item.target.lat)*M_PER_DEG,east=(lon-item.target.lon)*M_PER_DEG*Math.cos(lat*RAD);
        if(Math.hypot(north,east)>2)item.moveHeading=(Math.atan2(east,north)/RAD+360)%360;
      }
      item.target={lat,lon,alt:Number(entry.altitude)||0,heading:item.moveHeading??facing(entry,kind),at:now};
      if(!item.shown)item.shown={...item.target};
      // Loaded once it has a place: a model clamped to the ground must never be drawn without one.
      item.loading??=this.load(item);
      item.moving=Boolean(entry.moving);
      if(item.moving)item.movedAt=now;
      this.applyState(item,status);
    }
    for(const [key,item] of this.items)if(!seen.has(key))this.remove(key,item);
  }
  add(key,kind,entry,visual){
    const item={key,kind,id:String(entry.id),visual,spec:GROUND_MODELS[visual],data:entry,model:null,parts:[],
      shown:null,target:null,position:null,state:null,radarOn:false,engage:null,shotGroups:new Map(),
      visibleRounds:null,moving:false,movedAt:0,ready:false};
    this.items.set(key,item);
    return item;
  }
  // The frame a model is drawn in where it stands now (the ground height is the map's to find).
  matrix(item,result){
    const C=this.C,s=item.shown;
    item.position=C.Cartesian3.fromDegrees(s.lon,s.lat,s.alt+this.geoid(),undefined,item.position);
    const hpr=this.scratch.hpr;hpr.heading=(s.heading-90)*RAD;hpr.pitch=0;hpr.roll=0;
    return C.Transforms.headingPitchRollToFixedFrame(item.position,hpr,C.Ellipsoid.WGS84,undefined,result);
  }
  async load(item){
    const C=this.C,scene=this.viewer.scene;
    try{
      // A ground-clamped model with no place yet stops Cesium's render (it looks for the ground
      // under the centre of the Earth), so it is made already where it stands and only then added.
      const model=await C.Model.fromGltfAsync({url:`${BASE}${item.visual}/model.glb`,minimumPixelSize:item.spec.pixels,maximumScale:40,
        forwardAxis:C.Axis.X,upAxis:C.Axis.Y,heightReference:C.HeightReference.CLAMP_TO_GROUND,scene,modelMatrix:this.matrix(item),
        environmentMapOptions:{enabled:false},incrementallyLoadTextures:true,show:false,
        id:this.pickId?this.pickId(item):{mumtGround:{kind:item.kind,id:item.id}}});
      if(this.closed||this.items.get(item.key)!==item){model.destroy();return;}
      item.model=model;this.place(item);
      this.primitives.add(model);
      const parts=await groundPartsRecord(item.visual,this.fetch);
      const attach=()=>{
        if(model.isDestroyed?.()||item.model!==model)return;
        item.parts=(parts??[]).map(record=>this.part(model,record)).filter(Boolean);
        // The skirt a model carries below its ground line is for a map that hides what is under
        // the terrain; this one draws models over the ground (mumt_scene.js), so it stays hidden.
        const skirt=model.getNode?.('ground_skirt');
        if(skirt)skirt.show=false;
        item.ready=true;
        this.place(item);this.applyState(item,null);
      };
      if(model.ready)attach();else model.readyEvent.addEventListener(attach);
    }catch{/* without the model the site is its map mark */}
  }
  part(model,record){
    const C=this.C,node=model.getNode?.(record?.node);
    if(!node)return null;
    const axis=Array.isArray(record.axis)?C.Cartesian3.normalize(new C.Cartesian3(...record.axis),new C.Cartesian3()):null;
    const rest=(Number(record.rest_deg)||0)*RAD;
    return {...record,nodeRef:node,axisVec:axis,authored:C.Matrix4.clone(node.originalMatrix??node.matrix),
      angle:rest,want:rest,rest,max:finite(record.max_deg)?Number(record.max_deg)*RAD:rest,phase:0,out:new C.Matrix4()};
  }
  rewind(item){
    item.state=null;item.engage=null;item.shotGroups.clear();item.visibleRounds=null;
    this.effects?.extinguish(`${item.key}:fire`);this.effects?.extinguish(`${item.key}:radar`);
    if(item.model){item.model.color=this.C.Color.WHITE;item.model.colorBlendAmount=0;}
  }
  remove(key,item){
    if(item.model)this.primitives.remove(item.model);
    this.effects?.extinguish(`${key}:fire`);this.effects?.extinguish(`${key}:radar`);
    this.items.delete(key);
  }

  // ---- what the status says about it
  applyState(item,status){
    const C=this.C,entry=item.data,state=entry.state??null;
    item.radarOn=item.kind==='jammer'?Boolean(entry.on):Boolean(entry.radar?.on);
    const destroyed=state==='destroyed',suppressed=state==='suppressed';
    if(state!==item.state){
      const first=item.state===null;
      item.state=state;
      if(destroyed){
        // Burning over the whole of it; a site burns at each launcher too.
        this.effects?.burn(`${item.key}:fire`,()=>this.firePoint(item),{scale:item.spec.fire});
        // What was left in it goes up a moment after the hit.
        if(!first)setTimeout(()=>{if(!this.closed&&item.state==='destroyed')this.effects?.explode(this.firePoint(item)??item.position,
          {ground:true,scale:item.spec.fire*.6,seed:`${item.key}:cookoff`});},650);
      }else this.effects?.extinguish(`${item.key}:fire`);
      if(suppressed||destroyed&&this.radarPart(item))this.effects?.burn(`${item.key}:radar`,()=>this.radarPoint(item),{scale:.7});
      else this.effects?.extinguish(`${item.key}:radar`);
    }
    if(item.model){
      item.model.color=destroyed?this.charred:C.Color.WHITE;
      item.model.colorBlendMode=C.ColorBlendMode.MIX;item.model.colorBlendAmount=destroyed?.5:0;
    }
    // Rounds: as many shown as the run has missiles left.
    const rounds=item.parts.filter(part=>part.role==='round');
    if(rounds.length){
      const shown=roundsShown(rounds.length,entry.missiles);
      item.visibleRounds=Math.min(item.visibleRounds??shown,shown);
      if(shown>item.visibleRounds&&!destroyed)item.visibleRounds=shown;     // reloaded, or rewound
      for(const part of rounds)part.nodeRef.show=Number(part.order)<item.visibleRounds;
    }
    // What the site is firing at: its newest weapon still flying.
    if(status&&item.kind==='threat'){
      const shot=(status.shots??[]).filter(s=>String(s.from)===item.id&&s.state==='flying').at(-1);
      if(shot)item.engage={to:String(shot.to),group:item.shotGroups.get(String(shot.id))??item.engage?.group??null,until:performance.now()+ENGAGE_HOLD_S*1000};
    }
  }
  radarPart(item){return item.parts.find(part=>part.role==='spin'||part.role==='scan')??null;}
  firePoint(item){return item.ready||item.position?this.worldPoint(item,[0,1,0]):null;}
  radarPoint(item){const part=this.radarPart(item);return this.worldPoint(item,part?.at??[0,4,0]);}

  // A point given in the model's own axes (glTF: +X front, +Y up, +Z starboard, metres from its
  // ground origin), on the map: through the frame the model is drawn in, on the drawn ground.
  worldPoint(item,local){
    const C=this.C,s=item.shown;
    if(!s)return null;
    const ground=this.groundAt(s.lat,s.lon)??s.alt+this.geoid();
    const origin=C.Cartesian3.fromDegrees(s.lon,s.lat,ground);
    const hpr=this.scratch.hpr;hpr.heading=(s.heading-90)*RAD;hpr.pitch=0;hpr.roll=0;
    const m=C.Transforms.headingPitchRollToFixedFrame(origin,hpr,C.Ellipsoid.WGS84,undefined,this.scratch.m4);
    // glTF (x, y, z) with +Y up is (x, -z, y) in the model's +Z-up frame.
    return C.Matrix4.multiplyByPoint(m,new C.Cartesian3(Number(local[0])||0,-(Number(local[2])||0),Number(local[1])||0),new C.Cartesian3());
  }
  groundAt(lat,lon){
    const height=this.viewer.scene.globe.getHeight(this.C.Cartographic.fromDegrees(lon,lat));
    return Number.isFinite(height)?height:null;
  }
  // Where a site's weapon leaves from (mumt_weapon_effects.js asks as the run fires): the next
  // loaded round's nose, which is then shown gone, with its launcher turned onto the target.
  launch(shot){
    const item=this.items.get(`threat:${shot?.from}`);
    if(!item?.ready)return null;
    const rounds=item.parts.filter(part=>part.role==='round').sort((a,b)=>Number(a.order)-Number(b.order));
    let round=null;
    if(rounds.length){
      const shown=item.visibleRounds??rounds.length;
      round=rounds[Math.max(0,Math.min(rounds.length,shown)-1)]??rounds[0];
      if(shown>0){item.visibleRounds=shown-1;round.nodeRef.show=false;}
    }
    const group=round?.group??null;
    item.shotGroups.set(String(shot.id),group);
    item.engage={to:String(shot.to),group,until:performance.now()+ENGAGE_HOLD_S*1000};
    // Turn that launcher onto its target now, so the round leaves the way the rails point.
    this.aim(item,1e3);
    const nose=round?.tip??round?.at??[0,2,0],base=round?.at??[0,1,0];
    const position=this.partPoint(item,round,nose);
    const back=this.partPoint(item,round,base);
    if(!position||!back)return null;
    const C=this.C,direction=C.Cartesian3.subtract(position,back,new C.Cartesian3());
    const length=C.Cartesian3.magnitude(direction);
    if(length>1e-3)C.Cartesian3.divideByScalar(direction,length,direction);
    else C.Cartesian3.normalize(C.Ellipsoid.WGS84.geodeticSurfaceNormal(position,direction),direction);
    return {position,direction};
  }
  // A point carried by a part's chain of turned parents (its train and elevate), in world space.
  partPoint(item,part,local){
    if(!part)return this.worldPoint(item,local);
    let point=[...local];
    // Walk up: each moving ancestor turns the point about its pivot by how far it is turned now.
    for(let p=this.partByNode(item,part.parent);p;p=this.partByNode(item,p.parent))point=this.turn(p,point);
    return this.worldPoint(item,point);
  }
  partByNode(item,name){return name?item.parts.find(part=>part.node===name&&part.axisVec)??null:null;}
  turn(part,point){
    const C=this.C,pivot=part.at??[0,0,0],a=part.angle-part.rest;
    if(!a||!part.axisVec)return point;
    C.Quaternion.fromAxisAngle(part.axisVec,a,this.scratch.q);
    const m=C.Matrix3.fromQuaternion(this.scratch.q,this.scratch.m3);
    const v=C.Matrix3.multiplyByVector(m,new C.Cartesian3(point[0]-pivot[0],point[1]-pivot[1],point[2]-pivot[2]),this.scratch.a);
    return [v.x+pivot[0],v.y+pivot[1],v.z+pivot[2]];
  }

  // ---- every frame
  tick(now=performance.now()){
    if(this.closed)return false;
    const dt=this.lastTick===undefined?0:Math.min(.25,Math.max(0,(now-this.lastTick)/1000));this.lastTick=now;
    let moving=false;
    const ease=dt>0?1-Math.exp(-dt/EASE_S):1;
    for(const item of this.items.values()){
      const t=item.target,s=item.shown;
      if(t&&s&&(Math.abs(t.lat-s.lat)>1e-8||Math.abs(t.lon-s.lon)>1e-8||Math.abs(wrap180(t.heading-s.heading))>.05)){
        const jump=Math.abs(t.lat-s.lat)*M_PER_DEG>3000||Math.abs(t.lon-s.lon)*M_PER_DEG>3000,k=jump?1:ease;
        s.lat+=(t.lat-s.lat)*k;s.lon+=(t.lon-s.lon)*k;s.alt+=(t.alt-s.alt)*k;
        s.heading=(s.heading+wrap180(t.heading-s.heading)*k+360)%360;
        this.place(item);moving=true;
      }
      if(item.ready&&item.state!=='destroyed'&&this.animate(item,now,dt))moving=true;
    }
    return moving;
  }
  place(item){
    if(!item.shown)return;
    // The model is clamped to the ground the map draws; the height here only matters before that.
    if(!item.model){this.matrix(item,this.scratch.m4);return;}
    item.model.modelMatrix=this.matrix(item,item.model.modelMatrix);
    item.model.show=this.show;
  }
  aim(item,dt){
    const engage=item.engage&&performance.now()<item.engage.until?item.engage:null;
    if(!engage)item.engage=null;
    const target=engage?this.aircraftOf(engage.to):null,here=item.shown;
    let bearing=null,elevation=null;
    if(target?.position&&here){
      const C=this.C,c=C.Cartographic.fromCartesian(target.position);
      const north=(C.Math.toDegrees(c.latitude)-here.lat)*M_PER_DEG,east=(C.Math.toDegrees(c.longitude)-here.lon)*M_PER_DEG*Math.cos(here.lat*RAD);
      bearing=(Math.atan2(east,north)/RAD+360)%360;
      const ground=this.groundAt(here.lat,here.lon)??here.alt+this.geoid();
      elevation=Math.atan2(c.height-ground,Math.hypot(north,east))/RAD;
    }
    let moved=false;
    for(const part of item.parts){
      if(part.role==='train'){
        const mine=engage&&(engage.group===null||engage.group===part.group);
        part.want=mine&&bearing!==null?trainAngle(bearing,here.heading):0;
      }else if(part.role==='elevate'){
        const mine=engage&&(engage.group===null||engage.group===part.group);
        part.want=mine?clamp(elevation!==null?Math.max(elevation+8,part.rest/RAD):part.max/RAD,Math.min(part.rest,part.max)/RAD,Math.max(part.rest,part.max)/RAD)*RAD:part.rest;
      }else if(part.role==='erect'){
        const raise=part.when==='engaging'?Boolean(engage):!item.moving&&performance.now()-item.movedAt>4000;
        part.want=raise?part.max:part.rest;
      }else continue;
      if(this.slew(part,dt))moved=true;
    }
    return moved;
  }
  slew(part,dt){
    const rate=(RATE[part.role]??30)*RAD*dt,diff=part.want-part.angle;
    if(Math.abs(diff)<1e-4)return false;
    part.angle+=Math.sign(diff)*Math.min(Math.abs(diff),rate);
    this.set(part,part.angle-part.rest);
    return true;
  }
  animate(item,now,dt){
    let moved=this.aim(item,dt);
    const engage=item.engage,target=engage?this.aircraftOf(engage.to):null;
    for(const part of item.parts){
      if(part.role!=='spin'&&part.role!=='scan')continue;
      const on=item.radarOn&&item.state!=='suppressed';
      if(!on){
        // A knocked-out antenna hangs askew; one switched off stops where it is.
        if(item.state==='suppressed'&&!part.askew){part.askew=true;this.setAskew(part);moved=true;}
        continue;
      }
      if(part.askew){part.askew=false;}
      if(target?.position&&part.role==='scan'){
        // Tracking: the antenna swings onto the aircraft its site is firing at.
        const C=this.C,c=C.Cartographic.fromCartesian(target.position),here=item.shown;
        const north=(C.Math.toDegrees(c.latitude)-here.lat)*M_PER_DEG,east=(C.Math.toDegrees(c.longitude)-here.lon)*M_PER_DEG*Math.cos(here.lat*RAD);
        const want=trainAngle((Math.atan2(east,north)/RAD+360)%360,here.heading),step=RATE.track*RAD*dt;
        const diff=Math.atan2(Math.sin(want-part.angle),Math.cos(want-part.angle));
        part.angle+=Math.sign(diff)*Math.min(Math.abs(diff),step);
        part.phase=Math.asin(clamp(part.angle/((Number(part.sweep_deg)||90)*RAD/2),-1,1));
      }else if(part.role==='spin'){
        part.angle=(part.angle+(Number(part.turns_per_s)||.25)*2*Math.PI*dt)%(2*Math.PI);
      }else{
        part.phase+=2*Math.PI*dt/Math.max(1,Number(part.period_s)||8);
        part.angle=(Number(part.sweep_deg)||90)*RAD/2*Math.sin(part.phase);
      }
      this.set(part,part.angle);moved=true;
    }
    void now;
    return moved;
  }
  set(part,angle){
    const C=this.C;
    if(!part.axisVec)return;
    C.Quaternion.fromAxisAngle(part.axisVec,angle,this.scratch.q);
    part.nodeRef.matrix=C.Matrix4.multiplyByMatrix3(part.authored,C.Matrix3.fromQuaternion(this.scratch.q,this.scratch.m3),part.out);
  }
  setAskew(part){
    const C=this.C,tilt=C.Quaternion.fromAxisAngle(C.Cartesian3.UNIT_X,22*RAD,new C.Quaternion());
    const m=C.Matrix4.multiplyByMatrix3(part.authored,C.Matrix3.fromQuaternion(tilt,new C.Matrix3()),new C.Matrix4());
    C.Matrix4.multiplyByTranslation(m,new C.Cartesian3(0,-.6,0),m);
    part.nodeRef.matrix=m;
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    const viewer=this.viewer;
    if(viewer&&!viewer.isDestroyed())viewer.scene.primitives.remove(this.primitives);
    this.items.clear();
  }
}
