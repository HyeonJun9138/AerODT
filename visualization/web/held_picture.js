// A still of the picture as it is, laid over a view while what is behind it changes, and dissolved once that is whole. The
// operations map (globe.js holdPicture) and the flight rooms (drone_scene.js) cut from one picture to another with it.

// The whole air takes over from the plain one a room or a map opens with the first time on a computer (atmosphere_pass.js
// beforeWhole): in one dissolve, and no later than this.
export const WHOLE_AIR = Object.freeze({bounds: Object.freeze([0, 1500]), fadeMs: 420});
// The whole air has been drawn: its programs are ready for the second picture running.
export const airIsWhole = air => {
  let pictures = 0;
  return () => (pictures = air()?.stage?.ready ? pictures + 1 : 0) >= 2;
};

// The still, already over the view, or nothing where none can be taken.
export function keepStill(viewer, {maxWidth = 1024, fadeMs = 240} = {}) {
  const source = viewer.canvas, doc = source?.ownerDocument;
  if (!doc || !source.width || !source.height || !viewer.container) return null;
  const scale = Math.min(1, maxWidth / source.width), still = doc.createElement('canvas');
  still.width = Math.max(1, Math.round(source.width * scale));
  still.height = Math.max(1, Math.round(source.height * scale));
  try {
    // The drawing buffer holds a picture only within the task that drew it.
    viewer.scene.render();
    still.getContext('2d').drawImage(source, 0, 0, still.width, still.height);
  } catch { return null; }
  still.className = 'aerodt-held-picture';
  still.setAttribute('aria-hidden', 'true');
  Object.assign(still.style, {position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none',
    zIndex: '1', opacity: '1', transition: `opacity ${fadeMs}ms ease`});
  viewer.container.append(still);
  return still;
}

export function dissolve(parts, fadeMs = 240, immediate = false) {
  if (immediate) {for (const part of parts) part.remove(); return;}
  for (const part of parts) part.style.opacity = '0';
  globalThis.setTimeout(() => {for (const part of parts) part.remove();}, fadeMs + 60);
}

// Holds the picture of a view until `met` says that what is behind is whole, or `most` milliseconds are over. Returns what
// ends it at once, or null when there is nothing to hold.
export function holdUntil(viewer, met, {most = WHOLE_AIR.bounds[1], fadeMs = WHOLE_AIR.fadeMs, maxWidth = 1024} = {}) {
  const still = keepStill(viewer, {maxWidth, fadeMs});
  if (!still) return null;
  const until = performance.now() + most;
  let stop = null;
  const end = (immediate = false) => {
    if (!stop) return;
    stop();
    stop = null;
    dissolve([still], fadeMs, immediate);
  };
  stop = viewer.scene.postRender.addEventListener(() => {
    if (performance.now() >= until || met()) end();
    else viewer.scene.requestRender?.();
  });
  return end;
}
