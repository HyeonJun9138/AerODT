import {sampleInteractionClip} from './people_cast.js';

// Inverse kinematics for the metre-based cast in build_people.py. The clip still
// drives ordinary walking. Only a traveller entering/leaving the cabin overrides
// these 19 local joint matrices. No animation clock or pose history to rewind.
const rad=Math.PI/180, clamp=v=>Math.max(0,Math.min(1,v));
const smooth=v=>(v=clamp(v),v*v*(3-2*v));
const mix=(a,b,t)=>a+(b-a)*t;
const thigh=.43, shin=.425, reach=thigh+shin-.001;
const limit=x=>Math.max(-1,Math.min(1,x));

function ankle(p,scale,left) {
  // Step numbers increase from the deck to the sill, including on descent.
  const s=p.step, n=p.treads, parity=left?1:0;
  const k=2*Math.floor((s+.5-parity)/2)+parity;
  const u=clamp(s-k-.5), dir=p.down?-1:1;
  const h=i=>p.rise*clamp(i/n);
  const height=mix(h(k),h(k+2),smooth(u*1.74)) - h(s);
  const swing=4*u*(1-u);
  const y=.075+(height+.087*swing)/scale;
  // A shoe's toe extends further than its heel. Put the ankle behind centre.
  const z=dir*(k-.5+2*smooth(u)-s)*p.run/n/scale - .042;
  return {y:mix(y,.075,p.sit),z:mix(z,.56,p.sit),pitch:rad*(p.down?-4:5)*swing*(1-p.sit)};
}

export function stepLegs(p,scale) {
  const l=ankle(p,scale,true),r=ankle(p,scale,false);
  // Support both feet. The lowest reachable hip height wins in double stance.
  const maxHip=foot=>foot.y+Math.sqrt(Math.max(.001,reach**2-foot.z**2));
  const duck=p.duck, bend=p.sit;
  const hip=Math.min(mix(.898-.311*duck-.011*Math.cos(2*Math.PI*p.step),(p.seat_m?p.seat_m/scale:p.seatHeight)+.085,bend),
                     maxHip(l),maxHip(r));
  for(const a of [l,r]){
    const down=hip-a.y, d=Math.hypot(down,a.z);
    a.thigh=Math.atan2(a.z,down)+Math.acos(limit((thigh**2+d*d-shin**2)/(2*thigh*d)));
    a.bend=Math.PI-Math.acos(limit((thigh**2+shin**2-d*d)/(2*thigh*shin)));
  }
  return {l,r,hip};
}

const joints=['pelvis','spine','chest','neck','head',
  ...['l','r'].flatMap(s=>['hip','knee','ankle','toe','shoulder','elbow','wrist'].map(k=>k+'_'+s))];

function rigOf(C,slot) {
  if (slot.rig!==undefined)return slot.rig;
  if (!slot.model?.ready || !slot.model.getNode)return null;
  const bones=Object.create(null);
  for (const name of joints) {
    const node=slot.model.getNode(name);
    if (!node?.originalMatrix) return slot.rig=null; // fallback/unskinned cast
    bones[name]={node,matrix:new C.Matrix4(),bind:node.originalMatrix};
  }
  const size=bones.pelvis.bind[13]/.985;
  if (!(size>0))return slot.rig=null;
  return slot.rig={bones,size,rotation:new C.Matrix3(),scratch:new C.Matrix3(),offset:new C.Cartesian3(),
    previous:new C.Quaternion(),goal:new C.Quaternion(),active:false};
}

export function releasePose(slot) {
  const rig=slot.rig;
  if (rig?.active) {
    for(const name of joints)rig.bones[name].node.matrix=undefined;
    rig.active=false;
    slot.clip=null;
  }
}

const assistanceJoints=['spine','chest','neck','head','shoulder_l','elbow_l','wrist_l','shoulder_r','elbow_r','wrist_r'];

// Free the external joints before sampling idle. Otherwise Cesium retains
// the last reach and each subsequent frame rotates an already posed arm.
export function clearAssistance(slot) {
  if(!slot.assisting)return;
  for(const name of assistanceJoints)slot.rig.bones[name].node.matrix=undefined;
  slot.assisting=false;
}

