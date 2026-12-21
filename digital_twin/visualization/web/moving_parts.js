// Control surfaces and propellers of the library's procedural aircraft, moved while they fly.
//
// Those models (build_mumt_uav_models.py) put each moving part in a node of its own whose
// origin is the pivot, and the library records in the asset's `moving_parts`: for a control
// surface the hinge, the side a positive angle moves its trailing edge to (`toward`), where
// it sits (`at`), how it answers the three commands (`mix`) and how far it travels; for a
// propeller the shaft and a turning rate. Nothing here knows a particular aircraft.
//
// The commands are read off how the aircraft is drawn moving: roll rate for the ailerons,
// pitch rate and the pull a banked turn needs for the elevators, rudder with the roll and the
// turn. They make the surfaces move the way a pilot's or an autopilot's would; they are display
// figures, not the control laws of any aircraft. Each surface follows its command through a
// short servo lag, so nothing snaps.
//
// Signs: roll right (starboard wing down), nose up and nose right are positive, as the map's
// heading-pitch-roll draws them. In the model's axes (+X nose, +Y up, +Z starboard) a tail
// surface pushes its tail away from the side its trailing edge goes to, so for a surface
// whose trailing edge goes toward t:
//   nose up    wants the tail pushed down:        angle = pitch * t.y
//   nose right wants the tail pushed to port:     angle = yaw * t.z
//   roll right wants force along X × at (round the nose axis): angle = -roll * t·(X × at)/|at|
//
// A part is written as its authored matrix with the movement added, never as last frame's
// result with more added, so nothing drifts off its mount over a long flight.

export const SERVO_S=.12;          // how quickly a surface follows its command (s)
export const ROLL_RATE_FULL=30;    // roll rate that puts the ailerons fully over (deg/s)
export const PITCH_RATE_FULL=8;    // pitch rate that puts the elevators fully over (deg/s)
export const TURN_PULL=.6;         // elevator for each g above one a banked turn needs
export const YAW_WITH_ROLL=.25;    // rudder put in with the ailerons
export const TURN_RATE_FULL=20;    // turn rate (deg/s) that puts the rudder half over
export const MAX_STEP_S=1/24;      // the most one frame may move the parts by (a tab coming back)

const RAD=Math.PI/180;
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const wrap180=a=>((a+540)%360)-180;

// The three commands (-1..1) from two attitudes (degrees) dt seconds apart. A turn adds
// rudder too: some aircraft (the swarm drones) are flown without a bank angle, and their
// tails still have to steer them round.
export function commands(previous,current,dt){
  if(!previous||!current||!(dt>0))return {roll:0,pitch:0,yaw:0};
  const rollRate=wrap180(current.roll-previous.roll)/dt;
  const pitchRate=(current.pitch-previous.pitch)/dt;
  const turnRate=Number.isFinite(current.heading)&&Number.isFinite(previous.heading)?wrap180(current.heading-previous.heading)/dt:0;
  const bank=Math.min(75,Math.abs(current.roll))*RAD;
  const pull=(1/Math.cos(bank)-1)*TURN_PULL;
  const roll=clamp(rollRate/ROLL_RATE_FULL,-1,1);
  return {roll,pitch:clamp(pitchRate/PITCH_RATE_FULL+pull,-1,1),
    yaw:clamp(roll*YAW_WITH_ROLL+.5*turnRate/TURN_RATE_FULL,-1,1)};
}

// How far over a surface goes for those commands, as a share of its travel (-1..1).
export function deflection(surface,command){
  const t=surface.toward??[0,0,0],at=surface.at??[0,0,0],mix=surface.mix??{};
  const r=Math.hypot(at[1],at[2]);
  const around=r>1e-6?t[1]*(-at[2]/r)+t[2]*(at[1]/r):0;
  return clamp((mix.pitch??0)*command.pitch*t[1]+(mix.yaw??0)*command.yaw*t[2]-(mix.roll??0)*command.roll*around,-1,1);
}

