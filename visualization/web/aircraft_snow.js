import {rotorSites,snowSources} from './snow_sources.js';

// Display history only. These rates set the pace of a visible dusting in simulation
// seconds. They do not change mass, drag, controls or a flight's reported state.
const sat = x => Math.max(0, Math.min(1, x));
const finite = Number.isFinite;
const number = x => finite(x) ? x : 0;
const ease = x => {const t = sat(x); return t*t*(3-2*t);};

// Exact constant-rate solution for deposition on the uncovered share and loss
// from the covered share. It is independent of how many pictures a tick spans.
function layer(value, fall, loss, dt) {
  const rate = fall + loss;
  return rate ? value + (fall/rate - value) * -Math.expm1(-dt*rate) : value;
}
function runoff(initial, snowRate, loss, dry, decay, dt) {
  const k = snowRate + loss, end = snowRate/k;
  const tail = Math.abs(dry-k)<1e-6 ? dt*decay : (Math.exp(-k*dt)-decay)/(dry-k);
  return end*(1-decay)/dry + (initial-end)*tail;
}
function rotorPower(s, radps) {
  if (s.motor_state === 'off' || s.motor_state === 'shutdown') return 0;
  if (finite(s.rotorShare)) return sat(s.rotorShare);
  const rpm = s.rotors_rpm ?? s.rpm;
  if (finite(rpm)) return sat(Math.abs(rpm));
  if (rpm?.length) {
    let sum = 0;
    for (let i = 0; i < rpm.length; i++) sum += sat(Math.abs(number(rpm[i]))/1250);
    return sum/rpm.length;
  }
  return sat(Math.abs(number(radps ?? s.rotor_radps ?? s.rotor_visual_radps))/128);
}

export class SnowCover {
  constructor(asset) {
    // Do not blow snow vertically off a parked jet or a forward-facing propeller.
    // Custom designs outside the catalogue can still report their own drives.
    this.lifting = !Object.hasOwn(snowSources,asset) || Object.hasOwn(rotorSites,asset);
    this.sheltered = this.exposed = this.water = this.burst = 0;
    this.elapsed = this.speed = this.wash = this.windEast = this.windNorth = 0;
    this.aftFlow = this.sideFlow = 0;
    this.at = undefined;
  }
  get visible() {return this.burst>0 || this.mean>.04;}
  get mean() {return .36*this.sheltered + .64*this.exposed;}
  step(dt, weather, state = {}, radps) {
    if (!(dt > 0) || !finite(dt) || state.paused || state.stale) return;
    const air = weather?.precipitation ?? weather;
    const snow = sat(number(air?.snow)), rain = sat(number(air?.rain));
    if (!snow && !this.mean && !this.water && !this.burst) return;
    const degrees = weather?.look?.station?.temperature_c ?? weather?.temperature_c;
    const temp = finite(degrees) ? degrees : snow ? -4 : rain ? 9 : 6;
    const wind = air?.wind;
    const ned = state.wind?.ned_mps ?? state.vdt?.wind?.ned_mps;
    this.windEast = number(ned?.[1] ?? wind?.[0]);
    this.windNorth = number(ned?.[0] ?? wind?.[1]);
    // Other pilots send local positions even when no velocity is reported.
    const track = finite(state.north_m) && finite(state.east_m);
    const travelled = track && finite(this.lastEast) ? Math.hypot(
      state.north_m-this.lastNorth,state.east_m-this.lastEast)/dt : 0;
    this.lastNorth=track?state.north_m:undefined;
    this.lastEast=track?state.east_m:undefined;
    const velocity = state.velocity_ecef_mps ?? state.velocity_ned_mps;
    const speed = state.ground_speed_mps ?? state.speed_mps ?? state.taxi;
    const ground = finite(speed) ? Math.abs(speed) : velocity ?
      Math.hypot(number(velocity[0]), number(velocity[1]), number(velocity[2])) :
      Math.hypot(number(state.north_mps), number(state.east_mps), number(state.climb_mps)) || travelled;
    const windSpeed = Math.hypot(this.windEast, this.windNorth);
    const course = number(state.track_deg ?? state.heading_deg) * Math.PI/180;
    const relative = Math.hypot(ground*Math.sin(course)-this.windEast, ground*Math.cos(course)-this.windNorth);
    const flow = Math.abs(number(state.airspeed_mps ?? state.true_airspeed_mps ?? relative));
    const rotor = this.lifting ? rotorPower(state, radps) : 0;
    this.speed = Math.min(100,ground);
    const tailwind = this.windEast*Math.sin(course) + this.windNorth*Math.cos(course);
    this.aftFlow = Math.max(-22,Math.min(75,ground-tailwind));
    this.sideFlow = this.windEast*Math.cos(course) - this.windNorth*Math.sin(course);
    const tilt = state.tilt_deg ?? state.vdt?.tilt_from_vertical_deg ??
      state.nacelles?.tilt_from_vertical_deg ?? state.tilt;
    this.wash = rotor * (1 - .6*sat(number(tilt?.[0] ?? tilt)/90));

    // The low-velocity boundary layer under a parked aircraft's wing roots
    // clears more slowly than an exposed leading edge in rotor wash.
    const blast = ease((this.wash-.10)/.75), rush = ease((flow-5)/28);
    const inFlight = state.airborne === true || state.grounded === false || state.ground === false || state.kind === 'vertical';
    const settle = (1-ease((flow-3)/12)) * (1-blast) * (inFlight ? .06 : 1);
    const fall = .032*snow*settle*(1-.9*ease(temp/5));
    const sun = finite(weather?.tones?.daylight) ? sat(weather.tones.daylight) : 1;
    const thaw = .00045 + .19*rain + (.008+.018*sat(sun))*ease((temp+.4)/8);
    const strip = 1.9*blast + 3.4*rush + .20*ease((windSpeed-7)/10);
    const old = this.mean, before = this.sheltered, outside = this.exposed;
    const dry = .035+.045*sun+.25*rush;
    this.sheltered = layer(this.sheltered,fall,thaw + .26*blast + 1.65*rush,dt);
    this.exposed = layer(this.exposed,.87*fall,thaw + strip,dt);
    if (!fall && this.sheltered < .0005) this.sheltered = 0;
    if (!fall && this.exposed < .0005) this.exposed = 0;
    // Integrate the changing melt supply through evaporation. A long step
    // must not leave a full puddle after the last patch has long since melted.
    const decay = Math.exp(-dry*dt);
    this.water = sat(this.water*decay + 2.5*thaw*(
      .36*runoff(before,fall,thaw+.26*blast+1.65*rush,dry,decay,dt) +
      .64*runoff(outside,.87*fall,thaw+strip,dry,decay,dt)));
    if (!old && this.water < .0005) this.water = 0;
    // Only the most recent fraction of a second can still be airborne.
    // Long seeks must not replay the whole loss as a fresh puff.
    const skip = Math.max(0,dt-.18);
    const recent = skip ? .36*layer(before,fall,thaw+.26*blast+1.65*rush,skip)
      + .64*layer(outside,.87*fall,thaw+strip,skip) : old;
    const lifting = Math.max(0,recent-this.mean) * strip / Math.max(.001,strip+thaw);
    if (!this.burst) this.elapsed = 0;
    this.elapsed += dt;
    this.burst = Math.max(this.burst*Math.exp(-dt*4), sat(lifting*2.6/Math.min(dt,.18))*(1-.88*rain));
    if (this.burst < .006) this.burst = 0;
  }
  write(v) {
    v.x=this.sheltered; v.y=this.exposed; v.z=this.wash; v.w=this.water;
  }
}

