// Library thumbnails for satellites, lit the way the model page (cinema) first shows them: its own
// "orbit" look from stage_looks.js (a small hard sun, the lit Earth below, nothing else out there),
// on the shelf's navy. The camera is fitted to each model's box, whatever its units.
//
//   node satellite_thumbnails.mjs --jobs <jobs.json>
//
// jobs.json: [{"asset_id", "model": <glb path>, "out": <folder>}]. Each folder gets thumbnail.jpg
// and render.json {sha256, triangles, size, errors}; errors lists page errors and an empty frame.
import {createRequire} from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../../..');
const LOOKS = path.join(ROOT, 'user_application/web/library/model_gallery');
const require = createRequire(path.resolve(here, '../../environment/visual_assets/package.json'));
const WIDTH = 480, HEIGHT = 340, BACKGROUND = '#121f32', LOOK = 'orbit';

async function pageRender({width, height, background, look: lookId}) {
  // The box the camera frames: corners weighted by the surface they carry times how compact their
  // triangle is (1 equilateral, near 0 a sliver), the outer 1% each way left out. Wire booms (Cluster's
  // 88 m) are slivers and do not shrink the body to a dot; an array's broad panels stay whole.
  window.surfaceBox = (T, root) => {
    const points = [], a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3();
    root.updateMatrixWorld(true);
    root.traverse(object => {
      const position = object.isMesh && object.geometry.attributes.position;
      if (!position) return;
      const index = object.geometry.index, count = index ? index.count : position.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const [ia, ib, ic] = index ? [index.getX(i), index.getX(i + 1), index.getX(i + 2)] : [i, i + 1, i + 2];
        a.fromBufferAttribute(position, ia).applyMatrix4(object.matrixWorld);
        b.fromBufferAttribute(position, ib).applyMatrix4(object.matrixWorld);
        c.fromBufferAttribute(position, ic).applyMatrix4(object.matrixWorld);
        const area = new T.Vector3().subVectors(b, a).cross(new T.Vector3().subVectors(c, a)).length() / 2;
        const edges = a.distanceToSquared(b) + b.distanceToSquared(c) + c.distanceToSquared(a);
        const weight = edges > 0 ? area * (4 * Math.sqrt(3) * area / edges) : 0;
        if (weight > 0) points.push([a.x, a.y, a.z, weight], [b.x, b.y, b.z, weight], [c.x, c.y, c.z, weight]);
      }
    });
    const whole = new T.Box3().setFromObject(root, true);
    if (!points.length) return whole;
    const total = points.reduce((sum, p) => sum + p[3], 0), lo = [], hi = [];
    for (let axis = 0; axis < 3; axis++) {
      points.sort((p, q) => p[axis] - q[axis]);
      let run = 0, low = points[0][axis], high = points[points.length - 1][axis];
      for (const p of points) { run += p[3]; if (run >= total * .01) { low = p[axis]; break; } }
      run = 0;
      for (let i = points.length - 1; i >= 0; i--) { run += points[i][3]; if (run >= total * .01) { high = points[i][axis]; break; } }
      lo.push(low); hi.push(high);
    }
    return new T.Box3(new T.Vector3(...lo), new T.Vector3(...hi));
  };
  const T = await import('three');
  const {GLTFLoader} = await import('three/addons/loaders/GLTFLoader.js');
  const {DRACOLoader} = await import('three/addons/loaders/DRACOLoader.js');
  const {RoomEnvironment} = await import('three/addons/environments/RoomEnvironment.js');
  const {Sky} = await import('three/addons/objects/Sky.js');
  const {LOOKS, makeEnvironment, direction} = await import('/looks/stage_looks.js');
  const look = LOOKS[lookId];
  const renderer = new T.WebGLRenderer({antialias: true, preserveDrawingBuffer: true});
  renderer.setPixelRatio(2); renderer.setSize(width, height);
  renderer.toneMapping = T.NeutralToneMapping; renderer.outputColorSpace = T.SRGBColorSpace;
  const pmrem = new T.PMREMGenerator(renderer);
  const sun = direction(look.key.azimuth, look.key.elevation);
  const environment = pmrem.fromScene(makeEnvironment({THREE: T, RoomEnvironment, Sky}, look, sun), .02, .1, 120).texture;
  const draco = new DRACOLoader(); draco.setDecoderPath('/vendor/examples/jsm/libs/draco/gltf/');
  const loader = new GLTFLoader(); loader.setDRACOLoader(draco);
  window.renderModel = async url => {
    const model = (await loader.loadAsync(url)).scene;
    model.updateMatrixWorld(true);
    const box = surfaceBox(T, model), centre = box.getCenter(new T.Vector3());
    const scene = new T.Scene();
    scene.background = new T.Color(background);
    scene.environment = environment; scene.environmentIntensity = look.envIntensity;
    const key = new T.DirectionalLight(look.key.color, look.key.intensity);
    key.position.set(...sun); scene.add(key, model);
    // Seen from ahead-left and above. Distance: every box corner inside 88% of the frame.
    const camera = new T.PerspectiveCamera(30, width / height, 1, 2);
    const back = new T.Vector3(-.5, .62, .6).normalize(), right = new T.Vector3().crossVectors(new T.Vector3(0, 1, 0), back).normalize();
    const up = new T.Vector3().crossVectors(back, right);
    const tanV = Math.tan(camera.fov * Math.PI / 360) * .88, tanH = tanV * camera.aspect;
    let distance = 0, depth = 0;
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      const c = new T.Vector3(x, y, z).sub(centre), along = c.dot(back);
      distance = Math.max(distance, along + Math.abs(c.dot(right)) / tanH, along + Math.abs(c.dot(up)) / tanV);
    }
    // Near and far planes take the whole model, wires included, so nothing in front of the camera is cut.
    const sphere = new T.Box3().setFromObject(model, true).getBoundingSphere(new T.Sphere());
    depth = sphere.radius + sphere.center.distanceTo(centre);
    camera.position.copy(centre).addScaledVector(back, distance);
    camera.near = Math.max(distance - depth, distance * 1e-3) * .9; camera.far = (distance + depth) * 1.1;
    camera.updateProjectionMatrix(); camera.lookAt(centre);
    renderer.render(scene, camera);
    // An empty frame (everything clipped or drawn in the background colour) is an error, not a thumbnail.
    const small = document.createElement('canvas'); small.width = small.height = 64;
    const context = small.getContext('2d'); context.drawImage(renderer.domElement, 0, 0, 64, 64);
    const pixels = context.getImageData(0, 0, 64, 64).data;
    const base = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
    let covered = 0;
    for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i] - base[0]) + Math.abs(pixels[i + 1] - base[1]) + Math.abs(pixels[i + 2] - base[2]) > 12) covered++;
    let triangles = 0;
    model.traverse(o => { const g = o.geometry; if (g?.attributes?.position) triangles += (g.index ? g.index.count : g.attributes.position.count) / 3; });
    const data = renderer.domElement.toDataURL('image/png').split(',')[1];
    model.traverse(o => { o.geometry?.dispose(); for (const m of [].concat(o.material ?? [])) m.dispose(); });
    return {data, triangles, covered: covered / (64 * 64), size: new T.Box3().setFromObject(model, true).getSize(new T.Vector3()).toArray(),
      framed: box.getSize(new T.Vector3()).toArray()};
  };
  return true;
}

