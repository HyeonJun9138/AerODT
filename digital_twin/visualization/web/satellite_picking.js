// The pointer takes the satellite nearest to it (the operator, 2026-11-20): a sky of
// three-pixel dots cannot be hit square, so the dot within reach of the cursor is the one
// it means, and it lights up and says its name before anything is pressed. A click takes
// the same one, so what is lit is what is chosen.
//
// The dots are found on the CPU from where the scene last drew them, projected with the
// camera as it is now: a GPU pick inside a slack window answers with whichever of a dozen
// dots it met first, not the nearest, and reads the GPU back to do it.
import {projectView} from './render_policy.js';

// How far from the cursor a satellite is still meant (CSS pixels).
export const SATELLITE_PICK_RADIUS_PX = 28;
// The lit one stays lit until another is this much nearer, so two dots a few pixels
// apart do not trade the light back and forth as the hand wobbles.
export const SATELLITE_PICK_KEEP_PX = 6;

// The camera as projectView reads it, or null where the dots cannot be measured this way
// (the north-up map has no perspective frustum).
export function cameraView(scene) {
  const camera = scene?.camera, canvas = scene?.canvas;
  const width = canvas?.clientWidth, height = canvas?.clientHeight, fovy = camera?.frustum?.fovy;
  if (!(width > 0 && height > 0) || !Number.isFinite(fovy)) return null;
  const p = camera.positionWC, d = camera.directionWC, r = camera.rightWC, u = camera.upWC;
  if (![p, d, r, u].every(v => v && Number.isFinite(v.x + v.y + v.z))) return null;
  return {x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z, rx: r.x, ry: r.y, rz: r.z, ux: u.x, uy: u.y, uz: u.z,
    tanHalf: Math.tan(fovy / 2), aspect: width / height, width, height};
}

const drawn = item => item?.entity?.kind === 'satellite' && item.lod !== 'hidden' && Boolean(item.position) &&
  Boolean(item.point?.show || item.billboard?.show || item.model?.show);

// The satellite the pointer means among the drawn `items`, or null.
export function nearestSatellite(items, pointer, view, {radius = SATELLITE_PICK_RADIUS_PX,
  keep = SATELLITE_PICK_KEEP_PX, current = null} = {}) {
  if (!view || !pointer || !Number.isFinite(pointer.x + pointer.y)) return null;
  const at = {};
  let best = null, bestDistance = Infinity, held = null, heldDistance = Infinity;
  for (const item of items ?? []) {
    if (!drawn(item) || !projectView(item.position, view, at)) continue;
    const distance = Math.hypot(at.x - pointer.x, at.y - pointer.y);
    if (distance > radius) continue;
    if (distance < bestDistance) { best = item; bestDistance = distance; }
    if (current !== null && item.entity.entity_id === current) { held = item; heldDistance = distance; }
  }
  return held && heldDistance - bestDistance <= keep ? held : best;
}

// Hover and click share this, after the scene's own pick. Something hit square that is
// not a satellite dot keeps the pointer: an aircraft, a UAM, a satellite drawn as its
// model. Otherwise the nearest satellite within reach is what was picked.
export function pickNearbySatellite(scene, pointer, picked, entityScene, options = {}) {
  if (!entityScene?.layers?.satellite?.visible) return picked;
  const hit = typeof picked?.id === 'string' ? entityScene.items?.get(picked.id) : null;
  if (hit && (hit.entity?.kind !== 'satellite' || (hit.model && picked.primitive === hit.model))) return picked;
  const item = nearestSatellite(entityScene.frameItems, pointer, cameraView(scene),
    {current: entityScene.hoveredId ?? null, ...options});
  return item ? {id: item.entity.entity_id, primitive: item.point} : picked;
}
