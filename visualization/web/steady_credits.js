// Keeps one Cesium credit display from rewriting its attribution plate on every frame.
//
// Two things made the plate of the drone studio, which draws a map view and an onboard view at once, grow and
// shrink with every frame:
//
//  - A Credit owns a single DOM element and a display places that element in its own container. The two viewers
//    share their terrain and imagery providers, so they hand the same Credit objects to their two displays, and
//    each display took the element from the other on every frame. The credit was on the plate in one frame and
//    gone, with its separator left behind, in the next. Each display therefore gets its own copies.
//  - Tile credits come from the tiles drawn in the frame just finished, and while the camera moves those change
//    from one frame to the next (World Terrain's ion and OpenStreetMap credits, the local DEM's, none at all on a
//    tile still upsampled from its parent). A display also lists credits by how many tiles asked for each, so the
//    plate reordered itself as the counts moved. Each credit is asked for once a frame, in the order first seen,
//    and stays for a few seconds after the last tile that asked for it.
export const CREDIT_HOLD_MS = 3000;

// Wraps one CreditDisplay (scene.frameState.creditDisplay). Returns a function that puts the display back.
export function steadyCredits(display, {holdMs = CREDIT_HOLD_MS, now = () => performance.now()} = {}) {
  if (typeof display?.addCreditToNextFrame !== 'function' || typeof display.beginFrame !== 'function') return () => {};
  if (display.steadyCreditsRelease) return display.steadyCreditsRelease;
  const add = display.addCreditToNextFrame, begin = display.beginFrame;
  // Insertion order is kept when a credit is seen again, so held credits come first in the same order every frame.
  const seen = new Map(), copies = new Map(), askedThisFrame = new Set();
  const own = credit => {
    const key = credit.id ?? credit;
    let copy = copies.get(key);
    if (!copy) {
      copy = typeof credit.constructor?.clone === 'function' ? credit.constructor.clone(credit) : credit;
      copies.set(key, copy);
    }
    return [key, copy];
  };
  display.addCreditToNextFrame = function(credit) {
    if (!credit) return undefined;
    const [key, copy] = own(credit);
    seen.set(key, {copy, at: now()});
    if (askedThisFrame.has(key)) return undefined;
    askedThisFrame.add(key);
    return add.call(display, copy);
  };
  display.beginFrame = function() {
    const result = begin.apply(display, arguments);
    askedThisFrame.clear();
    const time = now();
    for (const [key, entry] of seen) {
      if (time - entry.at > holdMs) {seen.delete(key); copies.delete(key);}
      else {askedThisFrame.add(key); add.call(display, entry.copy);}
    }
    return result;
  };
  const release = () => {
    display.addCreditToNextFrame = add;
    display.beginFrame = begin;
    delete display.steadyCreditsRelease;
    seen.clear(); copies.clear(); askedThisFrame.clear();
  };
  display.steadyCreditsRelease = release;
  return release;
}