export class MovingParts{
  // `record` is the asset's moving_parts; nodes the model does not have are left out.
  constructor(C,model,record){
    this.C=C;this.previous=null;
    const take=(entry,key)=>{
      const node=model?.getNode?.(entry?.node);
      const axis=entry?.[key];
      if(!node||!Array.isArray(axis))return null;
      return {...entry,node,axis:C.Cartesian3.normalize(new C.Cartesian3(...axis),new C.Cartesian3()),
        authored:C.Matrix4.clone(node.originalMatrix??node.matrix),angle:0,
        q:new C.Quaternion(),m3:new C.Matrix3(),out:new C.Matrix4()};
    };
    this.surfaces=(record?.surfaces??[]).map(entry=>take(entry,'hinge')).filter(Boolean);
    this.propellers=(record?.propellers??[]).map(entry=>take(entry,'axis')).filter(Boolean);
  }
  get size(){return this.surfaces.length+this.propellers.length;}
  // One frame: `attitude` is how the aircraft is drawn now ({roll, pitch} in degrees);
  // `running` is whether it is flying (the run plays and it is whole). True when a part moved.
  update(dt,attitude,running=true){
    const step=Math.min(MAX_STEP_S,Math.max(0,Number(dt)||0));
    if(!(step>0)){this.remember(attitude);return false;}
    const command=running?commands(this.previous,attitude,Number(dt)):{roll:0,pitch:0,yaw:0};
    this.remember(attitude);
    const follow=1-Math.exp(-step/SERVO_S);
    let moved=false;
    for(const part of this.surfaces){
      const want=deflection(part,command)*(Number(part.max_deg)||0)*RAD;
      const next=part.angle+(want-part.angle)*follow;
      if(Math.abs(next-part.angle)>1e-5){part.angle=next;this.set(part);moved=true;}
    }
    if(running)for(const part of this.propellers){
      const turn=(Number(part.turns_per_s)||0)*2*Math.PI*step*(Number(part.turn)<0?-1:1);
      if(!turn)continue;
      part.angle=(part.angle+turn)%(2*Math.PI);this.set(part);moved=true;
    }
    return moved;
  }
  remember(attitude){
    if(attitude)this.previous={roll:Number(attitude.roll)||0,pitch:Number(attitude.pitch)||0,
      heading:Number.isFinite(Number(attitude.heading))?Number(attitude.heading):NaN};
  }
  set(part){
    const C=this.C;
    C.Quaternion.fromAxisAngle(part.axis,part.angle,part.q);
    part.node.matrix=C.Matrix4.multiplyByMatrix3(part.authored,C.Matrix3.fromQuaternion(part.q,part.m3),part.out);
  }
  // Every part back where the model put it.
  detach(){
    for(const part of [...this.surfaces,...this.propellers])part.node.matrix=part.authored;
    this.surfaces=[];this.propellers=[];
  }
}

// The asset's moving_parts, read once per model from the asset.json beside it.
const records=new Map();
export function movingPartsRecord(modelUrl,fetch=(...args)=>globalThis.fetch(...args)){
  const url=String(modelUrl).replace(/model\.glb(\?.*)?$/,'asset.json');
  if(!records.has(url))records.set(url,Promise.resolve().then(()=>fetch(url,{cache:'force-cache'}))
    .then(response=>response?.ok?response.json():null).then(asset=>asset?.moving_parts??null).catch(()=>null));
  return records.get(url);
}

// Attach the parts to a model once it is ready; `onReady(parts)` gets them if there are any.
export async function attachMovingParts(C,model,modelUrl,onReady,fetch){
  const record=await movingPartsRecord(modelUrl,fetch);
  if(!record)return;
  const attach=()=>{if(model.isDestroyed?.())return;const parts=new MovingParts(C,model,record);if(parts.size)onReady(parts);};
  if(model.ready)attach();else model.readyEvent?.addEventListener(attach);
}
