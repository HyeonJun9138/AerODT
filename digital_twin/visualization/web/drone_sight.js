// What a person standing at the pilot's place sees of a small drone with the naked eye: how
// far and how high it is, how big it looks, how much of its contrast the haze leaves against the
// sky or the ground behind it, whether the sun is behind it, and from that whether it is seen as
// a shape, as a dot, only just, or not at all.
//
// The rule is the textbook one for small targets (Ricco's law): below about ten minutes of arc
// the eye sums light over the target, so what decides detection is contrast times area. The
// index here is |apparent contrast| x (angular size in arcmin)^2; about 1 is the threshold of an
// eye that knows where to look, and searching needs several times that. A display estimate for
// keeping the drone in visual line of sight, not a measurement of anyone's eyesight.
import {hazeAmount} from './scene_look.js';

export const ARCMIN_PER_RADIAN = 180 / Math.PI * 60;
// Inherent contrast of a dark grey airframe: against bright sky, and against the ground or the
// far bank, which is itself dark. Lights and sun glints are left out.
export const INHERENT_CONTRAST = {sky: .85, ground: .32};
// Sky near the horizon is about this many times brighter than the ground under it: the veil of
// lit haze in front of a target seen against the ground washes it out faster than one against sky.
export const SKY_TO_GROUND = 3;
// Index thresholds and the size at which the eye starts to see which way the drone faces.
export const SIGHT_LEVELS = Object.freeze({
  clear: {index: 40, label: '형태까지 보임', label_en: 'Shape visible'},
  dot: {index: 6, label: '점으로 보임', label_en: 'Seen as a dot'},
  faint: {index: 1.2, label: '겨우 보임', label_en: 'Barely visible'},
  lost: {index: 0, label: '육안으로 찾기 어려움', label_en: 'Lost to the eye'},
});
export const ORIENTATION_ARCMIN = 18;
// A shape (arms, body) needs about ten resolvable elements across it.
export const SHAPE_ARCMIN = 10;
// The sun this close to the line of sight hides what is in front of it.
export const GLARE_DEG = [12, 25];

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const degrees = radians => radians * 180 / Math.PI;
const radians = deg => deg * Math.PI / 180;

export function angularSize(size, distance) {
  if (!(size > 0) || !(distance > 0)) return Infinity;
  return 2 * Math.atan(size / (2 * distance)) * ARCMIN_PER_RADIAN;
}

