// The ground itself, drawn as a camera would have seen it on the day flown.
//
// The aerial photograph the map is made of was taken once: in some places in summer, in some in late
// autumn, under a veil that differs from sheet to sheet. Beside trees that are bare in winter its lawns
// were summer green, and from the air a mountain was a smooth dark cloth, because a photograph from
// straight above holds no relief. This stage runs in the globe's own fragment program, on the ground
// alone, and gives the photograph
//   its true white (photo_tone.js), only where it is the nation's own photograph,
//   the season's colours on what grows (season_palette.js), keeping the photograph's own light and dark,
//   the crowns of the woods, and the lit and shaded sides of the hills (terrain_relief.js),
//   rain that darkens it and snow that lies on it.
//
// The engine builds the globe's program out of a text of its own each time the globe's material is set
// (Globe.makeShadersDirty). The stage is written into that text on its way in, at the one line that lays
// the material (ground_detail.js) on the photograph. A text without that line is left as it is, and the
// ground is then drawn as before.
//
// The mesh of the ground has about as many triangles as the picture has pixels, and a graphics card works
// out every triangle in blocks of four pixels: whatever is asked of a pixel is paid for some four times.
// So the lie of the ground, its light and all that changes with the distance are worked out at the corners of
// the triangles, and a pixel is left with what only the photograph can tell it.
import {DetailMap, DETAIL_GLSL, DETAIL_MAP_SIZE} from './detail_map.js';
import {GroundGrain, GROUND_GRAIN_GLSL} from './ground_grain.js';
import {GroundPatches, PATCH} from './ground_patches.js';
import {PHOTO_BALANCE} from './photo_tone.js';
import {SEASON_PALETTE} from './season_palette.js';
import {vegetationSeason} from './ground_trees.js';
import {GROUND_GRIDS} from './ground_grids.js';
import {OverviewLand, landEye, LAND_CORNER_GLSL, LAND_GLSL} from './overview_land.js';
import {PINES} from './wood_stands.js';
import {handheld} from './memory_class.js';

export const GROUND_SURFACE = Object.freeze({
  // Where the grids the patterns are laid on start: fixed places, so that a pattern stays where it is
  // however far one flies. The nearer of them counts.
  places: GROUND_GRIDS,
  // The sheets of the photograph were not developed alike: east of Ulsan's hills a veil of blue lies on them.
  casts: Object.freeze([Object.freeze([0, 0, 0]), Object.freeze([.012, 0, -.034])]),
  // How far off single trees stand on the woods and thin out (groves.js), on a computer and on a phone, in metres,
  // where the layer of trees does not say so itself.
  trees: Object.freeze([Object.freeze([1700, 3000]), Object.freeze([850, 1500])]),
  nearM: 420,         // height above the sea below which the picture of the ground's structure is fetched
  easeMs: 900,        // another season, rain, snow or map comes in over this long
});

// The words of the engine's two texts the stage is written at.
export const GLOBE_TEXT = Object.freeze({
  corner: Object.freeze({before: 'void main()', at: 'v_normalEC = czm_normal3D * v_normalMC;'}),
  pixel: Object.freeze({
    before: 'vec4 sampleAndBlend(',
    outside: 'vec2 translation = textureCoordinateTranslationAndScale.xy;',
    sample: 'vec4 value = texture(textureToSample, textureCoordinates);',
    lay: 'color = alphaBlend(materialColor, color);',
  }),
});

const vec = values => values.map(n => n.toFixed(4)).join(', ');
const SHARED_GLSL = `
uniform vec4 u_gLook;      // the photograph is one (x), it is the nation's (y), plants follow the season (z), crowns and relief (w)
uniform vec4 u_gSky;       // wet (x), snow (y), share of the light that is the sun's own (z), the detail map is there (w)
uniform vec4 u_gNear;      // structure close to the eye (x), trees stand on the woods as far as (y) and thin out to (z), daylight (w)
`;

// At a corner of the ground's mesh.
export const GROUND_CORNER_GLSL = `
#ifdef APPLY_MATERIAL
${SHARED_GLSL}
uniform vec3 u_gSun;       // east, north, up
uniform vec3 u_gHigh;      // the grid's origin in two parts, and its east and north
uniform vec3 u_gLow;
uniform vec3 u_gEast;
uniform vec3 u_gNorth;
${LAND_CORNER_GLSL}
out vec4 v_gAt;            // the place on the grid in metres (x, y), how many metres a pixel covers (z, none where the stage has no say), how far trees have given way to canopy (w)
out vec4 v_gLie;           // tilt to the north (x), one less the cosine of the tilt (y), the light on it against level ground (z), seen at a slant (w)
void aerodtCorner(vec3 facing) {
  v_gAt = vec4(0.); v_gLie = vec4(0., 0., 1., 0.);
  aerodtLandCorner();
  if (u_gLook.x <= 0. || czm_sceneMode != czm_sceneMode3D) return;
  // Seen from the eye, on the grid's axes. The eye's own place in two parts keeps the centimetres this far from the
  // middle of the Earth.
  vec3 away = czm_inverseViewRotation * v_positionEC, up = normalize(v_positionMC * vec3(1., 1., 1.00674));
  vec3 high = czm_encodedCameraPositionMCHigh - u_gHigh, low = czm_encodedCameraPositionMCLow - u_gLow;
  vec2 site = vec2(dot(away, u_gEast), dot(away, u_gNorth))
    + vec2(dot(high, u_gEast) + dot(low, u_gEast), dot(high, u_gNorth) + dot(low, u_gNorth));

  // The lie of the ground: a tile that brings none is level.
  float level = dot(facing, up), distant = max(length(away), 1.);
  if (level <= .2) {facing = up; level = 1.;}
  vec2 tilt = vec2(dot(facing - up * level, u_gEast), dot(facing - up * level, u_gNorth));
  // The lit and the shaded sides of the hills, against level ground, which stays as photographed.
  vec3 face = normalize(vec3(tilt * smoothstep(.025, .075, length(tilt)), level));
  float lit = clamp(max(dot(face, u_gSun), 0.) / max(u_gSun.z, .12), 0., 2.4);
  float slant = 1. - clamp(-dot(up, away) / distant, 0., 1.);
  v_gLie = vec4(tilt.y, 1. - level, mix(1., sqrt(mix(1., lit, .60 * u_gSky.z)), u_gLook.w), slant * slant * slant);

  // Seen at a slant a pixel is long and narrow: between its two sides is neither a blur nor a shimmer.
  float across = 2. * distant / (czm_projection[1][1] * czm_viewport.w), towards = clamp(-dot(facing, away) / distant, .04, 1.);
  v_gAt = vec4(site, across * max(inversesqrt(towards), .3 / towards), smoothstep(u_gNear.y, u_gNear.z, distant));
}
#endif
`;

