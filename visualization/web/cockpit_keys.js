// The working switches of the shared instrument panel, one list for every cockpit that
// draws this panel (the drone flight room and the AAM map cockpit). A cockpit shows a
// switch only when it has something to do for it, so the same key does the same thing
// wherever the aircraft is flown.
//
// `a` is metres up the panel face and `b` metres to the right, both from the NAV display
// centre in units of 1.360197 m, as in cockpit_layout.py. No key enlarges a display or opens a window
// outside the panel (2026-12-17): the framing of the view belongs to the view controls.
const key = (id, a, b, width, height, ko, en, dial = false) => Object.freeze({id, a, b, width, height, ko, en, dial});
export const PANEL_KEYS = Object.freeze([
  key('ap', .0978, -.172, .030, .018, '자동 조종', 'Autopilot'),
  key('hover', .0978, -.134, .030, .018, '위치 유지', 'Position hold'),
  key('alt', .0978, -.096, .030, .018, '고도 유지', 'Altitude hold'),
  key('hdg', .0978, .172, .030, .018, '지도 방위 전환', 'Map orientation'),
  key('dim', -.045, -.3375, .031, .033, '화면 밝기', 'Display brightness', true),
  key('panel', -.045, .3375, .031, .033, '계기 조명', 'Panel lighting', true),
  key('units', -.0835, -.2535, .026, .012, '계기 단위 전환', 'Instrument units'),
  key('cam', -.0835, .1295, .026, .012, '외부 카메라 켜기 또는 끄기', 'External camera on or off'),
  key('epu', -.0835, .1605, .026, .012, '추진 계기', 'Propulsion'),
  key('batt', -.0835, .1915, .026, .012, '배터리 계기', 'Battery'),
  key('tilt', -.0835, .2225, .026, .012, '틸트 계기', 'Tilt'),
  key('test', -.176, -.262, .026, .026, '누르는 동안 경고등 시험', 'Lamp test while held'),
]);

// The four windows over the selector knobs, in the same units: the value a hold or the autopilot is flying to.
export const SELECTOR_WINDOWS = Object.freeze([['altitude', -.0507], ['vertical', .0062], ['speed', .0632], ['heading', .1202]]
  .map(([id, b]) => Object.freeze({id, a: .1067, b, width: .0276, height: .0078})));

// The two master lamps left of the primary display, one under the other, in the same units.
export const MASTER_LAMPS = Object.freeze([['warning', .045], ['caution', .004]]
  .map(([id, a]) => Object.freeze({id, a, b: -.3375, width: .0353, height: .025})));

// A panel built before 2026-12-29 has these switches elsewhere and no selector windows.
const EARLIER = Object.freeze({ap: [.0885, -.262], hover: [.0885, -.226], alt: [.0885, -.190], hdg: [.0885, .032], test: [-.186, -.255]});
const shared = version => Number(/_(\d{8})$/.exec(version ?? '')?.[1]) >= 20261229;
export const panelKeys = version => shared(version) ? PANEL_KEYS :
  PANEL_KEYS.map(item => EARLIER[item.id] ? {...item, a: EARLIER[item.id][0], b: EARLIER[item.id][1]} : item);
export const selectorWindows = version => shared(version) ? SELECTOR_WINDOWS : [];
export const masterLamps = version => shared(version) ? MASTER_LAMPS : [];

// What a tap on a display's own glass does: it works the instrument that is on it and
// never moves the view. The system display steps through its pages, the external camera
// among them, and on an aircraft whose rotors do not tilt there is no tilt page to step to.
export function glassAction(surface, {cameraOn = false, page = 'epu', tilt = true} = {}) {
  if (surface === 'pfd' || surface === 'standby') return 'units';
  if (surface === 'nav') return 'hdg';
  if (surface === 'console') return tilt ? 'tilt' : 'epu';
  if (surface === 'system') return cameraOn ? 'epu' : ({epu: tilt ? 'tilt' : 'batt', tilt: 'batt', batt: 'cam'}[page] ?? 'epu');
  return null;
}
