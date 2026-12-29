// Cesium keeps the environment-map steps that do not fit a frame in one list for the whole page, and
// whichever scene draws next takes them. With two scenes (the drone studio's pilot view and its
// camera) a step made for one was run in the other's WebGL context and refused by the browser, 74 to
// 202 complaints each time the studio opened (2026-11-22). Each scene is now offered only its own
// (visualization/web/environment_map_queue.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {keepEnvironmentMapWorkInItsScene} from '../../../visualization/web/environment_map_queue.js';

// Cesium 1.143's two functions, as its build has them.
function cesium({room = 2} = {}) {
  const M = {_maximumComputeCommandCount: room, _activeComputeCommandCount: 0, _nextFrameCommandQueue: []};
  M._queueCommand = (command, frameState) => {
    if (M._activeComputeCommandCount >= M._maximumComputeCommandCount) {M._nextFrameCommandQueue.push(command); return;}
    frameState.commandList.push(command);
    M._activeComputeCommandCount++;
  };
  M._updateCommandQueue = frameState => {
    if (M._nextFrameCommandQueue.length > 0 && M._activeComputeCommandCount < M._maximumComputeCommandCount) {
      let command = M._nextFrameCommandQueue.shift();
      while (command !== undefined && M._activeComputeCommandCount < M._maximumComputeCommandCount) {
        if (command.owner.isDestroyed() || command.canceled) {command = M._nextFrameCommandQueue.shift(); continue;}
        frameState.commandList.push(command);
        M._activeComputeCommandCount++;
        command = M._nextFrameCommandQueue.shift();
      }
      if (command !== undefined) M._nextFrameCommandQueue.push(command);
    }
  };
  return {DynamicEnvironmentMapManager: M};
}
const scene = name => ({context: {name}, commandList: []});
const step = (name, at) => ({name, at, owner: {isDestroyed: () => false}});
// A frame of a scene: the steps it is handed are run, each giving its place back.
function draw(M, frameState) {
  frameState.commandList.length = 0;
  M._updateCommandQueue(frameState);
  const ran = frameState.commandList.map(command => command.name);
  M._activeComputeCommandCount -= frameState.commandList.length;
  return ran;
}

test('steps of what is gone are not kept for a scene that may never draw again', () => {
  const C = cesium(), M = C.DynamicEnvironmentMapManager;
  keepEnvironmentMapWorkInItsScene(C);
  const pilot = scene('pilot'), camera = scene('camera'), steps = Array.from({length: 5}, (_, k) => step(`pilot ${k}`));
  for (const made of steps) M._queueCommand(made, pilot);
  M._activeComputeCommandCount -= pilot.commandList.length;
  steps[3].canceled = true; steps[4].owner.isDestroyed = () => true;
  assert.deepEqual(draw(M, camera), []);
  assert.deepEqual(M._nextFrameCommandQueue.map(command => command.name), ['pilot 2']);
});

test('a step that waited is run in the scene it was made in, whichever scene draws next', () => {
  const C = cesium(), M = C.DynamicEnvironmentMapManager;
  const kept = keepEnvironmentMapWorkInItsScene(C);
  const pilot = scene('pilot'), camera = scene('camera');
  // The pilot view makes five steps in a frame: two fit, three wait.
  for (let k = 0; k < 5; k++) M._queueCommand(step(`pilot ${k}`), pilot);
  assert.deepEqual(pilot.commandList.map(command => command.name), ['pilot 0', 'pilot 1']);
  assert.equal(M._nextFrameCommandQueue.length, 3);
  M._activeComputeCommandCount -= 2;
  // The camera draws next: none of them is its own.
  assert.deepEqual(draw(M, camera), []);
  assert.equal(M._nextFrameCommandQueue.length, 3, 'they are still waiting');
  // The camera makes steps of its own too.
  for (let k = 0; k < 3; k++) M._queueCommand(step(`camera ${k}`), camera);
  M._activeComputeCommandCount -= camera.commandList.length;
  const ran = {pilot: [], camera: []};
  for (let frame = 0; frame < 6; frame++) {ran.camera.push(...draw(M, camera)); ran.pilot.push(...draw(M, pilot));}
  assert.deepEqual(ran.pilot.sort(), ['pilot 2', 'pilot 3', 'pilot 4']);
  assert.deepEqual(ran.camera.sort(), ['camera 2']);
  assert.equal(M._nextFrameCommandQueue.length, 0, 'nothing is left waiting');
  assert.ok(kept.stats().held > 0);
});

