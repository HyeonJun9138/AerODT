// The moving parts of an airframe whose model does not animate any of them:
// propellers that turn, and — on a tiltrotor — the ducts that swing them from
// lifting to pulling as the aircraft transitions.
//
// None of the UAM models in the library carries an animation, so the blades sit
// still and the ducts stay up however the aircraft is flying. What they do carry
// is those parts as their own nodes, and the library records which nodes they
// are, which way each propeller goes round, and which axis the ducts hinge on —
// all read off the export and off the vehicle model package the airframe came
// from, none of it chosen here. This moves them.
//
// A part is written as its own authored matrix with the movement inserted, never
// as last frame's result with a little more added: compounding matrices frame
// after frame drifts the parts off their mounts over a long flight.
//
// Where the movement is inserted is the whole of the arithmetic:
//
//   position × hinge × (the part's own orientation) × spin
//
// The hinge goes on the *outside* of the part's own rotation because that is how
// the vehicle model states it — the tilt axis is given in the airframe's
// coordinates, not the duct's, and these ducts are canted, so applying it inside
// would swing them about their own canted axis instead of the aircraft's lateral
// one. The spin goes on the inside, because a propeller turns about its own
// shaft wherever the duct has carried it.
//
// How fast the blades look is a display decision and is written as one. A rotor
// of this class turns something like twenty times a second, which no sixty-frame
// display can draw: sampled that fast the blades stand still or crawl backwards,
// which reads as broken rather than fast. So the angle advances in real seconds
// at a legible rate that rises with the rotor speed the simulation actually
// produced, and is capped where it stops being readable. The tilt is not scaled
// like that: it is the angle the simulation's tilt actuators reached, drawn as
// it is.

import {airframeUniforms,bindPaneView,kp2FinishFunction,overheadVertexShader} from './kp2_optics.js';
import {aircraftWeatherUniforms,plainAircraftShader,withAircraftFinish} from './aircraft_finish.js';
import {RotorLinkage} from './rotor_linkage.js';

// The fastest the blades are drawn turning, in radians of real time a second.
// Four turns a second: twice the previous visual rate, without using physical
// rotor RPM directly (which aliases heavily on ordinary displays).
export const VISIBLE_MAX_RADPS = 8 * Math.PI;
// Airborne presentation is deliberately much faster than ground spool-up.
// This remains an animation rate, not a change to measured actuator RPM.
export const FLIGHT_MAX_RADPS = 24 * Math.PI;
export const FLIGHT_FULL_SCALE_RADPS = 300;
// The rotor speed that reaches that cap. Above it the blades cannot look any
// faster, which is a limit of the display, not of the aircraft. Measured off
// the native engine: this airframe's actuators hold about 270 rad/s in a steady
// climb and reach 550 accelerating, so the whole flown range is legible.
export const FULL_SCALE_RADPS = 550;
// What a rotor is doing when nothing measured it: the airframe is flying, so
// the blades turn, but the state carries no rotor speed of its own and this is
// an indication rather than a reading. A run flown by the native engine
// replaces it with what the rotor actuators actually did.
export const ASSUMED_RADPS = 300;
// The most real time one frame may advance the blades by. A tab that was in the
// background for a minute comes back to a frame a minute long, and without this
// the blades would jump. Deliberately not a whole turn at the fastest rate —
// half of one — so a long stall resumes somewhere visibly different rather than
// landing back exactly where it left off, which looks like nothing happened.
export const MAX_STEP_S = 1 / 24;
export const BLUR_ON_RADPS = 90;

export const AXIS_ROTATION = {x: 'fromRotationX', y: 'fromRotationY', z: 'fromRotationZ'};
const rotationFor = name => AXIS_ROTATION[String(name || '').toLowerCase()] ?? null;

