const TAU = 2 * Math.PI;
const CHANNELS = ['x', 'y', 'z', 'w'];
const UNIFORMS = ['u_rotorExposure', 'u_rotorExposureB'];
const VISIBLE_RADPS = 10;
const SPOOL_RESPONSE_S = .13;
const MAX_OBSERVATION_GAP_S = .25;

function angularRate(rpm, limit) {
  const rate = rpm * TAU / 60;
  // Follow the real rotation near a stop. Compress the visible frequency
  // smoothly so a display can still resolve the direction of travel.
  return limit * rate / (limit + rate);
}

export function advancePropeller(previousRpm, measuredRpm, elapsedS, optics, playbackSpeed = 1) {
  const dt = Math.max(0, optics ? elapsedS : Math.min(1 / 24, elapsedS));
  const target = Number.isFinite(measuredRpm) ? Math.max(0, measuredRpm) : (optics ? previousRpm : 0);
  const filteredRpm = previousRpm + (target - previousRpm) * -Math.expm1(-dt * playbackSpeed / SPOOL_RESPONSE_S);
  const rpm = target === 0 && filteredRpm < .2 ? 0 : filteredRpm;
  const blades = optics?.bladeCount ?? 5;
  const limit = optics ? 14 * 5 / blades : VISIBLE_RADPS;
  // Keep the resolved blade travelling forwards even after a missed frame.
  // The shutter conveys the remaining motion at the measured shaft speed.
  const from = angularRate(previousRpm * playbackSpeed, limit);
  const to = angularRate(rpm * playbackSpeed, limit);
  const advance = Math.min(.45 * TAU / blades, (from + to) * dt / 2);
  if (optics) return {rpm, advance, exposure: optics.exposure(rpm * TAU / 60, blades)};
  const share = Math.max(0, Math.min(1, (rpm - 100) / 1600));
  return {rpm, advance, exposure: share * share * (3 - 2 * share)};
}

const shaftShader = optics => `
${optics?.finishFunction??''}
${optics?.shutterFunction??''}
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    vec2 tag = fsInput.attributes.texCoord_1;
    ${optics?.finishFunction?'if(tag.x<0.)applyKp2Finish(fsInput,material,0.);':''}
    // Only a positive slot carries a shaft. Ordinary models default to (0,0).
    if (tag.x < 2.0) return;
    bool fiveBlades = tag.x > 64.0;
    int index = int(floor(tag.x / 8.0)) - (fiveBlades ? 8 : 0);
    float exposure = index < 4 ? u_rotorExposure[index] : u_rotorExposureB[index - 4];
    if (tag.y < -1.5) {
        ${optics?.finishFunction&&optics?.shutterFunction?'if (!fiveBlades) kp2Wood(fsInput,material,exposure);':''}
        ${optics?.shutterFunction?'material.alpha *= kp2BladeTrace(fsInput,exposure);':`
        float facing = abs(dot(normalize(fsInput.attributes.normalEC), normalize(fsInput.attributes.positionEC)));
        float trace = mix(0.22, 0.07, smoothstep(0.04, 0.55, facing));
        material.alpha *= mix(1.0, trace, exposure);`}
        return;
    }
    if (exposure <= 0.0) discard;
    vec2 point = vec2(tag.x - (floor(tag.x / 8.0) * 8.0 + 4.0), tag.y);
    float radius = length(point);
    float angle = atan(point.y, point.x);
    float bladeCount = fiveBlades ? 5.0 : 2.0;
    float edge = smoothstep(0.12, 0.40, radius) * (1.0 - smoothstep(0.94, 1.0, radius));
    float tips = smoothstep(0.88, 0.96, radius) * (1.0 - smoothstep(0.97, 1.0, radius));
    ${optics?.shutterFunction?`
    // KP-2C encodes a signed angular coordinate around the positive shaft
    // axis. Its trail has the opposite UV direction to the KP-2A's XZ fan.
    float chord = mix(0.10, 0.20, smoothstep(0.08, 0.26, radius))
                * (1.0 - 0.72 * smoothstep(0.38, 0.99, radius));
    float area = clamp(bladeCount * chord / (6.2831853 * max(radius, 0.14)), 0.015, 0.42);
    float coverage = kp2Shutter(-angle*bladeCount/6.2831853,area,exposure);
    material.alpha = smoothstep(0.,.60,exposure)*edge*(coverage+.023*tips);`:`
    float phase = fract(angle * bladeCount / 6.2831853 + 0.5 + 0.22 * exposure) - 0.5;
    float width = mix(0.065, 0.40, exposure);
    float streak = 1.0 - smoothstep(0.20 * width, width, abs(phase));
    float coverage = mix(0.80 * streak, 0.29, exposure * exposure);
    material.alpha = exposure * edge * (coverage + 0.14 * tips);`}
    material.diffuse = mix(material.diffuse, vec3(0.29, 0.28, 0.25), tips * 0.64);
}`;

