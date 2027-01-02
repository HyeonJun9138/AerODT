// The ground and the water close to the eye, given the surface a photograph that close would have.
//
// The ground's picture is an aerial photograph: one texel is 0.3 to 0.6 m. From a pilot's eye 1.6 m
// above the field, or a drone a few metres up, each texel covers tens of pixels and the ground
// nearby is a smooth smear with nothing to judge height or speed against (2026-11-21 user report:
// the ground close by looks faint). Loading finer terrain does not help: the photograph has no more
// in it (tried, the same picture at twice the tiles).
//
// Ground. First this laid plain light and dark grain over it; the user asked for it to look more real.
// Real ground close up is not speckle: it is lumps (hummocks a couple of metres across, tufts and
// clods half a metre across, grit) that the sun lights on one side and leaves dark on the other, a
// little greener here and more like straw there, with the odd pale stone or dark hole at one's feet. So:
//   - a lumpy height is worked out for every point of the ground, and its slope is lit by the scene's
//     own sun: the lit and shaded sides fall where the sky says they should, long and strong at a low
//     sun, flat under an overcast;
//   - the hollows are a little darker than the tops;
//   - slow patches lean the colour slightly towards green or straw;
//   - within a few metres, small pale and dark flecks.
// Each size of lump fades out before it gets smaller than a pixel, so nothing shimmers further off,
// and the whole of it fades out by 140 m, where the photograph is sharp enough by itself.
//
// Water (2026-11-21, the user's yes to "ripples and the sun's glitter on the river"). A river in an
// aerial photograph is a flat dark stain. Real water is a moving surface that mirrors the sky: more
// of it the lower one looks across it, the sun in a broken path of glitter, and from above the
// ripples themselves, lit and shaded. So where the ground is the water's level:
//   - ripples of three lengths travel down the scene's wind, rougher in more wind;
//   - the sky is laid on by how glancing the look is (Fresnel), in the colour of the look's sky;
//   - the sun's reflection off the rippled surface is laid on as glitter, when the look has a sun;
//   - looked down on, the ripples' lit and shaded sides show faintly;
//   - far off, where the ripples are smaller than a pixel, the water is still rough. A flat surface
//     at a glancing look is a mirror of the horizon: from the pilot's eye the whole river was one
//     pale plate with no water in it (2026-11-21 user report). Rough water shows the eye the fronts
//     of its ripples, which mirror less (the river's own dark colour stays under the sheen) and
//     mirror sky from higher up, and the wind does not roughen it evenly: slicks and roughened
//     patches lie in streaks along the wind.
// Where the water is has to be told (`setWater`): this module cannot see it. `flatWaterLevel` finds
// it in heights sampled round the field, as the one level many low samples share exactly, which is
// how an elevation model holds a river or a lake.
// One level is enough beside a field. Along a city it is not: the model holds a long river as flat
// stretches that step down half a metre at a time (the Han drops 3.2 m across Seoul in six). So the
// level can also be told as a picture of levels laid over the country (`setWaterField`, made by
// terrain_water.js), read at each point of the ground.
//
// All of it is fixed to the ground (worked out from metres east and north of the field's origin), so it
// slides under the camera as the real thing does. It is a globe material, which can only lay a colour
// over the photograph, never multiply it: light is laid on as a pale colour and shade as a dark one.
// The paint drawn onto the ground (the pad, the runway) lies over it. Presentation only; nothing here
// knows what the ground is. The one thing it can tell is height: ground well below the field's own
// level is not given the field's lumps.

import {GroundSurface} from './ground_surface.js';
import {shareGroundValues} from './ground_tile_values.js';

export const GROUND_DETAIL = Object.freeze({
  nearM: 30,      // full strength out to here
  farM: 140,      // gone by here
  strength: 1,    // the whole effect, 0 to 1
  // Ground this far below the field's own level keeps all of it, and this far below has none: at
  // Gwangnaru the field stands 5.5 m above the river, whose water must not turn to rough ground.
  belowM: Object.freeze([3, 4.8]),
  // Water: ground no higher than this above the water's level is water, and this high it is bank.
  shoreM: Object.freeze([.15, .45]),
  waterFarM: Object.freeze([2500, 6000]),   // the sky's sheen on the water fades out between these
});
const TYPE = 'AeroDTGroundDetail';

