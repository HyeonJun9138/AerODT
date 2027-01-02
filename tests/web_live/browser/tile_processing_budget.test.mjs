import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {budgetTileProcessing, DEFAULT_TILE_PROCESS_BUDGET_MS, RESTING_TILE_MS, paceMapUploads, focusUploadBudget} from '../../../visualization/web/tile_processing_budget.js';

test('a camera jump borrows no time from other viewers and releases the original model upload ceiling',()=>{
  const C={VERSION:'1.143.0'},make=()=>({frameState:{jobScheduler:{_totalBudget:50,_totalUsedThisFrame:0,get totalBudget(){return this._totalBudget;}}}});
  const phone=make(),pc=make(),a=focusUploadBudget(C,phone,true),b=focusUploadBudget(C,pc,false);
  const limit=v=>v.frameState.jobScheduler.totalBudget;
  a(true);a(true);assert.equal(limit(phone),3);assert.equal(limit(pc),50);
  b(true);assert.equal(limit(pc),5);
  a(false);assert.equal(limit(phone),50);
  const cabin={arrivedAt:3500,model:{ready:false},texturesReady:false};
  a(false,{model:null},3400);assert.equal(limit(phone),50,'waiting for a download is free');
  a(false,cabin,3500);assert.equal(limit(phone),3,'the cabin arrived after the camera settled');
  cabin.model.ready=true;
  a(false,cabin,3600);assert.equal(limit(phone),3,'textures still loading');
  a(false,{...cabin,texturesReady:true},3700);assert.equal(limit(phone),50);
  a(false,{...cabin,exterior:true},3800);assert.equal(limit(phone),50);
  a(false,{...cabin,error:true},3900);assert.equal(limit(phone),50);
  a(false,cabin,4100);a(false,null,4110);assert.equal(limit(phone),50,'selection changed');
  a(false,cabin,5000);a(false,cabin,9500);assert.equal(limit(phone),50,'stalled texture');
  b(false,cabin,4000);assert.equal(limit(pc),50,'mobile only');
  b(true);
  pc.frameState.jobScheduler._totalBudget=2;
  b(false);assert.equal(limit(pc),2);
  assert.equal(focusUploadBudget(C,pc,true),null);
  assert.equal(focusUploadBudget({},phone,true),null);
  assert.equal(focusUploadBudget(C,{}),null);
});

test('a slow handheld map turn paces uploads briefly without changing the view, recording or other scenes',()=>{
  const t={aerodtTileWindow:24,show:true,maximumScreenSpaceError:24};
  paceMapUploads(t,true,10,33,{cpuMs:6,periodMs:16});assert.equal(t.aerodtBusyTurn,false);
  paceMapUploads(t,true,20,48,{cpuMs:6,periodMs:16});assert.equal(t.aerodtBusyTurn,true);
  assert.deepEqual(t.aerodtTurnPacing,{slots:18,ms:2});
  paceMapUploads(t,true,100,33,{});assert.equal(t.aerodtBusyTurn,true);
  paceMapUploads(t,true,300,33,{});assert.equal(t.aerodtBusyTurn,false);
  paceMapUploads(t,true,350,33,{cpuMs:31});assert.equal(t.aerodtBusyTurn,true);
  paceMapUploads(t,false,380,80,{cpuMs:45});assert.equal(t.aerodtBusyTurn,false);
  paceMapUploads(t,true,390,50,{cpuMs:22,periodMs:50});assert.equal(t.aerodtBusyTurn,false);
  assert.equal(t.maximumScreenSpaceError,24);
  const pc={show:true};paceMapUploads(pc,true,50,60,{});assert.deepEqual(pc,{show:true});
});

// A stand-in for Cesium3DTile: `process` costs whatever the tile says it
// costs, on a clock the test advances, and records the frame it ran in. A tile
// whose bytes have arrived is finished by one call and leaves the queue, as
// Cesium's own loop drops a tile once its content is ready; a tile that is
// still waiting costs next to nothing and stays.
function cesium() {
  const clock = {now: 0};
  class Cesium3DTile {
    constructor(cost = 0, {waiting = false, broken = false} = {}) {Object.assign(this, {cost, waiting, broken, runs: []});}
    process(tileset, frameState) {
      clock.now += this.cost;
      this.runs.push(frameState.frameNumber);
      if (this.broken) throw new Error('bad content');
      return 'done';
    }
  }
  return {C: {Cesium3DTile}, clock};
}
// One pass of Cesium's processing loop: every queued tile is asked, in order,
// and the ones that finished are dropped afterwards.
function walk(queue, frameNumber, context) {
  for (const tile of queue) {try {tile.process({}, {frameNumber, context});} catch {}}
  return queue.filter(tile => tile.waiting || !tile.runs.includes(frameNumber));
}