// Integrate the intersection of a blade chord with the shutter interval on
// a periodic disc, rather than adding a second translucent picture of a blade.
// Positive phase is behind the blade (the authored UV accounts for handedness).
// Compress the virtual shutter interval along with visual shaft speed.
// The old 1/90 s box filter became a perfectly uniform disc above 113
// rad/s. Keep a soft shutter edge plus a steady component at full speed.
// The normalized integral is periodic and conserves mean chord coverage.
const SHUTTER_HZ = 185;
export function shutterCoverage(phase,chord,exposure) {
  const span=(5+150*exposure)*5/(2*Math.PI*SHUTTER_HZ);
  const d=Math.abs(phase-.5*span-Math.round(phase-.5*span));
  const ramp=.24*span;
  const area=x=>{
    const t=Math.min(.5*span,Math.abs(x));
    const edge=Math.max(0,t-(.5*span-ramp));
    return Math.sign(x)*(t-.5*edge*edge/ramp)/(span-ramp);
  };
  const overlap=x=>area(x+.5*chord)-area(x-.5*chord);
  const sweep=overlap(d)+overlap(1-d);
  return Math.max(0,Math.min(1,sweep+(chord-sweep)*.32*exposure*exposure));
}

export const rotorShutterFunction = `
float kp2Shutter(float phase,float chord,float exposure) {
    float span=(5.+150.*exposure)*5./(6.2831853*${SHUTTER_HZ.toFixed(1)});
    float d=abs(fract(phase-.5*span+.5)-.5);
    float ramp=.24*span;
    vec4 x=vec4(d,d,1.-d,1.-d)+.5*chord*vec4(1.,-1.,1.,-1.);
    vec4 t=min(abs(x),vec4(.5*span));
    vec4 edge=max(vec4(0.),t-(.5*span-ramp));
    vec4 area=sign(x)*(t-(.5/ramp)*edge*edge)/(span-ramp);
    float sweep=clamp(dot(area,vec4(1.,-1.,1.,-1.)),0.,1.);
    float coverage=mix(sweep,chord,.32*exposure*exposure);
    // Integrate unresolved chords rather than flicker along the horizon.
    float footprint=min(fwidth(phase),.5);
    return mix(coverage,chord,smoothstep(.04,.38,footprint));
}
float kp2BladeTrace(FragmentInput fsInput,float exposure) {
    float facing=abs(dot(normalize(fsInput.attributes.normalEC),
                         normalize(fsInput.attributes.positionEC)));
    float trace=mix(.18,.017,smoothstep(.035,.51,facing));
    return mix(1.,trace,smoothstep(.0,.60,exposure));
}`;

// Untagged materials get Cesium's default (0,0). A blade/tip carries
// a negative Y marker and its sweep carries the measured angular phase.
const exposureFunction = (last, lookup, helper = '') => `${rotorShutterFunction}${helper}
void applyRotorExposure(FragmentInput fsInput, inout czm_modelMaterial material) {
    vec2 tag = fsInput.attributes.texCoord_1;
    int rotor = int(floor(tag.x * 0.5)) - 1;
    if (rotor < 0 || rotor > ${last}) return;
    float exposure = ${lookup};
    if (tag.y < 0.0) {
        material.alpha *= kp2BladeTrace(fsInput,exposure);
        return;
    }
    vec2 phase = tag - vec2(float(2 * rotor + 3), 1.0);
    float angle = atan(phase.y,phase.x)*.159154943;
    float chord = material.alpha;
    float coverage = kp2Shutter(angle,chord,exposure);
    float oblique=abs(dot(normalize(fsInput.attributes.normalEC),
                          normalize(fsInput.attributes.positionEC)));
    // The angled blade remains visible when the sweep projects to a line.
    coverage*=mix(1.52,1.,smoothstep(.035,.46,oblique));
    material.alpha = min(.91,coverage*smoothstep(.0,.60,exposure));
    material.roughness = .53;
    material.specular = vec3(.053);
}`;
export const rotorExposureFunction = exposureFunction(3, 'u_rotorExposure[rotor]');

export const rotorExposureShader = `${rotorExposureFunction}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    applyRotorExposure(fsInput, material);
}`;

