// The moving parts of the link test's vehicle, each set to what it reports: every rotor
// shaft at its own speed and hinge angle, every control surface at its own angle. Used by
// the view of the airframe alone and by the monitoring map, so the two cannot differ.
import {RotorObservationPose} from './rotor_observation_pose.js';

const RPM_TO_RADPS=Math.PI/30;
const DEGREES=Math.PI/180;
// The rotor readings named the way the measured-pose rig names its shafts.
const SHAFTS=[['FL','Prop_FL_actuator','L'],['FR','Prop_FR_actuator','R'],['RL','Prop_RL_actuator',null],['RR','Prop_RR_actuator',null]];

// What the rig is asked to show: each shaft's own speed and hinge angle. A part that
// reports nothing is not animated from the others: it stands still, rotors up.
export function rotorObservation(vehicle){
  const rotors=new Map((vehicle?.rotors??[]).map(rotor=>[rotor.id,rotor]));
  const tilts=new Map((vehicle?.tilt??[]).map(tilt=>[tilt.id,tilt.deg]));
  const shafts=SHAFTS.map(([id,shaft,side])=>{
    const rpm=rotors.get(id)?.rpm,degrees=side?tilts.get(side):0;
    return {id:shaft,speed_radps:Number.isFinite(rpm)?Math.abs(rpm)*RPM_TO_RADPS:0,tilt_actual_rad:Number.isFinite(degrees)?degrees*DEGREES:0};
  });
  const front=shafts.slice(0,2);
  return {measured:{airframe:'vtol-front-tiltrotor',rotors:shafts},
    rate:shafts.reduce((sum,shaft)=>sum+shaft.speed_radps,0)/shafts.length,
    tilt:front.reduce((sum,shaft)=>sum+shaft.tilt_actual_rad,0)/front.length};
}

export class TwinningRigPose{
  // `rotorSpec` is the model's own description of its rotors, tilt and control surfaces;
  // `surfaceNodes` says which node of the model each reported surface moves.
  constructor(C,{rotorSpec=null,surfaceNodes={}}={}){
    Object.assign(this,{C,rotorSpec,surfaceNodes});
    this.rotor=null;this.surfaces=new Map();
  }
  attach(model){
    const C=this.C;
    this.detach();
    if(this.rotorSpec?.nodes?.length){this.rotor=new RotorObservationPose(C,this.rotorSpec);this.rotor.attach(model);}
    for(const spec of this.rotorSpec?.control_surfaces?.nodes??[]){
      const node=model.getNode(spec.name);if(!node)continue;
      const rest=C.Matrix4.clone(node.originalMatrix??node.matrix,new C.Matrix4());
      this.surfaces.set(spec.name,{node,limit:spec.limit_deg??20,angle:0,
        axis:C.Cartesian3.normalize(C.Cartesian3.fromArray(spec.axis),new C.Cartesian3()),
        origin:C.Matrix4.getTranslation(rest,new C.Cartesian3()),basis:C.Matrix4.getMatrix3(rest,new C.Matrix3())});
    }
  }
  // Moves the parts on by `seconds`; answers whether anything changed and needs drawing.
  advance(seconds,vehicle){
    let moved=false;
    if(this.rotor){
      const asked=rotorObservation(vehicle);
      moved=this.rotor.advance(seconds,asked.rate,asked.tilt,true,asked.measured)||moved;
    }
    return this.poseSurfaces(vehicle)||moved;
  }
  poseSurfaces(vehicle){
    const C=this.C;let moved=false;
    for(const surface of vehicle?.surfaces??[]){
      const part=this.surfaces.get(this.surfaceNodes[surface.id]);
      if(!part||!Number.isFinite(surface.deg))continue;
      const angle=Math.max(-part.limit,Math.min(part.limit,surface.deg))*DEGREES;
      if(angle===part.angle)continue;
      part.angle=angle;moved=true;
      const turn=C.Matrix3.fromQuaternion(C.Quaternion.fromAxisAngle(part.axis,angle,new C.Quaternion()),new C.Matrix3());
      part.node.matrix=C.Matrix4.fromRotationTranslation(C.Matrix3.multiply(turn,part.basis,new C.Matrix3()),part.origin,new C.Matrix4());
    }
    return moved;
  }
  detach(){this.rotor?.detach();this.rotor=null;this.surfaces=new Map();}
}
