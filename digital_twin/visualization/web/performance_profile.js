import {FRAME_RATE} from './frame_pace.js';
// Browser-local presentation budgets. These never alter source data or the
// authoritative simulation clock, aircraft motion, routes, or collision geometry.
export const PERFORMANCE_PRESETS = {
  // This limits unused imagery and DEM tiles. Cesium keeps all tiles still in view.
  balanced: {maxModels:40,maxDetailedModels:10,modelLoads:2,terrainError:2,terrainCache:384,
    buildingFetches:4,detailDistance:8000,hybridDistance:1500,fog:1,motionFloor:.7,annotationHz:30},
  quality: {maxModels:96,maxDetailedModels:10,modelLoads:3,terrainError:1.5,terrainCache:1536,
    buildingFetches:6,detailDistance:8000,hybridDistance:2500,fog:.75,motionFloor:.85,annotationHz:60},
  fleet: {maxModels:24,maxDetailedModels:10,modelLoads:1,terrainError:2,terrainCache:512,
    buildingFetches:3,detailDistance:4000,hybridDistance:1000,fog:1.25,motionFloor:.7,annotationHz:20},
};
export const PERFORMANCE_LIMITS={maxModels:[8,160,8],maxDetailedModels:[1,20,1],modelLoads:[1,6,1],
  terrainError:[1,4,.5],terrainCache:[256,2048,128],buildingFetches:[1,8,1],
  detailDistance:[1000,8000,500],hybridDistance:[500,4000,250],fog:[0,1.5,.25],motionFloor:[.6,1,.05],annotationHz:[15,60,5]};
export function performanceProfile(input={}) {
  if(!input||typeof input!=='object')input={};
  const preset=Object.hasOwn(PERFORMANCE_PRESETS,input.preset)?input.preset:input.preset==='custom'?'custom':'balanced';
  const defaults=PERFORMANCE_PRESETS[preset]??PERFORMANCE_PRESETS.balanced;
  const result={preset};
  for(const [key,[min,max,step]] of Object.entries(PERFORMANCE_LIMITS)){
    const raw=input[key],n=raw===null||(typeof raw==='string'&&!raw.trim())?NaN:Number(raw);
    result[key]=Number.isFinite(n)?Number((Math.max(min,Math.min(max,Math.round((n-min)/step)*step+min))).toFixed(4)):defaults[key];
  }
  // Not a choice (frame_pace.js): a frame rate kept in an older browser's settings is not read.
  result.targetFps=FRAME_RATE;
  return result;
}
// What a phone or tablet can DRAW in one frame, beside what it can keep (memory_class.js HANDHELD). An iPhone in
// multi flight spent 100 ms a frame executing 500 to 950 draw commands at any resolution (2026-12-17 reports:
// 12 frames a second at the median, the same at 300x492 as at 907x694), so the handheld frame is cut by what
// is drawn, not by pixels. The aircraft the person is with (selected, followed or flown) is drawn in full and
// everything else is background: other aircraft keep their light exterior (a cabin rig alone is 180 commands
// where its exterior is 27), vertiports beyond a few kilometres are their markers, deck furniture and life is drawn only from close by, far buildings are their grey silhouettes, no sun shadow
// pass, 30 frames a second.
export const HANDHELD_FRAME=Object.freeze({targetFps:FRAME_RATE,models:8,detailedModels:1,fullRigPixels:1e6,
  // Screen pixels the watched aircraft spans before it is drawn by its full rig (about 280 when followed), and
  // how often the routes' and names' fades are brought up to date (30 a second on a desktop's balanced preset).
  watchedRigPixels:420,annotationHz:10,
  // The ground's screen-space error while a finger is on the map or the view is still settling after one: the
  // ground waits for the hand to lift before it refines (a moving view on a desktop is held at 4 to 6).
  handError:10,
  // A far pick holds the old picture under its loading card at least and at most this long (ms) while the place
  // the aircraft is at arrives, then cuts to it.
  pickHoldMs:Object.freeze([700,3500]),
  // Metres within which a vertiport is drawn in detail, and within which its carriers and people are (a carrier is
  // 45 commands). Show the full lounges and chargers on close approach only: the
  // models are 110 commands a deck.
  deckDetail:1500,deckLife:120,deckFurniture:120,
  // Metres within which a vertiport keeps its building as drawn parts (32 km on a desktop); markers beyond.
  deckStructure:2500,
  // People drawn at once (44 on a desktop).
  people:8});
