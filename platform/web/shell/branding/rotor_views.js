// One small transparent loop per flight rig. A new or retired model must keep
// its own still portrait until build_loading_aircraft.mjs has rendered it.
const rigs = new Map([
  ['kp2a', 'flight_kp2a_batched_model.glb'],
  ['kp2a_skid', 'flight_kp2a_skid_model.glb'],
  ['joby_s4', 'flight_joby_s4_batched_model.glb'],
  ['amvlab_evtol', 'flight_amvlab_evtol_batched_model.glb'],
  ['projectairsim_airtaxi', 'flight_projectairsim_airtaxi_cabin_model.glb'],
  ['drone_kp2_mini', 'vdt_model.glb'],
  ...['compact', 'camera', 'utility', 'hex_pro', 'vtol_pusher', 'high_wing', 'powered_glider']
    .map(id => ['drone_' + id, 'model.glb']),
]);

export function rotorView(modelUrl, runway = false) {
  const match = /^\/visual-assets\/aircraft\/civilian\/([a-z0-9_]+)\/([^/?#]+)(?:[?#].*)?$/.exec(modelUrl);
  if (!match || rigs.get(match[1]) !== match[2]) return;
  return assetRotorView(match[1], runway);
}

export function assetRotorView(id, runway = false) {
  if (!rigs.has(id)) return;
  const pose = runway && id === 'drone_kp2_mini' ? '_runway' : '';
  return '/static/shell/branding/rotors/' + id + pose + '.webp';
}

// The shell can change the user's motion setting while a cover is open.
// Recheck the system query on that change and ignore late decodes on handover.
export function playRotorView(doc, url, show) {
  const win = doc?.defaultView;
  if (!url || !win?.matchMedia) return;
  let media, current;
  function clear() {
    if (current) current.onload = current.onerror = null;
    current = null;
    show(null);
  }
  function render() {
    if (!media.matches) return clear();
    if (current) return;
    const image = current = doc.createElement('img');
    image.alt = '';
    image.onload = () => {if (current === image) show(image);};
    image.onerror = () => {if (current === image) clear();};
    image.src = url;
  }
  function follow() {
    media?.removeEventListener?.('change', render);
    media = win.matchMedia('(prefers-reduced-motion: no-preference)');
    media.addEventListener?.('change', render);
    render();
  }
  function stop() {
    media.removeEventListener?.('change', render);
    doc.removeEventListener?.('aerodt-motion', follow);
    win.removeEventListener?.('pagehide', stop);
    clear();
  }
  doc.addEventListener?.('aerodt-motion', follow);
  win.addEventListener?.('pagehide', stop);
  follow();
  return stop;
}