// Angle between the line of sight (north, east, up) and the sun given as bearing and elevation.
export function sunAngle(line, sun) {
  if (!sun || !Number.isFinite(sun.azimuth) || !Number.isFinite(sun.elevation)) return 180;
  const a = radians(sun.azimuth), e = radians(sun.elevation);
  const s = [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
  const length = Math.hypot(...line);
  if (!(length > 0)) return 180;
  const dot = (line[0] * s[0] + line[1] * s[1] + line[2] * s[2]) / length;
  return degrees(Math.acos(clamp(dot, -1, 1)));
}

// The apparent contrast left after the haze between eye and target: against the sky the haze
// only dims the target (Koschmieder); against the ground the lit haze in front also lifts the
// dark background toward the sky's brightness.
export function apparentContrast(inherent, transmission, background) {
  const t = clamp(transmission, 0, 1);
  if (background === 'sky') return inherent * t;
  return inherent * t / (t + (1 - t) * SKY_TO_GROUND);
}

export function sightLevel(index, arcmin = Infinity) {
  if (index >= SIGHT_LEVELS.clear.index && arcmin >= SHAPE_ARCMIN) return 'clear';
  for (const id of ['dot', 'faint']) if (index >= SIGHT_LEVELS[id].index) return id;
  return 'lost';
}

// eye: {north_m, east_m, height_m} above the field; drone: {north_m, east_m, altitude_m};
// sizeM: the airframe's largest span; parameters: lookParameters() of the shown sky;
// background: 'sky' or 'ground' when the scene has looked past the drone, else the drone is
// taken to stand against the sky once it is higher than `skylineDeg` (the far bank, hills and
// buildings seen from the eye); blocked: the line of sight runs through ground or a building.
export function sightAnalysis({eye, drone, sizeM, parameters = null, skylineDeg = 1.5, background: seen = null,
  blocked = false, groundHeightM = 0}) {
  const dn = drone.north_m - eye.north_m, de = drone.east_m - eye.east_m;
  const dz = drone.altitude_m - eye.height_m;
  const ground = Math.hypot(dn, de);
  const range = Math.max(.01, Math.hypot(ground, dz));
  const elevation = degrees(Math.atan2(dz, ground));
  const bearing = (degrees(Math.atan2(de, dn)) + 360) % 360;
  const arcmin = angularSize(sizeM, range);
  const background = seen === 'sky' || seen === 'ground' ? seen : elevation > skylineDeg ? 'sky' : 'ground';
  const haze = parameters?.haze;
  const hazed = haze ? hazeAmount({distance: range, eyeHeight: groundHeightM + eye.height_m,
    targetHeight: groundHeightM + drone.altitude_m, extinction: haze.extinction, scaleHeight: haze.scaleHeight}) : 0;
  const transmission = 1 - hazed;
  let contrast = apparentContrast(INHERENT_CONTRAST[background], transmission, background);
  const daylight = parameters?.tones?.daylight ?? 1;
  const night = daylight < .25;
  contrast *= .15 + .85 * clamp(daylight, 0, 1);
  const sun = parameters?.sun;
  const angle = sunAngle([dn, de, dz], sun);
  const sunUp = (sun?.elevation ?? 45) > -2;
  const glare = sunUp && angle < GLARE_DEG[0] ? 'strong' : sunUp && angle < GLARE_DEG[1] ? 'some' : null;
  const glareFactor = glare === 'strong' ? .12 : glare === 'some' ? .5 : 1;
  const index = blocked ? 0 : Math.abs(contrast) * arcmin * arcmin * glareFactor;
  const level = sightLevel(index, arcmin);
  const reasons = [];
  if (blocked) reasons.push('blocked');
  if (glare) reasons.push('glare');
  if (night) reasons.push('night');
  if (hazed > .25) reasons.push('haze');
  if (background === 'ground') reasons.push('ground');
  if (arcmin < 3) reasons.push('small');
  return {
    range_m: range, ground_m: ground, height_m: dz, elevation_deg: elevation, bearing_deg: bearing,
    arcmin, background, haze: hazed, contrast, sun_angle_deg: angle, glare, index, level,
    orientation: !blocked && arcmin >= ORIENTATION_ARCMIN && Math.abs(contrast) >= .2 && glareFactor === 1,
    vlos: !blocked && (level === 'clear' || level === 'dot'),
    night, reasons,
  };
}

// How far out this airframe stays a dot against open sky under this sky: the range at which the
// index falls to the dot threshold, found by halving (the index falls monotonically with range).
export function dotReach({sizeM, parameters = null, height = 30, groundHeightM = 0}) {
  let low = 1, high = 20000;
  const at = range => sightAnalysis({eye: {north_m: 0, east_m: 0, height_m: 1.6},
    drone: {north_m: range, east_m: 0, altitude_m: height}, sizeM, parameters, skylineDeg: -90, groundHeightM}).index;
  if (at(high) >= SIGHT_LEVELS.dot.index) return high;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (at(mid) >= SIGHT_LEVELS.dot.index) low = mid; else high = mid;
  }
  return low;
}

export const REASONS = Object.freeze({
  blocked: ['지형이나 건물에 가려짐', 'Hidden behind ground or buildings'],
  glare: ['태양 방향(역광)', 'Into the sun'],
  night: ['야간 (항행등만 보임)', 'Night (only the lights show)'],
  haze: ['연무로 대비 감소', 'Haze takes the contrast'],
  ground: ['배경이 지면이나 건너편', 'Seen against the ground'],
  small: ['겉보기 크기가 작음', 'Very small to the eye'],
});
