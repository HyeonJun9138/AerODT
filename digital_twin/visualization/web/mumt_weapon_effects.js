// What the shooting looks like on the MUMT maps (on mumt_air_layer.js and mumt_run_layer.js): each
// weapon in flight as its library model (build_mumt_munitions.py) with its motor's flame and smoke
// for as long as it burns, the launcher's blast and booster cloud, the fireball where it hits (in
// the air or on the ground), the puff where it misses, an aircraft shot down falling on fire to the
// ground, and fire and smoke over whatever was destroyed.
//
// Driven by the run's status (`shots`, the aircraft states) and moved smoothly between statuses
// like the aircraft. A run that does not report its weapons in flight (MissionSim: a target is
// destroyed as the LAH fires) is shown a strike instead (`strike`): the round flown from the
// aircraft to the target at its speed, and the blast where it arrives. Display only: the run decides where every weapon goes and whether it hits;
// nothing here changes that. Motor burn times, plume and smoke sizes are display figures for
// each class of weapon, not data-sheet values.
//
// Fire, smoke, dust and debris are billboards sized in metres in one collection, with their own
// small particle step (world positions, buoyancy, drag, wind, gravity), so a trail stays where it
// was laid while the weapon flies on. Close to the camera they are puffs; from far away a weapon's
// smoke is a thin line that fades (the puffs would be under a pixel there).

const RAD=Math.PI/180;
const M_PER_DEG=111320;
const G=9.81;
const MUNITIONS='/visual-assets/munitions/military/';
const EASE_S=.1,MAX_CARRY_S=.6;
const MAX_PARTICLES=2600;
// Puffs are laid only while the camera is this close to them (metres); beyond, the line shows.
const PUFF_RANGE_M=16000;
const WIND=Object.freeze({towardDeg:75,mps:4});    // smoke drifts east-north-east
const LAUNCH_BLEND_S=1.5;                           // a weapon leaves its rail, then follows the run
const WRECK_BURN_S=90,SITE_SMOKE_S=Infinity;
const MAX_FRAME_S=.25;

// Weapon code -> how it is drawn. speed (m/s) carries it between statuses (the run's catalog,
// digital_twin/simulation/mumt_air/weapons.py); burnS is how long its motor shows a flame (a
// booster's first boostS seconds bigger); smoke is its trail; launch how it leaves.
export const WEAPON_LOOKS=Object.freeze({
  'SAM-A':{model:'sam_missile_a_like',length:6.1,pixels:11,speed:900,motor:'rocket',boostS:3,burnS:22,smoke:'heavy',launch:'sam',blast:1},
  'SAM-B':{model:'sam_missile_b_like',length:10.7,pixels:12,speed:1200,motor:'rocket',boostS:4.5,burnS:55,smoke:'heavy',launch:'sam',blast:1.2},
  'SAM-C':{model:'sam_missile_c_like',length:7,pixels:11,speed:1400,motor:'rocket',boostS:0,burnS:14,smoke:'medium',launch:'vertical',blast:1.1},
  'SAM-P':{model:'manpads_missile_like',length:1.7,pixels:7,speed:570,motor:'rocket',boostS:0,burnS:6,smoke:'light',launch:'shoulder',blast:.5},
  'AAM-R':{model:'aam_red_like',length:3.6,pixels:9,speed:1000,motor:'rocket',boostS:0,burnS:7,smoke:'light',launch:'rail',blast:.8},
  'AAM-L':{model:'aam_long_like',length:3.7,pixels:9,speed:1100,motor:'ramjet',boostS:2,burnS:Infinity,smoke:'faint',launch:'rail',blast:.8},
  'AAM-S':{model:'aam_short_like',length:2.9,pixels:9,speed:850,motor:'rocket',boostS:0,burnS:5,smoke:'light',launch:'rail',blast:.7},
  'ARM':{model:'arm_like',length:4.2,pixels:9,speed:650,motor:'rocket',boostS:0,burnS:10,smoke:'light',launch:'rail',blast:.9},
  'BOMB':{model:'guided_bomb_like',length:2.3,pixels:9,speed:230,motor:'none',boostS:0,burnS:0,smoke:null,launch:'drop',blast:1.4},
  'STANDOFF':{model:'standoff_missile_like',length:5.1,pixels:10,speed:260,motor:'turbojet',boostS:0,burnS:Infinity,smoke:null,launch:'drop',blast:1.6},
  // The LAH's: an anti-tank missile and 70 mm rockets (MissionSim strikes).
  'ATGM':{model:'atgm_like',length:1.85,pixels:8,speed:300,motor:'rocket',boostS:.6,burnS:5,smoke:'light',launch:'rail',blast:.8},
  'ROCKET70':{model:'rocket70_like',length:1.4,pixels:7,speed:700,motor:'rocket',boostS:0,burnS:1.6,smoke:'light',launch:'rail',blast:.55},
  // The 20 mm gun's burst: tracers (a glow with a faint line), no model, small spouts of earth.
  'GUN20':{model:null,length:.3,pixels:0,speed:1000,motor:'rocket',boostS:0,burnS:Infinity,smoke:null,launch:'muzzle',blast:.22},
});
const DEFAULT_LOOK=WEAPON_LOOKS['SAM-A'];
// Trail puffs: spacing (m), size from/to (m), life (s), opacity; line: width (px), how long it lasts (s).
const SMOKE=Object.freeze({
  heavy:{every:7,from:3,to:18,life:16,alpha:.6,shade:.9,line:4,lineS:40},
  medium:{every:9,from:2,to:11,life:12,alpha:.5,shade:.9,line:3,lineS:30},
  light:{every:10,from:1.2,to:6.5,life:7,alpha:.45,shade:.95,line:2,lineS:18},
  faint:{every:24,from:.8,to:3.5,life:3,alpha:.22,shade:.95,line:1.4,lineS:8},
  none:{every:0,from:0,to:0,life:0,alpha:0,shade:1,line:1,lineS:4},
});
export const SHOT_LINE_ALPHA=Object.freeze({smoke:.55,none:.22});

const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const C3scale=(v,k)=>{v.x*=k;v.y*=k;v.z*=k;return v;};
const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
const wrap180=a=>((a+540)%360)-180;
// A small seeded generator, so the same shot always throws the same puffs.
export function seeded(text){
  let h=2166136261;for(const ch of String(text)){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}
  return ()=>{h=Math.imul(h^h>>>15,2246822507);h=Math.imul(h^h>>>13,3266489909);h^=h>>>16;return (h>>>0)/4294967296;};
}
// How bright the flame is at `ageS` after launch: the booster, then the sustainer, then out.
export function motorPhase(look,ageS){
  if(!look||look.motor==='none'||!(ageS>=0))return null;
  if(ageS<(look.boostS||0))return 'boost';
  if(ageS<look.burnS)return 'sustain';
  return null;
}

