// Landing gear of a library aircraft that records an articulated gear (asset.json flight_visual.landing_gear, built
// by kp2a_landing_gear.py): oleo struts that compress under the aircraft's weight and bounce at touchdown, scissor
// links that fold with the piston, wheels that roll with the ground speed, a nose wheel that steers into a taxi turn,
// and a taxi/landing light.
//
// The model is drawn with the struts fully extended and the wheels on the ground datum. On the ground the struts
// compress to their static stroke and the body is lowered by the same height (update() returns it), so the wheels
// stay on the ground at every instant: at touchdown, while settling, and as the aircraft lifts off.
//
// Wheels turn by the ground they pass over, backwards when the aircraft backs up. Where the record says how far ahead of
// the main axle and to starboard a wheel stands (`at`, evtol_running_gear.py) it goes by its own ground: further on the
// outside of a turn, and by the step the aircraft was drawn to make, so that it does not slip at any playback speed.
//
// Inputs are read off how the aircraft is drawn moving (positions, heading, flight phase), like the control
// surfaces: they are display figures, not the gear loads of a flight model. Every part is written as its authored
// matrix with the movement added, never as last frame's result with more added.

import {OverheadLights} from './airframe_lighting.js';

const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const wrapPi=a=>((a+3*Math.PI)%(2*Math.PI))-Math.PI;
const known=v=>Number.isFinite(v)?v:0;

export const GROUND_PHASES=new Set(['parked','gate_in','gate_out','charge','taxi','taxi_in','taxi_out','pushback','ground','turnaround']);
export const LIGHT_PHASES=new Set(['takeoff','landing','approach','final','descent']);
export const GEAR_GROUND={omega:2*Math.PI*1.55,zeta:.32};   // oleo on the ground: about 0.65 s per bounce
export const GEAR_AIR={omega:2*Math.PI*.9,zeta:1};           // extending after lift-off: no overshoot
export const LIFTOFF_M=.08;          // height above the touchdown point at which the wheels leave the ground
export const SETTLE_S=.3;            // a landing that has stopped descending this long is on its wheels
export const MAX_SINK_MPS=2.5;
export const STEER_RATE_DEG_S=60;

function ease(previous,value,dt,tau){return previous===undefined||!(dt>0)?value:previous+(value-previous)*(1-Math.exp(-dt/tau));}

// How far a drawn step went the way the nose points: from state.x, y, z to x, y, z.
export function alongNose(state,x,y,z,heading){
  const dx=x-state.x,dy=y-state.y,dz=z-state.z,cos=Math.cos(heading),sin=Math.sin(heading),r=Math.hypot(x,y,z),q=Math.hypot(x,y);
  if(r<1e6)return dx*cos+dy*sin;
  return (dz*q-z*(dx*x+dy*y)/q)/r*cos+(dy*x-dx*y)/q*sin;               // its north and its east
}

// What the gear feels this frame, from the drawn state. `state` is kept per aircraft between frames.
// input: {dt, phase, airborne (true/false when the source says so), height_m, x, y, z (ECEF metres, or metres north and
// east of a near point), heading_rad (of the nose, clockwise from north)}. speed_mps comes back along the nose:
// negative when the aircraft backs up.
export function gearInput(state,input) {
  const {dt,phase,airborne,height_m:h,x,y,z,heading_rad:heading}=input;
  let drawn;
  if(dt>0 && state.x!==undefined){
    const dh=h-state.h,d=Math.hypot(x-state.x,y-state.y,z-state.z);
    state.speed=ease(state.speed,Math.sqrt(Math.max(0,d*d-dh*dh))/dt,dt,.25);
    state.vz=ease(state.vz,dh/dt,dt,.2);
    const turn=known(wrapPi(heading-state.heading)),along=alongNose(state,x,y,z,heading-turn/2);
    if(Number.isFinite(along)){state.along=ease(state.along,along/dt,dt,.25);drawn={ahead_m:along,turn_rad:turn};}
    state.yaw=ease(state.yaw,turn/dt,dt,.35);
  }
  state.x=x;state.y=y;state.z=z;state.h=h;state.heading=heading;
  const vz=state.vz??0;
  // the recent descent rate, held as a slowly fading peak: the touchdown sink once the descent has stopped
  state.sink=Math.max((state.sink??0)*Math.exp(-(dt||0)/1.5),-vz);
  if(vz<-.12)state.sinkAge=0;else state.sinkAge=(state.sinkAge??99)+(dt||0);
  let wow;
  if(airborne===true)wow=false;
  else if(airborne===false || GROUND_PHASES.has(phase))wow=true;
  else if(state.wow && Number.isFinite(state.groundH))wow=h-state.groundH<LIFTOFF_M;       // taking off
  else if(!state.wow && state.sinkAge<3 && Math.abs(vz)<.03){                               // landing: stopped descending
    state.still=(state.still??0)+(dt||0);wow=state.still>=SETTLE_S;
  } else {state.still=0;wow=false;}
  const touchdown=wow && state.wow===false;
  if(wow && (GROUND_PHASES.has(phase)||airborne===false||touchdown||!Number.isFinite(state.groundH)))state.groundH=Math.min(h,state.groundH??h);
  if(wow && GROUND_PHASES.has(phase))state.groundH=h;
  if(!wow)state.groundH=undefined;
  state.wow=wow;
  // At a gate the last short, tight turns can be as slow as 0.3 m/s.
  // Prefer observed wheel travel and yaw to a difference across sparse samples.
  const speed=Number.isFinite(input.speed_mps)?Math.abs(input.speed_mps):state.speed??0;
  const yaw=Number.isFinite(input.yaw_rate_rad_s)?input.yaw_rate_rad_s:state.yaw??0;
  state.taxi=wow&&speed>(state.taxi?.045:.14);
  return {wow,touchdown,sink_mps:touchdown && state.sinkAge<3?clamp(state.sink??0,0,MAX_SINK_MPS):0,
    speed_mps:!wow?0:speed&&state.along<0?-speed:speed,yaw_rate_rad_s:yaw,drawn,light:state.taxi||LIGHT_PHASES.has(phase)};
}

