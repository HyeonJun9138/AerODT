import test from 'node:test';
import assert from 'node:assert/strict';
import {keepUsage, mapLabelBuffers} from '../../../visualization/web/map_label_buffers.js';
import {RouteLayer} from '../../../visualization/web/route_layer.js';

test('a watch opening prepares the actual pad roles and altitude row omitted from the brief name',()=>{
  const {viewer,clustering}=setup();
  let slot;
  Object.assign(clustering,{_labelCollection:labels(),getLabel:()=>slot={},removeLabel:()=>{slot=null;}});
  viewer.scene={frameState:{frameNumber:1},aerodtCovered:true};
  viewer.camera={positionWC:{x:0,y:0,z:0}};
  const buffers=mapLabelBuffers({...engine,createGuid:()=>1,VerticalOrigin:{BOTTOM:1}},viewer);
  const route=Object.assign(Object.create(RouteLayer.prototype),{
    visible:true,labelsVisible:true,labelScale:1,segments:{C:'blue'},phaseCodes:false,
    markers:new Map([[1,{pad:'F1',role:'takeoff',arrival:{}}],[2,{texts:{brief:'여의도',full:'여의도\n1,000 ft (305 m) AGL'}}]]),
    waitingLabels:new Map([[{label:{text:'여의도'}},{}]]),
  });
  buffers.sync();
  buffers.prepareRoute(route,false);
  const letters=new Set();
  for(let i=0;i<10;i++){
    viewer.scene.frameState.frameNumber++;
    buffers.sync();
    if(!slot)break;
    assert.equal(slot.show,false);
    assert.ok(slot.text.length<=9);
    for(const ch of slot.text)letters.add(ch);
  }
  assert.equal(slot,null);
  assert.deepEqual(letters,new Set('F1 이륙착\n1,000 ft (305 m) AGLC여의도'));
  assert.equal(route.waitingLabels.size,1);
  buffers.release();
});

test('a second opening update waits for the atlas to read the first pad and altitude letters',()=>{
  const {viewer,clustering}=setup();
  let slot;
  Object.assign(clustering,{_labelCollection:labels(),getLabel:()=>slot={},removeLabel:()=>{slot=null;}});
  viewer.scene={frameState:{frameNumber:1},aerodtCovered:true};
  viewer.camera={positionWC:{x:0,y:0,z:0}};
  const buffers=mapLabelBuffers({...engine,createGuid:()=>1,VerticalOrigin:{BOTTOM:1}},viewer);
  const route={visible:true,labelsVisible:true,labelFont:()=>'',waitingLabels:new Map([[{label:{text:'여의도'}},{}]]),
    *approachLabels(){yield '\n1,0 ft(35m)AGL';}};
  const tick=()=>{viewer.scene.frameState.frameNumber++;buffers.sync();};
  buffers.sync();
  buffers.prepareRoute(route,false);
  tick();
  assert.equal(slot.text,'\n1,0 ft(3');
  slot._rebindAllGlyphs=true;
  tick();
  assert.equal(slot.text,'\n1,0 ft(3','the cluster has not drawn yet');
  slot._rebindAllGlyphs=false;
  tick();
  assert.equal(slot.text,'5m)AGL여의도');
  slot._rebindAllGlyphs=true;
  tick();
  assert.ok(slot);
  tick();
  assert.equal(slot,null,'a hidden collection cannot keep the temporary label alive');
  buffers.release();
});

test('covered regional overview measures nearby lettering before the first city in file order',()=>{
  let slot;
  const clustering={_labelCollection:{},getLabel:()=>slot={},removeLabel:()=>{slot=null;}};
  const viewer={scene:{frameState:{frameNumber:2},aerodtCovered:true},camera:{positionWC:{x:99,y:0,z:0}},
    dataSourceDisplay:{defaultDataSource:{clustering}}};
  const buffers=mapLabelBuffers({VERSION:'1.143.0',createGuid:()=>1,VerticalOrigin:{BOTTOM:1}},viewer);
  const name=(text,x)=>[{label:{text}}, {point:{x,y:0,z:0}}];
  const waitingLabels=new Map([name('울산북구',-1),name('여의도',101),name('용산',96)]);
  const route={visible:true,labelsVisible:true,labelFont:()=>'',waitingLabels};
  buffers.sync();buffers.prepareRoute(route,true);buffers.sync();
  assert.equal(slot.text,'여의도용산울북구');
  assert.equal(slot.show,false);assert.equal(waitingLabels.size,3);
  buffers.release();assert.equal(slot,null);
});

