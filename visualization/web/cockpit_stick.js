import {CockpitThrottle,throttleFrame,leverMatrix,metricFrame} from './cockpit_throttle.js';
import {controlMesh} from './cockpit_control_mesh.js';
import {stickAngles} from './cockpit_inceptors.js';
const ID='cockpit-stick';
const clamp=x=>Math.max(-1,Math.min(1,Number.isFinite(x)?x:0));
export {stickAngles};
export function stickFromDrag(start,dx,dy){
 if(!Number.isFinite(dx)||!Number.isFinite(dy))return null;
 const x=clamp((start?.x??0)+dx/110),y=clamp((start?.y??0)+dy/110),length=Math.max(1,Math.hypot(x,y));
 return {x:x/length,y:y/length};
}
export class CockpitStick extends CockpitThrottle {
 // A cockpit that records its side-stick (cockpit.controls.stick) has it there; otherwise
 // it stands centred under the NAV display as before.
 placement(profile){const f=throttleFrame(profile);if(!f)return null;return metricFrame(profile,'stick',{...f,anchor:f.anchor.map((v,i)=>v+f.right[i]*f.span*1.10)});}
 build(f){
  const m=controlMesh(this.C,ID,f.metre);
  return {base:m.primitive([m.part('stick_base')],false),lever:m.primitive([m.part('stick_grip')])};
 }
 update(options={}){
  if(!super.update({...options,throttle:0}))return false;
  const C=this.C,a=stickAngles(options.controls),base=leverMatrix(C,this.frame,options.scale);
  let rotation=C.Matrix3.multiply(C.Matrix3.fromRotationX(a.pitch),C.Matrix3.fromRotationZ(a.roll),new C.Matrix3());
  rotation=C.Matrix3.multiply(rotation,C.Matrix3.fromRotationY(a.yaw),rotation);
  const local=C.Matrix4.multiply(base,C.Matrix4.fromRotationTranslation(rotation,C.Cartesian3.ZERO,new C.Matrix4()),new C.Matrix4());
  C.Matrix4.multiply(options.matrix,local,this.lever.modelMatrix);return true;
 }
 grab(position,controls){
  if(!this.shown||this.scene?.pick(position)?.id!==ID)return false;
  this.drag={x:position.x,y:position.y,start:{x:clamp(controls?.roll),y:clamp(controls?.pitch)}};return true;
 }
 move(position){return this.drag?stickFromDrag(this.drag.start,position.x-this.drag.x,position.y-this.drag.y):null;}
}
