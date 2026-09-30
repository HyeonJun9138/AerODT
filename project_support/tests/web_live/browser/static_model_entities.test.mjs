import test from 'node:test';
import assert from 'node:assert/strict';
import {skipStaticModelEntities, staticEntityCanSettle} from '../../../../digital_twin/visualization/web/static_model_entities.js';

// A stand-in for Cesium 1.143's ModelVisualizer loop: every frame it reads each
// entity's properties and writes them to that entity's Model, and applies node
// transformations only once the Model is ready. Models become ready a few
// frames after they are created, as a loaded glTF does.
function cesium() {
  class Event {
    constructor() {this.listeners = [];}
    addEventListener(f) {this.listeners.push(f); return () => {this.listeners = this.listeners.filter(g => g !== f);};}
    raiseEvent(...a) {for (const f of this.listeners) f(...a);}
  }
  class ConstantProperty {constructor(value) {this.value = value;} get isConstant() {return true;} getValue() {return this.value;}}
  class CallbackProperty {constructor(f) {this.f = f;} get isConstant() {return false;} getValue(t) {return this.f(t);}}
  const wrap = v => v instanceof ConstantProperty || v instanceof CallbackProperty ? v : new ConstantProperty(v);
  class Entity {
    constructor({id, position, model, aerodtStaticModel, availability}) {
      this.id = id; this._show = true; this.definitionChanged = new Event(); this.availability = availability;
      this.position = wrap(position); this.orientation = undefined; this.aerodtStaticModel = aerodtStaticModel;
      this.model = Object.fromEntries(Object.entries(model).map(([k, v]) => [k, wrap(v)]));
    }
    get show() {return this._show;}
    set show(v) {this._show = v; this.definitionChanged.raiseEvent(this, 'show');}
    get isShowing() {return this._show;}
    setModel(name, value) {this.model[name] = wrap(value); this.definitionChanged.raiseEvent(this, name);}
  }
  const counts = {evaluated: 0};
  class ModelVisualizer {
    constructor() {this._entitiesToVisualize = {values: []}; this._modelHash = {}; this.frame = 0;}
    add(entity) {this._entitiesToVisualize.values.push(entity);}
    update(time) {
      this.frame++;
      const entities = this._entitiesToVisualize.values, hash = this._modelHash;
      for (let i = 0; i < entities.length; i++) {
        const entity = entities[i], graphics = entity.model;
        counts.evaluated++;
        let data = hash[entity.id];
        const show = entity.isShowing && (graphics.show?.getValue(time) ?? true);
        if (!show) {if (data) data.modelPrimitive.show = false; continue;}
        if (!data) data = hash[entity.id] = {modelPrimitive: {created: this.frame, ready: false, show: false, scale: 1, nodeScale: 1}};
        const model = data.modelPrimitive;
        if (!model.ready && this.frame - model.created >= 3) model.ready = true;
        model.show = true;
        model.position = entity.position.getValue(time);
        model.color = graphics.color?.getValue(time);
        model.scale = graphics.scale?.getValue(time) ?? 1;
        if (model.ready) model.nodeScale = graphics.nodeTransformations?.getValue(time) ?? 1;
      }
      return true;
    }
  }
  return {C: {ModelVisualizer}, Entity, CallbackProperty, counts};
}
const snapshot = visualizer => JSON.stringify(Object.entries(visualizer._modelHash).map(([id, d]) =>
  [id, {...d.modelPrimitive, created: undefined}]).sort());

function scene(kit) {
  const visualizer = new kit.C.ModelVisualizer();
  const make = (id, extra = {}) => new kit.Entity({id, position: [1, 2, 3], model: {uri: 'facility.glb', color: 'white', scale: 1, nodeTransformations: 2}, ...extra});
  const entities = {
    cabinet: make('cabinet', {aerodtStaticModel: true}),
    shelter: make('shelter', {aerodtStaticModel: true}),
    unmarked: make('unmarked'),
    // Marked, but a property that varies with time: never left out.
    moving: new kit.Entity({id: 'moving', aerodtStaticModel: true, position: new kit.CallbackProperty(t => [t, 0, 0]), model: {uri: 'x.glb', scale: 1}}),
    scheduled: make('scheduled', {aerodtStaticModel: true, availability: {}}),
  };
  for (const e of Object.values(entities)) visualizer.add(e);
  return {visualizer, entities};
}

test('a static entity leaves the loop once its model is ready, and every Model ends up the same as Cesium leaves it', () => {
  const reference = cesium(), patched = cesium();
  const handle = skipStaticModelEntities(patched.C);
  assert.ok(handle); assert.equal(skipStaticModelEntities(patched.C), handle, 'installed once');
  const a = scene(reference), b = scene(patched);
  const edits = {
    10: s => s.entities.cabinet.setModel('color', 'red'),       // an edited property
    14: s => {s.entities.shelter.show = false;},                 // hidden by its layer
    18: s => {s.entities.shelter.show = true;},
    22: s => s.entities.cabinet.setModel('nodeTransformations', 5),
  };
  for (let frame = 1; frame <= 40; frame++) {
    for (const s of [a, b]) edits[frame]?.(s);
    a.visualizer.update(frame); b.visualizer.update(frame);
    assert.equal(snapshot(b.visualizer), snapshot(a.visualizer), `frame ${frame}`);
  }
  const stats = handle.stats();
  assert.ok(stats.skipped > 60, `static entities skipped (${stats.skipped})`);
  assert.equal(stats.woken, 4, 'woken by each edit, the hide and the show (each one found it settled again)');
  assert.ok(patched.counts.evaluated < reference.counts.evaluated * 0.75);
  assert.equal(b.visualizer._entitiesToVisualize.values.length, 5, 'the visualizer keeps its own entity list');
});

test('only constant, always-available entities can settle', () => {
  const kit = cesium(), {entities} = scene(kit);
  assert.equal(staticEntityCanSettle(entities.cabinet), true);
  assert.equal(staticEntityCanSettle(entities.moving), false);
  assert.equal(staticEntityCanSettle(entities.scheduled), false);
});

test('release returns update to Cesium', () => {
  const kit = cesium(), original = kit.C.ModelVisualizer.prototype.update, handle = skipStaticModelEntities(kit.C);
  handle.release();
  assert.equal(kit.C.ModelVisualizer.prototype.update, original);
  assert.equal(kit.C.ModelVisualizer.prototype.aerodtStaticModels, undefined);
});