export class DronePropellers {
  constructor(C, propellers, optics, finish = null) {
    this.optics = optics;
    // `optics.wide` ({uniform, channels}): the shared rig's wider channel set (rotor_spin.js), channels four and up
    // in one 4x4 matrix, for an exterior with a sweep on more rotors than four (the VoloCity's eighteen).
    this.wide = optics?.wide ?? null;
    this.parts = propellers.map(({node, axis, turn}, index) => ({node, axis: new C.Cartesian3(...axis), turn, channel: index,
      phase: 0, rpm: 0, missingS: 0, rotation: new C.Quaternion()}));
    const more = this.wide ? new C.Matrix4() : new C.Cartesian2();
    if (this.wide) for (let i = 0; i < 16; i++) more[i] = 0;
    this.weights = [new C.Cartesian4(), more];
    this.uniformNames = [UNIFORMS[0], this.wide?.uniform ?? UNIFORMS[1]];
    this.transforms = Object.fromEntries(this.parts.map(part => [part.node, {rotation: new C.CallbackProperty(() =>
      C.Quaternion.fromAxisAngle(part.axis, part.phase, part.rotation), false)}]));
    const uniforms = {
      ...optics?.airframeUniforms, ...finish?.uniforms,
      [UNIFORMS[0]]: {type: C.UniformType.VEC4, value: this.weights[0]},
      [this.uniformNames[1]]: {type: this.wide ? C.UniformType.MAT4 : C.UniformType.VEC2, value: this.weights[1]},
    };
    if (optics?.shader) uniforms.u_cabinLight = {type: C.UniformType.FLOAT, value: 0};
    const source = optics?.shader ?? shaftShader(optics);
    this.shader = new C.CustomShader({uniforms, vertexShaderText: optics?.vertexShader,
      fragmentShaderText: finish ? finish.dress(source) : source});
  }

  // Where a channel's exposure is kept: [which uniform, its key there].
  slot(channel) {
    if (this.wide) return channel < 4 ? [0, CHANNELS[channel]] : [1, channel - 4];
    return [channel < 4 ? 0 : 1, CHANNELS[channel % 4]];
  }

  // The full-size GLB parks each sweep at thumbnail scale. Its parent is the
  // spinning shaft, itself under the front hinge. Restore only the sweep's local size.
  attachSweeps(model, specs, identity) {
    let attached = 0;
    const held = this.wide ? this.wide.channels : CHANNELS.length;
    for (const spec of specs) {
      const part = this.parts.find(p => p.node === spec.name);
      const sweep = spec.blur_node && model.getNode(spec.blur_node);
      const channel = spec.exposure_channel;
      if (!part || !sweep || !Number.isInteger(channel) || channel < 0 || channel >= held) continue;
      part.channel = channel;
      part.sweep = sweep;
      sweep.matrix = identity;
      const amount = this.optics.exposure(part.rpm * TAU / 60, this.optics.bladeCount);
      const [group, key] = this.slot(channel);
      this.weights[group][key] = amount;
      sweep.show = amount > 0;
      attached++;
    }
    if (attached) this.shader.setUniform(this.uniformNames[0], this.weights[0]);
    if (attached && this.wide) this.shader.setUniform(this.uniformNames[1], this.weights[1]);
    return attached;
  }

  advance(measuredRpm, elapsedS, paused, playbackSpeed = 1) {
    if (paused || !Number.isFinite(elapsedS) || elapsedS <= 0 ||
        !Number.isFinite(playbackSpeed) || playbackSpeed <= 0) return;
    let changedA = false;
    let changedB = false;
    for (const [index, part] of this.parts.entries()) {
      // A missing reading is distinct from a measured zero. Keep each
      // shaft's own speed briefly, then let the normal spool-down take over.
      const reading = measuredRpm?.[index];
      const valid = Number.isFinite(reading);
      part.missingS = valid ? 0 : (part.missingS ?? 0) + elapsedS;
      const target = valid ? reading : part.missingS <= MAX_OBSERVATION_GAP_S ? part.rpm : 0;
      const frame = advancePropeller(part.rpm, target, elapsedS, this.optics, playbackSpeed);
      part.rpm = frame.rpm;
      part.phase = (part.phase + part.turn * frame.advance) % TAU;
      const [group, channel] = this.slot(part.channel);
      const weights = this.weights[group];
      // Keep the authored blade opaque until its companion sweep has reached this viewer.
      const exposure = this.optics?.shader && !part.sweep ? 0 : frame.exposure;
      if (part.sweep && part.sweep.show !== (exposure > 0)) part.sweep.show = exposure > 0;
      if (weights[channel] === exposure) continue;
      weights[channel] = exposure;
      if (group === 0) changedA = true;
      else changedB = true;
    }
    if (changedA) this.shader.setUniform(this.uniformNames[0], this.weights[0]);
    if (changedB) this.shader.setUniform(this.uniformNames[1], this.weights[1]);
  }

