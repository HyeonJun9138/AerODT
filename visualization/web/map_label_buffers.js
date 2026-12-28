// Cesium 1.143 decides whether a billboard or point vertex buffer is STATIC_DRAW
// or STREAM_DRAW from the properties changed since its last rebuild. A route
// label fades at annotation cadence, between display frames. A single letter
// changing opacity can thus flip the hint twice and rewrite the whole city.
// The deck lamps are the same case: stepped every second frame, all 6,462 of
// them were rewritten in one frame out of four, those of far decks included.
//
// Keep the allocated layout for large collections. The engine still updates
// each dirty glyph/background/point, and still rebuilds for a changed atlas,
// new or removed glyphs, etc. Only the optional change of usage hint is skipped.
// Scope this to the collections named by the caller, never the engine prototype.
import {restSettledEntities} from './settled_annotations.js';

const ENGINE = '1.143.0';
const MIN_ENTRIES = 128;

// `keepUsage(C, collection)`: a BillboardCollection or PointPrimitiveCollection
// that is written between frames keeps its buffers. Answers how to undo it, or
// nothing where this engine cannot be helped.
//
// `often` names what is written all the time in a collection of points, as
// PointPrimitive names it (['COLOR_INDEX']): that gets a stream buffer of its
// own, whatever the size of the collection. Properties of one usage share a
// buffer, 96 bytes a point, and a write to one of them would send them all.
export function keepUsage(C, batch, often = []) {
  const compute = batch?.computeNewBuffersUsage;
  if (C?.VERSION !== ENGINE || typeof compute !== 'function') return;
  const own = Object.hasOwn(batch, 'computeNewBuffersUsage');
  const usage = batch._buffersUsage, stream = C.WebGLConstants?.STREAM_DRAW;
  const streamed = Array.isArray(usage) && stream ? often.map(name => C.PointPrimitive?.[name]).filter(index => usage[index] !== undefined) : [];
  for (const index of streamed) usage[index] = stream;
  function stable() {
    // Without a buffer there is nothing to keep; the first one is made when points are added.
    if (streamed.length) return !this._vaf && this._pointPrimitivesToUpdateIndex > 0;
    if (this._vaf && this.length >= MIN_ENTRIES) return false;
    return compute.call(this);
  }
  batch.computeNewBuffersUsage = stable;
  // The engine counts what has changed since the last new buffer and writes all of that for every changed point. In
  // buffers that are kept, one lamp grown smaller in the haze had every later step of the colours send the sizes and
  // places of all lamps with them (620 instead of 103 kB). What has been written counts no longer.
  const note = batch._updatePointPrimitive;
  if (streamed.length && typeof note === 'function') batch._updatePointPrimitive = function (point, property) {
    if (!this._pointPrimitivesToUpdateIndex) this._propertiesChanged.fill(0);
    return note.call(this, point, property);
  };
  return () => {
    if (streamed.length) delete batch._updatePointPrimitive;
    if (batch.computeNewBuffersUsage !== stable) return;
    if (own) batch.computeNewBuffersUsage = compute;
    else delete batch.computeNewBuffersUsage;
  };
}

// The viewer's own entities: their buffers keep their layout and what cannot
// change is left out of the visualizers' loop (settled_annotations.js).
export function mapLabelBuffers(C, viewer) {
  if (C?.VERSION !== ENGINE) return null;
  let labels, points, visualizers, undo = [];
  const release = () => {
    for (const step of undo) step?.();
    undo = [];
    labels = points = visualizers = undefined;
  };
  return {
    sync() {
      // The cluster allocates these on the first label or point and may replace them.
      const source = viewer.dataSourceDisplay?.defaultDataSource, cluster = source?.clustering;
      if (labels === cluster?._labelCollection && points === cluster?._pointCollection && visualizers === source?._visualizers) return;
      release();
      labels = cluster?._labelCollection;
      points = cluster?._pointCollection;
      visualizers = source?._visualizers;
      undo = [keepUsage(C, labels?._glyphBillboardCollection), keepUsage(C, labels?._backgroundBillboardCollection),
        keepUsage(C, points), restSettledEntities(C, visualizers)];
    },
    release,
  };
}