// ---- particle textures, drawn once
const images={};
function canvas(size){
  const c=globalThis.document?.createElement?.('canvas');
  if(!c)return null;
  c.width=c.height=size;return c;
}
function smokeImage(){
  const size=64,c=canvas(size),g=c?.getContext('2d');
  if(!g)return undefined;
  const random=seeded('smoke');
  for(let k=0;k<9;k++){
    const x=size*(.3+.4*random()),y=size*(.3+.4*random()),r=size*(.18+.16*random());
    const grad=g.createRadialGradient(x,y,0,x,y,r);
    grad.addColorStop(0,'rgba(255,255,255,.55)');grad.addColorStop(1,'rgba(255,255,255,0)');
    g.fillStyle=grad;g.fillRect(0,0,size,size);
  }
  g.globalCompositeOperation='destination-in';
  const mask=g.createRadialGradient(size/2,size/2,size*.12,size/2,size/2,size/2);
  mask.addColorStop(0,'rgba(0,0,0,1)');mask.addColorStop(1,'rgba(0,0,0,0)');
  g.fillStyle=mask;g.fillRect(0,0,size,size);
  return c.toDataURL();
}
function fireImage(){
  const size=64,c=canvas(size),g=c?.getContext('2d');
  if(!g)return undefined;
  const random=seeded('fire');
  g.globalCompositeOperation='lighter';
  for(let k=0;k<7;k++){
    const x=size*(.35+.3*random()),y=size*(.35+.3*random()),r=size*(.2+.18*random());
    const grad=g.createRadialGradient(x,y,0,x,y,r);
    grad.addColorStop(0,'rgba(255,250,225,.55)');grad.addColorStop(.3,'rgba(255,205,110,.42)');
    grad.addColorStop(.65,'rgba(255,120,30,.2)');grad.addColorStop(1,'rgba(200,50,0,0)');
    g.fillStyle=grad;g.fillRect(0,0,size,size);
  }
  return c.toDataURL();
}
function flashImage(){
  const size=128,c=canvas(size),g=c?.getContext('2d');
  if(!g)return undefined;
  const m=size/2,grad=g.createRadialGradient(m,m,0,m,m,m);
  grad.addColorStop(0,'rgba(255,255,255,1)');grad.addColorStop(.12,'rgba(255,248,220,.95)');
  grad.addColorStop(.35,'rgba(255,200,110,.35)');grad.addColorStop(1,'rgba(255,160,60,0)');
  g.fillStyle=grad;g.fillRect(0,0,size,size);
  g.globalCompositeOperation='lighter';
  for(const angle of [0,Math.PI/2,Math.PI/4,-Math.PI/4]){
    g.save();g.translate(m,m);g.rotate(angle);
    const ray=g.createLinearGradient(-m,0,m,0);
    ray.addColorStop(0,'rgba(255,240,200,0)');ray.addColorStop(.5,`rgba(255,250,235,${angle%(Math.PI/2)?.25:.55})`);ray.addColorStop(1,'rgba(255,240,200,0)');
    g.fillStyle=ray;g.fillRect(-m,-1.5,size,3);g.restore();
  }
  return c.toDataURL();
}
function sparkImage(){
  const size=16,c=canvas(size),g=c?.getContext('2d');
  if(!g)return undefined;
  const grad=g.createRadialGradient(8,8,0,8,8,8);
  grad.addColorStop(0,'rgba(255,255,230,1)');grad.addColorStop(.4,'rgba(255,190,90,.8)');grad.addColorStop(1,'rgba(255,120,30,0)');
  g.fillStyle=grad;g.fillRect(0,0,size,size);
  return c.toDataURL();
}
function debrisImage(){
  const size=16,c=canvas(size),g=c?.getContext('2d');
  if(!g)return undefined;
  g.fillStyle='rgba(255,255,255,1)';g.beginPath();
  g.moveTo(3,5);g.lineTo(9,2);g.lineTo(14,7);g.lineTo(11,13);g.lineTo(4,12);g.closePath();g.fill();
  return c.toDataURL();
}
function image(name){
  if(!(name in images))images[name]=({smoke:smokeImage,fire:fireImage,flash:flashImage,spark:sparkImage,debris:debrisImage})[name]?.();
  return images[name];
}

// ---- particles: one billboard each, recycled
class Particles{
  constructor(C,collection,max=MAX_PARTICLES){
    Object.assign(this,{C,collection,max});
    this.live=[];this.pool=[];this.scratch=null;
  }
  get count(){return this.live.length;}
  // {position, velocity, life, from, to (sizes, m or px with pixels), color [r,g,b,a], fade [r,g,b,a]?,
  //  image, gravity (m/s²), lift (m/s² up), drag (1/s), wind (Cartesian3 m/s), spin (rad/s), pixels}
  emit(o){
    const C=this.C;
    if(!o.image)return null;
    if(this.live.length>=this.max){const old=this.live.shift();old.billboard.show=false;this.pool.push(old.billboard);}
    const billboard=this.pool.pop()??this.collection.add({show:false,sizeInMeters:true,image:o.image});
    billboard.image=o.image;billboard.sizeInMeters=!o.pixels;billboard.rotation=o.rotation??0;
    billboard.position=o.position;billboard.show=true;
    billboard.disableDepthTestDistance=o.onTop?Number.POSITIVE_INFINITY:0;
    const up=C.Ellipsoid.WGS84.geodeticSurfaceNormal(o.position,new C.Cartesian3());
    const p={billboard,position:C.Cartesian3.clone(o.position),velocity:C.Cartesian3.clone(o.velocity??C.Cartesian3.ZERO),
      up,age:0,life:Math.max(.05,o.life),from:o.from,to:o.to??o.from,color:o.color,fade:o.fade??[...o.color.slice(0,3),0],
      gravity:o.gravity??0,lift:o.lift??0,drag:o.drag??0,wind:o.wind??null,spin:o.spin??0,grow:o.grow??.5,
      tint:new C.Color()};
    this.live.push(p);this.paint(p);
    return p;
  }
  step(dt){
    if(!this.live.length)return;
    const C=this.C,s=this.scratch??=new C.Cartesian3();
    for(let i=this.live.length-1;i>=0;i--){
      const p=this.live[i];
      p.age+=dt;
      if(p.age>=p.life){p.billboard.show=false;this.pool.push(p.billboard);this.live.splice(i,1);continue;}
      const v=p.velocity;
      if(p.drag)C.Cartesian3.multiplyByScalar(v,Math.exp(-p.drag*dt),v);
      const vertical=p.lift-p.gravity;
      if(vertical)C.Cartesian3.add(v,C.Cartesian3.multiplyByScalar(p.up,vertical*dt,s),v);
      C.Cartesian3.add(p.position,C.Cartesian3.multiplyByScalar(v,dt,s),p.position);
      if(p.wind)C.Cartesian3.add(p.position,C.Cartesian3.multiplyByScalar(p.wind,dt*Math.min(1,p.age/2),s),p.position);
      p.billboard.position=p.position;
      if(p.spin)p.billboard.rotation+=p.spin*dt;
      this.paint(p);
    }
  }
  paint(p){
    const f=p.age/p.life,grow=Math.pow(f,p.grow);
    const size=p.from+(p.to-p.from)*grow;
    p.billboard.width=p.billboard.height=Math.max(.01,size);
    const c=p.color,e=p.fade,k=Math.min(1,f*1.6);
    // Opacity comes up over the first few percent of its life, holds, and thins toward its end value.
    const alpha=(c[3]+(e[3]-c[3])*Math.pow(f,1.7))*Math.min(1,f*12);
    p.tint.red=c[0]+(e[0]-c[0])*k;p.tint.green=c[1]+(e[1]-c[1])*k;p.tint.blue=c[2]+(e[2]-c[2])*k;p.tint.alpha=clamp(alpha,0,1);
    p.billboard.color=p.tint;
  }
  clear(){for(const p of this.live){p.billboard.show=false;this.pool.push(p.billboard);}this.live=[];}
}

