// What a scene draws while a loading screen stands over it.
//
// Nobody sees these pictures, and every one of them is taken from the loading screen: the browser draws the page and
// the map on one graphics thread, so a city drawn thirty times a second behind the cover kept the moving picture in
// front waiting (2027-01-03, the owner: "로딩할 때 계속 애니메이션이 뚝뚝 끊긴다"). The scene still goes through every
// picture, for that is when it asks for its tiles, unpacks them and hands them over, a little at a time. What it
// leaves out is drawing the ground, the city and the aircraft in five pictures of six: on a slower graphics card the one
// that is drawn holds the page for its whole time as well. That one is drawn in full, so that programs and textures are
// there when the cover goes, and from the moment the view is whole (`scene.aerodtWhole`, initial_view.js) every picture is.
export const COVERED_EVERY = 6;

const nothing = () => false;

// `covered()`: whether the cover stands now. Returns what undoes it. `scene.aerodtSparing` is set for as long as pictures
// are left out: what they cost says nothing about the display (display_resolution.js).
export function spareCovered(scene, covered, every = COVERED_EVERY) {
  if (!scene?.preRender?.addEventListener || scene.aerodtSpares) return () => {};
  let count = 0;
  const choose = () => {
    const spare = Boolean(covered()) && !scene.aerodtWhole;
    count = spare ? count + 1 : 0;
    const left = spare && count % every !== 0;
    scene.aerodtSparing = spare; scene.aerodtSpare = left;
    if (left) scene.debugCommandFilter = nothing;
    else if (scene.debugCommandFilter === nothing) scene.debugCommandFilter = undefined;
  };
  const off = scene.preRender.addEventListener(choose);
  const release = () => {
    if (scene.aerodtSpares !== release) return;
    off();
    if (scene.debugCommandFilter === nothing) scene.debugCommandFilter = undefined;
    scene.aerodtSparing = scene.aerodtSpare = false; scene.aerodtSpares = null;
  };
  scene.aerodtSpares = release;
  return release;
}
