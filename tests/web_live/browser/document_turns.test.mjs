import test from 'node:test';
import assert from 'node:assert/strict';
import {takeDocumentTurns, branchSizes, DOCUMENT_TURN_MS, PIECE_TILES, LEAST_TILES} from '../../../visualization/web/document_turns.js';

// A stand-in for the parts of Cesium 1.143 a document goes through. Making one tile costs `cost` ms on a clock the
// test moves, and what a tile holds is noted so that two trees can be compared.
function cesium({cost = .1, version = '1.143.0'} = {}) {
  const time = {now: 0};
  class Cesium3DTile {
    constructor(tileset, header, parent) {Object.assign(this, {_tileset: tileset, header, parent, children: [], _depth: parent ? parent._depth + 1 : 0, _contentState: 0, hasTilesetContent: false, hasRenderableContent: true, _touchedFrame: 0, checked: 0});}
    isDestroyed() {return this.destroyed === true;}
    async requestContent() {
      this._contentState = 1; this._tileset.statistics.numberOfPendingRequests++;
      const json = await this.answer;
      this.hasTilesetContent = true; this.hasRenderableContent = false;
      try {
        const content = await Promise.resolve(C.Cesium3DTileContentFactory.externalTileset(this._tileset, this, {}, json));
        this._tileset.statistics.numberOfPendingRequests--;
        if (this.isDestroyed()) return undefined;
        this._contentState = 2;
        return content;
      } catch (error) {
        this._tileset.statistics.numberOfPendingRequests--;
        if (this.isDestroyed()) return undefined;
        this._contentState = 5;
        throw error;
      }
    }
  }
  class Cesium3DTileset {
    constructor() {this.statistics = {numberOfTilesTotal: 0, numberOfPendingRequests: 0}; this._cullWithChildrenBounds = true; this.passes = 0; this.aerodtPhotoRequests = true;}
    prePassesUpdate() {this.passes++;}
    loadTileset(resource, json, parentTile) {
      const make = (header, parent) => {
        const tile = new Cesium3DTile(this, header, parent);
        time.now += cost; this.statistics.numberOfTilesTotal++;
        parent?.children.push(tile);
        for (const child of header.children ?? []) make(child, tile);
        C.Cesium3DTileOptimizations.checkChildrenWithinParent(tile);
        return tile;
      };
      return make(json.root, parentTile);
    }
  }
  const C = {VERSION: version, Cesium3DTile, Cesium3DTileset, Cesium3DTileContentState: {UNLOADED: 0, FAILED: 5},
    Cesium3DTileOptimizations: {checkChildrenWithinParent(tile) {tile.checked = tile.children.length;}},
    Cesium3DTileContentFactory: {externalTileset(tileset, tile, resource, json) {tileset.loadTileset(resource, json, tile); return {tile, ready: true};}}};
  return {C, time};
}
const document = (tiles, wide = 8) => {
  const root = {name: 'r', children: []}, line = [root];
  for (let i = 1; i < tiles; i++) {
    const parent = line[Math.floor((i - 1) / wide)], child = {name: `${parent.name}.${i}`, children: []};
    parent.children.push(child); line.push(child);
  }
  return {asset: {version: '1.0'}, root};
};
const tree = tile => [tile.header.name, tile._depth, tile.checked, tile.children.map(tree)];
const settle = async () => {for (let i = 0; i < 8; i++) await null;};
function city(options) {
  const {C, time} = cesium(options), turns = takeDocumentTurns(C, {clock: () => time.now});
  const tileset = new C.Cesium3DTileset();
  let frameNumber = 0;
  const arrive = json => {const tile = new C.Cesium3DTile(tileset, {name: 'leaf'}); tile.answer = Promise.resolve(json); tile._touchedFrame = frameNumber; tile.done = tile.requestContent(); return tile;};
  const frame = (state = {}) => {const before = time.now; tileset.prePassesUpdate({frameNumber: ++frameNumber, ...state}); return time.now - before;};
  return {C, time, turns, tileset, arrive, frame};
}

