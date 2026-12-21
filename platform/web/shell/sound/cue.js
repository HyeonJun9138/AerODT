// Ask for an interface sound without knowing who plays it (shell/sound/interface_sound.js does).
// `kind` is a name of the 2026-12-09 sound plan: ui.tick, ui.tab, ui.on, ui.off, ui.open, ui.close,
// ui.pick, ui.place, ui.remove, ui.step, ui.deny, ui.shutter, ntf.send, ntf.receive, ntf.info,
// ntf.caution, ntf.warning, ntf.error, ntf.done, ntf.ready, ntf.start, ntf.end, trn.enter,
// trn.leave, trn.fly, trn.seat. `detail` may carry variant, index, pan, gainDb, duration (s),
// distanceM and elapsedMs.
export const CUE_EVENT = 'aerodt:sound-cue';
export const MUTE_EVENT = 'aerodt:sound-mute';

// A document that is not the page's own (a test's, a detached frame's) is told only if it has a
// window to make events with: nothing is ever thrown at a caller for the sake of a sound.
const eventType = document => document?.defaultView?.CustomEvent ?? (document && document === globalThis.document ? globalThis.CustomEvent : null);

export function soundCue(kind, detail = {}, document = globalThis.document) {
  const Event = eventType(document);
  if (!document?.dispatchEvent || !Event) return false;
  try {document.dispatchEvent(new Event(CUE_EVENT, {detail: {...detail, kind}}));} catch {return false;}
  return true;
}

// A whole-sound switch somewhere on the page was turned: the interface sounds follow it.
export function soundMuted(source, muted, document = globalThis.document) {
  const Event = eventType(document);
  if (!document?.dispatchEvent || !Event) return false;
  try {document.dispatchEvent(new Event(MUTE_EVENT, {detail: {source, muted: Boolean(muted)}}));} catch {return false;}
  return true;
}
