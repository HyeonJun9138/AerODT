// Who is drawn for whom.
//
// A schedule names one representative body (`asset_id`); nobody's appearance is transmitted. The page draws a
// crowd from that: the cast below (project_support/tools/visual_assets/build_people.py) gives each slot of a pool
// its own figure, by the part the person plays. If the cast is not in the catalogue the schedule's own body is
// drawn, as before.
export const CAST = Object.freeze({
  passenger: ['aerodt_person_01', 'aerodt_person_02', 'aerodt_person_03', 'aerodt_person_04',
    'aerodt_person_05', 'aerodt_person_06', 'aerodt_person_07', 'aerodt_person_08'],
  pilot: ['aerodt_pilot_01'],
  crew: ['aerodt_ground_crew_01', 'aerodt_ground_crew_02'],
  staff: ['aerodt_staff_01'],
  officer: ['aerodt_officer_01'],
  // Travelling with their families, and the odd dog on a lead (traveller_kit.js decides who).
  child: ['aerodt_child_01', 'aerodt_child_02', 'aerodt_child_03'],
  pet: ['aerodt_dog_01'],
});
// How a figure is lit: as the aircraft and the buildings of a vertiport are, by the sun and a constant from every
// side. Left to the display's own estimate of its surroundings a figure is lit from below by the colour of the
// ground, and a face turned down is dark from the nose to the chin.
export const FIGURE_LIGHT = Object.freeze({environmentMapOptions: Object.freeze({enabled: false})});
// The blocky figures are 2.7 units tall in their files; a figure of the cast is drawn at its own height in metres.
const LEGACY_HEIGHT = 2.7;

/** The figure for the `index`th person playing `role`; the fallback's when the cast is not there. */
export function castAsset(assets, role, index, fallbackId) {
  const ids = CAST[role] ?? CAST.passenger;
  const asset = assets?.(ids[((index % ids.length) + ids.length) % ids.length]);
  return asset?.uri ? asset : (assets?.(fallbackId) ?? null);
}

export const inCast = asset => typeof asset?.asset_id === 'string' && asset.asset_id.startsWith('aerodt_');

/** The height a figure's own file draws it at. */
export function nativeHeight(asset) {
  return inCast(asset) && Number(asset.size_m) > 0 ? Number(asset.size_m) : LEGACY_HEIGHT;
}

/** The scale that draws `asset` `height` metres tall; a figure of the cast keeps its own stature, a little varied. */
export function figureScale(asset, height, index = 0) {
  if (!inCast(asset)) return height / LEGACY_HEIGHT;
  return 1 + ((index * 7) % 11 - 5) * 0.005;
}

// The cast's clip duration already includes stature (build_people.py).
// Convert the route's actual distance once, correcting only for scene scaling.
export function walkSeconds(slot,person,fallback) {
  if (!slot.figure?.startsWith('aerodt_') || !Number.isFinite(person.stride_m)) return fallback;
  return Math.max(0,person.stride_m)/(1.15*(slot.model.scale||1));
}

// Cesium 1.143 visits every node and asks for the entire skin at each
// visit (22 times per person). Draw uniforms read the matrices after the
// traversal. Solve once, with all node transforms and interaction poses
// applied. Scope this to the figure's own graph, never the Cesium prototype.
const pacedSkins = new WeakSet();
function prepareSkin(C, model) {
  if (!/^1\.143(?:\.|$)/.test(C.VERSION)) return;
  const graph = model.sceneGraph;
  if (!graph?._runtimeSkins?.length || pacedSkins.has(graph) || !Object.isExtensible(graph) ||
      typeof graph.update !== 'function' || typeof graph.updateJointMatrices !== 'function') return;
  const update = graph.update;
  let requested = false;
  const request = () => { requested = true; };
  graph.update = function(frame, animate) {
    if (!animate) return update.call(this, frame, animate);
    const solve = this.updateJointMatrices;
    requested = false;
    this.updateJointMatrices = request;
    let result;
    try {
      result = update.call(this, frame, animate);
    } finally {
      this.updateJointMatrices = solve;
    }
    if (requested) solve.call(this);
    return result;
  };
  pacedSkins.add(graph);
}

/**
 * Have a slot's model play `clip`. `seconds` says where along the clip it is; the clip repeats. Changing clip
 * replaces the one that was playing. A model without the clip keeps walking (or stands as it was made).
 */
export function playClip(C, slot, clip, seconds) {
  slot.clipSeconds = seconds;
  if (!slot.model?.ready || slot.clip === clip) return;
  const animations = slot.model.activeAnimations;
  if (!animations) return;
  prepareSkin(C, slot.model);
  slot.clip = clip;
  for (const name of clip === 'walk' ? ['walk'] : [clip, 'idle', 'walk']) {
    try {
      animations.animateWhilePaused = true;
      animations.removeAll?.();
      animations.add({name, loop: C.ModelAnimationLoop.REPEAT,
        animationTime: duration => (duration > 0 ? Math.max(0, slot.clipSeconds ?? 0) / duration : 0)});
      return;
    } catch {/* this figure has no such clip: try the next */}
  }
}

// Model.update in Cesium 1.143 short-circuits the active clip when a user
// edits even a single joint in preRender. For carriers, sample the same glTF
// clip before solving the arm. This advances the legs and the torso and gives
// us this frame's shoulder, including after a seek or walk/idle change. The
// evaluator skips joints with an external pose. No second animation clock.
export function sampleInteractionClip(slot) {
  const playing=slot.model?.activeAnimations;
  const clip=playing?.length===1?playing.get?.(0):null;
  const duration=clip?.localStopTime;
  // A legacy player can lack the per-clip evaluator. Its normal animation
  // and the node transforms already supplied by that player still work.
  if(!(duration>0)||!Number.isFinite(slot.clipSeconds)||typeof clip.animate!=='function')return;
  const delta=Math.max(0,slot.clipSeconds)/duration;
  clip.animate((delta-Math.floor(delta))*duration);
}

/** Seconds for clips that are not driven by a walk: the wall clock, offset so a row of people is not in step. */
export const ambientSeconds = (index = 0) => (globalThis.performance?.now?.() ?? Date.now()) / 1000 + index * 1.37;
