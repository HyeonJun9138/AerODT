// The shadow an aircraft casts on the ground of the drone field.
//
// It used to be one dark ellipse, the same for every aircraft, put a fixed way off whatever the sun
// (2026-11-22 user report: "the shadow is only ever round; let it be the aircraft's shape, worked out
// from the light, roughly, without costing frames"). The scene's own shadow maps would do it and are
// not used: they draw the whole scene again from the sun every frame, ground and buildings too, which
// is exactly the cost the pilot's view has been kept clear of.
//
// What is done instead costs one small picture and one rectangle:
//
//   The outline, once for each aircraft. The model's own triangles are read from its file and drawn
//   as seen from straight above into a small picture (`planformMask`): the airframe solid, each
//   propeller the faint disc its blades sweep. The same picture is kept at three softnesses.
//
//   The light, every frame. An aircraft is mostly a flat thing (arms and rotors, or wing and tail),
//   and the shadow of a flat figure under a far light is that figure slid along the light onto the
//   ground: stretched and sheared, never bent. So the outline is laid on one rectangle whose corners
//   are the corners of the aircraft's own level plane carried along the light to the ground
//   (`castOnGround`). Heading, bank, climb, the sun's bearing and height and the slope of the ground
//   are all in that: a low sun draws the shadow out and carries it far off, a banked wing narrows it.
//
//   The edge. The sun is a disc half a degree across, so a shadow's edge is as wide as a hundredth of
//   the way the light has still to go: sharp under an aircraft on its wheels, a smudge under one at
//   fifty metres, and gone above that (`softness`). Under cloud there is little direct light: the
//   shadow is fainter, softer, and more nearly underneath (`shadowLight`).
//
// What is left out, knowingly: the height of the airframe (a tail fin's own long shadow), a tilted
// rotor's change of outline, and shadows on walls and roofs (it lies on the ground under them).
// Presentation only: nothing here is read by the flight.

// ---- the aircraft's outline, from its model file (binary glTF)

const GLB_MAGIC = 0x46546c67, CHUNK_JSON = 0x4e4f534a, CHUNK_BIN = 0x004e4942;
const COMPONENT_BYTES = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4};
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// Column-major 4 x 4, as glTF writes them: a * b.
function multiply(a, b) {
  const out = new Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
      out[column * 4 + row] = sum;
    }
  }
  return out;
}

// A turn of `angle` radians about `axis` (right-handed), as a matrix.
function turned([x, y, z], angle) {
  const length = Math.hypot(x, y, z) || 1, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  x /= length; y /= length; z /= length;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1];
}

function nodeMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix;
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = node.scale ?? [1, 1, 1], [tx, ty, tz] = node.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx, 2 * (qx * qy + qz * qw) * sx, 2 * (qx * qz - qy * qw) * sx, 0,
    2 * (qx * qy - qz * qw) * sy, (1 - 2 * (qx * qx + qz * qz)) * sy, 2 * (qy * qz + qx * qw) * sy, 0,
    2 * (qx * qz + qy * qw) * sz, 2 * (qy * qz - qx * qw) * sz, (1 - 2 * (qx * qx + qy * qy)) * sz, 0,
    tx, ty, tz, 1];
}