export function applyAssistance(C,slot,gesture) {
  clearAssistance(slot);
  if(!(gesture?.weight>0))return;
  const rig=rigOf(C,slot);
  if(!rig || rig.active)return;
  sampleInteractionClip(slot);
  const {bones,rotation:R,scratch:S}=rig;
  const {weight,progress,side,action}=gesture;
  function turn(name,x,y=0,z=0) {
    const {node,matrix,bind}=bones[name];
    C.Matrix3.fromRotationX(x*weight*rad,R);
    if(y)C.Matrix3.multiply(R,C.Matrix3.fromRotationY(y*weight*rad,S),R);
    if(z)C.Matrix3.multiply(R,C.Matrix3.fromRotationZ(z*weight*rad,S),R);
    C.Matrix4.multiplyByMatrix3(node.matrix??bind,R,matrix);
    node.matrix=matrix;
  }
  if(action==='deploy'||action==='stow') {
    // Track the descending end with both hands, then reverse on stow.
    const down=action==='deploy'?progress:1-progress;
    turn('spine',5+19*down);
    turn('chest',5+8*down,side*5);
    turn('neck',-6+11*down);
    turn('head',-3+7*down);
    for(const arm of ['l','r']){
      const sign=arm==='l'?1:-1;
      turn('shoulder_'+arm,-68+54*down+sign*4,sign*5,-sign*7);
      turn('elbow_'+arm,-24+14*down);
      turn('wrist_'+arm,12+10*down,sign*18);
    }
  } else {
    // Look at the approaching person before leading them past the landing.
    // On arrival open the opposite arm towards the lounge.
    const departing=action==='guide', sign=departing?side:-side;
    const arm=sign>0?'l':'r', sweep=2*progress-1;
    turn('spine',6,sign*8*sweep);
    turn('chest',2,sign*14*sweep);
    turn('neck',1,sign*9*sweep);
    turn('head',departing?5-16*progress:-10+16*progress,sign*12*(sweep+.27));
    turn('shoulder_'+arm,-40-14*progress,-sign*(12+18*progress),-sign*(22+19*progress));
    turn('elbow_'+arm,-31+19*progress);
    turn('wrist_'+arm,6,sign*55);
  }
  slot.assisting=true;
}

function samePose(before,now) {
  for(const key in now)if(before[key]!==now[key])return false;
  for(const key in before)if(!(key in now))return false;
  return true;
}

