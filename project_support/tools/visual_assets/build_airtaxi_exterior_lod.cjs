// The AirTaxi's light exterior, derived from its published flight rig. The rig itself (cabin, seats, people,
// cockpit) is not altered and stays what is drawn from close by and from the seat.
//
// Why (2026-12-17): the AirTaxi was the one scheduled aircraft with no exterior of its own, so wherever another
// aircraft is drawn by 27 to 42 draw commands it was drawn by all 94 primitives of its cabin rig, three 4096-pixel
// textures included. Followed on a phone it was a third of the frame's commands. Seen from following distance the
// cabin is behind the glazing; what is left here is the paint and the glass on the same nodes, in the same places,
// at the same size, so the ducts tilt, the propellers turn and the doors open exactly as on the rig.
//
// usage (from C:\AeroDT): node project_support/tools/visual_assets/build_airtaxi_exterior_lod.cjs [--check]
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const modules = path.join(root, 'project_support/environment/visual_assets/node_modules');
const {NodeIO} = require(path.join(modules, '@gltf-transform/core'));
const {ALL_EXTENSIONS} = require(path.join(modules, '@gltf-transform/extensions'));
const {prune, dedup} = require(path.join(modules, '@gltf-transform/functions'));

const VERSION = 'airtaxi_exterior_20261217';
const folder = path.join(root, 'digital_twin/model_library/visual_assets/aircraft/civilian/projectairsim_airtaxi');
const OUTPUT = 'flight_projectairsim_airtaxi_exterior_lod_model.glb';
// What the exterior is made of. Everything else in the rig is cabin.
const EXTERIOR = new Set(['AirTaxi_Paint', 'AirTaxi_Glass']);
// The longest side each kind of picture keeps. The exterior is drawn while the aircraft spans a few hundred
// pixels; the rig's 4096-pixel pictures are 85 MB each on the graphics card with their smaller copies.
const SIDES = {base: 2048, other: 1024};
const python = path.join(root, 'project_support/environment/web_venv/Scripts/python.exe');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function resized(bytes, side) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'airtaxi-exterior-'));
  try {
    const from = path.join(work, 'in.jpg'), to = path.join(work, 'out.jpg');
    fs.writeFileSync(from, bytes);
    execFileSync(python, ['-I', '-c', [
      'import sys', 'from PIL import Image', 'image = Image.open(sys.argv[1]).convert("RGB")',
      'side = int(sys.argv[3])', 'image.thumbnail((side, side), Image.LANCZOS)',
      'image.save(sys.argv[2], "JPEG", quality=90, optimize=True, subsampling=0)'].join('\n'), from, to, String(side)]);
    return fs.readFileSync(to);
  } finally {fs.rmSync(work, {recursive: true, force: true});}
}

