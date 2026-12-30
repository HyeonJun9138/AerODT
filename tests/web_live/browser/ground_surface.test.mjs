// The stage of the globe's own program that gives the aerial photograph its true white, the season's colours,
// crowns, relief, rain and snow (visualization/web/ground_surface.js): that it is written into the engine's text
// only where that text is the one it was written for, that a drawn map is left alone, and that what is asked for
// comes in over a moment.
import test from 'node:test';
import assert from 'node:assert/strict';
import {GLOBE_TEXT, GROUND_CORNER_GLSL, GROUND_SURFACE, GROUND_SURFACE_GLSL, GroundSurface, groundCornerProgram, groundProgram} from '../../../visualization/web/ground_surface.js';
import {SEASON_PALETTE} from '../../../visualization/web/season_palette.js';

// The places of the engine's own texts (Cesium 1.143, GlobeFS and GlobeVS) the stage is written at.
const ENGINE = `uniform sampler2D u_dayTextures[TEXTURE_UNITS];
vec4 sampleAndBlend(
    vec4 previousColor, sampler2D textureToSample, vec2 tileTextureCoordinates, vec4 textureCoordinateTranslationAndScale, float textureAlpha) {
    vec2 translation = textureCoordinateTranslationAndScale.xy;
    vec2 scale = textureCoordinateTranslationAndScale.zw;
    vec2 textureCoordinates = tileTextureCoordinates * scale + translation;
    vec4 value = texture(textureToSample, textureCoordinates);
    return value;
}
void main() {
#ifdef APPLY_MATERIAL
    vec4 materialColor = vec4(material.diffuse, material.alpha);
    color = alphaBlend(materialColor, color);
#endif
}`;
const CORNERS = `out vec3 v_normalMC;
void main() {
    v_normalMC = normalMC;
    v_normalEC = czm_normal3D * v_normalMC;
}`;
const varyings = (text, way) => [...text.matchAll(new RegExp(`^${way} (vec4 \\w+);`, 'gm'))].map(m => m[1]);

class Cartesian3 {
  constructor(x = 0, y = 0, z = 0) {this.x = x; this.y = y; this.z = z;}
  static clone(v, out) {return Object.assign(out, {x: v.x, y: v.y, z: v.z});}
  static fromElements(x, y, z, out) {return Object.assign(out, {x, y, z});}
  static fromDegrees(lon, lat, height) {return new Cartesian3(lon, lat, height);}
}
class Cartesian4 {constructor(x = 0, y = 0, z = 0, w = 0) {Object.assign(this, {x, y, z, w});}}
const C = {
  Cartesian3, Cartesian4,
  Transforms: {eastNorthUpToFixedFrame: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]},
  EncodedCartesian3: {fromCartesian: at => ({high: new Cartesian3(at.x, at.y, 0), low: new Cartesian3()})},
  JulianDate: {toDate: at => new Date(Date.UTC(2026, at.month - 1, 15, 3))},
};
const degrees = value => value * Math.PI / 180;
function viewer({layers = [], month = 7, at = [127, 37.5]} = {}) {
  const heard = [];
  return {
    layers, heard, asked: 0,
    imageryLayers: {get length() {return layers.length;}, get: i => layers[i]},
    clock: {currentTime: {month}},
    camera: {positionCartographic: {longitude: degrees(at[0]), latitude: degrees(at[1]), height: 300}},
    scene: {
      globe: {_surfaceShaderSet: {baseFragmentShaderSource: null}}, context: {},
      preUpdate: {addEventListener(call) {heard.push(call); return () => heard.splice(heard.indexOf(call), 1);}},
      requestRender() {},
    },
  };
}
const photograph = {aerodtRole: 'vworld', aerodtPhoto: true, alpha: 1, show: true};
const line = {aerodtRole: 'vworld', aerodtPhoto: false, alpha: 1, show: true};
const world = {aerodtRole: 'world_imagery', alpha: 1, show: true};

