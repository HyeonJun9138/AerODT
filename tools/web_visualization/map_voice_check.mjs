// Is one aircraft heard the same on both screens? Renders, offline in headless Edge, one type at one rotor speed as the
// flight room plays it and as the operations map plays it (selected, and as a neighbour), and prints the note, the level
// and the balance of bands of each.
//   node map_voice_check.mjs [type ...]      PLAYWRIGHT names the package where it is not under data/workspace/environment
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join, normalize, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? join(root, 'data/workspace/environment/visual_assets/node_modules/playwright'));
const PAGE = `<!doctype html><script type="module">
import {acousticProfile, soundFrame, soundMemory} from '/visualization/web/drone_sound_model.js';
import {DroneSoundEngine} from '/visualization/web/drone_sound_engine.js';
import {SelectedEntityAudio} from '/visualization/web/selected_entity_audio.js';
import {aircraftVoice} from '/visualization/web/aircraft_voice.js';
const RATE = 24000, SECONDS = 5;
async function render(update) {
  const context = new OfflineAudioContext(2, RATE * SECONDS, RATE), resume = context.resume.bind(context), suspend = context.suspend.bind(context);
  context.resume = context.suspend = context.close = async () => {};
  const step = await update(context);
  for (let t = 0; t < SECONDS - .1; t += .05) void suspend(t).then(() => {step(t); return resume();});
  return measure(await context.startRendering());
}
function measure(buffer) {
  const from = RATE * 3, n = 32768, x = buffer.getChannelData(0).subarray(from, from + n);
  let sum = 0;
  for (const v of x) sum += v * v;
  // One bin of the spectrum at a time: the bands are few and the note is looked for near where it should be.
  const power = f => {let re = 0, im = 0; const w = 2 * Math.PI * f / RATE; for (let i = 0; i < n; i++) {const h = x[i] * (.5 - .5 * Math.cos(2 * Math.PI * i / n)); re += h * Math.cos(w * i); im += h * Math.sin(w * i);} return re * re + im * im;};
  let note = 0, best = 0;
  for (let f = 40; f <= 140; f += .73) {const p = power(f); if (p > best) {best = p; note = f;}}
  const band = (low, high) => {let total = 0; for (let f = low; f < high; f += 7.3) total += power(f); return total;};
  const bands = [[40, 150], [150, 400], [400, 1000], [1000, 3000], [3000, 9000]].map(([a, b]) => band(a, b)), all = bands.reduce((a, b) => a + b, 0);
  return {note_hz: +note.toFixed(1), level_db: +(10 * Math.log10(sum / n)).toFixed(1), bands_db: bands.map(b => +(10 * Math.log10(b / all)).toFixed(1))};
}
globalThis.compare = async (id, {rpm, tilt, speed, distance, inside = null}) => {
  const voice = aircraftVoice(id), radps = rpm * Math.PI / 30;
  const room = await render(context => {
    const profile = acousticProfile(voice.model, 'multirotor'), engine = new DroneSoundEngine(context, {createPlace: null, surroundings: false}), memory = soundMemory(profile);
    engine.setAircraft(profile);
    const state = {rotors_rpm: profile.rotors.map(() => rpm), front_tilt_deg: 90 - tilt, north_m: 0, east_m: 0, altitude_m: 30, north_mps: speed, east_mps: 0, climb_mps: 0,
      airspeed_mps: speed, grounded: false, flight_regime: tilt ? 'transition' : 'hover'};
    return t => engine.update(soundFrame({profile, model: voice.model, state, view: inside ? 'pilot' : 'chase', site: null, memory, seconds: t,
      chaseEye: {north_m: -distance, east_m: 0, up_m: 30, facing_deg: 0, onboard: false}}), {enabled: true, master: .8, aircraft: 1, ambient: 0}, context.currentTime);
  });
  const entity = {entity_id: 'a', kind: 'uam', visual_asset_id: id, rotor_radps: radps, tilt_deg: tilt, speed_mps: speed, flight_phase: 'climb'};
  const map = sample => render(async context => {
    const audio = new SelectedEntityAudio({createContext: () => context});
    audio.setMix('traffic', 1);
    await audio.enable();
    return () => audio.update(sample);
  });
  return {id, room, map: await map({entity, distance, cockpit: Boolean(inside), place: null}), neighbour: await map({nearby: [{entity, distance, pan: 0}]})};
};
document.documentElement.dataset.ready = 'true';
</script>`;
const server = createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)).replace(/^[/\\]+/, '').replaceAll('\\', '/');
  if (!path || path === '.') return response.writeHead(200, {'content-type': 'text/html'}).end(PAGE);
  try {
    const file = join(root, path);
    if (!file.startsWith(root) || !path.endsWith('.js')) throw new Error('outside');
    response.writeHead(200, {'content-type': 'text/javascript'}).end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({channel: 'msedge', headless: true});
try {
  const page = await browser.newPage();
  page.on('pageerror', error => console.log('ERROR', String(error).slice(0, 300)));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('html[data-ready=true]', {state: 'attached', timeout: 20000});
  const hover = {kp2a: 958, joby_s4: 1138, amvlab_evtol: 1055, projectairsim_airtaxi: 1265, volocity: 872};
  for (const id of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(hover))
    for (const [name, flight] of Object.entries({hover: {rpm: hover[id] ?? 1265, tilt: 0, speed: 0, distance: 25}, far: {rpm: hover[id] ?? 1265, tilt: 0, speed: 0, distance: 150},
      seat: {rpm: hover[id] ?? 1265, tilt: 0, speed: 0, distance: 3, inside: 'cockpit'}})) {
      const {room, map, neighbour} = await page.evaluate(([a, b]) => globalThis.compare(a, b), [id, flight]);
      for (const [where, one] of Object.entries({room, map, ...(flight.inside ? {} : {neighbour})})) console.log(id.padEnd(22), name.padEnd(6), where.padEnd(10), JSON.stringify(one));
    }
} finally { await browser.close(); server.close(); }