// The cases of a choice among the pictures of a tile, for as many as the program at hand has.
const PICTURES = 31;
const pictures = read => Array.from({length: PICTURES}, (_, i) => `
#if TEXTURE_UNITS > ${i}
    case ${i}: ${read(`u_dayTextures[${i}]`)} break;
#endif`).join('');

export const GROUND_SURFACE_GLSL = `
#ifdef APPLY_MATERIAL
${DETAIL_GLSL}
${SHARED_GLSL}
#ifdef AERODT_NEAR
${GROUND_GRAIN_GLSL}
#endif
uniform vec3 u_gLean;      // a third of a crown's width towards the sun (x, y), and how much that tells lit from shaded (z)
uniform vec3 u_gCast;      // what brings the eastern sheets round Ulsan to the white of the others
uniform vec3 u_gWoodA;
uniform vec3 u_gWoodB;
uniform vec3 u_gPine;
uniform vec3 u_gFloor;
uniform vec3 u_gLawn;
uniform vec3 u_gMeadow;
uniform vec3 u_gBlank;     // ground whose photograph has not come yet
uniform vec4 u_gYear;      // how bare the trees are (x), how green open fields are (z), trees that have not turned yet (w)
in vec4 v_gAt;
in vec4 v_gLie;
const vec3 GROUND_LUMA = vec3(.2126, .7152, .0722);
${LAND_GLSL}
// The pattern is a bell some .2 wide: this far up it stands the share of evergreens there is.
const float GROUND_PINES = ${PINES.from.toFixed(4)};
float aerodtRamp(float from, float to, float x) {return clamp(x * (1. / (to - from)) - from / (to - from), 0., 1.);}

// What the layers of the map leave for the stage: the photograph without its finest detail, whether there is one,
// and how far inside a place painted over in it this is (ground_patches.js).
vec3 aerodtSoft = vec3(0.);
vec3 aerodtBroad = vec3(0.); // the same for the overview (overview_land.js)
vec2 aerodtLandPixel = vec2(1.); // metres a pixel covers across and along the way it is looked at
float aerodtLandSeen = 1.;   // and a point of the screen, across: a phone has three pixels to one
float aerodtLandWide = 10.;  // metres over which the photograph's fine light and dark is told from its broad one
float aerodtLandTile = 1.;   // metres from one side of the tile to the other
float aerodtCovered = 0.;
float aerodtRise = 1.;       // how much the ground rises from this pixel to the next, in metres
float aerodtStride = 1.;     // how much of its tile a pixel is wide, squared
float aerodtScale = 1.;      // how much of its picture lies on the tile: a small part of it where it stands in for a finer one
float aerodtPatch = 0.;
float aerodtTile = 1.;       // metres from one side of the tile to the other
vec4 aerodtSlopes = vec4(0.);// how the place on the grid changes to the next pixel (x, y) and to the next row (z, w)
float aerodtRound = 0.;      // how bright the photograph is some 30 m round a place, and how blue
float aerodtBlue = 0.;
vec3 aerodtWide = vec3(0.); // the photograph some ten metres round a place close to the eye
float aerodtDrawn = 0.;      // drawn by places.js, sharp by itself and in the colours things have
int aerodtNext = -1, aerodtTop = -1; // the picture at hand, and the uppermost one that is seen here
// The pictures of a tile can only be named one by one. Every reading of the one that is seen goes through this place in
// the program, in a loop where there are several: each time it is written out costs the graphics driver a tenth of a second.
vec3 aerodtPick(vec2 at, float lod) {
  vec3 value = vec3(0.);
  switch (aerodtTop) {${pictures(layer => `value = textureLod(${layer}, at, lod).rgb;`)}
  }
  return value;
}
float aerodtDots() {
  int size = 0;
  switch (aerodtTop) {${pictures(layer => `size = textureSize(${layer}, 0).x;`)}
  }
  return float(size);
}
#ifdef AERODT_NEAR
void aerodtFour(vec2 p, vec2 q, vec2 r, vec2 s, vec2 lod, out vec3 a, out vec3 b, out vec3 c, out vec3 d) {
  a = b = c = d = vec3(0.);
  for (int i = 0; i < 4; i++) {
    vec3 value = aerodtPick(i == 0 ? p : i == 1 ? q : i == 2 ? r : s, i < 2 ? lod.x : lod.y);
    if (i == 0) a = value; else if (i == 1) b = value; else if (i == 2) c = value; else d = value;
  }
}
// Close to the eye one dot of the photograph covers many pixels, and a kerb is a smear as wide as a car. Where two
// surfaces meet, the picture is read well inside each of them, and the place between them where one turns into the
// other becomes a border again: as sharp as a pixel allows, and as ragged as ground is.
vec3 aerodtEdge(vec2 at, vec2 metre, vec3 value, float keen, inout vec3 soft) {
  vec2 ragged = vec2(textureGrad(u_grainMap, v_gAt.xy / 3.7, aerodtSlopes.xy / 3.7, aerodtSlopes.zw / 3.7).g, textureGrad(u_grainMap, v_gAt.yx / 4.3, aerodtSlopes.yx / 4.3, aerodtSlopes.wz / 4.3).b) - .5;
  float reach = max(.46, 1.1 / (256. * metre.x));
  at += ragged * metre * reach * 1.1;
  vec2 one = metre * reach;
  vec3 a, b, c, d;
  aerodtFour(at - .5 * one, at + vec2(.5, -.5) * one, at + vec2(-.5, .5) * one, at + .5 * one, vec2(0.), a, b, c, d);
  vec4 light = vec4(dot(a, GROUND_LUMA), dot(b, GROUND_LUMA), dot(c, GROUND_LUMA), dot(d, GROUND_LUMA));
  vec2 rise = vec2(light.y + light.w - light.x - light.z, light.z + light.w - light.x - light.y);
  float steep = length(rise);
  vec2 way = rise / max(steep, 1e-4) * one;
  vec3 low, high, under, over;
  aerodtFour(at - way, at + way, at - 2.2 * way, at + 2.2 * way, vec2(.5, 2.), low, high, under, over);
  vec3 apart = high - low, middle = .25 * (a + b + c + d);
  float wide = clamp(.55 * v_gAt.z / reach, .07, .5), border = smoothstep(.5 - wide, .5 + wide, dot(middle - low, apart) / (dot(apart, apart) + 1e-4));
  // A painted line has no two sides: what is brighter or darker than both stays as it is.
  float here = dot(middle, GROUND_LUMA), most = max(dot(low, GROUND_LUMA), dot(high, GROUND_LUMA)), least = min(dot(low, GROUND_LUMA), dot(high, GROUND_LUMA));
  keen *= smoothstep(.018, .065, steep) * (1. - smoothstep(0., .04, max(here - most, least - here)));
  soft = mix(soft, mix(under, over, border), keen);
  return mix(value, mix(low, high, border), keen);
}
#endif
// One picture of the tile, as the engine lays it over those under it. Up to a dozen lie on a tile and this is written
// out for each of them, so it only notes which one is seen: what it is made of is asked of that one alone (aerodtPhoto).
// With the whole of it written out a dozen times the graphics driver took 4 to 20 s for a program, on every core.
vec2 aerodtAt = vec2(0.);
vec3 aerodtPlain = vec3(0.);
float aerodtShare = 0.;
vec4 aerodtLayer(vec2 at, vec4 value, float share, vec2 scale) {
  if (value.a > 0. && value.a < .985 && distance(value.rgb, vec3(${vec(PATCH.colour.map(v => v / 255))})) < .006) {
    aerodtPatch = mix(aerodtPatch, value.a / ${(PATCH.most / 255).toFixed(4)}, share);
    return vec4(0.);
  }
  float covers = value.a * share;
  aerodtShare *= 1. - covers;
  if (covers >= .5) {aerodtTop = aerodtNext; aerodtAt = at; aerodtPlain = value.rgb; aerodtShare = covers;}
  aerodtScale = mix(aerodtScale, scale.x, covers);
  aerodtCovered = max(aerodtCovered, covers);
  aerodtPatch *= 1. - covers;
  return value;
}
// What the engine does to the colours of the picture that is seen, once more.
vec3 aerodtTone(vec3 color) {
#ifdef APPLY_GAMMA
  color = pow(color, vec3(u_dayTextureOneOverGamma[aerodtTop]));
#else
  color = czm_gammaCorrect(color);
#endif
#ifdef APPLY_BRIGHTNESS
  color *= u_dayTextureBrightness[aerodtTop];
#endif
#ifdef APPLY_CONTRAST
  color = mix(vec3(.5), color, u_dayTextureContrast[aerodtTop]);
#endif
#ifdef APPLY_HUE
  color = czm_hue(color, u_dayTextureHue[aerodtTop]);
#endif
#ifdef APPLY_SATURATION
  color = czm_saturation(color, u_dayTextureSaturation[aerodtTop]);
#endif
  return color;
}
vec4 aerodtPhoto(vec4 photo) {
  if (aerodtTop < 0) return photo;
  vec2 at = aerodtAt;
  vec3 value = aerodtPlain;
  if (u_landLook.x > 0.) {
    float dots = aerodtLandTile / (256. * aerodtScale);
    vec3 calm = vec3(0.);
    for (int i = 0; i < 2; i++) {
      vec3 some = aerodtPick(at, log2((i == 0 ? aerodtLandWide : 3. * aerodtLandSeen) / dots));
      if (i == 0) aerodtBroad = some; else calm = some;
    }
    value = aerodtEven(value, calm, dots, aerodtLandSeen);
  }
  if (u_landLook.x < 1.) {
    // The colour of a JPEG is stored in blocks of sixteen pixels, so what a place is must be asked of a softer
    // picture: asked of the sharp one, lawns came out in squares.
    vec3 far = vec3(0.);
    for (int i = 0; i < 3; i++) {
      vec3 some = aerodtPick(at, i == 0 ? 3. : i == 1 ? 5. : 6.);
      if (i == 0) aerodtSoft = some; else if (i == 1) aerodtWide = some; else far = some;
    }
    aerodtDrawn = step(400., aerodtDots());
#ifdef AERODT_NEAR
    float keen = (1. - aerodtRamp(.11, .32, v_gAt.z)) * u_gNear.x * (1. - aerodtDrawn);
    if (keen > .02) value = aerodtEdge(at, vec2(aerodtScale) / aerodtTile, value, keen, aerodtSoft);
#endif
    aerodtRound = dot(far, GROUND_LUMA); aerodtBlue = far.b / (far.r + .01);
  }
  return vec4(photo.rgb + (aerodtTone(value) - aerodtTone(aerodtPlain)) * aerodtShare, photo.a);
}
// The balance of photo_tone.js. Its shoulder, an exponential there, is a parabola here: the same within one part in a hundred.
vec3 aerodtBalance(vec3 photo) {
  vec3 c = clamp(photo * vec3(${PHOTO_BALANCE.gain.map(n => n.toFixed(3)).join(', ')}) + vec3(${PHOTO_BALANCE.lift.map(n => n.toFixed(3)).join(', ')}), 0., 1.133);
  vec3 over = max(c - .8, vec3(0.));
  return c - 1.5 * over * over;
}
// What the ground is uneven by: stands and clearings of some 200 m (x, y), of 60 and 25 m (z, w), laid on turned grids
// of different lengths so that no repeat shows, and the grain of open ground.
vec4 aerodtStands(float pixel) {
  return (vec4(detailAt(mat2(.83, .557, -.557, .83) * v_gAt.xy, 5200., pixel).rb, detailAt(v_gAt.xy + 77., 1270., pixel).gb) - .5) * u_gSky.w;
}
float aerodtGrain(float pixel) {return (detailAt(v_gAt.xy, 33., pixel).b - .5) * u_gSky.w;}

// Most of what is on the screen is city, and most of the city's ground is hidden by houses drawn after it. So what a
// place is comes first, out of the photograph alone, and what each kind of ground needs besides is worked out behind
// a question. Every such part reads a pattern of its own: a part that reads none is worked out for every pixel by the
// compilers of Windows, whatever the answer.
vec4 aerodtNearby(vec4 photo) {
  float land = 1. - aerodtWater, pixel = v_gAt.z, afloat = 0.;
  if (pixel <= 0.) return photo;
  // Streets and yards beside a river lie as low as the river: at its level only what looks like
  // water, dark and bluish and so all round, is left as water.
  if (land < 1. && aerodtCovered >= .5) {
    float light = dot(aerodtSoft, GROUND_LUMA);
    float deep = aerodtRamp(1.22, 1.50, aerodtSoft.b / (aerodtSoft.r + .01)) * (1. - aerodtRamp(.30, .42, light))
      * (1. - aerodtRamp(.17, .25, aerodtRound)) * (1. - aerodtRamp(.10, .20, (aerodtSoft.g - aerodtSoft.b) / (aerodtSoft.g + .02)));
    // And so are boats and landing stages: bright, with the blue of a river all round.
    afloat = aerodtWater * aerodtRamp(.48, .58, dot(photo.rgb, GROUND_LUMA)) * (1. - aerodtRamp(.43, .52, aerodtRound));
    land = 1. - max(aerodtWater * deep, afloat * aerodtRamp(1.22, 1.36, aerodtBlue));
  }
  if (land <= .004) return photo;
  if (aerodtCovered < .5) return vec4(mix(photo.rgb, u_gBlank * v_gLie.z, land), photo.a);
  vec2 site = v_gAt.xy;
  vec3 sheet = u_gCast * aerodtRamp(-12000., -2500., site.x), p = clamp(photo.rgb + sheet, 0., 1.), s = clamp(aerodtSoft + sheet, 0., 1.), water = photo.rgb;
  float l = dot(p, GROUND_LUMA), ls = dot(s, GROUND_LUMA), there = 0.;
  if (aerodtPatch > .3) {
    // Open grassland where the photograph was painted over, its edge as uneven as any, with weeds and worn ground in it.
    float grass = aerodtGrain(pixel);
    vec4 stands = aerodtStands(pixel);
    there = smoothstep(-5., 5., (aerodtPatch - .5) * ${(2 * PATCH.reachM).toFixed(1)} + 5. + 16. * stands.w + 9. * grass);
    vec3 field = vec3(.352, .404, .280) * (.90 + .30 * stands.y + .30 * stands.z);
    s = mix(s, field, there);
    p = mix(p, field * (1. + .34 * grass) * mix(1.04, .86, smoothstep(-.14, .20, .8 * stands.w + .24 * grass)), there);
    l = dot(p, GROUND_LUMA); ls = dot(s, GROUND_LUMA);
  }
  if (s.b - s.r > .14) {
    // Far out the photograph has no sea: squares of one blue stand there in its place, and at the smaller scales
    // other blues as smooth as that one. Nothing on land is so blue and so even over hundreds of metres.
    float none = max(1. - smoothstep(.020, .045, distance(s, vec3(.231, .323, .440))),
      aerodtRamp(12., 30., pixel) * aerodtRamp(.14, .20, s.b - s.r) * (1. - aerodtRamp(.03, .08, distance(p, s))));
    vec3 sea = vec3(.165, .300, .292) * (1. + .10 * (detailAt(site, 9000., pixel).b - .5));
    p = mix(p, sea, none); s = mix(s, sea, none); water = mix(water, sea, none); land *= 1. - none;
    l = dot(p, GROUND_LUMA); ls = dot(s, GROUND_LUMA);
  }

  // What grows takes the blue out of the light; what is green besides has little red. Bright and strongly
  // green at once is paint or artificial turf, which no season changes.
  float over = 1. / (s.g + .02), yellow = (s.g - s.b) * over, red = s.r * over, ruddy = aerodtRamp(.80, .95, red);
  float leaf = max(max(aerodtRamp(.17, .27, yellow), aerodtRamp(.10, .18, yellow) * (1. - aerodtRamp(.50, .62, red))) * (1. - ruddy) * (1. - aerodtRamp(.26, .40, ls) * (1. - aerodtRamp(.52, .66, red))), there);
  float dry = aerodtRamp(.20, .30, yellow) * ruddy * (1. - there);
  // Soil, sand and gravel are warm and hardly green; concrete is as bright and far less yellow.
  float bare = aerodtRamp(.115, .165, yellow) * aerodtRamp(.82, .92, red) * aerodtRamp(.15, .30, l) * (1. - there) * (1. - aerodtDrawn);
  // On a hillside whatever is not bright is wooded, in whichever month it was photographed; and so is what stays
  // dark in a picture too coarse to hold the shadow of a house.
  float dark = aerodtRamp(6., 13., pixel) * (1. - aerodtRamp(.13, .23, l)) * aerodtRamp(.02, .09, yellow), hill = aerodtRamp(.010, .026, v_gLie.y);
  float wood = max(max(leaf * (1. - aerodtRamp(.20, .33, ls)), dark), hill * (1. - aerodtRamp(.34, .50, ls) * (1. - leaf))) * (1. - there);
  // What a tower took the sun from on the day of the photograph is as dark as a wood, but bluer, and lies among brighter things.
  float shadow = max(1. - aerodtRamp(.17, .31, ls), (1. - aerodtRamp(.14, .29, l)) * aerodtRamp(.22, .30, ls)) * aerodtRamp(.2, .5, 3. * (.17 - (s.g - s.b + sheet.b) * over) + 4. * (aerodtRound - .22))
    * (1. - hill) * (1. - there) * (1. - aerodtDrawn) * u_gLook.y;
  wood *= 1. - shadow; leaf *= 1. - shadow;
  float turf = min(leaf + dry * u_gYear.z * (1. - aerodtRamp(.46, .58, ls)), 1.) * (1. - wood), rough = 1., crowns = .50, ever = 0., tuft = 0.;

#ifdef AERODT_NEAR
  float close = (1. - aerodtRamp(.15, .55, pixel)) * u_gNear.x * (1. - afloat);
  if (close > .01) {
    // Close to the eye the squares of colour in the picture itself would show: its light stays, its colour is softened.
    p = mix(p, max(s + (l - ls), vec3(0.)), .85 * close);
    // And the photograph is a smear: blades and tufts, leaves on the floor of a wood, clods and stones, the grit of asphalt,
    // the joints of a pavement. Each in three sizes on turned grids, so that none repeats.
    const mat2 TURN = mat2(.83, .557, -.557, .83);
    vec2 turned = TURN * site;
    vec4 along = vec4(TURN * aerodtSlopes.xy, TURN * aerodtSlopes.zw);
    vec4 fine = grainAt(turned, 2.9, along), wide = grainAt(site, 10.7, aerodtSlopes), broad = grainAt(turned.yx, 41., along.yxwz);
    float worn = detailAt(turned + 9., 23., pixel).b - .5, soil = bare * (1. - turf) * (1. - wood), hard = (1. - max(leaf, soil)) * (1. - .8 * dry) * (1. - wood);
    float green = .95 * fine.g + 1.15 * wide.g + .85 * broad.g + .35 * worn;
    float leaves = .75 * fine.b + .70 * wide.b + .55 * wide.g + .6 * broad.g;
    float earth = (.56 * fine.b + .48 * wide.b + .42 * broad.b) * (1. + 1.6 * worn) + .24 * worn;
    float stone = .30 * fine.a + .26 * wide.a + .22 * broad.a + .20 * worn + .30 * smoothstep(.44, .58, ls) * grainAt(site, 1.63, 1.7 * aerodtSlopes).r;
    rough = 1. + close * mix(mix(mix(green, earth, soil), leaves, wood), stone, hard);
    tuft = close * green;
  }
#endif

  // In the dark the veil is thinner than the balance takes it for: taken off whole, shadows went black. And what is
  // dark all round, a pond or the lee of a tower, still has a little of the sky on it.
  vec3 shine = mix(vec3(.110, .145, .180), vec3(.162, .142, .116), aerodtRamp(.001, .005, v_gLie.y));
  vec3 colour = mix(mix(vec3(l), p, .5) + shine * (1. - aerodtRamp(.05, .15, ls)), aerodtBalance(p), aerodtRamp(.04, .22, l));
  colour = mix(p, colour, u_gLook.y);
  if (shadow > .004) {
    // The program throws its own shadows: the photograph's are brought up to the dull light of ground beside them, with all
    // that can be made out in them.
    float seen = clamp((l + .02) / (ls + .02), .66, 1.9);
    colour = mix(colour, (vec3(.360, .361, .364) + .22 * (colour - dot(colour, GROUND_LUMA))) * seen, shadow * aerodtRamp(-1., 1., 40. - pixel));
  }
#ifdef AERODT_NEAR
  if (close > .01 && aerodtDrawn < .5) {
    // Cars, their shadows and other small dark or white things of that day lie flat on open ground: they take the colour round them.
    vec3 round = clamp(aerodtWide + sheet, 0., 1.);
    float lw = dot(round, GROUND_LUMA), stain = max((1. - aerodtRamp(.22, .35, l)) * aerodtRamp(.28, .37, lw), .8 * aerodtRamp(.09, .20, ls - lw) * aerodtRamp(.50, .62, ls));
    stain *= close * (1. - max(leaf, wood)) * (1. - hill) * u_gLook.y;
    round = aerodtBalance(round);
    colour = mix(colour, mix(vec3(dot(round, GROUND_LUMA)), round, .6) * (.93 + .5 * (l - ls)), .94 * stain);
  }
#endif
  // What stands on the roofs of the photograph lies on the ground round the houses that are drawn: blue and green paint is
  // made dull there, and white is no brighter than concrete. From afar it is the colour of the town.
  float tone = dot(colour, GROUND_LUMA), town = (1. - aerodtRamp(1.4, 5., pixel)) * (1. - max(leaf, wood)) * u_gLook.y, teal = max(max(min(colour.g, colour.b), .7 * colour.b + .3 * colour.r), .9 * colour.g + .1 * colour.r) - colour.r;
  colour = mix(colour, vec3(tone), town * max(.84 * aerodtRamp(.012, .075, teal) * (1. - aerodtDrawn * aerodtRamp(.10, .16, teal)), .6 * (1. - aerodtRamp(.13, .30, tone)) * (1. - dry)));
  colour *= 1. - town * (1. - aerodtDrawn) * (1. - afloat) * .66 * max(tone - .57, 0.) / max(tone, .01);
  if (bare > .01) {
    // Soil dries to a pale grey brown and stays below concrete; where it is damp or trodden it is darker.
    vec4 stands = aerodtStands(pixel);
    float damp = aerodtRamp(-.02, .20, .55 * stands.w + .5 * stands.z + .45 * aerodtGrain(pixel));
    float light = tone - .60 * max(tone - .43, 0.);
    colour = mix(colour, light * (1. - .17 * damp) * mix(vec3(1.095, .990, .825), colour / max(tone, .01), .20), bare * (1. - turf));
  }
  colour *= rough;

  if (max(wood, turf) > .01) {
    vec4 stands = aerodtStands(pixel);
    vec2 broad = stands.xy, other = stands.zw;
    // The photograph's own light and dark stay; how dark a whole sheet was exposed does not.
    float exposed = min((mix(l, ls, .25) + .03) * inversesqrt(ls + .03), 1.2) * rough;
    if (wood > .01) {
      // Each crown is lit on the side towards the sun; beyond the eye's reach they are one cloth again, and where
      // trees stand the crowns are theirs.
      float seen = aerodtRamp(.05, .40, pixel) * (1. - aerodtRamp(5.5, 11., pixel)) * u_gLook.w * v_gAt.w, body = -.05, lean = 0.;
      if (seen > .004) {
        float fine = log2(max(1., pixel * ${(DETAIL_MAP_SIZE / 104).toFixed(3)})), crown = textureLod(u_detailMap, site / 104., fine).a;
        lean = crown - textureLod(u_detailMap, (site + u_gLean.xy) / 104., fine).a;
        body = mix(body, max(crown, .94 * textureLod(u_detailMap, mat2(.01, .00671, -.00671, .01) * site, fine + .32).a) - .60, aerodtRamp(0., .12, seen));
      }
      crowns = .55 + body;
      // From further off it is groups of trees that rise out of a wood, some thirty metres wide, with hollows between them.
      float groups = aerodtRamp(.8, 3.2, pixel) * (1. - aerodtRamp(18., 34., pixel)) * u_gLook.w * v_gAt.w, mass = 0., side = 0.;
      if (groups > .004) {
        float fine = log2(max(1., pixel * ${(DETAIL_MAP_SIZE / 421).toFixed(3)})), high = textureLod(u_detailMap, mat2(.00211, .00109, -.00109, .00211) * site, fine).a;
        side = high - textureLod(u_detailMap, mat2(.00211, .00109, -.00109, .00211) * (site + 3.6 * u_gLean.xy), fine).a;
        mass = (high - .55) * groups; side *= groups;
      }
      // Pines hold the dry ridges and the sunny sides, in stands of every size, single ones along their edges.
      ever = mix(.34, aerodtRamp(-${PINES.soft}, ${PINES.soft}, ${PINES.broad[0]} * broad.x + ${PINES.broad[1]} * broad.y + ${PINES.other} * other.y + .30 * body + .07 * mass + ${PINES.north.toFixed(2)} * v_gLie.x - GROUND_PINES), u_gSky.w);
      float twigs = u_gYear.x * (1. - ever);
      vec3 woods = mix(u_gWoodA, u_gWoodB, clamp(.5 + 1.5 * other.x + .9 * other.y + body, 0., 1.));
      // In autumn some have not turned yet.
      woods = mix(woods, vec3(.4385, .4493, .2801), u_gYear.w * aerodtRamp(-.02, .16, other.y - .6 * broad.y));
      // Leaves that stay on are darker than twigs and dead leaves in the same light.
      woods = mix(woods, u_gPine * .84, ever * .76);
      // Where trees stand on it this is the floor under them; beyond them it is the canopy itself. Through bare twigs
      // the leaves on the floor shine: a haze of grey and brown, not bodies with a shaded side.
      woods = mix(woods, u_gFloor, max(.6 * (1. - v_gAt.w), .45 * twigs * seen * (1. - aerodtRamp(.42, .74, crowns))));
      woods *= exposed * 1.99 * (1. + seen * mix(1., .36, twigs) * (.86 * (body - .05) + u_gLean.z * lean) + mix(.20, .42, ever) * mass + .34 * u_gLean.z * side + .20 * other.y + .16 * broad.x);
      colour = mix(colour, woods, wood * u_gLook.z);
    }
    // Lawns and rough grass, never one flat green. Bare fields green over while things grow.
    if (turf > .01) {
      vec3 lawns = mix(u_gLawn, u_gMeadow, aerodtRamp(-.14, .18, .6 * other.x + .5 * broad.y + .35 * tuft));
      colour = mix(colour, lawns * (exposed * 1.54 * (1. + .26 * aerodtGrain(pixel) + .20 * other.y)), turf * u_gLook.z);
    }
  }
  // Until the photograph of a place has come, one of a far smaller scale is stretched over it: a murk of dark and pale
  // clouds. Dots both many pixels and many metres wide give it away, and it is drawn as calm open land.
  float dots = inversesqrt(65536. * aerodtScale * aerodtScale * aerodtStride + 1e-6);
  colour = mix(colour, u_gBlank, .82 * aerodtRamp(5., 14., dots) * aerodtRamp(2.5, 5., pixel * dots));
  colour *= v_gLie.z;

  // Rain: what drinks it goes dark, straw loses its gold under a grey sky, and stone deepens; a pavement shows a little of the sky at a slant.
  if (u_gSky.x > 0.) {
    float wet = smoothstep(0., .36, u_gSky.x), hard = (1. - leaf) * (1. - .8 * dry) * (1. - wood);
    colour = max(mix(vec3(dot(colour, GROUND_LUMA)), colour, 1. + wet * mix(-.24, .14, hard)), vec3(0.))
      * (1. - wet * mix(vec3(.27, .235, .24), vec3(.37, .335, .30), hard));
    colour += mix(vec3(.035, .060, .095), vec3(.60, .64, .69), u_gNear.w)
      * (hard * wet * (1. - hill) * (.025 + (.10 + .20 * aerodtRamp(-.12, .22, .5 * aerodtStands(pixel).w + .5 * aerodtGrain(pixel))) * v_gLie.w));
  }
  // Snow: thick on open ground, thin where people and cars keep it down, longer on the shaded side,
  // none on steep rock. In a wood it lies between the crowns.
  if (u_gSky.y > 0.) {
    float snow = smoothstep(.02, .62, u_gSky.y), deep = smoothstep(.72, .97, u_gSky.y), drift = .5 + dot(aerodtStands(pixel).zy, vec2(.9, .7)) + .5 * aerodtGrain(pixel), hard = (1. - leaf) * (1. - .8 * dry) * (1. - wood);
    // What is darkest of all is asphalt in use, or a stream that no map of the waters has: both stay open until a heavy fall.
    // A pixel of the wide map holds streets, yards and roofs at once: half of a town is white there, and no part of it bare.
    float wide = aerodtRamp(8., 40., pixel), open = hard * (1. - wide) * (1. - aerodtRamp(.30, .40, ls));
    float hold = mix(1.22, mix(mix(mix(.30, .86, aerodtRamp(.42, .62, ls)), .06, open), .50, wide), hard) + .5 * v_gLie.x - 1.4 * aerodtRamp(.09, .26, v_gLie.y) * (1. - .5 * wood) + .55 * deep * (hard - open * .08);
    // A flurry leaves a dust in the hollows first.
    float cover = smoothstep(0., .34, snow * (.5 + .5 * snow) * hold - .62 * drift);
    // On the wide map the river goes on where the map of the waters ends, and the sea begins: both are level as no land
    // is, where the corners of the mesh stand closer than the river is wide, and the sea has its colour.
    if (pixel > 8.) {
      float still = (1. - aerodtRamp(.00004, .00015, aerodtRise / pixel)) * (1. - aerodtRamp(18000., 26000., pixel * inversesqrt(aerodtStride)));
      float teal = aerodtRamp(.02, .05, s.g - s.r) * (1. - aerodtRamp(.16, .26, yellow)) * (1. - hill);
      cover *= 1. - aerodtRamp(8., 24., pixel) * max(still, teal);
    }
    vec3 white = mix(vec3(.206, .256, .344), vec3(.865, .900, .932), u_gNear.w) * (clamp(.84 + .5 * (l - .25), .70, 1.06) * v_gLie.z);
    float among = mix(1., mix(.80, .22, aerodtRamp(.42, .78, crowns)) * mix(1., .55, ever), wood);
    colour = mix(colour, white, cover * mix(among, 1., .35 * deep));
  }
  return vec4(mix(water, clamp(colour, 0., 1.), land), photo.a);
}
// The ground as it is near by, or as it is seen from high above (overview_land.js), or on the way between the two.
vec4 aerodtGround(vec4 photo) {
  vec4 ground = photo;
  if (u_landLook.x < 1.) ground = aerodtNearby(photo);
  if (u_landLook.x > 0.) ground.rgb = mix(ground.rgb, aerodtOverland(photo.rgb, aerodtBroad, aerodtCovered, aerodtLandPixel, aerodtLandSeen, aerodtLandWide, aerodtLandTile / (256. * aerodtScale), v_gLie.w), u_landLook.x);
  return ground;
}
#endif
`;

