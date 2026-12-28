// Leaves the points, names and lines of the map that cannot change out of
// Cesium's per-frame loop.
//
// Cesium's visualizers go through every entity in every drawn frame, read each
// property again (a dozen for a point, twenty for a name) and hand the value to
// a primitive that already has it. For the route network, 342 waypoints and 486
// links fixed in place, that was 12.7 ms of a frame of a turn under phone
// conditions; and one name whose opacity changed had all the others read again.
//
// An entity whose properties are all constant is read once after each change
// and then rests. Whatever Cesium reports wakes it: a new graphics object, an
// edited or replaced property, its own or its parent's show, an addition. One
// with a property that is not constant, or with an availability, is read in
// every frame as before. The primitives themselves run every frame as ever
// (distance, projection, clamping): only handing them the same values again is
// left out. Display only; revalidate against the Cesium source when upgrading.
const POINT = ['show', 'pixelSize', 'heightReference', 'color', 'outlineColor', 'outlineWidth', 'scaleByDistance',
  'translucencyByDistance', 'distanceDisplayCondition', 'disableDepthTestDistance', 'splitDirection'];
const LABEL = ['show', 'text', 'scale', 'font', 'style', 'fillColor', 'outlineColor', 'outlineWidth',
  'showBackground', 'backgroundColor', 'backgroundPadding', 'pixelOffset', 'eyeOffset',
  'heightReference', 'horizontalOrigin', 'verticalOrigin', 'translucencyByDistance',
  'pixelOffsetScaleByDistance', 'scaleByDistance', 'distanceDisplayCondition', 'disableDepthTestDistance'];
const SHAPES = ['box', 'corridor', 'cylinder', 'ellipse', 'ellipsoid', 'plane', 'polygon', 'polylineVolume', 'rectangle', 'wall'];

// A line's colour that a fade changes where it is (route_geometry_fade.js) must
// raise no event, or Cesium would build its batch again. It is counted here.
const live = new WeakSet();
let liveChanges = 0;
export const liveColour = property => {live.add(property); liveChanges++; return property;};
export const liveColourChanged = () => {liveChanges++;};

const constant = property => property == null || property.isConstant === true;

// Points and names: one row an entity. `names` are the properties the engine's
// visualizer reads from the entity's `graphics`.
function restRows(visualizer, graphics, names) {
  const items = visualizer._items, update = visualizer.update, own = Object.hasOwn(visualizer, 'update');
  if (typeof update !== 'function' || typeof items?.get !== 'function') return null;
  const awake = new Map(), collection = visualizer._entityCollection;
  let known = -1;
  const settled = entity => {
    if (entity.availability || !entity[graphics] || entity.position?.isConstant !== true) return false;
    for (const name of names) if (!constant(entity[graphics][name])) return false;
    return true;
  };
  function rest(time) {
    const rows = items.values;
    // While events are held back nothing says what has changed; clusters read
    // every row for themselves. Both are the engine's own way, and start over.
    if (this._items !== items || !Array.isArray(rows) || this._cluster?.enabled || collection._suspendCount) {
      known = -1;
      return update.call(this, time);
    }
    if (known !== rows.length) {
      awake.clear();
      for (const row of rows) awake.set(row.entity.id, row);
      known = rows.length;
    }
    if (!awake.size) return true;
    const due = [...awake.values()];
    // A change reported while they are read wakes them for the next frame.
    awake.clear();
    let done = false;
    this._items = Object.create(items, {values: {value: due}});
    try {
      return done = update.call(this, time);
    } finally {
      this._items = items;
      for (const row of due) {
        if (!(done && settled(row.entity)) && items.get(row.entity.id) === row) awake.set(row.entity.id, row);
      }
    }
  }
  visualizer.update = rest;
  return {
    // The visualizer hears of a change first, so its rows are already as they will be.
    changed(added, removed, changed) {
      for (const entity of removed) awake.delete(entity.id);
      for (const list of [added, changed]) for (const entity of list) {
        const row = items.get(entity.id);
        if (row) awake.set(entity.id, row); else awake.delete(entity.id);
      }
      if (known >= 0) known = items.values.length;
    },
    release() {
      if (visualizer.update !== rest) return;
      if (own) visualizer.update = update; else delete visualizer.update;
    },
  };
}

