import test from 'node:test';
import assert from 'node:assert/strict';
import {ApronAhead} from '../../../visualization/web/apron_ahead.js';
import {apronKey, heldApron} from '../../../visualization/web/vertiport_paint.js';

let designs = 0;
// A design nobody painted before: the kept paintings are shared by the whole module.
const design = (half = 40 + ++designs) => ({schema_version: 2, pattern: 'row', frame: {latitude: 37.5, longitude: 127, altitude_m: null, heading_deg: 0},
  dimensions: {vehicle_d_m: 12, fato_radius_m: 9, gate_radius_m: 7.2, taxiway_width_m: 8.4, charger_size_m: 2.4, charger_height_m: 2.6},
  platform: {corners_m: [[-half, -30], [half, -30], [half, 30], [-half, 30]], height_m: 1, size_m: [2 * half, 60]},
  name_area: {center_m: [0, 26], along: 'x', length_m: 70, height_m: 4.8, strip_m: 7.8},
  fatos: [], gates: [], chargers: [], edges: [], boarding_points: []});
class Painter {
  constructor() {this.asked = []; this.stopped = false;}
  postMessage(message) {this.asked.push(message);}
  terminate() {this.stopped = true;}
  // What apron_worker.js sends back.
  paints() {
    const bitmap = {width: 512, height: 256, closed: 0, close() {this.closed++;}};
    this.onmessage({data: {painted: {pixelsPerMetre: 6}, bitmap}});
    return bitmap;
  }
}
function studio(extra = {}) {
  const workers = [], drawn = [], heard = {count: 0};
  const createCanvas = (width, height) => ({width, height, getContext: () => ({drawImage: (...what) => drawn.push(what)})});
  const ahead = new ApronAhead({createCanvas, arrived: () => heard.count++, able: true, create: () => {const one = new Painter(); workers.push(one); return one;}, ...extra});
  return {ahead, workers, drawn, heard};
}

test('a deck is painted by the worker and stands ready for whoever asks for that design', () => {
  const {ahead, workers, drawn, heard} = studio(), layout = design(), options = {maxPixelsPerMetre: 6};
  assert.equal(ahead.ready(layout, '허브', options), false);
  assert.equal(ahead.ready(layout, '허브', options), false, 'asked again every frame until it is there');
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].asked, [{picture: true, layout, name: '허브', options}], 'and painted once');
  const bitmap = workers[0].paints();
  assert.equal(heard.count, 1); assert.equal(bitmap.closed, 1, 'the bitmap is let go');
  assert.equal(drawn[0][0], bitmap);
  assert.equal(ahead.ready(layout, '허브', options), true);
  const held = heldApron(apronKey(layout, '허브', options));
  assert.deepEqual([held.canvas.width, held.canvas.height, held.pixelsPerMetre], [512, 256, 6]);
  assert.equal(ahead.ready(layout, '다른 이름', options), false, 'the name is painted on the deck');
  ahead.destroy();
});

test('one painting at a time, and of those waiting the one asked for last', () => {
  const {ahead, workers} = studio(), [near, passed, next] = [design(), design(), design()];
  ahead.ready(near); ahead.ready(passed); ahead.ready(next);
  assert.equal(workers[0].asked.length, 1);
  workers[0].paints();
  assert.deepEqual(workers[0].asked.map(job => job.layout), [near, next]);
  assert.equal(ahead.ready(passed, '', {}, false), false, 'only looked at, not asked for');
  workers[0].paints();
  assert.equal(workers[0].asked.length, 2);
  assert.equal(ahead.ready(next), true);
  ahead.destroy();
  assert.equal(workers[0].stopped, true);
});

test('where no worker can paint, or one fails, nobody waits for a picture', () => {
  assert.equal(studio({able: false}).ahead.ready(design()), true);
  assert.equal(studio().ahead.ready(null), true);
  const refused = studio({create: () => {throw new Error('blocked');}});
  assert.equal(refused.ahead.ready(design()), true);
  assert.equal(refused.heard.count, 1);
  const {ahead, workers, heard} = studio(), layout = design();
  assert.equal(ahead.ready(layout), false);
  workers[0].onmessage({data: {error: 'out of memory'}});
  assert.equal(ahead.ready(layout), true, 'it is painted on the spot instead');
  assert.equal(heard.count, 1); assert.equal(workers[0].stopped, true);
  const broken = studio();
  broken.ahead.ready(design());
  broken.workers[0].onerror({preventDefault() {}});
  assert.equal(broken.ahead.able, false);
});

test('a worker that does not answer is not waited for without end: the decks come up, and it goes on when it does', () => {
  const {ahead, workers, heard} = studio(), [near, next, last] = [design(), design(), design()];
  let frames = 0;
  while (!ahead.ready(near) && frames < 2000) {ahead.ready(next, '', {}, false); frames++;}
  assert.ok(frames >= 60 && frames <= 300, `${frames} frames`);
  assert.equal(ahead.ready(next), true, 'painted by whoever needs it');
  assert.equal(workers.length, 1, 'no second one is tried'); assert.equal(workers[0].stopped, false);
  // Only the line was slow: its picture is kept, and the next deck is painted ahead again.
  workers[0].paints(); assert.equal(heard.count, 1); assert.equal(ahead.ready(near), true);
  assert.equal(ahead.ready(last), false); workers[0].paints(); assert.equal(ahead.ready(last), true);
  assert.equal(workers.length, 1); ahead.destroy();
  // One that is only busy is waited for: every picture has the whole time of its own.
  const busy = studio(), decks = [design(), design(), design()];
  for (const deck of decks) {for (let k = 0; k < 100; k++) assert.equal(busy.ahead.ready(deck), false); busy.workers[0].paints();}
  assert.ok(decks.every(deck => busy.ahead.ready(deck)));
  assert.equal(busy.workers[0].stopped, false); busy.ahead.destroy();
});

test('a picture that comes after the layer has gone is let go', () => {
  const {ahead, workers, heard} = studio(), worker = (ahead.ready(design()), workers[0]);
  ahead.destroy();
  assert.equal(worker.paints().closed, 1);
  assert.equal(heard.count, 0);
});
