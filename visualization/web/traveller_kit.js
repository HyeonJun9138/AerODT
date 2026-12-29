// What travellers bring with them, and who travels together: a suitcase pulled behind, a bag in the hand, a child
// beside a parent, now and then a dog on a lead (2026-11-23, user: "일부는 가방도 들고, 캐리어도 들고 ... 애기들도,
// 강아지도"). Presentation only: the schedule says how many people walk where and when; this dresses them.
//
// Who is who is decided from the walk's own key (its flight) and each person's place in it, so a flight looks the same
// every time it is replayed and every display agrees. The luggage models are procedural
// (tools/visual_assets/build_luggage.py), the dog is a figure of the cast (build_dog.py).
import {FIGURE_LIGHT} from './people_cast.js';
import {luggageHand} from './boarding_pose.js';

const LUGGAGE_ROOT='/visual-assets/procedural/luggage/';
const DOG_URL='/visual-assets/people/civilian/aerodt_dog_01/model.glb';
const RAD=Math.PI/180;
const DOG_AT=[-0.15,0.62,0];    // the dog beside its walker: half a step behind, on the left (walker's frame, metres)
// The top of its collar, where the lead clips on (aerodt_dog_01 asset.json `leash`: glTF [0, 0.4418, 0.1371]).
const COLLAR=[DOG_AT[0]+0.1371,DOG_AT[1],0.4418];
const PULL_TILT_DEG=35;
const HAND_M=0.79;              // where a 1.75 m walker's right hand closes, above the floor (build_people.py figures)

// A small deterministic hash: the same key and place give the same answer everywhere.
export function hash(text) {
  let h=2166136261;
  for (let i=0;i<text.length;i++) {h^=text.charCodeAt(i);h=Math.imul(h,16777619);}
  return (h>>>0)/4294967296;
}
// Two texts that differ in their last letter hash to nearly the same number: every traveller of a party would come with a
// case, or none of them. Stirred once more, neighbours in a party are as different as strangers.
const chance=text=>{
  let h=Math.round(hash(text)*4294967296)|0;
  h=Math.imul(h^(h>>>16),0x85ebca6b);h=Math.imul(h^(h>>>13),0xc2b2ae35);
  return ((h^(h>>>16))>>>0)/4294967296;
};

/**
 * Who the `count` people of a walk are: [{role: 'passenger'|'child', luggage: kind or null, dog: bool}].
 * A party of three or more is now and then a family (the last one a child, beside the one before); one in seven
 * walks has somebody with a dog; about half the adults pull a cabin suitcase and some carry a bag.
 */
export function partyOf(key, count, kinds={pull:[],hand:[]}) {
  const out=Array.from({length:Math.max(0,count|0)},()=>({role:'passenger',luggage:null,dog:false}));
  if (!out.length) return out;
  const family=count>=3 && hash(`${key}:family`)<0.35;
  if (family) {out[count-1].role='child';out[count-1].with=count-2;}
  if (hash(`${key}:dog`)<0.15) out[family?count-2:0].dog=true;
  for (let i=0;i<count;i++) {
    if (out[i].role==='child' || out[i].dog) continue;
    const r=chance(`${key}:bag:${i}`);
    const pick=list=>list.length?list[Math.floor(chance(`${key}:which:${i}`)*list.length)%list.length]:null;
    out[i].luggage=r<0.5?pick(kinds.pull):r<0.68?pick(kinds.hand):null;
  }
  return out;
}

// A model's own point [x, y, z] (glTF: +Y up, +Z ahead) in the walker's axes after Cesium's axis correction
// (x ahead, y to the left, z up): x = glTF z, y = glTF x, z = glTF y.
const walkerAxes=p=>[p?.[2]??0,p?.[0]??0,p?.[1]??0];

// Change from a standing case to pulling over most of a step, with the
// same result after a seek or speed change. The stair handoff is measured from
// the first tread, before changing from the walk clip to the stair pose.
export function walkBlend(person) {
  if (!person?.walking) return 0;
  const p=person.pose;
  const run=Math.min(person.stride_m??Infinity,person.stop_m??Infinity,p?-p.inside-p.run-1.16:Infinity);
  const f=Math.max(0,Math.min(1,run/.84));
  return f*f*(3-2*f);
}

