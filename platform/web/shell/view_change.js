// The change from one camera of a flight to another, on the map (app.js mapViews) and in the flight rooms
// (drone_studio.js chooseView). The seat, the aircraft's own camera, a person on the ground and the camera overhead
// stand far apart: there is no way to fly between them, so the picture changes at once under a short soft veil. Where
// the two are near (out of the seat to behind the aircraft, from there to the free map) the map's camera moves instead.
const VEIL = Object.freeze({from: .67, ms: 490});
const STANDING = new Set(['fpv', 'ground', 'top']);

// Lies over the picture and under everything that is pressed.
export function viewVeil(document) {
  const node = document.createElement('div');
  node.className = 'view-veil';
  node.setAttribute('aria-hidden', 'true');
  return node;
}
// Whether the camera moves from the one to the other on the map, or stands in another place in the next picture.
export const changesAtOnce = (from, to) => from !== to && (STANDING.has(from) || STANDING.has(to));
export function fadeView(veil, {reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false} = {}) {
  if (reduced || typeof veil?.animate !== 'function') return false;
  for (const running of veil.getAnimations?.() ?? []) running.cancel();
  veil.animate([{opacity: VEIL.from}, {opacity: 0}], {duration: VEIL.ms, easing: 'ease-out'});
  return true;
}
// What is heard of it: into the seat and out of it, or one view beside another.
export const viewCue = (from, to) => to === 'pilot' ? ['trn.seat', {}] : from === 'pilot' ? ['trn.seat', {variant: 'out'}] : ['ui.tab', {}];