// The triangles of a binary glTF in the model's own space (glTF axes), read once when an aircraft is
// chosen. `named`: node names whose triangles are kept apart (the propellers); everything else is
// `solid`. `turns`: {node name: {axis, deg}}, a part's pose other than the one it was modelled in,
// turned in the node's own frame as the scene turns it. Each list holds nine numbers a triangle.
// Throws on a file it cannot read (compressed or quantised meshes), and the caller falls back.
function readParts(buffer, {named = [], turns = {}}) {
  const view = new DataView(buffer);
  if (view.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a binary glTF');
  let json = null, bin = null;
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true), start = offset + 8;
    if (start + length > view.byteLength) throw new Error('glTF chunk runs past the file');
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, length)));
    else if (type === CHUNK_BIN && !bin) bin = start;
    offset = start + length;
  }
  if (!json || bin === null) throw new Error('glTF without its scene or its data');
  if (json.extensionsRequired?.length) throw new Error('glTF needs ' + json.extensionsRequired.join(', '));

  const accessorAt = (index, width) => {
    const accessor = json.accessors?.[index], bufferView = json.bufferViews?.[accessor?.bufferView];
    if (!accessor || !bufferView || accessor.sparse || (bufferView.buffer ?? 0) !== 0) throw new Error('glTF data this reader does not follow');
    const bytes = COMPONENT_BYTES[accessor.componentType];
    if (!bytes) throw new Error('glTF number type ' + accessor.componentType);
    return {type: accessor.componentType, count: accessor.count, stride: bufferView.byteStride || width * bytes,
      start: bin + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0)};
  };
  const wanted = new Set(named), parts = new Map(named.map(name => [name, {triangles: [], origin: null, matrix: null}])), readers = [];

  const visit = (index, parent, owner) => {
    const node = json.nodes?.[index];
    if (!node) return;
    let local = nodeMatrix(node);
    const turn = turns[node.name];
    if (turn) local = multiply(local, turned(turn.axis, turn.deg * Math.PI / 180));
    const world = multiply(parent, local);
    if (wanted.has(node.name)) {
      owner = parts.get(node.name);
      owner.origin = [world[12], world[13], world[14]];
      owner.matrix = world;
    }
    for (const primitive of json.meshes?.[node.mesh]?.primitives ?? []) {
      if ((primitive.mode ?? 4) !== 4 || primitive.attributes?.POSITION === undefined) continue;
      const position = accessorAt(primitive.attributes.POSITION, 3);
      if (position.type !== 5126) throw new Error('glTF positions that are not floats');
      const indices = primitive.indices === undefined ? null : accessorAt(primitive.indices, 1);
      const read = indices?.type === 5125 ? at => view.getUint32(at, true) :
        indices?.type === 5123 ? at => view.getUint16(at, true) : at => view.getUint8(at);
      const count = indices?.count ?? position.count;
      const end = count - count % 3;
      const scan = emit => {
        for (let i = 0; i < end; i++) {
          const at = indices ? read(indices.start + i * indices.stride) : i;
          const from = position.start + at * position.stride;
          const x = view.getFloat32(from, true), y = view.getFloat32(from + 4, true), z = view.getFloat32(from + 8, true);
          emit(world[0] * x + world[4] * y + world[8] * z + world[12], world[1] * x + world[5] * y + world[9] * z + world[13],
            world[2] * x + world[6] * y + world[10] * z + world[14]);
        }
      };
      if (owner) scan((x, y, z) => owner.triangles.push(x, y, z));
      else readers.push(scan);
    }
    for (const child of node.children ?? []) visit(child, world, owner);
  };
  for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(root, IDENTITY, null);
  return {solid: emit => {for (const scan of readers) scan(emit);}, parts};
}

// Diagnostics may still ask for explicit coordinates. The flight view only
// retains accessors over the original buffer, even on an 800k triangle rig.
export function glbParts(buffer, options = {}) {
  const stream = readParts(buffer, options), solid = [];
  stream.solid((x,y,z) => solid.push(x,y,z));
  return {solid, parts:stream.parts};
}

function forCorners(source, emit) {
  if (typeof source === 'function') {source(emit); return;}
  for (let at = 0; at + 2 < source.length; at += 3) emit(source[at], source[at + 1], source[at + 2]);
}

// ---- the outline as a picture

export const SHADOW_MASK = Object.freeze({
  size: 192,        // pixels a side
  sample: 2,        // drawn this many times finer and averaged down, for an edge without steps
  pad: .2,          // of the picture, clear on every side: room for the widest softness to spread into
  softer: [.02, .06],   // the two softer copies: how far each is smoothed, as a share of the picture's side
  discWeight: .18,  // how much of the light a turning propeller's disc keeps off the ground
  discSides: 28,
});

// Fill a triangle given in pixels into `grid` (side `size`), keeping the larger value at each pixel.
function fill(grid, size, ax, ay, bx, by, cx, cy, value) {
  let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (area === 0) return;
  if (area < 0) {[bx, cx] = [cx, bx]; [by, cy] = [cy, by]; area = -area;}
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));
  for (let y = y0; y <= y1; y++) {
    const py = y + .5;
    for (let x = x0; x <= x1; x++) {
      const px = x + .5;
      // Inside or on an edge: neighbouring triangles of one surface leave no pixel between them.
      if ((bx - ax) * (py - ay) - (by - ay) * (px - ax) < 0 || (cx - bx) * (py - by) - (cy - by) * (px - bx) < 0 ||
          (ax - cx) * (py - cy) - (ay - cy) * (px - cx) < 0) continue;
      const at = y * size + x;
      if (grid[at] < value) grid[at] = value;
    }
  }
}

