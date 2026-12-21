// The working switches of the KP-2A instrument panel, one list for every cockpit that
// draws this panel (the drone flight room and the AAM map cockpit). A cockpit shows a
// switch only when it has something to do for it, so the same key does the same thing
// wherever the aircraft is flown.
//
// `a` is metres up the panel face and `b` metres to the right, both from the NAV display
// centre, as in build_kp2a_cockpit.py. No key enlarges a display or opens a window
// outside the panel (2026-12-17): the framing of the view belongs to the view controls.
const key = (id, a, b, width, height, ko, en, dial = false) => Object.freeze({id, a, b, width, height, ko, en, dial});
export const PANEL_KEYS = Object.freeze([
  key('ap', .0885, -.262, .030, .018, '자동 조종', 'Autopilot'),
  key('hover', .0885, -.226, .030, .018, '위치 유지', 'Position hold'),
  key('alt', .0885, -.190, .030, .018, '고도 유지', 'Altitude hold'),
  key('hdg', .0885, .032, .030, .018, '지도 방위 전환', 'Map orientation'),
  key('dim', -.045, -.3375, .031, .033, '화면 밝기', 'Display brightness', true),
  key('panel', -.045, .3375, .031, .033, '계기 조명', 'Panel lighting', true),
  key('units', -.0835, -.2535, .026, .012, '계기 단위 전환', 'Instrument units'),
  key('cam', -.0835, .1295, .026, .012, '외부 카메라 켜기 또는 끄기', 'External camera on or off'),
  key('epu', -.0835, .1605, .026, .012, '추진 계기', 'Propulsion'),
  key('batt', -.0835, .1915, .026, .012, '배터리 계기', 'Battery'),
  key('tilt', -.0835, .2225, .026, .012, '틸트 계기', 'Tilt'),
  key('test', -.186, -.255, .026, .026, '누르는 동안 경고등 시험', 'Lamp test while held'),
]);

// What a tap on a display's own glass does: it works the instrument that is on it and
// never moves the view. The system display steps through its pages, the external camera
// among them.
export function glassAction(surface, {cameraOn = false, page = 'epu'} = {}) {
  if (surface === 'pfd' || surface === 'standby') return 'units';
  if (surface === 'nav') return 'hdg';
  if (surface === 'console') return 'tilt';
  if (surface === 'system') return cameraOn ? 'epu' : ({epu: 'tilt', tilt: 'batt', batt: 'cam'}[page] ?? 'epu');
  return null;
}