const once = (text, words) => Object.values(words).every(word => text.split(word).length === 2);
// The engine's text for the corners of the mesh with the stage in it, or null where it is not the text this was written for.
export function groundCornerProgram(text) {
  const {corner} = GLOBE_TEXT;
  if (typeof text !== 'string' || text.includes('aerodtCorner(') || !once(text, corner)) return null;
  return text.replace(corner.before, () => GROUND_CORNER_GLSL + corner.before).replace(corner.at, () => `${corner.at}
#ifdef APPLY_MATERIAL
    aerodtCorner(v_normalMC);
#endif`);
}
// The same for a pixel. `near`: with the structure of the ground close to the eye, which a phone does without.
// Several pictures lie on a tile, and most of them on another part of it than the pixel at hand: those are now
// left at once, where the engine read and blended each of them with a weight of nothing. All slopes are taken before
// that, on every pixel; the coordinates as the corners gave them, since the engine holds its own at the rim of a tile.
export function groundProgram(text, {near = true} = {}) {
  const {pixel} = GLOBE_TEXT;
  if (typeof text !== 'string' || text.includes('aerodtGround(') || !once(text, pixel)) return null;
  return text
    .replace(pixel.before, () => (near ? '\n#define AERODT_NEAR\n' : '') + GROUND_SURFACE_GLSL + pixel.before)
    .replace(pixel.outside, () => `vec2 aerodtDx = dFdx(tileTextureCoordinates), aerodtDy = dFdy(tileTextureCoordinates);
#ifdef APPLY_MATERIAL
    aerodtNext++;
#endif
    if (textureAlpha <= 0.0) return previousColor;
    ${pixel.outside}`)
    .replace(pixel.sample, () => `vec4 value = textureGrad(textureToSample, textureCoordinates, aerodtDx * scale, aerodtDy * scale);
#ifdef APPLY_MATERIAL
    value = aerodtLayer(textureCoordinates, value, clamp(textureAlpha, 0.0, 1.0), scale);
#endif`)
    .replace(pixel.lay, () => `vec2 aerodtAcross = dFdx(v_textureCoordinates.xy), aerodtDown = dFdy(v_textureCoordinates.xy);
    aerodtRise = fwidth(v_height);
    aerodtStride = max(dot(aerodtAcross, aerodtAcross), dot(aerodtDown, aerodtDown));
    aerodtSlopes = vec4(dFdx(v_gAt.xy), dFdy(v_gAt.xy));
    aerodtTile = clamp(sqrt(dot(aerodtSlopes, aerodtSlopes) / max(dot(aerodtAcross, aerodtAcross) + dot(aerodtDown, aerodtDown), 1e-16)), 20.0, 1e6);
    vec2 aerodtEast = dFdx(v_landAt), aerodtSouth = dFdy(v_landAt);
    aerodtLandPixel = vec2(length(aerodtEast), length(aerodtSouth));
    aerodtLandTile = max(aerodtLandPixel.x, aerodtLandPixel.y) / sqrt(aerodtStride + 1e-16);
    aerodtLandPixel = vec2(min(aerodtLandPixel.x, aerodtLandPixel.y), max(aerodtLandPixel.x, aerodtLandPixel.y)) + 1e-3;
    aerodtLandSeen = aerodtLandPixel.x * czm_pixelRatio;
    aerodtLandWide = 10. * aerodtLandSeen;
    color = aerodtGround(aerodtPhoto(color));
    ${pixel.lay}`);
}

