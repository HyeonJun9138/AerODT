import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {tendCityRequests, paceSideRequests, answerWasLost, SIDE_REQUESTS, SIDE_WAIT_S, RETRY_AFTER_MS, RETRIES_AT_ONCE, RETRY_PAUSE_MS} from '../../../visualization/web/city_requests.js';

const FAILED = 5;
class RequestErrorEvent {constructor(statusCode) {this.statusCode = statusCode;}}
function cesium(version = '1.143.0') {
  class Cesium3DTile {
    constructor(tileset, answers = []) {Object.assign(this, {_tileset: tileset, answers, _contentState: 0, asked: 0});}
    isDestroyed() {return this.destroyed === true;}
    async requestContent() {
      this.asked++; this._contentState = 1;
      const answer = this.answers.shift();
      await null;
      if (answer instanceof Error || answer instanceof RequestErrorEvent) {this._contentState = FAILED; throw answer;}
      if (answer === 'put off') {this._contentState = 0; return undefined;}
      this._contentState = 3; return {};
    }
  }
  class Cesium3DTileset {
    constructor(change) {Object.assign(this, {aerodtPhotoRequests: true, show: true, foveatedScreenSpaceError: true, foveatedTimeDelay: SIDE_WAIT_S, _requestedTiles: [], statistics: {numberOfPendingRequests: 0, numberOfTilesProcessing: 0}, passes: 0}, change);}
    prePassesUpdate() {this.passes++;}
  }
  return {VERSION: version, RequestErrorEvent, Cesium3DTile, Cesium3DTileset, Cesium3DTileContentState: {UNLOADED: 0, FAILED}};
}
const travelling = {timeSinceMoved: 0}, resting = {timeSinceMoved: 1};

test('the sides are asked for while the camera travels only when nothing else is under way', () => {
  const {Cesium3DTileset} = cesium(), city = new Cesium3DTileset(), stats = city.statistics;
  const wait = camera => {paceSideRequests(city, camera); return city.foveatedTimeDelay;};
  assert.equal(wait(travelling), 0);
  city._requestedTiles = [{}];
  assert.equal(wait(travelling), SIDE_WAIT_S, 'the middle still has something to ask for');
  city._requestedTiles = [];
  stats.numberOfPendingRequests = 2; stats.numberOfTilesProcessing = 1; assert.equal(wait(travelling), 0);
  stats.numberOfTilesProcessing = SIDE_REQUESTS - 2; assert.equal(wait(travelling), SIDE_WAIT_S);
  stats.numberOfPendingRequests = stats.numberOfTilesProcessing = 0;
  assert.equal(wait(resting), SIDE_WAIT_S, 'at rest nothing is held back anyway');
  city.show = false; assert.equal(wait(travelling), SIDE_WAIT_S);
});

test('a phone asks for half as many sides, and for none in a turn that is behind', () => {
  const {Cesium3DTileset} = cesium(), city = new Cesium3DTileset({aerodtTileWindow: 24});
  city.statistics.numberOfPendingRequests = SIDE_REQUESTS / 2 - 1;
  paceSideRequests(city, travelling); assert.equal(city.foveatedTimeDelay, 0);
  city.statistics.numberOfPendingRequests = SIDE_REQUESTS / 2;
  paceSideRequests(city, travelling); assert.equal(city.foveatedTimeDelay, SIDE_WAIT_S);
  city.statistics.numberOfPendingRequests = 0; city.aerodtBusyTurn = true;
  paceSideRequests(city, travelling); assert.equal(city.foveatedTimeDelay, SIDE_WAIT_S);
  // A view that never holds its sides back (the drone's) is left alone.
  const drone = new Cesium3DTileset({foveatedScreenSpaceError: false, foveatedTimeDelay: .2});
  paceSideRequests(drone, travelling); assert.equal(drone.foveatedTimeDelay, .2);
});