// A local east-north-up frame at a world point (unit vectors as Cartesian3).
function frame(C,position){
  const m=C.Transforms.eastNorthUpToFixedFrame(position);
  const col=k=>C.Cartesian3.normalize(new C.Cartesian3(m[k*4],m[k*4+1],m[k*4+2]),new C.Cartesian3());
  return {east:col(0),north:col(1),up:col(2)};
}
function along(C,f,east,north,up,result=new C.Cartesian3()){
  result.x=f.east.x*east+f.north.x*north+f.up.x*up;
  result.y=f.east.y*east+f.north.y*north+f.up.y*up;
  result.z=f.east.z*east+f.north.z*north+f.up.z*up;
  return result;
}
// The unit direction of a heading/pitch (degrees) in frame f.
function heading(C,f,headingDeg,pitchDeg,result){
  const h=headingDeg*RAD,p=pitchDeg*RAD;
  return along(C,f,Math.cos(p)*Math.sin(h),Math.cos(p)*Math.cos(h),Math.sin(p),result);
}

export class MumtWeaponEffects{
  // `geoid()` lifts the run's heights above sea level onto the map's ellipsoid; `aircraft(id)` is
  // the air layer's drawn aircraft ({shown, spec, tint, position}); `launcher(shot)` asks the ground
  // models where a site's round leaves from ({position, direction} or null).
  constructor(C,viewer,{geoid=()=>0,aircraft=()=>null,launcher=()=>null,fetch=(...args)=>globalThis.fetch(...args)}={}){
    Object.assign(this,{C,viewer,geoid,aircraftOf:aircraft,launcher,fetch});
    this.primitives=viewer.scene.primitives.add(new C.PrimitiveCollection());
    this.billboards=this.primitives.add(new C.BillboardCollection({scene:viewer.scene,blendOption:C.BlendOption.TRANSLUCENT}));
    this.lines=this.primitives.add(new C.PolylineCollection());
    this.particles=new Particles(C,this.billboards);
    // Shots in flight; ids already ended (a status still lists one for a few seconds after); smoke
    // lines laid, which fade on their own after their shot is gone.
    this.shots=new Map();this.ended=new Set();this.trails=[];this.wrecks=new Map();this.fires=new Map();this.lastStates=new Map();
    this.inboundKeys=new Map();this.serial=0;
    this.speed=1;this.playing=false;this.simTime=null;this.closed=false;this.munitions=new Map();
    this.colors=new Map();
  }
  // Working values, made when first needed (nothing is built for a layer that never draws).
  get scratch(){const C=this.C;return this._scratch??={a:new C.Cartesian3(),b:new C.Cartesian3(),c:new C.Cartesian3(),hpr:new C.HeadingPitchRoll()};}
  color(r,g,b,a=1){const key=`${r},${g},${b},${a}`;return this.colors.get(key)??this.colors.set(key,new this.C.Color(r,g,b,a)).get(key);}
  // Whether this aircraft is drawn here (falling or wrecked) rather than by the air layer.
  downed(id){return this.wrecks.has(String(id));}
  // Frames are needed while anything moves: particles, weapons, a falling wreck, a fading line.
  get busy(){return this.particles.count>0||this.shots.size>0||this.trails.length>0||[...this.wrecks.values()].some(w=>w.falling);}

  // ---- from a status
  update(status,{speed=1,playing=false,rewound=false}={}){
    if(this.closed)return;
    this.speed=speed;this.playing=playing;
    const time=Number(status?.run?.simTimeS??status?.simTimeS);
    if(rewound)this.reset();
    if(Number.isFinite(time))this.simTime=time;
    const now=performance.now(),seen=new Set();
    for(const shot of status?.shots??[]){
      if(!finite(shot.latitude)||!finite(shot.longitude))continue;
      const id=String(shot.id);seen.add(id);
      if(this.ended.has(id))continue;
      let item=this.shots.get(id);
      if(!item){
        // Launched and ended between two statuses (a high replay speed): only its end is seen.
        if(shot.state!=='flying'){this.ended.add(id);this.endShot(null,shot,status);continue;}
        item=this.addShot(shot,status);
      }
      item.data=shot;
      item.target={lat:Number(shot.latitude),lon:Number(shot.longitude),alt:Number(shot.altitude)||0,
        heading:Number(shot.heading)||0,pitch:Number(shot.pitch)||0,at:now};
      if(shot.state!=='flying')this.endShot(item,shot,status);
    }
    for(const [id,item] of this.shots)if(!seen.has(id)&&!item.scripted)this.endShot(item,item.data,status,true);
    // Aircraft shot down: the air layer stops drawing them; they fall on fire from where they were hit.
    for(const plane of status?.aircraft??[]){
      const id=String(plane.id),before=this.lastStates.get(id);
      this.lastStates.set(id,plane.state);
      if(plane.state==='lost'&&before&&before!=='lost'&&!this.wrecks.has(id))this.downAircraft(id);
    }
  }
  reset(){
    for(const item of this.shots.values())this.dropShot(item);
    for(const wreck of this.wrecks.values())if(wreck.model)this.primitives.remove(wreck.model);
    for(const key of [...this.fires.keys()])this.extinguish(key);
    this.shots.clear();this.ended.clear();this.trails=[];this.wrecks.clear();this.lastStates.clear();this.inboundKeys.clear();
    this.particles.clear();this.lines.removeAll();
  }

