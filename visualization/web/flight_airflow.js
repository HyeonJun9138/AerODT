// The air a flight goes through, where there is anything in it to be seen: torn patches of mist in low visibility and rain,
// and the scud under and in a cloud deck. They hang in the world, drift with its wind and are passed by the camera, as
// near things in an aerial picture are. Clear air shows nothing. One small translucent mesh, depth tested outside the
// cabin. No screen copy or new clock.
import {RotorDust,TUFTS_GLSL,shaftShare} from './rotor_dust.js';
import {DETAIL,HAND_DETAIL} from './detail_grades.js';
const finite = Number.isFinite;
const smooth = (lo, hi, x) => {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t*t*(3 - 2*t);
};
const MAX_PATCHES = DETAIL.high.streaks;
// The patches stand in a box that goes with the eye and lies mostly ahead of it (m).
const FIELD = Object.freeze({across:112, up:52, ahead:38});
const wrapped = (value, span) => value - span*Math.floor(value/span);

// Use the aircraft's travel, never the eye's displacement (orbit, zoom, cut).
// The field supplies N/E/climb, the fleet ECEF and the single flight a course.
export function airTravel(state, place, wind, out, pane, matrix) {
  const lon = place.longitude, lat = place.latitude;
  const sl = Math.sin(lon), cl = Math.cos(lon), sp = Math.sin(lat), cp = Math.cos(lat);
  const world = state.velocity_ecef_mps;
  let north, east, up;
  if (world) {
    const radial = cl*world[0] + sl*world[1];
    east = cl*world[1] - sl*world[0];
    north = cp*world[2] - sp*radial;
    up = sp*world[2] + cp*radial;
  } else if (state.velocity_ned_mps) {
    const ned = state.velocity_ned_mps;
    north = ned[0]; east = ned[1]; up = -ned[2];
  } else {
    const course = (state.track_deg ?? state.heading_deg ?? 0)*Math.PI/180;
    const speed = state.ground_speed_mps ?? state.speed_mps ?? 0;
    north = state.north_mps ?? speed*Math.cos(course);
    east = state.east_mps ?? speed*Math.sin(course);
    up = state.climb_mps ?? state.vertical_speed_mps ?? 0;
  }
  // Neither a windy hover nor a vertical takeoff should look like cruise.
  const travel = Math.hypot(north, east);
  if (!(travel > 3) && !pane) return 0;
  if (wind?.ned_mps) {
    north -= wind.ned_mps[0]; east -= wind.ned_mps[1]; up += wind.ned_mps[2] ?? 0;
  } else if (finite(wind?.from_deg) && finite(wind.speed_mps)) {
    const bearing = wind.from_deg*Math.PI/180;
    north += wind.speed_mps*Math.cos(bearing);
    east += wind.speed_mps*Math.sin(bearing);
  } else {
    east -= wind?.[0] ?? 0;
    north -= wind?.[1] ?? 0;
  }
  const radial = cp*up - sp*north;
  const x = cl*radial - sl*east, y = sl*radial + cl*east, z = sp*up + cp*north;
  if (pane) {
    // The visible aircraft's axes are nose, port and roof (airframe_lighting.js).
    // Project the relative air and gravity onto its glass, even during a windy hover.
    // These are bounded optical offsets, independent of camera orbit and zoom.
    const m = matrix;
    const nose = x*m[0] + y*m[1] + z*m[2];
    const side = x*m[4] + y*m[5] + z*m[6];
    const climb = x*m[8] + y*m[9] + z*m[10];
    const bank = cp*(cl*m[4] + sl*m[5]) + sp*m[6];
    const level = cp*(cl*m[8] + sl*m[9]) + sp*m[10];
    const head = smooth(4,54,nose);
    if (finite(side + climb + bank + level + head)) {
      pane.x = Math.max(-1.5,Math.min(1.5,bank + side/11));
      pane.y = Math.max(-1.5,Math.min(1.5,2.05*head - level - climb/18));
      pane.z = head;
    } else {
      pane.x = pane.z = 0; pane.y = -1;
    }
  }
  if (!(travel > 3)) return 0;
  const relative = Math.hypot(north, east, up);
  if (!(relative > 1) || !finite(travel + relative)) return 0;
  out.x = x / relative;
  out.y = y / relative;
  out.z = z / relative;
  return Math.min(travel, relative);
}

