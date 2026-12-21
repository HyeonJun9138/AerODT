// 실사화 in the reality view (photoreal_layer.js): the operator's reconstruction is taken as a picture in the shape of
// the place it fills, sent to the server's photoreal student by a worker of its own (photoreal_worker.js), and the
// photograph that comes back is laid over the map's own picture. Two pictures are in hand at a time; a photograph
// older than the one shown is dropped; a refusal for being busy sends the next picture; anything else stops the layer
// and says why.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const repo = new URL('../../../../', import.meta.url);
const folder = 'user_application/web/domains/drone/reality_view/';
const read = name => readFileSync(new URL(folder + name, repo), 'utf8').replaceAll('\r\n', '\n');

const encoded = [];
globalThis.OffscreenCanvas = class {
  constructor(width, height) {this.width = width; this.height = height;}
  getContext() {return {drawImage: (...args) => encoded.push(args)};}
  async convertToBlob() {return new Blob(['jpeg'], {type: 'image/jpeg'});}
};
globalThis.createImageBitmap = async () => ({width: 528, height: 864, closed: false, close() {this.closed = true;}});
const {PhotorealLayer, photorealStudent, pictureSize, groundWarp} = await import(new URL(folder + 'photoreal_layer.js', repo).href);

const student = {size: [896, 512], widths: [256, 1280], sides: [256, 1280]};
// A tall pane (the reality view beside the flight picture), and the cameras' framebuffer the picture is drawn in.
function paneWith(aspect = 522 / 848) {
  const placed = [], drawn = [], asked = [];
  const doc = {createElement: () => ({hidden: false, setAttribute() {}, remove() {this.removed = true;},
    getContext: () => ({drawImage: (...args) => drawn.push(args)})})};
  const take = async (...size) => {asked.push(size); await new Promise(resolve => setTimeout(resolve, 2)); return {width: size[0], height: size[1], close() {}};};
  return {options: {doc, take, aspect: () => aspect, place: canvas => placed.push(canvas), student, most: [896, 1344]}, placed, drawn, asked};
}
const answer = (status, ms = 20) => ({status, ok: status === 200, headers: {get: () => String(ms)},
  blob: async () => new Blob(['photo']), arrayBuffer: async () => new ArrayBuffer(0)});
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));

test('the photograph lies where it is placed and comes back again and again', async () => {
  const {options, placed, drawn, asked} = paneWith();
  const rates = [], sent = [];
  let shown = 0;
  const layer = new PhotorealLayer({...options, onRate: (hz, ms) => rates.push([hz, ms]), onShown: () => shown++,
    fetcher: async (url, options) => {sent.push([url, options.method, options.headers['Content-Type']]); await settle(3); return answer(200);}});
  assert.equal(placed[0], layer.canvas, 'placed by the view that shows it');
  assert.equal(layer.canvas.hidden, true);
  layer.set(true);
  await settle(120);
  assert.equal(rates.length, 0, 'no rate before half a second of photographs');
  await settle(600);
  layer.set(false);
  assert.ok(drawn.length >= 3 && rates.length >= 2, `${drawn.length} photographs, ${rates.length} rates`);
  assert.deepEqual(sent[0], ['/api/v1/drone/urban/photoreal', 'POST', 'image/jpeg']);
  assert.equal(rates.at(-1)[1], 20, 'the student\'s own milliseconds');
  assert.deepEqual(asked[0], [528, 864], 'asked for in the pane\'s shape, with the learned picture\'s pixels');
  assert.deepEqual(encoded.at(-1).slice(1), [0, 0, 528, 864]);
  assert.deepEqual([layer.canvas.width, layer.canvas.height], [528, 864]);
  assert.equal(layer.canvas.hidden, true, 'switched back to 3D models, the photograph is put away');
  assert.equal(shown, 1, 'told once, when the first photograph came');
  layer.dispose();
  assert.equal(layer.canvas.removed, true);
});

