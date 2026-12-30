// How finely the world is drawn: ONE table, read by both pages that draw it, the operations map (globe.js) and the flight
// room (drone_scene.js). Each used to have numbers of its own for the same four words, and so 경량 had sharper walls in a
// flight than on the map, 균형 half the far city and 자동 another sky. A number of detail stands here and nowhere else; the
// names it had before (SCENE_QUALITY, QUALITY_GRADES, PERFORMANCE_PRESETS, HANDHELD_FRAME, DESKTOP_FRAME, LEAN_FRAME,
// BUILDING_PROFILES, TREE_DETAIL) point into it. tests/web_live/browser/detail_grades.test.mjs looks for strays.
//
// Four choices are offered (scene_look.js QUALITY_CHOICES); each is a column. The fifth is a display in 자동 or 균형 that
// cannot keep its pace (display_resolution.js `lean`); one in 고화질 gives up what EASED names. A phone or tablet has its own five: its picture is counted in draw
// commands and its browser closes a page that keeps too much (memory_class.js), so no choice lifts those limits.
// What 자동 leaves open is settled by how the display was measured (settleGrade): the sky, the sun's shadows, the woods.
//
// Nothing is imported here, so that every other file may read it.

const COLUMNS = Object.freeze(['auto', 'high', 'medium', 'low', 'slow']);
export const GRADES = Object.freeze(['high', 'medium', 'low']);