// Smooth `grid` over `reach` pixels each way, three times (near enough a bell curve as wide as that).
function smoothed(grid, size, reach) {
  let from = Float32Array.from(grid), into = new Float32Array(grid.length);
  const span = 2 * reach + 1;
  for (let pass = 0; pass < 6; pass++) {
    // Along the rows, then down the columns, turn about. What is past the picture's side counts as clear.
    const across = pass % 2 === 0, step = across ? 1 : size, line = across ? size : 1;
    for (let row = 0; row < size; row++) {
      const start = row * line;
      let sum = 0;
      for (let k = 0; k <= reach && k < size; k++) sum += from[start + k * step];
      for (let k = 0; k < size; k++) {
        into[start + k * step] = sum / span;
        const enter = k + reach + 1, leave = k - reach;
        if (enter < size) sum += from[start + enter * step];
        if (leave >= 0) sum -= from[start + leave * step];
      }
    }
    [from, into] = [into, from];
  }
  return from;
}

// The aircraft from straight above, as a picture. `solid`: triangles in glTF model space (+Z the
// nose, +X the left wing, +Y up). `discs`: [{centre, axis, radius}] in the same space, what each
// propeller sweeps. Returns
//   size, pixels   RGBA, rows from the top as a canvas wants them: red the outline, green and blue
//                  the same smoothed further. Across the picture is nose-ward, up it is to the left.
//   extentM        metres along a side
//   centreM        [forward, left] of the picture's middle from the model's origin
//   heightM        how far above the model's origin the outline's plane is taken to be
//   softerM        the width of edge each softer copy stands for, in metres
// or nothing when there is nothing to draw.
export function planformMask(solid, discs = [], settings = SHADOW_MASK) {
  let fMin = Infinity, fMax = -Infinity, lMin = Infinity, lMax = -Infinity, height = 0;
  let bottom = Infinity, corners = 0;
  forCorners(solid, (left, up, forward) => {
    if (forward < fMin) fMin = forward; if (forward > fMax) fMax = forward;
    if (left < lMin) lMin = left; if (left > lMax) lMax = left;
    height += up;
    bottom = Math.min(bottom,up);
    corners++;
  });
  const fans = [];
  for (const {centre, axis, radius} of discs) {
    if (!(radius > 0) || !centre?.every?.(Number.isFinite) || !axis?.every?.(Number.isFinite)) continue;
    // Two directions across the disc: any one not along its axis, and the one square to both.
    const length = Math.hypot(...axis) || 1, n = axis.map(value => value / length);
    const seed = Math.abs(n[1]) < .9 ? [0, 1, 0] : [1, 0, 0];
    let u = [n[1] * seed[2] - n[2] * seed[1], n[2] * seed[0] - n[0] * seed[2], n[0] * seed[1] - n[1] * seed[0]];
    const ul = Math.hypot(...u) || 1;
    u = u.map(value => value / ul);
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const rim = [];
    for (let k = 0; k < settings.discSides; k++) {
      const a = k / settings.discSides * 2 * Math.PI, c = Math.cos(a) * radius, s = Math.sin(a) * radius;
      const forward = centre[2] + u[2] * c + v[2] * s, left = centre[0] + u[0] * c + v[0] * s;
      rim.push([forward, left]);
      if (forward < fMin) fMin = forward; if (forward > fMax) fMax = forward;
      if (left < lMin) lMin = left; if (left > lMax) lMax = left;
    }
    fans.push({hub: [centre[2], centre[0]], rim});
  }
  if (!(fMax > fMin) || !(lMax > lMin)) return null;
  const {size, sample, pad} = settings, fine = size * sample;
  const extentM = Math.max(fMax - fMin, lMax - lMin) / (1 - 2 * pad);
  const centreM = [(fMin + fMax) / 2, (lMin + lMax) / 2], scale = fine / extentM;
  const px = forward => (forward - centreM[0]) * scale + fine / 2, py = left => (left - centreM[1]) * scale + fine / 2;
  const grid = new Float32Array(fine * fine);
  for (const {hub, rim} of fans) {
    for (let k = 0; k < rim.length; k++) {
      const a = rim[k], b = rim[(k + 1) % rim.length];
      fill(grid, fine, px(hub[0]), py(hub[1]), px(a[0]), py(a[1]), px(b[0]), py(b[1]), settings.discWeight);
    }
  }
  // Gather the few tyre/skid faces during rasterization instead of walking
  // the whole mesh twice again for the contact shadow.
  const feet = settings.contacts ? [] : null;
  let k=0, ax=0, ay=0, az=0, bx=0, by=0, bz=0;
  forCorners(solid, (x,y,z) => {
    if (k === 0) {ax=x; ay=y; az=z; k=1; return;}
    if (k === 1) {bx=x; by=y; bz=z; k=2; return;}
    k=0;
    fill(grid, fine, px(az), py(ax), px(bz), py(bx), px(z), py(x), 1);
    if (feet && Math.max(ay,by,y)<=bottom+.05) feet.push(ax,ay,az,bx,by,bz,x,y,z);
  });
  // Averaged down to the picture's own size.
  const sharp = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let dy = 0; dy < sample; dy++) for (let dx = 0; dx < sample; dx++) sum += grid[(y * sample + dy) * fine + x * sample + dx];
      sharp[y * size + x] = sum / (sample * sample);
    }
  }
  const reaches = settings.softer.map(share => Math.max(1, Math.round(share * size)));
  const levels = [sharp, ...reaches.map(reach => smoothed(sharp, size, reach))];
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    // A canvas keeps its first row at the top, and the top of a picture is the far end of its t.
    const row = (size - 1 - y) * size * 4;
    for (let x = 0; x < size; x++) {
      for (let level = 0; level < 3; level++) pixels[row + x * 4 + level] = Math.round(levels[level][y * size + x] * 255);
      pixels[row + x * 4 + 3] = 255;
    }
  }
  // Three passes of a box `reach` each way are a bell curve of about that standard deviation, and a
  // light that is a disc smears an edge like a bell curve of a quarter of the edge's whole width.
  const mask = {size, pixels, extentM, centreM, heightM: corners ? height / corners : 0,
    softerM: reaches.map(reach => 4 * reach * extentM / size)};
  if (feet) mask.contact = planformMask(feet, [], CONTACT_SETTINGS);
  return mask;
}