test('busy is answered with the next picture, an older photograph is dropped, a failure stops and says why', async () => {
  let calls = 0;
  const {options, drawn} = paneWith();
  const errors = [];
  const layer = new PhotorealLayer({...options, onError: message => errors.push(message),
    fetcher: async () => {
      calls++;
      if (calls === 1) {await settle(30); return answer(200);}   // the first comes back after the second
      if (calls === 2) {await settle(2); return answer(200);}
      if (calls === 3) return answer(429);
      return answer(503);
    }});
  layer.set(true);
  await settle(120);
  assert.equal(drawn.length, 1, 'the first photograph, older than the second, is not laid over it');
  assert.deepEqual(errors, ['HTTP 503']);
  assert.equal(layer.on, false);
  assert.equal(layer.canvas.hidden, true);
});

test('a picture that cannot be taken stops the layer, unless the look was changed meanwhile', async () => {
  const errors = [];
  const {options} = paneWith();
  const layer = new PhotorealLayer({...options, take: async () => {await settle(5); throw Error('Flight closed');},
    onError: message => errors.push(message), fetcher: async () => answer(200)});
  layer.set(true);
  await settle(30);
  assert.deepEqual(errors, ['Flight closed']);
  const quiet = new PhotorealLayer({...options, take: async () => {await settle(20); throw Error('Another picture was asked for');},
    onError: message => errors.push(message), fetcher: async () => answer(200)});
  quiet.set(true);
  quiet.set(false);
  await settle(50);
  assert.deepEqual(errors, ['Flight closed'], 'a wait given up after the look was switched off says nothing');
});

test('the pictures go to a worker of their own, and a worker that cannot run leaves them to the page', async () => {
  const workers = [];
  class FakeWorker {
    constructor(url, options) {this.url = String(url); this.options = options; this.handed = []; workers.push(this);}
    postMessage(data, transfer) {
      this.handed.push([data, transfer]);
      setTimeout(() => this.onmessage?.({data: {sequence: data.sequence, painted: {width: 528, height: 864, close() {}}, ms: 7}}), 3);
    }
    terminate() {this.terminated = true;}
  }
  globalThis.Worker = FakeWorker;
  try {
    const {options, drawn} = paneWith();
    const rates = [];
    const layer = new PhotorealLayer({...options, onRate: (hz, ms) => rates.push(ms)});
    assert.match(workers[0].url, /photoreal_worker\.js$/);
    assert.equal(workers[0].options.type, 'module');
    layer.set(true);
    await settle(700);
    layer.set(false);
    assert.ok(drawn.length >= 3 && rates.at(-1) === 7, `${drawn.length} photographs, ${rates.at(-1)} ms`);
    assert.deepEqual([workers[0].handed[0][0].width, workers[0].handed[0][0].height], [528, 864]);
    assert.equal(workers[0].handed[0][1].length, 1, 'the picture is handed over, not copied');
    layer.dispose();
    assert.equal(workers[0].terminated, true);
    globalThis.Worker = class extends FakeWorker {
      postMessage() {setTimeout(() => this.onerror({message: 'Failed to load', preventDefault() {}}), 2);}
    };
    const errors = [];
    const broken = new PhotorealLayer({...paneWith().options, onError: message => errors.push(message)});
    broken.set(true);
    await settle(40);
    assert.deepEqual(errors, ['Failed to load']);
    assert.equal(broken.worker, null, 'the next pictures are sent from the page itself');
    assert.equal(workers[1].terminated, true);
  } finally {
    delete globalThis.Worker;
  }
});

test('the worker encodes the picture, sends it and hands the photograph back', async () => {
  const posted = [];
  globalThis.self = {postMessage: (data, transfer) => posted.push([data, transfer])};
  const statuses = [200, 503];
  globalThis.fetch = async () => answer(statuses.shift());
  await import(new URL(folder + 'photoreal_worker.js', repo).href);
  const picture = () => ({width: 320, height: 512, close() {this.closed = true;}});
  const first = picture();
  await self.onmessage({data: {sequence: 4, picture: first, width: 320, height: 512}});
  await self.onmessage({data: {sequence: 5, picture: picture(), width: 320, height: 512}});
  assert.equal(first.closed, true, 'the picture is let go once encoded');
  assert.equal(posted[0][0].sequence, 4);
  assert.equal(posted[0][0].ms, 20);
  assert.deepEqual(posted[0][1], [posted[0][0].painted], 'the photograph is handed back, not copied');
  assert.deepEqual(posted[1][0], {sequence: 5, error: 'HTTP 503'});
  delete globalThis.self;
  delete globalThis.fetch;
});

