import test from 'node:test';
import assert from 'node:assert/strict';
import {retainGlobeTiles} from '../../../../digital_twin/visualization/web/globe_tile_retention.js';

function fixture() {
  const root = {id: 'root', level: 0, parent: null, data: {imagery: []}, shader: {_program: 'ready'}};
  const a = {id: 'a', level: 1, parent: root, data: {imagery: []}, shader: {_program: null}};
  const b = {id: 'b', level: 1, parent: root, data: {imagery: []}, shader: {_program: 'ready'}};
  const c = {id: 'c', level: 1, parent: root, data: {imagery: []}, shader: {_program: 'ready'}};
  const ready = new Set([root.shader, b.shader, c.shader]);
  const prepared = [];
  const parallel = {prepare(_gl, shader) {prepared.push(shader); return ready.has(shader);}};
  const q = {_tilesToRender: [], _tileReplacementQueue: {markTileRendered() {}}};
  const provider = {
    _quadtree: q, _tilesToRenderByTextureCount: [[]], _drawCommands: [], _usedDrawCommands: 0, endCalls: 0,
    showTileThisFrame(tile) {(this._tilesToRenderByTextureCount[0] ??= []).push(tile);},
    endUpdate(frame) {
      this.endCalls++;
      for (const tile of this._tilesToRenderByTextureCount[0]) {
        const command = this._drawCommands[this._usedDrawCommands] ?? {};
        command.owner = tile; command.shaderProgram = tile.shader; command.pass = 2;
        this._drawCommands[this._usedDrawCommands++] = command;
        frame.commandList.push(command);
      }
    },
    updateForPick(frame) {frame.commandList.push(...this._drawCommands.slice(0, this._usedDrawCommands));},
  };
  const scene = {globe: {_surface: {_tileProvider: provider}}, context: {_gl: {getExtension: () => ({})}}};
  const frame = (selected, {translucent = false} = {}) => {
    q._tilesToRender = selected;
    provider._tilesToRenderByTextureCount[0] = [...selected];
    provider._usedDrawCommands = 0;
    const state = {passes: {render: true}, commandList: [], globeTranslucencyState: {translucent}};
    provider.endUpdate(state);
    return state;
  };
  return {root, a, b, c, ready, prepared, parallel, q, provider, scene, frame};
}

test('new child shader keeps the previous parent until every child can draw; pick matches render', () => {
  const f = fixture();
  const originalEnd = f.provider.endUpdate, originalPick = f.provider.updateForPick;
  const retention = retainGlobeTiles(f.scene, f.parallel);
  assert.equal(retainGlobeTiles(f.scene, f.parallel), retention);
  assert.deepEqual(f.frame([f.root]).commandList.map(c => c.owner.id), ['root']);
  const pending = f.frame([f.a, f.b, f.c]);
  assert.deepEqual(pending.commandList.map(c => c.owner.id), ['root'], 'ready siblings cannot expose a hole');
  const pick = {commandList: []};
  f.provider.updateForPick(pick);
  assert.deepEqual(pick.commandList.map(c => c.owner.id), ['root']);
  assert.equal(retention.stats().fallbackFrames, 1);
  assert.equal(retention.stats().substitutedTiles, 3);
  f.ready.add(f.a.shader);
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['a', 'b', 'c']);
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['a', 'b', 'c'], 'no unnecessary parent draws after link');
  retention.release();
  assert.equal(f.provider.endUpdate, originalEnd);
  assert.equal(f.provider.updateForPick, originalPick);
});

test('without a previously drawn and ready ancestor the ordinary Cesium path is preserved', () => {
  const f = fixture();
  const retention = retainGlobeTiles(f.scene, f.parallel);
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['a']);
  f.frame([f.root]);
  f.ready.delete(f.root.shader);
  const pending = f.frame([f.a, f.b]);
  assert.deepEqual(pending.commandList.map(c => c.owner.id), ['a', 'b']);
  assert.equal(retention.stats().fallbackFrames, 0);
  retention.release();
});

test('translucent globe and unsupported internals remain untouched', () => {
  const f = fixture();
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.root]);
  assert.deepEqual(f.frame([f.a], {translucent: true}).commandList.map(c => c.owner.id), ['a']);
  assert.equal(f.prepared.length, 1, 'translucent frame does not preflight');
  retention.release();
  assert.equal(retainGlobeTiles({globe: {}}, f.parallel), null);
  f.scene.context._gl.getExtension = () => null;
  assert.equal(retainGlobeTiles(f.scene, f.parallel), null, 'synchronous-only WebGL needs no tile shim');
});

test('preflight uses the log-depth program Cesium will really execute, not the base shader', () => {
  const f = fixture();
  const derived = new Map([
    [f.root, {_program: 'ready'}], [f.a, {_program: null}],
    [f.b, {_program: 'ready'}], [f.c, {_program: 'ready'}],
  ]);
  f.ready.add(f.a.shader);
  f.ready.add(derived.get(f.root)); f.ready.add(derived.get(f.b)); f.ready.add(derived.get(f.c));
  f.scene.updateDerivedCommands = command => {
    command.derivedCommands = {logDepth: {command: {shaderProgram: derived.get(command.owner)}}};
  };
  const oldFrame = f.frame;
  f.frame = (...args) => {
    // Re-create the frame state with Cesium's log-depth choice enabled.
    const state = oldFrame(...args);
    return state;
  };
  const originalEnd = f.provider.endUpdate;
  f.provider.endUpdate = function (state) {state.useLogDepth = true; return originalEnd.call(this, state);};
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.root]);
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['root']);
  assert.ok(f.prepared.includes(derived.get(f.a)), 'derived child program was prepared');
  f.ready.add(derived.get(f.a));
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['a', 'b', 'c']);
  retention.release();
});

test('auxiliary camera render does not replace the main map tile history', () => {
  const f = fixture();
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.root]);
  const resume = retention.pauseForAuxiliary();
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['a']);
  resume();
  assert.deepEqual(f.frame([f.a, f.b]).commandList.map(c => c.owner.id), ['root']);
  retention.release();
});

test('a previously unseen region may use a loaded coarse ancestor instead of exposing sky', () => {
  const f = fixture();
  f.root.data.vertexArray = {};
  const retention = retainGlobeTiles(f.scene, f.parallel);
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['root']);
  f.ready.add(f.a.shader);
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['a']);
  retention.release();
});

test('the common ready path creates terrain commands only once', () => {
  const f = fixture();
  f.root.data.vertexArray = {};
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.b]);
  assert.equal(f.provider.endCalls, 1);
  f.frame([f.c]);
  assert.equal(f.provider.endCalls, 2, 'ready tiles do not create a second parent pass');
  f.frame([f.a]);
  assert.equal(f.provider.endCalls, 4, 'only a pending child asks Cesium for a fallback');
  retention.release();
});
