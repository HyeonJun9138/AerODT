// Cesium 1.143 decides whether a billboard vertex buffer is STATIC_DRAW or
// STREAM_DRAW from the properties changed since its last rebuild. A route
// label fades at annotation cadence, between display frames. A single letter
// changing opacity can thus flip the hint twice and rewrite the whole city.
//
// Keep the allocated layout for large map label collections. The engine still
// updates each dirty glyph/background, and still rebuilds for a changed atlas,
// new or removed glyphs, etc. Only the optional change of usage hint is skipped.
// Scope this to the viewer's default entity labels, never the engine prototype.
const MIN_BILLBOARDS = 128;
// All properties evaluated by the 1.143 LabelVisualizer. The label primitives
// still run each frame (distance display, projection, clamping, etc.). Only
// re-applying constant Entity values to those same primitives can be skipped.
const LABEL_PROPERTIES = [
  'show', 'text', 'scale', 'font', 'style', 'fillColor', 'outlineColor', 'outlineWidth',
  'showBackground', 'backgroundColor', 'backgroundPadding', 'pixelOffset', 'eyeOffset',
  'heightReference', 'horizontalOrigin', 'verticalOrigin', 'translucencyByDistance',
  'pixelOffsetScaleByDistance', 'scaleByDistance', 'distanceDisplayCondition', 'disableDepthTestDistance',
];

function restFixedLabels(visualizer) {
  const collection = visualizer?._entityCollection, update = visualizer?.update;
  if (!collection?.collectionChanged?.addEventListener || typeof update !== 'function') return;
  const own = Object.hasOwn(visualizer, 'update');
  const fixed = new WeakSet();
  let dirty = true, quiet = false, count = -1;
  function invalidate(entity) {
    if (fixed.delete(entity) || entity.label) dirty = true;
  }
  // EntityCollection forwards definitionChanged (including nested setValue,
  // parent visibility, additions and removal). One listener for the entire map.
  const remove = collection.collectionChanged.addEventListener((_, added, removed, changed) => {
    added.forEach(invalidate);
    removed.forEach(invalidate);
    changed.forEach(invalidate);
  });
  function constant({entity}) {
    if (fixed.has(entity)) return true;
    if (entity.availability || !entity.label || entity.position?.isConstant !== true) return false;
    for (const name of LABEL_PROPERTIES) {
      const prop = entity.label[name];
      if (prop != null && prop.isConstant !== true) return false;
    }
    fixed.add(entity);
    return true;
  }
  function refresh(time) {
    const rows = this._items?.values;
    if (!Array.isArray(rows) || rows.length < MIN_BILLBOARDS || this._cluster?.enabled || collection._suspendCount) {
      dirty = true;
    } else if (dirty || count !== rows.length) {
      count = rows.length;
      dirty = false;
      quiet = rows.every(constant);
    } else if (quiet) return true;
    let ready;
    try {
      ready = update.call(this, time);
      return ready;
    } finally {
      if (!ready) dirty = true;
    }
  }
  visualizer.update = refresh;
  return () => {
    remove();
    if (visualizer.update !== refresh) return;
    if (own) visualizer.update = update;
    else delete visualizer.update;
  };
}

function keepUsage(batch) {
  const compute = batch?.computeNewBuffersUsage;
  if (typeof compute !== 'function') return;
  const own = Object.hasOwn(batch, 'computeNewBuffersUsage');
  function stable() {
    if (this._vaf && this.length >= MIN_BILLBOARDS) return false;
    return compute.call(this);
  }
  batch.computeNewBuffersUsage = stable;
  return () => {
    if (batch.computeNewBuffersUsage !== stable) return;
    if (own) batch.computeNewBuffersUsage = compute;
    else delete batch.computeNewBuffersUsage;
  };
}

export function mapLabelBuffers(C, viewer) {
  if (C?.VERSION !== '1.143.0') return null;
  let labels, glyphs, backgrounds, resume;
  const release = () => {
    glyphs?.();
    backgrounds?.();
    resume?.();
    labels = glyphs = backgrounds = resume = undefined;
  };
  return {
    sync() {
      // The cluster allocates these on the first label and may replace them.
      const source = viewer.dataSourceDisplay?.defaultDataSource;
      const next = source?.clustering?._labelCollection;
      if (labels === next) return;
      release();
      labels = next;
      glyphs = keepUsage(labels?._glyphBillboardCollection);
      backgrounds = keepUsage(labels?._backgroundBillboardCollection);
      if (labels && typeof C.LabelVisualizer === 'function') {
        resume = restFixedLabels(source._visualizers?.find?.(item => item instanceof C.LabelVisualizer));
      }
    },
    release,
  };
}
