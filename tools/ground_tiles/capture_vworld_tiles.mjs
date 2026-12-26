// node capture_vworld_tiles.mjs <local dashboard URL> <out folder> [place id]
// The V-World photo-building tiles the drone simulator loads round a place, saved as served (out/b3dm), for
// building_fit.py: enters a local development server by its developer entry (this computer's server only), chooses
// the place, takes off, climbs, and looks round. Only the tiles the map itself asks for are saved.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';

const [base, directory, mode] = process.argv.slice(2);
const without = mode === 'without';
const {chromium} = createRequire(new URL('../../data/workspace/environment/visual_assets/package.json', import.meta.url))('playwright');
const out = resolve(directory);
await mkdir(out, {recursive: true});
const browser = await chromium.launch({channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']});
const context = await browser.newContext({viewport: {width: 1600, height: 900}, serviceWorkers: 'block'});
await context.addInitScript(() => localStorage.setItem('aerodt.theme.v1', 'light'));
if (without) await context.route('**/ground_tiles/index.json', route => route.fulfill({status: 404, body: ''}));
const page = await context.newPage();
page.setDefaultTimeout(240000);
const errors = [], requests = {tiles: 0, failed: 0};
page.on('pageerror', error => errors.push(String(error.stack ?? error).slice(0, 300)));
page.on('response', r => {
  if (r.url().includes('/ground_tiles/')) { requests.tiles++; if (r.status() >= 400) requests.failed++; }
});
const saved = new Map();
await mkdir(join(out, 'b3dm'), {recursive: true});
page.on('response', async r => {
  const u = r.url();
  if (!u.includes('.b3dm') || r.status() !== 200) return;
  try {
    const body = await r.body();
    const name = u.split('/3d/')[1].replace(/[\/?&=]/g, '_');
    if (!saved.has(name)) { saved.set(name, body.length); await writeFile(join(out, 'b3dm', name), body); }
  } catch {}
});
let state = null;
const sockets = new Set();
function observe(method, {requestId, url, response}) {
  if (method === 'Network.webSocketCreated' && new URL(url).pathname.endsWith('/api/v1/drone/flight')) sockets.add(requestId);
  if (method !== 'Network.webSocketFrameReceived' || !sockets.has(requestId) || response?.opcode !== 1) return;
  const packet = JSON.parse(response.payloadData);
  if (packet.state) state = packet.state;
}
const cdp = await context.newCDPSession(page);
const events = ['Network.webSocketCreated', 'Network.webSocketFrameReceived'];
for (const method of events) cdp.on(method, params => observe(method, params));
await cdp.send('Network.enable');
cdp.on('Target.attachedToTarget', async ({sessionId, targetInfo}) => {
  const send = (id, method) => cdp.send('Target.sendMessageToTarget', {sessionId, message: JSON.stringify({id, method})});
  try { if (targetInfo.type === 'worker') await send(1, 'Network.enable'); await send(2, 'Runtime.runIfWaitingForDebugger'); } catch {}
});
cdp.on('Target.receivedMessageFromTarget', ({message}) => {
  const event = JSON.parse(message);
  if (events.includes(event.method)) observe(event.method, event.params);
});
await cdp.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: true, flatten: false});
const pause = seconds => new Promise(done => setTimeout(done, seconds * 1000));
async function until(predicate, what, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (!predicate() && Date.now() < deadline) await pause(.1);
  assert(predicate(), what);
}
const log = (...words) => console.log(new Date().toISOString().slice(11, 19), ...words);

await page.goto(new URL('/', base).href, {waitUntil: 'domcontentloaded'});
if (new URL(page.url()).pathname.startsWith('/account/login')) {
  const measure = page.locator('#measure');
  if (await measure.count() && await measure.isChecked()) await measure.uncheck();
  await Promise.all([page.waitForURL(url => !url.pathname.startsWith('/account/')), page.locator('button.developer').click()]);
}
await page.goto(new URL('/#/drone/flight_sim/fly', base).href, {waitUntil: 'domcontentloaded'});
const start = page.getByRole('button', {name: '비행 시작', exact: true});
await start.waitFor({state: 'visible'});
await page.locator('.drs-place').first().click();
await page.locator(`.drs-place-option[data-place="${process.argv[4] ?? 'gwanghwamun_square'}"]`).click();
await pause(4);
await start.waitFor({state: 'visible'});
log('place chosen');
await pause(12);
await start.click();
await until(() => state && state.grounded, 'on the pad');
await page.evaluate(() => document.activeElement?.blur?.());
await pause(4);
await page.keyboard.press('Space');
await until(() => state.phase === 'flying', 'takeoff');
await page.keyboard.down('KeyW');
await until(() => state.altitude_m > 45, 'climb', 90000);
await page.keyboard.up('KeyW');
await pause(10);
log('hover', state.altitude_m.toFixed(1), 'm');
// Look round from the hover, then go low over the square and the gate.
await page.keyboard.press('Digit2');
for (const turn of [0, 1, 2, 3]) {
  await page.keyboard.down('KeyD'); await pause(2.2); await page.keyboard.up('KeyD'); await pause(6);
}
await page.keyboard.down('KeyS');
await until(() => state.altitude_m < 15, 'down to 15 m', 60000);
await page.keyboard.up('KeyS');
for (const [key, seconds] of [['ArrowUp', 25], ['ArrowDown', 50], ['ArrowUp', 25], ['ArrowLeft', 12], ['ArrowRight', 24]]) {
  await page.keyboard.down(key); await pause(seconds); await page.keyboard.up(key); await pause(4);
  log(key, state.north_m.toFixed(0), state.east_m.toFixed(0), 'tiles', saved.size);
}
await writeFile(join(out, 'saved.json'), JSON.stringify([...saved], null, 1));
log('saved b3dm', saved.size, errors.length ? errors.join(' | ') : 'no page errors');
await browser.close();
