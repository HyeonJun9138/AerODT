import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {boxMean, coverPicture, readCover, readFine, readRelief, readShore} from '../../../visualization/web/land_cover.js';
import {CHUNKS, PIECE, ROW, kindPicker, pixelMetres, pixelPlace, placePixel, plantTile, roadDepth, toEarth} from '../../../visualization/web/grove_planting.js';
import {roadsideBeds} from '../../../visualization/web/roadside_planting.js';
import {COVER_REACH_M, COVER_SIZE, COVER_TILES, GROVES, Groves, Lines, askingOrder, cellBounds, crownSnow, grovesGrade, seasonLook, wantedTiles} from '../../../visualization/web/groves.js';
import {KINDS, LIGHT_GLSL, MESH_FRAGMENT, MESH_VERTEX, PATCH_FRAGMENT, PATCH_VERTEX, PICTURE_FRAGMENT, PICTURE_VERTEX, PLANT_GLSL} from '../../../visualization/web/groves_shader.js';
import {AFLOAT, MIRRORED, PLAIN} from '../../../visualization/web/river_bus_shader.js';
import {STANDS, pineShare, standsAt} from '../../../visualization/web/wood_stands.js';
import {SEASONS} from '../../../visualization/web/season_palette.js';
import {packedLevels, preparePacking, squeeze} from '../../../visualization/web/texture_squeeze.js';

test('covered overview primes just the empty tree passes, then gives the buffers to the visible city', () => {
  class DrawCommand {
    static shallowClone(from,to){return Object.assign(to,from,{derivedCommands:{}});}
  }
  const blank={},field={uniforms:{}};
  const grove=Object.assign(Object.create(Groves.prototype),{
    C:{DrawCommand,SceneMode:{SCENE3D:3}},scene:{aerodtCovered:true,context:{defaultTexture:blank},requestRender(){}},
    buildPatches(){this.patches={...this.pictures,shaderProgram:{},pass:12};},
    tints:[],build(city){
      assert.equal(city,this.handheld?null:field);
      this.array={};
      this.pictures={count:192,boundingVolume:{},shaderProgram:{}};
      this.fringe={...this.pictures,shaderProgram:{}};
      this.overs={...this.pictures,shaderProgram:{}};
    },
  });
  const frame={passes:{render:true},useLogDepth:true,mode:3,commandList:[]};
  grove.prepareOverview(field);
  grove.update(frame);
  assert.equal(frame.commandList.length,3);
  for(const command of frame.commandList){
    assert.equal(command.count,6);
    assert.equal(command.instanceCount,1);
    assert.equal(command.uniformMap.u_plants(),blank);
    assert.equal(command.uniformMap.u_kind(),grove.tints);
    assert.equal(command.boundingVolume,undefined);
    command.derivedCommands.logDepth={command:{shaderProgram:{_program:{}}}};
  }
  assert.equal(grove.pictures.count,192);
  assert.ok(grove.pictures.boundingVolume);
  assert.equal(grove.kitAsked,undefined);
  frame.commandList=[];
  grove.update(frame);
  assert.equal(frame.commandList.length,0);
  assert.ok(!grove.trial);
  assert.ok(grove.array);
  grove.prepareOverview(field);
  assert.ok(!grove.trial);
  for(const skip of [{closed:true},{off:true},{plants:{}}]){
    Object.assign(grove,{closed:false,handheld:false,off:false,array:null,plants:null},skip);
    grove.prepareOverview(field);
    assert.ok(!grove.trial);
  }
  grove.plants=null;
  grove.handheld=true;
  grove.prepareOverview(field);
  grove.update(frame);
  assert.equal(frame.commandList.length,2,'ONE_STEP and the shadow on bare ground, without the desktop passes');
  assert.equal(frame.commandList[1].shaderProgram,grove.patches.shaderProgram);
  assert.equal(frame.commandList[1].pass,12);
  assert.equal(frame.commandList[1].uniformMap.u_ground(),blank);
  assert.equal(frame.commandList[0].shaderProgram,grove.pictures.shaderProgram);
  assert.equal(frame.commandList[0].instanceCount,1);
  assert.equal(frame.commandList[0].count,6);
  assert.equal(grove.kitAsked,undefined);
  grove.scene.aerodtCovered=false;
  frame.commandList=[];
  grove.update(frame);
  assert.ok(!grove.trial);
  Object.assign(grove,{array:null,handheld:false});
  grove.scene.aerodtCovered=true;
  grove.prepareOverview(field);
  assert.ok(grove.trial);
  grove.scene.aerodtCovered=false;
  grove.update(frame);
  assert.ok(!grove.trial);
  assert.equal(frame.commandList.length,0);
});

test('the crown material runs once without logarithmic depth, only once its program is ready under the opening cover',()=>{
  class DrawCommand {static shallowClone(from,to){return Object.assign(to,from,{derivedCommands:{}});}}
  const cap={},sent=[],calls=[];
  DrawCommand.prototype.aerodtParallelCompile={warm(gl,p,n){
    calls.push([p,n]);return n>7;
  }};
  const blank={},field={uniforms:{}};
  const grove=Object.assign(Object.create(Groves.prototype),{
    C:{DrawCommand,SceneMode:{SCENE3D:3}},scene:{aerodtCovered:true,context:{defaultTexture:blank,draw:d=>sent.push(d)},requestRender(){}},
    crownProgram:()=>cap,build(){
      this.array={};this.pictures={shaderProgram:{}};
      this.fringe={shaderProgram:{}};this.overs={shaderProgram:{}};
    }
  });
  const frame={frameNumber:6,passes:{render:true,pick:true},useLogDepth:true,mode:3,commandList:[]};
  grove.prepareOverview(field);
  grove.update(frame);
  assert.equal(calls.length,0);assert.equal(frame.commandList.length,0);
  frame.passes.pick=false;frame.frameNumber=7;
  grove.update(frame);
  assert.equal(sent.length,0);
  for(const cmd of frame.commandList)cmd.derivedCommands.logDepth={command:{shaderProgram:{_program:{}}}};
  frame.commandList.length=0;frame.frameNumber++;
  grove.update(frame);grove.update(frame);
  assert.equal(sent.length,1);assert.equal(calls.length,2);
  assert.equal(sent[0].shaderProgram,cap);assert.equal(sent[0].uniformMap.u_plants(),blank);
  assert.equal(sent[0].count,6);assert.equal(sent[0].instanceCount,1);
  assert.equal(frame.commandList.length,0);assert.ok(!grove.trial);
  grove.array=null;grove.prepareOverview(field);
  grove.scene.aerodtCovered=false;grove.update(frame);
  assert.ok(!grove.trial);assert.equal(sent.length,1);
});