export function flightMist(p, height) {
  if (p.look.style === 'classic') return 0;
  const haze = (1 - smooth(2000, 26000, p.haze.visibility)) *
    Math.exp(-Math.max(0, height) / p.haze.scaleHeight);
  const above = height - p.cloud.base;
  const deck = p.cloud.coverage * smooth(-160, 60, above) *
    (1 - smooth(p.cloud.thickness - 60, p.cloud.thickness + 160, above));
  return Math.max(haze, deck);
}

// How much of that is worth a patch. Even haze has no edges: only thick air is torn.
export function airPatches(mist, wet = 0) {
  return smooth(.5, .92, mist)*(1 - .35*wet);
}

// Each patch keeps its place in the world. The box wraps round the eye where the patches have already faded out.
const VERTEX = `
in vec3 corner;
uniform vec4 u_travel;     // the way the air passes (world), how far it has gone
uniform vec4 u_scatter;    // gain, thickness, speed, daylight
uniform vec4 u_field;      // the eye in the box: east, north, up (m), how far ahead the aircraft is that it follows (m)
uniform vec3 u_ahead;      // middle of the box from the eye: east, north, up (m)
uniform vec3 u_east;
uniform vec3 u_north;
out vec4 v_patch;
out vec2 v_seed;
void main() {
  float id = corner.z;
  vec3 seed = fract(vec3(.51,.23,.71) + id*vec3(.7548777,.5698403,.3819660));
  vec3 span = vec3(${FIELD.across}.,${FIELD.across}.,${FIELD.up}.);
  vec3 at = mod(seed*span - u_field.xyz - u_ahead + span*.5, span) - span*.5;
  vec3 rim = abs(at)/span*2.;
  float edge = (1.-smoothstep(.55,.98,max(rim.x,rim.y)))*(1.-smoothstep(.6,.98,rim.z));
  at += u_ahead;
  mat3 toEye = czm_viewRotation*mat3(u_east,u_north,cross(u_east,u_north));
  vec3 eye = toEye*at;
  float far = length(at);
  float size = fract(.17 + id*.4142136);
  float radius = 3.4 + 4.4*size*size;
  // It crosses the picture outward from the point the flight goes to, a little drawn out along that way.
  vec3 pass = czm_viewRotation*u_travel.xyz;
  vec2 across = (eye.xy*pass.z - pass.xy*eye.z)/max(far,.1);
  float swift = length(across);
  vec2 along = swift>.02 ? across/swift : vec2(1.,0.);
  float stretch = 1. + (.3 + .4*size)*u_scatter.z*swift;
  // None where it would touch the eye, or the aircraft, whose wings would cut a line into it.
  float close = smoothstep(4.,15.,far);
  if (u_field.w > 1.) close *= smoothstep(.8,1.5,length(eye + vec3(0.,0.,u_field.w))/(radius + 6.));
  eye.xy += (along*corner.x*stretch + vec2(-along.y,along.x)*corner.y*(.74+.2*size))*radius;
  v_patch = vec4(corner.xy, u_scatter.x*u_scatter.y*edge*close*(.57+.35*size), size);
  v_seed = vec2(id*7.31, u_travel.w*.05 + size*13.);
  gl_Position = v_patch.z > .002 && eye.z < -1. ? czm_projection*vec4(eye,1.) : vec4(2.,2.,2.,1.);
}`;
const FRAGMENT = `
in vec4 v_patch;
in vec2 v_seed;
uniform vec4 u_scatter;
uniform vec3 u_air;        // the colour of the air there
${TUFTS_GLSL}
void main() {
  float body = max(0.,1.-dot(v_patch.xy,v_patch.xy));
  vec2 p = v_patch.xy*vec2(1.25,1.6) + v_seed;
  p += .55*vec2(tufts(p*1.7+3.1),tufts(p*1.7+8.6));
  float n = .66*tufts(p) + .34*tufts(p*2.4+5.3);
  float alpha = v_patch.z*body*body*smoothstep(.24,.74,n + .22*body);
  if (alpha < .002) discard;
  // Mist is the light of the sky seen against darker things.
  out_FragColor = vec4(mix(u_air,vec3(1.),.22*u_scatter.w*n),alpha);
}`;