const engine = {VERSION: '1.143.0'};
class Batch {
  constructor(length) { this.length = length; this._vaf = {}; this.calls = 0; }
  computeNewBuffersUsage() { this.calls++; return true; }
}
function setup() {
  const clustering = {};
  return {clustering, viewer: {dataSourceDisplay: {defaultDataSource: {clustering}}}};
}
function labels() {
  return {_glyphBillboardCollection: new Batch(6548), _backgroundBillboardCollection: new Batch(862)};
}

test('watch glyphs use only the local atlas, in small batches, without showing or consuming route names', () => {
  const {clustering, viewer} = setup(), live = new Set(), draws = [];
  clustering._labelCollection = {...labels(),
    add: () => assert.fail('only the cluster can assign indices'), remove: () => assert.fail('splicing invalidates other labels')};
  const slots = new Map();
  clustering.getLabel = ({id}) => {
    const label = {};
    slots.set(id,label);live.add(label);
    return label;
  };
  clustering.removeLabel = ({id}) => {
    assert.ok(slots.has(id));
    live.delete(slots.get(id));slots.delete(id);
  };
  const buffers = mapLabelBuffers({...engine, createGuid:()=> 'trial', VerticalOrigin:{BOTTOM:1}}, viewer);
  const waitingLabels = new Map(Array.from('서울여의도\n서울김포잠실상암용산마곡성수마포', ch => [{label:{text:{getValue:()=>ch}}}, {}]));
  const route = {visible:true, labelsVisible:true, waitingLabels, labelFont:size=>'600 '+size+'px sans-serif'};
  const before = waitingLabels.size;
  buffers.sync();
  buffers.prepareRoute(route, false);
  for (let i=0;i<10;i++) {
    buffers.sync();
    if (!live.size) break;
    assert.equal(live.size,1);
    const [label]=live;
    assert.equal(label.show,false);
    assert.equal(label.font,route.labelFont(12));
    assert.equal(label.verticalOrigin,1);
    assert.ok(label.text.length<=7);
    draws.push(label.text);
  }
  assert.ok(draws.length>=2);
  assert.equal(draws.join(''),'서울여의도김포잠실상암용산마곡성수');
  assert.equal(waitingLabels.size,before);
  assert.equal(live.size,0);
  viewer.scene={frameState:{frameNumber:20}};
  buffers.prepareRoute(route,true);
  buffers.sync();
  assert.equal([...live][0].text,'서울여의');
  buffers.sync();
  assert.equal([...live][0].text,'서울여의');
  viewer.scene.frameState.frameNumber++;
  buffers.sync();
  assert.equal([...live][0].text,'도김포잠');
  buffers.prepareRoute(null);
  assert.equal(live.size,0);
  buffers.prepareRoute(route,true);buffers.sync();
  slots.set('live aircraft',{show:true});
  viewer.dataSourceDisplay.defaultDataSource.clustering={_labelCollection:labels()};
  buffers.sync();
  assert.equal(live.size,0);
  assert.ok(slots.get('live aircraft').show);
  viewer.dataSourceDisplay.defaultDataSource.clustering=clustering;buffers.sync();
  buffers.prepareRoute(route,true);buffers.sync();buffers.release();
  assert.equal(live.size,0);
  assert.equal(slots.size,1);
});

test('label fades retain both buffers without touching dirty glyphs or other scenes', () => {
  const {clustering, viewer} = setup(), handle = mapLabelBuffers(engine, viewer);
  handle.sync();
  const pair = clustering._labelCollection = labels();
  handle.sync();
  handle.sync();
  for (const batch of Object.values(pair)) {
    batch._propertiesChanged = [0, 3, 1];
    assert.equal(batch.computeNewBuffersUsage(), false);
    assert.deepEqual(batch._propertiesChanged, [0, 3, 1]);
    assert.equal(batch.calls, 0);
    batch._vaf = undefined;
    assert.equal(batch.computeNewBuffersUsage(), true, 'not allocated yet');
    batch._vaf = {};
    batch.length = 8;
    assert.equal(batch.computeNewBuffersUsage(), true, 'small batch');
    assert.equal(batch.calls, 2);
  }
  assert.equal(new Batch(6548).computeNewBuffersUsage(), true);
  handle.release();
  handle.release();
  for (const batch of Object.values(pair)) assert.equal(Object.hasOwn(batch, 'computeNewBuffersUsage'), false);
});

