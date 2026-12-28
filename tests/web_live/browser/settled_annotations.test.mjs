import test from 'node:test';
import assert from 'node:assert/strict';
import {restSettledEntities, liveColour, liveColourChanged} from '../../../visualization/web/settled_annotations.js';

// A stand-in for the parts of Cesium 1.143 these visualizers are made of: properties that report a change through
// their graphics and their entity to the collection, rows handed to primitives, and batches of lines.
class Event {
  listeners = [];
  addEventListener(f) {this.listeners.push(f); return () => {this.listeners = this.listeners.filter(g => g !== f);};}
  raise(...a) {for (const f of [...this.listeners]) f(...a);}
}
class List {
  values = []; ids = new Map();
  get length() {return this.values.length;}
  get(id) {return this.ids.get(id);}
  contains(id) {return this.ids.has(id);}
  set(id, value) {this.remove(id); this.ids.set(id, value); this.values.push(value);}
  remove(id) {const value = this.ids.get(id); if (value === undefined) return false; this.ids.delete(id); this.values.splice(this.values.indexOf(value), 1); return true;}
}
class Constant {isConstant = true; constructor(value) {this.value = value;} getValue() {return this.value;}}
class Callback {isConstant = false; constructor(f) {this.f = f;} getValue(t) {return this.f(t);}}
const property = value => value instanceof Constant || value instanceof Callback ? value : new Constant(value);
const read = (p, t, otherwise) => p?.getValue(t) ?? otherwise;
class Entity {
  changed = new Event(); children = []; ownShow = true;
  constructor(id, position, graphics, parent) {
    this.id = id; this.position = property(position); this.parent = parent; parent?.children.push(this);
    for (const [name, values] of Object.entries(graphics)) this[name] = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, property(v)]));
  }
  get isShowing() {return this.ownShow && (this.parent?.isShowing ?? true);}
  set show(value) {this.ownShow = value; this.report();}
  report() {this.changed.raise(this); for (const child of this.children) child.report();}
  write(graphics, name, value) {this[graphics][name] = property(value); this.changed.raise(this);}
}
class Collection {
  collectionChanged = new Event(); values = []; _suspendCount = 0; held = [[], [], []];
  tell(k, entity) {this.held[k].push(entity); if (!this._suspendCount) this.flush();}
  flush() {const all = this.held; this.held = [[], [], []]; if (all.some(list => list.length)) this.collectionChanged.raise(this, ...all);}
  add(entity) {this.values.push(entity); this.tell(0, entity); entity.stop = entity.changed.addEventListener(e => this.tell(2, e)); return entity;}
  remove(entity) {this.values.splice(this.values.indexOf(entity), 1); entity.stop(); this.tell(1, entity);}
  suspendEvents() {this._suspendCount++;}
  resumeEvents() {this._suspendCount--; this.flush();}
}
function rowVisualizer(graphics, names) {
  return class {
    _items = new List(); _cluster = {enabled: false}; read = 0;
    constructor(collection) {
      this._entityCollection = collection;
      collection.collectionChanged.addEventListener((_, added, removed, changed) => {
        for (const e of [...added, ...changed]) if (e[graphics]) {if (!this._items.contains(e.id)) this._items.set(e.id, {entity: e});} else this._items.remove(e.id);
        for (const e of removed) this._items.remove(e.id);
      });
    }
    update(time) {
      for (const row of this._items.values) {
        const e = row.entity; this.read++;
        if (!e.isShowing || e.availability && !e.availability(time)) {row.primitive = undefined; continue;}
        row.primitive ??= {};
        row.primitive.position = read(e.position, time);
        for (const name of names) row.primitive[name] = read(e[graphics][name], time, 'default');
      }
      return true;
    }
  };
}
const engine = () => ({VERSION: '1.143.0', PointVisualizer: rowVisualizer('point', ['color', 'pixelSize']), LabelVisualizer: rowVisualizer('label', ['text', 'fillColor'])});
const held = v => JSON.stringify(v._items.values.map(row => [row.entity.id, row.primitive]).sort());

function map(patched) {
  const C = engine(), collection = new Collection(), points = new C.PointVisualizer(collection), names = new C.LabelVisualizer(collection);
  const undo = patched ? restSettledEntities(C, [names, points]) : null;
  return {collection, points, names, undo, step(t) {points.read = names.read = 0; points.update(t); names.update(t);}, by: id => collection.values.find(e => e.id === id)};
}

