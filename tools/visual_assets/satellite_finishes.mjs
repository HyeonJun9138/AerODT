// Give the library's satellites the surfaces real spacecraft have: crinkled gold and silver
// blankets, glossy dark solar cells, white paint and bare metal. Display only; the shape, the
// node tree and the animations are left as the author made them.
//
//   node satellite_finishes.mjs --plan <plan.json> --report <report.json>
//
// The plan (written by satellite_finishes.py) names each model's untouched original, where to
// write the result, how many metres one model unit is, and the textures to use. The rules are
// satellite_finishes.json next to this file. Each material is matched by its name first (the
// NASA and ICDCDT authors named most of them after what they are), then by its colour.
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const RULES_FILE = path.join(here, 'satellite_finishes.json');

// ---- names and colours --------------------------------------------------------------------

// "GPMcore-SolarFaces4" -> gpm core solar faces gpmcore solarfaces; "Afta-solar77.003" -> afta solar.
export function tokens(name) {
  const text = String(name ?? '');
  const words = new Set();
  for (const chunk of text.split(/[^A-Za-z0-9]+/)) {
    if (!chunk) continue;
    const plain = chunk.replace(/[0-9]+/g, ' ').trim().toLowerCase();
    for (const piece of plain.split(/\s+/)) if (piece) words.add(piece);
    for (const piece of chunk.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[0-9]+/g, ' ').split(/\s+/)) {
      if (piece) words.add(piece.toLowerCase());
    }
  }
  return words;
}

const srgb = c => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
export const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// Hue (degrees) and saturation of a linear factor, judged as it is seen (sRGB).
export function hueSaturation(linear) {
  const [r, g, b] = linear.slice(0, 3).map(srgb);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 1e-6) return {hue: 0, saturation: 0};
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  return {hue, saturation: max <= 0 ? 0 : d / max};
}

export function toneFinish(colour, tones) {
  const lum = luminance(colour), {hue, saturation} = hueSaturation(colour);
  if (hue >= tones.gold.hue_deg[0] && hue <= tones.gold.hue_deg[1] && saturation >= tones.gold.saturation && lum > tones.black.luminance)
    return tones.gold.finish;
  if (lum <= tones.black.luminance) return tones.black.finish;
  if (lum >= tones.white.luminance && saturation <= tones.white.saturation) return tones.white.finish;
  if (lum <= tones.dark.luminance && saturation <= tones.dark.saturation) return tones.dark.finish;
  if (saturation <= tones.grey.saturation) return tones.grey.finish;
  return tones.otherwise;
}

// Solar cells are dark, or blue to violet. A part named after the array but painted gold, white
// or light grey is its frame, hinge or bracket, not its cells.
export function cellLike(colour, limits) {
  const lum = luminance(colour), {hue, saturation} = hueSaturation(colour);
  if (lum <= limits.dark_luminance) return true;
  if (hue >= limits.gold_hue_deg[0] && hue <= limits.gold_hue_deg[1] && saturation >= limits.gold_saturation) return false;
  if (lum >= limits.light_luminance && saturation <= limits.light_saturation) return false;
  return lum < limits.max_luminance;
}

// A word names a part when it is a whole token, or the start or end of one ("solarpanels", "goldfoil"); a
// long word anywhere ("xaluminizedfoil"). Not in the middle of a short one: "lambert" is no "amber".
export function namesWord(words, word) {
  for (const token of words) {
    if (token === word) return true;
    if (word.length >= 4 && (token.startsWith(word) || token.endsWith(word))) return true;
    if (word.length >= 8 && token.includes(word)) return true;
  }
  return false;
}

// Which finish a material gets, and why. `override` is the asset's own word for it. `colour` is what
// the surface looks like (factor times the texture's mean). `plainWhite`: no colour was authored at all.
export function classify(name, colour, rules, override, {plainWhite = false} = {}) {
  if (override) return {finish: override, reason: 'asset override', byName: true};
  let plain = String(name ?? '');
  // Hinode's "SolarB-Gold" is gold foil, but "SolarBak" is still the back of an array.
  for (const word of rules.mission_names?.words ?? []) plain = plain.replace(new RegExp(word + '(?![a-z])', 'ig'), ' ');
  const words = tokens(plain);
  const has = word => namesWord(words, word);
  for (const rule of rules.rules) {
    if (rule.all && !rule.all.every(has)) continue;
    if (rule.any && !rule.any.some(has)) continue;
    const reason = `name: ${[...(rule.all ?? []), ...(rule.any ?? []).filter(has)].join('+')}`;
    if (rule.finish === 'colour_by_tone') return {finish: toneFinish(colour, rules.tones), reason: reason + ', by colour', byName: true};
    if (rule.check === 'cell' && !plainWhite && !cellLike(colour, rules.cell_colour))
      return {finish: toneFinish(colour, rules.tones), reason: reason + ', but not a cell colour', byName: true};
    if (rule.gold_colour && toneFinish(colour, rules.tones) === 'gold_foil') return {finish: rule.gold_colour, reason: reason + ', gold colour', byName: true};
    return {finish: rule.finish, reason, byName: true};
  }
  return {finish: toneFinish(colour, rules.tones), reason: 'colour', byName: false};
}

