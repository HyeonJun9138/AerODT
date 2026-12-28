// How much one page may keep in memory on this device.
//
// A phone or tablet browser closes a page that holds too much and opens it again, and the limit is the browser's, not
// the device's: on 2026-12-16 two current iPhones (one an iPhone 17 Pro) reloaded this app in ordinary use. A desktop
// browser lets a page hold several times as much. Every scene therefore sizes what it KEEPS by this class (tiles,
// buildings, textures, models, studios kept alive); the pixels it draws stay display_resolution.js's business.
//
//   handheld  the main pointer is a finger (a phone, an unfolded phone, a tablet), or an iPad asking for the desktop
//             site (it calls itself a Mac, and no Mac has a touch screen).
//   desktop   everything else. Nothing changes for it.
//
// `?memory=handheld` or `?memory=desktop` in the address chooses for one visit: a phone's budget tried on a desktop,
// or the desktop's on a tablet that can take it.
export const MEMORY_CLASSES=Object.freeze(['desktop','handheld']);

export function memoryClass(view=globalThis){
  try{
    const asked=new URLSearchParams(view?.location?.search??'').get('memory');
    if(MEMORY_CLASSES.includes(asked))return asked;
  }catch{}
  const matches=query=>{try{return Boolean(view?.matchMedia?.(query)?.matches);}catch{return false;}};
  if(matches('(pointer: coarse)'))return 'handheld';
  const nav=view?.navigator;
  if((nav?.maxTouchPoints??0)>1&&/^Mac/.test(nav?.platform??''))return 'handheld';
  return 'desktop';
}
export const handheld=(view=globalThis)=>memoryClass(view)==='handheld';

// What a handheld page keeps. The desktop numbers stay where they always were, beside the code that uses them; each
// line here names the one it replaces.
export const HANDHELD=Object.freeze({
  // The map's building tiles, photo or plain, in memory (building_streaming.js: 192 MB plain, 768 MB photo) and how
  // far past that a view may go while it loads (64 and 128 MB).
  buildingMB:96,buildingOverflowMB:24,
  // Two city request batches, including downloads already waiting for GPU upload.
  buildingWindow:24,
  // The coarsest the map's buildings are asked for (the `compact` preset's error) and the share of the usual
  // distance they are drawn to.
  buildingError:16,buildingRangeShare:.6,
  // The same two for the operations map's photo city, where a frame is counted in draw commands and every
  // building tile is one: an iPhone following an aircraft over the city drew 230 of them a frame (2026-12-17).
  mapBuildingError:24,mapBuildingRangeShare:.45,
  // The fewest pixels a far building tile's tallest thing may cover and still be drawn (building_streaming.js
  // SMALL_PIXELS 2.5): on a phone's small picture a block of four pixels is still only a speck.
  buildingSmallPixels:4,
  // Ground tiles kept beyond the view (performance_profile.js: 384 balanced) and the ground's screen-space error
  // (2): a 3x phone screen shows the same ground from a quarter of the tiles.
  terrainTiles:96,terrainError:3.5,
  // Aircraft drawn as models (40), a sun shadow map (2048), the star sky's cube faces (1024).
  models:12,shadowMap:1024,starFace:512,
  // Programs kept compiled after their last user went (shader_retention.js).
  retainedPrograms:0,
  // Studio pages kept alive (shell/studio_shell.js keeps every page of a domain).
  keptStudios:1,
  // The flight room: ground tiles and building MiB for the pilot's view and the onboard camera (drone_scene.js
  // touch budget 768/448 tiles, 352/160 MiB).
  droneGroundTiles:Object.freeze([224,96]),droneBuildingsMiB:Object.freeze([96,40]),
  // The longest side of a painted texture (a vertiport apron 4096) and of an Earth picture (the city lights 8192,
  // clouds and water 4096).
  paintedPixels:2048,earthPixels:2048,
  // Painted decks kept as canvases (vertiport_paint.js: 48 on a desktop) and how finely one is painted, in pixels a
  // metre (12): where the close deck takes over, 420 to 640 m away, a phone shows three of its pixels to the metre.
  paintings:4,paintedPerMetre:6,
});