// Keep the coating on the visual owner, across changes of model, LOD, camera
// and seat. Rewinding must not leave snow deposited in a future picture.
export function showSnow(owner, shader, seconds, weather, sample, radps, asset) {
  let cover = owner.snowCover;
  const out = shader?.uniforms?.u_snowCover?.value;
  if (!cover && !(weather?.precipitation?.snow > 0)) {
    if (out && (out.x || out.y || out.z || out.w)) out.x=out.y=out.z=out.w=0;
    return;
  }
  if (!cover || seconds < cover.at - .05) {
    if(cover) cover.burst=cover.sheltered=cover.exposed=0;
    cover = owner.snowCover = new SnowCover(asset);
  }
  if (finite(seconds) && (!finite(cover.at) || seconds>cover.at)) {
    if (finite(cover.at)) cover.step(seconds-cover.at,weather,sample,radps);
    cover.at = seconds;
  }
  if (out) cover.write(out);
  return cover;
}

// Sample in the mesh's coordinates so the same patches stay on a panel
// as it moves. The slope rejects sides and undersides. Keep the edge broad
// enough to filter at a distance, without a screen-space noise texture.
export const snowSurface = `
float driftNoise(vec2 p) {
    vec2 cell = floor(p), f = fract(p);
    f = f*f*(3. - 2.*f);
    vec4 h = dot(cell,vec2(127.1,311.7)) + vec4(0.,127.1,311.7,438.8);
    h = fract(h*.1031);
    h *= h+33.33;
    h = fract(h*(h+h));
    return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y);
}
float settledSnow(vec3 panel, float up, vec4 coat) {
    if (coat.x+coat.y < .0001 || up < .23) return 0.;
    vec2 p = panel.xz + panel.y*vec2(.57,-.73);
    float ridge = driftNoise(p*2.3+4.2);
    float dust = driftNoise(p*9.1);
    float sheltered = smoothstep(.43,.96,ridge);
    float depth = mix(coat.y,coat.x,sheltered);
    float incline = smoothstep(.24,.88,up);
    float cover = depth * (.53+.72*incline);
    float edge = .22+.42*(1.-ridge)+.17*(1.-dust);
    return incline * smoothstep(0.,.06,depth) * smoothstep(edge-.31,edge+.21,cover) * (.86+.14*dust);
}
`;