// What a propeller sweeps: a disc about its hub, square to its axis, out to its furthest blade tip.
// `part` is one of glbParts' named parts and `axis` the propeller's own (in its node's frame).
export function sweptDisc(part, axis) {
  const m = part?.matrix, triangles = part?.triangles;
  if (!m || !triangles?.length || !axis?.every?.(Number.isFinite)) return null;
  const turnedAxis = [m[0] * axis[0] + m[4] * axis[1] + m[8] * axis[2], m[1] * axis[0] + m[5] * axis[1] + m[9] * axis[2],
    m[2] * axis[0] + m[6] * axis[1] + m[10] * axis[2]];
  const length = Math.hypot(...turnedAxis);
  if (!(length > 0)) return null;
  const n = turnedAxis.map(value => value / length), centre = part.origin;
  let far = 0;
  for (let at = 0; at + 2 < triangles.length; at += 3) {
    const x = triangles[at] - centre[0], y = triangles[at + 1] - centre[1], z = triangles[at + 2] - centre[2];
    const along = x * n[0] + y * n[1] + z * n[2];
    far = Math.max(far, x * x + y * y + z * z - along * along);
  }
  return {centre, axis: n, radius: Math.sqrt(far)};
}

// A soft ellipse `spanM` across, for an aircraft whose file could not be read: what there was before.
export function ellipseMask(spanM, settings = SHADOW_MASK) {
  const span = Number.isFinite(spanM) && spanM > 0 ? spanM : .5, rim = [], sides = 40;
  for (let k = 0; k < sides; k++) {
    const a = k / sides * 2 * Math.PI;
    rim.push([Math.cos(a) * span * .38, Math.sin(a) * span * .5]);
  }
  const solid = [];
  for (let k = 0; k < sides; k++) {
    const a = rim[k], b = rim[(k + 1) % sides];
    solid.push(0, 0, 0, a[1], 0, a[0], b[1], 0, b[0]);
  }
  return planformMask(solid, [], settings);
}

