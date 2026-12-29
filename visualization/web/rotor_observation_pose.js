import {RotorSpin, WIDE_EXPOSURE_UNIFORM} from './rotor_spin.js';

// Explicit physical IDs to authored KP2A parts; never rotor-array positions.
const bindings = {
  Prop_FL_actuator: {prop:'AeroDTExport_kari_kp2a_23_KP2A_PublicParts_PropellerA_CW_L',side:'L',
    hinges:['KP2_front_L','AeroDTExport_kari_kp2a_01_KP2A_TiltRotor_L',
      'AeroDTExport_kari_kp2a_10_KP2A_Parts_KP2A_TiltRotorCover_L',
      'AeroDTExport_kari_kp2a_23_KP2A_PublicParts_PropellerA_CW_L']},
  Prop_FR_actuator: {prop:'AeroDTExport_kari_kp2a_24_KP2A_PublicParts_PropellerA_CCW_R',side:'R',
    hinges:['KP2_front_R','AeroDTExport_kari_kp2a_02_KP2A_TiltRotor_R',
      'AeroDTExport_kari_kp2a_09_KP2A_Parts_KP2A_TiltRotorCover_R',
      'AeroDTExport_kari_kp2a_24_KP2A_PublicParts_PropellerA_CCW_R']},
  Prop_RL_actuator: {prop:'AeroDTExport_kari_kp2a_25_KP2A_PublicParts_PropellerB_CCW_L',hinges:[]},
  Prop_RR_actuator: {prop:'AeroDTExport_kari_kp2a_26_KP2A_PublicParts_PropellerB_CW_R',hinges:[]},
};

const quadBindings={
  Prop_FL_actuator:{prop:'AeroDTExport_02_Prop_FL',shroud:'AeroDTExport_01_Shroud_FL'},
  Prop_FR_actuator:{prop:'AeroDTExport_04_Prop_FR',shroud:'AeroDTExport_03_Shroud_FR'},
  Prop_RL_actuator:{prop:'AeroDTExport_06_Prop_RL',shroud:'AeroDTExport_05_Shroud_RL'},
  Prop_RR_actuator:{prop:'AeroDTExport_08_Prop_RR',shroud:'AeroDTExport_07_Shroud_RR'},
};

const jobyAirframe = 'vtol-joby-tiltrotor';
const octoAirframe = 'vtol-octo-tiltrotor';
const measuredAirframes = new Set(['vtol-front-tiltrotor','vtol-quad-tiltrotor',jobyAirframe,octoAirframe]);

function reading(observation,id) {
  const rotors=observation?.rotors;
  return Array.isArray(rotors)?rotors.find(rotor=>rotor.id===id):rotors?.[id];
}

// Native and recorded observations key hinges by servo, while the rig binds by
// rotor. Index each immutable sample once and release it with the playback frame.
const hingeRates = new WeakMap();
function ratesByRotor(tilts) {
  if (!tilts || typeof tilts!=='object') return null;
  let rates=hingeRates.get(tilts);
  if (!rates) {
    rates=new Map();
    for (const hinge of Object.values(tilts)) {
      if (Number.isFinite(hinge?.rate_radps)) rates.set(hinge.rotor_id,hinge.rate_radps);
    }
    hingeRates.set(tilts,rates);
  }
  return rates;
}

function hingeAt(a,b,rateA,rateB,seconds,t) {
  if (!Number.isFinite(b)||!t||a===b) return a;
  if (t===1) return b;
  const delta=b-a;
  if (!(seconds>0)||!Number.isFinite(rateA)||!Number.isFinite(rateB)) return a+delta*t;
  // Cubic with measured endpoint slopes. Keep the two control points in
  // travel order even if the servo stopped or reversed between two packets.
  const left=Math.max(0,rateA*seconds/delta),right=Math.max(0,rateB*seconds/delta);
  const scale=3/Math.max(3,left+right),u=1-t;
  const progress=t*t*(3-2*t)+scale*t*u*(u*left-t*right);
  return a+delta*Math.max(0,Math.min(1,progress));
}

