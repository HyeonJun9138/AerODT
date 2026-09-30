import test from 'node:test';
import assert from 'node:assert/strict';
import {compileShadersInParallel} from '../../../../digital_twin/visualization/web/parallel_shader_compile.js';

// A WebGL stand-in that records calls and completes background links on demand.
function glWith({extension = true} = {}) {
  const calls = [], done = new Set();
  let next = 1;
  const ext = {COMPLETION_STATUS_KHR: 0x91B1};
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, calls, done,
    getExtension: name => (extension && name === 'KHR_parallel_shader_compile' ? ext : null),
    createShader: type => ({shader: next++, type}), shaderSource: (s, src) => {s.src = src;}, compileShader: () => calls.push('compile'),
    createProgram: () => ({program: next++, attached: [], bound: {}}), attachShader: (p, s) => p.attached.push(s.src),
    bindAttribLocation: (p, location, name) => {p.bound[name] = location;}, linkProgram: p => calls.push(['link', p]),
    deleteShader: () => {}, deleteProgram: p => calls.push(['delete', p]),
    getProgramParameter: (p, name) => {assert.equal(name, ext.COMPLETION_STATUS_KHR, 'never the blocking LINK_STATUS'); return done.has(p);},
  };
  return gl;
}
function cesium() {
  const executed = [];
  class DrawCommand {
    constructor(options) {Object.assign(this, options);}
    execute(context, passState) {executed.push(this); if (!this._shaderProgram._program) this._shaderProgram._program = 'linked-by-cesium';}
  }
  return {C: {DrawCommand, Pass: {GLOBE: 2, CESIUM_3D_TILE: 5, OPAQUE: 8, TRANSLUCENT: 9, OVERLAY: 13}}, executed};
}
const shaderProgram = () => ({_vertexShaderText: 'vs', _fragmentShaderText: 'fs', _attributeLocations: {position: 0, normal: 1}});

test('a draw with an unlinked program starts a background link and is skipped until it completes', () => {
  const {C, executed} = cesium(), gl = glWith(), context = {_gl: gl};
  const handle = compileShadersInParallel(C);
  const shader = shaderProgram(), command = new C.DrawCommand({_shaderProgram: shader, pass: C.Pass.CESIUM_3D_TILE});
  command.execute(context);
  assert.equal(executed.length, 0, 'skipped: the frame never waits for the compile');
  const link = gl.calls.find(call => Array.isArray(call) && call[0] === 'link')[1];
  assert.deepEqual(link.attached, ['vs', 'fs']);
  assert.deepEqual(link.bound, {position: 0, normal: 1}, 'the same attribute bindings Cesium will use (one cache entry)');
  command.execute(context); command.execute(context);
  assert.equal(executed.length, 0);assert.equal(handle.stats().started, 1, 'one background link per program');
  gl.done.add(link);
  command.execute(context);
  assert.equal(executed.length, 1, 'drawn once the background link is done');
  assert.ok(gl.calls.some(call => Array.isArray(call) && call[0] === 'delete' && call[1] === link));
  command.execute(context);
  assert.equal(executed.length, 2, 'a linked program goes straight through');
  assert.deepEqual({started: handle.stats().started, completed: handle.stats().completed, deferred: handle.stats().deferredDraws}, {started: 1, completed: 1, deferred: 3});
  handle.release();
});

test('overlay and compute-like passes, linked programs and contexts without the extension keep Cesium\'s path', () => {
  const {C, executed} = cesium();
  const handle = compileShadersInParallel(C);
  const overlay = new C.DrawCommand({_shaderProgram: shaderProgram(), pass: C.Pass.OVERLAY});
  overlay.execute({_gl: glWith()});
  assert.equal(executed.length, 1, 'post-processing and overlays draw as before');
  const plain = new C.DrawCommand({_shaderProgram: shaderProgram(), pass: C.Pass.OPAQUE});
  plain.execute({_gl: glWith({extension: false})});
  assert.equal(executed.length, 2, 'no extension, no deferral');
  assert.equal(compileShadersInParallel(C), handle, 'patched once');
  handle.release();
  assert.equal(C.DrawCommand.prototype.aerodtParallelCompile, undefined);
});

test('a program whose owner is destroyed mid-compile is dropped by the sweep', () => {
  const {C} = cesium(), gl = glWith(), context = {_gl: gl};
  const handle = compileShadersInParallel(C);
  const shader = {...shaderProgram(), isDestroyed: () => true};
  new C.DrawCommand({_shaderProgram: shader, pass: C.Pass.TRANSLUCENT}).execute(context);
  assert.equal(handle.sweep(gl), 1);
  assert.equal(handle.stats().abandoned, 1);
  handle.release();
});

test('preparing a globe shader leaves its completed background link for the draw to consume', () => {
  const {C, executed} = cesium(), gl = glWith(), context = {_gl: gl};
  const handle = compileShadersInParallel(C);
  const shader = shaderProgram();
  assert.equal(handle.prepare(gl, shader), false);
  const link = gl.calls.find(call => Array.isArray(call) && call[0] === 'link')[1];
  gl.done.add(link);
  assert.equal(handle.prepare(gl, shader), true);
  assert.equal(handle.prepare(gl, shader), true);
  assert.equal(handle.stats().started, 1, 'preflight must not repeat the background link');
  assert.equal(handle.stats().completed, 0, 'only execute consumes the pending link');
  new C.DrawCommand({_shaderProgram: shader, pass: C.Pass.GLOBE}).execute(context);
  assert.equal(executed.length, 1);
  assert.equal(handle.stats().completed, 1);
  handle.release();
});
