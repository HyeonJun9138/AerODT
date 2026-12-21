import test from 'node:test';
import assert from 'node:assert/strict';
import {shareTextureCounts} from '../../../../digital_twin/visualization/web/tileset_statistics_copy.js';

// Cesium3DTilesetStatistics as in 1.143: the counts are kept by the live object
// as content loads and unloads, and clone spreads them into every snapshot.
function cesium() {
  class Cesium3DTilesetStatistics {
    constructor() {this.selected = 0; this.numberOfPendingRequests = 0; this.texturesByteLength = 0; this.texturesReferenceCounterById = {};}
    incrementLoadCounts(ids) {
      for (const id of ids) {
        const count = this.texturesReferenceCounterById[id] ?? 0;
        if (count === 0) this.texturesByteLength += 10;
        this.texturesReferenceCounterById[id] = count + 1;
      }
    }
    decrementLoadCounts(ids) {
      for (const id of ids) {
        const count = this.texturesReferenceCounterById[id];
        if (count === 1) {delete this.texturesReferenceCounterById[id]; this.texturesByteLength -= 10;}
        else this.texturesReferenceCounterById[id] = count - 1;
      }
    }
  }
  Cesium3DTilesetStatistics.clone = function (statistics, result) {
    result.selected = statistics.selected;
    result.numberOfPendingRequests = statistics.numberOfPendingRequests;
    result.texturesByteLength = statistics.texturesByteLength;
    result.texturesReferenceCounterById = {...statistics.texturesReferenceCounterById};
  };
  return {Cesium3DTilesetStatistics};
}

test('snapshots take every number but share the live texture counts instead of copying them', () => {
  const C = cesium(), handle = shareTextureCounts(C);
  assert.ok(handle); assert.equal(shareTextureCounts(C), handle, 'installed once');
  const live = new C.Cesium3DTilesetStatistics(), last = new C.Cesium3DTilesetStatistics(), pass = new C.Cesium3DTilesetStatistics();
  const counts = live.texturesReferenceCounterById;
  live.incrementLoadCounts(['a', 'b', 'a']);
  Object.assign(live, {selected: 114, numberOfPendingRequests: 3});
  C.Cesium3DTilesetStatistics.clone(live, pass);
  C.Cesium3DTilesetStatistics.clone(live, last);
  for (const snapshot of [pass, last]) {
    assert.equal(snapshot.selected, 114); assert.equal(snapshot.numberOfPendingRequests, 3); assert.equal(snapshot.texturesByteLength, 20);
    assert.equal(snapshot.texturesReferenceCounterById, counts, 'the live object, not a copy');
  }
  assert.equal(live.texturesReferenceCounterById, counts, 'the live object keeps its own counts');
  assert.deepEqual(counts, {a: 2, b: 1});
  // The live object goes on counting exactly as before; snapshot numbers stay snapshots.
  live.decrementLoadCounts(['a', 'b']); live.selected = 90;
  assert.deepEqual(live.texturesReferenceCounterById, {a: 1});
  assert.equal(live.texturesByteLength, 10);
  assert.equal(pass.selected, 114);
  assert.equal(pass.texturesByteLength, 20);
});

test('the live statistics count identically with and without the change', () => {
  const reference = cesium(), patched = cesium();
  shareTextureCounts(patched);
  const run = C => {
    const live = new C.Cesium3DTilesetStatistics(), last = new C.Cesium3DTilesetStatistics();
    const loads = [['a', 'b'], ['b', 'c'], ['a'], ['d', 'a']];
    for (const [i, ids] of loads.entries()) {
      live.incrementLoadCounts(ids); C.Cesium3DTilesetStatistics.clone(live, last);
      if (i % 2) live.decrementLoadCounts(loads[i - 1]);
      C.Cesium3DTilesetStatistics.clone(live, last);
    }
    return {counts: {...live.texturesReferenceCounterById}, bytes: live.texturesByteLength, snapshot: {...last.texturesReferenceCounterById}};
  };
  assert.deepEqual(run(patched), run(reference));
});

test('release returns clone to Cesium', () => {
  const C = cesium(), original = C.Cesium3DTilesetStatistics.clone, handle = shareTextureCounts(C);
  handle.release();
  assert.equal(C.Cesium3DTilesetStatistics.clone, original);
  assert.equal(C.Cesium3DTilesetStatistics.aerodtSharedCounts, undefined);
});
