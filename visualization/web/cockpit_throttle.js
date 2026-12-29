import {controlMesh} from './cockpit_control_mesh.js';
import {inceptorFrame,leverAngle} from './cockpit_inceptors.js';
export {leverAngle};
// The thrust lever, as a thing in the cabin rather than a slider on a page.
//
// It is one control with three hands on it: the keyboard integrates throttle
// with W and S, a joystick reports where its own lever sits, and the mouse can
// take hold of this one. All three write the same number, and this draws that
// number -- so the lever is never a fourth opinion about the power setting, it
// is the picture of the one that exists.
//
// Placement and size are derived from the NAV screen's own frame: the airframes
// are unitless, and the screen is the one thing in the profile whose real size is
// known in all of them.
const ID = 'cockpit-throttle';
const DIGITS=['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'];
// The percentage beside the quadrant, in metres in the lever's own frame: a small lit
// window on the console unit, painted dark there by cockpit_module.py.
const WINDOW={x:-.0661,y:-.0062,z:.0700};
function readoutMesh(m){
 const {x:X,y:Y,z:Z}=WINDOW,parts=[m.box([.0440,.0050,.0240],[X,Y-.0022,Z],'#2b2f33'),m.box([.0400,.0010,.0200],[X,Y+.0004,Z],'#07151b')];
 const segments={a:[0,-.0056,.0050,.0012],b:[.0031,-.0028,.0012,.0044],c:[.0031,.0028,.0012,.0044],
  d:[0,.0056,.0050,.0012],e:[-.0031,.0028,.0012,.0044],f:[-.0031,-.0028,.0012,.0044],g:[0,0,.0050,.0012]};
 for(let digit=0;digit<3;digit++)for(const [segment,[x,z,dx,dz]] of Object.entries(segments)){
  const part=m.box([dx,.0006,dz],[X-.0135+digit*.0092+x,Y+.0011,Z+z],'#122b31');
  part.id=`${ID}-readout-${digit}-${segment}`;parts.push(part);
 }
 for(const [x,z] of [[.0120,-.0045],[.0170,.0045],[.0166,-.0046],[.0156,-.0023],[.0145,0],[.0134,.0023],[.0124,.0046]])
  parts.push(m.box([.0014,.0006,.0018],[X+x,Y+.0011,Z+z],'#71e0c4'));
 return parts;
}
// Pixels of vertical drag for the full sweep. Measured against the console
// slider it replaces: a shorter pull made small corrections impossible.
const DRAG_PIXELS = 190;

const finite3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const add = (...vectors) => vectors.reduce((sum, v) => sum.map((x, i) => x + v[i]), [0, 0, 0]);
const times = (v, k) => v.map(x => x * k);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => {const n = Math.hypot(...v); return n > 1e-10 ? v.map(x => x / n) : null;};
// Same axis correction the cockpit camera and the screen projection use:
// the authored GLB [x,y,z] reaches the model matrix as [x,-z,y].
const corrected = v => [v[0], -v[2], v[1]];

// Dragging up is more power: on screen the lever's far end is up, and that is
// the direction it travels when it is pushed forward.
export function throttleFromDrag(start, dy) {
  if (!Number.isFinite(start) || !Number.isFinite(dy)) return null;
  return clamp(start - dy / DRAG_PIXELS, 0, 1);
}

// Where the quadrant sits, and the axes it swings in, in cabin coordinates.
// The console occupies `up * height * 0.96` below the NAV screen and is
// `height * 0.72` tall, so its lower edge is at 1.32 heights; the quadrant
// occupies the left edge; the stick is independently centred on NAV.
export function throttleFrame(profile) {
  const screen = profile?.screens?.find(s => s.id === 'nav');
  if (!finite3(screen?.center) || !(screen.width > 0) || !(screen.height > 0)) return null;
  const right = unit(screen.right ?? [0, 0, 1]);
  const up = unit(screen.up ?? [0, 1, 0]);
  if (!right || !up) return null;
  // `right x up` faces the pilot: the projection rejects a screen whose normal
  // points the other way, so this is the same convention, not a guess.
  const toward = unit(cross(right, up));
  if (!toward) return null;
  const anchor = add(screen.center,
    times(up, -screen.height * 1.20),
    times(toward, screen.height * 0.40),
    times(right, -screen.width * 1.10));
  return {anchor, right, up, toward, span: screen.width, rise: screen.height};
}

// The same place with its size: `metre` is the cabin units one metre takes. The shared
// cockpit's NAV glass is 0.250276 m wide in every aircraft (cockpit_layout.py). A cabin
// that records no inceptors hangs them off its displays, where a full-size grip would
// stand in front of the glass, so there they are drawn smaller.
const NAV_GLASS_M = .250276, HUNG = .62;
export function metricFrame(profile, which, fallback) {
  const frame = inceptorFrame(profile, which, fallback);
  if (!frame) return frame;
  return {...frame, metre: frame.span / NAV_GLASS_M * (frame === fallback ? HUNG : 1)};
}