test('the stage is written at the places of the engine\'s texts it knows, and nowhere else', () => {
  const text = groundProgram(ENGINE);
  assert.ok(text.includes(GROUND_SURFACE_GLSL));
  assert.ok(text.indexOf('vec4 aerodtGround(') < text.indexOf(GLOBE_TEXT.pixel.before), 'told before it is used');
  assert.ok(text.indexOf('color = aerodtGround(aerodtPhoto(color));') < text.indexOf(GLOBE_TEXT.pixel.lay), 'under the material, which is water');
  assert.equal(text.replace(GROUND_SURFACE_GLSL, '').split('aerodtGround(').length, 2, 'called once');
  // A picture that does not lie under the pixel is left before it is read, and the slopes it is read with are taken before that.
  const order = ['aerodtDx = dFdx(', 'if (textureAlpha <= 0.0) return previousColor;', 'textureGrad(textureToSample,', 'value = aerodtLayer('].map(word => text.indexOf(word));
  assert.ok(order.every((at, i) => at > (i ? order[i - 1] : 0)), String(order));
  assert.ok(!text.includes(GLOBE_TEXT.pixel.sample));
  // A phone does without the structure close to the eye, and without its picture.
  assert.ok(text.includes('#define AERODT_NEAR'));
  assert.ok(!groundProgram(ENGINE, {near: false}).includes('#define AERODT_NEAR'));
  // Another engine's text, one that holds a place twice, or one that has it already.
  assert.equal(groundProgram('void main() {}'), null);
  assert.equal(groundProgram(ENGINE + GLOBE_TEXT.pixel.lay), null);
  assert.equal(groundProgram(text), null);
  assert.equal(groundProgram(undefined), null);
  const corner = groundCornerProgram(CORNERS);
  assert.ok(corner.includes(GROUND_CORNER_GLSL) && corner.indexOf('aerodtCorner(v_normalMC);') > corner.indexOf(GLOBE_TEXT.corner.at));
  for (const other of ['void main() {}', CORNERS + CORNERS, corner, undefined]) assert.equal(groundCornerProgram(other), null);
});

