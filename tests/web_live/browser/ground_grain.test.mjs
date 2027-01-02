// The picture of blocks, lawn, earth and asphalt the ground's stage lays over the photograph close to the eye
// (visualization/web/ground_grain.js): fetched once for a drawing context, let go with the last who uses it,
// and never an error where it is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gather, GroundGrain, GROUND_GRAIN_SIZE, GROUND_GRAIN_URL} from '../../../visualization/web/ground_grain.js';

const settled = () => new Promise(done => setTimeout(done, 0));
function engine() {
  const made = [];
  class Texture {
    constructor(options) {Object.assign(this, options); this.gone = false; made.push(this);}
    generateMipmap() {this.mipmaps = true;}
    isDestroyed() {return this.gone;}
    destroy() {this.gone = true;}
  }
  class Sampler {constructor(options) {Object.assign(this, options);}}
  return {made, C: {Texture, Sampler, TextureWrap: {REPEAT: 'repeat'}, PixelFormat: {RGBA: 1}, PixelDatatype: {UNSIGNED_BYTE: 1},
    TextureMinificationFilter: {LINEAR_MIPMAP_LINEAR: 'smooth'}, TextureMagnificationFilter: {LINEAR: 'linear'}}};
}
const scene = () => ({context: {defaultTexture: 'plain'}, asked: 0, requestRender() {this.asked++;}});
const image = size => ({width: size, height: size, closed: false, close() {this.closed = true;}});

test('it is fetched once for a context, repeats, and stays until the last user lets go', async () => {
  const {C, made} = engine(), view = scene(), asked = [], picture = image(GROUND_GRAIN_SIZE);
  const read = async url => {asked.push(url); return picture;};
  const one = new GroundGrain(C, view, {read}), two = new GroundGrain(C, view, {read});
  assert.equal(one.uniforms.u_grainMap(), 'plain', 'something is bound before it is there');
  one.load(); one.load(); two.load();
  assert.equal(one.texture, null);
  await settled();
  assert.deepEqual(asked, [GROUND_GRAIN_URL]);
  assert.equal(made.length, 1); assert.equal(one.texture, two.texture); assert.equal(one.uniforms.u_grainMap(), made[0]);
  assert.ok(made[0].mipmaps && made[0].sampler.wrapS === 'repeat' && made[0].sampler.wrapT === 'repeat');
  assert.ok(picture.closed && view.asked === 1);
  one.clear(); one.clear();
  assert.equal(made[0].gone, false, 'the other still draws with it');
  two.clear();
  assert.equal(made[0].gone, true);
});

test('a picture that is missing, of another size or late for a scene that is gone changes nothing', async () => {
  for (const read of [async () => null, async () => {throw new Error('offline');}, async () => image(64)]) {
    const {C, made} = engine(), grain = new GroundGrain(C, scene(), {read});
    grain.load(); await settled();
    assert.equal(grain.texture, null); assert.equal(made.length, 0);
    grain.clear();
  }
  const {C, made} = engine(), grain = new GroundGrain(C, scene(), {read: async () => image(GROUND_GRAIN_SIZE)});
  grain.load(); grain.clear(); await settled();
  assert.equal(made.length, 0);
  // A scene without a context, as in a page that is not drawn.
  new GroundGrain(C, {}).load();
});

test('the picture the page asks for lies in the project, with whose photographs it is made of beside it', async () => {
  const folder = new URL('../../../models/visual_assets/' + GROUND_GRAIN_URL.replace('/visual-assets/', '').replace(/[^/]+$/, ''), import.meta.url);
  const bytes = await readFile(new URL(GROUND_GRAIN_URL.split('/').pop(), folder));
  assert.equal(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 12), 'RIFFWEBP');
  assert.ok(bytes.length < 950000, String(bytes.length));
  assert.match(await readFile(new URL('attribution.md', folder), 'utf8'), /near_ground/);
});

test('the four quarters of the sheet become the four channels', () => {
  const quarter = k => new Uint8ClampedArray([k, 9, 9, 255, k + 1, 9, 9, 255]), pixels = new Uint8Array(8);
  for (let k = 0; k < 4; k++) gather(quarter(10 * k), pixels, k);
  assert.deepEqual([...pixels], [0, 10, 20, 30, 1, 11, 21, 31]);
});