test('the watch atlas needs room for compression and an unmetered fast connection', () => {
  const grove=Object.assign(Object.create(Groves.prototype),{
    ground:()=>({}),grade:'medium',scene:{context:{webgl2:true,s3tc:true},aerodtCovered:true},
    loadKit(options){assert.equal(options.preload,true);this.asked=(this.asked??0)+1;},
  });
  for(const network of [{saveData:true},{effectiveType:'2g'},{effectiveType:'3g'}])
    grove.preloadAtlas(network);
  grove.handheld=true;grove.preloadAtlas({});
  grove.handheld=false;grove.scene.context.s3tc=false;grove.preloadAtlas({});
  grove.scene.context.s3tc=true;grove.scene.aerodtCovered=false;grove.preloadAtlas({});
  assert.equal(grove.asked,undefined);
  grove.scene.aerodtCovered=true;grove.preloadAtlas({effectiveType:'4g'});
  assert.equal(grove.asked,1);
});

test('tree margins use the existing planter, ignore old replies and never consume a terrain job',async()=>{
  const sent=[],cells=[{}],kit={plants:[]},blob=new Blob(['image']);let paints=0;
  const grove=Object.assign(Object.create(Groves.prototype),{
    cells,workers:[{postMessage:m=>sent.push(m.readCells)}],
    jobs:new Map([[undefined,{key:'region'}]]),scene:{requestRender(){paints++;}},
    C:{Cartesian3:{fromElements:(x,y,z,out)=>Object.assign(out,{x,y,z})}},
  });
  await grove.measure(kit,blob);await grove.measure(kit,blob);
  assert.equal(sent.length,2);assert.equal(sent[0].blob,blob);assert.equal(sent[1].limit,KINDS);
  const reply=i=>grove.receive({cellTicket:sent[i].ticket,cells:[[i,0,1]]});
  reply(0);assert.deepEqual(cells,[{}]);
  reply(1);assert.deepEqual(cells,[{x:1,y:0,z:1}]);assert.equal(grove.jobs.size,1);
  grove.closed=true;reply(1);await grove.measure(kit,blob);
  assert.equal(sent.length,2);assert.equal(paints,1);
});

test('unavailable worker transfer falls back once, releasing the thumbnail even on teardown',async()=>{
  const before=Object.fromEntries(['createImageBitmap','OffscreenCanvas'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  let released=0,painted=0,drawn=0;
  try{
    globalThis.createImageBitmap=async()=>({close(){released++;}});
    globalThis.OffscreenCanvas=class{
      getContext(){return {drawImage(){drawn++;},getImageData(){return {width:32,data:new Uint8Array(32*32*4)};}};}
    };
    const grove=Object.assign(Object.create(Groves.prototype),{
      workers:[{postMessage(){throw Error('clone unavailable');}}],cells:[{}],
      C:{Cartesian3:{fromElements:(x,y,z,out)=>Object.assign(out,{x,y,z})}},
      scene:{requestRender(){painted++;}},
    });
    const kit={size:[32,32],cell_px:32,azimuths:1,elevations:[0],plants:[{looks:{leaf:{row:0}}}]};
    await grove.measure(kit,{});
    assert.deepEqual(grove.cells,[{x:1,y:-1,z:1}]);
    grove.workers=null;const closing=grove.measure(kit,{});grove.closed=true;await closing;
    assert.deepEqual([released,painted,drawn],[2,1,1]);
  }finally{
    for(const k of ['createImageBitmap','OffscreenCanvas']){
      if(before[k])Object.defineProperty(globalThis,k,before[k]);else delete globalThis[k];
    }
  }
});

test('a phone may prepare only its own sheets and only with room, a fast link and a cover',async t=>{
  const asks=[],close={effectiveType:'4g'};
  const kit={plants:[],size:[2048,4096],cell_px:128,elevations:[0,1,2],meshes:{}};
  const C={Cartesian3:class{},Cartesian4:class{}};
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>kit}));
  const grove=Object.assign(Object.create(Groves.prototype),{
    C,handheld:true,grade:'handheld',ground:()=>({}),scene:{aerodtCovered:true,context:{webgl2:true},requestRender(){}},
    async sheets(...args){asks.push(args);return [1,2];},
    requestMeshes(){asks.push('mesh');},
    loadKit(options){return this.loading=Groves.prototype.loadKit.call(this,options);},
  });
  for(const link of [{},{effectiveType:'3g'},{...close,saveData:true},{...close,type:'cellular'}])grove.preloadAtlas(link,8);
  grove.preloadAtlas(close,4);grove.preloadAtlas(close,null);
  grove.scene.aerodtCovered=false;grove.preloadAtlas(close,8);
  assert.equal(grove.loading,undefined);
  grove.scene.aerodtCovered=true;grove.preloadAtlas(close,8);
  await grove.loading;
  assert.deepEqual(asks,[[kit,'color','normal','size',true]]);
  assert.equal(grove.kit,kit);
  await grove.loadKit();
  assert.equal(asks.length,1);
  grove.nearGround({positionCartographic:{height:20}});
  assert.equal(asks[1],'mesh');
});

test('a covered near kit is shared with descent, with one retry on a speculative failure',async()=>{
  const requests=[];
  let reject;
  const grove=Object.assign(Object.create(Groves.prototype),{
    scene:{},kit:{meshes:{}},
    loadMeshes(kit,preload){
      requests.push(preload);
      return new Promise((_,fail)=>{reject=fail;});
    },
  });
  const camera={positionCartographic:{height:25}};
  grove.requestMeshes(true);
  grove.nearGround(camera);
  assert.deepEqual(requests,[true]);
  reject(Error('offline'));
  await Promise.resolve();
  grove.nearGround(camera);
  grove.nearGround(camera);
  assert.deepEqual(requests,[true,false]);
  grove.closed=true;grove.meshesAsked=false;
  grove.requestMeshes(true);
  assert.equal(requests.length,2);
});