function numberedRotorGroups(spec,propPrefix,hingePrefix,count,negativeFrom=Infinity) {
  const groups = [];
  for (let index = 1; index <= count; index++) {
    const prop = spec?.nodes?.find(node=>node.name===propPrefix+index);
    const hinge = spec?.tilt?.nodes?.find(node=>node.name===hingePrefix+index);
    if (!prop || !hinge) return [];

    // Every Joby pod swings forward for the cruise, and the record's sign says
    // which way that is. The flight model hangs its tail hinges (from the fifth
    // on) on the opposite axis and reads them negative, 0 to -90 degrees with
    // the thrust forward (joby_tiltrotor_config.hpp), so a tail reading turns
    // its node against the record's sign.
    const measuredHinge=index>=negativeFrom?{...hinge,sign:-(hinge.sign??spec.tilt.sign)}:hinge;
    // Each hinge takes its own tilt actuator along, so the rod's eye stays on
    // the horn pin the measured angle has carried round (AMVLab: one of eight).
    const links=(spec.tilt.links??[]).filter(link=>String(link.side??link.id)===String(index));
    groups.push({id:`Prop_${index}_actuator`,spec:{...spec,nodes:[prop],
      tilt:{...spec.tilt,nodes:[measuredHinge],links}}});
  }
  return groups;
}

export function measuredRotorGroups(spec,airframe='vtol-front-tiltrotor') {
  if(spec?.electric){
    return spec.nodes.map((node,i)=>{
      const hinge=spec.tilt?.nodes?.find(h=>h.name==='Tilt_'+i);
      return {id:node.name,spec:{...spec,nodes:[node],tilt:hinge?{...spec.tilt,nodes:[hinge],links:[]}:null}};
    });
  }
  if (airframe===jobyAirframe) return numberedRotorGroups(spec,'AeroDT_Rotor_','Joby_hinge_',6,5);
  if (airframe===octoAirframe) return numberedRotorGroups(spec,'EVTOL_rotor_','EVTOL_hinge_',8);
  if(airframe==='vtol-quad-tiltrotor'){
    if(!Object.values(quadBindings).every(b=>spec?.nodes?.some(n=>n.name===b.prop)))return [];
    return Object.entries(quadBindings).map(([id,b])=>({id,spec:{...spec,
      nodes:[{...spec.nodes.find(n=>n.name===b.prop)}],tilt:{...spec.tilt,
      nodes:(spec.tilt?.nodes??[]).filter(n=>[b.prop,b.shroud].includes(typeof n==='string'?n:n.name)),links:[]}}}));
  }
  if (!Object.values(bindings).every(b=>spec?.nodes?.some(n=>n.name===b.prop))) return [];
  return Object.entries(bindings).map(([id,b])=>{
    const prop={...spec.nodes.find(n=>n.name===b.prop)};
    delete prop.stop_at_tilt_deg;delete prop.start_at_tilt_deg;
    return {id,spec:{...spec,nodes:[prop],tilt:{...spec.tilt,
      nodes:(spec.tilt?.nodes??[]).filter(n=>b.hinges.includes(typeof n==='string'?n:n.name)),
      links:(spec.tilt?.links??[]).filter(n=>(n.side??n.id)===b.side)}}};
  });
}