// A colour inside the finish's brightness band, keeping the author's hue.
export function boundedColour(colour, [low, high], fallback) {
  const lum = luminance(colour);
  if (lum <= 1e-6) return fallback.slice(0, 3);
  const k = lum < low ? low / lum : lum > high ? high / lum : 1;
  return colour.slice(0, 3).map(c => Math.min(1, c * k));
}

// ---- texture coordinates ------------------------------------------------------------------

function principalAxes(P, count) {
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < count; i++) { mx += P[3 * i]; my += P[3 * i + 1]; mz += P[3 * i + 2]; }
  mx /= count; my /= count; mz /= count;
  const c = [0, 0, 0, 0, 0, 0];   // xx xy xz yy yz zz
  for (let i = 0; i < count; i++) {
    const x = P[3 * i] - mx, y = P[3 * i + 1] - my, z = P[3 * i + 2] - mz;
    c[0] += x * x; c[1] += x * y; c[2] += x * z; c[3] += y * y; c[4] += y * z; c[5] += z * z;
  }
  // Power iteration twice: the longest axis, then the longest across it.
  const M = [[c[0], c[1], c[2]], [c[1], c[3], c[4]], [c[2], c[4], c[5]]];
  const iterate = (seed, away) => {
    let v = seed;
    for (let k = 0; k < 64; k++) {
      let w = [0, 1, 2].map(r => M[r][0] * v[0] + M[r][1] * v[1] + M[r][2] * v[2]);
      if (away) { const d = w[0] * away[0] + w[1] * away[1] + w[2] * away[2]; w = w.map((x, j) => x - d * away[j]); }
      const n = Math.hypot(...w);
      if (n < 1e-20) return seed;
      v = w.map(x => x / n);
    }
    return v;
  };
  const a1 = iterate([0.577, 0.578, 0.576]);
  let seed = Math.abs(a1[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = seed[0] * a1[0] + seed[1] * a1[1] + seed[2] * a1[2];
  seed = seed.map((x, j) => x - d * a1[j]);
  const n = Math.hypot(...seed);
  const a2 = iterate(seed.map(x => x / n), a1);
  return [a1, a2];
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = v => { const n = Math.hypot(...v); return n > 1e-20 ? v.map(x => x / n) : null; };

// Lay texture coordinates on a primitive in real metres: one unit is one repeat (`tile` model
// units). 'panel' gives every flat face its own grid, lined up with the part's longest axis, so
// solar cells run along a wing; 'box' projects each face on the plane it most faces, for the
// blankets. A vertex shared by faces that project differently is split so each face keeps its
// own coordinates. Returns the vertex counts before and after, or null when nothing was laid.
export function layTextureCoordinates(doc, prim, mode, tile, withTangents = false) {
  if (prim.getMode() !== 4 || prim.listTargets().length) return null;
  const position = prim.getAttribute('POSITION');
  if (!position || position.getType() !== 'VEC3' || position.getNormalized()) return null;
  const P = position.getArray(), count = position.getCount();
  const indices = prim.getIndices();
  const I = indices ? indices.getArray() : Uint32Array.from({length: count}, (_, i) => i);
  const triangles = Math.floor(I.length / 3);
  if (!triangles) return null;
  const [a1, a2] = mode === 'panel' ? principalAxes(P, count) : [null, null];
  const groups = new Map(), groupOf = new Int32Array(triangles), bases = [];
  for (let t = 0; t < triangles; t++) {
    const ia = I[3 * t], ib = I[3 * t + 1], ic = I[3 * t + 2];
    const pa = [P[3 * ia], P[3 * ia + 1], P[3 * ia + 2]];
    const u = [P[3 * ib] - pa[0], P[3 * ib + 1] - pa[1], P[3 * ib + 2] - pa[2]];
    const v = [P[3 * ic] - pa[0], P[3 * ic + 1] - pa[1], P[3 * ic + 2] - pa[2]];
    const n = unit(cross(u, v)) ?? [0, 1, 0];
    let key;
    if (mode === 'panel') key = n.map(x => Math.round(x * 12)).join(',');
    else { const ax = [0, 1, 2].reduce((m, k) => Math.abs(n[k]) > Math.abs(n[m]) ? k : m, 0); key = `${ax}${n[ax] > 0 ? '+' : '-'}`; }
    let g = groups.get(key);
    if (g === undefined) {
      g = bases.length; groups.set(key, g);
      if (mode === 'panel') {
        const along = a => { const d = dot(a, n); return unit(a.map((x, j) => x - d * n[j])); };
        let e1 = along(a1);
        if (!e1 || Math.abs(dot(a1, n)) > 0.95) e1 = along(a2) ?? unit(cross(n, [0, 0, 1])) ?? [1, 0, 0];
        bases.push([e1, cross(n, e1)]);
      } else {
        // The plane the face most looks across, in the part's own axes.
        const ax = Number(key[0]);
        const [i, j] = ax === 0 ? [2, 1] : ax === 1 ? [0, 2] : [0, 1];
        const e1 = [0, 0, 0], e2 = [0, 0, 0];
        e1[i] = 1; e2[j] = 1;
        bases.push([e1, e2]);
      }
    }
    groupOf[t] = g;
  }
  // One new vertex per (old vertex, group).
  const slot = new Map(), source = [], uv = [], tangent = [], index = new Uint32Array(triangles * 3);
  const normals = prim.getAttribute('NORMAL'), N = normals && !normals.getNormalized() ? normals.getArray() : null;
  for (let t = 0; t < triangles; t++) {
    const g = groupOf[t], [e1, e2] = bases[g];
    for (let k = 0; k < 3; k++) {
      const old = I[3 * t + k], key = old * bases.length + g;
      let at = slot.get(key);
      if (at === undefined) {
        at = source.length; slot.set(key, at); source.push(old);
        const p = [P[3 * old], P[3 * old + 1], P[3 * old + 2]];
        uv.push(dot(p, e1) / tile, dot(p, e2) / tile);
        if (withTangents && N) {
          // Along +u on the face, square to the vertex normal; w makes the bitangent run along +v.
          const n = unit([N[3 * old], N[3 * old + 1], N[3 * old + 2]]) ?? cross(e1, e2);
          const d = dot(n, e1);
          const t = unit(e1.map((x, j) => x - d * n[j])) ?? unit(cross(e2, n)) ?? [1, 0, 0];
          tangent.push(...t, dot(cross(n, t), e2) < 0 ? -1 : 1);
        }
      }
      index[3 * t + k] = at;
    }
  }
  const buffer = position.getBuffer();
  for (const semantic of prim.listSemantics()) {
    if (semantic === 'TEXCOORD_0' || semantic === 'TANGENT') continue;
    const accessor = prim.getAttribute(semantic), size = accessor.getElementSize(), from = accessor.getArray();
    const to = new from.constructor(source.length * size);
    for (let v = 0; v < source.length; v++) for (let c = 0; c < size; c++) to[v * size + c] = from[source[v] * size + c];
    prim.setAttribute(semantic, doc.createAccessor().setType(accessor.getType()).setArray(to)
      .setNormalized(accessor.getNormalized()).setBuffer(buffer));
  }
  prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uv)).setBuffer(buffer));
  if (withTangents && N) prim.setAttribute('TANGENT', doc.createAccessor().setType('VEC4').setArray(new Float32Array(tangent)).setBuffer(buffer));
  else if (prim.getAttribute('TANGENT')) prim.setAttribute('TANGENT', null);
  const small = source.length < 65535;
  prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(small ? Uint16Array.from(index) : index).setBuffer(buffer));
  return {before: count, after: source.length};
}