test('a picture has the shape of its pane and the pixels of the learned picture, in sixteens, within what can be drawn', () => {
  assert.deepEqual(pictureSize(1.75, student), [896, 512], 'the learned shape gives the learned size');
  assert.deepEqual(pictureSize(522 / 848, student, [896, 1344]), [528, 864], 'the reality view beside the flight picture stands upright');
  assert.deepEqual(pictureSize(1, student), [672, 672]);
  assert.deepEqual(pictureSize(1600 / 850, student, [896, 1344]), [896, 496], 'no wider than the framebuffer it is drawn in');
  assert.deepEqual(pictureSize(8, student), [1280, 256], 'within the sides the student takes');
  assert.deepEqual(pictureSize(NaN, student), [896, 512], 'a pane not yet laid out is taken at the learned shape');
  for (const aspect of [.3, .5, .75, 1.2, 1.75, 2.4, 3.5]) {
    const [width, height] = pictureSize(aspect, student);
    assert.ok(width % 16 === 0 && height % 16 === 0 && width * height <= 1280 * 512, `${width} x ${height} at ${aspect}`);
  }
  // A server that has not been restarted paints at the learned height only.
  const older = {size: [896, 512], widths: [256, 1280]};
  assert.deepEqual(pictureSize(522 / 848, older, [896, 1344]), [320, 512]);
  assert.deepEqual(pictureSize(4, older, [896, 1344]), [896, 512]);
});

test('the photograph is offered inside the reality view, when the server has a student', async () => {
  assert.equal(await photorealStudent(async () => answer(404)), null);
  const ready = {ok: true, json: async () => ({ready: true, size: [896, 512]})};
  assert.deepEqual((await photorealStudent(async () => ready)).size, [896, 512]);
  assert.equal(await photorealStudent(async () => ({ok: true, json: async () => ({ready: false})})), null);
  const windows = read('block_comparison.js'), panel = read('street_panel.js'), receiver = read('receiver.js');
  const css = read('street_view.css'), page = read('reality_view.css');
  assert.match(panel, /<button type="button" data-look="model" aria-pressed="true">\$\{t\('3D 모델','3D models'\)\}<\/button>\n\s+<button type="button" data-look="photo" aria-pressed="false">\$\{t\('실사화','Photoreal'\)\}<\/button>/,
    '3D 모델 | 실사화 in the reality view\'s own heading');
  assert.match(panel, /place:canvas=>world\.before\(canvas\),/,
    'under the map\'s own canvas, which over a photograph draws only its marks, and under its names and controls');
  assert.match(css, /\.street-map > \.photoreal-layer \{ position:absolute; inset:0; width:100%; height:100%; display:block; pointer-events:none; \}/,
    'the pointer still reaches the map: drag, zoom and the viewpoints go on working');
  assert.match(receiver, /street\.offerPhotoreal\(\{student:m\.student,most:m\.most,take:operatorPicture\},m\.look\);/);
  // Until the first photograph is in, the button carries the loading bar; when it comes, the map's picture fades
  // away over it (2026-12-12 evening, the map's finish).
  assert.match(panel, /this\.el\('\[data-look=photo\]'\)\?\.toggleAttribute\('data-waiting',this\.look==='photo'&&!\(this\.photoreal&&!this\.photoreal\.canvas\.hidden\)\);/);
  assert.match(panel, /onShown:\(\)=>\{this\.el\('\[data-look=photo\]'\)\?\.removeAttribute\('data-waiting'\);this\.veil\(\);this\.scene\?\.setPictureElsewhere\(true\);\},/);
  assert.match(css, /\.street-heading \[data-look\]\[data-waiting\]::after \{/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\) \{ \.street-heading \[data-look\]\[data-waiting\]::after \{ animation:none; \} \}/);
  assert.match(css, /\.street-veil\.street-veil-leaving \{ opacity:0; transition:opacity var\(--adt-motion-panel,200ms\) var\(--adt-ease,ease\); \}/);
  assert.match(windows, /<div><dt>\$\{t\('실사화','Photoreal'\)\}<\/dt><dd data-photoreal><\/dd><\/div>/, 'its rate on a line of its own');
  assert.doesNotMatch(windows, /PhotorealLayer|data-look|data-source|flightSource/, 'nothing on the flight picture or in the bar chooses a look');
  assert.doesNotMatch(page, /photoreal-layer|flight-viewpoints/);
});

