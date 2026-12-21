// Leaves model entities that cannot change out of Cesium's per-frame loop.
//
// ModelVisualizer evaluates every property of every model entity on every
// frame and writes it to the entity's Model: the uri (a Resource parsed from
// the string each time), the matrix, scale, colour, distance condition, node
// transformations and the rest. For the vertiport facility models (264
// charging cabinets and boarding pavilions, every property constant) that was
// 2.9 ms of each frame of a cockpit turn (2026-09-23), and every value written
// was the one already there.
//
// An entity marked `aerodtStaticModel` is evaluated as before until its Model
// is ready and has had one full update after that (the update in which Cesium
// applies node transformations). It then drops out of the loop until the
// entity reports a change - definitionChanged covers a replaced or edited
// property, a show toggle and a parent's show - and gets a full update again.
// Its Model keeps everything the last update wrote, its distance condition
// included, so every camera (the map's and the cockpit lens) draws it as
// before. An entity with availability, or with any property that is not
// constant, is never left out; unmarked entities are untouched. Display only;
// revalidate against the Cesium source when upgrading.
const MODEL_PROPERTIES = ['show', 'uri', 'scale', 'enableVerticalExaggeration', 'minimumPixelSize', 'maximumScale',
  'incrementallyLoadTextures', 'runAnimations', 'clampAnimations', 'shadows', 'heightReference', 'silhouetteColor',
  'silhouetteSize', 'color', 'colorBlendMode', 'colorBlendAmount', 'imageBasedLightingFactor', 'environmentMapOptions',
  'lightColor', 'distanceDisplayCondition', 'nodeTransformations', 'articulations', 'clippingPlanes', 'customShader'];
const constant = property => property === undefined || property === null || property.isConstant !== false;

export function staticEntityCanSettle(entity) {
  const model = entity?.model;
  return Boolean(model) && entity.availability === undefined && constant(entity.position) && constant(entity.orientation) &&
    MODEL_PROPERTIES.every(name => constant(model[name]));
}

export function skipStaticModelEntities(C) {
  const proto = C?.ModelVisualizer?.prototype;
  if (!proto || typeof proto.update !== 'function') return null;
  if (proto.aerodtStaticModels) return proto.aerodtStaticModels;
  const update = proto.update, states = new WeakMap(), active = [], waiting = [];
  const stats = {skipped: 0, settled: 0, woken: 0};
  const stateOf = entity => {
    let state = states.get(entity);
    if (!state) {
      state = {settled: false, ready: false};
      entity.definitionChanged?.addEventListener(() => {
        if (state.settled) stats.woken++;
        state.settled = false;
      });
      states.set(entity, state);
    }
    return state;
  };
  const ready = (hash, entity) => hash[entity.id]?.modelPrimitive?.ready === true;
  proto.update = function (time) {
    const all = this._entitiesToVisualize, hash = this._modelHash, entities = all?.values;
    if (!Array.isArray(entities) || !hash || typeof hash !== 'object') return update.call(this, time);
    active.length = 0; waiting.length = 0;
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i];
      if (entity?.aerodtStaticModel !== true) {active.push(entity); continue;}
      const state = stateOf(entity);
      if (state.settled) {stats.skipped++; continue;}
      // Ready before this update: this one applies its node transformations.
      state.ready = ready(hash, entity);
      active.push(entity); waiting.push(entity);
    }
    if (waiting.length === 0 && active.length === entities.length) return update.call(this, time);
    this._entitiesToVisualize = {values: active};
    try {
      return update.call(this, time);
    } finally {
      this._entitiesToVisualize = all;
      for (const entity of waiting) {
        const state = states.get(entity);
        if (state.ready && ready(hash, entity) && staticEntityCanSettle(entity)) {state.settled = true; stats.settled++;}
      }
      active.length = 0; waiting.length = 0;
    }
  };
  const handle = {
    stats() {return {...stats};},
    release() {
      if (proto.update !== update) proto.update = update;
      delete proto.aerodtStaticModels;
    },
  };
  proto.aerodtStaticModels = handle;
  return handle;
}
