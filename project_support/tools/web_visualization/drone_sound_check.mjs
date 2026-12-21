// Renders the drone field's sound scenes offline in headless Edge (drone_sound_check.html) and
// saves each as a WAV with the numbers that drove it, to listen to and to measure
// (drone_sound_measure.py). The page is served from this repository on 127.0.0.1 for the run only.
//   node drone_sound_check.mjs <output folder> [scene ...]
// A recorded flight is a scene too: name=flight.json,models.json[,view[,from[,to[,ambient[,family]]]]] (paths from the
// repository root; the flight is rows of the states the studio was sent, the models the catalogue's).
import {createServer} from 'node:http';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {extname, join, normalize, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const root = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const require = createRequire(import.meta.url);
const {chromium} = require(join(root, 'project_support/environment/visual_assets/node_modules/playwright'));
const [folder = '.', ...wanted] = process.argv.slice(2);
const out = resolve(folder);
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json'};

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
await mkdir(out, {recursive: true});
const browser = await chromium.launch({channel: 'msedge', headless: true});
const errors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(String(error).slice(0, 400)));
  page.on('response', r => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`${r.status()} ${r.url()}`); });
  // SOUND_CHECK_PAGE names another copy of the page (a path from the repository root), to render an earlier engine.
  await page.goto(`http://127.0.0.1:${server.address().port}/${process.env.SOUND_CHECK_PAGE ?? 'project_support/tools/web_visualization/drone_sound_check.html'}`);
  await page.waitForSelector('html[data-ready=true]', {timeout: 20000});
  const names = await page.evaluate(() => globalThis.sceneNames);
  const summary = {};
  for (const [index, item] of wanted.entries()) {
    if (!item.includes('=')) continue;
    const [name, rest] = item.split('='), [flight, models, view = 'chase', from = '0', to = 'Infinity', ambient = '1', family = 'vdt'] = rest.split(',');
    await page.evaluate(([name, options]) => globalThis.addFlight(name, options),
      [name, {flight: '/' + flight, models: '/' + models, view, from: Number(from), to: Number(to), ambient: Number(ambient), family}]);
    names.push(name);
    wanted[index] = name;
  }
  for (const name of wanted.length ? wanted : names) {
    if (!names.includes(name)) { errors.push(`no scene ${name}`); continue; }
    const result = await page.evaluate(scene => globalThis.renderScene(scene), name);
    await writeFile(join(out, `${name}.wav`), Buffer.from(result.wav, 'base64'));
    delete result.wav;
    await writeFile(join(out, `${name}.json`), JSON.stringify(result));
    summary[name] = {seconds: result.seconds, peak: Number(result.peak.toFixed(3)), rotors: result.profile.rotors};
    console.log(name, JSON.stringify(summary[name]));
  }
} finally {
  await browser.close();
  server.close();
}
console.log(errors.length ? `errors: ${errors.join('\n')}` : 'no page errors');
process.exitCode = errors.length ? 1 : 0;