  // ---- a weapon in flight
  addShot(shot,status){
    const C=this.C,look=WEAPON_LOOKS[shot.kind]??DEFAULT_LOOK,id=String(shot.id);
    const smoke=SMOKE[look.smoke??'none'];
    const item={id,look,smoke,data:shot,t0:this.simTime??0,random:seeded(id),shown:null,target:null,ended:false,
      model:null,position:new C.Cartesian3(),nozzle:new C.Cartesian3(),direction:new C.Cartesian3(1,0,0),
      lastPuff:null,lastLine:null,chunk:null,flames:[],offset:null};
    const start=C.Cartesian3.fromDegrees(Number(shot.longitude),Number(shot.latitude),(Number(shot.altitude)||0)+this.geoid());
    // Where it really leaves from: a site's rail or tube, or under the shooting aircraft.
    const from=this.launchPoint(shot,status);
    if(from)item.offset=C.Cartesian3.subtract(from.position,start,new C.Cartesian3());
    this.shots.set(id,item);
    void this.loadMunition(item);
    this.launchBurst(item,from?.position??start,from?.direction);
    return item;
  }
  launchPoint(shot,status){
    const C=this.C,site=this.launcher(shot,status);
    if(site?.position)return site;
    const plane=this.aircraftOf(shot.from);
    if(plane?.position&&plane.shown){
      const f=frame(C,plane.position),s=plane.shown;
      // Off a wing rail or out of the bay: a couple of metres below and beside the fuselage.
      const below=WEAPON_LOOKS[shot.kind]?.launch==='drop'?2.5:1.4,side=(seeded(shot.id)()<.5?-1:1)*2.2;
      const h=s.heading*RAD,position=C.Cartesian3.add(plane.position,
        along(C,f,Math.cos(h)*side,-Math.sin(h)*side,-below),new C.Cartesian3());
      return {position,direction:heading(C,f,s.heading,s.pitch,new C.Cartesian3()),aircraft:true};
    }
    return null;
  }
  async loadMunition(item){
    const C=this.C,look=item.look,uri=`${MUNITIONS}${look.model}/model.glb`;
    if(!look.model)return;
    try{
      const model=await C.Model.fromGltfAsync({url:uri,minimumPixelSize:look.pixels,maximumScale:400,forwardAxis:C.Axis.X,upAxis:C.Axis.Y,
        modelMatrix:C.Transforms.eastNorthUpToFixedFrame(item.position),environmentMapOptions:{enabled:false},incrementallyLoadTextures:false,show:false});
      if(this.closed||item.ended||this.shots.get(item.id)!==item){model.destroy();return;}
      item.model=this.primitives.add(model);
      const display=await this.munitionDisplay(look.model);
      if(display&&finite(display.nozzle_x_m))item.nozzleX=Number(display.nozzle_x_m);
    }catch{/* without the model the weapon is its flame and smoke */}
  }
  munitionDisplay(id){
    if(!this.munitions.has(id))this.munitions.set(id,Promise.resolve().then(()=>this.fetch(`${MUNITIONS}${id}/asset.json`,{cache:'force-cache'}))
      .then(response=>response?.ok?response.json():null).then(asset=>asset?.display??null).catch(()=>null));
    return this.munitions.get(id);
  }
  dropShot(item){
    if(item.model){this.primitives.remove(item.model);item.model=null;}
    for(const flame of item.flames)this.billboards.remove(flame.billboard);
    item.flames=[];
  }
  // The weapon's end: a hit is a fireball, a miss a puff; it disappears either way. `gone`: the run
  // dropped it from the status without saying how it ended (it was already shown ending).
  endShot(item,shot,status,gone=false){
    const C=this.C;
    if(item){item.ended=true;this.dropShot(item);this.shots.delete(item.id);this.ended.add(item.id);}
    if(gone||!shot)return;
    const look=WEAPON_LOOKS[shot.kind]??DEFAULT_LOOK;
    const air=(status?.aircraft??[]).some(plane=>String(plane.id)===String(shot.to));
    const ground=!air;
    // A blast on the ground sits on the ground as the map draws it.
    const lat=Number(shot.latitude),lon=Number(shot.longitude),floor=ground?this.groundAt(lat,lon):null;
    const height=floor!==null&&shot.state==='hit'?floor:(Number(shot.altitude)||0)+this.geoid();
    const at=C.Cartesian3.fromDegrees(lon,lat,height);
    if(shot.state==='hit')this.explode(at,{ground,scale:look.blast,seed:shot.id});
    else this.explode(at,{ground,scale:look.blast*.45,seed:shot.id,miss:true});
  }

