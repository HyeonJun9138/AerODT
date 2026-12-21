import {CockpitThrottle,throttleFrame,leverMatrix} from './cockpit_throttle.js?v=20260921-left-throttle';
import {controlMesh} from './cockpit_control_mesh.js';
import {inceptorFrame,stickAngles} from './cockpit_inceptors.js';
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
 placement(profile){const f=throttleFrame(profile);if(!f)return null;return inceptorFrame(profile,'stick',{...f,anchor:f.anchor.map((v,i)=>v+f.right[i]*f.span*1.10)});}
 build(f){
  const m=controlMesh(this.C,ID),w=f.span,h=f.rise;
  const base=[m.box([w*.33,h*.075,h*.33],[0,-h*.05,0],'#303b42'),
    m.box([w*.31,h*.009,h*.31],[0,-h*.083,0],'#11191e'),
    m.cylinder(w*.135,w*.135,h*.035,[0,h*.005,0],'#7f9098')];
  // Alternating tapered folds read as a rubber bellows rather than metal discs.
  for(let i=0;i<5;i++){
   const r=w*(.12-i*.015),y=h*(.028+i*.021);
   base.push(m.cylinder(r*.82,r,h*.010,[0,y,0],'#293239'),
    m.cylinder(r,r*.70,h*.014,[0,y+h*.012,0],'#151d22'));
  }
  for(const x of [-1,1])for(const z of [-1,1])
   base.push(...m.screw(w*.010,[x*w*.14,-h*.0125,z*h*.132]));
  const lean=this.C.Matrix3.fromRotationX(-.12);
  const lever=[m.cylinder(w*.027,w*.024,h*.14,[0,h*.16,0],'#a4b3bb'),
    m.cylinder(w*.038,w*.038,h*.021,[0,h*.196,0],'#63747d'),
    // A shallow, wide heel supports the palm; the grip narrows above it.
    m.oval([w*.105,h*.026,h*.081],[w*.013,h*.216,h*.006],'#46535b'),
    m.oval([w*.096,h*.018,h*.074],[w*.013,h*.231,h*.006],'#202a30'),
    m.oval([w*.063,h*.111,h*.057],[0,h*.316,-h*.018],'#283239',lean),
    m.oval([w*.074,h*.048,h*.061],[w*.004,h*.402,-h*.029],'#39464e',lean),
    // Rear rubber insert and shallow finger ribs, not decorative switches.
    m.oval([w*.048,h*.087,h*.024],[0,h*.320,h*.027],'#151e24',lean)];
  for(let i=0;i<3;i++)lever.push(m.oval([w*.054,h*.010,h*.019],
   [0,h*(.27+i*.036),-h*(.069+i*.004)],'#172127',lean));
  return {base:m.primitive(base,false),lever:m.primitive(lever)};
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
