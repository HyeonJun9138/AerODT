// The way an aircraft has just come, behind the drop it is from high up (far_aircraft.js): its own path of the last minute
// or so, thinning out to nothing. Not a short tail stuck to it, as the waves of the network's light have (route_light.js):
// it lies where the aircraft was, through every curve.
//
// All trails are one draw. A place is taken every few seconds of the time that is shown, and what is drawn is worked out in
// the axes of the eye for the picture at hand, as the aircraft themselves are. Whoever plays a recorded day can say where an
// aircraft was before (`before`), so that its trail is there at once and not only after a minute.

import {handheld} from './memory_class.js';

export const TRAIL_S = 80;              // of the time that is shown
export const TRAIL_PIXELS = 150;        // and no longer than this on the screen (CSS px)
const PHONE_PIXELS = 84;                // on a phone, where the whole network is as wide as a hand
const PLACE_EVERY_S = 3, PLACE_APART_M = 60, JUMP_M = 1500;
const STRIDE = 12, FIRST_ROOM = 1024;
// Where translucent things are mixed by their weights and not laid one over the other, whatever lies on a bright path is
// half that path: a trail is given in so many coats that it is seen for what it is.
const COATS = 6;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// Where one aircraft was: its places and the seconds they were taken at, the oldest first.
export class TrailPlaces {
  constructor() {this.at = []; this.asked = -Infinity; this.told = false;}
  // It is at `p` at `time`. `before()` answers earlier places as [seconds ago, x, y, z], or nothing. Who has nothing to say
  // yet, because the day is still being read, is asked again a little later.
  note(p, time, before = null) {
    const {at} = this, last = at.at(-1);
    if (last && (time < last[0] - .5 || time - last[0] > TRAIL_S || Math.hypot(p.x - last[1], p.y - last[2], p.z - last[3]) > JUMP_M)) {at.length = 0; this.asked = -Infinity; this.told = false;}
    const known = at.length ? time - at[0][0] : 0;
    if (before && !this.told && known < TRAIL_S - PLACE_EVERY_S && !(time - this.asked < PLACE_EVERY_S)) {
      this.asked = time;
      let next = known + PLACE_EVERY_S;
      const earlier = before() ?? [], kept = [...earlier].sort((a, b) => a[0] - b[0]).filter(([ago]) => ago >= next && ago <= TRAIL_S && (next = ago + PLACE_EVERY_S));
      this.told = earlier.length > 0;
      at.unshift(...kept.reverse().map(([ago, x, y, z]) => [time - ago, x, y, z]));
    }
    const newest = at.at(-1);
    if (!newest || time - newest[0] >= PLACE_EVERY_S && Math.hypot(p.x - newest[1], p.y - newest[2], p.z - newest[3]) >= PLACE_APART_M) at.push([time, p.x, p.y, p.z]);
    while (at.length && time - at[0][0] > TRAIL_S + PLACE_EVERY_S) at.shift();
  }
}

const VERTEX = `
in vec2 corner;      // which end of the piece (0, 1), which side (-1, 1)
in vec4 fromPlace;   // in eye axes (m), and how much of the trail lies before it: 0 at the aircraft, 1 at its end
in vec4 fromWay;     // where the way goes on, and its strength
in vec4 fromTone;    // colour, metres of a CSS pixel there
in vec4 toPlace;
in vec4 toWay;
in vec4 toTone;
out vec4 v_at;       // across (CSS px), share of the trail before it, strength, half its width (CSS px)
out vec3 v_tone;
uniform vec2 u_flat; // 1 on the flat map
void main(){
  vec4 place=mix(fromPlace,toPlace,corner.x),way=mix(fromWay,toWay,corner.x),tone=mix(fromTone,toTone,corner.x);
  // A piece from the end of one trail to the next aircraft is none.
  float whole=step(fromPlace.w,toPlace.w);
  vec3 ray=u_flat.x>.5?vec3(0.,0.,-1.):normalize(place.xyz),across=cross(way.xyz,ray);
  float seen=length(across);
  across=seen>.0001?across/seen:vec3(1.,0.,0.);
  float half_=6.5;
  vec3 at=place.xyz+across*corner.y*half_*tone.w;
  v_at=vec4(corner.y*half_,place.w,way.w,mix(1.9,.5,clamp(place.w,0.,1.)));
  v_tone=tone.rgb;
  gl_Position=whole<.5?vec4(2.,2.,2.,1.):czm_projection*vec4(at,1.);
  czm_vertexLogDepth();
}`;

