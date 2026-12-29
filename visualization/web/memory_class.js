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
import {HAND_DETAIL} from './detail_grades.js';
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

// What a handheld page keeps. How finely it draws, and how many tiles and houses that takes, are its rows of
// detail_grades.js, under the names used here; the rest are the page's own.
const row=HAND_DETAIL.auto;
export const HANDHELD=Object.freeze({
  // The map's building tiles, photo or plain, in memory and how far past that a view may go while it loads.
  buildingMB:row.city.memoryMB,buildingOverflowMB:row.city.overflowMB,
  // Two city request batches, including downloads already waiting for GPU upload.
  buildingWindow:24,
  // How coarsely the photo city is asked for and the share of the usual distance it is drawn to: a frame is counted
  // in draw commands and every building tile is one. An iPhone following an aircraft over the city drew 230 of them a
  // frame (2026-12-17).
  buildingError:row.city.error,buildingRangeShare:row.city.reach,
  // The fewest pixels a far building tile's tallest thing may cover and still be drawn: on a phone's small picture a
  // block of four pixels is still only a speck.
  buildingSmallPixels:row.city.smallPixels,
  // Ground tiles kept beyond the view and the ground's screen-space error: a 3x phone screen shows the same ground
  // from a quarter of the tiles.
  terrainTiles:row.ground.tiles,terrainError:row.ground.error,
  // Aircraft drawn as models, a sun shadow map (2048), the star sky's cube faces (1024).
  models:row.aircraft.models,shadowMap:1024,starFace:512,
  // Programs kept compiled after their last user went (shader_retention.js).
  retainedPrograms:0,
  // Studio pages kept alive (shell/studio_shell.js keeps every page of a domain).
  keptStudios:1,
  // The longest side of a painted texture (a vertiport apron 4096) and of an Earth picture (the city lights 8192,
  // clouds and water 4096).
  paintedPixels:2048,earthPixels:2048,
  // Painted decks kept as canvases (vertiport_paint.js: 48 on a desktop) and how finely one is painted, in pixels a
  // metre (12): where the close deck takes over, 420 to 640 m away, a phone shows three of its pixels to the metre.
  paintings:4,paintedPerMetre:6,
});