function makeCommand(C, context, owner) {
  const data = new Float32Array(MAX_PATCHES*6*3);
  for (let i=0; i<MAX_PATCHES; i++) {
    data.set([-1,-1,i, 1,-1,i, 1,1,i, -1,-1,i, 1,1,i, -1,1,i],i*18);
  }
  const vertexBuffer = C.Buffer.createVertexBuffer({context,typedArray:data,usage:C.BufferUsage.STATIC_DRAW});
  const vertexArray = new C.VertexArray({context,attributes:[
    {index:0,vertexBuffer,componentsPerAttribute:3,componentDatatype:C.ComponentDatatype.FLOAT}
  ]});
  const shaderProgram = C.ShaderProgram.fromCache({context,attributeLocations:{corner:0},
    vertexShaderSource:new C.ShaderSource({sources:[VERTEX]}),
    fragmentShaderSource:new C.ShaderSource({sources:[FRAGMENT]})});
  return new C.DrawCommand({owner,vertexArray,shaderProgram,pass:C.Pass.TRANSLUCENT,
    primitiveType:C.PrimitiveType.TRIANGLES,executeInClosestFrustum:true,
    boundingVolume:new C.BoundingSphere(new C.Cartesian3(),.5),
    renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,blending:C.BlendingState.ALPHA_BLEND}),
    uniformMap:{u_travel:()=>owner.travel,u_scatter:()=>owner.scatter,u_field:()=>owner.field,u_ahead:()=>owner.ahead,
      u_east:()=>owner.air.east,u_north:()=>owner.air.north,u_air:()=>owner.air.hazeHorizon}});
}

export class FlightAirflow {
  constructor(C, scene, handheld = false) {
    this.C = C;
    this.scene = scene;
    this.handheld = handheld;
    this.travel = {x:0,y:0,z:0,w:0};
    this.scatter = {x:0,y:0,z:0,w:0};
    this.field = {x:0,y:0,z:0,w:0};
    this.ahead = {x:0,y:0,z:0};
    this.dust = new RotorDust(C, scene, handheld);
    this.detail = 1; this.restoreAt = -Infinity;
    this.reset();
  }

  reset() {
    this.armed = false;
    this.source = null;
    this.scatter.x = 0;
    this.travel.w = 0;
  }

  // No flight is followed any more.
  rest() {
    this.releasePane();
    this.reset();
    this.dust.rest();
    this.detailAt = undefined; this.restoreAt = -Infinity;
  }

  // A secondary camera can miss its deadline and recover two pictures later.
  // Keep the main pane and dust stable through these quick changes of load.
  adjustDetail(now, underPressure) {
    if (underPressure) this.restoreAt = now + 650;
    const target = now < this.restoreAt ? 0 : 1;
    const step = now - this.detailAt;
    this.detailAt = now;
    if (!(step >= 0) || step > 500) this.detail = target;
    else if (this.detail !== target) {
      const ms = Math.min(80, step);
      this.detail = target ? Math.min(1, this.detail + ms/520) : Math.max(0, this.detail - ms/240);
    }
    return this.detail;
  }

  releasePane() {
    if (!this.pane) return;
    this.pane.x = this.pane.z = 0;
    this.pane.y = -1; this.pane.w = 1;
    this.pane = null;
  }