// What a desktop page stops drawing because it is too small to be seen (2026-12-17, "느릿느릿, 버벅이지 않게": a
// desktop frame is counted in draw commands too, and multi flight spent 1,100 to 1,250 of them). On a 900-pixel-high
// view a parked carrier (4 m, ninety commands) is under four pixels beyond 900 m and a vertiport's building faces
// (a face a material, 170 commands a port) are a pixel or two beyond 12 km: past those the deck keeps its marker
// and name. People already stop at 900 m (scenario_passengers.js).
export const DESKTOP_FRAME=Object.freeze({deckLife:900,deckStructure:12000});
// A desktop display graded down for missing its pace, or set to 성능 우선 (display_resolution.js `lean`): the frame
// is cut by what is drawn as a handheld one is, less far. An office PC's graphics following an aircraft spent
// 51 ms a frame on 600 draw commands at a third of its pixels (2026-12-17, Intel UHD 770): pixels alone did not
// bring it to twenty a second. The aircraft the person is with keeps its full rig once it is large on the screen,
// the others their light exterior; a vertiport is drawn in detail from nearer, its distant lounges and chargers stay their
// plain stand-ins (112 commands a deck as models), its building faces are drawn to half the usual distance.
// The watched aircraft earns its full rig (183 commands for AMVLab, 27 for its exterior) only from closer than a
// handheld page asks (640 px of a desk's larger view against 420): following a departure over a dense district the
// rig and the photo buildings together were 480 of 665 commands, 16 frames a second on that graphics.
export const LEAN_FRAME=Object.freeze({models:16,detailedModels:2,fullRigPixels:1e6,watchedRigPixels:640,
  deckDetail:3000,deckFurniture:220,deckStructure:6000});
// `handheld` (memory_class.js HANDHELD) is given on a phone or tablet: the same choices, each no larger than a
// handheld page can keep. The operator's profile itself is not changed, only what the layers are handed.
// `lean` is a desktop display drawing less than the picture asks for (LEAN_FRAME); it changes what is drawn, never
// what is kept, and a handheld page's own budget comes first.
export function layerBudgets(profile,handheld=null,lean=false) {
  const p=performanceProfile(profile);
  const cut=handheld?HANDHELD_FRAME:lean?LEAN_FRAME:null;
  const models=handheld?Math.min(p.maxModels,handheld.models,HANDHELD_FRAME.models):cut?Math.min(p.maxModels,cut.models):p.maxModels;
  return {frame:handheld?HANDHELD_FRAME:null,lean:Boolean(cut&&!handheld),
  entities:{maxModels:models,maxDetailedModels:cut?Math.min(p.maxDetailedModels,cut.detailedModels):p.maxDetailedModels,
    fullRigPixels:cut?cut.fullRigPixels:160,watchedRigPixels:cut?cut.watchedRigPixels:0,
    maxResidentModels:handheld?models+4:Math.min(256,p.maxModels*2),
    modelCacheSeconds:handheld?6:20,modelLoads:handheld?1:p.modelLoads,movingModelLoads:1,rotorMinPixels:12},
  buildings:{fetches:handheld?Math.min(p.buildingFetches,2):p.buildingFetches,builds:1,retainedCells:handheld?32:p.terrainCache>=1024?96:64},
  vertiports:{detailDistance:cut?Math.min(p.detailDistance,cut.deckDetail):p.detailDistance,
    lifeDistance:cut?cut.deckFurniture:Infinity,structureDistance:cut?cut.deckStructure:DESKTOP_FRAME.deckStructure},
  terrain:{cache:handheld?Math.min(p.terrainCache,handheld.terrainTiles):p.terrainCache,
    error:handheld?Math.max(p.terrainError,handheld.terrainError):p.terrainError}};
}
