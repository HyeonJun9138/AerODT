import test from 'node:test';
import assert from 'node:assert/strict';
import {PICTURE_STEPS, fewerGroundPrograms} from '../../../visualization/web/ground_programs.js';

class Cartesian4 {constructor(x = 0, y = 0, z = 0, w = 0) {Object.assign(this, {x, y, z, w});}}
const LISTS = ['dayTextureTranslationAndScale', 'dayTextureTexCoordsRectangle', 'dayTextureUseWebMercatorT', 'dayTextureAlpha',
  'dayTextureNightAlpha', 'dayTextureDayAlpha', 'dayTextureBrightness', 'dayTextureContrast', 'dayTextureHue', 'dayTextureSaturation',
  'dayTextureOneOverGamma', 'dayTextureSplit', 'dayTextureCutoutRectangles', 'colorsToAlpha'];
function engine({version = '1.143.0', reserved = 4} = {}) {
  const asked = [], empty = {empty: true};
  const set = {getShaderProgram(options) {asked.push(options.numberOfDayTextures); return 'program ' + options.numberOfDayTextures;}};
  const provider = {_surfaceShaderSet: set, _uniformMaps: [], _usedDrawCommands: 0};
  const C = {VERSION: version, Cartesian4, ContextLimits: {maximumTextureImageUnits: 16}};
  // What the engine does for one draw of a tile with `count` pictures.
  const draw = (count, more = {}) => {
    const at = provider._usedDrawCommands++, own = (provider._uniformMaps[at] ??= {properties: {dayTextures: [], ...Object.fromEntries(LISTS.map(n => [n, []]))}}).properties;
    for (let i = 0; i < count; i++) {own.dayTextures[i] = 'picture ' + i; for (const n of LISTS) own[n][i] = n + i;}
    own.dayTextures.length = count;
    const options = {numberOfDayTextures: count, frameState: {context: {defaultTexture: empty}, globeTranslucencyState: {numberOfTextureUniforms: reserved}}, ...more};
    return {own, options, program: set.getShaderProgram(options)};
  };
  return {C, set, provider, asked, empty, draw, globe: {_surface: {_tileProvider: provider}}};
}

test('tiles with any number of pictures share three programs', () => {
  const e = engine(), stop = fewerGroundPrograms(e.C, e.globe);
  for (let count = 1; count <= 11; count++) e.draw(count);
  assert.deepEqual([...new Set(e.asked)], [...PICTURE_STEPS]);
  assert.equal(e.draw(0).program, 'program 0');
  assert.equal(e.draw(12).program, 'program 12', 'more than the largest step keeps its own');
  stop();
  assert.equal(e.draw(4).program, 'program 4');
});

test('a place left over lies beside the tile and the tile keeps its own pictures', () => {
  const e = engine(); fewerGroundPrograms(e.C, e.globe);
  const {own, options} = e.draw(4);
  assert.equal(options.numberOfDayTextures, 4, 'the engine finds its own count again');
  assert.deepEqual(own.dayTextures, ['picture 0', 'picture 1', 'picture 2', 'picture 3', e.empty, e.empty]);
  for (const n of LISTS) {assert.equal(own[n].length, 6, n); assert.deepEqual(own[n].slice(0, 4), [0, 1, 2, 3].map(i => n + i));}
  for (const i of [4, 5]) {
    const r = own.dayTextureTexCoordsRectangle[i];
    for (const at of [0, .5, 1]) assert.ok(!(at >= r.x && at <= r.z), 'no point of a tile lies in it');
    assert.equal(own.colorsToAlpha[i].w, -1);
  }
  assert.notEqual(own.colorsToAlpha[4], own.colorsToAlpha[5], 'the engine writes into these');
});

test('a draw never reads more pictures than the engine allows', () => {
  const e = engine({reserved: 5}); fewerGroundPrograms(e.C, e.globe);
  assert.equal(e.draw(8).program, 'program 10');
  assert.equal(e.draw(7, {showReflectiveOcean: true}).program, 'program 9');
  assert.equal(e.draw(11).program, 'program 11');
});

test('another engine, or one whose parts are not there, is left as it is', () => {
  const other = engine({version: '1.144.0'}), get = other.set.getShaderProgram;
  assert.equal(fewerGroundPrograms(other.C, other.globe), null);
  assert.equal(other.set.getShaderProgram, get);
  assert.equal(fewerGroundPrograms(other.C, {}), null);
  const e = engine(); fewerGroundPrograms(e.C, e.globe);
  assert.equal(e.set.getShaderProgram({numberOfDayTextures: 4, frameState: {}}), 'program 4');
});
