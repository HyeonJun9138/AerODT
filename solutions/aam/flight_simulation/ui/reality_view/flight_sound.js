// AI Labs: what the test flight sounds like (2026-12-09 sound plan, G15). The scenes here had
// pictures and no sound. The drone over the field and between the campus buildings is the drone
// studio's own aircraft and is heard through the same engine (/visualization/drone_sound.js), from
// where the scene's camera is. Each scene has the recording of its own place under it.
//
// Nothing is made on loading: the audio device is opened by the first press in the studio, and the
// levels and the on and off are the page's one set (shell/sound/sound_settings.js).
import {DroneSound} from '/visualization/drone_sound.js';
import {droneLevels, soundSettingsOf} from '../../../../../platform/web/shell/sound/sound_settings.js';

const DEG = 180 / Math.PI;

// Where a three.js camera stands in the flight's own frame (north, east, up from the launch point):
// the picture's eye is the ear. three.js has x east, y up and z south, and the scenes lift the whole
// flight by their ground's height, so the place is taken from the aircraft's drawn position, not the origin.
export function cameraEar(camera, craft, state) {
  const eye = camera?.position, body = craft?.position;
  if (!eye || !body || !state || ![eye.x, eye.y, eye.z, body.x, body.y, body.z].every(Number.isFinite)) return null;
  const turn = camera.matrixWorld?.elements;
  // The way it looks is its own -Z axis: east is x, north is -z.
  const facing = turn && Number.isFinite(turn[8]) && Number.isFinite(turn[10]) && (turn[8] || turn[10]) ? Math.atan2(-turn[8], turn[10]) * DEG : state.heading_deg ?? 0;
  return {north_m: state.north_m - (eye.z - body.z), east_m: state.east_m + (eye.x - body.x), up_m: (state.altitude_m ?? 0) + (eye.y - body.y),
    facing_deg: (facing % 360 + 360) % 360, onboard: false};
}

// Which recording lies under which scene: the field by the river, the campus, the drawn city block.
export function scenePlace({environment = 'field', course = null} = {}) {
  if (environment === 'field') return 'field';
  return course ? 'campus' : 'street';
}

// The sky each scene is drawn under, in the words the sound model knows (scene_look.js names).
export function sceneLook(environment) {
  return {time: environment === 'dusk' ? 'sunset' : 'afternoon', weather: environment === 'overcast' ? 'cloudy' : 'fair'};
}

export class RealityFlightSound {
  constructor({window, document = window?.document, Sound = DroneSound} = {}) {
    this.window = window;
    this.sound = new Sound({window});
    let kept = null;
    try {kept = window?.localStorage ?? null;} catch {kept = null;}
    this.set = soundSettingsOf(document, kept);
    this.sound.apply(droneLevels(this.set.value));
    this.stopWatching = this.set.watch(() => this.sound.apply(droneLevels(this.set.value)));
    this.place = 'field';
    this.look = sceneLook('field');
  }

  // The scene changed: which aircraft, where, under what sky.
  setScene({model, environment = 'field', course = null}) {
    this.place = scenePlace({environment, course});
    this.look = sceneLook(environment);
    if (model) this.sound.setModel(model, 'multirotor');
    this.sound.resetFlight();
  }

  // From a press or a key in the studio: the only place the audio device is opened.
  arm() {return this.sound.arm();}
  resetFlight() {this.sound.resetFlight();}
  setHidden(hidden) {this.sound.setHidden(hidden);}

  // One moment: the aircraft as drawn, and where the camera that draws it stands.
  update(state, {ear = null, site = null, wind = null, milliseconds}) {
    if (!state) return false;
    return this.sound.update(state, {view: 'chase', site, chaseEye: ear ?? undefined, wind, look: this.look, milliseconds, place: this.place});
  }

  // Leaving the studio lets go of the audio device; coming back, the next press opens it again.
  close() {this.sound.close();}

  destroy() {
    this.stopWatching?.();
    this.close();
  }
}
