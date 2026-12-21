// Instrument scales and artwork used by both the UAM glass cockpit and the VDT panel texture.
// The three refitted cabins carry the earlier KP2 panel. Their NAV glass has
// already been moved into airframe coordinates, including the lateral squeeze.
// Keep the catalogue immutable. The old lower glass is taller than KP2A's.
// One fitted record per source record: a cockpit that compares its profile with the asset's on every frame
// (cockpit_view.js update) must be handed the same object each time, or a transplanted cockpit is left the
// moment it is entered.
const fitted = new WeakMap();
export function fittedCockpit(profile) {
  if (profile && typeof profile === 'object') {
    if (!fitted.has(profile)) fitted.set(profile, fitCockpit(profile));
    return fitted.get(profile);
  }
  return fitCockpit(profile);
}
function fitCockpit(profile) {
  const module = profile?.cockpit_module, scale = module?.transplant?.scale;
  if (!module?.version?.startsWith('kp2a_') || !scale || module.standby_display && module.lower_display) return profile;
  const nav = profile.screens?.find(s => s.id === 'nav');
  if (!nav || !Array.isArray(scale) || scale.length !== 3 || !scale.every(n => Number.isFinite(n) && n > 0)) return profile;
  const glass = (id, a, b, depth, width, height) => ({
    id, right:nav.right, up:nav.up, center:panelPoint(nav.center,scale,a,b,depth),
    width:width*scale[2], height:height*scale[1], overlay_offset:.00018*scale[0],
  });
  // The donor's gauge glass sits 0.0011 units above the mounting plane.
  // Its depth scales with the kit too, notably on the enlarged AirTaxi.
  const screens=profile.screens.map(s=>({...s,overlay_offset:s.overlay_offset??.0018*scale[0]}));
  return {...profile,screens,cockpit_module:{...module, panel_origin:nav.center,
    lower_display:module.lower_display ?? glass('console',-.1382,.0925,.0007,.396,.112),
    standby_display:module.standby_display ?? glass('standby',-.122,-.255,.0021,.062,.058)}};
}

const panelSin = Math.sin(Math.PI/15), panelCos = Math.cos(Math.PI/15);
export function panelPoint(origin, scale, a, b, depth) {
  return [origin[0]+(a*panelSin-depth*panelCos)*scale[0],
    origin[1]+(a*panelCos+depth*panelSin)*scale[1],origin[2]+b*scale[2]];
}
const finite = Number.isFinite;
const rad = Math.PI / 180;
export const BANK_MARKS = [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60];
export const compassLabel = a => ({0:'N',90:'E',180:'S',270:'W'})[a] ?? String(a/10);
export const OWN_AIRCRAFT_POINTS = [[100,91],[102.6,99],[109,104],[109,106],[102.4,104.5],[101.8,110],
  [104.5,112],[104.5,113.5],[100,112.5],[95.5,113.5],[95.5,112],[98.2,110],[97.6,104.5],[91,106],[91,104],[97.4,99]];
export const OWN_AIRCRAFT = 'M' + OWN_AIRCRAFT_POINTS.map(p=>p.join(' ')).join(' L') + ' Z';
export const HORIZON_COLORS = {sky:['#0a3a80','#5eb1f0'], earth:['#b98a45','#4a3011']};
export const angleDelta = (a, b) => ((a - b + 540) % 360) - 180;
export const FLIGHT_PATH_MIN_MPS = 8;
export const batteryLevel = pct => !finite(pct) ? 'none' : pct < 20 ? 'critical' : pct < 35 ? 'low' : 'ok';

// Two sets of units. Aviation is how a pilot reads a display (knots, feet, feet per minute);
// SI is how the rest of this dashboard reads. Each tape lays a label every `labelPx` pixels, so the
// two sets look alike and only the numbers differ.
export const UNIT_SETS = {
  aviation: {id: 'aviation', speed: {label: 'KT', per_mps: 1.943844, labelStep: 10, tickStep: 5, px: 3.2, digits: 0},
    altitude: {label: 'FT', per_m: 3.280840, labelStep: 100, tickStep: 20, px: 0.4, digits: 0},
    vertical: {label: 'FPM', per_mps: 196.850394, full: 2000, labelStep: 1000, tickStep: 500, digits: 0, round: 10}},
  si: {id: 'si', speed: {label: 'M/S', per_mps: 1, labelStep: 5, tickStep: 1, px: 6.4, digits: 1},
    altitude: {label: 'M', per_m: 1, labelStep: 50, tickStep: 10, px: 0.8, digits: 0},
    vertical: {label: 'M/S', per_mps: 1, full: 10, labelStep: 5, tickStep: 2.5, digits: 1, round: 0.1}}
};
export const unitSet = id => UNIT_SETS[id] ?? UNIT_SETS.aviation;