const FRAGMENT = `
in vec4 v_at;
in vec3 v_tone;
uniform vec4 u_dress;   // daylight, buffer pixels to a CSS pixel, in how many coats it is laid on
void main(){
  float left=1.-clamp(v_at.y,0.,1.),d=abs(v_at.x),fine=1./u_dress.y,wide=max(v_at.w,.5*fine);
  float there=pow(left,1.15)*v_at.z*smoothstep(6.5,4.,d);
  float body=clamp((wide-d)/fine+.5,0.,1.)*there;
  float glow=exp(-d*d/(2.*5.))*there*mix(.62,.46,u_dress.x);
  float bed=pow(max(0.,1.-d/6.),1.5)*there*.26*u_dress.x;
  vec3 paint=vec3(.02,.07,.13)*bed;float sum=bed;
  paint=mix(paint,v_tone,glow);sum=glow+sum*(1.-glow);
  paint=mix(paint,mix(v_tone,vec3(1.),.10+.30*left),body);sum=body+sum*(1.-body);
  if(sum<.006)discard;
  out_FragColor=czm_gammaCorrect(vec4(paint/sum,1.-pow(1.-min(.985,sum),1./u_dress.z)));
  czm_writeLogDepth();
}`;
const ATTRIBUTES = ['corner', 'fromPlace', 'fromWay', 'fromTone', 'toPlace', 'toWay', 'toTone'];