// The pivot and the actual grip are distinct points in the luggage file.
// Transform the grip into the walker's glTF frame after rolling on the axle.
export function carryGrip(item,at) {
  const [forward,left,up]=walkerAxes(item.grip_m);
  const x=forward-at.pivot[0],z=up-at.pivot[2],a=at.tilt*RAD;
  return {left:false,weight:1,x:at.y+left-at.pivot[1],
    y:at.z+z*Math.cos(a)-x*Math.sin(a),z:at.x+x*Math.cos(a)+z*Math.sin(a)};
}

// When the reach saturates, solve the case's lean at the *attained*
// height. A hanging bag has no wheel constraint.
export function fitHandle(item,at,palm) {
  if (!palm) return;
  if (item.carry!=='pull') {
    at.x=palm.z;at.y=palm.x;at.z=palm.y;
    return;
  }
  const [forward,left,up]=walkerAxes(item.grip_m);
  const x=forward-at.pivot[0],z=up-at.pivot[2],r=Math.hypot(x,z);
  if (r<.01 || Math.abs(z*Math.cos(at.tilt*RAD)-x*Math.sin(at.tilt*RAD)-palm.y)<.00005) return;
  const offset=Math.atan2(x,z);
  const angle=Math.max(0,Math.acos(Math.max(0,Math.min(1,palm.y/r)))-offset);
  at.tilt=angle/RAD;
  at.x=palm.z-r*Math.sin(angle+offset);
  at.y=palm.x-left+at.pivot[1];
}

/**
 * Where a carried thing goes, in the walker's own frame (x ahead, y to the left, z up), metres: the model's point
 * `pivot` (in the same axes) is put at x, y, z and the model leans `tilt` degrees about the walker's left axis, top
 * toward them. The fields are the luggage manifest's (build_luggage.py conventions).
 */
export function carryPlacement(item, walking, height=1.75, stride=0) {
  const k=height/1.75,blend=Math.max(0,Math.min(1,Number(walking)||0));
  if (item.carry==='pull') {
    // Leaned onto its wheels, wheels on the floor, until the grip (`grip_from_wheels_m` from them) is in the right
    // hand a little behind, clear of the trailing leg.
    const reach=Number(item.grip_from_wheels_m)||(item.grip_m?.[1]??1.0),hand={x:-0.12*k,y:-0.30*k,z:HAND_M*k};
    const tilt=blend*(hand.z<reach?Math.acos(hand.z/reach)/RAD:(Number(item.tilt_deg)||PULL_TILT_DEG));
    const pivot=walkerAxes(item.wheel_contact_m),rest=.05+pivot[0];
    return {x:rest+(hand.x-rest)*blend-Math.sin(tilt*RAD)*reach,
      y:-.42+(hand.y+.42)*blend,z:0,tilt,pivot};
  }
  // In the hand: the item hangs from its grip (its origin) at the right hand, its long side along the way they go.
  const wave=blend*Math.sin(stride*2*Math.PI);
  return {x:(.03+.052*wave)*k,y:-.31*k,z:(HAND_M+.009*wave*wave)*k,tilt:-wave*4,pivot:walkerAxes(item.grip_m)};
}