test('a failed atlas preview can retry on the first real descent',async t=>{
  const grove=Object.create(Groves.prototype);
  t.mock.method(globalThis,'fetch',async()=>({ok:false}));
  await grove.loadKit({preload:true});
  assert.equal(grove.kitAsked,false);
  assert.ok(!grove.off);
});

const kinds = [
  {index: 0, kind: 'tree', where: ['street', 'park', 'estate'], weight: 1, crown_m: 8, height_m: 12, evergreen: false},
  {index: 1, kind: 'tree', where: ['hill', 'park'], weight: 1, crown_m: 6, height_m: 11, evergreen: true},
  {index: 2, kind: 'shrub', where: ['park', 'street', 'estate', 'hill', 'bank'], weight: 1, crown_m: 2, height_m: 1.6, evergreen: true},
];
// A photograph of 256 x 256 pixels as the provider delivers it (under its green veil): grey paving, a rough dark
// wood on the left, a smooth lawn on the right, black water at the bottom.
function photograph() {
  const rgba = new Uint8Array(256 * 256 * 4); let seed = 7;
  const noise = () => ((seed = Math.imul(seed, 1103515245) + 12345 >>> 0) >>> 16 & 255) / 255 - .5;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    let colour = [118, 128, 126], rough = 6;
    if (y > 200) { colour = [18, 36, 38]; rough = 2; }
    else if (x < 100) { const crown = Math.sin(x * 1.9) * Math.sin(y * 1.7); colour = [44 + 20 * crown, 72 + 20 * crown, 52 + 14 * crown]; rough = 14; }
    else if (x > 160) { colour = [87, 106, 79]; rough = 5; }
    const n = noise() * rough;
    rgba.set([...colour.map(v => Math.max(0, Math.min(255, v + n))), 255], 4 * (y * 256 + x));
  }
  return rgba;
}
const share = (cover, name, x0, x1, y0, y1) => {
  let sum = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sum += cover[name][y * 256 + x] / 255; n++; }
  return sum / n;
};

test('a box mean does not depend on where it is asked and keeps a flat picture flat', () => {
  const flat = boxMean(new Float32Array(40 * 30).fill(.4), 40, 30, 4);
  for (const v of flat) assert.ok(Math.abs(v - .4) < 1e-5);
  const spot = new Float32Array(40 * 30); spot[15 * 40 + 20] = 81;
  const out = boxMean(spot, 40, 30, 4);
  assert.ok(Math.abs(out[15 * 40 + 20] - 1) < 1e-4 && Math.abs(out[19 * 40 + 24] - 1) < 1e-4 && Math.abs(out[20 * 40 + 24]) < 1e-4);
});

test('the photograph tells woods, lawn, paving and water apart, always in the same way', () => {
  const rgba = photograph(), cover = readCover(rgba, 256, 256, 1.9), again = readCover(rgba, 256, 256, 1.9);
  assert.deepEqual(cover.tree, again.tree);
  assert.ok(share(cover, 'tree', 20, 80, 20, 180) > .6, 'wood ' + share(cover, 'tree', 20, 80, 20, 180));
  assert.ok(share(cover, 'lawn', 185, 240, 20, 180) > .5, 'lawn ' + share(cover, 'lawn', 185, 240, 20, 180));
  assert.ok(share(cover, 'tree', 115, 145, 20, 180) < .1);
  assert.ok(share(cover, 'water', 30, 220, 225, 250) > .8, 'water');
  assert.ok(share(cover, 'water', 0, 256, 0, 190) < .01);
  const picture = coverPicture(cover);
  assert.equal(picture.length, 128 * 128 * 4);
  assert.equal(picture[4 * (64 * 128 + 64) + 3], 255);
});

test('plants stand in the wood, not on paving, water, roads or a deck, and always at the same places', () => {
  const rgba = photograph(), cover = readCover(rgba, 256, 256, 1.9), fine = readFine(rgba, 256, 256);
  const place = {x: 55860, y: 25390}, roads = roadDepth([{x: 50, y: -10, ex: 50, ey: 266, half: 8}], 256, 1.9);
  const deck = (x, y) => x - place.x * 256 < 30 && y - place.y * 256 > 100 && y - place.y * 256 < 130;
  const plant = () => plantTile({...place, cover, fine, roads, ground: () => 20, keepOut: deck, kinds});
  const a = plant(), b = plant();
  assert.deepEqual(a.plants, b.plants);
  assert.ok(a.count > 150, 'plants ' + a.count);
  assert.equal(a.plants.length, a.rows * ROW * 4);
  const {lon, lat} = pixelPlace((place.x + .5) * 256, (place.y + .5) * 256), centre = toEarth(lon, lat, 0);
  let seen = 0;
  for (let k = 0; k < CHUNKS * CHUNKS; k++) {
    const first = a.pieces[6 * k], count = a.pieces[6 * k + 1];
    assert.equal(first % PIECE, 0);
    for (let i = first; i < first + count; i++, seen++) {
      const p = [0, 1, 2].map(axis => a.plants[4 * i + axis] + centre[axis]);
      const at = placePixel(Math.atan2(p[1], p[0]) * 180 / Math.PI, Math.atan2(p[2], Math.hypot(p[0], p[1]) * .9933056200098587) * 180 / Math.PI);
      const x = at.x - place.x * 256, y = at.y - place.y * 256;
      assert.ok(x > -2 && x < 258 && y < 206, `at ${x} ${y}`);
      assert.ok(Math.abs(x - 50) * 1.9 > 7.2, 'on the road at ' + x);
      assert.ok(!(x < 29 && y > 101 && y < 129), 'on the deck');
      const code = a.plants[4 * i + 3];
      assert.ok(Number.isInteger(code) && code >= 0 && code < 16777216 && (code & 15) < kinds.length);
    }
  }
  assert.equal(seen, a.count);
});