test('a lifted wait lets no more sides through than there are idle connections; the middle always passes', () => {
  const C = cesium(); tendCityRequests(C);
  const city = new C.Cesium3DTileset(); city.prePassesUpdate({camera: travelling});
  assert.equal(city.passes, 1); assert.equal(city.foveatedTimeDelay, 0);
  const side = () => Object.assign(new C.Cesium3DTile(city), {priorityDeferred: true});
  let asked = 0;
  for (let i = 0; i < 12; i++) if (side().requestContent()) {asked++; city.statistics.numberOfPendingRequests++;}
  assert.equal(asked, SIDE_REQUESTS);
  assert.ok(new C.Cesium3DTile(city).requestContent());
  city.prePassesUpdate({camera: resting});
  assert.ok(side().requestContent(), 'a view at rest asks for all of them, as before');
});

test('only an answer that was lost is worth another try', () => {
  const C = {RequestErrorEvent};
  for (const status of [undefined, 500, 502, 503, 504, 408, 425, 429]) assert.equal(answerWasLost(C, new RequestErrorEvent(status)), true, String(status));
  for (const status of [400, 403, 404, 410]) assert.equal(answerWasLost(C, new RequestErrorEvent(status)), false, String(status));
  assert.equal(answerWasLost(C, new Error('Invalid b3dm')), false);
});

function losing() {
  const C = cesium(), time = {now: 1000}, handle = tendCityRequests(C, {clock: () => time.now, random: () => .5});
  const city = new C.Cesium3DTileset();
  let said = 0; city.aerodtRecovered = () => said++;
  const ask = async tile => {let failed = false; try {await tile.requestContent();} catch {failed = true;} return failed;};
  const at = now => {time.now = now; city.prePassesUpdate({camera: resting});};
  return {C, city, handle, ask, at, time, said: () => said};
}

test('a lost tile is asked for again after 2, 10 and 60 seconds, and then no more', async () => {
  const {C, city, handle, ask, at, time} = losing(), lost = () => new RequestErrorEvent(503);
  const tile = new C.Cesium3DTile(city, [lost(), lost(), lost(), lost()]);
  assert.equal(await ask(tile), true, 'the engine still hears of every failure');
  for (const pause of RETRY_AFTER_MS) {
    const since = time.now;
    at(since + pause - 1); assert.equal(tile._contentState, FAILED);
    at(since + pause); assert.equal(tile._contentState, 0);
    assert.equal(await ask(tile), true);
  }
  at(time.now + 1e6);
  assert.equal(tile._contentState, FAILED); assert.equal(tile.asked, 4);
  assert.equal(handle.stats(city).givenUp, 1);
});

test('a tile that does not exist is not asked for again, nor one that was destroyed', async () => {
  const {C, city, handle, ask, at} = losing();
  const missing = new C.Cesium3DTile(city, [new RequestErrorEvent(404)]), broken = new C.Cesium3DTile(city, [new Error('Invalid b3dm')]);
  const gone = new C.Cesium3DTile(city, [new RequestErrorEvent()]);
  for (const tile of [missing, broken, gone]) await ask(tile);
  assert.equal(handle.stats(city).waiting, 1);
  gone.destroyed = true; at(1e6);
  assert.deepEqual([missing._contentState, broken._contentState, gone._contentState, handle.stats(city).waiting], [FAILED, FAILED, FAILED, 0]);
});

test('a relay that comes back is asked a few tiles at a time, and the visitor is told once all are there', async () => {
  const {C, city, handle, ask, at, time, said} = losing();
  const tiles = Array.from({length: 10}, () => new C.Cesium3DTile(city, [new RequestErrorEvent(503)]));
  for (const tile of tiles) await ask(tile);
  const ready = () => tiles.filter(tile => tile._contentState === 0).length;
  at(time.now + RETRY_AFTER_MS[0]); assert.equal(ready(), RETRIES_AT_ONCE);
  at(time.now + RETRY_PAUSE_MS - 1); assert.equal(ready(), RETRIES_AT_ONCE);
  at(time.now + 1); assert.equal(ready(), 2 * RETRIES_AT_ONCE);
  at(time.now + RETRY_PAUSE_MS); assert.equal(ready(), 10);
  for (const [i, tile] of tiles.entries()) {assert.equal(said(), 0, `after ${i}`); tile.answers.unshift(...i === 3 ? ['put off'] : []); await ask(tile);}
  assert.equal(said(), 0, 'one of them was only put off by the scheduler');
  await ask(tiles[3]);
  assert.equal(said(), 1); assert.equal(handle.stats(city).recovered, 10);
});