// One line for every number. A line holds one value for all columns, or five in the order 자동, 고화질, 균형, 경량, slow;
// `hand` is the same on a phone or tablet, and is left out where nothing changes there.
const line = (all, hand = all) => ({all, hand});
const INFILL_WIDE = {reach: 5200, cells: 72, busy: 2}, INFILL_PLAIN = {reach: 4000, cells: 44, busy: 2}, INFILL_HAND = {reach: 2300, cells: 14, busy: 1};
const TABLE = {
  picture: {
    // The display's own mode (display_resolution.js): measured, everything it has, or few samples and sharp lines.
    mode: line(['auto', 'sharp', 'auto', 'efficient', 'auto']),
    // Two passes over the whole picture: the translucency compositor and the smoothing of edges.
    oit: line(true, false), fxaa: line(true, false),
    // The least share of its pixels a view keeps while it moves; how often names and routes are brought up to date (Hz).
    moving: line([.7, .85, .7, .7, .7]), marks: line([30, 60, 30, 20, 30], 10),
  },
  // The ground: error in pixels at rest, while a view is turned by hand (with all its pixels, with fewer; over the national
  // photograph and over other maps), under a finger; tiles kept beside those in view; how strongly haze coarsens it.
  ground: {
    error: line([2, 1.5, 2, 4, 4], [3.5, 3.5, 3.5, 4, 4]),
    turning: line({photo: [3.5, 4.5], other: [4, 6]}), finger: line(0, 10),
    tiles: line([384, 1536, 384, 512, 384], 96), haze: line([1, .75, 1, 1.25, 1]),
  },
  // The photo city. `error` in pixels for its walls, times `compressed` where the card keeps their pictures packed (four
  // times the texels in the same memory). `reach`: share of the usual distance. `circleShare`: how much of the circle round
  // the view holds photo houses, never less than `circleLeast` metres; `behind`: the least circle behind an aircraft;
  // `place`: the most a drone place has, where the first transfer goes to walls that can be read, and the least of its far
  // city; `beside`: all there is in a small picture beside another, where a house two kilometres off is three pixels. The
  // far city goes on to `farShare` circles, at least `farLeast` and at most `farMost` metres, never past the haze.
  // `smallPixels`: a far block less high than this is left out; `shape`: how distance coarsens low and tall houses
  // (height_aware_detail.js); `horizon`: Cesium's own coarsening towards the horizon on top of it; `infill`: metres, cells
  // and requests of the filled-in houses; `keeps`: whether more than the least of what was passed stays in memory
  // (kept_city.js); `cells`, `cellsKept`: squares of the plain city drawn and kept (vworld_building_layer.js).
  city: {
    error: line([10, 8, 10, 14, 14], 24), compressed: line(1.6), reach: line(1, .45),
    circleShare: line([1, 1, 1, .65, .65]), circleLeast: line(900), behind: line([2400, 2400, 2400, 1440, 1440], 1440), beside: line(1600),
    place: line([{circle: 1100, far: 9000}, {circle: 1600, far: 9000}, {circle: 1100, far: 9000}, {circle: 850, far: 0}, {circle: 850, far: 0}],
      {circle: 850, far: 0}),
    farShare: line([3, 3, 3, 2, 2], 2), farLeast: line([9000, 9000, 9000, 6000, 6000], 0), farMost: line(30000),
    smallPixels: line(2.5, 4), shape: line(['balanced', 'wide', 'balanced', 'balanced', 'balanced']),
    horizon: line([false, false, false, true, false]), keeps: line([true, true, true, false, false], false),
    infill: line([INFILL_WIDE, INFILL_WIDE, INFILL_WIDE, INFILL_PLAIN, INFILL_PLAIN], INFILL_HAND),
    memoryMB: line([768, 1024, 768, 384, 768], 96), overflowMB: line(128, 24),
    plainMB: line([192, 256, 192, 96, 192], 96), plainOverflowMB: line(64, 24),
    fetches: line([4, 6, 4, 3, 4], 2), hybrid: line([1500, 2500, 1500, 1000, 1500]),
    cells: line([48, 64, 48, 32, 48]), cellsKept: line([64, 96, 64, 64, 64], 32),
  },
  // Surveyed trees: error in pixels (ground_trees.js). The woods go by the settled grade (groves.js GROVES).
  plants: {trees: line([16, 12, 16, 28, 28], [28, 16, 28, 40, 28])},
  // Share of the ripples drawn on open water.
  water: line([1, 1, 1, .5, .5], 1),
  // Metres to which a vertiport is drawn as itself, its lounges and chargers as models, its buildings' faces, its carriers.
  decks: {
    detail: line([8000, 8000, 8000, 3000, 3000], 1500), furniture: line([3000, 3000, 3000, 220, 220], 120),
    faces: line([12000, 12000, 12000, 6000, 6000], 2500), carriers: line([900, 900, 900, 120, 120], 120),
  },
  // Aircraft drawn as models, how many of them whole (cabin, rotors, gear), from how many pixels of width; the one that is
  // watched has a limit of its own. People drawn at once, model files fetched at once.
  aircraft: {
    models: line([40, 96, 40, 16, 16], 8), whole: line([10, 10, 10, 2, 2], 1),
    wholePixels: line([160, 160, 160, 1e6, 1e6], 1e6), watchedPixels: line([0, 0, 0, 640, 640], 420),
    people: line(44, 8), loads: line([2, 3, 2, 1, 2], 1),
  },
  // Whether a moving view carries the pictures before on, so that walls and edges do not tremble (steady_picture.js). 경량
  // needs it most: with one sample a pixel a vertiport trembled six times as much as in 고화질 (2026-12-31).
  steady: line(true, false),
  // The short exposure of a camera that flies along, and the streaks of air past it.
  trails: line([true, true, true, false, true], false), streaks: line([24, 24, 24, 8, 8], [10, 10, 10, 8, 8]),
};
// By the settled grade: texels across the painted sky, its tiles painted in one picture, whether its air is worked out for
// every pixel, and the plan of the sun's shadows (sun_shade.js SHADE_PLANS). No phone draws shadows of the city.
const SKY = {
  high: {picture: 2560, tiles: 6, perPixel: true, shade: 'high'},
  medium: {picture: 1536, tiles: 2, perPixel: true, shade: 'medium'},
  low: {picture: 1024, tiles: 1, perPixel: false, shade: 'low'},
};
const HAND_SKY_PICTURE = 1024;
// A flight room keeps two scenes: the view that is looked at and the small camera beside it. What each may keep, ground
// tiles and MiB of photo houses, is about standing on a pad and turning round, not about what is seen (drone_scene.js).
const ROOM = {tiles: line([1600, 1000], [224, 96]), memoryMB: line([1280, 640], [96, 40])};

// 고화질 on a display that falls short of thirty pictures a second (display_resolution.js `eased`). First these are drawn as
// in 자동; if that is not enough, what is far off as on a slow display, and the ground's photographs between the two
// (`least`): over the city from 300 m it is the ground that costs most, 239 pieces at 2 pixels of error and 117 at 3, 8 ms
// of a picture of 39. Its pixels, sky, shadows, woods, the aircraft that is watched, the decks and all it keeps in memory
// stay as chosen.
const EASED = [
  {from: 'auto', ground: ['error', 'haze'], city: ['error', 'shape', 'cells', 'hybrid'], plants: ['trees'], aircraft: ['models']},
  {from: 'slow', city: ['error', 'circleShare', 'infill'], plants: ['trees'], aircraft: ['models', 'whole'], least: {ground: {error: 3}}},
];