test('without it a waiting step is run by whoever draws next, which is what went wrong', () => {
  const M = cesium().DynamicEnvironmentMapManager, pilot = scene('pilot'), camera = scene('camera');
  for (let k = 0; k < 4; k++) M._queueCommand(step(`pilot ${k}`), pilot);
  M._activeComputeCommandCount -= 2;
  assert.deepEqual(draw(M, camera), ['pilot 2', 'pilot 3']);
});

test('one scene on a page is handed its steps as Cesium hands them, in order', () => {
  const plain = cesium().DynamicEnvironmentMapManager, C = cesium(), wrapped = C.DynamicEnvironmentMapManager;
  keepEnvironmentMapWorkInItsScene(C);
  const order = M => {
    const only = scene('only'), ran = [];
    for (let k = 0; k < 7; k++) M._queueCommand(step(`step ${k}`), only);
    ran.push(...only.commandList.map(command => command.name));
    M._activeComputeCommandCount -= only.commandList.length;
    for (let frame = 0; frame < 6; frame++) ran.push(...draw(M, only));
    return ran;
  };
  assert.deepEqual(order(wrapped), order(plain));
});

test('steps given up are dropped as before, and a step of no known scene is anyone\'s', () => {
  const C = cesium({room: 1}), M = C.DynamicEnvironmentMapManager;
  keepEnvironmentMapWorkInItsScene(C);
  const pilot = scene('pilot'), camera = scene('camera');
  M._queueCommand(step('first'), pilot);
  const gone = {...step('gone'), canceled: true};
  M._queueCommand(gone, pilot);
  M._queueCommand(step('kept'), pilot);
  // Put in the list by something that went round the wrapper: it has no scene.
  M._nextFrameCommandQueue.push(step('stray'));
  M._activeComputeCommandCount = 0;
  assert.deepEqual(draw(M, camera), ['stray']);
  assert.deepEqual(draw(M, pilot), ['kept'], 'the cancelled one is passed over');
  assert.equal(M._nextFrameCommandQueue.length, 0);
});

test('it is put on once, taken off whole, and leaves another Cesium alone', () => {
  const C = cesium(), M = C.DynamicEnvironmentMapManager, queue = M._queueCommand, update = M._updateCommandQueue;
  const kept = keepEnvironmentMapWorkInItsScene(C);
  assert.equal(keepEnvironmentMapWorkInItsScene(C), kept, 'a second studio does not wrap the wrapper');
  assert.notEqual(M._queueCommand, queue);
  kept.release();
  assert.equal(M._queueCommand, queue);
  assert.equal(M._updateCommandQueue, update);
  assert.equal(M.aerodtSceneQueues, undefined);
  for (const other of [undefined, {}, {DynamicEnvironmentMapManager: {}}, {DynamicEnvironmentMapManager: {_queueCommand() {}, _updateCommandQueue() {}}}])
    assert.equal(keepEnvironmentMapWorkInItsScene(other), null);
});

test('the drone studio, which has two scenes, puts it on before making them', () => {
  const scene = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js', import.meta.url), 'utf8');
  assert.match(scene, /import \{keepEnvironmentMapWorkInItsScene\} from '\/visualization\/environment_map_queue\.js';/);
  assert.ok(scene.indexOf('keepEnvironmentMapWorkInItsScene(C);') > 0);
  assert.ok(scene.indexOf('keepEnvironmentMapWorkInItsScene(C);') < scene.indexOf('this.map = this.createViewer(map, credits, false);'));
});