// Layers painted in the photograph's own colours where it lacks something: they are seen as a part of it.
const PAINTED = new Set(['ground_patch', 'surroundings']);

const HELD = Symbol('aerodtGroundProgram'), CORNER = 'baseVertexShaderSource', PIXEL = 'baseFragmentShaderSource';
// Every text the globe is given from here on has the stage written into it. Returns how to stop.
function writeInto(globe, options) {
  const set = globe?._surfaceShaderSet;
  if (!set || typeof set !== 'object') return () => {};
  if (set[HELD]) {set[HELD].users++; return () => release(set);}
  const state = set[HELD] = {users: 1, corner: false, [CORNER]: set[CORNER], [PIXEL]: set[PIXEL]};
  const written = (source, into) => {
    const texts = source?.sources;
    let done = false;
    if (Array.isArray(texts)) for (let i = 0; i < texts.length; i++) {
      const text = into(texts[i]);
      if (text) {texts[i] = text; done = true;}
    }
    return done;
  };
  const hold = (name, set2) => Object.defineProperty(set, name, {configurable: true, enumerable: true, get: () => state[name], set: set2});
  // The engine hands over the corners' text first. What the pixels read comes from there, so neither goes without the other.
  hold(CORNER, source => {state.corner = written(source, groundCornerProgram); state[CORNER] = source;});
  hold(PIXEL, source => {if (state.corner) written(source, text => groundProgram(text, options)); state[PIXEL] = source;});
  return () => release(set);
}
function release(set) {
  const state = set[HELD];
  if (!state || --state.users > 0) return;
  delete set[HELD];
  for (const name of [CORNER, PIXEL]) Object.defineProperty(set, name, {configurable: true, enumerable: true, writable: true, value: state[name]});
}

