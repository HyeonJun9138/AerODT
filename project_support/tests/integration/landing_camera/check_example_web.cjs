'use strict';
// Run from the checkout root: node <this file> <session-1 run directory>.
// The page receives only the fixture PNG bytes and capture IDs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {createRequire} = require('node:module');
const fromProject = createRequire(path.resolve('project_support/environment/visual_assets/package.json'));
const {chromium} = fromProject('playwright');

async function main() {
  const run = path.resolve(process.argv[2]);
  const inputs = path.join(run, 'dataset', 'inputs');
  const frames = fs.readFileSync(path.join(inputs, 'frames.jsonl'), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const images = frames.map(frame => {
    assert.match(frame.rgb.sha256, /^[0-9a-f]{64}$/);
    assert.equal(frame.rgb.path, 'rgb/'+frame.rgb.sha256+'.png');
    const png = fs.readFileSync(path.join(inputs, frame.rgb.path));
    assert.equal(createHash('sha256').update(png).digest('hex'), frame.rgb.sha256);
    return {episode: frame.episode_id, camera: frame.camera_id, id: frame.frame_id,
      src: 'data:image/png;base64,' + png.toString('base64')};
  });
  const browser = await chromium.launch({channel: 'msedge', headless: true});
  try {
    const page = await browser.newPage({offline: true, viewport: {width: 920, height: 335}});
    const requests = [];
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    await page.setContent('<meta charset="utf-8"><style>body{margin:24px;background:#141d25;color:#eef4f6;' +
      'font:16px system-ui}main{display:flex;gap:14px}h1{font-size:22px}figure{margin:0}' +
      'img{width:160px;height:120px;image-rendering:pixelated}figcaption{margin-top:8px}</style>' +
      '<h1>착륙 카메라 계약 예제</h1><main></main>');
    const decoded = await page.evaluate(async images => {
      const decoded = [];
      for (const {episode, camera, id, src} of images) {
        const image = new Image();
        image.src = src;
        await image.decode();
        const figure = document.createElement('figure');
        const name = document.createElement('figcaption');
        name.textContent = episode + ' · ' + camera + ' · ' + id;
        figure.append(image, name);
        document.querySelector('main').append(figure);
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const points = [];
        for (let n = 0; n < rgba.length; n += 4) {
          if (rgba[n] === 245 && rgba[n+1] === 36 && rgba[n+2] === 62 && rgba[n+3] === 255)
            points.push([(n/4) % canvas.width, Math.floor(n/4/canvas.width)]);
        }
        decoded.push({episode, camera, id, size: [canvas.width, canvas.height], points});
      }
      return decoded;
    }, images);
    const expected = { 'e01/left/10': [[17,12]], 'e01/right/20': [[15,12]],
      'e02/left/10': [], 'e02/right/20': [], 'e03/mono/7': [[17,12]] };
    const observations = Object.fromEntries(decoded.map(row => [row.episode+'/'+row.camera+'/'+row.id, row.points]));
    assert.deepEqual(observations, expected);
    assert.equal(decoded.length, 5);
    for (const row of decoded) assert.deepEqual(row.size, [32, 24]);
    assert.equal(requests.length, 0);
    await page.screenshot({path: path.join(run, 'browser_rgb.png')});
    fs.writeFileSync(path.join(run, 'browser_rgb.json'), JSON.stringify({
      browser: 'Edge '+browser.version(), network: 'offline', http_requests: requests.length,
      swatch_rgb: [245,36,62], captures: decoded
    }, null, 2)+'\n');
    console.log('Offline Edge decoded all five RGB frames at the expected pixels.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