test('terminal landscaping fills the bare verges but respects roads, water, exclusion rings and the plant budget', () => {
  const rgba = new Uint8Array(256 * 256 * 4).fill(127);
  const cover = readCover(rgba, 256, 256, 1.9), fine = readFine(rgba, 256, 256);
  const p = placePixel(127.07181, 37.512246);
  const x = Math.floor(p.x / 256), y = Math.floor(p.y / 256);
  const beds = roadsideBeds(x, y);
  assert.ok(beds.length > 15);
  assert.equal(roadsideBeds(55860, 25390), undefined);
  const plants = (opts = {}) => plantTile({x, y, cover, fine, beds, ground: () => 36, kinds, ...opts});
  assert.ok(plants().count > 12);
  assert.equal(plants({limit: 5}).count, 5);
  assert.equal(plants({keepOut: () => true}).count, 0);
  // The cut through the photograph of the old stadium reaches the forecourt.
  // Designed beds outside the actual terminal are still present.
  const clipped = {keepOut: () => true, bedKeepOut: () => false};
  assert.equal(plants(clipped).count, plants().count);
  assert.equal(plants({...clipped, beds: null}).count, 0);
  assert.equal(plants({bedKeepOut: () => true}).count, 0);
  assert.equal(plants({roads: new Float32Array(256 * 256).fill(10)}).count, 0);
  assert.equal(plants({cover: {...cover, water: new Uint8Array(256 * 256).fill(255)}}).count, 0);
});

test('a larger stadium cut also invalidates trees arriving from the previous outline', () => {
  const rings = [[{longitude: 127.07181, latitude: 37.512246}]];
  const local = {x: 55900, y: 25391}, remote = {x: 55700, y: 25391};
  const groves = {
    rings: () => rings, tell() {}, tiles: new Map([[1, {...local}], [2, remote]]),
    jobs: new Map([[3, {...local}]]), arrived: [{...local}], scene: {requestRender() {}}
  };
  Groves.prototype.followRings.call(groves, {});
  Groves.prototype.receive.call(groves, {id: 3, late: false});
  assert.ok(groves.tiles.get(1).stale);
  assert.ok(!remote.stale);
  assert.equal(groves.arrived.length, 2);
  assert.ok(groves.arrived.every(t => t.stale));
});

test('a dark hillside is a wood where the ground is steep; flat ground, rock and roofs stay as the photograph has them', () => {
  // Shade nearly without colour on the left, light rock in the middle, light and restless roofs on the right.
  const rgba = new Uint8Array(256 * 256 * 4);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const v = x < 90 ? 24 + (x * 7 + y * 5) % 9 : x < 160 ? 150 + (x + y) % 5 : (x >> 2) + (y >> 2) & 1 ? 190 : 60;
    rgba.set([v, v + 2, v, 255], 4 * (y * 256 + x));
  }
  const read = () => readCover(rgba, 256, 256, 1.9), flat = read(), before = Uint8Array.from(flat.tree);
  readRelief(flat, u => 30 + 20 * u);
  assert.deepEqual(flat.tree, before);
  assert.ok(flat.sure.every(v => v === 0));
  const steep = readRelief(read(), u => 30 + 200 * u);                     // two metres in five
  assert.ok(share(steep, 'tree', 10, 78, 10, 246) > .95, 'shade ' + share(steep, 'tree', 10, 78, 10, 246));
  assert.ok(share(steep, 'sure', 105, 150, 10, 246) < .02 && share(steep, 'sure', 175, 246, 10, 246) < .05);
  readRelief(read(), () => NaN);                                             // no heights, no change, no error
  const hill = plantTile({x: 55860, y: 25390, cover: steep, fine: readFine(rgba, 256, 256), ground: u => 30 + 200 * u, kinds});
  assert.ok(hill.count > 400, 'plants ' + hill.count);
});

test('the river stays bare under a bridge, where the terrain is level, and a level park keeps its trees', () => {
  // Greenish, rough shade across the water at the bottom of the picture, as beside a bridge.
  const rgba = photograph();
  for (let y = 201; y < 256; y++) for (let x = 120; x < 136; x++) {
    const v = 20 * Math.sin(x * 1.9) * Math.sin(y * 1.7);
    rgba.set([44 + v, 72 + v, 52 + v, 255], 4 * (y * 256 + x));
  }
  const ground = (u, v) => v * 256 > 200 ? 25.6 : 26 + 3 * Math.sin(40 * u) + 200 / 256 - v;
  const cover = readRelief(readCover(rgba, 256, 256, 1.9), ground);
  assert.ok(share(cover, 'water', 120, 136, 224, 250) > .95, 'under the bridge ' + share(cover, 'water', 120, 136, 224, 250));
  assert.equal(share(cover, 'tree', 120, 136, 224, 250), 0);
  const park = readRelief(readCover(photograph(), 256, 256, 1.9), () => 30);    // level like water, but no water near by
  assert.ok(share(park, 'tree', 20, 80, 20, 140) > .6);
});

test('where the map draws water nothing grows, up to its very edge', () => {
  const cover = readCover(photograph(), 256, 256, 1.9), before = share(cover, 'tree', 20, 80, 20, 180);
  assert.equal(readShore(cover, null), cover);
  assert.equal(share(cover, 'tree', 20, 80, 20, 180), before);
  // The bank runs down the wood: metres into the water, below nothing on land.
  readShore(cover, Float32Array.from({length: 256 * 256}, (_, k) => 1.9 * (50 - k % 256)));
  assert.equal(share(cover, 'tree', 0, 50, 0, 256), 0);
  assert.equal(share(cover, 'water', 0, 50, 0, 256), 1);
  assert.ok(share(cover, 'tree', 54, 80, 20, 180) > .5);
});

test('a tile of trees waits while the ground under it is drawn coarser than it is', () => {
  const plants = new Float32Array(4 * 64), pieces = new Float32Array(6 * CHUNKS * CHUNKS), shown = {};
  for (let k = 0; k < 8; k++) { pieces[6 * k] = 8 * k; pieces[6 * k + 1] = 3; plants[4 * 8 * k + 2] = 100 + k; }
  const C = {Cartesian3: Object.assign(function (x, y, z) { Object.assign(this, {x, y, z}); }, {distance: () => shown.far ?? 500}),
    Cartographic: {fromCartesian: p => ({height: p.z})}};
  const own = {C, scene: {globe: {getHeight: place => shown.off === undefined ? undefined : place.height + shown.off(place.height)}}};
  const tile = {count: 24, plants, pieces, middle: {x: 0, y: 0, z: 0}}, stands = () => Groves.prototype.stands.call(own, tile, {});
  assert.equal(stands(), false, 'nothing is drawn there yet');
  assert.equal(tile.probes.length, 5);
  assert.ok(tile.probes.every(p => p.height >= 100), 'plants are asked about, not the gaps between the pieces');
  shown.off = () => 30; assert.equal(stands(), false);
  shown.off = height => height > 105 ? 30 : 0; assert.equal(stands(), true, 'one steep corner does not hold back the rest');
  shown.off = () => 6; assert.equal(stands(), false);
  tile.sits = true; assert.equal(stands(), true, 'what stands does not come and go at the limit');
  shown.off = () => 10; assert.equal(stands(), false);
  shown.far = 3000; assert.equal(stands(), true, 'far away nobody sees it');
});