async function main() {
  const at = process.argv.indexOf('--jobs');
  if (at < 0) throw new Error('Usage: node satellite_thumbnails.mjs --jobs <jobs.json>');
  const jobs = JSON.parse(await fs.readFile(process.argv[at + 1], 'utf8'));
  const {chromium} = require('playwright');
  const three = path.resolve(path.dirname(require.resolve('three')), '..');
  const browser = await chromium.launch({channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const models = new Map(jobs.map(job => [job.asset_id, job.model]));
    await page.route('http://thumbnail.local/**', route => {
      const p = decodeURIComponent(new URL(route.request().url()).pathname);
      const file = (type, f) => route.fulfill({contentType: type, path: f});
      if (p === '/') return route.fulfill({contentType: 'text/html', body: '<script type="importmap">{"imports":{"three":"/vendor/build/three.module.js","three/addons/":"/vendor/examples/jsm/"}}</script>'});
      if (p.startsWith('/looks/')) return file('text/javascript', path.join(LOOKS, path.basename(p)));
      if (p.startsWith('/models/')) return file('model/gltf-binary', models.get(path.basename(p, '.glb')));
      if (p.startsWith('/vendor/')) {
        const f = path.join(three, p.slice(8));
        return file(f.endsWith('.wasm') ? 'application/wasm' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream', f);
      }
      return route.abort();
    });
    await page.goto('http://thumbnail.local/');
    await page.evaluate(pageRender, {width: WIDTH, height: HEIGHT, background: BACKGROUND, look: LOOK});
    for (const job of jobs) {
      const before = errors.length;
      const result = await page.evaluate(url => window.renderModel(url), `/models/${job.asset_id}.glb`).catch(error => ({error: String(error)}));
      const record = {sha256: crypto.createHash('sha256').update(await fs.readFile(job.model)).digest('hex'), look: LOOK,
        triangles: result.triangles ?? 0, size: result.size ?? null, framed: result.framed ?? null, errors: errors.slice(before)};
      if (result.error) record.errors.push(result.error);
      else if (result.covered < .01) record.errors.push(`empty frame (${(100 * result.covered).toFixed(2)}% covered)`);
      await fs.mkdir(job.out, {recursive: true});
      if (result.data) {
        // Drawn at twice the size and shrunk in the page's own canvas: a JPEG the shelf expects.
        const jpeg = await page.evaluate(async ({png, width, height}) => {
          const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
          const context = canvas.getContext('2d'); context.imageSmoothingQuality = 'high'; context.drawImage(image, 0, 0, width, height);
          return canvas.toDataURL('image/jpeg', .9).split(',')[1];
        }, {png: result.data, width: WIDTH, height: HEIGHT});
        await fs.writeFile(path.join(job.out, 'thumbnail.jpg'), Buffer.from(jpeg, 'base64'));
      }
      await fs.writeFile(path.join(job.out, 'render.json'), JSON.stringify(record, null, 1) + '\n');
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