const CONTACT_SETTINGS = {...SHADOW_MASK,size:128,pad:.13,softer:[.012,.028]};
// Only geometry in the bottom five centimetres of the authored model:
// tyres or the two skid rails. The cabin must never become a dark pad.
export function contactMask(solid) {
  let bottom=Infinity;
  for(let i=1;i<solid.length;i+=3)bottom=Math.min(bottom,solid[i]);
  const surface=[];
  for(let i=0;i+8<solid.length;i+=9){
    if(Math.max(solid[i+1],solid[i+4],solid[i+7])>bottom+.05)continue;
    for(let k=0;k<9;k++)surface.push(solid[i+k]);
  }
  return planformMask(surface,[],CONTACT_SETTINGS);
}

export function contactGain(height) {
  if(!Number.isFinite(height))return 0;
  const t=Math.max(0,Math.min(1,height/.8));
  return 1-t*t*(3-2*t);
}

// How dark the shade under the wheels is: most under cloud, where the sun's own shadow is faint.
export const contactShade = light => .42 - .10 * light.direct;

// The shade under the wheels as a rectangle in the field's frame (east, north, up), straight below however low the sun
// is, on the surface at `up`. `forward` and `left` are the aircraft's own axes there.
export function contactOnGround(contact, {forward, left, east, north, up}, m) {
  const [a, b] = contact.centreM, side = contact.extentM;
  m[0] = forward[0] * side; m[1] = forward[1] * side; m[2] = 0;
  m[4] = left[0] * side; m[5] = left[1] * side; m[6] = 0;
  m[8] = 0; m[9] = 0; m[10] = 1;
  m[12] = east + forward[0] * a + left[0] * b; m[13] = north + forward[1] * a + left[1] * b; m[14] = up;
  return m;
}

// The outline of an aircraft from its model file. `propellers`: [{node, axis}] as the catalogue
// gives them; `turns` as glbParts takes them (a tilting rotor at the angle it starts in).
export function maskFromGlb(buffer, {propellers = [], turns = {}} = {}, settings = SHADOW_MASK) {
  const {solid, parts} = readParts(buffer, {named: propellers.map(propeller => propeller.node), turns});
  const discs = propellers.map(propeller => sweptDisc(parts.get(propeller.node), propeller.axis)).filter(Boolean);
  return planformMask(solid, discs, settings);
}

// ---- the light

// The flight room owns two viewers. Reuse the final maps across them and
// across short visits, never the model buffer, worker or a WebGL resource.
// Keep metres in authored units in this cache, before a chosen visual scale.
const flightShadows = new Map();
const copyMask = mask => mask && {...mask, contact:mask.contact && {...mask.contact}};

export function prepareFlightShadow(request, signal, Job = globalThis.Worker) {
  if (signal?.aborted) return null;
  const key = JSON.stringify(request);
  if (flightShadows.has(key)) return copyMask(flightShadows.get(key));
  if (typeof Job !== 'function') return null;
  return new Promise(resolve => {
    let worker, settled = false;
    const finish = mask => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
      }
      if (mask && !signal?.aborted) {
        if (flightShadows.size >= 4) flightShadows.delete(flightShadows.keys().next().value);
        flightShadows.set(key,mask);
        resolve(copyMask(mask));
      } else resolve(null);
    };
    const abort = () => finish(null);
    try {
      worker = new Job(new URL('./drone_shadow_worker.js', import.meta.url), {type:'module'});
      worker.onmessage = event => finish(event.data);
      worker.onerror = event => {event.preventDefault(); abort();};
      worker.onmessageerror = abort;
      signal?.addEventListener('abort', abort, {once:true});
      worker.postMessage(request);
    } catch {abort();}
  });
}