// Cesium's custom shaders take no uniform arrays. An airframe with more than
// four rotors (the VoloCity's eighteen) keeps channels four and up in one 4x4
// matrix, column by column: twenty in all. One of four or fewer compiles the
// shaders above exactly as before; the wide set is chosen only for a record
// that names a higher channel.
export const WIDE_ROTOR_CHANNELS = 20;
export const WIDE_EXPOSURE_UNIFORM = 'u_rotorExposureWide';
const wideExposureLookup = `
float rotorExposureAt(int rotor) {
    if (rotor < 4) return u_rotorExposure[rotor];
    int k = rotor - 4;
    return ${WIDE_EXPOSURE_UNIFORM}[k / 4][k - 4 * (k / 4)];
}`;
export const wideRotorExposureFunction = exposureFunction(WIDE_ROTOR_CHANNELS - 1, 'rotorExposureAt(rotor)',
  wideExposureLookup);
// In a shadow pass a turning rotor keeps off the light its blades block,
// dithered as the KP-2A's are (detailedRotorShader), never a solid disc.
export const wideRotorExposureShader = `
#ifdef SHADOW_MAP
${wideExposureLookup}
const mat3 rotorMaskOrder=mat3(0.,5.,7.,6.,1.,3.,4.,8.,2.);
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    vec2 tag=fsInput.attributes.texCoord_1;
    int rotor=int(floor(tag.x*.5))-1;
    if(rotor<0||rotor>${WIDE_ROTOR_CHANNELS - 1})return;
    float spin=smoothstep(0.,.6,rotorExposureAt(rotor));
    float coverage=tag.y<0.?1.-spin:spin*material.alpha;
    ivec2 cell=ivec2(mod(floor(gl_FragCoord.xy),3.));
    float threshold=(rotorMaskOrder[cell.x][cell.y]+.5)/9.;
    material.alpha=step(threshold,coverage);
}
#else
${wideRotorExposureFunction}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    applyRotorExposure(fsInput, material);
}
#endif
`;

// Cesium casts translucent surfaces into a binary depth texture. A nonzero
// colour-pass alpha there makes a rotating propeller cast a solid disc and
// a tinted canopy cast like a wall. In the projector's own texels, distribute
// transmittance across the shadow filter footprint. Do not compile cabin,
// paint, droplets and the high-cost colour pass on first depth-only draw.
export const detailedRotorShader = `
#ifdef SHADOW_MAP
// The soft depth compare averages nine adjacent texels. A three-texel
// period keeps every interior footprint identical as the aircraft moves.
// The former 8x8 screen left a visible checker on the white booms.
const mat3 kp2MaskOrder=mat3(0.,5.,7.,6.,1.,3.,4.,8.,2.);
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    vec2 tag=fsInput.attributes.texCoord_1;
    // Only the outer ply attenuates sunlight. Decals share the solid
    // surface beneath them. Opaque geometry takes Cesium's solid pass.
    float coverage=abs(tag.x+21.)<.5?.16+.09*clamp(tag.y,0.,1.):0.;
    if(abs(tag.x+23.)<.5)coverage=.48;
    int rotor=int(floor(tag.x*.5))-1;
    if(rotor>=0&&rotor<4){
        float spin=smoothstep(0.,.6,u_rotorExposure[rotor]);
        coverage=tag.y<0.?1.-spin:spin*material.alpha;
    }
    ivec2 cell=ivec2(mod(floor(gl_FragCoord.xy),3.));
    float threshold=(kp2MaskOrder[cell.x][cell.y]+.5)/9.;
    material.alpha=step(threshold,coverage);
}
#else
${kp2FinishFunction}
${rotorExposureFunction}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    if(fsInput.attributes.texCoord_1.x<0.)applyKp2Finish(fsInput, material,u_kp2Panel.w);
    else applyRotorExposure(fsInput, material);
}
#endif
`;

const channels = ['x','y','z','w'];
// How far into the shutter's smear a rotor turning at `speed` (rad/s) is
// drawn. The shader's shutter is open 1/SHUTTER_HZ s; a record whose sweeps
// were drawn for a longer exposure names it (flight_visual.rotors.exposure
// shutter_s: the VoloCity's slow two-blade rotors at 1/80 s), so they smear
// as far round as video shows them.
export function rotorExposure(speed, bladeCount = 5, shutterS = null) {
  if (!Number.isFinite(speed) || !(bladeCount>0)) return 0;
  const travel = shutterS > 0 ? speed * bladeCount * shutterS * SHUTTER_HZ / 5 : speed * bladeCount / 5;
  return Math.min(1, Math.max(0, (travel - 5) / 150));
}