test('between photographs the last one is moved to where the map now looks', async () => {
  // 2026-12-12 evening: the map's viewpoint moves on between photographs (it follows the aircraft, it is dragged);
  // the photograph goes with it instead of standing still until the next one.
  // Straight down from 100 m with a 30 degree field: 53.6 m of ground from top to bottom, north up.
  const top = (east, south) => ({position: [east, 100, south + .01], target: [east, 0, south], fov_deg: 30, aspect: 1});
  groundWarp(top(0, 0), top(0, 0)).forEach((value, i) => assert.ok(Math.abs(value - [1, 0, 0, 1, 0, 0][i]) < 1e-6, 'nothing moved'));
  // The map has moved 2.68 m north: what was in the middle now lies a twentieth of the picture lower.
  const north = groundWarp(top(0, 0), top(0, -2.68));
  assert.ok(Math.abs(north[5] - 2.68 / (200 * Math.tan(15 * Math.PI / 180))) < 1e-4 && Math.abs(north[4]) < 1e-4 && Math.abs(north[0] - 1) < 1e-4);
  // Looked at from behind and above, drawn in by a tenth: the ground grows.
  const behind = distance => ({position: [0, distance * .6, distance * .8], target: [0, 0, 0], fov_deg: 46, aspect: .62});
  const closer = groundWarp(behind(40), behind(36));
  assert.ok(closer[0] > 1.05 && closer[3] > 1.05, 'larger');
  assert.equal(groundWarp(top(0, 0), top(0, -40)), null, 'too far apart: the next photograph is waited for');
  assert.equal(groundWarp(null, top(0, 0)), null);

  // The layer draws the photograph as it came and, over it, moved; again at every present().
  const {options, drawn} = paneWith();
  const moves = [], shownFrom = [];
  const layer = new PhotorealLayer({...options, viewNow: () => top(0, 0),
    warp: shown => {shownFrom.push(shown); return [1, 0, 0, 1, 0, .05];}, fetcher: async () => answer(200)});
  layer.context.setTransform = (...m) => moves.push(m);
  layer.set(true);
  await settle(80);
  const before = drawn.length;
  moves.length = 0;
  layer.present();
  assert.equal(drawn.length - before, 2, 'as it came, then moved');
  assert.deepEqual(moves[1], [1, 0, 0, 1, 0, .05 * 864], 'in the canvas\'s own pixels');
  assert.deepEqual(shownFrom.at(-1), top(0, 0), 'from the viewpoint it was taken from');
  layer.set(false);
  layer.present();
  assert.equal(drawn.length - before, 2, 'nothing once switched back to 3D models');
  layer.dispose();
});

test('a new photograph comes in over the last one, and the last one is let go once it is in', async () => {
  const {options, drawn} = paneWith();
  const alphas = [];
  const layer = new PhotorealLayer({...options, fadeMs: 80, warp: () => [1, 0, 0, 1, 0, 0], fetcher: async () => answer(200)});
  layer.context.setTransform = () => {};
  Object.defineProperty(layer.context, 'globalAlpha', {set: value => alphas.push(value), get: () => 1});
  layer.set(true);
  await settle(80);
  assert.ok(layer.previous, 'the last one is kept while the new one comes in');
  alphas.length = 0;
  const before = drawn.length;
  layer.present(layer.photoAt + 40);
  assert.ok(alphas.some(alpha => Math.abs(alpha - .5) < 1e-9), 'half way in at 40 ms');
  assert.equal(drawn.length - before, 3, 'the last one under it, the last one moved, then the new one');
  layer.present(layer.photoAt + 200);
  assert.equal(layer.previous, null);
  layer.set(false);
  assert.equal(layer.photo, null, 'switched back to 3D models, both are let go');
  layer.dispose();
});