export class RotorObservationPose {
  constructor(C,spec) {this.C=C;this.spec=spec;this.legacy=new RotorSpin(C,spec);this.groups=[];this.measured=false;}
  get attached(){return this.legacy.attached;}
  // Only zero-exposure shader sweeps are safe to submit while stationary.
  // A legacy opaque rotor disc must remain hidden until the shaft turns.
  stagingSweeps(){
    const uniforms=this.model?.customShader?.uniforms;
    const weights=uniforms?.u_rotorExposure?.value;
    if(!weights)return [];
    // Channels four and up are in the wide set's matrix (more than four sweeps, rotor_spin.js).
    const more=uniforms[WIDE_EXPOSURE_UNIFORM]?.value;
    const warm=[];
    for(const {node,channel} of this.legacy.blurNodes){
      const held=channel<4?weights['xyzw'[channel]]:more?.[channel-4];
      if(channel!=null&&!node.show&&held===0)warm.push(node);
    }
    return warm;
  }
  get missing(){return this.legacy.missing;}
  get counts(){return this.legacy.counts;}
  get angle(){return this.legacy.angle;}
  get tilt(){return this.legacy.tilt;}
  set tilt(value){this.legacy.tilt=value;}
  attach(model,{prepareExposure=false,scene=null}={}) {
    if(this.model)this.detach();
    this.model=model;
    const found=this.legacy.attach(model,null,scene);
    // Changing a Cesium model's custom shader rebuilds every material, including
    // the fuselage and glazing. Stage that variant at zero RPM, before revealing
    // the flight model. Parked/scenery models keep lazy shader allocation.
    if(found&&prepareExposure)this.legacy.exposure?.prepare();
    return found;
  }
  detach(){for(const g of this.groups)g.pose.detach();this.legacy.detach();this.groups=[];this.model=null;this.airframe=null;this.measured=false;}
  bindMeasured(airframe) {
    if(this.measured)return !this.airframe || this.airframe===airframe;
    this.groups=measuredRotorGroups(this.spec,airframe).map(g=>({...g,pose:new RotorSpin(this.C,g.spec)}));
    if(!this.groups.length)return false;
    for(const g of this.groups){
      const previous=this.legacy.parts.find(part=>part.node.name===g.spec.nodes[0].name);
      g.pose.angle=previous?.angle??this.legacy.angle;
      g.pose.tilt=this.legacy.tilt;
      g.pose.attach(this.model,this.legacy.exposure);
      // Attaching poses the linkage at hover; put it where the hinge already is, in case
      // the first reading finds nothing to move (a paused replay in cruise).
      g.pose.linkage.pose(g.pose.tilt);
    }
    this.airframe=airframe;this.measured=true;
    return true;
  }
  // Carry angles only. The old model, its node handles and its shader can
  // be released before the new rig attaches, including during replay pause.
  displayAngles() {
    const read=pose=>({angle:pose.angle,tilt:pose.tilt,
      parts:new Map(pose.parts.map(part=>[part.node.name,part.angle]))});
    return {legacy:read(this.legacy),airframe:this.airframe,
      groups:new Map(this.groups.map(g=>[g.id,read(g.pose)]))};
  }
  resumeAngles(state) {
    if(!state)return;
    const apply=(pose,value)=>{
      if(!value)return;
      pose.angle=value.angle;pose.tilt=value.tilt;
      for(const part of pose.parts)part.angle=value.parts.get(part.node.name)??pose.angle;
      pose.write();pose.linkage.pose(pose.tilt);
    };
    apply(this.legacy,state.legacy);
    if(state.airframe&&this.bindMeasured(state.airframe)){
      for(const g of this.groups)apply(g.pose,state.groups.get(g.id));
    }
  }
  groundSpeed(dt,rate,tiltDeg) {
    // Hold individual angles if the ground record has no pose. In particular
    // do not carry a cruise tilt over a seek to a recorded parked KP-2A.
    const parked=(this.spec?.electric||this.airframe==='vtol-front-tiltrotor')&&tiltDeg===0;
    let moved=false;
    for(const {pose} of this.groups)moved=pose.advance(dt,rate,parked?0:pose.tilt,false)||moved;
    return moved;
  }
  advance(dt,rate,tilt,flying,observation,nextObservation,fraction=0) {
    if(measuredAirframes.has(observation?.airframe)||(this.spec?.electric&&observation?.rotors)){
      if(!this.bindMeasured(observation.airframe))return this.measured?false:this.legacy.advance(dt,rate,tilt,flying);
      const same=observation.airframe===nextObservation?.airframe
        && observation.package_id===nextObservation.package_id
        && observation.package_version===nextObservation.package_version;
      const mix=same?Math.min(1,Math.max(0,fraction)):0;
      const seconds=mix>0?nextObservation.physics_time_s-observation.physics_time_s:0;
      const rates=seconds>0?ratesByRotor(observation.tilts):null;
      const nextRates=rates?ratesByRotor(nextObservation.tilts):null;
      let moved=false;
      for(const g of this.groups){
        const r=reading(observation,g.id);
        if(!Number.isFinite(r?.speed_radps)||!Number.isFinite(r.tilt_actual_rad))continue;
        const next=mix>0?reading(nextObservation,g.id):null;
        const speed=Number.isFinite(next?.speed_radps)?r.speed_radps+(next.speed_radps-r.speed_radps)*mix:r.speed_radps;
        const angle=hingeAt(r.tilt_actual_rad,next?.tilt_actual_rad,rates?.get(g.id),nextRates?.get(g.id),seconds,mix);
        moved=g.pose.advance(dt,speed,angle,flying)||moved;
      }
      return moved;
    }
    // Missing measurements never turn a measured aircraft into an average-tilt animation.
    return this.measured?false:this.legacy.advance(dt,rate,tilt,flying);
  }
}