  reset() {
    for (const part of this.parts) {
      part.phase = 0;
      part.rpm = 0;
      part.missingS = 0;
      if (part.sweep) part.sweep.show = false;
    }
    for (const [index, weights] of this.weights.entries()) {
      for (const channel of Object.keys(weights)) weights[channel] = 0;
      this.shader.setUniform(this.uniformNames[index], weights);
    }
  }

  destroy() {
    this.shader.destroy();
  }
}

// The AAM exteriors share their hinges, sweep geometry and blur channels
// with the operations viewer. Only its rotor rig writes their node matrices.
export class PracticePropellers {
  // `exposure` (rotor_spin.js entityRotorExposure): the shader the aircraft wears from the start, whose weights the rig
  // writes. The entity puts its own shader back on the model every frame, so one the rig made later was never seen.
  constructor(spin, getModel, scene, wiper = null, exposure = null) {
    this.exposure = exposure;
    this.shader = exposure?.shader;
    this.spin = spin;
    this.getModel = getModel;
    this.scene = scene;
    this.wiper = wiper;
    this.transforms = {};
  }

  advance(measuredRpm, elapsedS, paused, playbackSpeed = 1, state) {
    if (!Number.isFinite(elapsedS) || elapsedS < 0 || !Number.isFinite(playbackSpeed) || playbackSpeed < 0) return;
    const model = this.getModel();
    if (!model) return;
    const attaching = this.model !== model;
    if (attaching) {
      this.lastObservation = null;
      if (this.model) this.detach();
      const options = {scene:this.scene};
      if (this.wiper) options.prepareExposure = true;
      this.exposure?.adopt(model);
      this.spin.attach(model, options);
      this.model = model;
      // ModelVisualizer copies ModelGraphics.customShader back to the primitive
      // each frame. Keep the prepared KP2A rotor and cockpit shader on its owner.
      if (this.wiper && model.customShader?.uniforms?.u_kp2Panel && model.id?.model) {
        this.graphics = model.id.model;
        this.shader = model.customShader;
        this.graphics.customShader = this.shader;
      }
    }
    // Weather runs on display time even while a stopped rotor holds its pose.
    if (!this.wiperYielded) this.wiper?.follow(model.customShader?.uniforms, elapsedS);
    if (paused && !attaching) return;
    const dt = paused ? 0 : elapsedS * playbackSpeed;
    const {actuator_observation: current, rotorBlend: blend} = state ?? {};
    if (current) {
      this.lastObservation = current;
      this.missingS = 0;
      this.spin.advance(dt, 0, 0, !state.grounded, blend?.previous ?? current,
        blend ? current : undefined, blend?.fraction ?? 0);
      return;
    }
    // Once bound to actuator IDs the rig ignores an anonymous mean speed.
    // Bridge a brief missing packet only while the aircraft still reports
    // powered flight. Never override a reported shaft stop.
    if (this.lastObservation) {
      this.missingS += elapsedS;
      if (this.missingS <= MAX_OBSERVATION_GAP_S && state?.grounded===false &&
          measuredRpm?.length && measuredRpm.every(rpm=>Number.isFinite(rpm) && rpm>0)) {
        this.spin.advance(dt, 0, 0, true, this.lastObservation);
        return;
      }
      this.lastObservation = null;
    }
    // Older recordings lack actuator IDs. The shared rig only allows this
    // fallback on an aircraft that has never received an identified sample.
    const mean = measuredRpm?.length ? measuredRpm.reduce((sum, rpm) => sum + rpm, 0) / measuredRpm.length : 0;
    this.spin.advance(dt, mean * TAU / 60, 0, mean > 1);
  }

  // The airframe's own switches step the blade once its rig is on (OverheadLights): two hands on one arm doubled its speed.
  yieldWiper() {this.wiperYielded = true;}

  reset() {
    this.lastObservation = null;
    if (!this.model) return;
    if (this.spin.measured) this.spin.groundSpeed(0, 0, 0);
    else this.spin.advance(0, 0, 0, false);
  }
  detach() {
    const property = this.graphics?.customShader;
    if (this.graphics && (property === this.shader || property?.getValue?.() === this.shader)) {
      this.graphics.customShader = undefined;
    }
    this.graphics = null;
    this.shader = this.exposure?.shader ?? null;
    this.spin.detach();
    this.model = null;
  }

  destroy() {
    this.detach();
    this.exposure?.destroy();
  }
}
