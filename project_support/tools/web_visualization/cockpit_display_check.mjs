// Shoots the cockpit's PFD, NAV and VISION screens on their own (cockpit_display_check.html) for
// each made-up scene, so the display design can be looked at without a flight. The page is served
// from this repository on 127.0.0.1 for the length of the run and nothing else.
//   node cockpit_display_check.mjs <output folder> [scene ...] [--units=si]
import {createServer} from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {extname, join, normalize, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const root = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const require = createRequire(import.meta.url);
const {chromium} = require(join(root, 'project_support/environment/visual_assets/node_modules/playwright'));
const args = process.argv.slice(2);
const out = resolve(args.find(a => !a.startsWith('--') && !['cruise', 'hover', 'climb', 'nodata'].includes(a)) ?? '.');
const scenes = args.filter(a => ['cruise', 'hover', 'climb', 'nodata'].includes(a));
const units = args.find(a => a.startsWith('--units='))?.slice(8) ?? '';
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png'};

const server = createServer(async (request, response) => {
  try {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)).replace(/^[/\\]+/, '');
    const file = join(root, path);
    if (!file.startsWith(root)) throw new Error('outside');
    const body = await readFile(file);
    response.writeHead(200, {'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store'});
    response.end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}/project_support/tools/web_visualization/cockpit_display_check.html`;
await mkdir(out, {recursive: true});
const browser = await chromium.launch({channel: 'msedge', headless: true});
const errors = [];
try {
  for (const scene of scenes.length ? scenes : ['cruise']) {
    const page = await browser.newPage({viewport: {width: 1940, height: 600}, deviceScaleFactor: 2});
    page.on('pageerror', e => errors.push(`${scene}: ${String(e).slice(0, 300)}`));
    // A missing file is named, and the browser's own request for a favicon is not one of ours.
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${scene}: ${m.text().slice(0, 300)}`); });
    page.on('response', r => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`${scene}: ${r.status()} ${r.url()}`); });
    await page.goto(`${base}?scene=${scene}${units ? `&units=${units}` : ''}`);
    await page.waitForSelector('html[data-ready=true]', {timeout: 20000});
    await page.waitForTimeout(400);
    for (const id of ['pfd', 'nav', 'system']) {
      await page.locator(`.cockpit-screen[data-screen=${id}]`).screenshot({path: join(out, `${scene}_${id}.png`)});
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(errors.length ? `errors: ${errors.join('\n')}` : 'no page errors');