test('a batch of arrived tiles is finished one per frame, not all in the frame they landed', () => {
  const {C, clock} = cesium();
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  assert.ok(budget);
  const tiles = [new C.Cesium3DTile(20), new C.Cesium3DTile(25), new C.Cesium3DTile(30)];
  let queue = walk(tiles, 1);
  assert.deepEqual(tiles.map(t => t.runs), [[1], [], []], 'the first arrival spends the frame');
  queue = walk(queue, 2);
  assert.deepEqual(tiles.map(t => t.runs), [[1], [2], []]);
  queue = walk(queue, 3);
  assert.deepEqual(tiles.map(t => t.runs), [[1], [2], [3]]);
  assert.equal(queue.length, 0);
  assert.deepEqual(budget.stats(), {processed: 3, deferred: 3, frames: 3});
  budget.release();
});

test('tiles still waiting for their bytes are all walked; the first heavy one ends the frame', () => {
  const {C, clock} = cesium();
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  const waiting = Array.from({length: 12}, () => new C.Cesium3DTile(.05, {waiting: true}));
  const heavy = new C.Cesium3DTile(40), later = new C.Cesium3DTile(40);
  const queue = walk([...waiting, heavy, later], 7);
  assert.ok(waiting.every(t => t.runs.length === 1), 'cheap calls never exhaust the allowance');
  assert.deepEqual(heavy.runs, [7]);
  assert.deepEqual(later.runs, [], 'the tile after the heavy one waits a frame');
  assert.equal(queue.length, 13);
  walk(queue, 8);
  assert.deepEqual(later.runs, [8]);
  budget.release();
});

test('one tile dearer than the whole allowance is still finished, every frame it asks', () => {
  const {C, clock} = cesium();
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  const tile = new C.Cesium3DTile(120, {waiting: true});
  for (let frame = 1; frame <= 3; frame++) assert.equal(tile.process({}, {frameNumber: frame}), 'done');
  assert.deepEqual(tile.runs, [1, 2, 3]);
  budget.release();
});

test('a view at rest finishes more tiles a frame, only as far as the frames leave room, and none more once it moves', () => {
  const {C, clock} = cesium(), budget = budgetTileProcessing(C, {clock: () => clock.now});
  const usual = DEFAULT_TILE_PROCESS_BUDGET_MS, good = {still: true, recentMs: 33.4, cpuMs: 12, periodMs: 16.7};
  budget.rest(good); assert.ok(budget.budgetMs > usual && budget.budgetMs < RESTING_TILE_MS, 'not all of it at once');
  for (let i = 0; i < 40; i++) budget.rest(good);
  assert.equal(budget.budgetMs, RESTING_TILE_MS);
  const tiles = Array.from({length: 12}, () => new C.Cesium3DTile(1));
  walk(tiles, 1); assert.equal(tiles.filter(tile => tile.runs.length).length, RESTING_TILE_MS);
  budget.rest({...good, still: false}); assert.equal(budget.budgetMs, usual);
  // The main thread is nearly full, or the frames already come late: back to the usual amount and no further.
  for (const poor of [{cpuMs: 29}, {recentMs: 48}, {cpuMs: undefined}, {recentMs: undefined}]) {
    for (let i = 0; i < 40; i++) budget.rest(good);
    for (let i = 0; i < 4; i++) budget.rest({...good, ...poor});
    assert.equal(budget.budgetMs, usual, JSON.stringify(poor));
  }
  // Another 3D view takes the screen while the map stands still: its word does not outlive it.
  for (let i = 0; i < 40; i++) budget.rest(good);
  clock.now += 1000; new C.Cesium3DTile(0).process({}, {frameNumber: 9});
  assert.equal(budget.budgetMs, usual);
  budget.release();
});

test('the map says every frame whether it rests: nothing followed, no hand on it, no film being taken', () => {
  const globe = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(globe, /this\.tileBudget\?\.rest\(\{still:\(resting\|\|this\.waitsAhead\(\)\)&&!this\.recorder,recentMs:this\.timing\.recentMs,cpuMs:info\.cpuMs,periodMs:info\.periodMs\}\);/);
  assert.match(globe, /const resting=this\.eyeRest\?\.observe\(v\.camera,now\)===true&&!moving/);
});

test('a loading cover stands above all of it and is known to whoever asks', () => {
  const {C, clock} = cesium(), budget = budgetTileProcessing(C, {clock: () => clock.now});
  assert.equal(budget.covered, false);
  budget.allow(14); budget.rest({still: true, recentMs: 200, cpuMs: 150});
  assert.deepEqual([budget.covered, budget.budgetMs], [true, 14]);
  budget.rest({still: false}); assert.equal(budget.budgetMs, 14);
  budget.allow(); assert.deepEqual([budget.covered, budget.budgetMs], [false, DEFAULT_TILE_PROCESS_BUDGET_MS]);
  // Less than usual is no cover: documents still take turns (document_turns.js).
  budget.allow(1); assert.deepEqual([budget.covered, budget.budgetMs], [false, 1]);
  budget.release();
});