export const SHADOW_LIGHT = Object.freeze({
  sunRadius: .00465,     // the sun's disc, half its width in radians: an edge is this wide for each metre the light has to go
  cloudRadius: .12,      // and under full cloud the light comes from this much of the sky
  overhead: .8,          // how far full cloud brings the light round to straight overhead
  faint: .1, dark: .38,  // how dark the shadow is with no direct light, and how much darker with all of it
  least: .05,            // the light this near to lying along the ground casts no shadow worth drawing
  sharpest: .12,         // the edge is never quite hard: this much of the first softer copy always
  thin: .22,             // an airframe's depth against its span: its shadow is never thinner than this makes it
});

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// The light a shadow is cast by, from the scene's look (scene_look.js lookParameters): where it
// comes from (east, north, up), how much of it is direct, and how dark the shadow is at its darkest.
export function shadowLight(parameters, settings = SHADOW_LIGHT) {
  const vector = parameters?.light?.vector;
  const usable = Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite) && Math.hypot(...vector) > 0;
  const from = usable ? vector : [.45, -.55, .7];
  const cloud = Number(parameters?.cloud?.shadow), daylight = Number(parameters?.tones?.daylight);
  // Legacy looks expose only cloud shadow. New ones also include dusk.
  const direct = Number.isFinite(parameters?.light?.direct) ? clamp(parameters.light.direct,0,1)
    : Number.isFinite(cloud) ? clamp(cloud / .34, 0, 1) : 1;
  const day = Number.isFinite(daylight) ? clamp(daylight, 0, 1) : 1;
  // Under cloud what light there is comes from all over the sky: the shadow moves in under the aircraft.
  const lean = (1 - direct) * settings.overhead, length = Math.hypot(...from);
  const mixed = [from[0] / length * (1 - lean), from[1] / length * (1 - lean), from[2] / length * (1 - lean) + lean];
  const mixedLength = Math.hypot(...mixed) || 1;
  return {vector: mixed.map(value => value / mixedLength), direct,
    darkness: settings.faint + settings.dark * direct * (.35 + .65 * day),
    radius: settings.sunRadius + settings.cloudRadius * (1 - direct)};
}

// Where a flat figure lying in the aircraft's own level plane falls on the ground. All in one frame
// of the caller's choosing, three numbers each:
//   figure   {at, forward, left}: a point of the figure and the aircraft's nose-ward and left-ward
//            directions (unit lengths)
//   light    towards the light (unit length)
//   ground   {point, normal}: the ground as a plane there (normal of unit length, up)
// Returns {centre, forward, left, distance}: where `at` lands, what a metre of the figure nose-ward
// and left-ward becomes on the ground, and how far the light travels from the figure to get there.
// Nothing when the light lies along the ground or comes from under it, or the figure is under it.
export function castOnGround(figure, light, ground, settings = SHADOW_LIGHT) {
  const facing = dot(light, ground.normal);
  if (!(facing > settings.least)) return null;
  const above = (figure.at[0] - ground.point[0]) * ground.normal[0] + (figure.at[1] - ground.point[1]) * ground.normal[1] +
    (figure.at[2] - ground.point[2]) * ground.normal[2];
  if (!(above > -1)) return null;
  const drop = Math.max(0, above) / facing;
  const along = vector => {
    const k = dot(vector, ground.normal) / facing;
    return [vector[0] - light[0] * k, vector[1] - light[1] * k, vector[2] - light[2] * k];
  };
  let forward = along(figure.forward), left = along(figure.left);
  // The figure is flat and the aircraft is not: a flat thing seen edge on by the light casts a line,
  // where the aircraft still casts its body (a quadcopter pitched hard down, flying away from a low
  // sun). So what the figure becomes on the ground is kept from getting thinner, the narrow way,
  // than the airframe's own depth would be drawn out to there.
  const n = ground.normal, seed = Math.abs(n[0]) < .9 ? [1, 0, 0] : [0, 1, 0], lean = dot(seed, n);
  let e1 = [seed[0] - n[0] * lean, seed[1] - n[1] * lean, seed[2] - n[2] * lean];
  const e1Length = Math.hypot(...e1);
  e1 = e1.map(value => value / e1Length);
  const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
  const [a, b, c, d] = thickened(dot(forward, e1), dot(left, e1), dot(forward, e2), dot(left, e2), settings.thin / facing);
  forward = [e1[0] * a + e2[0] * c, e1[1] * a + e2[1] * c, e1[2] * a + e2[2] * c];
  left = [e1[0] * b + e2[0] * d, e1[1] * b + e2[1] * d, e1[2] * b + e2[2] * d];
  // A figure a hair under the plane (an aircraft settled into soft ground) is put on it, not dropped.
  const lift = Math.min(0, above);
  return {
    centre: [figure.at[0] - light[0] * drop - ground.normal[0] * lift, figure.at[1] - light[1] * drop - ground.normal[1] * lift,
      figure.at[2] - light[2] * drop - ground.normal[2] * lift],
    forward, left, distance: drop,
  };
}