function tiltSpeedShare(part, tilt) {
  // Only legacy scalar observations impose a stop angle on a rear KP-2A
  // shaft. Individual measured groups remove this gate and use real speed.
  const margin = Math.min(part.stopTilt - tilt, tilt - part.startTilt);
  const t = Math.max(0, Math.min(1, margin / (8 * Math.PI / 180)));
  return t * t * (3 - 2 * t);
}

// The node only the full KP-2A rigs have: their glass, cabin and paint need the detailed finish.
const DETAILED_NODE = 'KP2A_cabin_precision_trim';
const needsWideSet = spinning => spinning.some(spec => spec.blur_node && Number(spec.exposure_channel) > 3);
// Models that were given their shader before their first draw, and the handle that turns its uniforms.
const early = new WeakMap();
export const gltfNodeNames = gltf => new Set((gltf?.nodes ?? []).map(node => node.name));

// A flight model gets its shader before Cesium has built anything of it. Given later, once the nodes can be looked
// up, the shader throws every draw command away and builds it again (218 for a KP-2A), and the programs of the bare
// materials are linked although nobody ever sees them. `rotors` is the catalogue's record for this file and `names`
// the nodes the file has. A file without sweeps skips rotor exposure and shares only the exterior shader source.
export function prepareRotorExposure(C, model, rotors, names, scene = null, shell = false) {
  if (!C.CustomShader || !model || !names?.size || early.has(model)) return false;
  const spinning = (rotors?.nodes ?? []).filter(node => node?.name);
  const wide = needsWideSet(spinning), held = wide ? WIDE_ROTOR_CHANNELS : channels.length;
  if (!spinning.some(({name, blur_node: blur, blade_node: blade, exposure_channel: channel}) =>
    blur && blur !== name && names.has(blur) && blade && blade !== name && blade !== blur && names.has(blade) &&
    Number.isInteger(channel) && channel >= 0 && channel < held)) return false;
  const exposure = attachExposure(C, model, scene, wide, names.has(DETAILED_NODE), {shell});
  exposure.prepare();
  early.set(model, exposure);
  return true;
}

// Warm-up and the live loader must install the same shader before Cesium builds draw commands.
export function prepareFlightFinish(C, model, rotors, names, scene, shell = false) {
  if (!prepareRotorExposure(C, model, rotors, names, scene, shell) && !model.customShader && scene && C.CustomShader) {
    model.customShader = plainAircraftShader(C, scene);
  }
}

// The exposure of an aircraft whose shader is given to its entity before there is a model (the flight room). An entity
// puts its own shader back on its model every frame, so it must be this one. `dress` puts the caller's own look round
// the rotors' code, with its `uniforms`. `adopt` hands it to the rig of a model the entity draws, before the rig attaches.
export function entityRotorExposure(C, rotors, {dress = null, uniforms = null, scene = null} = {}) {
  const spinning = (rotors?.nodes ?? []).filter(node => node?.blur_node && node.blade_node && Number.isInteger(node.exposure_channel));
  if (!C.CustomShader || !spinning.length) return null;
  const exposure = attachExposure(C, null, scene, needsWideSet(spinning), false, {dress, uniforms});
  exposure.prepare();
  // The shader outlives the models that wear it; only its owner destroys it.
  exposure.adopt = model => {early.set(model, {...exposure, destroy: () => early.delete(model)});};
  return exposure;
}