// Lines and solids: batches of entities that share a primitive. Once a batch is
// built, everything it reads is constant, a counted colour, or a material that
// can be asked whether it would write anything new (the lit surfaces of the
// decks answer every frame, and almost always the same).
function restBatches(visualizer, graphics) {
  const batches = visualizer._batches, update = visualizer.update, own = Object.hasOwn(visualizer, 'update');
  const queues = [visualizer._addedObjects, visualizer._removedObjects, visualizer._changedObjects];
  if (typeof update !== 'function' || !Array.isArray(batches) || queues.some(queue => typeof queue?.length !== 'number')) return null;
  const collection = visualizer._entityCollection;
  // `restless`: read in every frame, as ever. `asked`: at rest while none of their colours or materials has changed.
  let quiet = false, restless = [], asked = [], seen = -1;
  // Outlines and changing shapes keep their entities another way: at rest only while there are none.
  const itemsOf = batch => batch._items ?? (batch._solidItems && batch._translucentItems ? [...batch._solidItems, ...batch._translucentItems] :
    batch._dynamicUpdaters?.length === 0 || batch._solidBatches?.length === 0 && batch._translucentBatches?.length === 0 ? [] : null);
  function judge() {
    restless = []; asked = [];
    for (const batch of batches) {
      const materials = [];
      let counted = false;
      const still = itemsOf(batch)?.every(item => {
        const material = item.materialProperty;
        if (!constant(material)) {
          if (!item.material?.uniforms) return false;
          materials.push({item, material, value: {}});
        }
        return constant(item.depthFailMaterialProperty) && item.updatersWithAttributes?.values.every(updater => {
          const fill = updater.fillMaterialProperty;
          if (!updater.hasConstantFill || !constant(updater.distanceDisplayConditionProperty) ||
              !constant(updater.terrainOffsetProperty) || !constant(updater.depthFailMaterialProperty)) return false;
          if (constant(fill) || fill === material) return true;
          return live.has(fill.color) && (counted = true);
        });
      });
      if (!still) restless.push(batch); else if (counted || materials.length) asked.push({batch, counted, materials});
    }
  }
  // Each material writes into an object of its own, so a value made anew every time counts as changed.
  const stale = ({item, material, value}, time) => {
    const next = material.getValue(time, value), held = item.material.uniforms;
    for (const name in next) if (next[name] !== held[name]) return true;
    return false;
  };
  function rest(time) {
    const changes = liveChanges;
    if (!quiet || queues.some(queue => queue.length > 0) || this._batches !== batches || collection._suspendCount) {
      quiet = false;
      const done = update.call(this, time);
      // Every primitive is there and shown: from here on the same values would be read again.
      if (done === true && this._batches === batches && !collection._suspendCount) {judge(); quiet = true; seen = changes;}
      return done;
    }
    const due = [...restless];
    for (const {batch, counted, materials} of asked) {
      if (counted && seen !== changes || materials.some(entry => stale(entry, time))) due.push(batch);
    }
    if (!due.length) return true;
    let done = false;
    this._batches = due;
    try {
      return done = update.call(this, time);
    } finally {
      this._batches = batches;
      if (done === true) seen = changes; else quiet = false;
    }
  }
  visualizer.update = rest;
  return {
    changed(added, removed, changed) {
      if (quiet && changed.some(entity => graphics.some(name => entity[name] !== undefined))) quiet = false;
    },
    release() {
      if (visualizer.update !== rest) return;
      if (own) visualizer.update = update; else delete visualizer.update;
    },
  };
}

// Installs both on the visualizers of one data source; answers how to undo it.
export function restSettledEntities(C, visualizers) {
  if (C?.VERSION !== '1.143.0' || !visualizers?.find) return;
  const of = type => typeof type === 'function' ? visualizers.find(item => item instanceof type) : undefined;
  const kinds = [[of(C.LabelVisualizer), v => restRows(v, 'label', LABEL)], [of(C.PointVisualizer), v => restRows(v, 'point', POINT)],
    [of(C.PolylineVisualizer), v => restBatches(v, ['polyline'])], [of(C.GeometryVisualizer), v => restBatches(v, SHAPES)]]
    .filter(([visualizer]) => visualizer?._entityCollection?.collectionChanged?.addEventListener);
  if (!kinds.length) return;
  const collection = kinds[0][0]._entityCollection;
  const memos = kinds.filter(([visualizer]) => visualizer._entityCollection === collection).map(([visualizer, install]) => install(visualizer)).filter(Boolean);
  // EntityCollection forwards definitionChanged (including nested setValue,
  // parent visibility, additions and removal). One listener for the entire map.
  const remove = collection.collectionChanged.addEventListener((_, added, removed, changed) => {
    for (const memo of memos) memo.changed(added, removed, changed);
  });
  return () => {
    remove();
    for (const memo of memos) memo.release();
  };
}