// A flat map of the plane, [[a, b], [c, d]], with its narrower stretch kept at `least` or more (and
// no more than its wider one). The map is a turn, a stretch along two square directions, and a turn:
// only the smaller stretch is touched, on whichever side of nothing it already was.
export function thickened(a, b, c, d, least) {
  const e = (a + d) / 2, f = (a - d) / 2, g = (c + b) / 2, h = (c - b) / 2;
  const q = Math.hypot(e, h), r = Math.hypot(f, g), wide = q + r, narrow = q - r;
  const floor = Math.min(least, wide);
  if (!(Math.abs(narrow) < floor)) return [a, b, c, d];
  const first = Math.atan2(g, f), second = Math.atan2(h, e), outer = (second + first) / 2, inner = (second - first) / 2;
  const kept = narrow < 0 ? -floor : floor;
  const co = Math.cos(outer), so = Math.sin(outer), ci = Math.cos(inner), si = Math.sin(inner);
  return [wide * co * ci - kept * so * si, -wide * co * si - kept * so * ci, wide * so * ci + kept * co * si, -wide * so * si + kept * co * ci];
}

// The unit rectangle of the shadow picture on a level ground at `up` (east, north, up), written into `m` as a column-major
// matrix, and how soft and how much of it is drawn. `at` is the model's origin and `axes` its nose-ward, left-ward and
// upward directions (unit lengths). Nothing when no shadow falls there.
export function outlineOnGround(mask, {at, axes: [forward, left, above]}, light, up, m) {
  const [ahead, aside] = mask.centreM, height = mask.heightM;
  const middle = [0, 1, 2].map(k => at[k] + forward[k] * ahead + left[k] * aside + above[k] * height);
  const cast = castOnGround({at: middle, forward, left}, light.vector, {point: [middle[0], middle[1], up], normal: [0, 0, 1]});
  if (!cast) return null;
  const {forward: along, left: across, centre, distance} = cast, side = mask.extentM;
  if (!(Math.abs(along[0] * across[1] - along[1] * across[0]) > 1e-3)) return null;
  m[0] = along[0] * side; m[1] = along[1] * side; m[2] = 0; m[3] = 0;
  m[4] = across[0] * side; m[5] = across[1] * side; m[6] = 0; m[7] = 0;
  m[8] = 0; m[9] = 0; m[10] = 1; m[11] = 0;
  m[12] = centre[0]; m[13] = centre[1]; m[14] = up; m[15] = 1;
  return softness(distance, mask, light);
}

// How soft and how dark the shadow is drawn: `level` 0 (the outline) to 2 (its softest copy) and
// `gain`, less than 1 once the edge is wider than the softest copy can show (the same shade spread
// over more ground). `mask` is planformMask's; `light` is shadowLight's.
export function softness(distanceM, mask, light, settings = SHADOW_LIGHT) {
  const edge = Math.max(0, distanceM) * (light?.radius ?? settings.sunRadius) * 2;
  const [first, second] = mask.softerM;
  if (edge <= first) return {level: Math.max(settings.sharpest, edge / first), gain: 1};
  if (edge <= second) return {level: 1 + (edge - first) / (second - first), gain: 1};
  return {level: 2, gain: (second / edge) ** 2};
}

// ---- drawn

const TYPE = 'AeroDTAircraftShadow';
const SOURCE = `
czm_material czm_getMaterial(czm_materialInput materialInput)
{
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec3 copies = texture(outline, materialInput.st).rgb;
  float cover = softM.x < 1.0 ? mix(copies.r, copies.g, softM.x) : mix(copies.g, copies.b, softM.x - 1.0);
  material.diffuse = shade.rgb;
  material.alpha = clamp(cover * softM.y, 0.0, 1.0);
  return material;
}`;
// The same on a roof deck of the operations map: nothing of it hangs in the air past the deck's edge. Each `edge` is one
// side of the deck in the picture's own coordinates: (x, y) the way in, z the way in from its corner, and w 1 for a side
// that is there, all in metres. One vector each: a list or a matrix does not survive Cesium's copy of the fabric for the
// next shadow.
export const DECK_EDGES = Object.freeze(Array.from({length: 8}, (_, i) => `edge${i}`));
const DECK_SOURCE = SOURCE.replace('  material.diffuse', `  vec4 edges[8] = vec4[8](${DECK_EDGES});
  for (int side = 0; side < 8; side++) {
    if (edges[side].w > 0.0) cover *= smoothstep(0.0, .12, dot(edges[side].xy, materialInput.st - .5) + edges[side].z);
  }
  material.diffuse`);