test('a document that comes alone is made at once, as before', async () => {
  const {tileset, arrive} = city(), tile = arrive(document(20));
  await settle();
  assert.equal(tile._contentState, 2);
  assert.equal(tile.children.length, 1);
  assert.equal(tileset.statistics.numberOfTilesTotal, 20);
  assert.equal(tileset.statistics.numberOfPendingRequests, 0);
});

test('documents that land together share the frames, in the order they came', async () => {
  const {tileset, arrive, frame} = city({cost: .1}), made = [];
  const tiles = Array.from({length: 6}, (_, i) => {const tile = arrive(document(70)); tile.done.then(() => made.push(i)); return tile;});
  await settle();
  const spent = [];
  for (let i = 0; i < 40 && made.length < 6; i++) {spent.push(frame()); await settle();}
  assert.deepEqual(made, [0, 1, 2, 3, 4, 5]);
  assert.ok(tiles.every(tile => tile._contentState === 2));
  // A frame ends its turn within one piece of its share, and none is spent waiting while there is work.
  const most = Math.max(DOCUMENT_TURN_MS, LEAST_TILES * .1) + 2 * PIECE_TILES * .1;
  assert.ok(Math.max(...spent) <= most, `${Math.max(...spent)} ms`);
  assert.ok(spent.length >= 5);
  assert.equal(tileset.passes, spent.length, 'the engine keeps its own work of the frame');
});

test('a long document is made in pieces, is never seen half made, and is the same tree in the end', async () => {
  const plain = cesium(), whole = new plain.C.Cesium3DTile({}, {name: 'leaf'}), json = document(463);
  const set = new plain.C.Cesium3DTileset(); set.loadTileset({}, document(463), whole);
  const {tileset, arrive, frame} = city({cost: .1}), tile = arrive(json), given = JSON.stringify(json);
  await settle();
  let frames = 0;
  while (tile._contentState !== 2 && frames < 60) {
    assert.equal(tile.children.length, 0, 'nothing hangs in the city before it is whole');
    frame(); await settle(); frames++;
  }
  assert.ok(frames > 3);
  assert.deepEqual(tree(tile.children[0]), tree(whole.children[0]));
  assert.equal(tile.children[0].parent, tile);
  assert.equal(tileset.statistics.numberOfTilesTotal, 463);
  assert.equal(JSON.stringify(json), given, 'the document itself is left as it came');
  assert.equal(branchSizes(json.root).get(json.root), 463);
});

test('a tile the view has left, or that was destroyed, gives its place away and is no failure', async () => {
  const {tileset, turns, arrive, frame} = city({cost: 1});
  const first = arrive(document(200)), left = arrive(document(100)), gone = arrive(document(100)), wanted = arrive(document(10));
  await settle();
  left._request = {cancelled: true}; left._touchedFrame = -5;
  gone.destroyed = true;
  for (let i = 0; i < 30; i++) {frame(); first._touchedFrame = wanted._touchedFrame = 1e9; await settle();}
  assert.equal(first._contentState, 2);
  assert.equal(wanted._contentState, 2);
  assert.equal(await left.done, undefined);
  assert.deepEqual([left._contentState, left.hasTilesetContent, left.hasRenderableContent, left.children.length], [0, false, true, 0]);
  assert.equal(await gone.done, undefined);
  assert.equal(turns.stats(tileset).dropped, 2);
  assert.equal(tileset.statistics.numberOfPendingRequests, 0);
  assert.equal(tileset.statistics.numberOfTilesTotal, 210, 'tiles made for a dropped document are not counted');
});

test('a frame of another eye in between does not take a document from the view that waits for it', async () => {
  const {tileset, turns, arrive, frame} = city({cost: .12}), tile = arrive(document(463));
  await settle();
  let pictures = 0;
  while (tile._contentState === 1 && pictures < 60) {
    // The cockpit's external camera draws before every third picture of a slow map. What it does not see is cancelled
    // at the end of its frame (cancelOutOfViewRequests of 1.143).
    if (pictures++ % 3 === 2) {frame(); tile._request = {cancelled: true};}
    frame(); tile._touchedFrame = tileset.passes; await settle();
  }
  assert.equal(tile._contentState, 2, 'one long document, asked for once, is there after its few turns');
  assert.ok(pictures < 12, `${pictures} pictures`);
  assert.equal(turns.stats(tileset).dropped, 0);
});