// The marks a moving tape shows around `value`: every tick between the two ends, each with the
// pixel offset from the tape's centre (positive is downwards), and whether it carries a label.
export function tapeMarks(value, {tickStep, labelStep, px, half}) {
  if (!finite(value) || !(tickStep > 0) || !(px > 0)) return [];
  const span = half / px, first = Math.ceil((value - span) / tickStep), last = Math.floor((value + span) / tickStep);
  const marks = [];
  for (let i = first; i <= last; i++) {
    const n = Math.round(i * tickStep * 1e6) / 1e6;
    marks.push({n, offset: (value - n) * px, label: Math.abs(n / labelStep - Math.round(n / labelStep)) < 1e-6});
  }
  return marks;
}

// Where the vertical-speed pointer stands, as a fraction of the scale (-1 to 1, clamped), or null.
export function vsiFraction(vertical, full) {
  return finite(vertical) && full > 0 ? Math.max(-1, Math.min(1, vertical / full)) : null;
}

export function formatSpeed(mps, units) {
  if (!finite(mps)) return '—';
  const set = unitSet(units).speed;
  return (mps * set.per_mps).toFixed(set.digits);
}
export function formatAltitude(m, units) {
  if (!finite(m)) return '—';
  const set = unitSet(units).altitude;
  return String(Math.round(m * set.per_m));
}
// Vertical speed is shown to the nearest ten feet per minute (or tenth of a metre per second), signed.
export function formatVertical(mps, units) {
  if (!finite(mps)) return '—';
  const set = unitSet(units).vertical, value = mps * set.per_mps, step = set.round;
  const rounded = Math.round(value / step) * step;
  const text = Math.abs(rounded).toFixed(set.digits);
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${text}`;
}

// The aircraft's velocity in the local frame (east, north, up), from the earth-fixed vector the
// state carries; with it, the ground track and the flight path angle. Null when anything is missing.
export function localVelocity(ecef, latitudeDeg, longitudeDeg) {
  if (!Array.isArray(ecef) || ecef.length !== 3 || !ecef.every(finite) || !finite(latitudeDeg) || !finite(longitudeDeg)) return null;
  const lat = latitudeDeg * rad, lon = longitudeDeg * rad, [x, y, z] = ecef;
  const east = -Math.sin(lon) * x + Math.cos(lon) * y;
  const north = -Math.sin(lat) * Math.cos(lon) * x - Math.sin(lat) * Math.sin(lon) * y + Math.cos(lat) * z;
  const up = Math.cos(lat) * Math.cos(lon) * x + Math.cos(lat) * Math.sin(lon) * y + Math.sin(lat) * z;
  const ground = Math.hypot(east, north);
  return {east, north, up, ground, track: ground > 1 ? (Math.atan2(east, north) / rad + 360) % 360 : null,
    // A flight path angle means little while hovering or in a near-vertical climb, so below this
    // ground speed (about 15 knots) there is none to show.
    flightPath: ground >= FLIGHT_PATH_MIN_MPS ? Math.atan2(up, ground) / rad : null};
}

// Which way the plan wants the aircraft to turn and how far off the line it is, as the pieces of a
// course deviation bar: the course relative to the heading, and the bar's offset as a fraction of
// full scale (positive is to the right of the course).
export function courseDeviation(cue, heading, fullScaleM) {
  if (!cue || !finite(heading) || !finite(cue.course) || !finite(cue.crossTrackM) || !(fullScaleM > 0)) return null;
  // `crossTrackM` is positive when the aircraft is to the right of the course line (the display
  // reads it as "XTK 36 m R"), so the line, and the bar that stands for it, is to the aircraft's left.
  return {course: angleDelta(cue.course, heading), offset: Math.max(-1, Math.min(1, -cue.crossTrackM / fullScaleM))};
}
