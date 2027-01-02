import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareSpareCabin} from '../../../visualization/web/airframe_loading.js';

function fixture({count = 46, extra = false, fail = false, version = '1.143.0'} = {}) {
  const state = {reserved: true, now: 0, redraws: 0, created: [], live: [], done: 0, reads: [], requests: 0};
  const frame = {passes: {render: true}, mode: 3, frameNumber: 1, afterRender: [], context: {}, scene3DOnly: false};
  class Images { update() { state.requests++; } }
  class Graph {
    constructor(model) {
      this._model = model;
      this._runtimeNodes = Array.from({length: count}, (_, id) => ({id, runtimePrimitives: [{id}]}));
    }
    createDrawCommands(resources, view) {
      assert.equal(view.mode, 3);
      assert.equal(view.context, frame.context);
      assert.equal(view.scene3DOnly, false);
      state.now += 5;
      for (const [k, node] of this._runtimeNodes.entries()) {
        if (!node) continue;
        assert.equal(resources.nodeRenderResources[k].id, node.id);
        state.created.push(node.id);
        node.runtimePrimitives[0].drawCommand = node.id;
      }
    }
  }
  const lookup = (name, base, page) => {
    if (name === 'fail') throw new Error('cannot resolve address');
    state.reads.push(name);
    return new URL(name, base ?? page.baseURI).href;
  };
  const uri = {_implementation: lookup};
  const C = {VERSION: version, SceneMode: {SCENE3D: 3}, getAbsoluteUri: uri};
  const scene = {requestRender() { state.redraws++; }};
  const m = {ready: false, _modelImagery: new Images(), _drawCommandsBuilt: false};
  function update(f) {
    assert.equal(this, m);
    if (m.ready) { state.live.push(f.frameNumber); return; }
    state.onLoad?.(uri._implementation);
    m._sceneGraph = new Graph(m);
    m._modelImagery.update(f);
    if (fail) throw new Error('model read failed');
    const resources = {nodeRenderResources: m._sceneGraph._runtimeNodes.map(n => ({id: n.id}))};
    f.afterRender.push(() => { state.loaderDone = true; });
    m._sceneGraph.createDrawCommands(resources, f);
    m._drawCommandsBuilt = true;
    f.afterRender.push(() => {
      assert.ok(state.loaderDone);
      assert.ok(m._sceneGraph._runtimeNodes.every(n => n.runtimePrimitives[0].drawCommand === n.id));
      m.ready = true;
      state.done++;
    });
    if (extra) f.afterRender.push(() => { state.extraDone = true; });
  }
  m.update = prepareSpareCabin(C, scene, m, update, () => state.reserved, () => state.now);
  const tick = () => m.update(frame);
  const end = () => {
    for (const run of frame.afterRender.splice(0)) run();
    frame.frameNumber++;
  };
  const restored = () => {
    assert.equal(uri._implementation, lookup);
    assert.equal(m._modelImagery.update, Images.prototype.update);
    if (m._sceneGraph) assert.equal(m._sceneGraph.createDrawCommands, Graph.prototype.createDrawCommands);
  };
  return {tick, end, state, frame, m, update, restored};
}

test('a spare seat builds all real node commands in order, then announces readiness once', () => {
  const {tick, end, state, frame, m, restored} = fixture();
  tick(); restored(); end();
  assert.equal(state.loaderDone, true);
  assert.equal(m.ready, false);
  assert.deepEqual(state.created, []);
  tick(); tick();
  assert.equal(state.created.length, 18);
  end();
  frame.passes.pick = true;
  tick(); end();
  assert.equal(state.created.length, 18);
  frame.passes.pick = false;
  // The user requested a seat and changed the mode during the background work.
  state.reserved = false;
  frame.mode = 2;
  tick(); end();
  assert.equal(state.created.length, 36);
  assert.equal(state.done, 0);
  tick(); tick();
  assert.equal(m.ready, false);
  assert.deepEqual(state.created, Array.from({length: 46}, (_, i) => i));
  end();
  assert.equal(m.ready, true);
  assert.equal(state.done, 1);
  tick(); end();
  assert.equal(state.live.length, 1);
  assert.equal(state.requests, 1);
  restored();
});

test('abandoning a partial graph cannot leave a queued ready callback', () => {
  const {tick, end, state, frame, m} = fixture();
  tick(); end(); tick(); end();
  assert.equal(state.created.length, 18);
  assert.equal(frame.afterRender.length, 0);
  assert.equal(state.done, 0);
  m._drawCommandsBuilt = false;
  state.created = [];
  state.reserved = false;
  tick(); end();
  assert.equal(state.created.length, 46);
  assert.equal(state.done, 1);
});

test('destruction before the last render callback cancels the spare seat signal', () => {
  const {tick, end, state, m} = fixture();
  for (let i = 0; i < 3; ++i) {
    tick(); end();
  }
  tick();
  assert.equal(state.created.length, 46);
  m.isDestroyed = () => true;
  end();
  assert.equal(state.done, 0);
  assert.equal(m.ready, false);
});

test('small, explicitly requested and unfamiliar cabins preserve synchronous completion and callback order', () => {
  for (const options of [{count: 9}, {extra: true}, {version: '1.144.0'}, {direct: true}, {frozen: true}]) {
    const {m, update, state, tick, end, restored} = fixture(options);
    if (options.direct) state.reserved = false;
    if (options.frozen) Object.freeze(m._modelImagery);
    if (options.version) assert.equal(m.update, update);
    tick(); restored();
    assert.equal(state.created.length, options.count ?? 46);
    assert.equal(m.ready, false);
    end();
    assert.equal(state.done, 1);
    if (options.extra) assert.equal(state.extraDone, true);
  }
});

test('the URL shortcut expires after one model call and distinguishes changes of base, name and explicit parent', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const page = {baseURI: 'https://example.invalid/a/'};
  Object.defineProperty(globalThis, 'document', {value: page, configurable: true});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  const {tick, end, state, m, restored} = fixture({count: 1});
  state.onLoad = resolve => {
    const read = () => resolve('air.glb', undefined, page);
    assert.equal(read(), 'https://example.invalid/a/air.glb');
    assert.equal(read(), 'https://example.invalid/a/air.glb');
    page.baseURI = 'https://example.invalid/b/';
    assert.equal(read(), 'https://example.invalid/b/air.glb');
    assert.equal(resolve('air.glb', 'https://example.invalid/c/', page), 'https://example.invalid/c/air.glb');
    assert.equal(resolve('tail.glb', null, page), 'https://example.invalid/b/tail.glb');
    assert.equal(resolve('tail.glb', null, {baseURI: page.baseURI}), 'https://example.invalid/b/tail.glb');
  };
  tick(); end(); restored();
  assert.equal(state.reads.length, 5);
  m.ready = m._drawCommandsBuilt = false;
  state.onLoad = resolve => resolve('tail.glb', null, page);
  tick(); end(); restored();
  assert.equal(state.reads.length, 6);
});

test('a loader error restores every temporary method, including when lookup itself fails', () => {
  const {tick, state, restored} = fixture({fail: true});
  assert.throws(tick, /model read failed/);
  restored();
  state.onLoad = resolve => resolve('fail');
  assert.throws(tick, /cannot resolve address/);
  restored();
});