test('nothing waits under a loading cover, and other tilesets are not touched', async () => {
  const {C, tileset, arrive, frame} = city({cost: 1});
  C.Cesium3DTile.prototype.aerodtTileBudget = {covered: true, budgetMs: 14};
  const behind = [arrive(document(100)), arrive(document(100))];
  await settle();
  assert.ok(behind.every(tile => tile._contentState === 2));
  C.Cesium3DTile.prototype.aerodtTileBudget = {covered: false, budgetMs: 3};
  const line = [arrive(document(100)), arrive(document(100))];
  await settle();
  assert.equal(line[1]._contentState, 1);
  // The cover comes back: what stands in line is made in the next frame.
  C.Cesium3DTile.prototype.aerodtTileBudget = {covered: true, budgetMs: 14};
  frame(); await settle();
  assert.ok(line.every(tile => tile._contentState === 2));
  C.Cesium3DTile.prototype.aerodtTileBudget = undefined;
  tileset.aerodtPhotoRequests = false;
  const osm = [arrive(document(100)), arrive(document(100))];
  await settle();
  assert.ok(osm.every(tile => tile._contentState === 2));
});

test('a map that draws only when asked to is asked for another picture while documents wait', async () => {
  const {arrive, frame} = city({cost: 1}); arrive(document(200)); await settle();
  const afterRender = [];
  frame({afterRender});
  assert.equal(afterRender.length, 1); assert.equal(afterRender[0](), true);
});

test('an unknown engine keeps its own way, and release gives it back with nothing left in line', async () => {
  assert.equal(takeDocumentTurns(cesium({version: '1.144.0'}).C), null);
  assert.equal(takeDocumentTurns({VERSION: '1.143.0'}), null);
  const plain = cesium(), before = plain.C.Cesium3DTileContentFactory.externalTileset;
  const handle = takeDocumentTurns(plain.C);
  assert.equal(takeDocumentTurns(plain.C), handle, 'one set of turns however many cities are loaded');
  handle.release();
  assert.equal(plain.C.Cesium3DTileContentFactory.externalTileset, before);
  const {turns, arrive} = city({cost: 1}), tile = arrive(document(300));
  await settle(); assert.equal(tile._contentState, 1);
  turns.release(); await settle();
  assert.equal(tile._contentState, 2);
});

test('destroying a city settles waiting requests without another frame or a failed tile', async () => {
  const {C, time} = cesium({cost: .5}), proto = C.Cesium3DTileset.prototype;
  const destroy = proto.destroy = function () {this.destroyed = true; return 'removed';};
  const turns = takeDocumentTurns(C, {clock: () => time.now});
  const set = new C.Cesium3DTileset();
  const requests = Array.from({length: 3}, () => {
    const tile = new C.Cesium3DTile(set, {name: 'leaf'});
    tile.answer = Promise.resolve(document(463));
    return tile.requestContent();
  });
  await settle();
  assert.equal(turns.stats(set).waiting, 3);
  assert.ok(set.statistics.numberOfTilesTotal > 0);
  assert.equal(set.destroy(), 'removed');
  await settle();
  assert.equal(turns.stats(set).waiting, 0);
  assert.equal(turns.stats(set).dropped, 3);
  assert.equal(set.statistics.numberOfTilesTotal, 0);
  assert.equal(set.statistics.numberOfPendingRequests, 0);
  assert.deepEqual(await Promise.all(requests), [undefined, undefined, undefined]);
  turns.release();
  assert.equal(proto.destroy, destroy);
});

test('a locked document hook is left alone and an old release cannot unhook a replacement', () => {
  const {C} = cesium(), proto = C.Cesium3DTileset.prototype;
  const first = takeDocumentTurns(C);
  first.release();
  const next = takeDocumentTurns(C);
  const later = proto.prePassesUpdate = () => {};
  first.release();
  assert.equal(proto.aerodtDocumentTurns, next);
  next.release();
  assert.equal(proto.prePassesUpdate, later);
  const before = C.Cesium3DTileContentFactory.externalTileset;
  Object.freeze(C.Cesium3DTile.prototype);
  assert.equal(takeDocumentTurns(C), null);
  assert.equal(C.Cesium3DTileContentFactory.externalTileset, before);
});