  // ---- bursts
  launchBurst(item,position,direction){
    const C=this.C,look=item.look,f=frame(C,position),random=item.random,P=this.particles;
    const back=direction?C.Cartesian3.negate(direction,new C.Cartesian3()):C.Cartesian3.negate(f.up,new C.Cartesian3());
    const flash={drop:0,muzzle:10,rail:28,shoulder:22}[look.launch]??60;
    if(flash)P.emit({position,image:image('flash'),pixels:true,from:flash,to:flash*1.4,life:.22,color:[1,.95,.85,1],fade:[1,.7,.4,0],onTop:true});
    if(look.launch==='sam'||look.launch==='vertical'){
      // The booster's blast: a ground-hugging cloud thrown back and out, and dust.
      const count=look.launch==='sam'?26:16,wind=this.wind(f);
      for(let k=0;k<count;k++){
        const a=random()*2*Math.PI,out=8+random()*22;
        const v=C.Cartesian3.add(C.Cartesian3.multiplyByScalar(back,10+random()*25,new C.Cartesian3()),
          along(C,f,Math.cos(a)*out,Math.sin(a)*out,2+random()*6),new C.Cartesian3());
        P.emit({position,velocity:v,drag:.7,lift:.5,wind,image:image('smoke'),from:4+random()*4,to:18+random()*16,life:7+random()*6,
          color:[.86,.85,.82,.62],fade:[.72,.71,.69,0],rotation:random()*6,spin:(random()-.5)*.2});
      }
      for(let k=0;k<10;k++){
        const a=random()*2*Math.PI,out=15+random()*25;
        P.emit({position,velocity:along(C,f,Math.cos(a)*out,Math.sin(a)*out,1+random()*3),drag:.9,wind,image:image('smoke'),
          from:3,to:14+random()*10,life:5+random()*3,color:[.62,.53,.42,.5],fade:[.6,.52,.44,0],rotation:random()*6});
      }
    }else if(look.launch==='shoulder'){
      const wind=this.wind(f);
      for(let k=0;k<6;k++)P.emit({position,velocity:C.Cartesian3.multiplyByScalar(back,4+random()*8,new C.Cartesian3()),drag:1,lift:.3,wind,
        image:image('smoke'),from:.6,to:3+random()*2,life:3+random()*2,color:[.9,.9,.88,.55],fade:[.8,.8,.8,0],rotation:random()*6});
    }else if(look.launch==='rail'){
      for(let k=0;k<5;k++)P.emit({position,velocity:C.Cartesian3.multiplyByScalar(back,20+random()*30,new C.Cartesian3()),drag:1.5,
        image:image('smoke'),from:1,to:5,life:2+random(),color:[.92,.92,.92,.5],fade:[.85,.85,.85,0],rotation:random()*6});
    }
  }
  // A blast at `position`: in the air a fireball, burning debris and black smoke; on the ground the
  // fireball with dirt thrown out, a dust ring and a column of smoke. A miss is a smaller grey burst
  // (a missile's proximity fuze or self-destruct) or a spout of earth.
  explode(position,{ground=false,scale=1,seed='x',miss=false}={}){
    const C=this.C,P=this.particles,random=seeded(`blast:${seed}`),f=frame(C,position),wind=this.wind(f);
    const s=Math.max(.3,scale);
    P.emit({position,image:image('flash'),pixels:true,from:(miss?36:90)*Math.sqrt(s),to:(miss?50:140)*Math.sqrt(s),life:miss?.18:.32,
      color:[1,.97,.9,1],fade:[1,.6,.3,0],onTop:true});
    const fireballs=miss?4:ground?16:12;
    for(let k=0;k<fireballs;k++){
      const v=along(C,f,(random()-.5)*30*s,(random()-.5)*30*s,(ground?8:0)+(random()-.3)*20*s);
      P.emit({position,velocity:v,drag:2.2,lift:ground?4:2,image:image('fire'),from:(miss?2:4)*s,to:(miss?7:(14+random()*10)*s)*s,
        life:.7+random()*.9,color:[1,.92,.7,1],fade:[.35,.12,.05,.0],rotation:random()*6,grow:.4});
    }
    const sparks=miss?8:20;
    for(let k=0;k<sparks;k++){
      const a=random()*2*Math.PI,up=ground?20+random()*50:(random()-.4)*80,out=(40+random()*90)*Math.sqrt(s);
      P.emit({position,velocity:along(C,f,Math.cos(a)*out,Math.sin(a)*out,up),gravity:G,drag:.6,image:image('spark'),
        from:1.2*s,to:.4,life:.6+random()*.9,color:[1,.85,.5,1],fade:[1,.4,.1,0]});
    }
    if(!miss){
      for(let k=0;k<14;k++){
        const a=random()*2*Math.PI,out=(20+random()*60)*Math.sqrt(s);
        P.emit({position,velocity:along(C,f,Math.cos(a)*out,Math.sin(a)*out,ground?15+random()*35:(random()-.3)*50),gravity:G,drag:.25,
          image:image('debris'),from:.9*s,to:.7*s,life:2+random()*2.5,color:[.08,.07,.06,1],fade:[.08,.07,.06,0],rotation:random()*6,spin:(random()-.5)*12});
      }
    }
    const smokes=Math.round((miss?6:ground?16:10)*Math.min(1.5,s)),dark=miss?.42:.09;
    for(let k=0;k<smokes;k++){
      const v=along(C,f,(random()-.5)*12,(random()-.5)*12,(ground?7:1)+random()*(ground?10:6));
      P.emit({position:C.Cartesian3.add(position,along(C,f,(random()-.5)*8*s,(random()-.5)*8*s,(random()-.2)*8*s),new C.Cartesian3()),
        velocity:v,drag:.35,lift:ground?1.4:.3,wind,image:image('smoke'),from:(miss?3:6)*s,to:(miss?14:(ground?22+random()*16:20+random()*12)*s)*s,
        life:(miss?5:ground?14:10)+random()*8,color:[dark,dark*.95,dark*.9,miss?.5:.88],fade:[dark+.25,dark+.24,dark+.22,0],
        rotation:random()*6,spin:(random()-.5)*.15});
    }
    if(ground){
      // Dirt thrown out and the dust ring running along the ground.
      for(let k=0;k<(miss?8:18);k++){
        const a=random()*2*Math.PI,out=(25+random()*45)*Math.sqrt(s);
        P.emit({position,velocity:along(C,f,Math.cos(a)*out,Math.sin(a)*out,12+random()*35),gravity:G*.8,drag:.5,image:image('smoke'),
          from:1.5*s,to:7*s,life:2.5+random()*2,color:[.45,.36,.26,.8],fade:[.55,.47,.38,0],rotation:random()*6});
      }
      for(let k=0;k<(miss?10:22);k++){
        const a=k/(miss?10:22)*2*Math.PI+random()*.2,out=(35+random()*15)*Math.sqrt(s);
        P.emit({position,velocity:along(C,f,Math.cos(a)*out,Math.sin(a)*out,1+random()*2),drag:.9,wind,image:image('smoke'),
          from:3*s,to:(9+random()*7)*s*s,life:4+random()*2,color:[.6,.52,.42,.42],fade:[.66,.6,.52,0],rotation:random()*6});
      }
    }
    this.viewer.scene.requestRender();
  }
  // Fire and smoke over something destroyed, as long as `key` burns (`untilS` real seconds, or until
  // put out). `where()` gives the world point each time, so a fire can follow a moving wreck.
  burn(key,where,{scale=1,untilS=SITE_SMOKE_S}={}){
    if(this.fires.has(key))return;
    this.fires.set(key,{where,scale,until:performance.now()+untilS*1000,random:seeded(`fire:${key}`),fireDue:0,smokeDue:0});
  }
  extinguish(key){
    const fire=this.fires.get(key);
    if(fire?.glow)this.billboards.remove(fire.glow);
    this.fires.delete(key);
  }
  wind(f){return along(this.C,f,WIND.mps*Math.sin(WIND.towardDeg*RAD),WIND.mps*Math.cos(WIND.towardDeg*RAD),0);}
  // Higher up, a column is carried harder by the wind than a blast's low cloud.
  smokeWind(f){return C3scale(this.wind(f),1.8);}