export class AircraftTrails {
  constructor(C, scene) {
    Object.assign(this, {C, scene}); this.values = new Float32Array(STRIDE * FIRST_ROOM); this.count = 0; this.batch = null; this.closed = false;
    this.dress = new C.Cartesian4(); this.flat = new C.Cartesian2(); this.bounds = new C.BoundingSphere(new C.Cartesian3(), 1);
    this.before = null; this.longest = handheld() ? PHONE_PIXELS : TRAIL_PIXELS;
  }
  // The trails of `marks` in the picture of `frame`, `share` (0 to 1) of them. `eye` says how the marks were seen: {view, at,
  // project, pixel, constant, css, day, far}. Answers the command to draw, or null.
  collect(frame, marks, share, eye) {
    this.count = 0;
    if (this.closed || !(share > .004)) return null;
    const {view, at: from, css} = eye;
    this.far = 0;
    for (const mark of marks) {
      const p = mark.position, strength = share * mark.shown * (mark.trails ? 1 : 0);
      if (!p || !Number.isFinite(mark.time)) continue;
      if (!mark.trails) {mark.places = null; continue;}
      const places = mark.places ??= new TrailPlaces();
      places.note(p, mark.time, this.before && (() => this.before(mark.id, TRAIL_S)));
      if (!(strength > .004) || !places.at.length) continue;
      this.lay(mark, places.at, strength, eye, view, from, css);
    }
    if (this.count < 2) return null;
    const batch = this.batch ??= this.create(frame.context), used = this.values.subarray(0, this.count * STRIDE);
    batch.buffer.copyFromArrayView(used);
    batch.command.instanceCount = this.count - 1;
    this.C.Cartesian3.clone(from, this.bounds.center); this.bounds.radius = this.far + 500;
    if (frame.mode === this.C.SceneMode.SCENE2D) this.bounds.center.x = 0;
    this.C.Cartesian4.fromElements(eye.day, css, this.coats, 0, this.dress); this.flat.x = eye.flat ? 1 : 0;
    return batch.command;
  }
  // One trail, from the aircraft back: every place in eye axes, how the way goes on there, and how much of it lies before.
  lay(mark, at, strength, eye, view, from, css) {
    const first = this.count, {position: p, time, hue} = mark;
    // One that has only begun to fly, or is known only for a while, thins out over what there is of it.
    const whole = clamp(time - (at[0]?.[0] ?? time), 1, TRAIL_S);
    let metres = 0, px = 0, py = 0, pz = 0, last = 0;
    for (let k = at.length; k >= 0; k--) {
      const [stamp, wx, wy, wz] = k === at.length ? [time, p.x, p.y, p.z] : at[k];
      let x, y, z;
      if (eye.flat) {
        const q = eye.project(wx, wy, wz);
        if (!q) continue;
        x = view[0] * q[0] + view[4] * q[1] + view[8] * q[2] + view[12]; y = view[1] * q[0] + view[5] * q[1] + view[9] * q[2] + view[13]; z = view[2] * q[0] + view[6] * q[1] + view[10] * q[2] + view[14];
      } else {
        const dx = wx - from.x, dy = wy - from.y, dz = wz - from.z;
        x = view[0] * dx + view[4] * dy + view[8] * dz; y = view[1] * dx + view[5] * dy + view[9] * dz; z = view[2] * dx + view[6] * dy + view[10] * dz;
        if (z > -2) break;
      }
      const distance = Math.hypot(x, y, z), pixel = (eye.constant ? eye.pixel : eye.pixel * distance) * css;
      if (this.count > first) metres += Math.hypot(x - px, y - py, z - pz);
      // What is not flown any more is gone after a while, however short the way was.
      const share = clamp(Math.max((time - stamp) / whole, metres / (this.longest * pixel)), last, 1);
      if ((this.count + 2) * STRIDE > this.values.length) {const larger = new Float32Array(this.values.length * 2); larger.set(this.values); this.values = larger; this.batch?.release(); this.batch = null;}
      const o = this.count++ * STRIDE, v = this.values;
      v[o] = x; v[o + 1] = y; v[o + 2] = z; v[o + 3] = share;
      v[o + 4] = 0; v[o + 5] = 0; v[o + 6] = 0; v[o + 7] = strength;
      v[o + 8] = hue[0]; v[o + 9] = hue[1]; v[o + 10] = hue[2]; v[o + 11] = pixel;
      px = x; py = y; pz = z; last = share;
      this.far = Math.max(this.far, distance);
      if (share >= 1) break;
    }
    const count = this.count - first, v = this.values;
    if (count < 2) {this.count = first; return;}
    for (let k = 0; k < count; k++) {
      const a = (first + Math.max(0, k - 1)) * STRIDE, b = (first + Math.min(count - 1, k + 1)) * STRIDE, o = (first + k) * STRIDE;
      const dx = v[a] - v[b], dy = v[a + 1] - v[b + 1], dz = v[a + 2] - v[b + 2], n = Math.hypot(dx, dy, dz) || 1;
      v[o + 4] = dx / n; v[o + 5] = dy / n; v[o + 6] = dz / n;
    }
  }
  create(context) {
    const {C} = this, float = C.ComponentDatatype.FLOAT;
    this.coats = this.scene.orderIndependentTranslucency && this.scene._environmentState?.useOIT !== false ? COATS : 1;
    const piece = [0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1];
    const mesh = C.Buffer.createVertexBuffer({context, typedArray: Float32Array.from(Array.from({length: this.coats}, () => piece).flat()), usage: C.BufferUsage.STATIC_DRAW});
    const buffer = C.Buffer.createVertexBuffer({context, sizeInBytes: this.values.byteLength, usage: C.BufferUsage.DYNAMIC_DRAW});
    // Every piece reads its two ends from one row of places: the second end is the first of the next piece.
    const array = new C.VertexArray({context, attributes: ATTRIBUTES.map((name, index) => (index === 0
      ? {index, vertexBuffer: mesh, componentsPerAttribute: 2, componentDatatype: float, offsetInBytes: 0, strideInBytes: 8}
      : {index, vertexBuffer: buffer, componentsPerAttribute: 4, componentDatatype: float, offsetInBytes: 16 * (index - 1), strideInBytes: 4 * STRIDE, instanceDivisor: 1}))});
    const program = C.ShaderProgram.fromCache({context, attributeLocations: Object.fromEntries(ATTRIBUTES.map((name, i) => [name, i])),
      vertexShaderSource: new C.ShaderSource({sources: [VERTEX]}), fragmentShaderSource: new C.ShaderSource({sources: [FRAGMENT]})});
    const command = new C.DrawCommand({owner: this, vertexArray: array, shaderProgram: program, primitiveType: C.PrimitiveType.TRIANGLES, count: 6 * this.coats, instanceCount: 1,
      pass: C.Pass.TRANSLUCENT, boundingVolume: this.bounds, uniformMap: {u_dress: () => this.dress, u_flat: () => this.flat},
      renderState: C.RenderState.fromCache({depthTest: {enabled: true, func: C.DepthFunction?.LESS_OR_EQUAL}, depthMask: false,
        blending: {...C.BlendingState.ALPHA_BLEND, functionSourceAlpha: C.BlendFunction?.ZERO, functionDestinationAlpha: C.BlendFunction?.ONE_MINUS_SOURCE_ALPHA}})});
    return {buffer, command, release: () => {array.destroy(); for (const item of [mesh, buffer]) if (!item.isDestroyed()) item.destroy(); program.destroy();}};
  }
  release() {if (this.closed) return; this.closed = true; this.batch?.release(); this.batch = null;}
}