export function applyBoardingPose(C,slot,person) {
  const p=person?.pose;
  if (!(p?.weight>0)) {releasePose(slot);return;}
  const rig=rigOf(C,slot);
  if (!rig)return;
  slot.bagArm=false;
  const {bones,size,rotation:R,scratch:S,offset:v,previous,goal}=rig;
  const {Matrix3:M,Matrix4:A,Quaternion:Q}=C;
  if (!rig.active) {
    slot.model.activeAnimations?.removeAll?.();
    rig.active=true;rig.held=null;
  }
  const weight=p.weight, scale=size*(slot.model.scale||1);
  // Who sits or waits has the pose of the picture before: seventeen joints that need not be worked out again.
  const walked=person.stride_m??p.distance;
  if(rig.held&&rig.held.scale===scale&&rig.held.walked===walked&&samePose(rig.held.pose,p))return;
  rig.held={scale,walked,pose:{...p}};
  const {l,r,hip}=stepLegs(p,scale);
  const sit=p.sit, crouch=p.duck*(1-sit), sway=Math.cos(p.step*Math.PI)*(1-sit);
  const shift=Math.sin(p.step*Math.PI)*(1-sit);
  const pelvisX=rad*(6+12*crouch-24*sit), stride=walked/(1.1333333*scale);
  const c=Math.cos(stride*2*Math.PI),s=Math.sin(stride*2*Math.PI);
  // Crossfade at the foot of the steps against a phase-matched stride, even
  // on reverse seek. Original node transforms always retain their bind offset.
  function rotate(name,x,y=0,z=0,walkX=0,walkY=0,walkZ=0) {
    const bone=bones[name];
    M.fromRotationX(x,R);
    if(y) M.multiply(R,M.fromRotationY(y,S),R);
    if(z) M.multiply(R,M.fromRotationZ(z,S),R);
    if(weight<1) {
      Q.fromRotationMatrix(R,goal);
      M.fromRotationX(walkX,R);
      if(walkY)M.multiply(R,M.fromRotationY(walkY,S),R);
      if(walkZ)M.multiply(R,M.fromRotationZ(walkZ,S),R);
      Q.fromRotationMatrix(R,previous);
      M.fromQuaternion(Q.slerp(previous,goal,weight,goal),R);
    }
    A.getTranslation(bone.bind,v);
    if(name==='pelvis'){
      v.x=size*mix(.014*s,.016*shift,weight);
      v.y=size*mix(.959-.014*Math.cos(stride*4*Math.PI),hip+.055*Math.cos(pelvisX),weight);
      v.z=size*.055*Math.sin(pelvisX)*weight;
    }
    A.fromRotationTranslation(R,v,bone.matrix);
    bone.node.matrix=bone.matrix;
  }
  rotate('pelvis',pelvisX,0,0,rad*2,-rad*5*c,rad*2.5*s);
  rotate('spine',rad*(4+19*crouch-1.52*sit),-rad*3*sway,rad*1.8*shift,rad*1.5,rad*4*c,-rad*1.5*s);
  rotate('chest',rad*(2+13*crouch+1.57*sit),rad*6*sway,0,0,rad*4.5*c,-rad*s);
  rotate('neck',rad*(4-13*crouch+2.5*sit),0,0,-rad*2,-rad*1.5*c);
  rotate('head',rad*(2-7*crouch+5*sit),rad*(2.85*sit+2*shift),0,-rad*1.5,-rad*2*c);
  for(const side of ['l','r']){
    const left=side==='l',sign=left?1:-1,a=left?l:r;
    const walk=weight<1?stridePose(stride+(left?0:.5)):{thigh:0,bend:0,pitch:0};
    rotate('hip_'+side,-a.thigh-pelvisX,0,rad*sign*sit,-walk.thigh-2*rad);
    rotate('knee_'+side,a.bend,0,0,walk.bend);
    rotate('ankle_'+side,a.thigh-a.bend+a.pitch,rad*4*sign,0,walk.thigh-walk.bend+walk.pitch,rad*5*sign);
    rotate('toe_'+side,-Math.max(0,a.pitch)*.9,0,0,-Math.max(0,walk.pitch)*.9);
    rotate('shoulder_'+side,rad*(9*sign*sway-10-24*crouch+23*sit),-sign*rad*(8+18*crouch)*(1-sit),
      -sign*rad*(5+4*crouch),rad*(17*sign*c-3),-sign*6*rad,-sign*5*rad);
    rotate('elbow_'+side,-rad*(31-7*sway*sign+27*crouch+32*sit),0,0,-rad*(17-11*sign*c));
    rotate('wrist_'+side,0,-rad*72*sit*sign);
  }
  reachPalm(C,rig,handContact(p,scale),scale);
}

// The aft rail is on the traveller's other side when walking out. Heights
// are local to the sole plane. Keep the hand behind the upper end stop.
export const rail=Object.freeze({width:.548, offset:.012, standoff:.009, height:.885});
export function handContact(p,scale) {
  const dir=p.down?-1:1,side=p.side*dir;
  const weight=smooth((p.step-.14)/1.04)*smooth((p.treads-.71-p.step)/1.05);
  const z=p.down?.015+.06*(1-scale):.17+.08*(1-scale);
  return {weight,left:side>0,x:side*(rail.width/2+rail.standoff-rail.offset),
    y:rail.height+dir*z*p.rise/p.run,z};
}

// Solve only the bag arm. The other arm, torso and legs remain animated.
// These are the animated parent matrices, not the bind-pose shoulders.
export function luggageHand(C,slot,grip) {
  if (!slot) return;
  if (!grip || slot.rig?.active) {
    if (slot.bagArm && !slot.rig?.active) {
      for (const key of ['shoulder_r','elbow_r']) slot.rig.bones[key].node.matrix=undefined;
    }
    slot.bagArm=false;
    return;
  }
  const rig=rigOf(C,slot);
  if (!rig) return;
  sampleInteractionClip(slot);
  const {bones,size}=rig;
  for (const key of ['pelvis','spine','chest','shoulder_r','elbow_r','wrist_r']) {
    const bone=bones[key];
    C.Matrix4.clone(bone.node.matrix??bone.bind,bone.matrix);
  }
  slot.bagArm=true;
  return reachPalm(C,rig,grip,size*(slot.model.scale||1),true);
}