  // ---- an aircraft shot down
  downAircraft(id){
    const C=this.C,item=this.aircraftOf(id),s=item?.shown;
    if(!s||!item.spec)return;
    const random=seeded(`down:${id}`);
    const wreck={id,falling:true,model:null,lat:s.lat,lon:s.lon,alt:s.alt,heading:s.heading,pitch:s.pitch,roll:s.roll,
      // Ground speed and climb in m/s; a hit airframe breaks up and slows quickly.
      vh:Math.max(40,(item.target?.speed??item.plane?.speed??150)*Math.cos(s.pitch*RAD)),vz:(item.target?.speed??150)*Math.sin(s.pitch*RAD),
      rollRate:(random()<.5?-1:1)*(90+random()*140),pitchRate:-(8+random()*14),random,position:new C.Cartesian3(),lastPuff:null,
      // Where it comes down when the map has no ground model there yet: the lowest ground the run
      // has put something on (setFloor).
      floorM:this.floorM??0};
    this.wrecks.set(String(id),wreck);
    void this.loadWreck(wreck,item);
    this.burn(`wreck:${id}`,()=>wreck.position,{scale:item.spec.pixels<30?.5:1,untilS:WRECK_BURN_S});
  }
  async loadWreck(wreck,item){
    const C=this.C,spec=item.spec;
    try{
      const model=await C.Model.fromGltfAsync({url:spec.uri,scale:spec.scale??1,minimumPixelSize:Math.round((spec.pixels??40)*.8),maximumScale:20000,
        forwardAxis:C.Axis.X,upAxis:C.Axis.Y,environmentMapOptions:{enabled:false},show:false,
        modelMatrix:C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(wreck.lon,wreck.lat,wreck.alt+this.geoid())),
        color:C.Color.fromCssColorString('#2a2522'),colorBlendMode:C.ColorBlendMode.MIX,colorBlendAmount:.72});
      if(this.closed||this.wrecks.get(wreck.id)!==wreck){model.destroy();return;}
      wreck.model=this.primitives.add(model);
      this.placeWreck(wreck);
    }catch{/* the fire and smoke still fall */}
  }
  stepWreck(wreck,dtSim,dtReal){
    const C=this.C;
    if(wreck.falling){
      const h=wreck.heading*RAD;
      wreck.vh*=Math.exp(-.35*dtSim);
      wreck.vz=Math.max(-140,wreck.vz-G*dtSim);
      wreck.lat+=wreck.vh*dtSim*Math.cos(h)/M_PER_DEG;
      wreck.lon+=wreck.vh*dtSim*Math.sin(h)/(M_PER_DEG*Math.max(.01,Math.cos(wreck.lat*RAD)));
      wreck.alt+=wreck.vz*dtSim;
      wreck.roll=(wreck.roll+wreck.rollRate*dtSim)%360;
      wreck.pitch=Math.max(-75,wreck.pitch+wreck.pitchRate*dtSim);
      const floor=this.groundAt(wreck.lat,wreck.lon)??this.geoid()+wreck.floorM;
      if(wreck.alt+this.geoid()<=floor){
        wreck.falling=false;wreck.alt=floor-this.geoid();wreck.pitch=-4;wreck.roll=wreck.random()*30-15;
        this.placeWreck(wreck);
        this.explode(wreck.position,{ground:true,scale:1.2,seed:`crash:${wreck.id}`});
        return;
      }
      this.placeWreck(wreck);
      // A trail of black smoke and burning pieces behind it as it falls.
      if(this.near(wreck.position)){
        const last=wreck.lastPuff;
        if(!last||C.Cartesian3.distance(last,wreck.position)>12){
          const f=frame(C,wreck.position),random=wreck.random;
          this.particles.emit({position:wreck.position,velocity:along(C,f,(random()-.5)*4,(random()-.5)*4,2),drag:.5,lift:.6,wind:this.wind(f),
            image:image('smoke'),from:5,to:26+random()*12,life:9+random()*6,color:[.08,.075,.07,.8],fade:[.3,.29,.28,0],rotation:random()*6});
          wreck.lastPuff=C.Cartesian3.clone(wreck.position,wreck.lastPuff);
        }
      }
    }
    void dtReal;
  }
  placeWreck(wreck){
    const C=this.C;
    C.Cartesian3.fromDegrees(wreck.lon,wreck.lat,wreck.alt+this.geoid(),undefined,wreck.position);
    if(!wreck.model)return;
    const hpr=this.scratch.hpr;hpr.heading=(wreck.heading-90)*RAD;hpr.pitch=wreck.pitch*RAD;hpr.roll=wreck.roll*RAD;
    C.Transforms.headingPitchRollToFixedFrame(wreck.position,hpr,C.Ellipsoid.WGS84,undefined,wreck.model.modelMatrix);
    wreck.model.show=true;
  }
  // The ground as the map draws it there (ellipsoid height), or null before its tile is in.
  groundAt(lat,lon){
    const C=this.C,height=this.viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(lon,lat));
    return Number.isFinite(height)?height:null;
  }
  // A height above sea level for a crash where the map has no ground yet.
  setFloor(metres){if(Number.isFinite(metres))this.floorM=metres;}
  near(position,range=PUFF_RANGE_M){
    const camera=this.viewer.scene.camera?.positionWC;
    return !camera||this.C.Cartesian3.distance(camera,position)<range;
  }

  // ---- every frame
  // `dt` is not taken from the caller: its frames may be capped short, and fire and smoke keep
  // their own time (up to a quarter second a frame, so a slow or throttled page still burns at
  // the right pace and a page coming back does not jump).
  tick(now=performance.now()){
    if(this.closed)return false;
    const dt=this.lastTick===undefined?0:Math.min(MAX_FRAME_S,Math.max(0,(now-this.lastTick)/1000));this.lastTick=now;
    const dtSim=this.playing?dt*this.speed:0;
    for(const item of [...this.shots.values()])if(!item.ended)item.scripted?this.stepScripted(item,dtSim):this.stepShot(item,now,dt);
    for(const wreck of this.wrecks.values())this.stepWreck(wreck,dtSim,dt);
    this.stepFires(now,dt);
    this.stepLines(dt);
    this.particles.step(dt);
    return this.busy;
  }
  stepShot(item,now,dt){
    const C=this.C,t=item.target;
    if(!t)return;
    const look=item.look,ease=dt>0?1-Math.exp(-dt/EASE_S):1;
    const carry=this.playing?Math.min(MAX_CARRY_S,(now-t.at)/1000)*this.speed:0;
    const h=t.heading*RAD,run=look.speed*carry,horizontal=run*Math.cos(t.pitch*RAD);
    const lat=t.lat+horizontal*Math.cos(h)/M_PER_DEG,lon=t.lon+horizontal*Math.sin(h)/(M_PER_DEG*Math.max(.01,Math.cos(t.lat*RAD)));
    const alt=t.alt+run*Math.sin(t.pitch*RAD);
    const s=item.shown??={lat,lon,alt,heading:t.heading,pitch:t.pitch};
    const jump=Math.abs(lat-s.lat)*M_PER_DEG>6000||Math.abs(lon-s.lon)*M_PER_DEG>6000,k=jump?1:ease;
    s.lat+=(lat-s.lat)*k;s.lon+=(lon-s.lon)*k;s.alt+=(alt-s.alt)*k;
    s.heading=(s.heading+wrap180(t.heading-s.heading)*k+360)%360;s.pitch+=(t.pitch-s.pitch)*k;
    const previous=C.Cartesian3.clone(item.position,this.scratch.c);
    C.Cartesian3.fromDegrees(s.lon,s.lat,s.alt+this.geoid(),undefined,item.position);
    // Off the rail first, then where the run has it.
    const age=Math.max(0,(this.simTime??item.t0)-item.t0+(this.playing?Math.min(MAX_CARRY_S,(now-t.at)/1000)*this.speed:0));
    if(item.offset){
      const w=1-clamp(age/LAUNCH_BLEND_S,0,1);
      if(w>0)C.Cartesian3.add(item.position,C.Cartesian3.multiplyByScalar(item.offset,w*w*(3-2*w),this.scratch.a),item.position);
      else item.offset=null;
    }
    const f=frame(C,item.position);
    heading(C,f,s.heading,s.pitch,item.direction);
    this.draw(item,previous,age,s.heading,s.pitch,f);
  }
  // A weapon where it is now (item.position, item.direction): the model, the flame, the smoke.
  draw(item,previous,age,headingDeg,pitchDeg,f){
    const C=this.C,look=item.look;
    if(item.model){
      const hpr=this.scratch.hpr;hpr.heading=(headingDeg-90)*RAD;hpr.pitch=pitchDeg*RAD;hpr.roll=0;
      C.Transforms.headingPitchRollToFixedFrame(item.position,hpr,C.Ellipsoid.WGS84,undefined,item.model.modelMatrix);
      item.model.show=true;
    }
    const nozzleX=finite(item.nozzleX)?item.nozzleX:-look.length/2;
    C.Cartesian3.add(item.position,C.Cartesian3.multiplyByScalar(item.direction,nozzleX,this.scratch.a),item.nozzle);
    const phase=motorPhase(look,age);
    this.paintFlame(item,phase,f);
    if(phase||look.smoke===null)this.layTrail(item,previous,phase);
  }
  // ---- strikes the run does not fly (MissionSim)
  // Rounds of `kind` from the world point `from` to `to` (Cartesian3), `count` of them `gapS` of the
  // run apart; `key` is what they are for (inbound(key) holds while one is on its way).
  strike({key,from,to,kind='ATGM',count=1,gapS=.4}){
    const C=this.C,look=WEAPON_LOOKS[kind]??WEAPON_LOOKS.ATGM;
    if(!from||!to||this.closed)return;
    const random=seeded(`${key}:${this.serial}`);
    for(let k=0;k<count;k++){
      const id=`${key}#${++this.serial}`;
      // A salvo spreads a little on the ground.
      const scatter=count>1?along(C,frame(C,to),(random()-.5)*30,(random()-.5)*30,0):C.Cartesian3.ZERO;
      const aim=C.Cartesian3.add(to,scatter,new C.Cartesian3());
      const length=Math.max(1,C.Cartesian3.distance(from,aim));
      const item={id,look,smoke:SMOKE[look.smoke??'none'],data:{id,kind},t0:0,random:seeded(id),shown:null,target:null,ended:false,
        model:null,position:C.Cartesian3.clone(from),nozzle:C.Cartesian3.clone(from),direction:new C.Cartesian3(1,0,0),
        lastPuff:null,lastLine:null,chunk:null,flames:[],offset:null,
        scripted:{key,from:C.Cartesian3.clone(from),to:aim,length,flown:0,wait:k*gapS,launched:false,
          loft:Math.min(60,length*.04),up:C.Ellipsoid.WGS84.geodeticSurfaceNormal(from,new C.Cartesian3())}};
      this.shots.set(id,item);
      this.inboundKeys.set(key,(this.inboundKeys.get(key)??0)+1);
      void this.loadMunition(item);
    }
    this.viewer.scene.requestRender();
  }
  inbound(key){return (this.inboundKeys.get(key)??0)>0;}
  stepScripted(item,dtSim){
    const C=this.C,sc=item.scripted,look=item.look;
    if(sc.wait>0){sc.wait-=dtSim;if(sc.wait>0)return;}
    if(!sc.launched){
      sc.launched=true;
      this.launchBurst(item,sc.from,C.Cartesian3.normalize(C.Cartesian3.subtract(sc.to,sc.from,new C.Cartesian3()),new C.Cartesian3()));
    }
    sc.flown+=dtSim;
    const u=Math.min(1,sc.flown*look.speed/sc.length);
    const previous=C.Cartesian3.clone(item.position,this.scratch.c);
    // A shallow arc: up by `loft` half-way, as a missile climbs a little and dives onto its target.
    C.Cartesian3.lerp(sc.from,sc.to,u,item.position);
    C.Cartesian3.add(item.position,C.Cartesian3.multiplyByScalar(sc.up,sc.loft*Math.sin(Math.PI*u),this.scratch.a),item.position);
    const slope=C.Cartesian3.add(C.Cartesian3.subtract(sc.to,sc.from,this.scratch.b),
      C.Cartesian3.multiplyByScalar(sc.up,sc.loft*Math.PI*Math.cos(Math.PI*u),this.scratch.a),this.scratch.b);
    C.Cartesian3.normalize(slope,item.direction);
    const f=frame(C,item.position);
    const east=C.Cartesian3.dot(item.direction,f.east),north=C.Cartesian3.dot(item.direction,f.north),up=C.Cartesian3.dot(item.direction,f.up);
    this.draw(item,previous,sc.flown,(Math.atan2(east,north)/RAD+360)%360,Math.asin(clamp(up,-1,1))/RAD,f);
    if(u>=1){
      item.ended=true;this.dropShot(item);this.shots.delete(item.id);
      this.inboundKeys.set(sc.key,Math.max(0,(this.inboundKeys.get(sc.key)??1)-1));
      this.explode(sc.to,{ground:true,scale:look.blast,seed:item.id});
    }
  }
  // The motor's flame: a few glowing discs strung back from the nozzle (longer while boosting) and a
  // glow that stays a few pixels wide however far away it is.
  paintFlame(item,phase,f){
    const C=this.C,look=item.look;
    if(!phase||look.motor==='turbojet'&&!this.near(item.nozzle,6000)){for(const flame of item.flames)flame.billboard.show=false;return;}
    if(!item.flames.length){
      for(let k=0;k<5;k++)item.flames.push({billboard:this.billboards.add({image:image(k===4?'flash':'fire'),sizeInMeters:k!==4,show:false,
        disableDepthTestDistance:k===4?Number.POSITIVE_INFINITY:0}),tint:new C.Color()});
    }
    const boost=phase==='boost',size=Math.max(.8,look.length*(boost?.7:.45))*(look.motor==='ramjet'?.6:look.motor==='turbojet'?.25:1);
    const flicker=.85+.3*Math.random(),plume=size*(boost?3.2:2.2);
    item.flames.forEach((flame,k)=>{
      const b=flame.billboard;
      if(k===4){
        // The far glow.
        const px=(boost?18:look.motor==='rocket'?14:look.motor==='ramjet'?8:4)*flicker;
        b.position=item.nozzle;b.width=b.height=px;flame.tint.red=1;flame.tint.green=.9;flame.tint.blue=.7;flame.tint.alpha=look.motor==='turbojet'?.4:.85;
        b.color=flame.tint;b.show=true;return;
      }
      // Each disc sits behind the nozzle by half its size, so the body does not hide the flame.
      const along=k/3,offset=-plume*along-size*(1-.55*along)*.5;
      b.position=C.Cartesian3.add(item.nozzle,C.Cartesian3.multiplyByScalar(item.direction,offset,this.scratch.b),new C.Cartesian3());
      b.width=b.height=size*(1-.55*along)*flicker;
      flame.tint.red=1;flame.tint.green=.95-.35*along;flame.tint.blue=.8-.6*along;flame.tint.alpha=(1-.6*along)*(look.motor==='rocket'?1:.6);
      b.color=flame.tint;b.show=true;
    });
    void f;
  }
  // Smoke left behind: puffs near the camera, and a thin line laid in chunks that fade on their own.
  layTrail(item,previous,phase){
    const C=this.C,smoke=item.smoke,look=item.look;
    const boosting=phase==='boost';
    const lineWidth=smoke.line*(boosting?1.4:1),lineAlpha=look.smoke?SHOT_LINE_ALPHA.smoke:SHOT_LINE_ALPHA.none;
    const last=item.lastLine;
    if(!last||C.Cartesian3.distance(last,item.nozzle)>Math.max(25,look.speed*.05)){
      let chunk=item.chunk;
      if(!chunk||chunk.points.length>=14||chunk.width!==lineWidth){
        const start=chunk?[chunk.points.at(-1)]:last?[C.Cartesian3.clone(last)]:[];
        chunk=item.chunk={points:start,age:0,life:smoke.lineS,alpha:lineAlpha,width:lineWidth,
          polyline:this.lines.add({positions:start,width:lineWidth,material:C.Material.fromType('Color',{color:new C.Color(.92,.92,.9,lineAlpha)})})};
        this.trails.push(chunk);
      }
      chunk.points.push(C.Cartesian3.clone(item.nozzle));
      chunk.polyline.positions=chunk.points;
      item.lastLine=C.Cartesian3.clone(item.nozzle,item.lastLine??undefined);
    }
    if(!look.smoke||!smoke.every||!this.near(item.nozzle))return;
    // Puffs every `every` metres along the way the nozzle went this frame.
    const from=item.lastPuff??previous,gap=C.Cartesian3.distance(from,item.nozzle);
    const spacing=Math.max(smoke.every*(boosting?.7:1),gap/40);
    if(gap<spacing)return;
    const f=frame(C,item.nozzle),wind=this.wind(f),random=item.random,count=Math.floor(gap/spacing);
    for(let k=1;k<=count;k++){
      const at=C.Cartesian3.lerp(from,item.nozzle,k/count,new C.Cartesian3());
      const big=boosting?1.5:1;
      this.particles.emit({position:at,velocity:along(C,f,(random()-.5)*2,(random()-.5)*2,.5+random()),drag:.3,lift:.15,wind,image:image('smoke'),
        from:smoke.from*big,to:(smoke.to+random()*smoke.to*.4)*big,life:smoke.life*(.8+random()*.4),
        color:[smoke.shade,smoke.shade,smoke.shade*.98,smoke.alpha],fade:[smoke.shade*.85,smoke.shade*.85,smoke.shade*.84,0],rotation:random()*6,
        spin:(random()-.5)*.1,grow:.45});
    }
    item.lastPuff=C.Cartesian3.clone(item.nozzle,item.lastPuff??undefined);
  }
  stepLines(dt){
    for(let i=this.trails.length-1;i>=0;i--){
      const chunk=this.trails[i];chunk.age+=dt;
      const f=chunk.age/chunk.life;
      if(f>=1){this.lines.remove(chunk.polyline);this.trails.splice(i,1);continue;}
      // Fresh smoke holds, then thins out.
      chunk.polyline.material.uniforms.color.alpha=chunk.alpha*(f<.3?1:1-(f-.3)/.7);
    }
  }
  stepFires(now,dt){
    const C=this.C,P=this.particles;
    for(const [key,fire] of this.fires){
      if(now>fire.until){this.extinguish(key);continue;}
      const where=fire.where();
      // A flicker a few pixels wide, so a burning site still shows from far out.
      if(where){
        fire.glow??=this.billboards.add({image:image('fire'),sizeInMeters:false,disableDepthTestDistance:0});
        const flicker=.8+.4*fire.random();
        fire.glow.position=where;fire.glow.width=fire.glow.height=Math.round(9*Math.sqrt(fire.scale)*flicker);
        fire.glowTint??=new C.Color(1,.75,.4,.85);fire.glowTint.alpha=.6+.3*flicker;fire.glow.color=fire.glowTint;fire.glow.show=true;
      }
      if(!where||!this.near(where,PUFF_RANGE_M*1.6))continue;
      const f=frame(C,where),random=fire.random,s=fire.scale,r=Math.sqrt(s);
      fire.fireDue+=dt*10*s;fire.smokeDue+=dt*2.4*r;
      while(fire.fireDue>=1){
        fire.fireDue--;
        const at=C.Cartesian3.add(where,along(C,f,(random()-.5)*6*s,(random()-.5)*6*s,random()*2),new C.Cartesian3());
        P.emit({position:at,velocity:along(C,f,(random()-.5)*1.5,(random()-.5)*1.5,3+random()*4),drag:.6,lift:2,image:image('fire'),
          from:(2.5+random()*2)*r,to:(5+random()*5)*r,life:.6+random()*.8,color:[1,.82,.45,.95],fade:[.55,.15,.04,0],rotation:random()*6,grow:.6});
      }
      while(fire.smokeDue>=1){
        fire.smokeDue--;
        const at=C.Cartesian3.add(where,along(C,f,(random()-.5)*5*s,(random()-.5)*5*s,4+random()*4),new C.Cartesian3());
        P.emit({position:at,velocity:along(C,f,(random()-.5)*1.5,(random()-.5)*1.5,9+random()*6),drag:.12,lift:.7,wind:this.smokeWind(f),
          image:image('smoke'),from:(4+random()*3)*r,to:(14+random()*14)*s,life:16+random()*10,color:[.08,.075,.07,.78],fade:[.34,.33,.32,0],
          rotation:random()*6,spin:(random()-.5)*.08,grow:.7});
      }
    }
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    const viewer=this.viewer;
    if(viewer&&!viewer.isDestroyed())viewer.scene.primitives.remove(this.primitives);
    this.shots.clear();this.trails=[];this.wrecks.clear();this.fires.clear();
  }
}