test('pixels gathered from the sheet are handed over as they are', async () => {
  const {C, made} = engine(), pixels = new Uint8Array(4), grain = new GroundGrain(C, scene(), {read: async () => ({width: GROUND_GRAIN_SIZE, height: GROUND_GRAIN_SIZE, pixels})});
  grain.load(); await settled();
  assert.equal(made[0].source.arrayBufferView, pixels);
  assert.equal(made[0].flipY, false);
});

test('a desktop opens the ground sheet under cover once and honours slow and metered connections', async () => {
  const {C, made} = engine(), view = scene(), calls = [];
  const grain = new GroundGrain(C, view, {read: async url => {calls.push(url); return image(GROUND_GRAIN_SIZE);}});
  grain.preload({});
  view.aerodtCovered = true;
  for (const opt of [{saveData: true}, {effectiveType: 'slow-2g'}, {effectiveType: '3g'}]) grain.preload(opt);
  assert.equal(calls.length, 0);
  grain.preload({effectiveType: '4g'});
  assert.equal(calls.length, 1);
  grain.preload({}); grain.load(); await settled();
  assert.equal(calls.length, 1);
  assert.equal(made.length, 1);
  grain.clear();
});

test('a failed early sheet leaves one ordinary attempt for the whole drawing context', async () => {
  for (const missing of [true, false]) {
    const {C, made} = engine(), view = scene();
    view.aerodtCovered = true;
    let tries = 0;
    const read = async () => {
      if (++tries === 1) throw new Error('offline during overview');
      return missing ? null : image(GROUND_GRAIN_SIZE);
    };
    const a = new GroundGrain(C, view, {read}), b = new GroundGrain(C, view, {read});
    a.preload({}); b.preload({}); await settled();
    a.preload({}); b.preload({}); assert.equal(tries, 1);
    view.aerodtCovered = false;
    for (let i = 0; i < 3; i++) {a.load(); b.load(); await settled();}
    assert.equal(tries, 2);
    assert.equal(made.length, Number(!missing));
    assert.equal(a.texture, b.texture);
    b.clear();
    if (!missing) assert.equal(a.texture.gone, false);
    a.clear();
    if (!missing) assert.equal(made[0].gone, true);
  }
});

test('one decode serves four unscaled crops and closes the source on an interrupted read', async t => {
  const {C, made} = engine(), size = GROUND_GRAIN_SIZE;
  const saved = ['fetch','document','createImageBitmap'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  t.after(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  let crops, closes, bitmaps, failed;
  const data = new Uint8ClampedArray(size * size * 4);
  globalThis.fetch = async () => ({ok: true, blob: async () => 'webp'});
  globalThis.createImageBitmap = async (...args) => {
    bitmaps.push(args);
    return {close() {closes++;}};
  };
  globalThis.document = {createElement: () => ({getContext: () => ({
    drawImage(source,...args) {crops.push(args);},
    getImageData() {
      if (failed) throw new Error('context gone');
      data[0] = crops.length;
      return {data};
    }
  })})};
  for (failed of [false, true]) {
    crops = []; closes = 0; bitmaps = [];
    const grain = new GroundGrain(C, scene());
    const image = await grain.read(GROUND_GRAIN_URL).catch(() => null);
    assert.deepEqual(bitmaps, [['webp',{colorSpaceConversion:'none'}]]);
    assert.equal(closes, 1);
    if (failed) assert.equal(image, null);
    else {
      assert.deepEqual(crops, [0,1,2,3].map(k => [k % 2 * size, (k >> 1) * size, size, size, 0, 0, size, size]));
      assert.deepEqual([...image.pixels.slice(0,4)], [1,2,3,4]);
    }
  }
  assert.equal(made.length, 0);
});

test('an interrupted mip chain releases the unbound texture and the source', async () => {
  const {C, made} = engine(), sheet = image(GROUND_GRAIN_SIZE);
  C.Texture.prototype.generateMipmap = () => {throw new Error('context gone');};
  const grain = new GroundGrain(C, scene(), {read: async () => sheet});
  grain.load(); await settled();
  assert.equal(grain.texture, null);
  assert.equal(made[0].gone, true);
  assert.equal(sheet.closed, true);
  grain.clear();
});