// The shadow is drawn this share of the way from the ground to the eye nearer than it lies. It
// stays where it is on the screen and is not lost under ground drawn a little coarser than the
// ground it was measured on.
const TOWARD_EYE = .003;

// One viewer's shadow: a rectangle with the outline on it. `document` makes the outline's canvas.
export class AircraftShadow {
  constructor(C, viewer, {document = globalThis.document, deck = false} = {}) {
    Object.assign(this, {C, viewer, document});
    this.material = new C.Material({translucent: true, fabric: {type: deck ? TYPE + 'OnDeck' : TYPE, source: deck ? DECK_SOURCE : SOURCE, uniforms: {
      ...(deck ? Object.fromEntries(DECK_EDGES.map(key => [key, new C.Cartesian4(0, 0, 0, 0)])) : {}),
      outline: C.Material.DefaultImageId,
      // How soft (x: 0 the outline, 2 its softest copy) and how dark (y).
      softM: new C.Cartesian3(0, 0, 0),
      // Shade is what is left of the light: a little of the sky's blue.
      shade: new C.Color(.035, .05, .07, 1),
    }}});
    const corners = new Float64Array([-.5, -.5, 0, .5, -.5, 0, .5, .5, 0, -.5, .5, 0]);
    const geometry = new C.Geometry({attributes: {
      position: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: corners}),
      normal: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 3,
        values: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])}),
      st: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 2,
        values: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])}),
    }, indices: new Uint16Array([0, 1, 2, 0, 2, 3]), primitiveType: C.PrimitiveType.TRIANGLES,
    boundingSphere: new C.BoundingSphere(new C.Cartesian3(0, 0, 0), .75)});
    this.primitive = viewer.scene.primitives.add(new C.Primitive({
      geometryInstances: new C.GeometryInstance({geometry}),
      appearance: new C.MaterialAppearance({material: this.material, translucent: true, closed: false, flat: true, faceForward: false,
        materialSupport: C.MaterialAppearance.MaterialSupport.TEXTURED,
        renderState: {blending: C.BlendingState.ALPHA_BLEND, depthTest: {enabled: true}, depthMask: false, cull: {enabled: false}}}),
      // 3D only: a primitive that may be drawn flat also projects its bounds to 2D whenever its matrix
      // changes, which this one's does every frame. Its matrix shears, so it is not culled by a sphere.
      asynchronous: false, allowPicking: false, allow3DOnly: true, cull: false, show: false, compressVertices: false,
      modelMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY),
    }));
    this.mask = null;
  }

  // The outline to draw (planformMask's), or nothing to draw none.
  setMask(mask) {
    this.mask = mask ?? null;
    if (!mask) {this.primitive.show = false; return;}
    const canvas = this.document.createElement('canvas');
    canvas.width = canvas.height = mask.size;
    canvas.getContext('2d').putImageData(new ImageData(mask.pixels, mask.size, mask.size), 0, 0);
    this.material.uniforms.outline = canvas;
  }

  // Put the shadow where `matrix` (a Matrix4: the unit rectangle to the world) says, drawn `level`
  // soft and `darkness` dark. Before this viewer's picture, after its camera is set.
  place(matrix, level, darkness) {
    const {C, primitive} = this;
    if (!this.mask || !(darkness > .004)) {primitive.show = false; return;}
    C.Matrix4.clone(matrix, primitive.modelMatrix);
    // A little towards this viewer's eye (see TOWARD_EYE).
    const m = primitive.modelMatrix, eye = this.viewer.camera.positionWC;
    m[12] += (eye.x - m[12]) * TOWARD_EYE; m[13] += (eye.y - m[13]) * TOWARD_EYE; m[14] += (eye.z - m[14]) * TOWARD_EYE;
    this.material.uniforms.softM.x = level;
    this.material.uniforms.softM.y = darkness;
    primitive.show = true;
  }

  hide() { this.primitive.show = false; }

  destroy() {
    if (!this.viewer.isDestroyed?.()) this.viewer.scene.primitives.remove(this.primitive);
  }
}