test('no height, no plant', () => {
  const rgba = photograph(), cover = readCover(rgba, 256, 256, 1.9);
  const none = plantTile({x: 55860, y: 25390, cover, fine: readFine(rgba, 256, 256), ground: () => NaN, kinds});
  assert.equal(none.count, 0); assert.equal(none.rows, 0);
});

test('dark crowns are more often conifers and every surrounding has something to plant', () => {
  const pick = kindPicker(kinds); let dark = 0, light = 0;
  for (let i = 0; i < 200; i++) { dark += pick('tree', 'park', i / 200, 1, 7).evergreen; light += pick('tree', 'park', i / 200, 0, 7).evergreen; }
  assert.ok(dark > 2 * light);
  assert.ok(pick('tree', 'bank', .5, .3, 7));
  assert.equal(pick('reed', 'bank', .5, 0, 2), null);
});

test('tiles are asked for nearest first, finer near the eye, none from very high', () => {
  const eye = placePixel(127.0276, 37.4979), metres = pixelMetres(37.5), tiles = wantedTiles(eye, 200, metres, GROVES.medium);
  assert.ok(tiles.length > 80 && tiles.length < 190, 'tiles ' + tiles.length);
  for (let i = 1; i < tiles.length; i++) assert.ok(tiles[i].distance >= tiles[i - 1].distance);
  assert.equal(tiles[0].distance, 0); assert.equal(tiles[0].detail, 2); assert.equal(tiles.at(-1).detail, 1);
  assert.equal(wantedTiles(eye, 5000, metres, GROVES.high).length, 0);
  assert.ok(wantedTiles(eye, 200, metres, GROVES.handheld).length < 50);
});

test('what lies before the eye is asked for before what is behind it, and the nearest at once', () => {
  const facing = {x: 0, y: -1}, at = (x, y) => askingOrder({x, y, distance: Math.hypot(x, y)}, facing);
  assert.ok(at(0, -1800) < at(900, 0) * 2 && at(0, -1500) < at(0, 600));
  assert.ok(at(0, 200) < at(0, -400), 'close by, every side counts');
  assert.ok(at(0, -800) < at(0, -1600));
});

test('the lines of the plant picture are handed out once and given back', () => {
  const lines = new Lines(10), a = lines.take(4), b = lines.take(4);
  assert.deepEqual([a, b, lines.take(3)], [0, 4, -1]);
  lines.give(a, 4);
  assert.equal(lines.take(3), 0); assert.equal(lines.take(2), 8);
});

test('grades follow the one quality choice; a phone keeps little', () => {
  assert.equal(grovesGrade('high'), 'high'); assert.equal(grovesGrade('auto'), 'medium'); assert.equal(grovesGrade('low'), 'low');
  assert.equal(grovesGrade('high', {handheld: true}), 'handheld'); assert.equal(grovesGrade('high', {lean: true}), 'low');
  const kept = grade => 2 * grade.rows * ROW * 16 / 1048576;      // on the card and, on a PC, beside it
  assert.ok(kept(GROVES.high) <= 20); assert.ok(GROVES.handheld.rows * ROW * 16 <= 2.1 * 1048576);
  assert.equal(COVER_SIZE / COVER_TILES, 128);
  assert.ok(COVER_REACH_M < 3.5 * 256 * pixelMetres(38.5), 'the class map never shows a tile twice');
  // A grade that changes in flight plants nothing again: every grade of a computer holds as much.
  assert.equal(new Set(['high', 'medium', 'low'].map(grade => GROVES[grade].rows)).size, 1);
});

test('packed pictures keep every level down to one pixel, block by block', async () => {
  const levels = packedLevels(2048, 4096), blocks = levels.map(l => l.across / 4 * l.lines);
  assert.deepEqual([levels.length, blocks[0], blocks.at(-1)], [13, 512 * 1024, 1]);
  assert.ok(levels.every(({width, height}, k) => k === 0 || width === Math.max(1, levels[k - 1].width >> 1) && height === Math.max(1, levels[k - 1].height >> 1)));
  for (let k = 1; k < levels.length; k++) assert.equal(levels[k].top, levels[k - 1].top + levels[k - 1].lines, 'one below the other');
  assert.ok(16 * blocks.reduce((a, b) => a + b) < .26 * 4 * 2048 * 4096 * 4 / 3, 'a quarter of the memory');
  assert.equal(await squeeze({PixelFormat: {RGBA_DXT5: 1}}, {s3tc: false, webgl2: true}, {width: 8, height: 8}), null, 'a card that cannot keeps the plain picture');
});

for(const problem of ['framebuffer','program','pass','readback','sync','no fence','cancel','busy','success']){
  test('tree packer releases partial allocations and never forces an unfinished copy on '+problem,async()=>{
    let live=0,reads=0,closed=false;
    const hit=kind=>{if(problem===kind)throw Error(kind);};
    class Allocation{
      constructor(){live++;}
      destroy(){assert.ok(!this.gone);this.gone=true;live--;}
    }
    const gl={fenceSync:()=>problem==='no fence'?null:new Allocation(),flush(){},deleteSync:s=>s.destroy(),
      getSyncParameter(){hit('sync');if(problem==='cancel')closed=true;return problem==='busy'?0:1;},
      isContextLost:()=>false,SIGNALED:1};
    const ctx={s3tc:true,webgl2:true,_gl:gl,
      createViewportQuadCommand(){hit('program');return {shaderProgram:new Allocation(),execute(){}};},
      readPixelsToPBO({y}){if(y>0)hit('readback');return Object.assign(new Allocation(),{getBufferData(){reads++;}});}};
    const C={Texture:Allocation,Framebuffer:class extends Allocation{constructor(){hit('framebuffer');super();}},
      Cartesian4:class{static fromElements(){}},RenderState:{fromCache:()=>({})},BoundingRectangle:class{},
      PassState:class{constructor(){hit('pass');}},PixelFormat:{RGBA_DXT5:1},PixelDatatype:{},Sampler:{}};
    const run=()=>squeeze(C,ctx,{width:8,height:8},{closed:()=>closed,waits:1});
    if(problem==='success'){
      const result=await run();assert.equal(reads,4);assert.equal(live,1);result.destroy();
    }else if(['busy','no fence','cancel'].includes(problem))assert.equal(await run(),null);
    else await assert.rejects(run(),new RegExp(problem));
    if(problem!=='success')assert.equal(reads,0);
    assert.equal(live,0);
  });
}