function interpolate(table,c){
  if(!table?.length)return [0,0];
  if(c<=table[0][0])return [table[0][1],table[0][2]];
  for(let i=1;i<table.length;i++){
    if(c<=table[i][0]){const a=table[i-1],b=table[i],f=(c-a[0])/(b[0]-a[0]||1);return [a[1]+(b[1]-a[1])*f,a[2]+(b[2]-a[2])*f];}
  }
  const last=table[table.length-1];return [last[1],last[2]];
}

export class GearPose {
  // spec: flight_visual.landing_gear; scale: displayed metres per model unit (the model's own scale).
  constructor(C,spec,scale=1){
    this.C=C;this.spec=spec;this.scale=scale>0?scale:1;this.legs=[];this.missing=[];this.wow=null;this.ready=false;
    this.q=new C.Quaternion();this.m3=new C.Matrix3();this.v3=new C.Cartesian3();
  }
  part(model,name,axis){
    const C=this.C,node=name?model.getNode(name):null;if(!node){if(name)this.missing.push(name);return null;}
    const rest=C.Matrix4.clone(node.originalMatrix??node.matrix,new C.Matrix4());
    return {node,rest,origin:C.Matrix4.getTranslation(rest,new C.Cartesian3()),basis:C.Matrix4.getMatrix3(rest,new C.Matrix3()),
      axis:axis?C.Cartesian3.normalize(C.Cartesian3.fromArray(axis),new C.Cartesian3()):null,out:new C.Matrix4(),rot:new C.Matrix3(),value:null};
  }
  attach(model){
    const C=this.C;this.legs=[];this.missing=[];
    if(this.spec?.kind!=='wheels' && this.spec?.kind!=='skid')return 0;
    for(const leg of this.spec.legs??[]){
      const piston=this.part(model,leg.piston,leg.axis);if(!piston)continue;
      this.legs.push({spec:leg,piston,c:0,v:0,axisY:Math.abs(leg.axis?.[1]??1),
        wheels:(leg.wheels??[]).map(w=>({...this.part(model,w.node,w.axis),radius:w.radius,at:w.at,angle:0,rate:0})).filter(w=>w.node),
        upper:this.part(model,leg.links?.upper,leg.links?.axis),lower:this.part(model,leg.links?.lower,leg.links?.axis),
        steer:leg.steer?this.part(model,leg.steer.node,leg.steer.axis):null,steerAngle:0});
    }
    const light=this.spec.light;
    this.light=light?this.part(model,light.on):null;
    if(this.light){this.light.scaleUp=1/(light.collapsed_scale||1);this.light.on=null;}
    const fixed=this.spec.legs?.[0]?.piston==='KP2A_SKID_gear'&&model.getNode('KP2A_cabin_precision_trim');
    if(fixed)this.light={fixed:true,on:null};
    const overhead=light?.on==='KP2A_gear_taxi_light_on'||this.spec.legs?.[0]?.piston==='KP2A_SKID_gear';
    this.lamps=overhead?new OverheadLights(model,Boolean(this.light),on=>this.switchLens(on)):null;
    this.ready=this.legs.length>0;return this.legs.length;
  }
  // Rewinding the recorded flight must not carry the old touchdown impulse
  // or the wheel spin into the next pose. Keep the same authored rest matrices.
  reset(){
    this.wow=null;
    for(const leg of this.legs){
      leg.c=leg.v=leg.steerAngle=0;
      for(const w of leg.wheels){w.angle=w.rate=0;this.turn(w,0);}
    }
  }
  turn(part,angle){
    if(!part || angle===part.value)return;part.value=angle;const C=this.C;
    C.Quaternion.fromAxisAngle(part.axis,angle,this.q);C.Matrix3.fromQuaternion(this.q,this.m3);
    C.Matrix3.multiply(this.m3,part.basis,part.rot);part.node.matrix=C.Matrix4.fromRotationTranslation(part.rot,part.origin,part.out);
  }
  // dt seconds; input from gearInput(). Returns how far to lower the body, in model units.
  // input.loads (optional, by leg name): the share of its parked weight a leg carries, from a flight model's gear
  // (VehicleTwin): its strut is pressed that much of its static stroke, less while the rotors lift the aircraft
  // off it, more as it lands. Without it a leg on the ground carries its static share.
  // input.drawn (optional): {ahead_m, turn_rad}, the step drawn since the last frame, along the nose and clockwise.
  update(dt,input){
    if(!this.ready)return 0;
    const C=this.C,step=clamp(Number.isFinite(dt)?dt:0,0,.25),wow=Boolean(input?.wow);
    const first=this.wow===null,drawn=wow&&Number.isFinite(input.drawn?.ahead_m+input.drawn?.turn_rad)?input.drawn:null;
    let drop=0;
    for(const leg of this.legs){
      const s=leg.spec,load=input?.loads?.[s.name];
      const target=wow?(Number.isFinite(load)?clamp(s.static*load,0,s.max):s.static):0;
      if(first){leg.c=target;leg.v=0;}
      else{
        if(input?.touchdown)leg.v+=clamp(input.sink_mps??0,0,MAX_SINK_MPS)/this.scale/Math.max(.3,leg.axisY);
        const {omega,zeta}=wow?GEAR_GROUND:GEAR_AIR;
        for(let t=step;t>1e-9;t-=1/120){
          const h=Math.min(t,1/120);
          leg.v+=(omega*omega*(target-leg.c)-2*zeta*omega*leg.v)*h;leg.c+=leg.v*h;
          if(leg.c<0){leg.c=0;if(leg.v<0)leg.v=0;}
          if(leg.c>s.max){leg.c=s.max;if(leg.v>0)leg.v=0;}
        }
      }
      drop+=leg.c*leg.axisY;
      // piston slides up its strut by c
      const p=leg.piston;
      if(p.value!==leg.c){p.value=leg.c;
        C.Cartesian3.add(p.origin,C.Cartesian3.multiplyByScalar(p.axis,leg.c,this.v3),this.v3);
        p.node.matrix=C.Matrix4.fromRotationTranslation(p.basis,this.v3,p.out);}
      const [upper,lower]=interpolate(s.links?.table,leg.c);
      this.turn(leg.upper,upper*Math.PI/180);this.turn(leg.lower,lower*Math.PI/180);
      // the nose wheel follows the turn the aircraft is making on the ground, and centres in the air
      const speed=known(input?.speed_mps),yaw=known(input?.yaw_rate_rad_s);
      if(leg.steer){
        const wheelbase=(this.spec.wheelbase_file??0)*this.scale;
        const limit=(s.steer.max_deg??50)*Math.PI/180,rate=STEER_RATE_DEG_S*Math.PI/180*step;
        let want=0;
        if(wow&&wheelbase>0){
          if(Math.abs(speed)>.075)want=-Math.atan(wheelbase*yaw/speed);
          else if(Math.abs(yaw)>.03&&leg.wheels[0]?.at)want=-Math.sign(yaw)*limit;       // turning on the spot
        }
        const targetAngle=clamp(want,-limit,limit);
        if(first&&step===0)leg.steerAngle=targetAngle;
        else leg.steerAngle+=clamp(targetAngle-leg.steerAngle,-rate,rate);
        this.turn(leg.steer,leg.steerAngle);
      }
      // wheels roll by the ground they pass over; once off the ground they spin down
      for(const w of leg.wheels){
        const round=w.radius*this.scale;
        const passed=(along,turned)=>{
          if(!w.at)return along;
          const [ahead,starboard]=w.at,angle=leg.steerAngle,swing=turned*this.scale;
          return (along-swing*starboard)*Math.cos(angle)-swing*ahead*Math.sin(angle);
        };
        w.rate=wow?passed(speed,yaw)/round:w.rate*Math.exp(-step/.8);
        const turned=w.at&&drawn?passed(drawn.ahead_m,drawn.turn_rad)/round:Math.abs(w.rate)>1e-3?w.rate*step:0;
        if(Math.abs(turned)>1e-6){w.angle=(w.angle-turned)%(2*Math.PI);this.turn(w,w.angle);}
      }
    }
    if(this.lamps)this.lamps.observe(input);
    else this.switchLens(Boolean(input?.light));
    this.wow=wow;
    return drop/this.legs.length;
  }
  switchLens(on){
    if(this.light && this.light.on!==on){
      const l=this.light,C=this.C;l.on=on;
      if(l.fixed)return;
      if(l.on){C.Matrix3.multiplyByScalar(l.basis,l.scaleUp,l.rot);l.node.matrix=C.Matrix4.fromRotationTranslation(l.rot,l.origin,l.out);}
      else l.node.matrix=C.Matrix4.clone(l.rest,l.out);
    }
  }
  get state(){return {wow:this.wow,legs:this.legs.map(l=>({name:l.spec.name,compression:l.c,steer_deg:l.steer?l.steerAngle*180/Math.PI:null})),light:this.light?.on??null};}
}
