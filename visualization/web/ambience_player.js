// Plays the recorded beds, birds and small sounds of a place (./sound, listed in sound_manifest.json)
// into a node the host gives it. The host owns the AudioContext and the volume; this owns the files:
// read the first time a layer is wanted, never on load, and let go with close().
//
// A bed is a file played round and round with its end laid two seconds over its next beginning,
// started somewhere of its own so no two visits begin alike. What should be heard is asked for with
// update(mix): the shares come from ambience_mix.js and are followed slowly, so a fast zoom never
// makes the place jump.

import {WeatherAudio} from './weather_audio.js';

const FOLLOW_S = 1.5;
const IDLE_STOP_S = 6;
// Birds that a near rotor has sent off stay away this long after it has gone.
const BIRDS_AWAY_S = 8;
// A layer asked for at less than this is not worth reading a file for (a sliver of river at the
// edge of the view): it is taken as silence.
const LEAST_SHARE = .03;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const db = value => 10 ** (value / 20);

export class AmbiencePlayer {
  constructor(context, destination, {manifestUrl = '/visualization/sound_manifest.json', fetch = globalThis.fetch?.bind(globalThis),
    random = Math.random} = {}) {
    Object.assign(this, {context, destination, manifestUrl, fetch, random});
    this.output = context.createGain();
    this.output.gain.value = 1;
    this.output.connect(destination);
    this.buffers = new Map();
    this.beds = new Map();
    this.manifest = null;
    this.closed = false;
    this.lastBird = null;
    this.birdsQuietUntil = -Infinity;
    this.lastUpdate = null;
  }

  async list() {
    if (!this.manifest) {
      this.manifest = Promise.resolve().then(() => this.fetch(this.manifestUrl)).then(response => {
        if (!response.ok) throw new Error('sound manifest ' + response.status);
        return response.json();
      }).catch(() => ({files: {}}));
    }
    return this.manifest;
  }

  // The decoded file, or null while it is being read (or cannot be). Asking starts the reading.
  buffer(id) {
    const held = this.buffers.get(id);
    if (held !== undefined) return held instanceof Promise ? null : held;
    const reading = this.list().then(async manifest => {
      const file = manifest.files?.[id];
      if (!file || this.closed) return null;
      const response = await this.fetch(new URL(file.url, new URL(this.manifestUrl, globalThis.location?.href ?? 'http://localhost/')).href);
      if (!response.ok) throw new Error(id + ' ' + response.status);
      const audio = await this.context.decodeAudioData(await response.arrayBuffer());
      return {audio, file};
    }).catch(() => null).then(loaded => {
      // A file that could not be read stays silent rather than being asked for every frame.
      this.buffers.set(id, loaded);
      return loaded;
    });
    this.buffers.set(id, reading);
    return null;
  }

  // One turn of a bed: starts at `at`, `offset` seconds into the file, fades in, and arranges its
  // own successor to begin two seconds before it ends.
  turn(bed, loaded, at, offset, first = false) {
    if (this.closed || bed.stopped) return;
    const c = this.context, cross = Math.min(loaded.file.crossfadeSeconds ?? 2, loaded.audio.duration / 4);
    const source = c.createBufferSource(), fade = c.createGain();
    source.buffer = loaded.audio;
    const length = loaded.audio.duration - offset, end = at + length;
    const rise = first ? .4 : cross;
    fade.gain.setValueAtTime(0, at);
    fade.gain.linearRampToValueAtTime(1, at + rise);
    fade.gain.setValueAtTime(1, Math.max(at + rise, end - cross));
    fade.gain.linearRampToValueAtTime(0, end);
    source.connect(fade);
    fade.connect(bed.gain);
    source.start(at, offset);
    source.stop(end + .05);
    bed.sources.add(source);
    // The next turn is arranged now, on the audio clock, so nothing waits on a timer.
    bed.next = {at: end - cross};
    source.onended = () => {
      bed.sources.delete(source);
      source.disconnect();
      fade.disconnect();
    };
    bed.due = end - cross;
    bed.loaded = loaded;
  }

  bed(id) {
    let bed = this.beds.get(id);
    if (!bed) {
      const gain = this.context.createGain();
      gain.gain.value = 0;
      gain.connect(this.output);
      bed = {id, gain, sources: new Set(), share: 0, due: null, loaded: null, stopped: true, silentSince: null};
      this.beds.set(id, bed);
    }
    return bed;
  }