test('a lost tile the view has left is only made ready, and does not hold up the good news', async () => {
  const {C, city, handle, ask, time, said} = losing(), lost = () => new RequestErrorEvent(503);
  const [here, behind, later] = [1, 2, 3].map(() => Object.assign(new C.Cesium3DTile(city, [lost()]), {_touchedFrame: 100}));
  for (const tile of [here, behind, later]) await ask(tile);
  behind._touchedFrame = 40; time.now += 1e4;
  city.prePassesUpdate({camera: resting, frameNumber: 101});
  assert.deepEqual([here._contentState, behind._contentState, later._contentState], [0, 0, 0]);
  assert.equal(handle.stats(city).retried, 2);
  // The camera moves on before `later` is asked for; `here` comes.
  here._touchedFrame = 130; await ask(here);
  assert.equal(said(), 1);
  // Seen again after all, `behind` has all its tries: its failure is a first one.
  behind.answers = [lost()]; behind._touchedFrame = 200; await ask(behind);
  time.now += RETRY_AFTER_MS[0]; city.prePassesUpdate({camera: resting, frameNumber: 201});
  assert.equal(behind._contentState, 0);
});

test('a frame of another eye in between does not make a lost tile an unseen one', async () => {
  const {C, city, handle, ask, time, said} = losing(), lost = () => new RequestErrorEvent(503);
  const tile = Object.assign(new C.Cesium3DTile(city, [lost(), lost()]), {_touchedFrame: 100});
  await ask(tile);
  // Frame 101 is the cockpit's external camera, which looks elsewhere (shared_view_camera.js). 102 is the map again.
  time.now += RETRY_AFTER_MS[0]; city.prePassesUpdate({camera: resting, frameNumber: 102});
  assert.equal(tile._contentState, 0); assert.equal(handle.stats(city).retried, 1);
  tile._touchedFrame = 102; await ask(tile);
  time.now += RETRY_AFTER_MS[0]; city.prePassesUpdate({camera: resting, frameNumber: 104});
  assert.equal(tile._contentState, FAILED, 'its second pause is the longer one');
  time.now += RETRY_AFTER_MS[1]; tile._touchedFrame = 104; city.prePassesUpdate({camera: resting, frameNumber: 106});
  await ask(tile);
  assert.equal(said(), 1, 'and the visitor is told that it came');
});

test('other tilesets and other engines keep their own way', async () => {
  assert.equal(tendCityRequests(cesium('1.144.0')), null);
  const {C, handle, ask, at, time} = losing(), osm = new C.Cesium3DTileset({aerodtPhotoRequests: undefined});
  const tile = new C.Cesium3DTile(osm, [new RequestErrorEvent(503)]);
  await ask(tile); time.now += 1e6; osm.prePassesUpdate({camera: travelling});
  assert.equal(tile._contentState, FAILED); assert.equal(osm.foveatedTimeDelay, SIDE_WAIT_S);
  assert.equal(tendCityRequests(C), handle);
  handle.release(); assert.equal(C.Cesium3DTileset.prototype.aerodtCityRequests, undefined);
});

test('the city and the map are wired to it', () => {
  const read = name => readFileSync(new URL(`../../../visualization/web/${name}`, import.meta.url), 'utf8');
  assert.match(read('building_streaming.js'), /installFarBuildingRing\(C\);takeDocumentTurns\(C\);tendCityRequests\(C\);unloadInTurns\(C\);/);
  assert.match(read('globe.js'), /tiles\.aerodtRecovered=\(\)=>\{[^\n]*onBuildings\('ready','vworld_3d'\)/);
});

test('while a place is got ready the first requests of its city go before the photographs of the ground', async () => {
  const C = cesium(), handle = tendCityRequests(C), city = new C.Cesium3DTileset(), tile = () => Object.assign(new C.Cesium3DTile(city), {_priority: 30200});
  const usual = tile();await usual.requestContent();assert.equal(usual._priority, 30200);
  city.aerodtFirst = 4;city.statistics.numberOfPendingRequests = 3;
  const first = tile();await first.requestContent();assert.equal(first._priority, -1);
  city.statistics.numberOfPendingRequests = 4;
  const next = tile();await next.requestContent();assert.equal(next._priority, 30200, 'the others take their turn');
  handle.release();
});
