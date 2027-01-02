// Rain has a diffuse wash and individual impacts on the ground or canopy. Snow
// only adds a soft drift. Both stay on the listener's surroundings bus.
import {SPEED_OF_SOUND_MPS} from './drone_sound_model.js';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const sounds = new WeakMap();

// Make a small pair of unrelated stereo textures once per audio context, on the
// first wet day. The loops run at different rates so the two never repeat together.
function textures(c) {
  if (sounds.has(c)) return sounds.get(c);
  const hz = Math.min(24000, c.sampleRate), n = Math.round(hz * 4);
  const wash = c.createBuffer(2, n, hz), length = Math.round(hz * 7.3);
  const drops = c.createBuffer(2, length, hz);
  let seed;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let ear = 0; ear < 2; ear++) {
    // Keep the existing stereo wash (also used for thunder) independent of drop density.
    seed = ear ? 771455830 : 88373;
    const noise = wash.getChannelData(ear);
    for (let i = 0; i < n; i++) noise[i] = random() * 2 - 1;
  }
  // A drop spreads on a wet pane. A brief splash gives way to a muffled
  // patch of noise, without a pitched tail or an instantaneous click.
  seed = 57361;
  const left = drops.getChannelData(0), right = drops.getChannelData(1);
  const rise = Math.exp(-1 / (hz * .00052));
  for (let j = 0; j < 1150; j++) {
    const at = Math.floor(random() * length), size = random(), pan = .12 + .76 * random();
    const peak = .045 + .13 * size * size, l = peak * Math.sqrt(1 - pan), r = peak * Math.sqrt(pan);
    const decay = Math.exp(-1 / (hz * (.0025 + .005 * size)));
    const soften = 1 - Math.exp(-2 * Math.PI * (2350 - 1500 * size) / hz);
    let body = 0, slow = 0, attack = 1;
    for (let i = 0, a = 1; a > .006; i++, a *= decay) {
      const noise = random() * 2 - 1;
      body += soften * (noise - body);
      slow += .075 * (body - slow);
      const hit = (body - slow + .24 * a * a * noise) * a * (1 - attack);
      const pos = (at + i) % length;
      left[pos] += hit * l;
      right[pos] += hit * r;
      attack *= rise;
    }
  }
  const buffers = {wash, drops};
  sounds.set(c, buffers);
  return buffers;
}

export class WeatherAudio {
  constructor(context, destination) {
    this.context = context;
    this.destination = destination;
    this.thunder = new Set();
    this.strike = event => this.flash(event.detail);
    this.lastFlash = -Infinity;
  }

  start(when) {
    const c = this.context, {wash, drops} = textures(c);
    const loop = (buffer, type, q) => {
      const source = c.createBufferSource(), filter = c.createBiquadFilter(), level = c.createGain();
      source.loop = true;
      source.buffer = buffer;
      filter.type = type;
      filter.Q.value = q;
      level.gain.value = 0;
      source.connect(filter);
      filter.connect(level);
      level.connect(this.destination);
      source.start(when, Math.random() * 3);
      return {source, filter, level};
    };
    this.wash = loop(wash, 'bandpass', .48);
    this.drops = loop(drops, 'lowpass', .72);
    globalThis.addEventListener?.('aerodt-lightning', this.strike);
  }

