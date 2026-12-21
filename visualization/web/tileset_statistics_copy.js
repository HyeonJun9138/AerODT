// Stops Cesium copying every tileset's texture reference counts twice a frame.
//
// Cesium3DTilesetStatistics.clone copies a tileset's statistics into its
// per-pass and last-frame snapshots, and in 1.143 that copy includes
// texturesReferenceCounterById: an object spread of one entry per loaded
// texture (1,958 for the V-World city at cockpit height). Every tileset update
// clones twice (the pass snapshot and the load-progress snapshot), so each
// frame built two fresh objects of thousands of keys: 0.9 ms of main thread
// per frame and a tenth of the page's garbage over an 18 s cockpit turn
// (2026-09-23).
//
// Only the live statistics object reads or writes the counts (as content is
// loaded or unloaded); the snapshots are read for their numbers alone. So the
// snapshots now hold the live object's counts instead of a copy of them, and
// every other field is still copied by Cesium's own clone. Display only;
// revalidate against the Cesium source when upgrading.
const NOTHING = Object.freeze({});

export function shareTextureCounts(C) {
  const Statistics = C?.Cesium3DTilesetStatistics;
  if (typeof Statistics?.clone !== 'function') return null;
  if (Statistics.aerodtSharedCounts) return Statistics.aerodtSharedCounts;
  const clone = Statistics.clone;
  Statistics.clone = function (statistics, result) {
    const counts = statistics?.texturesReferenceCounterById;
    if (!counts || typeof counts !== 'object' || !result) return clone.call(this, statistics, result);
    statistics.texturesReferenceCounterById = NOTHING;
    try {
      return clone.call(this, statistics, result);
    } finally {
      statistics.texturesReferenceCounterById = counts;
      result.texturesReferenceCounterById = counts;
    }
  };
  const handle = {
    release() {
      if (Statistics.clone !== clone) Statistics.clone = clone;
      delete Statistics.aerodtSharedCounts;
    },
  };
  Statistics.aerodtSharedCounts = handle;
  return handle;
}