test('two scenes with their own frame counters each get an allowance, and release restores Cesium', () => {
  const {C, clock} = cesium();
  const original = C.Cesium3DTile.prototype.process;
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  assert.equal(budgetTileProcessing(C), budget, 'patching twice answers the same handle');
  const map = [new C.Cesium3DTile(10), new C.Cesium3DTile(10)], camera = [new C.Cesium3DTile(10), new C.Cesium3DTile(10)];
  walk(map, 500, {}); walk(camera, 12, {});
  assert.deepEqual([map[0].runs, map[1].runs, camera[0].runs, camera[1].runs], [[500], [], [12], []]);
  budget.release();
  assert.equal(C.Cesium3DTile.prototype.process, original);
  walk(map, 501);
  assert.deepEqual(map.map(t => t.runs), [[500, 501], [501]], 'unpatched, the whole queue is finished at once');
  assert.equal(budgetTileProcessing({}), null, 'a stub without tiles is left alone');
  assert.equal(DEFAULT_TILE_PROCESS_BUDGET_MS, 3);
});

test('a tile that throws while being finished still charges the frame and rethrows', () => {
  const {C, clock} = cesium();
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  const broken = new C.Cesium3DTile(5, {broken: true}), next = new C.Cesium3DTile(5);
  assert.throws(() => broken.process({}, {frameNumber: 1}), /bad content/);
  next.process({}, {frameNumber: 1});
  assert.deepEqual(next.runs, [], 'the failed tile spent the frame');
  next.process({}, {frameNumber: 2});
  assert.deepEqual(next.runs, [2]);
  budget.release();
});

test('a busy camera turn borrows only the city processing slice and returns it on the next steady frame',()=>{
  const {C,clock}=cesium();
  const budget=budgetTileProcessing(C,{budgetMs:3,clock:()=>clock.now});
  const city={aerodtBusyTurn:true},context={};
  const a=new C.Cesium3DTile(1.2),b=new C.Cesium3DTile(1.2),c=new C.Cesium3DTile(.2);
  for(const tile of [a,b,c])tile.process(city,{context,frameNumber:1});
  assert.deepEqual([a.runs,b.runs,c.runs],[[1],[],[]]);
  city.aerodtBusyTurn=false;
  for(const tile of [b,c])tile.process(city,{context,frameNumber:2});
  assert.deepEqual([b.runs,c.runs],[[2],[2]]);
  assert.equal(budget.budgetMs,3);
  budget.release();
});

test('an expensive unfinished head cannot starve later downloaded tiles', () => {
  const {C, clock} = cesium();
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  const tiles = Array.from({length: 5}, () => new C.Cesium3DTile(5, {waiting: true}));
  for (let frame = 1; frame <= 10; frame++) walk(tiles, frame);
  assert.ok(tiles.every(tile => tile.runs.length >= 2), JSON.stringify(tiles.map(t => t.runs)));
  assert.equal(budget.stats().processed, 10, 'fairness does not increase per-frame work');
  budget.release();
});

test('a deferred tile disappearing from traversal cannot block the queue permanently', () => {
  const {C, clock} = cesium();
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  const first = new C.Cesium3DTile(5, {waiting: true}), gone = new C.Cesium3DTile(5);
  walk([first, gone], 1);
  walk([first], 2); walk([first], 3);
  assert.deepEqual(first.runs, [1, 3]);
  budget.release();
});

test('equal frame numbers in two contexts do not share the allowance', () => {
  const {C, clock} = cesium();
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now});
  const a = new C.Cesium3DTile(5), b = new C.Cesium3DTile(5);
  a.process({}, {frameNumber: 1, context: {}});
  b.process({}, {frameNumber: 1, context: {}});
  assert.deepEqual(a.runs, [1]); assert.deepEqual(b.runs, [1]);
  budget.release();
});

test('a photograph of any size is taken as it is where WebGL 2 draws, and nothing else is told so', () => {
  const {C} = cesium(), seen = [], honest = value => (value & value - 1) === 0;
  C.Math = {isPowerOfTwo: honest};
  C.Cesium3DTile.prototype.process = function () {seen.push(C.Math.isPowerOfTwo(1164)); if (this.broken) throw new Error('bad content');};
  budgetTileProcessing(C, {budgetMs: 1e9});
  const process = (options, webgl2, frameNumber) => new C.Cesium3DTile(0, options).process({}, {frameNumber, context: {webgl2}});
  process({}, true, 1); assert.throws(() => process({broken: true}, true, 2)); process({}, false, 3);
  assert.deepEqual(seen, [true, true, false]);
  assert.equal(C.Math.isPowerOfTwo, honest);
});

test('where a walk through the city serves two pictures, the one without a walk finishes the tiles of both', () => {
  const {C, clock} = cesium(), budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => clock.now}), tile = () => new C.Cesium3DTile(2);
  const turns = {room: 0}, city = {aerodtTurns: turns}, first = Array.from({length: 6}, tile);
  const pass = frameNumber => {for (const t of first) if (!t.runs.length) t.process(city, {frameNumber});};
  const done = () => first.filter(t => t.runs.length).length;
  pass(1); assert.equal(done(), 0, 'beside the walk none');
  turns.room = 2; pass(2); assert.equal(done(), 3, 'then up to twice the time');
  turns.room = 1; pass(3); assert.equal(done(), 5, 'the usual time');
  assert.equal(budget.budgetMs, 3);
});
