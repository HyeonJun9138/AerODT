// node shoot.mjs <job.json> : takes the photographs of the job with shoot.html in a browser that uses the graphics card.
// job: {shots: [{mesh, out, ...}]} (see shoot.html); every out becomes a file of half floats.
import {createRequire} from 'node:module';
import {readFile, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'C:/AerODT/data/workspace/environment/visual_assets/node_modules/playwright');
const {shots} = JSON.parse(await readFile(process.argv[2], 'utf8')), here = dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch({channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--force_high_performance_gpu', '--allow-file-access-from-files']});
try {
  const page = await browser.newPage(); page.on('pageerror', e => console.log('page error', String(e).slice(0, 1500))); page.setDefaultTimeout(300000);
  await page.goto(pathToFileURL(join(here, 'shoot.html')).href); await page.waitForFunction(() => globalThis.ready, null, {timeout: 60000});
  for (const s of shots) {
    const {parts, ms} = await page.evaluate(q => shoot(q), {...s, mesh: pathToFileURL(s.mesh).href});
    await writeFile(s.out, Buffer.concat(parts.map(p => Buffer.from(p, 'base64')))); console.log('SHOT', s.out.replaceAll('\\', '/').split('/').at(-1), s.triangles, 'triangles', ms, 'ms');
  }
} finally { await browser.close(); }
