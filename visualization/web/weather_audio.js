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
  const wash = c.createBuffer(2, n, hz), drops = c.createBuffer(2, n, hz);
  let seed = 88373;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let ear = 0; ear < 2; ear++) {
    const noise = wash.getChannelData(ear), taps = drops.getChannelData(ear);
    for (let i = 0; i < n; i++) noise[i] = random() * 2 - 1;
    // A little body resonance under a much shorter spray of high frequencies.
    for (let j = 0; j < 215; j++) {
      const at = Math.floor(random() * n), size = random(), peak = .07 + .47 * size ** 4;
      const step = Math.PI * 2 * (2450 - 1800 * size + 380 * random()) / hz;
      const fall = Math.exp(-1 / (hz * (.001 + .006 * size)));
      for (let i = 0, a = 1; a > .004; i++, a *= fall) {
        const spray = (random() - .5) * a * a;
        taps[(at + i) % n] += peak * a * (spray + .48 * Math.sin(i * step * (1 + .07 * a)));
      }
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
    set(this.drops.level.gain, rain * (cabin ? .28 : inside ? .9 + .6 * drift : .62));
    set(this.drops.filter.frequency, cabin ? 1050 : inside ? 2300 : 4950);
    set(this.drops.source.playbackRate, .43 + .67 * rain + .24 * drift - .08 * gust);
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
