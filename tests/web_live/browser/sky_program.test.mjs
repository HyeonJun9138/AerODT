import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkSkyBeside} from '../../../visualization/web/sky_program.js';

// The engine's sky, its shader cache and its derived programs as far as they matter here. A program is linked by the
// first draw that uses it, or beside the frames by `warm`, which takes `frames` of them.
function engine({frames = 5, version = '1.143.0', extension = true} = {}) {
  const cache = new Map(), log = [], gl = {getExtension: name => extension && name === 'KHR_parallel_shader_compile' ? {} : null};
  class ShaderSource {constructor({defines, sources}) {this.key = [...defines].sort().join() + '|' + sources.join();}}
  const program = name => ({name, linked: false, count: 0, derived: {}, isDestroyed() {return this.count <= 0;}, destroy() {this.count--; log.push(['released', name]);}});
  const ShaderProgram = {fromCache({vertexShaderSource, fragmentShaderSource}) {
    const key = vertexShaderSource.key + '::' + fragmentShaderSource.key;
    if (!cache.has(key)) cache.set(key, program(vertexShaderSource.key.split('|')[0]));
    const found = cache.get(key); found.count++; return found;
  }};
  class DrawCommand {
    constructor(shaderProgram) {this.shaderProgram = shaderProgram; this.derivedCommands = {}; this.renderState = {id: 1};}
    static shallowClone(command) {return Object.assign(new DrawCommand(command.shaderProgram), {renderState: command.renderState});}
  }
  DrawCommand.prototype.aerodtParallelCompile = {warm(_, shader) {shader.waited = (shader.waited ?? 0) + 1; if (shader.waited > frames) shader.linked = true; return shader.linked;}};
  const C = {VERSION: version, ShaderSource, ShaderProgram, DrawCommand,
    _shadersAtmosphereCommon: 'air', _shadersSkyAtmosphereCommon: 'sky', _shadersSkyAtmosphereVS: 'vs', _shadersSkyAtmosphereFS: 'fs'};
  class Sky {
    constructor() {
      Object.assign(this, {show: true, perFragmentAtmosphere: true, hueShift: 0, saturationShift: 0, brightnessShift: 0, _flags: undefined, _command: new DrawCommand()});
      const shift = {x: 0, y: 0, z: 0};
      this._command.uniformMap = {u_hsbShift: () => Object.assign(shift, {x: this.hueShift, y: this.saturationShift, z: this.brightnessShift})};
    }
    update(frameState, globe) {
      if (!this.show || !frameState.passes.render || frameState.mode === 2) return undefined;
      const a = [this.hueShift, this.saturationShift, this.brightnessShift].some(v => Math.abs(v) > 1e-7), c = frameState.globeTranslucencyState.translucent;
      const d = this.perFragmentAtmosphere || c || !globe || !globe.show, m = a | d << 2 | c << 3;
      if (m !== this._flags) {
        this._flags = m;
        const defines = [a && 'COLOR_CORRECT', d && 'PER_FRAGMENT_ATMOSPHERE', c && 'GLOBE_TRANSLUCENT'].filter(Boolean);
        this._command.shaderProgram = ShaderProgram.fromCache({vertexShaderSource: new ShaderSource({defines, sources: ['air', 'sky', 'vs']}),
          fragmentShaderSource: new ShaderSource({defines, sources: ['air', 'sky', 'fs']})});
      }
      return this._command;
    }
  }
  const scene = {skyAtmosphere: new Sky(), context: {_gl: gl}, highDynamicRange: false,
    updateDerivedCommands(command) {
      if (!frameState.useLogDepth) return;
      const base = command.shaderProgram; base.derived.logDepth ??= program(base.name + '+depth');
      command.derivedCommands.logDepth = {command: Object.assign(new DrawCommand(base.derived.logDepth), {derivedCommands: {}})};
    }};
  const frameState = {frameNumber: 0, useLogDepth: true, passes: {render: true}, globeTranslucencyState: {translucent: false}}, globe = {show: true};
  const stops = [];
  return {C, scene, sky: scene.skyAtmosphere, globe, frameState, log, stops, cache,
    draw() {
      frameState.frameNumber++;
      const command = scene.skyAtmosphere.update(frameState, globe); if (!command) return null;
      scene.updateDerivedCommands(command);
      const drawn = command.derivedCommands.logDepth.command.shaderProgram;
      if (!drawn.linked) {stops.push([frameState.frameNumber, drawn.name]); drawn.linked = true;}
      return drawn.name;
    }};
}
const PIXEL = 'PER_FRAGMENT_ATMOSPHERE+depth', CORNER = '+depth', SHIFTED = 'COLOR_CORRECT,PER_FRAGMENT_ATMOSPHERE+depth';

test('another sky is drawn only once its program is linked, and until then the one in hand goes on', () => {
  const e = engine(); linkSkyBeside(e.C, e.scene);
  assert.equal(e.draw(), PIXEL); assert.deepEqual(e.stops, [[1, PIXEL]], 'the first one is linked where it is drawn, behind the loading screen');
  e.sky.perFragmentAtmosphere = false;
  const shown = []; for (let k = 0; k < 9; k++) shown.push(e.draw());
  assert.deepEqual(shown, [...Array(5).fill(PIXEL), ...Array(4).fill(CORNER)]);
  assert.equal(e.stops.length, 1, 'no frame waited for it');
  // Back again, and on to the shifted colours of a cockpit.
  e.sky.perFragmentAtmosphere = true; assert.equal(e.draw(), PIXEL, 'a program that is there is taken at once');
  e.sky.saturationShift = -.16; for (let k = 0; k < 5; k++) assert.equal(e.draw(), PIXEL);
  assert.equal(e.draw(), SHIFTED); assert.equal(e.stops.length, 1);
  // The sky holds each program it has had once, and nothing else does.
  assert.ok([...e.cache.values()].every(program => program.count >= 1));
  // The same without the module: every other sky stops a frame.
  const plain = engine(); plain.draw(); plain.sky.perFragmentAtmosphere = false; plain.draw();
  assert.deepEqual(plain.stops, [[1, PIXEL], [2, CORNER]]);
});

