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
  let labels, points, visualizers, undo = [], warm;
  const stop = () => {
    // EntityCluster keeps indices for all later labels. Return this slot
    // through the same cluster rather than splicing its collection.
    if (warm?.label && warm.cluster._labelCollection === labels && !labels.isDestroyed?.())
      warm.cluster.removeLabel(warm.owner);
    warm = undefined;
  };
  function prepareNext() {
    if (!warm) return;
    const number = viewer.scene?.frameState?.frameNumber;
    if (number != null && number === warm.frame) return;
    warm.frame = number;
    if (!warm.route.visible || !warm.route.labelsVisible || labels.isDestroyed?.()) return stop();
    // A frame number can advance before the cluster processes its queue
    // during opening. Give unread text one more draw before replacing it.
    // Never wait for texture uploads or block on a hidden collection.
    if (!warm.retried && warm.label?._rebindAllGlyphs === true) {
      warm.retried = true;
      viewer.scene?.requestRender?.();
      return;
    }
    warm.retried = false;
    if (warm.at >= warm.chars.length) return stop();
    const batch = viewer.scene?.aerodtCovered ? 9 : warm.batch;
    const text = warm.chars.slice(warm.at, warm.at + batch).join('');
    warm.at += batch;
    if (!warm.label) {
      warm.label = warm.cluster.getLabel(warm.owner);
      warm.label.show = false;
      warm.label.font = warm.route.labelFont(12);
      warm.label.verticalOrigin = C.VerticalOrigin.BOTTOM;
    }
    warm.label.text = text;
    viewer.scene?.requestRender?.();
  }
  const release = () => {
    stop();
    for (const step of undo) step?.();
    undo = [];
    labels = points = visualizers = undefined;
  };
  return {
    // The overview clips the routes. On a jump to the aircraft hundreds of
    // names enter range together. Cesium measures a new glyph by attaching
    // a canvas to the page and forcing layout. Reuse its own atlas, without
    // opening any distance gate or adding an entity to the viewer.
    prepareRoute(route, handheld) {
      stop();
      if (!route?.visible || !route.labelsVisible || !route.waitingLabels?.size || !labels) return;
      const cluster = viewer.dataSourceDisplay?.defaultDataSource?.clustering;
      if (cluster?._labelCollection !== labels || !cluster.getLabel || !cluster.removeLabel || !C.createGuid) return;
      const eye = viewer.scene?.aerodtCovered && viewer.camera?.positionWC;
      // Route-file order can put the entire other city in front of the
      // region being opened. Sort only the small opening list, never frames.
      const chars = new Set(), limit = handheld ? (eye ? 128 : 80) : 192;
      // Include the actual near-only text (even the space and line break).
      // Share the existing atlas and bound its share of the opening list.
      if (eye && route.approachLabels) {
        for (const text of route.approachLabels()) {
          for (const ch of text) {
            chars.add(ch);
            if (chars.size >= 32) break;
          }
          if (chars.size >= 32) break;
        }
      }
      const ranked = [];
      if (eye) {
        for (const [entity,{point}] of route.waitingLabels) {
          const d2 = point ? (point.x-eye.x)**2 + (point.y-eye.y)**2 + (point.z-eye.z)**2 : Infinity;
          ranked.push({entity,d2});
        }
        ranked.sort((a,b)=>a.d2-b.d2);
      }
      for (const entity of eye ? ranked.map(row=>row.entity) : route.waitingLabels.keys()) {
        const property = entity.label?.text;
        if (!property || property.isConstant === false) continue;
        const text = property.getValue?.() ?? property;
        if (typeof text !== 'string') continue;
        for (const char of text) {
          if (!/\s/.test(char)) chars.add(char);
          if (chars.size >= limit) break;
        }
        if (chars.size >= limit) break;
      }
      if (chars.size) warm = {route, cluster, owner:{id:C.createGuid()}, chars:[...chars], batch:handheld ? 4 : 7, at:0};
    },
    sync() {
      // The cluster allocates these on the first label or point and may replace them.
      const source = viewer.dataSourceDisplay?.defaultDataSource, cluster = source?.clustering;
      if (labels === cluster?._labelCollection && points === cluster?._pointCollection && visualizers === source?._visualizers)
        return prepareNext();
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