export class TravellerProps {
  constructor(C, scene) {
    this.C=C;this.scene=scene;
    this.models=scene.primitives.add(new C.PrimitiveCollection());
    this.leads=C.PolylineCollection?scene.primitives.add(new C.PolylineCollection()):null;
    this.items=null;this.pools=new Map();this.used=new Set();this.disposed=false;
    this.kinds={pull:[],hand:[]};
    this.ready=fetch(`${LUGGAGE_ROOT}manifest.json`).then(r=>r.ok?r.json():null).then(manifest=>{
      const entries=Object.entries(manifest?.items??{});
      this.items=new Map(entries);
      this.kinds={pull:entries.filter(([,v])=>v.carry==='pull').map(([k])=>k),hand:entries.filter(([,v])=>v.carry==='hand').map(([k])=>k)};
    }).catch(()=>{this.items=new Map();});
  }
  // A model for `kind` (a luggage item or 'dog') for whoever `owner` is; models are pooled by kind and reused.
  model(kind, owner) {
    const pool=this.pools.get(kind)??(this.pools.set(kind,[]),this.pools.get(kind));
    let slot=pool.find(s=>s.owner===owner)??pool.find(s=>!s.owner&&!this.used.has(s));
    if (!slot) {
      if (pool.length>=24) return null;
      slot={owner:null,model:null,loading:true,matrix:new this.C.Matrix4()};pool.push(slot);
      const url=kind==='dog'?DOG_URL:`${LUGGAGE_ROOT}${this.items?.get(kind)?.file??kind+'.glb'}`;
      this.C.Model.fromGltfAsync({url,show:false,...FIGURE_LIGHT,forwardAxis:this.C.Axis.Z,upAxis:this.C.Axis.Y,minimumPixelSize:0})
        .then(model=>{if(this.disposed){model.destroy();return;}slot.model=this.models.add(model);})
        .catch(()=>{slot.failed=true;}).finally(()=>{slot.loading=false;});
    }
    slot.owner=owner;this.used.add(slot);
    return slot.model?.ready?slot:null;
  }
  begin() {this.used.clear();this.leadCount=0;}
  /**
   * Dress one walker: `frame` is the walker's model matrix (x ahead, y left, z up after the axis correction),
   * `entry` their party entry, `walking` whether they are moving, `stride_s` their walk clock.
   */
  dress(owner, frame, entry, {walking=false, height=1.75, stride_s=0, play,carrier,person}={}) {
    const C=this.C;
    let grip=null;
    if (!entry || !this.items) {luggageHand(C,carrier,null);return;}
    if (entry.luggage) {
      const item=this.items.get(entry.luggage),slot=item&&this.model(entry.luggage,owner);
      if (slot) {
        const phase=(person?.stride_m??stride_s*1.15)/(1.1333333*height/1.75);
        const at=carryPlacement(item,person?walkBlend(person):walking,height,phase);
        grip=carryGrip(item,at);
        fitHandle(item,at,luggageHand(C,carrier,grip));
        const turn=C.Matrix4.fromTranslationQuaternionRotationScale(new C.Cartesian3(at.x,at.y,at.z),
          C.Quaternion.fromAxisAngle(C.Cartesian3.UNIT_Y,at.tilt*RAD),new C.Cartesian3(1,1,1));
        const local=C.Matrix4.multiply(turn,C.Matrix4.fromTranslation(new C.Cartesian3(-at.pivot[0],-at.pivot[1],-at.pivot[2])),new C.Matrix4());
        slot.model.modelMatrix=C.Matrix4.multiply(frame,local,slot.matrix);
        slot.model.show=true;
      }
    }
    if(!grip)luggageHand(C,carrier,null);
    if (entry.dog) {
      const slot=this.model('dog',owner);
      if (slot) {
        // On the walker's left, half a step behind, on a lead.
        const local=C.Matrix4.fromTranslation(new C.Cartesian3(...DOG_AT));
        slot.model.modelMatrix=C.Matrix4.multiply(frame,local,slot.matrix);
        slot.model.show=true;
        play?.(slot,walking?'walk':'idle',walking?stride_s:(globalThis.performance?.now?.()??0)/1000);
        this.lead(frame,height);
      }
    }
  }
  lead(frame,height) {
    if (!this.leads) return;
    const C=this.C,hand=C.Matrix4.multiplyByPoint(frame,new C.Cartesian3(0.05,0.27*height/1.75,0.78*height/1.75),new C.Cartesian3());
    const collar=C.Matrix4.multiplyByPoint(frame,new C.Cartesian3(...COLLAR),new C.Cartesian3());
    const line=this.leadSlots?.[this.leadCount]??((this.leadSlots??=[])[this.leadCount]=this.leads.add({width:1.6,
      material:C.Material.fromType('Color',{color:C.Color.fromCssColorString('#b5452f')})}));
    line.show=true;line.positions=[hand,collar];this.leadCount++;
  }
  end() {
    for (const pool of this.pools.values()) for (const slot of pool) if (!this.used.has(slot)) {
      slot.owner=null;if (slot.model) slot.model.show=false;
    }
    for (let i=this.leadCount??0;i<(this.leadSlots?.length??0);i++) this.leadSlots[i].show=false;
  }
  destroy() {
    this.disposed=true;
    this.scene.primitives.remove(this.models);
    if (this.leads) this.scene.primitives.remove(this.leads);
    this.pools.clear();
  }
}