function attachExposure(C, model, scene, wide = false, finish = null, own = null) {
  const given = early.get(model);
  if (given?.wide === wide) return given;
  const weights = new C.Cartesian4();
  // Channels four and up, in the order the wide shader reads the matrix.
  const more = wide ? new C.Matrix4() : null;
  if (more) for (let i = 0; i < 16; i++) more[i] = 0;
  let shader;
  const prepare = () => {
    if (shader) return;
    const detailed=finish??Boolean(model.getNode?.(DETAILED_NODE));
    const uniforms=detailed?airframeUniforms(C,scene):{...own?.uniforms,...(scene && aircraftWeatherUniforms(C,scene))};
    uniforms.u_rotorExposure={type:C.UniformType.VEC4,value:weights};
    if (more) uniforms[WIDE_EXPOSURE_UNIFORM]={type:C.UniformType.MAT4,value:more};
    let text = detailed ? detailedRotorShader : more ? wideRotorExposureShader : rotorExposureShader;
    if (scene && !detailed) text = withAircraftFinish(text, {shell: own?.shell});
    shader = new C.CustomShader({uniforms,
      vertexShaderText:detailed?overheadVertexShader:undefined,
      fragmentShaderText:own?.dress?.(text) ?? text});
    if (detailed) bindPaneView(shader,scene);
    if (model) model.customShader = shader;
  };
  return {
    prepare, wide, get shader() {return shader;},
    set(channel, value) {
      if (channel > 3) {
        if (!more || more[channel - 4] === value) return false;
        more[channel - 4] = value;
        if (shader) shader.setUniform(WIDE_EXPOSURE_UNIFORM, more);
        else prepare();
        return true;
      }
      const axis = channels[channel];
      if (weights[axis] === value) return false;
      weights[axis] = value;
      if (shader) shader.setUniform('u_rotorExposure', weights);
      else prepare();
      return true;
    },
    destroy() {
      if (!shader) return;
      if (model) early.delete(model);
      if (model && !model.isDestroyed?.() && model.customShader === shader) model.customShader = undefined;
      shader.destroy();
    }
  };
}

// Blades are a see-through part, for they thin out as their rotor gets faster, and such a part is drawn twice
// (parallel_shader_compile.js). On a rotor that stands they are as solid as the airframe: they are drawn with it, once.
// Not where the sweep is part of the blades' own mesh (the X-57's small models), for that is clear then and not absent;
// nor on an aircraft with a shadow of its own, whose programs were made for the way it has, or on one that is fading.
const solidStates = new WeakMap();
function solidState(C, state) {
  let solid = solidStates.get(state);
  if (!solid) {
    solid = C.clone(state, true);
    solid.depthMask = true; solid.blending = {enabled: false};
    solidStates.set(state, solid = C.RenderState.fromCache(solid));
  }
  return solid;
}
export class StandingBlades {
  constructor(C, model, blade, sweep) {
    this.C = C; this.model = model;
    this.parts = C?.Pass && C.RenderState?.fromCache && C.clone && sweep?._runtimeNode?.runtimePrimitives?.length
      ? (blade?._runtimeNode?.runtimePrimitives ?? []).map(primitive => ({primitive, draw: null, swept: null})) : [];
  }
  set(standing) {
    let changed = false;
    for (const part of this.parts) {
      const draw = part.primitive.drawCommand, command = draw?._command;
      // Cesium builds a model's draws anew when its shader or its colour changes.
      if (draw !== part.draw) {part.draw = draw; part.swept = null;}
      const solid = Boolean(standing && command && !draw._shadows && !(this.model.color?.alpha < 1));
      if (solid === Boolean(part.swept) || !command || (solid && command.pass !== this.C.Pass.TRANSLUCENT)) continue;
      if (solid) {
        part.swept = command.renderState;
        command.pass = this.C.Pass.OPAQUE; command.renderState = solidState(this.C, part.swept);
      } else {
        command.pass = this.C.Pass.TRANSLUCENT; command.renderState = part.swept; part.swept = null;
      }
      changed = true;
    }
    return changed;
  }
}

function showRotorBlur({node, blade, channel, standing}, amount, exposure) {
  let changed = false;
  if (exposure && channel != null) changed = exposure.set(channel, amount);
  if (node.show !== (amount > 0)) {node.show = amount > 0; changed = true;}
  const showBlade = (exposure && channel != null) || amount < 1;
  if (blade && blade.show !== showBlade) {blade.show = showBlade; changed = true;}
  if (standing?.set(amount === 0)) changed = true;
  return changed;
}