test('a property written all the time gets a stream buffer of its own, whatever the size of the collection', () => {
  const C = {VERSION: '1.143.0', WebGLConstants: {STREAM_DRAW: 35040, STATIC_DRAW: 35044}, PointPrimitive: {POSITION_INDEX: 1, COLOR_INDEX: 2}};
  const points = new Batch(12);
  Object.assign(points, {_buffersUsage: Array(11).fill(35044), _pointPrimitivesToUpdateIndex: 12});
  const undo = keepUsage(C, points, ['COLOR_INDEX']);
  assert.deepEqual(points._buffersUsage.map(usage => usage === 35040), Array.from({length: 11}, (_, index) => index === 2));
  assert.equal(points.computeNewBuffersUsage(), false, 'a dozen points keep their buffers too');
  points._vaf = undefined;
  assert.equal(points.computeNewBuffersUsage(), true, 'the first buffer is made with this layout');
  points._pointPrimitivesToUpdateIndex = 0;
  assert.equal(points.computeNewBuffersUsage(), false, 'and not before there is a point');
  assert.equal(points.calls, 0, 'the engine never flips it back');
  undo();
  assert.equal(points.computeNewBuffersUsage(), true);
  assert.equal(points.calls, 1);

  // Without the names, or on an engine where they are not found, only the size decides.
  const large = new Batch(6462);
  keepUsage({...C, PointPrimitive: undefined}, large, ['COLOR_INDEX']);
  assert.equal(large.computeNewBuffersUsage(), false);
  for (const engineLike of [{...C, VERSION: 'next'}, undefined]) assert.equal(keepUsage(engineLike, new Batch(6462)), undefined);
  assert.equal(keepUsage(C, undefined), undefined);
});

test('one lamp grown smaller does not have every later step of the colours send its size too', () => {
  const POSITION = 1, COLOR = 2, SIZE = 4;
  // PointPrimitiveCollection of 1.143: it writes, for every dirty point, all that was counted since its last new buffer.
  class Points {
    _buffersUsage = Array(11).fill(35044); _propertiesChanged = new Uint32Array(11); _pointPrimitivesToUpdateIndex = 0; _vaf = {}; length = 6462;
    computeNewBuffersUsage() { return true; }
    _updatePointPrimitive(point, property) { this._pointPrimitivesToUpdateIndex++; ++this._propertiesChanged[property]; }
    update() {
      if (this.computeNewBuffersUsage() || !this._pointPrimitivesToUpdateIndex) return [];
      this._pointPrimitivesToUpdateIndex = 0;
      return [...this._propertiesChanged.keys()].filter(property => this._propertiesChanged[property]);
    }
  }
  const C = {VERSION: '1.143.0', WebGLConstants: {STREAM_DRAW: 35040}, PointPrimitive: {POSITION_INDEX: POSITION, COLOR_INDEX: COLOR}};
  const points = new Points(), undo = keepUsage(C, points, ['COLOR_INDEX']);
  points._updatePointPrimitive({}, COLOR);
  assert.deepEqual(points.update(), [COLOR]);
  points._updatePointPrimitive({}, SIZE);
  points._updatePointPrimitive({}, COLOR);
  assert.deepEqual(points.update(), [COLOR, SIZE], 'both changes of one frame are written');
  for (let step = 0; step < 3; step++) {
    points._updatePointPrimitive({}, COLOR);
    points._updatePointPrimitive({}, COLOR);
    assert.deepEqual(points.update(), [COLOR], 'and the size is not written again');
  }
  undo();
  assert.equal(Object.hasOwn(points, '_updatePointPrimitive'), false);
});

test('a new map cluster drops the old hooks and release respects replacement methods', () => {
  const {clustering, viewer} = setup(), handle = mapLabelBuffers(engine, viewer);
  const first = clustering._labelCollection = labels();
  const own = first._glyphBillboardCollection.computeNewBuffersUsage = () => 'original';
  handle.sync();
  const second = clustering._labelCollection = labels();
  handle.sync();
  assert.equal(first._glyphBillboardCollection.computeNewBuffersUsage, own);
  assert.equal(second._glyphBillboardCollection.computeNewBuffersUsage(), false);
  const other = second._backgroundBillboardCollection.computeNewBuffersUsage = () => 'later';
  handle.release();
  assert.equal(second._glyphBillboardCollection.computeNewBuffersUsage(), true);
  assert.equal(second._backgroundBillboardCollection.computeNewBuffersUsage, other);
});