for(const problem of ['first','second','mipmap']){
  test('both tree bitmaps and all initial textures close after '+problem+' fails',async t=>{
    let live=0,images=0,count=0;
    class Texture{
      constructor(){if(++count===(problem==='first'?1:problem==='second'?2:0))throw Error(problem);live++;}
      generateMipmap(){if(problem==='mipmap')throw Error(problem);}
      destroy(){assert.ok(!this.gone);this.gone=true;live--;}
    }
    const C={Texture,Sampler:class{},TextureWrap:{},TextureMinificationFilter:{},TextureMagnificationFilter:{}};
    const grove=Object.assign(Object.create(Groves.prototype),{kitRoot:'',measure:async()=>{},C,scene:{context:{}}});
    const previous=globalThis.createImageBitmap;
    t.after(()=>{if(previous)globalThis.createImageBitmap=previous;else delete globalThis.createImageBitmap;});
    globalThis.createImageBitmap=async()=>{images++;return {close(){assert.ok(!this.gone);this.gone=true;images--;}};};
    t.mock.method(globalThis,'fetch',async()=>({ok:true,blob:async()=>({})}));
    await assert.rejects(grove.sheets({color:'c',normal:'n',size:[4,4]},'color','normal','size'),new RegExp(problem));
    assert.deepEqual([live,images],[0,0]);
  });
}

test('a first tree sheet can prepare its packer during transfer and release the extra reference on exit',async()=>{
  const shader={destroy(){released++;}},gl={getExtension:()=>({})};
  let warmed=0,released=0,closed=false;
  class DrawCommand{}
  DrawCommand.prototype.aerodtParallelCompile={warm(context,program,frame,budget){
    assert.equal(context,gl);assert.equal(program,shader);
    assert.equal(frame,1);assert.equal(budget,1);
    return ++warmed===2;
  }};
  const scene={frameState:{frameNumber:1},context:{_gl:gl,createViewportQuadCommand(source){
    assert.match(source,/uniform highp sampler2D u_from/);return {shaderProgram:shader};
  }}};
  const start=()=>preparePacking({DrawCommand},scene,()=>closed);
  const first=start();
  assert.equal(warmed,1,'the first link does not block the transfer');
  await first;
  assert.deepEqual([warmed,released],[2,1]);
  const close=start();closed=true;await close;
  assert.deepEqual([warmed,released],[3,2]);
  gl.isContextLost=()=>true;closed=false;await start();
  assert.deepEqual([warmed,released],[3,3],'no new link on a lost context');
  scene.context._gl={getExtension:()=>null};await start();
  assert.deepEqual([warmed,released],[3,3],'no parallel compilation on this card');
});

test('a broken download or a lost context leaves no tree sheet or program waiting behind the new view',async t=>{
  let lost=false,finished=false,images=0,links=0,freed=0;
  class DrawCommand{}
  DrawCommand.prototype.aerodtParallelCompile={warm(){links++;return finished;}};
  const context={webgl2:true,s3tc:true,_gl:{getExtension:()=>({}),isContextLost:()=>lost},
    createViewportQuadCommand(){return {shaderProgram:{destroy(){freed++;}}};}};
  const grove=Object.assign(Object.create(Groves.prototype),{kitRoot:'',measure:async()=>{},
    C:{DrawCommand,TextureWrap:{}},scene:{frameState:{frameNumber:1},context}});
  const read=()=>grove.sheets({color:'c',normal:'n',size:[4,4]},'color','normal','size');
  const old=globalThis.createImageBitmap;
  t.after(()=>{finished=true;if(old)globalThis.createImageBitmap=old;else delete globalThis.createImageBitmap;});
  globalThis.createImageBitmap=async()=>{images++;return {close(){images--;}};};
  t.mock.method(globalThis,'fetch',async url=>({ok:lost||url==='c',blob:async()=>({})}));
  await assert.rejects(read(),/No n/);
  await new Promise(done=>setTimeout(done,40));
  assert.deepEqual([images,links,freed],[0,1,1]);
  lost=true;
  assert.equal(await read(),null);
  assert.equal(images,0);
  assert.equal(links,1,'no link after loss');
});

test('bare crowns are told from blossom and from leaves: only they are drawn as a haze', () => {
  const kit = [{id: 'cherry_a', tint: 'broadleaf', looks: {leaf: {row: 0}, bare: {row: 3, tinted: false}, blossom: {row: 6, tinted: false}}},
    {id: 'oak_a', tint: 'broadleaf', looks: {leaf: {row: 9}, bare: {row: 12, tinted: false}}}, {id: 'pine_a', tint: 'pine', evergreen: true, looks: {leaf: {row: 15}}}];
  const winter = seasonLook('winter', kit).others, spring = seasonLook('spring', kit).others;
  assert.deepEqual([winter[0], winter[2], winter[3], winter[5], winter[6]], [3, 0, 12, 0, -1]);
  assert.ok(winter[1] > 1 && winter[4] > 1 && winter[7] === 0);
  assert.deepEqual([spring[0], spring[2]], [6, .5]);
  assert.match(PICTURE_VERTEX, /a\.other>\.5&&k2\.w<\.25/);
});