// How fast to draw the blades turning, given what the rotors are really doing.
// A stopped rotor is drawn stopped: an aircraft parked at a stand should look
// parked, not idling.
export function visibleRate(radiansPerSecond, flying = false) {
  const real = Number(radiansPerSecond);
  if (!Number.isFinite(real) || real <= 0) return 0;
  if (flying) {
    const share = Math.min(1, real / FLIGHT_FULL_SCALE_RADPS);
    // Smooth ramp at startup; no nonzero minimum that would jump at ignition.
    return share * share * (3 - 2 * share) * FLIGHT_MAX_RADPS;
  }
  return Math.min(1, real / FULL_SCALE_RADPS) * VISIBLE_MAX_RADPS;
}

export function flightSpinOf(sample) {
  if (!sample || sample.motor_state === 'off' || sample.motor_state === 'shutdown'
      || sample.stage === 'charge' || sample.kind === 'ground') return false;
  return sample.airborne === true || sample.kind === 'air' || sample.kind === 'vertical';
}

// The rotor speed a sample implies. A flown state carries what the rotor
// actuators reached; one integrated from a plan carries no rotors at all, so
// the airframe is taken to be turning them whenever it is off its wheels.
export function rateOf(sample) {
  const measured = sample?.rotor_radps == null ? NaN : Number(sample.rotor_radps);
  if (sample?.rotor_radps != null) return Number.isFinite(measured) ? Math.max(0, measured) : 0;
  if (!sample) return 0;
  if (Number.isFinite(sample.rotor_visual_radps)) return Math.max(0, sample.rotor_visual_radps);
  if (sample.stage === 'charge' || sample.speed_mps === 0) return 0;
  return sample.airborne || sample.kind === 'air' || sample.kind === 'vertical' ? ASSUMED_RADPS : 0;
}

// Where the ducts are pointing, in radians. Every state carries the tilt its
// actuators reached — nought lifting, ninety degrees pulling — so this is a
// reading rather than a guess, and a state without one leaves them lifting.
export function tiltOf(sample) {
  const degrees = Number(sample?.tilt_deg);
  return Number.isFinite(degrees) ? degrees * Math.PI / 180 : 0;
}

export class RotorSpin {
  // `rotors` is the library's own record: {axis, nodes:[{name, turn}], tilt?}.
  constructor(C, rotors) {
    this.C = C;
    this.spinAxis = rotationFor(rotors?.axis) ?? AXIS_ROTATION.y;
    const tilt = rotors?.tilt ?? null;
    this.tiltAxis = tilt ? rotationFor(tilt.axis) ?? AXIS_ROTATION.z : null;
    this.tiltSign = Number(tilt?.sign) < 0 ? -1 : 1;
    this.spinning = (rotors?.nodes ?? []).filter(node => node?.name);
    this.tilting = new Map((tilt?.nodes ?? []).filter(Boolean).map(n => typeof n === 'string' ? [n, {}] : [n.name, n]));
    this.parts = [];
    this.angle = 0;
    this.tilt = 0;
    this.missing = [];
    this.turn = new C.Matrix3();
    this.hinge = new C.Matrix3();
    this.orientation = new C.Matrix3();
    this.linkage = new RotorLinkage(C, tilt?.links ?? []);
    this.blurNodes = [];
    // The exposure the record's sweeps were drawn for: five blades at the
    // shader's own shutter unless it says otherwise (rotorExposure).
    const exposure = rotors?.exposure ?? {};
    this.blades = Number(exposure.blades) > 0 ? Number(exposure.blades) : 5;
    this.shutter = Number(exposure.shutter_s) > 0 ? Number(exposure.shutter_s) : null;
  }

  get attached() {return this.parts.length > 0;}
  // How many of the parts move each way, which is what a test can check without
  // reaching into the matrices.
  get counts() {
    return {spinning: this.parts.filter(part => part.turn !== 0).length,
      tilting: this.parts.filter(part => part.tilts).length, total: this.parts.length};
  }