// Cabin frame -> the space the model matrix expects, with the model's scale
// folded in, so geometry below can be written in plain cabin units.
export function leverMatrix(C, frame, scale, angle) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const [x, y, z] = [frame.right, frame.up, frame.toward].map(v => times(corrected(v), s));
  const o = times(corrected(frame.anchor), s);
  const base = new C.Matrix4(x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1);
  if (!Number.isFinite(angle)) return base;
  const spin = C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationX(angle), C.Cartesian3.ZERO, new C.Matrix4());
  return C.Matrix4.multiply(base, spin, new C.Matrix4());
}

export class CockpitThrottle {
  constructor(C, scene) {
    this.C = C; this.scene = scene; this.frame = null; this.drag = null;
    this.base = null; this.lever = null; this.readout = null; this.value = 0; this.shown = false;
  }
  // The modelled parts stand round the hinge at the origin and never change; what moves
  // is the primitive's own matrix, applied at draw time.
  // A cockpit that records its thrust lever (cockpit.controls.throttle) has it there, on the
  // left console; otherwise it hangs off the NAV display as before.
  placement(profile){return metricFrame(profile,'throttle',throttleFrame(profile));}
  build(frame) {
    const m=controlMesh(this.C,ID,frame.metre);
    this.readout=m.primitive(readoutMesh(m),false);
    return {base:m.primitive([m.part('throttle_base')],false),lever:m.primitive([m.part('throttle_grip')])};
  }
  // Called every cockpit frame: the aircraft has moved, and so may the lever.
  update({matrix, scale, profile, throttle, visible = true} = {}) {
    const C = this.C;
    if (!matrix || !visible || !profile) return this.hide();
    if (this.profile !== profile) {
      this.remove();
      this.profile = profile;
      this.frame = this.placement(profile);
      if (this.frame) {
        const built = this.build(this.frame);
        this.base = built.base; this.lever = built.lever;
        for (const part of this.parts()) this.scene?.primitives?.add(part);
      }
    }
    if (!this.frame || !this.base) return this.hide();
    this.value = clamp(Number.isFinite(throttle) ? throttle : 0, 0, 1);
    C.Matrix4.multiply(matrix, leverMatrix(C, this.frame, scale), this.base.modelMatrix);
    C.Matrix4.multiply(matrix, leverMatrix(C, this.frame, scale, leverAngle(this.value)), this.lever.modelMatrix);
    if (this.readout) C.Matrix4.clone(this.base.modelMatrix, this.readout.modelMatrix);
    this.updateReadout(throttle);
    for (const part of this.parts()) part.show = true;
    this.shown = true;
    return true;
  }
  updateReadout(throttle){
    if(!this.readout?.ready)return;
    const text=Number.isFinite(throttle)?String(Math.round(this.value*100)).padStart(3,' '):'---';
    if(text===this.readoutText)return;
    const C=this.C,on=C.ColorGeometryInstanceAttribute.toValue(C.Color.fromCssColorString('#71e0c4')),
      off=C.ColorGeometryInstanceAttribute.toValue(C.Color.fromCssColorString('#122b31'));
    for(let digit=0;digit<3;digit++){
      const lit=text[digit]==='-'?'g':DIGITS[Number(text[digit])]??'';
      for(const segment of 'abcdefg'){
        const attributes=this.readout.getGeometryInstanceAttributes(`${ID}-readout-${digit}-${segment}`);
        attributes.color=text[digit]!==' '&&lit.includes(segment)?on:off;
      }
    }
    this.readoutText=text;
  }
  parts() {return [this.base, this.lever, this.readout].filter(Boolean);}
  hide() {for (const part of this.parts()) part.show = false; this.shown = false; return false;}
  // True when the pointer landed on the lever, which is when the camera must
  // not also start looking around.
  grab(position, throttle) {
    if (!this.shown || !this.scene?.pick) return false;
    const hit = this.scene.pick(position);
    if (hit?.id !== ID) return false;
    this.drag = {y: position.y, start: clamp(Number.isFinite(throttle) ? throttle : this.value, 0, 1)};
    return true;
  }
  move(position) {
    if (!this.drag) return null;
    return throttleFromDrag(this.drag.start, position.y - this.drag.y);
  }
  release() {this.drag = null;}
  remove() {
    for (const part of this.parts()) this.scene?.primitives?.remove(part);
    this.readoutText = null;
    this.base = this.lever = this.readout = null; this.shown = false; this.profile=null;this.frame=null;
  }
  destroy() {this.release(); this.remove(); this.profile = null; this.scene = null;}
}