function reachPalm(C,rig,grip,scale,readPalm=false) {
  if(!grip.weight)return;
  const {bones,size}=rig, {Cartesian3:V,Matrix3:M,Matrix4:A,Quaternion:Q}=C;
  // Express the desired palm centre in the moving shoulder frame.
  const side=grip.left?'l':'r',hand=bones['wrist_'+side],upper=bones['shoulder_'+side],lower=bones['elbow_'+side];
  const scratch=rig.arm??={frame:new A(),inverse:new A(),p:new V(),u:new V(),f:new V(),axis:new V(),
    pole:new V(),tmp:new V(),origin:new V(),elbow:new V(),rotation:new M(),q:new Q(),blend:new Q()};
  const {frame,inverse,p:target,u,f,axis,pole,tmp,origin,elbow,rotation,q,blend}=scratch;
  A.multiply(bones.pelvis.matrix,bones.spine.matrix,frame);
  A.multiply(frame,bones.chest.matrix,frame);
  A.inverseTransformation(frame,inverse);
  V.fromElements(grip.x,grip.y,grip.z,target);
  V.multiplyByScalar(target,size/scale,target);
  A.multiplyByPoint(inverse,target,target);
  A.getTranslation(upper.bind,origin);
  V.subtract(target,origin,target);
  const distance=V.magnitude(target);
  if(distance<.01)return;
  A.getTranslation(lower.bind,u);
  V.fromElements(0,-.075*size,.009*size,f);
  A.multiplyByPoint(hand.matrix,f,f);
  const a=V.magnitude(u),b=V.magnitude(f),d=Math.max(Math.abs(a-b)+.0001,Math.min(a+b-.0001,distance));
  const to=(d*d+a*a-b*b)/(2*d),height=Math.sqrt(Math.max(0,a*a-to*to));
  V.normalize(target,axis);
  V.fromElements(grip.left?.85:-.85,-1.24,-.62,pole);
  V.multiplyByScalar(axis,V.dot(axis,pole),tmp);
  V.normalize(V.subtract(pole,tmp,pole),pole);
  V.add(V.multiplyByScalar(axis,to,elbow),V.multiplyByScalar(pole,height,tmp),elbow);
  const aim=(bone,ref,toward)=>{
    const angle=V.angleBetween(ref,toward);
    if(angle<.00001 || angle>Math.PI-.0001)return;
    V.normalize(V.cross(ref,toward,tmp),tmp);
    Q.fromAxisAngle(tmp,angle,q);
    Q.fromRotationMatrix(A.getMatrix3(bone.matrix,rotation),blend);
    M.fromQuaternion(Q.slerp(blend,q,grip.weight,blend),rotation);
    A.fromRotationTranslation(rotation,A.getTranslation(bone.bind,origin),bone.matrix);
    bone.node.matrix=bone.matrix;
  };
  aim(upper,u,elbow);
  A.inverseTransformation(upper.matrix,inverse);
  V.subtract(target,elbow,target);
  A.multiplyByPointAsVector(inverse,target,target);
  aim(lower,f,target);
  if (!readPalm) return;
  A.multiplyByPoint(lower.matrix,f,target);
  A.multiplyByPoint(upper.matrix,target,target);
  A.multiplyByPoint(frame,target,target);
  return V.multiplyByScalar(target,scale/size,target);
}

function stridePose(t) {
  const phase=t%1,u=clamp((phase-.60)/.40);
  const z=phase<.6?.27-.68*phase/.6:-.41+.68*smooth(u);
  const pitch=rad*(phase<.6?-14*(1-smooth(phase*10))+38*smooth((phase-.36)/.24)
    :38*(1-smooth(2*u))-14*smooth(2*u-1));
  const lift=phase<.6?.135*Math.sin(Math.max(0,pitch)):.083*(1-u)**2+.085*Math.sin(u*Math.PI)**1.3;
  const down=.829-.014*Math.cos(t*4*Math.PI)-lift,d=Math.min(reach,Math.hypot(z,down));
  return {thigh:Math.atan2(z,down)+Math.acos(limit((thigh**2+d*d-shin**2)/(2*thigh*d))),
    bend:Math.PI-Math.acos(limit((thigh**2+shin**2-d*d)/(2*thigh*shin))),pitch};
}