  // `mix` from sceneAmbience(): {beds: {id: share}, birdsPerMinute, birdsScared, nearShare}.
  update(mix, when = this.context.currentTime) {
    if (this.closed) return;
    const elapsed = this.lastUpdate === null ? 0 : Math.max(0, when - this.lastUpdate);
    this.lastUpdate = when;
    if (mix?.fall && !this.weather) this.weather = new WeatherAudio(this.context, this.output);
    this.weather?.update(mix?.fall, when);
    // Follow an actual cable transition. Arriving at an already occupied stand,
    // changing aircraft or seeking over a visit must never fire a latch sound.
    const last = this.connector;
    const plug = this.connector = mix?.connector ?? null;
    if (plug && plug.distance < 45) {
      this.prepare('FOL_charger');
      if (last && last.id === plug.id && last.plugged !== plug.plugged && elapsed > 0 && elapsed < .6) {
        this.play('FOL_charger', {when, pan: plug.pan, gainDb: (plug.inside ? -4 : 1) - 20 * Math.log10(Math.max(1, plug.distance / 4)),
          lowpassHz: plug.inside ? 1400 : null, offset: plug.plugged ? 0 : .07});
      }
    }
    const wanted = mix?.beds ?? {};
    for (const id of new Set([...Object.keys(wanted), ...this.beds.keys()])) {
      const asked = clamp(Number.isFinite(wanted[id]) ? wanted[id] : 0, 0, 2), share = asked < LEAST_SHARE ? 0 : asked;
      if (share <= 0 && !this.beds.has(id)) continue;
      const bed = this.bed(id);
      if (share > 0) {
        const loaded = this.buffer(id);
        if (!loaded) continue;                    // still being read: heard as soon as it is there
        if (bed.stopped) {
          bed.stopped = false;
          this.turn(bed, loaded, when + .02, loaded.file.randomStart === false ? 0 : this.random() * Math.max(0, loaded.audio.duration - 6), true);
        } else if (bed.due !== null && when >= bed.due - .25) {
          // Lay the next turn over the end of this one.
          this.turn(bed, loaded, Math.max(when + .01, bed.due), 0);
        }
        bed.silentSince = null;
      } else if (!bed.stopped) {
        bed.silentSince ??= when;
        if (bed.due !== null && when >= bed.due - .25 && bed.loaded) this.turn(bed, bed.loaded, Math.max(when + .01, bed.due), 0);
        // A layer that has been silent for a while stops turning; it starts again when wanted.
        if (when - bed.silentSince > IDLE_STOP_S) this.stopBed(bed);
      }
      if (bed.share !== share) {
        bed.share = share;
        bed.gain.gain.setTargetAtTime(share, when, FOLLOW_S / 3);
      }
    }
    this.birds(mix, when, elapsed);
  }

  stopBed(bed) {
    bed.stopped = true;
    bed.due = null;
    for (const source of bed.sources) {try {source.stop();} catch {/* not started */}}
  }

  // Birds call now and then. How often is asked of them; which, from where and how near is theirs.
  birds(mix, when, elapsed) {
    if (mix?.birdsScared) this.birdsQuietUntil = when + BIRDS_AWAY_S;
    const rate = mix?.birdsPerMinute ?? 0;
    if (!(rate > 0) || !(elapsed > 0) || when < this.birdsQuietUntil) return;
    if (this.random() >= rate * Math.min(elapsed, .5) / 60) return;
    const files = this.manifest && this.birdIds;
    if (!files) {
      // The first call only finds out which birds there are.
      void this.list().then(manifest => {this.birdIds = Object.keys(manifest.files ?? {}).filter(id => id.startsWith('BRD_'));});
      return;
    }
    const choices = files.filter(id => id !== this.lastBird);
    const id = choices[Math.floor(this.random() * choices.length)];
    if (!id) return;
    const loaded = this.buffer(id);
    if (!loaded) return;
    this.lastBird = id;
    const file = loaded.file, c = this.context;
    // Files made as a near bird may be heard near; those made far away are always far.
    const madeNear = (file.targetLevel ?? -26) > -30;
    const near = madeNear && this.random() < (mix.nearShare ?? .2);
    const source = c.createBufferSource(), level = c.createGain(), pan = c.createStereoPanner();
    source.buffer = loaded.audio;
    source.playbackRate.value = 1 + (this.random() * 2 - 1) * .04;
    level.gain.value = near || !madeNear ? 1 : db((file.farPeakDbfs ?? -34) - (file.nearPeakDbfs ?? -26));
    // To one side or the other, never the middle.
    pan.pan.value = (this.random() < .5 ? -1 : 1) * (.2 + .6 * this.random());
    let tail = source;
    if (!near) {
      const [low, high] = file.farLowpassHz ?? [3000, 5000];
      const air = c.createBiquadFilter();
      air.type = 'lowpass'; air.frequency.value = low + (high - low) * this.random(); air.Q.value = .5;
      source.connect(air);
      tail = air;
    }
    tail.connect(level);
    level.connect(pan);
    pan.connect(this.output);
    source.onended = () => {source.disconnect(); if (tail !== source) tail.disconnect(); level.disconnect(); pan.disconnect();};
    source.start(when + .02);
  }

  // A small sound of the place, once: a door, a step, a connector. False while its file is being read.
  play(id, {gainDb = 0, pan = 0, offset = 0, duration = null, when = this.context.currentTime, lowpassHz = null} = {}) {
    if (this.closed) return false;
    const loaded = this.buffer(id);
    if (!loaded) return false;
    const c = this.context, source = c.createBufferSource(), level = c.createGain(), side = c.createStereoPanner();
    source.buffer = loaded.audio;
    level.gain.value = db(clamp(gainDb, -60, 12));
    side.pan.value = clamp(pan, -1, 1);
    let tail = source;
    if (Number.isFinite(lowpassHz)) {
      const wall = c.createBiquadFilter();
      wall.type = 'lowpass'; wall.frequency.value = lowpassHz; wall.Q.value = .5;
      source.connect(wall);
      tail = wall;
    }
    tail.connect(level);
    level.connect(side);
    side.connect(this.output);
    source.onended = () => {source.disconnect(); if (tail !== source) tail.disconnect(); level.disconnect(); side.disconnect();};
    if (Number.isFinite(duration)) source.start(when, offset, duration); else source.start(when, offset);
    return true;
  }

  // Ask for files ahead of the moment they are wanted (a door about to open).
  prepare(...ids) {for (const id of ids) this.buffer(id);}

  // Delayed thunder belongs to this visit. A hidden or muted view cannot
  // carry an earlier storm forward to the next time the listener returns.
  quietWeather() {this.weather?.silence();}

  close() {
    this.closed = true;
    this.weather?.close();
    for (const bed of this.beds.values()) {
      this.stopBed(bed);
      bed.gain.disconnect();
    }
    this.beds.clear();
    this.buffers.clear();
    try {this.output.disconnect();} catch {/* already gone */}
  }
}