  // Called once the primary eye is in place. The presentation clock follows
  // flight time but limits large steps after a slow frame or in fast replay.
  present(state, p, now, {source, seconds, wind, range = 0, lean = false, underPressure = false, cockpit = false, rig = null, decks = null, disks, fieldHeight, loose = false}) {
    this.armed = false;
    const detail = this.adjustDetail(now, underPressure);
    const compact = lean || p?.look?.quality === 'low';
    if (rig || this.dust.force) this.dust.update(rig, decks, p, now, {lean:compact, detail, disks, fieldHeight, still:this.still, held:Boolean(state?.paused),
      standing:Boolean(state?.grounded || state?.airborne === false || state?.kind === 'ground'),
      shaft:shaftShare(state,source,disks),loose});
    const wet = p?.precipitation, model = rig?.model;
    const pane = state && (wet?.rain || wet?.snow) && range < 16 && model?.modelMatrix &&
      model.show !== false && !model.isDestroyed?.() && model.customShader?.uniforms?.u_kp2Flow?.value;
    if (this.pane && pane !== this.pane) this.releasePane();
    if (pane) {
      this.pane = pane;
      pane.w = compact || this.handheld || this.still ? 0 : detail;
    }
    const mist = state && !state.grounded && state.airborne !== false && state.kind !== 'ground' && state.kind !== 'vertical' &&
      !state.stale && state.quality !== 'stale' && !state.done && !state.paused && finite(seconds) && p && range < 180;
    if (!mist && !pane) return this.reset();
    const place = this.scene.camera.positionCartographic;
    const speed = airTravel(state, place, wind ?? wet?.wind, this.travel, pane, model?.modelMatrix);
    if (!mist || !speed) return this.reset();
    if (this.still) return this.reset();
    const elapsed = seconds - this.seconds, wall = (now - this.now)/1000;
    if (source !== this.source || elapsed < 0 || elapsed > 2 || wall > .5 || wall < 0) {
      this.reset();
      this.source = source;
      this.seconds = seconds;
      this.now = now;
      return;
    }
    if (elapsed > 0) {
      this.seconds = seconds;
      this.now = now;
      const dt = Math.min(.08, elapsed, wall*1.25);
      const stretch = Math.min(1,speed/48);
      this.travel.w = (this.travel.w + dt*(.48 + 1.75*stretch)) % 64;
      const wet = Math.min(1,p.precipitation.rain + p.precipitation.snow);
      const gain = (.55*smooth(3,17,speed) + .45*smooth(14,45,speed)) *
        (1 - smooth(65,180,range)) * (cockpit ? .8 : 1);
      this.scatter.x += (gain-this.scatter.x)*(1-Math.exp(-dt*3));
      this.scatter.y = airPatches(flightMist(p, place.height), wet);
      this.scatter.z = stretch;
      this.scatter.w = p.tones.daylight;
    }
    if (this.scatter.x*this.scatter.y < .01 || (elapsed === 0 && wall > .18)) return;
    this.air = this.scene.aerodtAtmosphere?.values;
    if (!this.air) return;
    this.stand(place.height, cockpit ? 0 : range);
    this.count = (this.handheld ? HAND_DETAIL : DETAIL)[compact || underPressure ? 'low' : 'auto'].streaks;
    if (!this.primitive) this.attach();
    this.armed = true;
  }

  // Whether the system asks for less motion.
  get still() {
    if (!this.motion) {
      this.readMotion = () => { this.motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? {}; };
      this.readMotion();
      globalThis.document?.addEventListener('aerodt-motion', this.readMotion);
    }
    return Boolean(this.motion.matches);
  }

  // Where the eye is among the patches. The ground frame and the drift of the wind are those of the clouds and the rain.
  stand(height, range = 0) {
    const {view,weather,east,north} = this.air, d = this.scene.camera.directionWC;
    this.field.x = wrapped(view.x + weather.x, FIELD.across);
    this.field.y = wrapped(view.y + weather.y, FIELD.across);
    this.field.z = wrapped(height, FIELD.up);
    this.field.w = range;
    const e = d.x*east.x + d.y*east.y + d.z*east.z, n = d.x*north.x + d.y*north.y + d.z*north.z;
    const level = Math.hypot(e,n) || 1;
    this.ahead.x = FIELD.ahead*e/level; this.ahead.y = FIELD.ahead*n/level;
  }

  attach() {
    let closed = false;
    this.primitive = this.scene.primitives.add({
      update:frame=>this.draw(frame),
      isDestroyed:()=>closed,
      destroy:()=>{
        closed = true;
        this.command?.vertexArray.destroy();
        this.command?.shaderProgram.destroy();
        this.command = this.primitive = null;
      }
    });
  }

  draw(frame) {
    const C = this.C;
    if (!this.armed || !frame.passes.render || frame.mode !== C.SceneMode.SCENE3D) return;
    // A shared cockpit sensor draws the scene a second time without a new
    // flight frame. No patches in that image or a picking pass.
    this.armed = false;
    const cmd = this.command ??= makeCommand(C, frame.context, this);
    const center = cmd.boundingVolume.center, camera = frame.camera;
    C.Cartesian3.multiplyByScalar(camera.directionWC,4,center);
    C.Cartesian3.add(camera.positionWC,center,center);
    cmd.count = this.count*6;
    frame.commandList.push(cmd);
  }

  destroy() {
    if (this.readMotion) globalThis.document?.removeEventListener('aerodt-motion',this.readMotion);
    if (this.primitive) this.scene.primitives.remove(this.primitive);
    this.releasePane();
    this.reset();
    this.dust.destroy();
  }
}
