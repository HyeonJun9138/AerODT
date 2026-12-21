// Idle is tilted back toward the pilot, full power is pushed away.
// Local +Z faces the pilot; positive X rotation bends an upright grip toward +Z.
// Therefore increasing power must decrease the rotation angle.
const IDLE_DEGREES = 30, FULL_DEGREES = -28;
export function leverAngle(throttle) {
  const value = Math.max(0,Math.min(1,Number.isFinite(throttle) ? throttle : 0));
  return (IDLE_DEGREES + (FULL_DEGREES - IDLE_DEGREES) * value) * Math.PI / 180;
}

const clamp=x=>Math.max(-1,Math.min(1,Number.isFinite(x)?x:0));
export function stickAngles(controls={}){return {pitch:clamp(controls.pitch)*.30,roll:-clamp(controls.roll)*.30,yaw:-clamp(controls.yaw)*.18};}

// Where a cockpit's inceptors are, when its record says so (asset.json `cockpit.controls`):
// {stick|throttle: {anchor: [x, y, z], right?: [x, y, z], up?: [x, y, z]}} in the same cabin
// coordinates as the eye and the screens. A cockpit laid out for a pilot puts the side-stick
// and the thrust lever on the side consoles at the ends of the armrests (KP-2A,
// build_kp2a_cockpit.py), not hung off the navigation display.
//
// Only the place and the axes come from the record. The size still comes from the caller's
// frame (`span`, `rise`, from the NAV display), so a part keeps its proportions to the cabin.
// Without a record, or with one that cannot be read, the caller's frame stands unchanged.
const finite3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const unit = v => { const n = Math.hypot(...v); return n > 1e-9 ? v.map(x => x / n) : null; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function inceptorFrame(profile, which, fallback) {
  const spec = profile?.controls?.[which];
  if (!fallback || !finite3(spec?.anchor)) return fallback;
  const right = unit(finite3(spec.right) ? spec.right : [0, 0, 1]);
  const up = unit(finite3(spec.up) ? spec.up : [0, 1, 0]);
  const toward = right && up ? unit(cross(right, up)) : null;
  if (!toward) return fallback;
  return {...fallback, anchor: [...spec.anchor], right, up, toward};
}