  update(fall, when = this.context.currentTime) {
    if (!fall) {
      if (!this.wash) return;
      if (this.fall) {
        this.wash.level.gain.setTargetAtTime(0, when, .23);
        this.drops.level.gain.setTargetAtTime(0, when, .18);
        this.fall = null;
        this.until = when + 2;
      }
      if (when > this.until && !this.thunder.size) this.silence();
      return;
    }
    if (!this.wash) this.start(when);
    const {rain, snow, drift, inside} = fall;
    const old = this.fall;
    this.fall = fall;
    if (old && old.inside === inside && old.rain === rain && old.snow === snow &&
        Math.abs(this.lastDrift - drift) < .02 && when < this.refresh) return;
    this.lastDrift = drift;
    this.refresh = when + .33;
    const cabin = inside === 'cabin';
    const set = (param, value) => param.setTargetAtTime(value, when, .35);
    // Two slow, incommensurate swells vary the drift and the timing of taps,
    // even in a long shower with the weather dial left untouched.
    const gust = .55 * Math.sin(1.51 * when) + .45 * Math.sin(.67 * when + .6);
    const wind = 1 + .35 * drift + gust * (.08 + .16 * drift);
    // At the front windscreen there is less high air hiss, but more direct water
    // striking the glass as speed rises. In the rear the shell muffles both.
    const body = (rain * (.037 + .037 * rain) + .017 * snow) * wind;
    set(this.wash.level.gain, body * (cabin ? .39 : inside ? .63 : 1));
    set(this.wash.filter.frequency, (inside ? 410 : 820) * (1 + .32 * drift) + rain * (inside ? 390 : 1210));
    set(this.wash.source.playbackRate, .64 + .31 * rain + .11 * drift + .055 * gust);
    // At speed the fine spray blends into the wash. Keep the wet glass
    // quieter than the bed even when the windscreen takes the full shower.
    set(this.drops.level.gain, rain * (cabin ? .12 : inside ? .43 + .18 * drift : .28));
    set(this.drops.filter.frequency, cabin ? 950 : inside ? 1950 + 450 * drift : 4100);
    set(this.drops.source.playbackRate, .78 + .21 * rain + .12 * drift - .025 * gust);
  }

  // A strike is scheduled once on the audio clock. Air absorbs the crack ahead
  // of the rolling low tail. Each reflection arrives a little further off-axis.
  flash({distanceM, pan = 0} = {}) {
    const c = this.context, now = c.currentTime;
    if (!(this.fall?.rain > 0) || c.state !== 'running' || globalThis.document?.hidden ||
        !Number.isFinite(distanceM) || distanceM < 0 || distanceM > 12000 ||
        now - this.lastFlash < 1 || this.thunder.size >= 8) return false;
    this.lastFlash = now;
    const start = now + distanceM / SPEED_OF_SOUND_MPS;
    const side = Number.isFinite(pan) ? clamp(pan, -1, 1) : 0;
    const near = 1 / (1 + distanceM / 1800), inside = this.fall.inside;
    const wall = inside === 'cabin' ? .42 : inside ? .67 : 1;
    const strike = (delay, pitch, peak, rise, decay, bearing) => {
      const source = c.createBufferSource(), filter = c.createBiquadFilter(), envelope = c.createGain(), ear = c.createStereoPanner();
      const at = start + delay;
      source.buffer = textures(c).wash;
      source.loop = true;
      source.playbackRate.value = .58 + .22 * Math.random();
      filter.type = 'bandpass';
      filter.frequency.value = pitch;
      filter.Q.value = .83;
      ear.pan.value = clamp(bearing, -1, 1);
      envelope.gain.value = 0;
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(peak * near * wall, at + rise);
      envelope.gain.setTargetAtTime(0, at + rise, decay);
      source.connect(filter);
      filter.connect(envelope);
      envelope.connect(ear);
      ear.connect(this.destination);
      this.thunder.add(source);
      source.onended = () => {
        this.thunder.delete(source);
        source.disconnect(); filter.disconnect(); envelope.disconnect(); ear.disconnect();
      };
      source.start(at, Math.random() * 3);
      source.stop(at + rise + 7 * decay);
    };
    const spread = 1 - near, tone = .85 + Math.random() * .3;
    strike(0, (180 + 890 * near) * wall, .62 * near, .005 + .075 * spread, .085, side);
    strike(.025, 117 * tone, 1.24, .06 + .1 * spread, .39, .8 * side);
    strike(.23 + Math.random() * .25, 83 * tone, .9, .17, .61, side * .4 - .42);
    strike(.68 + Math.random() * .4, 59 * tone, .7, .36, .87, side * .3 + .35);
    return true;
  }

  silence() {
    globalThis.removeEventListener?.('aerodt-lightning', this.strike);
    for (const source of this.thunder) source.stop();
    this.thunder.clear();
    for (const bed of [this.wash, this.drops]) if (bed) {
      bed.source.stop(); bed.source.disconnect(); bed.filter.disconnect(); bed.level.disconnect();
    }
    this.wash = this.drops = this.fall = null;
  }
  close() {this.silence();}
}