// From afar a wood is its leaves and the shade between them together: a duller colour than one sunlit crown.
const YEAR = Object.freeze({
  spring: {bare: .2, strong: .62, fields: .45, green: 0}, summer: {bare: 0, strong: .80, fields: .75, green: 0},
  autumn: {bare: .2, strong: .72, fields: .1, green: .55}, winter: {bare: 1, strong: .80, fields: 0, green: 0},
});
// Ground whose photograph is still on its way is calm and light, with a little of the season's meadows in it.
const BLANK = Object.freeze([142, 144, 134]);
const colour = value => value.map(v => v / 255);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export class GroundSurface {
  constructor(C, viewer, {phone = handheld(), now = () => performance.now()} = {}) {
    Object.assign(this, {C, viewer, phone, now});
    const vector = (x = 0, y = 0, z = 0) => new C.Cartesian3(x, y, z);
    const four = (x = 0, y = 0, z = 0, w = 0) => C.Cartesian4 ? new C.Cartesian4(x, y, z, w) : {x, y, z, w};
    this.values = {
      u_gLook: four(), u_gSky: four(0, 0, 1, 0), u_gNear: four(0, -2, -1, 1), u_gSun: vector(.4, -.5, .76), u_gLean: vector(1.4, -1.7, .7), u_gCast: vector(),
      u_gWoodA: vector(), u_gWoodB: vector(), u_gPine: vector(), u_gFloor: vector(), u_gLawn: vector(), u_gMeadow: vector(), u_gBlank: vector(), u_gYear: four(0, 0, 0, 0),
      u_gHigh: vector(), u_gLow: vector(), u_gEast: vector(), u_gNorth: vector(),
    };
    this.wanted = {wet: 0, snow: 0, sun: 1, day: 1};
    this.detail = new DetailMap(C, viewer.scene ?? {});
    this.grain = phone ? null : new GroundGrain(C, viewer.scene ?? {});
    this.land = new OverviewLand(C, viewer.scene ?? {}, {phone});
  }

  // The uniforms have to be on the material before the globe is given it: each tile's own are joined with
  // them as they stand then. Returns how many pictures the stage reads.
  attach(material) {
    const uniforms = material?._uniforms;
    if (!uniforms || !this.viewer.scene?.globe?._surfaceShaderSet) return 0;
    for (const name of Object.keys(this.values)) uniforms[name] = () => this.values[name];
    Object.assign(uniforms, this.detail.uniforms, this.grain?.uniforms, this.land.uniforms);
    this.stopWriting = writeInto(this.viewer.scene.globe, {near: Boolean(this.grain)});
    this.detail.load();
    this.stopFrame = this.viewer.scene.preUpdate?.addEventListener?.(() => this.update());
    this.update();
    return this.grain ? 3 : 2;
  }

  // The light and the weather of the scene's look (scene_look.js lookParameters).
  setLight(parameters) {
    const vector = parameters?.light?.vector, sun = this.values.u_gSun;
    if (Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite)) {
      const length = Math.hypot(...vector) || 1;
      sun.x = vector[0] / length; sun.y = vector[1] / length; sun.z = vector[2] / length;
    }
    const share = value => Number.isFinite(value) ? clamp(value, 0, 1) : 0;
    this.wanted.wet = share(parameters?.precipitation?.rain);
    this.wanted.snow = share(parameters?.precipitation?.snow);
    this.wanted.sun = Number.isFinite(parameters?.light?.direct) ? share(parameters.light.direct) : 1;
    this.wanted.day = Number.isFinite(parameters?.tones?.daylight) ? share(parameters.tones.daylight) : 1;
    this.land.setLight(parameters, sun);
  }

  // What lies on top of the globe: a photograph, and whose, or a drawn map, which keeps its own inks.
  photograph() {
    const layers = this.viewer.imageryLayers;
    let photo = 0, nation = 0;
    for (let i = 0; i < (layers?.length ?? 0); i++) {
      const layer = layers.get(i), alpha = Number.isFinite(layer?.alpha) ? layer.alpha : 1;
      if (!layer || layer.show === false || !(alpha > 0) || PAINTED.has(layer.aerodtRole)) continue;
      if (layer.aerodtRole === 'vworld') {
        // Hybrid lettering is laid over the photograph; a line map hides it.
        if (layer.aerodtPhoto === true) {photo = 1; nation = nation * (1 - alpha) + alpha;}
        else if (!photo || !nation) {photo = 0; nation = 0;}
      } else if (layer.aerodtRole === 'world_imagery' || layer.aerodtPhoto === true) {photo = 1; nation *= 1 - alpha;}
    }
    return {photo, nation};
  }

  place() {
    const {C, values} = this, at = this.viewer.camera?.positionCartographic;
    if (!at || !C.Transforms?.eastNorthUpToFixedFrame) return;
    const degrees = 180 / Math.PI, apart = ([lon, lat]) => Math.hypot((at.longitude * degrees - lon) * .8, at.latitude * degrees - lat);
    const {places} = GROUND_SURFACE;
    let next = this.standing ?? 0;
    // The one it stands on is only left for one clearly nearer.
    places.forEach((place, i) => {if (apart(place) < apart(places[next]) * .8) next = i;});
    if (next === this.standing) return;
    this.standing = next;
    C.Cartesian3.fromElements(...GROUND_SURFACE.casts[next], values.u_gCast);
    const origin = C.Cartesian3.fromDegrees(...places[next], 0), frame = C.Transforms.eastNorthUpToFixedFrame(origin);
    const split = C.EncodedCartesian3.fromCartesian(origin);
    C.Cartesian3.clone(split.high, values.u_gHigh); C.Cartesian3.clone(split.low, values.u_gLow);
    C.Cartesian3.fromElements(frame[0], frame[1], frame[2], values.u_gEast);
    C.Cartesian3.fromElements(frame[4], frame[5], frame[6], values.u_gNorth);
  }

  season() {
    const name = vegetationSeason(this.C, this.viewer);
    return SEASON_PALETTE[name] ? name : 'summer';
  }

  // Before each picture: what is asked for comes in over a moment, never at once.
  update() {
    const {values} = this, at = this.now(), since = this.last === undefined ? Infinity : Math.max(0, at - this.last);
    this.last = at;
    this.place();
    const step = clamp(since / GROUND_SURFACE.easeMs, 0, 1), {photo, nation} = this.photograph(), name = this.season();
    let moving = false;
    const towards = (from, to) => {
      const next = Math.abs(to - from) <= step ? to : from + Math.sign(to - from) * step;
      if (next !== to) moving = true;
      return next;
    };
    // A drawn map is left alone from its first picture: half a season on its inks would be worse than none.
    values.u_gLook.x = photo;
    values.u_gLook.y = towards(values.u_gLook.y, nation);
    values.u_gLook.z = towards(values.u_gLook.z, photo);
    values.u_gLook.w = towards(values.u_gLook.w, photo);
    values.u_gSky.x = towards(values.u_gSky.x, this.wanted.wet);
    values.u_gSky.y = towards(values.u_gSky.y, this.wanted.snow);
    values.u_gSky.z = towards(values.u_gSky.z, this.wanted.sun);
    const {x, y} = values.u_gSun, low = Math.max(Math.hypot(x, y), .05);
    values.u_gLean.x = 2.2 * x / low; values.u_gLean.y = 2.2 * y / low; values.u_gLean.z = .70 * (.35 + .65 * values.u_gSky.z);
    values.u_gSky.w = towards(values.u_gSky.w, this.detail.texture ? 1 : 0);
    values.u_gNear.w = towards(values.u_gNear.w, this.wanted.day);
    if (this.grain && this.low()) this.grain.load();
    values.u_gNear.x = towards(values.u_gNear.x, this.grain?.texture ? 1 : 0);
    [values.u_gNear.y, values.u_gNear.z] = this.floor();
    this.lay(photo > 0 && nation > 0);
    const plants = SEASON_PALETTE[name], year = YEAR[name], ease = (into, rgb, strong = year.strong) => {
      const c = colour(rgb), grey = .2126 * c[0] + .7152 * c[1] + .0722 * c[2], first = into.x + into.y + into.z === 0;
      const [x, y, z] = c.map(v => grey + (v - grey) * strong);
      into.x = first ? x : towards(into.x, x); into.y = first ? y : towards(into.y, y); into.z = first ? z : towards(into.z, z);
    };
    ease(values.u_gWoodA, plants.broadleaf[0]); ease(values.u_gWoodB, plants.broadleaf[1]); ease(values.u_gPine, plants.pine); ease(values.u_gFloor, plants.litter);
    ease(values.u_gLawn, plants.lawn); ease(values.u_gMeadow, plants.meadow);
    const white = this.wanted.snow > .02 ? .8 : 0, day = .3 + .7 * this.wanted.day;
    ease(values.u_gBlank, plants.meadow.map((v, i) => (.45 * v + .55 * BLANK[i]) * (1 - white) + 225 * day * white), 1);
    values.u_gYear.x = towards(values.u_gYear.x, year.bare);
    values.u_gYear.z = towards(values.u_gYear.z, year.fields);
    values.u_gYear.w = towards(values.u_gYear.w, year.green);
    if (this.land.update(landEye(this.C, this.viewer.scene), photo, name, values.u_gSky, step)) moving = true;
    if (moving) this.viewer.scene.requestRender?.();
  }

  // From where on the floor of a wood gives way to its canopy, and where only that is left: while its trees grow
  // fewer, and before the last of them. Without trees the woods are canopy from the first metre.
  floor() {
    const cover = this.viewer.scene.aerodtCover, {thin, far} = cover?.reach ?? {};
    if (!cover) return [-2, -1];
    if (!(thin >= 0 && far > 1.3 * thin)) return GROUND_SURFACE.trees[this.phone ? 1 : 0];
    return [thin + .25 * (far - thin), .9 * far];
  }

  // Whether the eye is close enough to the ground for its structure to show.
  low() {
    const at = this.viewer.camera?.positionCartographic;
    return Boolean(at) && at.height < GROUND_SURFACE.nearM;
  }

  // The outlines of what is painted over in the photograph, once there is a map whose photograph it is.
  lay(shown) {
    if (!this.patches && shown && this.stopWriting && this.C.ImageryLayer) this.patches = new GroundPatches(this.C, this.viewer);
    this.patches?.update(shown);
  }

  destroy() {
    this.stopFrame?.(); this.stopFrame = null;
    this.stopWriting?.(); this.stopWriting = null;
    this.patches?.destroy(); this.patches = null;
    this.detail.clear(); this.grain?.clear(); this.land.clear();
  }
}
