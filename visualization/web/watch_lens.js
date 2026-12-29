// The aircraft's own camera by its record (asset.json, cockpit.onboard_camera), read by the map (watch_view.js), the
// flight room (drone_scene.js) and the aircraft's own drawing of it (airframe_camera.js): metres forward, up and to the
// right of the model's origin at its true size, degrees above level, degrees across. Null for an aircraft without one.
export function onboardMount(profile) {
  const mount = profile?.onboard_camera, at = mount?.position_m;
  return Array.isArray(at) && at.length === 3 && at.every(Number.isFinite) && Math.abs(mount.pitch_deg) < 90 &&
    mount.hfov_deg > 10 && mount.hfov_deg < 170 ? mount : null;
}