test('unverified engine versions and unavailable label internals keep native behaviour', () => {
  assert.equal(mapLabelBuffers({VERSION: 'next'}, {}), null);
  const {clustering, viewer} = setup(), handle = mapLabelBuffers(engine, viewer);
  clustering._labelCollection = {_glyphBillboardCollection: {}};
  handle.sync();
  assert.deepEqual(clustering._labelCollection._glyphBillboardCollection, {});
  handle.release();
});

function annotationMap() {
  const {clustering, viewer} = setup();
  const source = viewer.dataSourceDisplay.defaultDataSource;
  const events = new Set();
  const collection = {collectionChanged: {addEventListener(cb) {events.add(cb); return () => events.delete(cb);}}};
  const entries = Array.from({length: 180}, (_, id) => ({entity: {id,
    position: {isConstant: true}, label: {text: {isConstant: true}, fillColor: {isConstant: true}},
  }}));
  class LabelVisualizer {
    _entityCollection = collection;
    _items = {values: entries, get: id => entries.find(row => row.entity.id === id)};
    _cluster = clustering;
    calls = 0;
    read = 0;
    ready = true;
    update() {this.calls++; this.read = this._items.values.length; if (this.failure) throw this.failure; return this.ready;}
  }
  const visualizer = new LabelVisualizer();
  source._visualizers = [{}, visualizer];
  clustering._labelCollection = labels();
  const handle = mapLabelBuffers({...engine, LabelVisualizer}, viewer);
  handle.sync();
  return {visualizer, entries, collection, clustering, handle, events,
    change(entity) {for (const cb of events) cb(collection, [], [], [entity]);}};
}

test('constant map labels rest together, changes and a new cluster wake them without changing the prototype', () => {
  const {visualizer: v, events, entries, change, clustering, handle} = annotationMap();
  assert.equal(events.size, 1);
  assert.equal(v.update(1), true);
  assert.equal(v.read, 180);
  assert.equal(v.update(2), true);
  change({id: 'elsewhere', model: {}});
  v.update(3);
  assert.equal(v.calls, 1);
  change(entries[12].entity);
  v.update(4);
  v.update(5);
  assert.equal(v.calls, 2);
  assert.equal(v.read, 1, 'one name that changed is read, not the 179 others');
  entries.pop();
  v.update(6);
  assert.equal(v.calls, 3);
  assert.equal(v.read, 179, 'a list that is not as it was left is read whole');
  clustering._labelCollection = labels();
  handle.sync();
  assert.equal(events.size, 1);
  v.update(7);
  v.update(8);
  assert.equal(v.calls, 4);
  handle.release();
  assert.equal(events.size, 0);
  assert.equal(Object.hasOwn(v, 'update'), false);
  v.update(9);
  assert.equal(v.calls, 5);
});

test('an interrupted native label update is retried on the next render', () => {
  const {visualizer: v, handle} = annotationMap();
  v.failure = new Error('render interrupted');
  assert.throws(() => v.update(0), v.failure);
  v.failure = null;
  assert.ok(v.update(1));
  assert.ok(v.update(2));
  assert.equal(v.calls, 2);
  handle.release();
});

test('time-dependent labels, suspended batches, clustering and unready updates always get their native evaluation', () => {
  const {visualizer: v, entries, change, collection, clustering, handle} = annotationMap();
  const entity = entries[20].entity;
  v.update(0);
  for (const [object, key, value] of [[entity, 'availability', {}], [entity, 'position', {isConstant: false}],
    [entity.label, 'show', {isConstant: false}], [entity.label, 'distanceDisplayCondition', {isConstant: false}],
    [entity.label, 'text', {isConstant: false}], [entity.label, 'fillColor', {isConstant: false}]]) {
    const original = object[key], calls = v.calls;
    object[key] = value;
    change(entity);
    v.update(1);
    v.update(2);
    assert.equal(v.calls, calls + 2, key);
    object[key] = original;
    change(entity);
    v.update(3);
    v.update(4);
    assert.equal(v.calls, calls + 3, key);
  }
  const calls = v.calls;
  collection._suspendCount = 1;
  v.update(5);
  collection._suspendCount = 0;
  clustering.enabled = true;
  v.update(6);
  clustering.enabled = false;
  v.ready = false;
  assert.equal(v.update(7), false);
  v.ready = true;
  assert.equal(v.update(8), true);
  v.update(9);
  assert.equal(v.calls, calls + 4);
  handle.release();
});