test('what a pixel reads is what the corners of the mesh are given', () => {
  assert.ok(varyings(GROUND_SURFACE_GLSL, 'in').length > 1);
  assert.deepEqual(varyings(GROUND_CORNER_GLSL, 'out'), varyings(GROUND_SURFACE_GLSL, 'in'));
  // Every one of them is set on every way through, or a card shows what was left there.
  const start = GROUND_CORNER_GLSL.slice(GROUND_CORNER_GLSL.indexOf('void aerodtCorner('), GROUND_CORNER_GLSL.indexOf('return;'));
  for (const name of varyings(GROUND_CORNER_GLSL, 'out')) assert.ok(start.includes(`${name.split(' ')[1]} = vec4(`), name);
  // No slope is taken in the ground's own part: it is reached on some pixels only.
  assert.ok(!/dFd[xy]|fwidth|texture\(/.test(GROUND_SURFACE_GLSL));
});

test('every uniform of the stage has a value and every value a uniform', () => {
  for (const phone of [false, true]) {
    const surface = new GroundSurface(C, viewer(), {phone, now: () => 0}), material = {_uniforms: {}};
    const pictures = surface.attach(material);
    const source = phone ? GROUND_SURFACE_GLSL.replace(/#ifdef AERODT_NEAR[^]*?#endif/g, '') : GROUND_SURFACE_GLSL;
    const found = [...(source + GROUND_CORNER_GLSL).matchAll(/uniform\s+(vec[234]|sampler2D|float)\s+(\w+)/g)];
    const told = found.filter((m, i) => found.findIndex(other => other[2] === m[2]) === i);
    assert.deepEqual(Object.keys(material._uniforms).sort(), told.map(m => m[2]).sort());
    for (const [, , name] of told) assert.equal(typeof material._uniforms[name], 'function', name);
    assert.equal(pictures, told.filter(m => m[1] === 'sampler2D').length, 'the globe leaves room for each picture');
    surface.destroy();
  }
});

test('the engine\'s text is written into on its way in, and left alone once the stage is gone', () => {
  const view = viewer(), set = view.scene.globe._surfaceShaderSet, surface = new GroundSurface(C, view, {now: () => 0});
  surface.attach({_uniforms: {}});
  // The engine hands over the text of the corners first.
  const hand = (corners, pixels) => {set.baseVertexShaderSource = {sources: corners}; set.baseFragmentShaderSource = {sources: pixels};};
  hand([CORNERS], ['float other;', ENGINE]);
  assert.ok(set.baseVertexShaderSource.sources[0].includes('aerodtCorner('));
  assert.equal(set.baseFragmentShaderSource.sources[0], 'float other;');
  assert.ok(set.baseFragmentShaderSource.sources[1].includes('aerodtGround('));
  // Corners it does not know give it nothing to read: the pixels are then left as they are as well.
  hand(['void main() {}'], [ENGINE]);
  assert.equal(set.baseFragmentShaderSource.sources[0], ENGINE);
  hand([CORNERS], [ENGINE]);
  assert.ok(set.baseFragmentShaderSource.sources[0].includes('aerodtGround('));
  surface.destroy();
  hand([CORNERS], [ENGINE]);
  assert.equal(set.baseVertexShaderSource.sources[0], CORNERS);
  assert.equal(set.baseFragmentShaderSource.sources[0], ENGINE);
  assert.equal(view.heard.length, 0, 'nothing is left listening');
});

test('a scene without the engine\'s parts keeps its material as it was', () => {
  const material = {_uniforms: {}}, surface = new GroundSurface(C, {scene: {globe: {}}});
  assert.equal(surface.attach(material), 0);
  assert.deepEqual(material._uniforms, {});
  surface.destroy();
});

test('only a photograph is changed: a drawn map keeps its inks, the world\'s photograph its own balance', () => {
  const look = layers => {const made = new GroundSurface(C, viewer({layers}), {now: () => 0}); return made.photograph();};
  assert.deepEqual(look([world, photograph]), {photo: 1, nation: 1});
  assert.deepEqual(look([world]), {photo: 1, nation: 0});
  assert.deepEqual(look([line]), {photo: 0, nation: 0});
  assert.deepEqual(look([]), {photo: 0, nation: 0});
  assert.deepEqual(look([world, {...photograph, show: false}]), {photo: 1, nation: 0});
  // The lettering of the hybrid map lies over the photograph.
  assert.deepEqual(look([photograph, line]), {photo: 1, nation: 1});
  // What is painted over a gap of the photograph is a part of it.
  for (const aerodtRole of ['ground_patch', 'surroundings'])
    assert.deepEqual(look([photograph, {aerodtRole, aerodtPhoto: true, alpha: 1, show: true}]), {photo: 1, nation: 1}, aerodtRole);
});

test('no name in the stage is a word the shading language keeps for itself', () => {
  // GLSL ES 3.00, 3.6 Keywords: the ones set aside for later. A program that uses one is refused and nothing is drawn.
  const kept = ('attribute varying coherent restrict readonly writeonly resource atomic_uint noperspective patch sample subroutine common ' +
    'partition active asm class union enum typedef template this goto inline noinline volatile public static extern external interface ' +
    'long short double half fixed unsigned superp input output hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4 sampler3DRect filter ' +
    'image1D image2D image3D imageCube sampler1D sizeof cast namespace using').split(' ');
  const code = (GROUND_CORNER_GLSL + GROUND_SURFACE_GLSL).replace(/\/\/.*$/gm, '');
  for (const word of kept) assert.ok(!new RegExp(`\\b${word}\\b`).test(code), word);
});

test('rain, snow and another season come in over a moment, and a drawn map is left at once', () => {
  let now = 0;
  const layers = [photograph], view = viewer({layers, month: 7}), surface = new GroundSurface(C, view, {now: () => now}), {values} = surface;
  surface.update();
  assert.equal(values.u_gLook.x, 1); assert.equal(values.u_gLook.z, 1);
  // From afar a colour is a little duller than close by, in the same light.
  const near = (value, [r, g, b]) => Math.abs(value - r) < .25 * Math.abs(r - (.2126 * r + .7152 * g + .0722 * b)) + 1e-9;
  assert.ok(near(values.u_gLawn.x * 255, SEASON_PALETTE.summer.lawn), String(values.u_gLawn.x * 255));
  surface.setLight({light: {vector: [0, -3, 4], direct: .2}, precipitation: {rain: 0, snow: 1}});
  assert.deepEqual([values.u_gSun.x, values.u_gSun.y, values.u_gSun.z], [0, -.6, .8]);
  now += GROUND_SURFACE.easeMs / 4; surface.update();
  assert.ok(Math.abs(values.u_gSky.y - .25) < 1e-9, 'a quarter of the snow after a quarter of the time');
  view.clock.currentTime.month = 1;
  now += GROUND_SURFACE.easeMs / 100; surface.update();
  const lawn = values.u_gLawn.x * 255;
  assert.ok(lawn > SEASON_PALETTE.summer.lawn[0] && lawn < SEASON_PALETTE.winter.lawn[0] - 8, String(lawn));
  now += GROUND_SURFACE.easeMs * 2; surface.update();
  assert.equal(values.u_gSky.y, 1);
  assert.ok(near(values.u_gLawn.x * 255, SEASON_PALETTE.winter.lawn), String(values.u_gLawn.x * 255));
  layers[0] = line; now += 1; surface.update();
  assert.equal(values.u_gLook.x, 0);
  // Something else than numbers changes nothing for the worse.
  surface.setLight({light: {vector: [NaN, 0, 1]}, precipitation: {rain: 'x'}}); surface.setLight(undefined);
  assert.deepEqual([values.u_gSun.x, values.u_gSun.y, values.u_gSun.z], [0, -.6, .8]);
  surface.destroy();
});

test('the pattern is laid out from the nearer of two fixed places, and keeps to it between them', () => {
  const view = viewer({at: [127, 37.5]}), surface = new GroundSurface(C, view, {now: () => 0}), {values} = surface;
  const stand = (lon, lat) => {Object.assign(view.camera.positionCartographic, {longitude: degrees(lon), latitude: degrees(lat)}); surface.update(); return values.u_gHigh.x;};
  assert.equal(stand(127, 37.5), 127);
  assert.equal(stand(128.2, 36.5), 127, 'about half way it does not move');
  assert.equal(stand(129.3, 35.5), 129.3);
  assert.equal(stand(128.1, 36.6), 129.3);
  assert.equal(stand(127, 37.5), 127);
  surface.destroy();
});

test('the floor of a wood gives way to its canopy as its trees grow fewer, as far as they are told to stand', () => {
  const view = viewer({layers: [photograph]}), surface = new GroundSurface(C, view, {phone: false, now: () => 0}), {u_gNear} = surface.values;
  const from = cover => {view.scene.aerodtCover = cover; surface.update(); return [u_gNear.y, u_gNear.z];};
  const bare = from(null);
  assert.ok(bare[0] < bare[1] && bare[1] < 0, 'no trees: canopy from the first metre');
  assert.deepEqual(from({}), GROUND_SURFACE.trees[0]);
  const [stand, gone] = from({reach: {thin: 1150, far: 3300}});
  assert.ok(stand > 1150 && stand < gone && gone < 3300, String([stand, gone]));
  for (const reach of [{thin: 3000, far: 3000}, {thin: NaN, far: 10}, null]) assert.deepEqual(from({reach}), GROUND_SURFACE.trees[0]);
  surface.destroy();
});

test('the picture of the ground\'s structure is asked for only where the eye is low, and never on a phone', () => {
  for (const [phone, height, asked] of [[false, 3000, 0], [false, 200, 1], [true, 200, 0]]) {
    const view = viewer({layers: [photograph]}), surface = new GroundSurface(C, view, {phone, now: () => 0});
    let loads = 0;
    if (surface.grain) surface.grain.load = () => {loads++;};
    view.camera.positionCartographic.height = height; surface.update();
    assert.equal(loads, asked, `${phone ? 'phone' : 'computer'} at ${height} m`);
    surface.destroy();
  }
});

test('borders and structure close to the eye are worked out on computers only, and never on what is drawn sharp already', () => {
  const near = groundProgram(ENGINE), phone = groundProgram(ENGINE, {near: false});
  assert.ok(near.includes('#define AERODT_NEAR') && !phone.includes('#define AERODT_NEAR'));
  // Everything that reads the picture of the structure, or the photograph once more, stands behind that word.
  let inside = 0, outside = '';
  for (const row of GROUND_SURFACE_GLSL.split('\n')) {
    if (/^\s*#if/.test(row)) inside += inside || /AERODT_NEAR/.test(row) ? 1 : 0;
    else if (/^\s*#endif/.test(row)) inside = Math.max(0, inside - 1);
    else if (!inside) outside += row + '\n';
  }
  for (const word of ['grainAt(', 'u_grainMap', 'aerodtEdge(', 'aerodtFour(']) assert.ok(!outside.includes(word), word);
  assert.match(GROUND_SURFACE_GLSL, /float keen = [^;]*\(1\. - aerodtDrawn\);/);
  // Both slopes are taken of every pixel, before the photograph is looked at.
  assert.ok(near.indexOf('aerodtSlopes = vec4(dFdx(') < near.indexOf('color = aerodtGround(aerodtPhoto(color));'));
});

test('what a picture is made of is asked of the one that is seen, however many lie on a tile', () => {
  const text = groundProgram(ENGINE), layer = text.slice(text.indexOf('vec4 aerodtLayer('), text.indexOf('vec3 aerodtTone('));
  // Written out for every picture: nothing in it reads a picture or walks round a point.
  assert.ok(layer.length > 100 && !/texture\w*\(|for \(|aerodtEdge|aerodtEven/.test(layer));
  assert.ok(text.includes('aerodtNext++;'), 'every picture is counted, those not under the pixel as well');
  // One place names the pictures and one asks for their size, for as many as the program has.
  assert.equal(GROUND_SURFACE_GLSL.match(/textureLod\(u_dayTextures\[0\]/g).length, 1);
  assert.equal(GROUND_SURFACE_GLSL.match(/case 0:/g).length, 2);
  assert.match(GROUND_SURFACE_GLSL, /#if TEXTURE_UNITS > 30\n {4}case 30: value = textureLod\(u_dayTextures\[30\], at, lod\)\.rgb; break;\n#endif/);
  // What the engine did to the colours is done to the difference as well.
  const tone = text.slice(text.indexOf('vec3 aerodtTone('), text.indexOf('vec4 aerodtPhoto('));
  for (const word of ['GAMMA', 'BRIGHTNESS', 'CONTRAST', 'HUE', 'SATURATION']) assert.ok(tone.includes('#ifdef APPLY_' + word), word);
});

test('the cast taken off the sheets round Ulsan is the one the drawn places are painted against', async () => {
  const {readFile} = await import('node:fs/promises');
  const paint = await readFile(new URL('../../../visualization/web/places_paint.js', import.meta.url), 'utf8');
  const told = /SHEET\s*=[^\[]*\[([^\]]+)\]/.exec(paint)[1].split(',').map(Number);
  assert.deepEqual(told.map(v => +v.toFixed(3)), GROUND_SURFACE.casts[1]);
});

test('land that lies as low as the river beside it is put right like any other', () => {
  const stage = GROUND_SURFACE_GLSL.slice(GROUND_SURFACE_GLSL.indexOf('vec4 aerodtNearby('));
  const told = stage.indexOf('land = 1. - max(aerodtWater * deep'), left = stage.indexOf('if (land <= .004) return photo;');
  assert.ok(told > 0 && told < left, 'what the photograph shows is asked before the water is left');
});
