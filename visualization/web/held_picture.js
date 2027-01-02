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
export function keepStill(viewer, {maxWidth = 1024, fadeMs = 240, drawn = false} = {}) {
  const source = viewer.canvas, doc = source?.ownerDocument;
  if (!doc || !source.width || !source.height || !viewer.container) return null;
  const scale = Math.min(1, maxWidth / source.width), still = doc.createElement('canvas');
  still.width = Math.max(1, Math.round(source.width * scale));
  still.height = Math.max(1, Math.round(source.height * scale));
  try {
    // The drawing buffer holds a picture only within the task that drew it.
    if (!drawn) viewer.scene.render();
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
  const remove = () => {for (const part of parts) part.remove();};
  const timer = globalThis.setTimeout(remove, fadeMs + 60);
  return () => {globalThis.clearTimeout(timer); remove();};
}

// A change of neighbourhood. Keep just one still, even on a large desktop. The
// incoming canvas is defocused only during the overlap, never during the wait.
// The labels, controls and the scene's own drawing buffer stay untouched.
export const WATCH_VIEW = Object.freeze({
  bounds: [230, 4500, 2100], fadeMs: 620, noticeMs: 780, soundMs: 1100,
  nearM: 1200,   // the city as far off as this has to be there: beyond it blocks come in all the time while an aircraft flies
});

export function focusView(canvas, fadeMs, small = false) {
  if (!canvas?.animate || !fadeMs) return null;
  const blur = small ? 2 : 4;
  return canvas.animate([
    {filter: `blur(${blur}px)`},
    {filter: `blur(${blur * .48}px)`, offset: .42},
    {filter: 'blur(0px)'},
  ], {duration: fadeMs, easing: 'cubic-bezier(.25,.08,.25,1)'});
}

// Audio follows wall time, including at 0x/8x replay speed. A new selection
// closes the previous mix while the listener is placed at the new aircraft.
export function viewGain(now, openedAt) {
  if (openedAt === undefined) return 1;
  const t = Math.min(1, Math.max(0, (now - openedAt) / WATCH_VIEW.soundMs));
  return t * t * (3 - 2 * t);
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