  // Find the moving parts in a loaded model and keep, for each, the place and
  // the orientation the model authored it with. Movement is composed from those
  // every frame rather than accumulated onto the last frame's matrix.
  attach(model, sharedExposure = null, scene=null) {
    const C = this.C;
    this.parts = [];
    this.missing = [];
    this.clearBlurNodes();
    this.linkage.detach();
    if (!model || typeof model.getNode !== 'function') return 0;
    const wanted = new Map();
    for (const node of this.spinning) wanted.set(node.name, Number(node.turn) < 0 ? -1 : 1);
    for (const name of this.tilting.keys()) if (!wanted.has(name)) wanted.set(name, 0);
    for (const [name, turn] of wanted) {
      const node = model.getNode(name);
      if (!node) {this.missing.push(name); continue;}
      const authored = C.Matrix4.clone(node.originalMatrix ?? node.matrix, new C.Matrix4());
      const spec = this.tilting.get(name);
      const spinSpec = this.spinning.find(s => s.name === name);
      this.parts.push({node, turn, tilts: this.tilting.has(name),
        spinAxis: rotationFor(spinSpec?.axis) ?? this.spinAxis,
        stopTilt: Number.isFinite(spinSpec?.stop_at_tilt_deg)
          ? spinSpec.stop_at_tilt_deg * Math.PI / 180 : Infinity,
        startTilt: Number.isFinite(spinSpec?.start_at_tilt_deg)
          ? spinSpec.start_at_tilt_deg * Math.PI / 180 : -Infinity,
        angle: this.angle,
        tiltAxis: rotationFor(spec?.axis) ?? this.tiltAxis,
        tiltSign: spec?.sign == null ? this.tiltSign : (Number(spec.sign) < 0 ? -1 : 1),
        tiltOffset: Number(spec?.offset_deg || 0) * Math.PI / 180,
        // Split once: where it sits, and how it is turned where it sits.
        origin: C.Matrix4.getTranslation(authored, new C.Cartesian3()),
        basis: C.Matrix4.getMatrix3(authored, new C.Matrix3()),
        rotation: new C.Matrix3(), out: new C.Matrix4()});
    }
    if (this.parts.length) this.write();
    this.linkage.attach(model);
    // More than four sweeps take the wide channel set.
    const wide = needsWideSet(this.spinning);
    const held = wide ? WIDE_ROTOR_CHANNELS : channels.length;
    for (const spec of this.spinning) {
      if (!spec.blur_node || spec.blur_node === spec.name) continue;
      const blade = spec.blade_node && spec.blade_node !== spec.name && spec.blade_node !== spec.blur_node
        ? model.getNode(spec.blade_node) : null;
      const node = model.getNode(spec.blur_node);
      if (!node) {
        if (blade) blade.show = true;
        continue;
      }
      // The GLB carries a near-zero scale so static thumbnails have no disc.
      // Runtime visibility starts from a proper full-size local identity.
      const full = new C.Matrix4();
      for (let i = 0; i < 16; i++) full[i] = i % 5 === 0 ? 1 : 0;
      node.matrix = full;
      const channel = blade && Number.isInteger(spec.exposure_channel) && spec.exposure_channel >= 0
        && spec.exposure_channel < held ? spec.exposure_channel : null;
      if (channel != null && !this.exposure && C.CustomShader) {
        this.exposure = sharedExposure ?? attachExposure(C, model, scene, wide);
        this.ownsExposure = !sharedExposure;
      }
      const blur = {node, blade, channel, standing: blade && new StandingBlades(C, model, blade, node),
        stopTilt: Number.isFinite(spec.stop_at_tilt_deg) ? spec.stop_at_tilt_deg*Math.PI/180 : Infinity,
        startTilt: Number.isFinite(spec.start_at_tilt_deg) ? spec.start_at_tilt_deg*Math.PI/180 : -Infinity};
      showRotorBlur(blur, 0, this.exposure);
      this.blurNodes.push(blur);
    }
    return this.parts.length;
  }

  clearBlurNodes() {
    for (const blur of this.blurNodes) showRotorBlur(blur, 0, this.exposure);
    this.blurNodes = [];
    if (this.ownsExposure) this.exposure.destroy();
    this.ownsExposure = false;
    this.exposure = null;
  }