test('colours that had to wait for their program are eased in, and those at hand are there at once', () => {
  const e = engine(); let time = 1000; const undo = linkSkyBeside(e.C, e.scene, {now: () => time});
  const shift = () => {const {x, y, z} = e.sky._command.uniformMap.u_hsbShift(); return [x, y, z];};
  e.draw(); e.sky.saturationShift = -.16; e.sky.brightnessShift = -.02;
  while (e.draw() !== SHIFTED) time += 33;
  assert.ok(shift().every(v => Math.abs(v) < 1e-9), 'the first picture with the new program looks like the last without it');
  let last = 0;
  for (let k = 0; k < 7; k++) {time += 33; const [, y, z] = shift(); assert.ok(y < last && last - y < .04); assert.ok(Math.abs(z - y / 8) < 1e-9); last = y;}
  time += 33; assert.deepEqual(shift(), [0, -.16, -.02]);
  // Out of the seat and into it again: both programs are there.
  e.sky.saturationShift = e.sky.brightnessShift = 0; assert.equal(e.draw(), PIXEL);
  e.sky.saturationShift = -.16; assert.equal(e.draw(), SHIFTED); assert.deepEqual(shift(), [0, -.16, 0]);
  const wrapped = e.sky._command.uniformMap.u_hsbShift; undo(); assert.notEqual(e.sky._command.uniformMap.u_hsbShift, wrapped);
});

test('a sky no longer asked for while its program was being linked is let go', () => {
  const e = engine(); const undo = linkSkyBeside(e.C, e.scene); e.draw();
  e.sky.perFragmentAtmosphere = false; e.draw(); e.draw();
  e.sky.perFragmentAtmosphere = true; assert.equal(e.draw(), PIXEL);
  assert.deepEqual(e.log, [['released', '']]); assert.equal(e.stops.length, 1);
  // Another one while the first is still pending replaces it.
  e.sky.perFragmentAtmosphere = false; e.draw(); e.sky.brightnessShift = .1;
  for (let k = 0; k < 6; k++) e.draw();
  assert.equal(e.draw(), 'COLOR_CORRECT+depth'); assert.equal(e.stops.length, 1);
  e.sky.brightnessShift = 0; e.sky.hueShift = 0; e.sky.perFragmentAtmosphere = true; e.draw();
  undo(); assert.equal(Object.hasOwn(e.sky, 'update'), false);
});

test('a sky that is not drawn asks for nothing, and one hidden while it waits goes on afterwards', () => {
  const e = engine(); linkSkyBeside(e.C, e.scene); e.draw();
  e.sky.show = false; e.sky.perFragmentAtmosphere = false;
  for (let k = 0; k < 10; k++) assert.equal(e.draw(), null);
  e.sky.show = true; assert.equal(e.draw(), PIXEL);
  e.frameState.passes.render = false; assert.equal(e.draw(), null); e.frameState.passes.render = true;
  for (let k = 0; k < 5; k++) e.draw();
  assert.equal(e.draw(), CORNER); assert.equal(e.stops.length, 1);
});

test('on the flat map, which has no sky, the other program is made once and waits for the globe', () => {
  const e = engine(); linkSkyBeside(e.C, e.scene); e.draw();
  let made = 0; const {fromCache} = e.C.ShaderProgram; e.C.ShaderProgram.fromCache = options => {made++; return fromCache(options);};
  // Seen straight from above there is no logarithmic depth: the program that will be drawn over the globe is derived there.
  e.frameState.mode = 2; e.frameState.useLogDepth = false; e.sky.perFragmentAtmosphere = false;
  for (let k = 0; k < 40; k++) assert.equal(e.draw(), null);
  assert.equal(made, 1); assert.deepEqual(e.log, []);
  e.frameState.mode = 3; e.frameState.useLogDepth = true;
  for (let k = 0; k < 5; k++) assert.equal(e.draw(), PIXEL);
  assert.equal(e.draw(), CORNER); assert.equal(e.stops.length, 1, 'no frame waited for it');
  assert.ok([...e.cache.values()].every(program => program.count === 1), 'held by the sky alone');
});

test('another engine, or one without a background link, keeps its own way; a part that fails falls back to it', () => {
  for (const options of [{version: '1.144.0'}, {extension: false}]) {
    const e = engine(options); linkSkyBeside(e.C, e.scene);
    assert.equal(Object.hasOwn(e.sky, 'update'), false);
  }
  assert.doesNotThrow(() => linkSkyBeside({VERSION: '1.143.0'}, {})());
  const e = engine(); linkSkyBeside(e.C, e.scene); e.draw();
  const derive = e.scene.updateDerivedCommands; let failing = true;
  e.scene.updateDerivedCommands = command => {if (failing && command !== e.sky._command) throw new Error('changed'); derive(command);};
  e.sky.perFragmentAtmosphere = false;
  assert.equal(e.draw(), CORNER, 'linked where it is drawn'); assert.equal(e.stops.length, 2);
});

test('the map links its sky this way, after the compiler it uses is there', () => {
  const globe = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(globe, /import \{linkSkyBeside\} from '\.\/sky_program\.js';/);
  const compiler = globe.indexOf('this.parallelCompile=compileShadersInParallel(C);'), sky = globe.indexOf('linkSkyBeside(C,v.scene);');
  assert.ok(compiler > 0 && sky > compiler);
});