test('a point or a name is read once after each change, and always holds what the engine alone would give it', () => {
  const native = map(false), resting = map(true), both = f => {f(native); f(resting);};
  both(s => {
    const port = s.collection.add(new Entity('port', 1, {point: {color: 'white', pixelSize: 9}, label: {text: 'port'}}));
    for (let i = 0; i < 20; i++) s.collection.add(new Entity(`n${i}`, i, {point: {color: 'grey', pixelSize: 8}, label: {text: `n${i}`, fillColor: 'pale'}}, i < 3 ? port : undefined));
  });
  const edits = {
    // How many points and names must be read in the frame after it, and in the one after that.
    'nothing yet': [() => {}, [21, 21], [0, 0]],
    'one colour': [s => s.by('n4').write('point', 'color', 'red'), [1, 1], [0, 0]],
    'one text': [s => s.by('n5').write('label', 'text', 'renamed'), [1, 1], [0, 0]],
    'hidden': [s => {s.by('n6').show = false;}, [1, 1], [0, 0]],
    'shown again': [s => {s.by('n6').show = true;}, [1, 1], [0, 0]],
    'the parent hidden': [s => {s.by('port').show = false;}, [4, 4], [0, 0]],
    'the parent shown': [s => {s.by('port').show = true;}, [4, 4], [0, 0]],
    'one added': [s => s.collection.add(new Entity('late', 7, {point: {color: 'blue'}})), [1, 0], [0, 0]],
    'one taken away': [s => s.collection.remove(s.by('late')), [0, 0], [0, 0]],
    'a colour that follows time': [s => s.by('n7').write('point', 'color', new Callback(t => `c${t}`)), [1, 1], [1, 0]],
    'and one that does not': [s => s.by('n7').write('point', 'color', 'red'), [1, 1], [0, 0]],
    'a schedule': [s => {s.by('n8').availability = t => t % 2 === 0; s.by('n8').changed.raise(s.by('n8'));}, [1, 1], [1, 1]],
    'no schedule': [s => {s.by('n8').availability = undefined; s.by('n8').changed.raise(s.by('n8'));}, [1, 1], [0, 0]],
    'changes held back': [s => {s.collection.suspendEvents(); s.by('n9').write('point', 'pixelSize', 3);}, [21, 21], [21, 21]],
    'and told': [s => s.collection.resumeEvents(), [21, 21], [0, 0]],
  };
  let time = 0;
  for (const [what, [edit, first, second]] of Object.entries(edits)) {
    both(edit);
    for (const expected of [first, second]) {
      time++;
      both(s => s.step(time));
      assert.deepEqual([resting.points.read, resting.names.read], expected, what);
      assert.equal(held(resting.points), held(native.points), what);
      assert.equal(held(resting.names), held(native.names), what);
    }
  }
  resting.names._cluster.enabled = true;
  resting.step(++time);
  assert.equal(resting.names.read, 21, 'clusters read every name for themselves');
  resting.undo();
  resting.step(++time);
  assert.deepEqual([resting.points.read, Object.hasOwn(resting.points, 'update')], [21, false]);
});

test('a frame that fails, and a change made while the rows are read, are made good in the next one', () => {
  const {collection, points, by, step} = map(true);
  const a = collection.add(new Entity('a', 1, {point: {color: 'red'}})), b = collection.add(new Entity('b', 1, {point: {color: 'red'}}));
  a.point.color = new Callback(() => {throw new Error('interrupted');});
  assert.throws(() => step(1), /interrupted/);
  a.write('point', 'color', 'green');
  // Reading b changes a, which has been read before it.
  let once = true;
  b.point.pixelSize = new Callback(() => {if (once) {once = false; a.write('point', 'color', 'blue');} return 4;});
  step(2);
  assert.equal(points._items.get('a').primitive.color, 'green');
  step(3);
  assert.equal(points._items.get('a').primitive.color, 'blue');
  assert.equal(by('b'), b);
});

// The engine's visualizer of lines: batches of updaters which build a primitive, wait for it, and then read what may change.
const changing = (color, extra = {}) => ({hasConstantFill: true, fillMaterialProperty: {isConstant: false, color}, ...extra});
const batch = (items, extra) => ({updates: 0, done: true, _items: items, update() {this.updates++; return this.done;}, ...extra});
const item = (updaters = [], extra = {}) => ({updatersWithAttributes: {values: updaters}, ...extra});
function lines(batches) {
  class PolylineVisualizer {
    _entityCollection = new Collection(); _batches = batches;
    _addedObjects = new List(); _removedObjects = new List(); _changedObjects = new List();
    update(time) {let done = true; for (const b of this._batches) done = b.update(time) && done; return done;}
  }
  const C = {VERSION: '1.143.0', PolylineVisualizer}, visualizer = new PolylineVisualizer();
  const undo = restSettledEntities(C, [visualizer]);
  const frames = n => {for (const b of batches) b.updates = 0; let done; for (let i = 0; i < n; i++) done = visualizer.update(i); return [done, ...batches.map(b => b.updates)];};
  return {visualizer, undo, frames, tell: entity => visualizer._entityCollection.tell(2, entity)};
}