// The level many low samples share: a river or a lake in an elevation model is one height exactly,
// and nothing else is. `heights` are metres sampled round a field whose own ground is `fieldLevel`.
// Null when no such level stands out (no water near, or the ground not loaded yet).
export function flatWaterLevel(heights, fieldLevel, {below = 2.5, bin = .25, least = 6, share = .08} = {}) {
  const all = (heights ?? []).filter(Number.isFinite);
  if (!Number.isFinite(fieldLevel) || !all.length) return null;
  const low = all.filter(height => height < fieldLevel - below);
  const bins = new Map();
  for (const height of low) {
    const key = Math.round(height / bin);
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  let best = null;
  for (const [key, count] of bins) if (!best || count > best.count) best = {key, count};
  if (!best || best.count < least || best.count < all.length * share) return null;
  const level = low.filter(height => Math.round(height / bin) === best.key).sort((a, b) => a - b);
  return level[Math.floor(level.length / 2)];
}

// The words "slope" and "normalEC" must not appear below: Cesium asks the terrain for vertex normals
// (and drops the material when it has none) if a globe material's source mentions either.
export const GROUND_DETAIL_SOURCE = `
// What here is water, near or far, for the stage the photograph is put right in (ground_surface.js).
float aerodtWater = 0.0;
float aerodtHash(vec2 cell) {
  // Cells repeat every 289: the numbers stay small enough to hash without banding far from the origin.
  vec2 p = mod(cell, 289.0);
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
float aerodtNoise(vec2 at) {
  vec2 cell = floor(at), f = fract(at);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(aerodtHash(cell), aerodtHash(cell + vec2(1.0, 0.0)), u.x),
             mix(aerodtHash(cell + vec2(0.0, 1.0)), aerodtHash(cell + vec2(1.0, 1.0)), u.x), u.y);
}
// How much of a lump of this size (metres) can be drawn when a pixel covers this much ground.
float aerodtSeen(float size, float pixel) {
  return smoothstep(1.5, 4.0, size / pixel);
}
// Height of the ground's lumps at a point, 0 to 1. Uneven at every size from a stride down to a
// finger's width, finer sizes counting for more: rough ground and turf, not dunes.
float aerodtLumps(vec2 ground, float pixel) {
  float tuft = aerodtNoise(ground / 0.34 + 7.1);
  return aerodtNoise(ground / 2.3) * 0.13 * aerodtSeen(2.3, pixel)
       + aerodtNoise(ground / 0.86 + 31.4) * 0.17 * aerodtSeen(0.86, pixel)
       + tuft * tuft * 0.26 * aerodtSeen(0.34, pixel)
       + aerodtNoise(ground / 0.14 + 19.7) * 0.24 * aerodtSeen(0.14, pixel)
       + aerodtNoise(ground / 0.055 + 53.9) * 0.20 * aerodtSeen(0.055, pixel);
}
// Height of the water's ripples at a point (metres along and across the wind), 0 to 1: three
// lengths, each longer across the wind than along it, each travelling downwind at its own pace.
float aerodtRipples(vec2 water, float pixel) {
  float t = waterM.y;
  return aerodtNoise(water * vec2(1.0, 0.42) / 2.9 - vec2(t * 0.32, 0.0)) * 0.46 * aerodtSeen(2.9, pixel)
       + aerodtNoise(water * vec2(1.0, 0.5) / 0.95 - vec2(t * 0.55, t * 0.07) + 13.7) * 0.33 * aerodtSeen(0.95, pixel)
       + aerodtNoise(water * vec2(1.0, 0.6) / 0.31 - vec2(t * 0.9, -t * 0.11) + 41.3) * 0.21 * aerodtSeen(0.31, pixel);
}
// The four sides of a point, and as the fifth the point itself. What a height is asked at in turn: written out for each
// of them, the heights alone were a half of what the graphics driver takes to get this program ready.
vec2 aerodtSide(int i) {
  return i == 0 ? vec2(1.0, 0.0) : i == 1 ? vec2(-1.0, 0.0) : i == 2 ? vec2(0.0, 1.0) : i == 3 ? vec2(0.0, -1.0) : vec2(0.0);
}
// One colour laid over what is already there.
vec4 aerodtOver(vec4 under, vec3 color, float alpha) {
  float a = alpha + under.a * (1.0 - alpha);
  return vec4(a > 0.0 ? (color * alpha + under.rgb * under.a * (1.0 - alpha)) / a : vec3(0.0), a);
}
// How much of the ripples is too small to draw when a pixel covers this much water: 0 none, 1 all.
float aerodtUnseen(float pixel) {
  return 1.0 - (0.46 * aerodtSeen(2.9, pixel) + 0.33 * aerodtSeen(0.95, pixel) + 0.21 * aerodtSeen(0.31, pixel));
}
// How smooth the water is at a point (metres along and across the wind), 0 roughened to 1 a slick:
// streaks some 25 m and some 90 m across and several times as long, drifting slowly downwind.
float aerodtCalm(vec2 water, float pixel) {
  float t = waterM.y;
  float streak = aerodtNoise(water * vec2(0.22, 1.0) / 25.0 - vec2(t * 0.012, 0.0) + 5.3);
  float reach = aerodtNoise(water * vec2(0.3, 1.0) / 90.0 - vec2(t * 0.005, 0.0) + 71.9);
  return mix(0.5, streak, aerodtSeen(25.0, pixel)) * 0.55 + mix(0.5, reach, aerodtSeen(90.0, pixel)) * 0.45;
}
czm_material czm_getMaterial(czm_materialInput materialInput)
{
  czm_material material = czm_getDefaultMaterial(materialInput);
  material.diffuse = vec3(0.0);
  material.alpha = 0.0;
  if (reachM.z <= 0.0 && waterM.z <= 0.0 && fieldM.z <= 0.0) {
    return material;
  }
  vec3 toGround = -materialInput.positionToEyeEC;
  float away = length(toGround);
  // Metres east and north of the field's origin.
  vec2 ground = vec2(dot(eastEC, toGround), dot(northEC, toGround)) + eyeM.xy;
  // Ground well below the field's own level is not its surface; ground at the water's level is water.
  float dry = smoothstep(levelM.x - levelM.z, levelM.x - levelM.y, materialInput.height);
  float reach = (1.0 - smoothstep(reachM.x, reachM.y, away)) * reachM.z * dry;
  float wet = (1.0 - smoothstep(waterM.x + shoreM.x, waterM.x + shoreM.y, materialInput.height))
    * (1.0 - smoothstep(shoreM.z, farM.x, away)) * waterM.z;
  aerodtWater = (1.0 - smoothstep(waterM.x + shoreM.x, waterM.x + shoreM.y, materialInput.height)) * waterM.z;
  // Where a field of levels is laid, the water's level is the field's own at this place, and only
  // where the field says there is water near.
  if (fieldM.z > 0.0) {
    vec2 spot = (ground - fieldM.xy) * fieldM.z;
    vec4 told = texture(waterLevels, spot);
    float level = fieldLevelM.x + told.r * fieldLevelM.y;
    float within = step(0.0, spot.x) * step(spot.x, 1.0) * step(0.0, spot.y) * step(spot.y, 1.0);
    // No limit below the level, as with the one level: where two tiles of the terrain meet, the eye
    // looks down the skirt that closes the gap between them, any depth of it at a glancing look, and
    // a limit left those pixels dry, dotted lines across the water.
    wet = (1.0 - smoothstep(level + shoreM.x, level + shoreM.y, materialInput.height))
      * smoothstep(0.35, 0.65, told.g) * within * (1.0 - smoothstep(shoreM.z, farM.x, away));
    aerodtWater = (1.0 - smoothstep(level + shoreM.x, level + shoreM.y, materialInput.height)) * smoothstep(0.35, 0.65, told.g) * within;
  }
  // Where the map of open water is laid (water_field.js) the flight pass knows better what is water.
  wet *= 1.0 - farM.z * step(away, farM.y);
  // Full coverage in the flight pass replaces these fragments. Avoid
  // evaluating four finite differences (and their noise octaves) twice.
  // Keep the original treatment of fringes, distant water and tile skirts.
  if (away < farM.y && wet >= 0.999 && reach <= 0.0 && fieldM.z > 0.0) return material;
  if (reach <= 0.0 && wet <= 0.0) {
    return material;
  }
  // How much ground one pixel covers there.
  float pixel = max(max(length(dFdx(ground)), length(dFdy(ground))), 0.0005);
  vec3 sun = normalize(vec3(sunM.xy, max(sunM.z, 0.12)));
  vec4 over = vec4(0.0);

  if (wet > 0.0) {
    // The look from the eye to the water, in east, north and up.
    vec3 look = normalize(toGround);
    vec3 from = vec3(dot(eastEC, look), dot(northEC, look), dot(cross(eastEC, northEC), look));
    // How much water one pixel covers: never less than level water does at this distance and glance.
    // Where two tiles of the terrain meet, the eye sees the skirt that closes the gap between them: a
    // wall whose pixels cover almost no ground, drawn as water seen from a hand's breadth, with every
    // ripple and little of the sky. Dark dots along every seam of the river.
    float grain = max(pixel, away * 2.0 / (czm_projection[1][1] * czm_viewport.w) / max(abs(from.z), 0.03));
    // Along and across the wind.
    vec2 water = vec2(dot(ground, windM.xy), dot(ground, vec2(-windM.y, windM.x)));
    float span = max(grain, 0.03);
    vec2 lean = vec2(0.0);
    for (int i = 0; i < 4; i++) {
      vec2 side = aerodtSide(i);
      lean += side * aerodtRipples(water + side * span, grain);
    }
    lean /= 2.0 * span;
    // Back to east and north; ripples some 5 cm high in a light wind, more in a strong one.
    vec2 tilt = (windM.xy * lean.x + vec2(-windM.y, windM.x) * lean.y) * 0.05 * windM.z;
    vec3 facing = normalize(vec3(-tilt, 1.0));
    vec3 back = reflect(from, facing);
    float glance = 1.0 - clamp(dot(-from, facing), 0.0, 1.0);
    float mirror = 0.02 + 0.98 * pow(glance, 5.0);
    // The ripples that cannot be drawn from here still roughen the water, less on a slick.
    float unseen = aerodtUnseen(grain);
    float chop = unseen * windM.z * (1.15 - 0.75 * aerodtCalm(water, grain));
    // Rough water is never the whole mirror a flat surface is at a glancing look.
    mirror = min(mirror, mix(1.0, clamp(0.62 - 0.3 * chop, 0.2, 0.7), unseen));
    // The sky it mirrors: the horizon's colour low down, deeper above; rough water mirrors higher sky.
    vec3 sky = mix(skyM, skyM * vec3(0.46, 0.64, 0.95), pow(clamp(back.z + 0.2 * chop, 0.0, 1.0), 0.55));
    over = aerodtOver(over, sky, clamp(mirror * 0.9, 0.0, 0.9) * wet);
    // Looked down on, the ripples' own lit and shaded sides.
    float lit = (dot(facing, sun) - sun.z) / (0.35 + 0.65 * sun.z) * lightM.x;
    over = aerodtOver(over, lit > 0.0 ? vec3(0.86, 0.93, 0.96) : vec3(0.02, 0.05, 0.07), min(abs(lit) * 1.6, 0.34) * (1.0 - mirror) * wet);
    // The sun's glitter: its reflection off each ripple, a wider and softer path where the ripples
    // are too small to draw.
    // (From a drone's height the soft path was a lobe 11 degrees wide laid on at up to 63%: a pale disc a hundred
    // metres across under the aircraft that spilled onto the riverside path. It is now 7 degrees; and near or far the
    // glitter is laid on at half strength at most, so the water under it still shows, 2026-11-25.)
    float tight = mix(260.0, 90.0, smoothstep(0.02, 1.2, grain));
    float glint = pow(max(dot(back, sun), 0.0), tight) * mix(1.0, 0.26, smoothstep(0.02, 1.2, grain));
    over = aerodtOver(over, glintM, clamp(glint * 0.8, 0.0, 0.5) * wet * step(0.0, sunM.z));
  }

  if (reach > 0.0) {
    // The lie of the lumps, from their height a little to each side, lit by the scene's sun.
    float span = max(pixel, 0.02);
    float here = 0.0;
    vec2 rise = vec2(0.0);
    for (int i = 0; i < 5; i++) {
      vec2 side = aerodtSide(i);
      here = aerodtLumps(ground + side * span, pixel);
      rise += side * here;
    }
    rise /= 2.0 * span;
    vec3 facing = normalize(vec3(-rise * 0.11, 1.0));   // lumps some 11 cm high
    // 0 on level ground. A low sun shades more, but not without limit: the sky lights the far side too.
    float lit = (dot(facing, sun) - sun.z) / (0.35 + 0.65 * sun.z);
    float shade = clamp(lit * lightM.x, -1.0, 1.0);
    float hollow = (0.5 - here) * lightM.y;   // hollows darker, tops lighter, whatever the sun
    // Slow patches: a little greener, a little more like straw.
    float lean = aerodtNoise(ground / 6.5 + 3.3);
    over = aerodtOver(over, mix(vec3(0.20, 0.27, 0.10), vec3(0.62, 0.54, 0.32), lean), 0.11 * reach * aerodtSeen(6.5, pixel));
    // Shade and light.
    float tone = clamp(shade * 0.72 - hollow * 0.5, -1.0, 1.0);
    over = aerodtOver(over, tone > 0.0 ? vec3(1.0, 0.96, 0.84) : vec3(0.03, 0.045, 0.06), min(abs(tone), 0.6) * reach);
    // Flecks at one's feet: pale stones and dry stalks, dark holes.
    float fine = aerodtSeen(0.05, pixel);
    if (fine > 0.0) {
      vec2 cell = ground / 0.05, id = floor(cell);
      float pick = aerodtHash(id + 61.0);
      // Each fleck sits somewhere in its cell and is its own size.
      vec2 middle = 0.25 + 0.5 * vec2(aerodtHash(id + 7.0), aerodtHash(id + 113.0));
      float size = 0.10 + 0.22 * aerodtHash(id + 29.0);
      float fleck = 1.0 - smoothstep(size * 0.5, size, length(fract(cell) - middle));
      over = aerodtOver(over, vec3(0.80, 0.77, 0.66), step(0.978, pick) * fleck * 0.38 * fine * reach);
      over = aerodtOver(over, vec3(0.05, 0.05, 0.04), step(pick, 0.03) * fleck * 0.34 * fine * reach);
    }
  }
  material.diffuse = over.rgb;
  material.alpha = over.a;
  return material;
}`;

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

// Cesium 1.143 accounts for built-in terrain uniforms when splitting a
// globe tile over multiple imagery passes, but not for a custom material.
// With 16 overlapping images plus waterLevels the shader failed to link and
// the entire render loop stopped. Reserve a slot for each of the material's own
// pictures, for this globe only, while it builds commands. Cesium draws the
// remaining images on its next pass.
// This uses the same per-frame count as GlobeSurfaceTileProvider, never the
// process-wide ContextLimits or any other view's GPU capabilities.
function reserveSamplers(C,globe,material,own){
  const provider=globe?._surface?._tileProvider;
  const previous=provider?.endUpdate;
  if(!/^1\.143(?:\.0)?$/.test(C.VERSION)||typeof previous!=='function')return;
  let enabled=true;
  function endUpdate(frame){
    const state=frame?.globeTranslucencyState;
    const count=state?._numberOfTextureUniforms;
    if(!enabled||globe.material!==material||!Number.isInteger(count)||count<0||
        state.numberOfTextureUniforms!==count||Object.isFrozen(state))
      return previous.call(this,frame);
    state._numberOfTextureUniforms=count+own;
    try{return previous.call(this,frame);}
    finally{state._numberOfTextureUniforms=count;}
  }
  provider.endUpdate=endUpdate;
  return ()=>{
    enabled=false;
    if(provider.endUpdate===endUpdate)provider.endUpdate=previous;
  };
}

export class GroundDetail {
  // `frame()` is the field's east-north-up frame (a Matrix4), read each time: the field is moved
  // onto the ground once the ground's height is known. `level()` is the height of the field's own
  // ground above the ellipsoid, or nothing where the ground has one level everywhere. `still` keeps
  // the water from moving (the page's reduced motion).
  constructor(C, viewer, frame, {level = () => null, still = false, settings = GROUND_DETAIL} = {}) {
    Object.assign(this, {C, viewer, frame, level, still, settings});
    this.east = new C.Cartesian3();
    this.north = new C.Cartesian3();
    this.origin = new C.Cartesian3();
    this.offset = new C.Cartesian3();
    this.material = new C.Material({fabric: {type: TYPE, source: GROUND_DETAIL_SOURCE, uniforms: {
      eastEC: new C.Cartesian3(1, 0, 0), northEC: new C.Cartesian3(0, 1, 0), eyeM: new C.Cartesian3(),
      reachM: new C.Cartesian3(settings.nearM, settings.farM, settings.strength),
      // Towards the sun (east, north, up), and how strongly it shades (x) and how dark hollows are (y).
      sunM: new C.Cartesian3(.45, -.55, .7), lightM: new C.Cartesian3(1, .35, 0),
      // The field's level (x) and how far below it the ground keeps its lumps (y) and has none (z).
      levelM: new C.Cartesian3(-1e6, settings.belowM[0], settings.belowM[1]),
      // The water's level (x; far below everything when there is none), the time its ripples are at (y)
      // and how much of it is shown (z).
      waterM: new C.Cartesian3(-1e6, 0, 0),
      // How far above the water's level is still water (x) and is bank (y); where its sheen starts to fade (z).
      shoreM: new C.Cartesian3(settings.shoreM[0], settings.shoreM[1], settings.waterFarM[0]),
      farM: new C.Cartesian3(settings.waterFarM[1], 0, 0),
      // Which way the ripples travel (east, north) and how rough they are (z).
      windM: new C.Cartesian3(1, 0, .8),
      // The sky the water mirrors near the horizon, and the colour of the sun's glitter.
      skyM: new C.Cartesian3(.8, .87, .94), glintM: new C.Cartesian3(1, .97, .9),
      // A field of water levels (setWaterField): its picture; its west and south edges in metres east
      // and north of the origin and one over its width (z 0: no field); the level its darkest red
      // stands for and the metres from there to its brightest.
      waterLevels: C.Material.DefaultImageId,
      fieldM: new C.Cartesian3(0, 0, 0),
      fieldLevelM: new C.Cartesian3(0, 25.5, 0),
    }}});
    this.surface = new GroundSurface(C, viewer);
    const pictures = this.surface.attach(this.material);
    viewer.scene.globe.material = this.material;
    shareGroundValues(C, viewer.scene);
    this.releaseSampler=reserveSamplers(C,viewer.scene.globe,this.material,1+pictures);
  }

  preloadGrain() {this.surface.grain?.preload();}

  // The light of the scene's look (scene_look.js lookParameters): where it comes from and how much
  // of it is direct. Under an overcast the lumps keep their hollows but lose their lit sides, and
  // the water mirrors a grey sky with no glitter.
  setLight(parameters) {
    this.surface?.setLight(parameters);
    const vector = parameters?.light?.vector, uniforms = this.material.uniforms;
    if (Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite)) {
      const length = Math.hypot(...vector) || 1;
      uniforms.sunM.x = vector[0] / length; uniforms.sunM.y = vector[1] / length; uniforms.sunM.z = vector[2] / length;
    }
    const shadow = Number(parameters?.cloud?.shadow), daylight = Number(parameters?.tones?.daylight);
    // cloud.shadow is 0.34 times the direct share of the light.
    const direct = Number.isFinite(shadow) ? clamp(shadow / .34, 0, 1) : 1;
    const day = Number.isFinite(daylight) ? clamp(daylight, 0, 1) : 1;
    uniforms.lightM.x = .25 + .75 * direct * (.4 + .6 * day);
    uniforms.lightM.y = .3 + .2 * (1 - direct);
    const colour = (value, into, scale = 1) => {
      if (Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite)) {
        into.x = value[0] * scale; into.y = value[1] * scale; into.z = value[2] * scale;
      }
    };
    colour(parameters?.tones?.horizon, uniforms.skyM);
    // No glitter without a sun to make it: after dark, or behind cloud.
    colour(parameters?.tones?.sunColor, uniforms.glintM, direct * day);
  }

  // The level of the water beside the field (metres above the ellipsoid), or nothing for none.
  // How far out the flight pass draws the water itself, and whether it draws all there is that far.
  setWaterPass(metres, all = false) {
    this.material.uniforms.farM.y = Number.isFinite(metres) ? clamp(metres, 0, all ? 16000 : 4400) : 0;
    this.material.uniforms.farM.z = all ? 1 : 0;
  }
  setWater(level) {
    const uniforms = this.material.uniforms;
    uniforms.waterM.x = Number.isFinite(level) ? level : -1e6;
    uniforms.waterM.z = Number.isFinite(level) ? 1 : 0;
  }

  // The water's levels over a stretch of country, for water that is not one level (terrain_water.js
  // waterLevelField). `image` is a picture, south at the bottom: red is the level (none of it `base`
  // metres, all of it `base + span`), green whether there is water near. It covers `size` metres
  // square from `west` and `south`, metres east and north of the frame's origin. Nothing, or anything
  // unusable, takes the field away: the one level of `setWater` counts again.
  setWaterField(field) {
    const uniforms = this.material.uniforms;
    const usable = Boolean(field?.image) && [field.west, field.south, field.size, field.base, field.span].every(Number.isFinite)
      && field.size > 0 && field.span > 0;
    if (!usable) {uniforms.fieldM.z = 0; return false;}
    uniforms.waterLevels = field.image;
    uniforms.fieldM.x = field.west; uniforms.fieldM.y = field.south; uniforms.fieldM.z = 1 / field.size;
    uniforms.fieldLevelM.x = field.base; uniforms.fieldLevelM.y = field.span;
    return true;
  }

  // The scene's wind ({from_deg, speed_mps}): ripples travel away from where it comes from, and
  // more of it makes more of them.
  setWind(wind) {
    const uniforms = this.material.uniforms, to = ((Number(wind?.from_deg) || 0) + 180) * Math.PI / 180;
    uniforms.windM.x = Math.sin(to);
    uniforms.windM.y = Math.cos(to);
    uniforms.windM.z = clamp(.55 + .11 * Math.max(0, Number(wind?.speed_mps) || 0), .55, 1.6);
  }

  // Before each picture of this viewer: where its camera is over the field and which way it faces,
  // and (`seconds`) where the water's ripples have got to.
  update(seconds = 0) {
    const C = this.C, camera = this.viewer.camera, frame = this.frame(), uniforms = this.material.uniforms;
    C.Cartesian3.fromElements(frame[0], frame[1], frame[2], this.east);
    C.Cartesian3.fromElements(frame[4], frame[5], frame[6], this.north);
    C.Cartesian3.fromElements(frame[12], frame[13], frame[14], this.origin);
    C.Cartesian3.subtract(camera.positionWC, this.origin, this.offset);
    uniforms.eyeM.x = C.Cartesian3.dot(this.offset, this.east);
    uniforms.eyeM.y = C.Cartesian3.dot(this.offset, this.north);
    C.Matrix4.multiplyByPointAsVector(camera.viewMatrix, this.east, uniforms.eastEC);
    C.Matrix4.multiplyByPointAsVector(camera.viewMatrix, this.north, uniforms.northEC);
    const level = this.level();
    uniforms.levelM.x = Number.isFinite(level) ? level : -1e6;
    // Wrapped so the number stays small enough for the shader to tell one frame's ripples from the next.
    uniforms.waterM.y = this.still || !Number.isFinite(seconds) ? 0 : seconds % 900;
  }

  destroy() {
    const globe = this.viewer.scene?.globe;
    const material = this.material;
    if (!material) return;
    this.releaseSampler?.();this.releaseSampler=null;
    if (globe?.material === material) globe.material = undefined;
    if (!material.isDestroyed?.()) material.destroy?.();
    this.material = null;
    this.surface.destroy();
  }
}