test('a card is as wide as its tree from every side, and never cuts one', () => {
  // Two kinds in a sheet of two columns: the first a pole with one long branch on one side of one picture.
  const kit = {cell_px: 128, size: [2048, 384], azimuths: 8, elevations: [5, 30, 65],
    plants: [{looks: {leaf: {row: 0}}}, {looks: {leaf: {row: 3}}}, {looks: {}}]};
  const width = 512, data = new Uint8ClampedArray(4 * width * 96);
  const dot = (x, y) => { data[4 * (y * width + x) + 3] = 255; };
  for (let y = 0; y < 96; y++) for (let k = 0; k < 8; k++) { dot(32 * k + 15, y); dot(32 * k + 16, y); }
  dot(32 * 5 + 9, 40);
  for (let x = 256; x < 512; x++) dot(x, 5);
  const cells = cellBounds({data, width}, kit), [pole, full, none] = [cells[1][0], cells[3][0], cells[6][0]];
  assert.equal(cells.length, 9);
  // The second kind has one line of dots alone, near the top of its cell.
  assert.ok(cells[0][1] === -1 && cells[0][2] === 1, 'a pole as high as its cell');
  assert.ok(pole >= 7 / 16 && pole < .5, String(pole));
  assert.equal(full, 1);
  assert.equal(none, 1);
  assert.match(PICTURE_VERTEX, /vec2 edge=vec2\(corner\.x\*cell\.x,corner\.y<0\.\?cell\.y:cell\.z\)/);
});