  detach() {
    this.clearBlurNodes();
    this.linkage.detach();
    this.parts = []; this.angle = 0; this.tilt = 0;
  }

  // Advance the blades by however much real time has passed, and put the ducts
  // where the aircraft's tilt actuators have them. Returns true when something
  // moved, so the caller can ask for a frame only when it did.
  advance(seconds, radiansPerSecond, tiltRadians = this.tilt, flying = false) {
    if (!this.parts.length) return false;
    const step = Number(seconds);
    const speed = Number.isFinite(Number(radiansPerSecond)) ? Math.max(0, Number(radiansPerSecond)) : 0;
    // Five resolved blades must stay below the frame-sampling limit. More
    // angular travel is conveyed optically by the widening exposure. Fewer
    // blades may turn as much faster (two: 35 rad/s).
    const limit = 14 * 5 / this.blades;
    const rate = this.exposure ? limit * Math.tanh(speed / limit) : visibleRate(speed, flying);
    const tilt = Number.isFinite(tiltRadians) ? tiltRadians : this.tilt;
    let blurChanged = false;
    for (const blur of this.blurNodes) {
      let amount = 0;
      if (tilt < blur.stopTilt && tilt >= blur.startTilt)
        amount = this.exposure && blur.channel != null
          ? rotorExposure(speed * tiltSpeedShare(blur, tilt), this.blades, this.shutter)
          : Number(speed > BLUR_ON_RADPS);
      if (showRotorBlur(blur, amount, this.exposure)) blurChanged = true;
    }
    const turned = Number.isFinite(step) && step > 0 && rate > 0;
    const tilted = Math.abs(tilt - this.tilt) > 1e-6;
    if (!turned && !tilted) return blurChanged;
    if (turned) {
      // Held inside one turn: an angle that only ever grows loses its precision
      // on a long flight, and a blade at 4,000 radians is a blade that judders.
      const delta = rate * Math.min(step, MAX_STEP_S);
      this.angle = (this.angle + delta) % (Math.PI * 2);
      // Model-specific display policy only: keep the stopped blade phase, so
      // returning to lift never snaps it to the front propellers' phase.
      for (const part of this.parts) {
        if (part.turn && tilt < part.stopTilt && tilt >= part.startTilt)
          part.angle = (part.angle + delta * (this.exposure ? tiltSpeedShare(part, tilt) : 1)) % (Math.PI * 2);
      }
    }
    this.tilt = tilt;
    const moved = this.write();
    const linked = this.linkage.pose(tilt);
    return moved || linked || blurChanged;
  }

  write() {
    const C = this.C;let changed=false;
    for (const part of this.parts) {
      const angle = this.tilt * part.tiltSign + part.tiltOffset;
      const phase=part.turn===0?0:(Number.isFinite(part.stopTilt)||Number.isFinite(part.startTilt)?part.angle:this.angle)*part.turn;
      const hingeAngle=part.tilts && part.tiltAxis?angle:0;
      // Cesium marks the whole model's node hierarchy dirty on a matrix write.
      // A stationary duct or a stopped lift prop has no new transform to upload.
      if(part.lastPhase===phase && part.lastHinge===hingeAngle)continue;
      part.lastPhase=phase;part.lastHinge=hingeAngle;changed=true;
      const hinged = part.tilts && part.tiltAxis && Math.abs(angle) > 1e-9;
      if (hinged) C.Matrix3[part.tiltAxis](angle, this.hinge);
      // The duct's hinge first, outside the part's own orientation, because the
      // vehicle model gives that axis in the airframe's coordinates.
      const oriented = part.tilts && hinged
        ? C.Matrix3.multiply(this.hinge, part.basis, this.orientation)
        : part.basis;
      // Then the propeller's own turn, inside, about the shaft the duct is now
      // holding.
      if (part.turn !== 0) {
        C.Matrix3[part.spinAxis](phase, this.turn);
        C.Matrix3.multiply(oriented, this.turn, part.rotation);
      } else {
        C.Matrix3.clone(oriented, part.rotation);
      }
      part.node.matrix = C.Matrix4.fromRotationTranslation(part.rotation, part.origin, part.out);
    }
    return changed;
  }
}