// ---- one model ----------------------------------------------------------------------------

function meshScales(root) {
  const scales = new Map();
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || scales.has(mesh)) continue;
    const m = node.getWorldMatrix();
    const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
    scales.set(mesh, Math.cbrt(Math.abs(det)) || 1);
  }
  return scales;
}

const round = v => Math.round(v * 1e4) / 1e4;

export function finishDocument(doc, {rules, textures, metresPerUnit = 1, overrides = {}, removeNodes = [], textureColours = {}, retexture = []}) {
  const root = doc.getRoot(), report = {materials: [], coordinates: {primitives: 0, before: 0, after: 0}, removed_nodes: []};
  for (const node of root.listNodes()) if (removeNodes.includes(node.getName())) { report.removed_nodes.push(node.getName()); node.dispose(); }
  // A clip that only moved a removed node goes with it; a channel left without its node would not validate.
  report.removed_animations = [];
  for (const animation of root.listAnimations()) {
    for (const channel of animation.listChannels()) if (!channel.getTargetNode()) { channel.getSampler()?.dispose(); channel.dispose(); }
    if (!animation.listChannels().length) { report.removed_animations.push(animation.getName()); animation.dispose(); }
  }
  const scales = meshScales(root), made = new Map();
  const texture = name => {
    if (!made.has(name)) made.set(name, doc.createTexture(name).setImage(textures[name]).setMimeType('image/jpeg'));
    return made.get(name);
  };
  const users = new Map();
  for (const mesh of root.listMeshes()) for (const prim of mesh.listPrimitives()) {
    const material = prim.getMaterial();
    if (!material) continue;
    if (!users.has(material)) users.set(material, []);
    users.get(material).push({prim, scale: scales.get(mesh) ?? 1});
  }
  const dropped = new Set(rules.drop_extensions);
  root.listMaterials().forEach((material, index) => {
    const name = material.getName();
    const before = {base: material.getBaseColorFactor().map(round), metal: round(material.getMetallicFactor()), rough: round(material.getRoughnessFactor())};
    const authored = Boolean(material.getNormalTexture() || material.getMetallicRoughnessTexture());
    const drop = authored ? new Set(rules.textured.authored_drop_extensions ?? rules.drop_extensions) : dropped;
    for (const extension of material.listExtensions()) if (drop.has(extension.extensionName)) material.setExtension(extension.extensionName, null);
    // An asset may give up its author's picture for the shelf's own (an array whose cell picture aliases).
    const replaced = retexture.includes(name) && Boolean(material.getBaseColorTexture());
    if (replaced) {
      const old = material.getBaseColorTexture();
      material.setBaseColorTexture(null).setBaseColorFactor([1, 1, 1, material.getBaseColorFactor()[3]]);
      if (old.listParents().every(parent => parent.propertyType === 'Root')) old.dispose();
    }
    const textured = Boolean(material.getBaseColorTexture());
    const factor = material.getBaseColorFactor(), mean = textured || replaced ? textureColours[index] : null;
    const seen = mean ? factor.slice(0, 3).map((c, i) => c * mean[i]) : factor.slice(0, 3);
    const plainWhite = !textured && factor.slice(0, 3).every(c => c === 1);
    const {finish, reason, byName} = classify(name, seen, rules, overrides[name], {plainWhite});
    const spec = rules.finishes[finish];
    if (!spec) throw new Error(`unknown finish ${finish} for ${name}`);
    const entry = {name, finish, reason, before};
    if (mean) entry.texture_mean = mean.map(round);
    if (replaced) entry.retextured = true;
    if (!material.getEmissiveTexture()) material.setEmissiveFactor([0, 0, 0]);
    // An authored PBR set is the author's answer; so is a picture on a part no rule names.
    if ((authored && rules.textured.keep_authored_pbr) || (textured && !byName)) {
      entry.kept = authored ? 'authored PBR textures' : 'authored texture, no name rule';
      report.materials.push(entry);
      return;
    }
    material.setMetallicFactor(spec.metal).setRoughnessFactor(spec.rough);
    if (textured) {
      entry.kept = 'author texture and colour';
    } else {
      const alpha = material.getBaseColorFactor()[3];
      const colour = spec.keep_colour ? boundedColour(material.getBaseColorFactor(), spec.luminance, spec.base) : spec.base;
      material.setBaseColorFactor([...colour, alpha]);
      // A normal picture needs the mesh's own normals to bend; a model drawn without them keeps flat shading.
      const bends = Boolean(spec.normal_texture) && (users.get(material) ?? []).every(({prim}) => prim.getAttribute('NORMAL'));
      if (spec.normal_texture && !bends) entry.note = 'mesh has no normals: no normal texture';
      if (spec.uv && (spec.base_texture || bends)) {
        for (const {prim, scale} of users.get(material) ?? []) {
          const laid = layTextureCoordinates(doc, prim, spec.uv, spec.tile_m / (metresPerUnit * scale), bends);
          if (laid) { report.coordinates.primitives++; report.coordinates.before += laid.before; report.coordinates.after += laid.after; }
        }
        const sampled = info => info.setMagFilter(9729).setMinFilter(9987).setWrapS(10497).setWrapT(10497).setTexCoord(0);
        if (spec.base_texture) { material.setBaseColorTexture(texture(spec.base_texture)); sampled(material.getBaseColorTextureInfo()); }
        if (bends) { material.setNormalTexture(texture(spec.normal_texture)).setNormalScale(spec.normal_scale ?? 1); sampled(material.getNormalTextureInfo()); }
      }
    }
    entry.after = {base: material.getBaseColorFactor().map(round), metal: spec.metal, rough: spec.rough,
      textures: textured ? [] : [material.getBaseColorTexture()?.getName(), material.getNormalTexture()?.getName()].filter(Boolean)};
    report.materials.push(entry);
  });
  // Extensions no material uses any more leave the file too.
  for (const extension of root.listExtensionsUsed()) {
    if (!dropped.has(extension.extensionName)) continue;
    if (!root.listMaterials().some(m => m.getExtension(extension.extensionName))) extension.dispose();
  }
  return report;
}

