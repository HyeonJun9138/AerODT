// node proof.mjs <kit folder> <scenes.json> <out folder> : pictures of the kit drawn by a browser, for looking at.
// scenes.json: [{name, width, height, eye, target, fov, time, items: [...]}, ...], sheets of cells or measures (see proof.html)
import {createRequire} from 'node:module';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {join, resolve, dirname, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'C:/AerODT/data/workspace/environment/visual_assets/node_modules/playwright');
const [kit, scenes, out] = process.argv.slice(2).map(p => resolve(p)), here = dirname(fileURLToPath(import.meta.url));
const types = {'.html': 'text/html', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.bin': 'application/octet-stream'};
const browser = await chromium.launch({channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--force_high_performance_gpu']});
const page = await browser.newPage({viewport: {width: 1600, height: 900}});
page.on('pageerror', e => console.log('page error', String(e).slice(0, 1500))); page.on('console', m => { if (m.type() === 'error') console.log(m.text().slice(0, 1500)); });
await page.route('http://kit.test/**', async r => {
  const p = new URL(r.request().url()).pathname, file = p.startsWith('/kit/') ? join(kit, p.slice(5)) : join(here, 'proof.html');
  try { await r.fulfill({body: await readFile(file), contentType: types[extname(file)] ?? 'text/plain'}); } catch { await r.fulfill({status: 404, body: ''}); }
});
await page.goto('http://kit.test/proof.html'); await page.waitForFunction(() => globalThis.ready, null, {timeout: 60000}); await mkdir(out, {recursive: true});
for (const s of JSON.parse(await readFile(scenes, 'utf8'))) {
  if (s.cells) { await writeFile(join(out, s.name + '.jpg'), Buffer.from((await page.evaluate(q => sheet(q), s)).split(',')[1], 'base64')); console.log(s.name); continue; }
  if (s.metres) { console.log(s.name, JSON.stringify(await page.evaluate(q => measure(q, q.metres), s))); continue; }
  const r = await page.evaluate(q => draw(q), s); await page.setViewportSize({width: s.width, height: s.height});
  await page.locator('#c').screenshot({path: join(out, s.name + '.jpg'), type: 'jpeg', quality: 92}); console.log(s.name, JSON.stringify(r));
}
await browser.close();
