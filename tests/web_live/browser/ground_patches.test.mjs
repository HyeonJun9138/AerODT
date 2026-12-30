// The outlines of what is painted over in the aerial photograph (visualization/web/ground_patches.js): that a square
// tells inside from outside and how far, that squares elsewhere are empty, and that the layer stays right above the
// photograph and below whatever the map knows of the place.
import test from 'node:test';
import assert from 'node:assert/strict';
import {GroundPatches, PATCH, PATCHES, PatchSquares, patchBounds, patchSquare} from '../../../visualization/web/ground_patches.js';

const LEVEL = 14, wide = 2 ** LEVEL;
const square = ([lon, lat]) => {
  const x = (lon + 180) / 360 * wide, y = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * wide;
  return {x: Math.floor(x), y: Math.floor(y), i: Math.floor((x % 1) * PATCH.size), j: Math.floor((y % 1) * PATCH.size)};
};
const share = (outline, place) => {
  const {x, y, i, j} = square(place), pixels = patchSquare(outline, x, y, LEVEL);
  return pixels ? pixels[(j * PATCH.size + i) * 4 + 3] : 0;
};

test('the middle of a runway is inside, the fields beside the fence are not, and the fence is half way', () => {
  assert.equal(share(PATCHES.gimpo, [126.7945, 37.5575]), PATCH.most);
  assert.equal(share(PATCHES.gimpo, [126.7800, 37.5500]), 0);
  assert.equal(share(PATCHES.incheon, [126.4407, 37.4650]), PATCH.most);
  assert.equal(share(PATCHES.incheon, [126.4587, 37.4451]), 0, 'the terminal and its car parks are in the photograph');
  for (const outline of Object.values(PATCHES)) {
    const [a, b] = outline, on = share(outline, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    assert.ok(Math.abs(on - PATCH.most / 2) < PATCH.most * .16, String(on));
  }
});

test('the same place says the same on the neighbouring square and on the next level', () => {
  const {x, y} = square(PATCHES.gimpo[30]), left = patchSquare(PATCHES.gimpo, x, y, LEVEL), right = patchSquare(PATCHES.gimpo, x + 1, y, LEVEL);
  if (left && right) for (let j = 4; j < PATCH.size; j += 16) {
    const a = left[(j * PATCH.size + PATCH.size - 1) * 4 + 3], b = right[j * PATCH.size * 4 + 3];
    assert.ok(Math.abs(a - b) <= 34, `${a} beside ${b}`);     // one pixel of 7.6 m is 15 of 250
  }
  const fine = patchSquare(PATCHES.gimpo, x, y, LEVEL), coarse = patchSquare(PATCHES.gimpo, x >> 1, y >> 1, LEVEL - 1), half = PATCH.size / 2;
  const at = (i, j) => coarse[((y & 1) * half + j) * PATCH.size * 4 + ((x & 1) * half + i) * 4 + 3];
  for (let k = 8; k < half; k += 13) assert.ok(Math.abs(at(k, k) - fine[(2 * k * PATCH.size + 2 * k) * 4 + 3]) <= 34);
});

test('a square holds one colour, never quite covers, and is nothing where the outline is not', () => {
  const {x, y} = square([126.7945, 37.5575]), pixels = patchSquare(PATCHES.gimpo, x, y, LEVEL);
  for (let i = 0; i < pixels.length; i += 4) {
    assert.deepEqual([...pixels.subarray(i, i + 3)], [...PATCH.colour]);
    assert.ok(pixels[i + 3] <= PATCH.most && PATCH.most < 252, 'a photograph, which covers wholly, is never taken for it');
  }
  assert.equal(patchSquare(PATCHES.gimpo, x + 40, y, LEVEL), null);
});

class Layers {
  constructor(items) {this.items = items; this.calls = {};}
  get length() {return this.items.length;}
  get(i) {return this.items[i];}
  indexOf(layer) {return this.items.indexOf(layer);}
  add(layer) {this.items.push(layer); this.tell('layerAdded');}
  remove(layer) {this.items.splice(this.indexOf(layer), 1); this.tell('layerRemoved');}
  lower(layer) {const i = this.indexOf(layer); [this.items[i - 1], this.items[i]] = [layer, this.items[i - 1]]; this.tell('layerMoved');}
  raise(layer) {const i = this.indexOf(layer); [this.items[i + 1], this.items[i]] = [layer, this.items[i + 1]]; this.tell('layerMoved');}
  tell(name) {for (const call of this.calls[name] ?? []) call();}
}
for (const name of ['layerAdded', 'layerRemoved', 'layerMoved']) Object.defineProperty(Layers.prototype, name, {get() {
  return {addEventListener: call => {(this.calls[name] ??= []).push(call); return () => this.calls[name].splice(this.calls[name].indexOf(call), 1);}};
}});
const C = {
  WebMercatorTilingScheme: class {}, Event: class {},
  Rectangle: {fromDegrees: (west, south, east, north) => ({west, south, east, north})},
  ImageryLayer: class {constructor(provider, options) {Object.assign(this, {provider}, options);}},
};

test('the layers lie right above the photograph and below what is painted on it, whoever came first', () => {
  const world = {aerodtRole: 'world_imagery'}, names = {aerodtRole: 'place_names'}, photo = {aerodtRole: 'vworld', aerodtPhoto: true};
  const layers = new Layers([world, names]), patches = new GroundPatches(C, {imageryLayers: layers});
  assert.ok(patches.mine.every(layer => layer.show === false), 'nothing is shown before there is a photograph');
  layers.items.splice(1, 0, photo); layers.tell('layerAdded');
  patches.update(true);
  const role = () => layers.items.map(layer => layer.aerodtRole);
  assert.deepEqual(role(), ['world_imagery', 'vworld', 'ground_patch', 'ground_patch', 'place_names']);
  assert.ok(patches.mine.every(layer => layer.show));
  // Another part of the map lays its drawing right above the photograph, below these: they go under it.
  layers.items.splice(2, 0, {aerodtRole: 'surroundings', aerodtPhoto: true}); layers.tell('layerAdded');
  patches.update(true);
  assert.deepEqual(role(), ['world_imagery', 'vworld', 'ground_patch', 'ground_patch', 'surroundings', 'place_names']);
  patches.update(false);
  assert.ok(patches.mine.every(layer => !layer.show), 'a drawn map does not need them');
  patches.destroy();
  assert.deepEqual(role(), ['world_imagery', 'vworld', 'surroundings', 'place_names']);
  assert.ok(Object.values(layers.calls).every(list => list.length === 0));
});

test('the globe asks only round the outline, and is given pixels or one empty one', async () => {
  const squares = new PatchSquares(C, PATCHES.gimpo), {x, y} = square([126.7945, 37.5575]), bounds = patchBounds(PATCHES.gimpo);
  assert.deepEqual(squares.rectangle, bounds);
  assert.ok(bounds.east - bounds.west < .06 && bounds.north - bounds.south < .04);
  const there = await squares.requestImage(x, y, LEVEL), elsewhere = await squares.requestImage(x + 40, y, LEVEL);
  assert.equal(there.arrayBufferView.length, PATCH.size ** 2 * 4);
  assert.deepEqual([elsewhere.width, [...elsewhere.arrayBufferView]], [1, [0, 0, 0, 0]]);
});

test('the two views upload the same static airport mask without sharing a Cesium object or holding unbounded images',async()=>{
  const a=new PatchSquares(C,PATCHES.gimpo),b=new PatchSquares(C,PATCHES.gimpo);
  const {x,y}=square([126.7945,37.5575]);
  const first=await a.requestImage(x,y,LEVEL);
  const other=await b.requestImage(x,y,LEVEL);
  assert.notEqual(first,other);
  assert.ok(first.arrayBufferView===other.arrayBufferView,'same bytes for the main and onboard camera');
  const next=new PatchSquares(C,PATCHES.incheon);
  assert.equal((await next.requestImage(x,y,LEVEL)).width,1,'different footprints never share a tile');
  for(let i=1;i<=40;i++)await a.requestImage(x+i,y,LEVEL);
  const again=await b.requestImage(x,y,LEVEL);
  assert.ok(first.arrayBufferView!==again.arrayBufferView,'discard the least recently used tiles');
  assert.deepEqual(again.arrayBufferView,first.arrayBufferView);
});

test('a narrow diagonal soft edge has the same alpha as an exact distance on a non-power-of-two tile',()=>{
  const {x,y}=square(PATCHES.incheon[50]),n=37,m=2*Math.PI*6378137/Math.cosh(Math.PI*(1-2*(y+.5)/wide)),step=m/wide/n;
  const px=[[.2,.3],[.85,.09],[.74,.35],[.92,.88],[.18,.65]].map(pair=>pair.map(val=>val*n));
  const outline=px.map(([i,j])=>[(x+i/n)/wide*360-180,Math.atan(Math.sinh(Math.PI*(1-2*(y+j/n)/wide)))*180/Math.PI]);
  const pixels=patchSquare(outline,x,y,LEVEL,n);
  for(let j=.5;j<n;j++)for(let i=.5;i<n;i++){
    let inside=false,d=1;
    for(let k=0;k<px.length;k++){
      const [a,b]=px[k],[c,e]=px[(k+1)%px.length],dx=c-a,dy=e-b;
      const t=Math.max(0,Math.min(1,((i-a)*dx+(j-b)*dy)/(dx*dx+dy*dy)));
      if((b>j)!==(e>j)&&a+(j-b)*dx/dy>i)inside=!inside;
      d=Math.min(d,Math.hypot(i-a-t*dx,j-b-t*dy)*step/PATCH.reachM);
    }
    assert.equal(pixels[((j-.5)*n+i-.5)*4+3],Math.round(PATCH.most*(inside?1+d:1-d)/2));
  }
});