async function build() {
  const metaPath = path.join(folder, 'asset.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')), flight = meta.flight_visual;
  const source = fs.readFileSync(path.join(folder, flight.path));
  if (sha(source) !== flight.sha256) throw Error('The flight rig is not the one asset.json describes');
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(new Uint8Array(source)), top = doc.getRoot();
  const moving = new Set([...flight.rotors.nodes.map(node => node.name), ...flight.rotors.tilt.nodes]);
  let kept = 0, dropped = 0;
  for (const mesh of top.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      if (EXTERIOR.has(primitive.getMaterial()?.getName())) {kept++; continue;}
      mesh.removePrimitive(primitive); primitive.dispose(); dropped++;
    }
    if (!mesh.listPrimitives().length) {
      for (const node of top.listNodes()) if (node.getMesh() === mesh) node.setMesh(null);
      mesh.dispose();
    }
  }
  // Branches left with nothing to draw go, deepest first; the nodes that move stay whatever they hold.
  for (let removed = true; removed;) {
    removed = false;
    for (const node of top.listNodes()) {
      if (node.getMesh() || node.listChildren().length || moving.has(node.getName())) continue;
      node.dispose(); removed = true;
    }
  }
  await doc.transform(dedup(), prune());
  for (const material of top.listMaterials()) {
    const base = material.getBaseColorTexture();
    for (const texture of new Set([base, material.getNormalTexture(), material.getMetallicRoughnessTexture(),
      material.getOcclusionTexture(), material.getEmissiveTexture()].filter(Boolean))) {
      const side = texture === base ? SIDES.base : SIDES.other, size = texture.getSize();
      if (!size || Math.max(...size) <= side) continue;
      if (texture.getMimeType() !== 'image/jpeg') throw Error('Expected the exterior pictures as JPEG');
      texture.setImage(new Uint8Array(resized(Buffer.from(texture.getImage()), side)));
    }
  }
  const names = new Set(top.listNodes().map(node => node.getName()));
  for (const name of moving) if (!names.has(name)) throw Error(`The exterior lost a moving node: ${name}`);
  for (const door of ['Ground_door_right', 'Ground_door_left']) if (!names.has(door)) throw Error(`The exterior lost ${door}`);
  const primitives = top.listMeshes().reduce((sum, mesh) => sum + mesh.listPrimitives().length, 0);
  if (primitives !== kept) throw Error('Exterior primitives were lost while pruning');
  const bytes = Buffer.from(await io.writeBinary(doc));
  return {meta, metaPath, bytes, report: {version: VERSION, tool: 'project_support/tools/visual_assets/build_airtaxi_exterior_lod.cjs',
    source: flight.path, source_sha256: flight.sha256, primitives, primitives_removed: dropped, nodes: top.listNodes().length,
    materials: top.listMaterials().map(material => material.getName()).sort(), texture_sides: SIDES,
    note: 'Paint and glazing of the flight rig on its own nodes; the cabin, the people and the cockpit are left to the rig.'}};
}

(async () => {
  const check = process.argv.includes('--check');
  const {meta, metaPath, bytes, report} = await build();
  const flight = meta.flight_visual, target = path.join(folder, OUTPUT);
  if (check) {
    const current = fs.existsSync(target) ? fs.readFileSync(target) : null;
    const ok = current && flight.distant_path === OUTPUT && flight.distant_sha256 === sha(current) && flight.distant_bytes === current.length &&
      flight.exterior_lod?.source_sha256 === flight.sha256 && flight.exterior_lod?.primitives === report.primitives;
    console.log(JSON.stringify({ok: Boolean(ok), ...report}));
    process.exit(ok ? 0 : 1);
  }
  fs.writeFileSync(target, bytes);
  // asset.json is edited as text so that nothing else in it is rewritten: the four entries go in after the rig's size.
  let text = fs.readFileSync(metaPath, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);
  const at = lines.findIndex((line, k) => /^    "bytes": \d+,$/.test(line) && lines.slice(Math.max(0, k - 6), k).some(l => l.includes('"flight_visual"')));
  if (at < 0) throw Error('asset.json: the flight rig entry was not found');
  const entries = {distant_path: OUTPUT, distant_sha256: sha(bytes), distant_bytes: bytes.length, distant_articulated: true, exterior_lod: report};
  const clean = lines.filter((line, k) => !(k > at && /^    "(distant_path|distant_sha256|distant_bytes|distant_articulated)":/.test(line)));
  // An earlier exterior_lod block is taken out whole before the new one goes in.
  const start = clean.findIndex(line => /^    "exterior_lod": \{$/.test(line));
  if (start >= 0) {const end = clean.findIndex((line, k) => k > start && /^    \},?$/.test(line)); clean.splice(start, end - start + 1);}
  const block = Object.entries(entries).map(([key, value]) => JSON.stringify({[key]: value}, null, 2).split('\n').slice(1, -1).map(line => '  ' + line).join(eol) + ',');
  clean.splice(at + 1, 0, ...block);
  fs.writeFileSync(metaPath, clean.join(eol));
  JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  console.log(JSON.stringify({written: OUTPUT, bytes: bytes.length, sha256: sha(bytes), ...report}));
})().catch(error => {console.error(error); process.exit(1);});
