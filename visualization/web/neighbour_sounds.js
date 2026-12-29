// The other aircraft heard in a flight room, each by the sound model and engine of the viewer's own: rotors, blades,
// wheels, nacelles and carrier, at their distance and side. Only the nearest few sound, into the bus of the engine
// they join, so one limiter stands behind them all.
import {acousticProfile, soundFrame, soundMemory} from './drone_sound_model.js';

const MOST = 3, RANGE_M = 1500, FADE_S = .5;
// The wall of the viewer's own cabin (drone_sound_model.js propagation).
const CABIN_SHARE = .5, CABIN_LOWPASS_HZ = 1400;
const finite = Number.isFinite;

// The pilots of a 동시 접속 비행 (peer_aircraft.js) as this wants them.
export function pilotSounds(aircraft) {
  const list = [];
  for (const peer of aircraft?.peers?.values() ?? []) if (peer.pose) list.push({id: peer.id, model: peer.model, pose: peer.pose});
  return list;
}

export class NeighbourSounds {
  // `make` builds an engine that plays into `destination` alone (DroneSoundEngine, `alone`).
  constructor(make) {
    this.make = make;
    this.voices = new Map();
  }

  // `others`: {id, model, pose} of each; `listener` the ears of the viewer's own frame (soundFrame); `level` 0 to 1.
  update(others, listener, {level = 1, wind, family = 'multirotor', site = null, seconds = 0, when = 0} = {}) {
    if (!listener) return;
    const far = pose => Math.hypot(pose.north_m - listener.north_m, pose.east_m - listener.east_m, (pose.altitude_m ?? 0) - listener.up_m);
    const heard = level > 0 ? others.map(other => ({...other, distance: far(other.pose) * (this.voices.has(other.id) ? .85 : 1)}))
      .filter(other => other.distance <= RANGE_M).sort((a, b) => a.distance - b.distance).slice(0, MOST) : [];
    const kept = new Set(heard.map(other => other.id));
    for (const [id, voice] of this.voices) if (!kept.has(id)) this.release(id, voice, when);
    for (const other of heard) {
      const {pose, model, id} = other;
      let voice = this.voices.get(id);
      if (voice && voice.model !== model) {voice.engine.close(); this.voices.delete(id); voice = null;}
      if (!voice) {
        const profile = acousticProfile(model, model.aam_practice ? 'multirotor' : family), engine = this.make();
        if (!engine) return;
        engine.setAircraft(profile);
        voice = {model, profile, engine, memory: soundMemory(profile), speed: [0, 0, 0], at: null, last: null};
        this.voices.set(id, voice);
      }
      voice.leaving = null;
      // A pose says where, not how fast: its speed is what it moved since the last.
      const gap = voice.at === null ? 0 : seconds - voice.at, here = [pose.north_m, pose.east_m, pose.altitude_m ?? 0];
      if (gap > 0 && gap < .5) voice.speed = voice.speed.map((speed, i) => speed + ((here[i] - voice.last[i]) / gap - speed) * Math.min(1, gap / .2));
      voice.at = seconds; voice.last = here;
      const tilt = (pose.tilt ?? []).filter(finite), [north_mps, east_mps, climb_mps] = voice.speed;
      const frame = soundFrame({profile: voice.profile, model, site, view: 'chase', chaseEye: {...listener, onboard: false}, wind, memory: voice.memory, seconds,
        state: {rotors_rpm: pose.rpm ?? [], ...(tilt.length ? {front_tilt_deg: 90 - tilt.reduce((sum, angle) => sum + angle, 0) / tilt.length} : {}),
          north_m: pose.north_m, east_m: pose.east_m, altitude_m: pose.altitude_m ?? 0, north_mps, east_mps, climb_mps, grounded: pose.grounded,
          flight_regime: tilt.some(angle => angle > 1) || Math.hypot(north_mps, east_mps) > 12 ? 'transition' : 'hover', time_s: seconds,
          ...(pose.stage ? {ground_service: {stage: pose.stage, carrier: pose.carrier ?? undefined}} : {})}});
      if (listener.cabin) frame.path = {...frame.path, gain: frame.path.gain * CABIN_SHARE, lowpass_hz: Math.min(frame.path.lowpass_hz, CABIN_LOWPASS_HZ)};
      voice.engine.update(frame, {enabled: true, master: 1, aircraft: level, ambient: 0}, when);
    }
  }

  // Out of the few: faded, then let go.
  release(id, voice, when) {
    voice.leaving ??= when;
    voice.engine.master.gain.setTargetAtTime(0, when, FADE_S / 4);
    if (when - voice.leaving < FADE_S) return;
    voice.engine.close();
    this.voices.delete(id);
  }

  close() {
    for (const {engine} of this.voices.values()) {try {engine.close();} catch {/* already gone */}}
    this.voices.clear();
  }
}