test('no more pictures are taken than the most a second it is given', async () => {
  // 2026-12-12 evening: each picture is the whole reconstruction drawn once more on the page's graphics card; with
  // the photograph moved along between pictures, fifteen a second look as smooth as twenty and the page stutters less.
  const {options, asked} = paneWith();
  const layer = new PhotorealLayer({...options, mostHz: 20, fetcher: async () => answer(200)});
  layer.set(true);
  await settle(320);
  layer.set(false);
  assert.ok(asked.length >= 4 && asked.length <= 8, `${asked.length} pictures in 0.32 s at most 20 a second`);
  layer.dispose();
  assert.match(read('street_panel.js'), /^const PHOTO_HZ=15;$/m);
  assert.match(read('street_panel.js'), /mostHz:PHOTO_HZ,leastHz:PHOTO_LEAST_HZ,/);
});

test('when the map draws slowly fewer pictures are taken, down to the least a second it is given', () => {
  // 2026-12-13: with the photoreal view on, a page already slow stuttered more; the photographs give way to the map.
  const {options} = paneWith();
  const layer = new PhotorealLayer({...options, mostHz: 15, leastHz: 6, fetcher: async () => answer(200)});
  assert.equal(layer.rateNow(), 15, 'before the map has drawn, the most');
  for (let k = 0; k < 40; k++) layer.drawn(1000 + 16 * k);
  assert.equal(layer.rateNow(), 15, 'a map at 60 pictures a second keeps the most');
  for (let k = 0; k < 80; k++) layer.drawn(2000 + 55 * k);
  assert.ok(Math.abs(layer.rateNow() - 6) < .5, `a map at 55 ms a picture takes the least (${layer.rateNow()})`);
  layer.drawn(9000); layer.present(9002);
  assert.ok(Math.abs(layer.rateNow() - 6) < .5, "a pause, and a photograph coming in between the map's pictures, are not counted");
  const steady = new PhotorealLayer({...options, mostHz: 15, fetcher: async () => answer(200)});
  for (let k = 0; k < 80; k++) steady.drawn(2000 + 55 * k);
  assert.equal(steady.rateNow(), 15, 'without a least it is given, the most');
  layer.dispose(); steady.dispose();
  assert.match(read('street_panel.js'), /^const PHOTO_LEAST_HZ=6;$/m);
});

test('the photographs keep to the map\'s own rhythm: the most while it draws at every exposure, the least once it falls behind', () => {
  // 2026-12-13 afternoon: the map draws at every exposure of the cameras, 25 a second (40 ms apart); with 25 and
  // 50 ms a page at ease had only about 8 photographs a second.
  const {options} = paneWith();
  const rhythm = {...options, mostHz: 15, leastHz: 6, mostUntilMs: 45, leastFromMs: 60, fetcher: async () => answer(200)};
  const layer = new PhotorealLayer(rhythm);
  for (let k = 0; k < 80; k++) layer.drawn(1000 + 40 * k);
  assert.equal(layer.rateNow(), 15, 'a map at the cameras\' 25 a second keeps the most');
  for (let k = 0; k < 160; k++) layer.drawn(5000 + 70 * k);
  assert.ok(Math.abs(layer.rateNow() - 6) < .5, `a map at 70 ms a picture takes the least (${layer.rateNow()})`);
  const between = new PhotorealLayer(rhythm);
  for (let k = 0; k < 40; k++) between.drawn(1000 + 52.5 * k);
  assert.ok(Math.abs(between.rateNow() - 10.5) < .01, `half way between, half way (${between.rateNow()})`);
  layer.dispose(); between.dispose();
  assert.match(read('street_panel.js'), /^const PHOTO_MOST_UNTIL_MS=45,PHOTO_LEAST_FROM_MS=60;$/m);
  assert.match(read('street_panel.js'), /mostHz:PHOTO_HZ,leastHz:PHOTO_LEAST_HZ,mostUntilMs:PHOTO_MOST_UNTIL_MS,leastFromMs:PHOTO_LEAST_FROM_MS,/);
});