test('batches of lines rest once they are built; a fading colour wakes the batch it is in and no other', () => {
  const colour = liveColour({getValue() {}});
  const fixed = batch([item()]), fading = batch([item([changing(colour)])]), solids = batch(null, {_items: undefined, _solidItems: [item()], _translucentItems: [item([changing(colour)])]});
  const {frames, tell, visualizer, undo} = lines([fixed, fading, solids]);
  fading.done = false;
  assert.deepEqual(frames(3), [false, 3, 3, 3], 'a primitive that is still being made is asked for in every frame');
  fading.done = true;
  assert.deepEqual(frames(5), [true, 1, 1, 1]);
  liveColourChanged();
  assert.deepEqual(frames(5), [true, 0, 1, 1]);
  // The new colour turned a solid line translucent: its batch is built anew and everything is looked at until it stands.
  liveColourChanged(); fading.done = false;
  assert.deepEqual(frames(3), [false, 2, 3, 3]);
  fading.done = true; frames(1);
  assert.deepEqual(frames(4), [true, 0, 0, 0]);
  tell({id: 'x', point: {}});
  assert.deepEqual(frames(2), [true, 0, 0, 0], 'a point is not a line');
  tell({id: 'x', polyline: {}});
  assert.deepEqual(frames(4), [true, 1, 1, 1], 'a line shown, hidden or given another material');
  visualizer._changedObjects.set('x', {});
  assert.deepEqual(frames(2), [true, 2, 2, 2], 'a new shape is taken in by the engine itself');
  visualizer._changedObjects.remove('x'); frames(1);
  visualizer._entityCollection.suspendEvents();
  assert.deepEqual(frames(3), [true, 3, 3, 3]);
  visualizer._entityCollection.resumeEvents();
  undo();
  assert.deepEqual(frames(3), [true, 3, 3, 3]);
  assert.equal(Object.hasOwn(visualizer, 'update'), false);
});

test('what may change without saying so is read in every frame', () => {
  const still = {isConstant: true}, moving = {isConstant: false};
  const cases = [
    batch([item([changing({getValue() {}})])]),
    batch([item([changing(liveColour({}), {distanceDisplayConditionProperty: moving})])]),
    batch([item([changing(liveColour({}), {terrainOffsetProperty: moving})])]),
    batch([item([changing(liveColour({}), {hasConstantFill: false})])]),
    batch([item([], {depthFailMaterialProperty: moving})]),
    batch([item([], {materialProperty: moving})]),
    batch(undefined, {_dynamicUpdaters: {length: 1}}),
    batch(undefined, {_solidBatches: {length: 1}, _translucentBatches: {length: 0}}),
    batch(undefined, {}),
  ];
  const resting = [batch([item([], {materialProperty: still})]), batch([]), batch(undefined, {_dynamicUpdaters: {length: 0}}), batch(undefined, {_solidBatches: {length: 0}, _translucentBatches: {length: 0}})];
  assert.deepEqual(lines([...cases, ...resting]).frames(4), [true, ...cases.map(() => 4), ...resting.map(() => 1)]);
});

test('a lit surface is asked in every frame and written only when its answer is another', () => {
  const picture = {}, state = {image: picture, lit: 1};
  const material = {isConstant: false, getValue(_, result) {return Object.assign(result, state);}};
  const surface = item([{hasConstantFill: true, fillMaterialProperty: material}], {materialProperty: material, material: {uniforms: {image: picture, lit: 1}}});
  const walls = batch([surface]);
  walls.update = function () {this.updates++; material.getValue(0, surface.material.uniforms); return true;};
  const {frames} = lines([walls]);
  assert.deepEqual(frames(5), [true, 1]);
  state.lit = 0;
  assert.deepEqual(frames(5), [true, 1]);
  assert.equal(surface.material.uniforms.lit, 0);
  state.image = {};
  assert.deepEqual(frames(5), [true, 1]);
  assert.equal(surface.material.uniforms.image, state.image);
});

test('an engine nobody has read, or visualizers of another shape, keep their own way', () => {
  const C = engine(), points = new C.PointVisualizer(new Collection()), {update} = points;
  assert.equal(restSettledEntities({...C, VERSION: 'next'}, [points]), undefined);
  assert.equal(restSettledEntities(C, undefined), undefined);
  assert.equal(restSettledEntities(C, [{}]), undefined);
  points._items = {values: []};
  restSettledEntities(C, [points]);
  assert.equal(points.update, update);
});