test('in depth a tree stands upright, however steeply it is looked at', () => {
  assert.match(PICTURE_VERTEX, /plantDepth\(gl_Position\.w\*upright,/);
});

test('a picture drawn larger than it is gets specks as large as leaves, and only leaves get them', () => {
  // Counted in metres on the tree, so that they stand still with it; nothing is worked out for what is far and small.
  assert.match(PICTURE_VERTEX, /v_edge=vec4\([^;]*k\.x\*size\);/);
  assert.match(PICTURE_FRAGMENT, /if\(fine>0\.\)fine\*=plantLeaf\(c\.rgb\);\s+if\(fine>0\.\)\{\s+big=plantSpeck\(v_at\*v_edge\.w\*/);
  // Finer than a pixel they would crawl: each size goes before that.
  assert.match(PICTURE_FRAGMENT, /\(1\.-smoothstep\(\.45,1\.,metres\*5\.\)\)[^}]*\(1\.-smoothstep\(\.45,1\.,metres\*11\.5\)\)/);
});

test('a phone, which draws twigs in one step alone, lets go of everything it holds', async () => {
  const gone = [], held = name => ({destroy() {gone.push(name);}});
  Groves.prototype.destroy.call({scene: {}, dismiss() {}, clear() {},
    meshes: {textures: [held('texture')], arrays: [held('array')], program: held('program'), twigs: null, nearby: held('nearby')}});
  assert.deepEqual(gone, ['texture', 'array', 'program', 'nearby']);
  const source = await readFile(new URL('../../../visualization/web/groves.js', import.meta.url), 'utf8');
  assert.match(source, /meshes\.twigs=this\.handheld\?null:/);
});

test('the haze of bare crowns fades out within the reach of the trees, before their pieces end', async () => {
  for (const grade of Object.values(GROVES)) assert.ok(grade.haze <= grade.far && grade.haze > grade.thin);
  assert.match(PICTURE_VERTEX, /if\(bare\)v_edge\.y\*=1\.-smoothstep\(\.74\*u_haze,u_haze,far\);/);
  const source = await readFile(new URL('../../../visualization/web/groves.js', import.meta.url), 'utf8');
  assert.match(source, /u_haze:\(\)=>this\.span\.haze/);
  assert.match(source, /far=bare\?this\.span\.haze:/);
  // The page counts the pieces the card thins out: both by the same curve.
  assert.match(source, /\(near-thin\)\/\(\.65\*\(far-thin\)\)/);
  assert.match(PICTURE_VERTEX, /smoothstep\(u_reach\.z,mix\(u_reach\.z,u_reach\.w,\.65\),far\)/);
});

test('near the eye no tree is half gone, and twigs keep what is painted on the ground off them', async () => {
  // Every rank up to the last one is whole while nothing is thinned out; the page asks for as many as the card shows.
  assert.match(PICTURE_VERTEX, /smoothstep\(-\.06,0\.,share-rank\)/);
  const source = await readFile(new URL('../../../visualization/web/groves.js', import.meta.url), 'utf8');
  assert.match(source, /kept=1-\.64\*t\*t\*\(3-2\*t\)\+\.06;/);
  // Every plant belongs to one of the two steps of twigs: before the sky they add to the opacity of the scene, over the
  // ground they take off it, and the air pass keeps asphalt, water and snow behind them by that.
  // Meshes are sorted into the two before they are drawn, so that each is worked out for one of them alone.
  assert.match(PICTURE_VERTEX, /#ifdef FRINGE\s+if\(PLANT_STEP\(a,far\)\)/);
  assert.match(source, /shape\.w\*size>\.03\*far0\?1:0/);
  assert.match(PLANT_GLSL, /#ifdef ONE_STEP\s+#define PLANT_STEP\(a,far\) false\s+#elif defined\(OVER\)\s+#define PLANT_STEP\(a,far\) !plantOver\(a,far\)\s+#else\s+#define PLANT_STEP\(a,far\) plantOver\(a,far\)/);
  assert.match(source, /functionSourceAlpha:C\.BlendFunction\?\.ZERO,functionDestinationAlpha:C\.BlendFunction\?\.ONE_MINUS_SOURCE_ALPHA/);
  // Over water an opacity just under one means a ship or its picture in the water: no twig may leave one like it.
  for (const words of [PICTURE_FRAGMENT, MESH_FRAGMENT]) assert.match(words, /if\(share<\.06\)discard;\s+out_FragColor=vec4\(plantEncode\(light\),share\);/);
  for (const mark of [AFLOAT, MIRRORED, PLAIN]) assert.ok(mark > .955 && 1 - .06 < .955 - 1 / 255);
  assert.match(source, /overGround\(\)\{return !this\.handheld&&this\.scene\.backgroundColor\?\.alpha===0;\}/, 'no further draw on a phone, no hole in a picture');
  const air = await readFile(new URL('../../../visualization/web/atmosphere_pass.js', import.meta.url), 'utf8');
  assert.ok(air.indexOf('vec3 growing=color;') < air.indexOf('roadPavement(color,') && air.indexOf('color=openWater(') < air.indexOf('color=mix(color,growing,twigs);'));
});

test('the pines of the trees stand where the ground draws those of the woods behind them', async () => {
  const pixels = new Uint8Array(await readFile(new URL('../../../models/visual_assets/environment/surface_detail/detail.bin', import.meta.url)));
  const ground = await readFile(new URL('../../../visualization/web/ground_surface.js', import.meta.url), 'utf8');
  assert.match(ground, /mat2\(\.83, \.557, -\.557, \.83\) \* v_gAt\.xy, 5200\., pixel\)\.rb, detailAt\(v_gAt\.xy \+ 77\., 1270\., pixel\)\.gb/);
  assert.deepEqual([STANDS.wide, STANDS.narrow, STANDS.shift, ...STANDS.turn], [5200, 1270, 77, .83, .557]);
  let sum = 0, clear = 0, n = 0;
  for (let e = -6000; e < 6000; e += 130) for (let q = -6000; q < 6000; q += 130, n++) {
    const share = pineShare(standsAt(pixels, e, q)); sum += share; clear += share < .1 || share > .9 ? 1 : 0;
  }
  assert.ok(sum / n > .22 && sum / n < .46, 'share of evergreens ' + sum / n);
  assert.ok(clear / n > .6, 'stands of one kind, not a mixture ' + clear / n);
  const middle = [0, 0, 0, 0];
  assert.ok(pineShare(middle, -.4) > pineShare(middle, .4), 'more on the sunny side');
  assert.ok(pineShare(null) > .1 && pineShare(null) < .7, 'without the pattern as many as anywhere');
});

test('a closed wood is of trees of every width, with gaps between them', () => {
  const rgba = photograph(), wood = readCover(rgba, 256, 256, 1.9); wood.tree.fill(255); wood.water.fill(0);
  const {plants, pieces, count} = plantTile({x: 55860, y: 25390, cover: wood, fine: readFine(rgba, 256, 256), ground: u => 30 + 200 * u, kinds});
  const sizes = [];
  for (let k = 0; k < CHUNKS * CHUNKS; k++) for (let i = pieces[6 * k]; i < pieces[6 * k] + pieces[6 * k + 1]; i++) sizes.push(plants[4 * i + 3] >> 4 & 31);
  sizes.sort((a, b) => a - b);
  assert.ok(count > 800, 'plants ' + count);
  assert.ok(sizes[Math.floor(.9 * count)] - sizes[Math.floor(.1 * count)] >= 9, 'young and old');
});

test('every season has its tints and winter is not green', () => {
  const kinds = [{id: 'oak', tint: 'broadleaf', autumn: [[150, 90, 40], [180, 120, 60]], looks: {leaf: {row: 0}, bare: {row: 3, tinted: false}}},
    {id: 'cherry', tint: 'broadleaf', looks: {leaf: {row: 6}, bare: {row: 9}, blossom: {row: 12, tinted: false}}},
    {id: 'pine', tint: 'pine', evergreen: true, looks: {leaf: {row: 15}}}];
  const year = Object.fromEntries(SEASONS.map(season => [season, seasonLook(season, kinds)]));
  for (const {tints, others} of Object.values(year)) assert.ok(tints.length === KINDS * 8 && tints.every(Number.isFinite) && others.every(Number.isFinite));
  const {winter, summer, autumn, spring} = year;
  assert.ok(summer.tints[1] > summer.tints[0] && autumn.tints[0] > 1.5 * autumn.tints[1], 'green, then russet');
  assert.deepEqual([...winter.others.slice(0, 2)].map(v => v >= 1), [true, true]);
  assert.equal(winter.others[1] > 1, true, 'every oak stands bare');
  assert.deepEqual([...spring.others.slice(3, 5)].map(v => Math.round(v)), [12, 1], 'cherries blossom');
  for (const {others, tints} of Object.values(year)) assert.ok(others[7] === 0 && tints[17] > tints[16], 'pines stay as they are');
});

test('the crowns carry as much snow as falls: a dust, a cover, and in a heavy fall on what leans as well', () => {
  assert.equal(crownSnow(0), 0); assert.equal(crownSnow(undefined), 0);
  const steps = [.1, .25, .4, .6, .8, 1].map(crownSnow);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
  assert.ok(steps[1] < .2 && Math.abs(steps[3] - 1) < .05 && steps[5] === 2, steps.join());
});

test('every plant is read as the kind it was written as, whatever else its number holds', () => {
  // The number fills all 24 bits that a float keeps whole. Half a step more is not one of them any longer.
  const bright = 15 * 2 ** 20 + 5;
  assert.equal(Math.fround(bright), bright);
  assert.equal(Math.fround(bright + .5) & 15, 6, 'what a rounding would make of a maple');
  assert.match(PLANT_GLSL, /int code=int\(p\.w\);/);
});

test('the shade under a tree lies on the ground that is drawn, and houses come over it', async () => {
  const source = await readFile(new URL('../../../visualization/web/groves.js', import.meta.url), 'utf8');
  // A flat patch held against rough ground is cut to pieces: the ground's own depth says where the shade falls.
  assert.match(PATCH_FRAGMENT, /czm_unpackDepth\(texture\(u_ground,/);
  assert.match(source, /patches\.pass=C\.Pass\.TERRAIN_CLASSIFICATION/);
  // A map without ground in view has no such depth.
  assert.match(source, /globeDepthTexture\?\?context\.defaultTexture/);
});

test('the shader words fit the numbers the page gives them', async () => {
  const source = await readFile(new URL('../../../visualization/web/groves.js', import.meta.url), 'utf8');
  const given = new Set([...source.matchAll(/\b(u_[a-zA-Z]+):\(\)=>/g)].map(m => m[1]));
  const words = PICTURE_VERTEX + PICTURE_FRAGMENT + MESH_VERTEX + MESH_FRAGMENT + PATCH_VERTEX + PATCH_FRAGMENT;
  for (const [, name] of words.matchAll(/uniform (?:highp )?\w+ (u_[a-zA-Z]+)/g)) assert.ok(given.has(name), name);
  assert.ok(PLANT_GLSL.includes(`u_kind[${2 * KINDS}]`) && PLANT_GLSL.includes(`u_tint[${2 * KINDS}]`));
  // The depth is the corners' alone, or the card could not skip what is hidden; the engine must find its words.
  assert.ok(!/gl_FragDepth/.test(words) && /\s+czm_vertexLogDepth\(/.test(PICTURE_VERTEX) && /\s+czm_writeLogDepth\(/.test(PICTURE_FRAGMENT));
  assert.ok(LIGHT_GLSL.includes('plantLight'));
});