// ---- running it ---------------------------------------------------------------------------

async function openIO() {
  const require = createRequire(path.resolve(here, '../../data/workspace/environment/visual_assets/package.json'));
  const load = name => import(pathToFileURL(require.resolve(name)).href);
  const {NodeIO} = await load('@gltf-transform/core');
  const {ALL_EXTENSIONS, KHRDracoMeshCompression} = await load('@gltf-transform/extensions');
  const {prune} = await load('@gltf-transform/functions');
  const draco3d = (await load('draco3dgltf')).default;
  const validator = require(require.resolve('gltf-validator'));
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(),
    'draco3d.encoder': await draco3d.createEncoderModule(),
  });
  return {io, KHRDracoMeshCompression, prune, validator};
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) =>
    index % 2 ? pairs : [...pairs, [value.replace(/^--/, ''), all[index + 1]]], []));
  if (!args.plan || !args.report) throw new Error('Usage: node satellite_finishes.mjs --plan <plan.json> --report <report.json>');
  const plan = JSON.parse(await fs.readFile(args.plan, 'utf8'));
  const rules = JSON.parse(await fs.readFile(plan.rules ?? RULES_FILE, 'utf8'));
  const textures = {};
  for (const [name, file] of Object.entries(plan.textures)) textures[name] = new Uint8Array(await fs.readFile(file));
  const {io, KHRDracoMeshCompression, prune, validator} = await openIO();
  const reports = {};
  for (const model of plan.models) {
    const doc = await io.read(model.input);
    const report = finishDocument(doc, {rules, textures, metresPerUnit: model.metres_per_unit,
      overrides: model.materials ?? {}, removeNodes: model.remove_nodes ?? [], textureColours: model.texture_colours ?? {},
      retexture: model.retexture ?? []});
    // Only what this rewrite orphaned: replaced vertex data, and the meshes and materials of removed nodes.
    const orphaned = report.removed_nodes.length ? ['Accessor', 'Mesh', 'Material'] : ['Accessor'];
    await doc.transform(prune({propertyTypes: orphaned, keepAttributes: true, keepLeaves: true}));
    const draco = doc.getRoot().listExtensionsUsed().find(e => e.extensionName === 'KHR_draco_mesh_compression');
    if (draco) draco.setRequired(true).setEncoderOptions({method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER,
      encodeSpeed: 5, decodeSpeed: 5, quantizationBits: {POSITION: 14, NORMAL: 10, TEX_COORD: 14, COLOR: 8, GENERIC: 12}});
    const bytes = await io.writeBinary(doc);
    await fs.mkdir(path.dirname(model.output), {recursive: true});
    await fs.writeFile(model.output, bytes);
    const entry = {...report, bytes: bytes.byteLength, draco: Boolean(draco),
      extensions_required: doc.getRoot().listExtensionsUsed().filter(e => e.isRequired()).map(e => e.extensionName).sort()};
    if (args.validate) {
      const result = await validator.validateBytes(bytes, {uri: `${model.asset_id}.glb`, maxIssues: 200});
      entry.validation = {version: validator.version(), errors: result.issues.numErrors, warnings: result.issues.numWarnings,
        messages: result.issues.messages.filter(m => m.severity <= 1).slice(0, 20).map(m => `${m.code} ${m.pointer ?? ''}`)};
    }
    reports[model.asset_id] = entry;
  }
  await fs.writeFile(args.report, JSON.stringify(reports, null, 1) + '\n');
  console.log(JSON.stringify({models: plan.models.length}));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