const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {for (const part of Object.values(value)) freeze(part); Object.freeze(value);}
  return value;
};
// A pair (two scenes, two widths) and a line of five are told apart by their length.
const pick = (entry, column, hand) => {
  const values = hand ? entry.hand : entry.all;
  return Array.isArray(values) && values.length === COLUMNS.length ? values[COLUMNS.indexOf(column)] : values;
};
const isLine = entry => Object.hasOwn(entry, 'all') && Object.hasOwn(entry, 'hand');
const column = (entry, name, hand) => isLine(entry) ? pick(entry, name, hand) :
  Object.fromEntries(Object.entries(entry).map(([key, part]) => [key, column(part, name, hand)]));

// 'high', 'medium' or 'low': what was chosen, and for 자동 what the display can do. `display`: a DisplayResolution, or
// anything with its `mode` and `tier`.
export function settleGrade(quality = 'auto', display = null) {
  if (GRADES.includes(quality)) return quality;
  if (display?.mode === 'efficient') return 'low';
  if (display?.mode === 'sharp') return 'high';
  return {constrained: 'low', fast: 'high'}[display?.tier] ?? 'medium';
}

const rows = new Map();
// The finished row for a choice on a display. `hand`: a phone or tablet; `scenes`: 2 in a flight room; `turns`: the view
// turns with an aircraft all the time, so nothing waits for it to rest and no edge of the picture is kept coarser.
// The same question is answered with the same object, so a layer that is handed the row it has can leave it at that.
export function detailFor(quality = 'auto', display = null, {hand = false, scenes = 1, turns = false} = {}) {
  const choice = COLUMNS.includes(quality) && quality !== 'slow' ? quality : 'auto', grade = settleGrade(choice, display);
  // The display's own lightest mode is the choice 경량; a graded display is lean only in 자동 and 균형.
  const slow = (choice === 'auto' || choice === 'medium') && display?.lean === true;
  const eased = choice === 'high' ? Math.min(EASED.length, Number(display?.eased) || 0) : 0;
  const name = slow ? 'slow' : choice, key = [name, grade, hand ? 'hand' : '', scenes, turns ? 'turns' : '', eased].join('/');
  const known = rows.get(key);
  if (known) return known;
  const row = column(TABLE, name, Boolean(hand)), sky = {...SKY[grade]};
  for (const {from, least = {}, ...parts} of EASED.slice(0, eased)) {
    for (const [part, names] of Object.entries(parts)) for (const one of names) row[part][one] = pick(TABLE[part][one], from, Boolean(hand));
    for (const [part, values] of Object.entries(least)) for (const [one, value] of Object.entries(values)) row[part][one] = Math.max(row[part][one], value);
  }
  if (hand) {sky.picture = Math.min(sky.picture, HAND_SKY_PICTURE); sky.shade = null;}
  row.sky = sky;
  row.plants = {...row.plants, woods: hand ? 'handheld' : slow || choice === 'low' ? 'low' : grade};
  row.ground.tilesBeside = 0;
  row.city = {...row.city, memoryBesideMB: 0, foveated: !turns};
  if (scenes > 1) {
    [row.ground.tiles, row.ground.tilesBeside] = pick(ROOM.tiles, name, hand);
    [row.city.memoryMB, row.city.memoryBesideMB] = pick(ROOM.memoryMB, name, hand);
  }
  row.choice = choice; row.grade = grade; row.lean = slow || choice === 'low'; row.eased = eased; row.hand = Boolean(hand);
  freeze(row);
  rows.set(key, row);
  return row;
}

// The rows by name, for what is asked without a display: DETAIL.high, DETAIL.slow, DETAIL.eased1, HAND_DETAIL.auto.
const SLOW_DISPLAY = Object.freeze({mode: 'auto', tier: 'constrained', lean: true});
const named = hand => freeze({...Object.fromEntries(COLUMNS.map(name =>
  [name, detailFor(name === 'slow' ? 'auto' : name, name === 'slow' ? SLOW_DISPLAY : null, {hand})])),
  ...Object.fromEntries(EASED.map((_, k) => ['eased' + (k + 1), detailFor('high', {mode: 'sharp', eased: k + 1}, {hand})]))});
export const DETAIL = named(false), HAND_DETAIL = named(true);
export const SKY_GRADES = freeze(SKY);
export const DETAIL_COLUMNS = COLUMNS;
