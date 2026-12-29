// Which way the ground faces, told to the globe with each tile of the packaged terrain.
//
// The packaged terrain is a grid of heights, and the engine's mesh of such a grid carries no normals: the
// hills were drawn without a lit and a shaded side, and a slope worked out in the shader is flat over each
// triangle, a hill cut from paper. Here each vertex is given the lie of the ground round it, from the tile's
// own heights, in the place the engine keeps for a normal (TerrainEncoding.hasVertexNormals). Tiles the
// engine makes from their parent, once the grid has no finer level, take the parent's lie between its
// vertices: worked out from their own heights it would be the parent's triangles again.
//
// Such a tile holds nothing its parent has not. The engine lays the whole grid over it all the same, four times the
// triangles at every level for the very same surface, until there were as many triangles as pixels, and a graphics
// card works out each triangle in blocks of four pixels. It is given the parent's own corners over its quarter.
//
// `hasVertexNormals` of the provider stays false: the engine's own lighting of vertices is left off, and only
// a shader that asks for the normal is any different (ground_surface.js).
const RADIUS_M = 6378137;
// A tile is never left with fewer corners to a side than this.
export const FEWEST_CORNERS = 5;
// Kept for every tile that has a mesh, for the tiles made from it: in whole steps of 1/8000, half the room.
export const TILT_STEPS = 8000;
const kept = value => Math.max(-32767, Math.min(32767, Math.round(value)));
const wraps = new WeakSet();

// Rise per metre (times TILT_STEPS) towards the east and the north at every point of a grid, north row first. The
// point's eight neighbours decide, so one odd height does not make a facet. Two numbers a point.
export function groundTilts(heights, width, height, eastM, northM, out = new Int16Array(width * height * 2)) {
  const at = (row, col) => heights[row * width + col];
  for (let row = 0; row < height; row++) {
    const above = Math.max(0, row - 1), below = Math.min(height - 1, row + 1), high = (below - above) * northM;
    for (let col = 0; col < width; col++) {
      const left = Math.max(0, col - 1), right = Math.min(width - 1, col + 1), wide = (right - left) * eastM;
      const i = (row * width + col) * 2;
      out[i] = kept(TILT_STEPS * (at(above, right) + 2 * at(row, right) + at(below, right) - at(above, left) - 2 * at(row, left) - at(below, left)) / (4 * wide));
      out[i + 1] = kept(TILT_STEPS * (at(above, left) + 2 * at(above, col) + at(above, right) - at(below, left) - 2 * at(below, col) - at(below, right)) / (4 * high));
    }
  }
  return out;
}

// The lie of a quarter of a tile, taken from the whole tile's. `east`, `north`: which quarter (0 or 1).
export function childTilts(tilts, width, height, east, north) {
  const out = new Int16Array(width * height * 2);
  for (let row = 0; row < height; row++) {
    const y = (row / 2) + (north ? 0 : (height - 1) / 2), r = Math.min(height - 2, Math.floor(y)), fy = y - r;
    for (let col = 0; col < width; col++) {
      const x = (col / 2) + (east ? (width - 1) / 2 : 0), c = Math.min(width - 2, Math.floor(x)), fx = x - c;
      const a = (r * width + c) * 2, b = a + width * 2, i = (row * width + col) * 2;
      for (let k = 0; k < 2; k++) {
        out[i + k] = kept((tilts[a + k] * (1 - fx) + tilts[a + 2 + k] * fx) * (1 - fy) + (tilts[b + k] * (1 - fx) + tilts[b + 2 + k] * fx) * fy);
      }
    }
  }
  return out;
}

// How many corners to a side the quarter of a grid has when it keeps the grid's own, or 0 where it would be too few.
export function quarterSide(side) {
  const own = (side - 1) / 2 + 1;
  return Number.isInteger(own) && own >= FEWEST_CORNERS ? own : 0;
}

// `values` of a quarter of a grid at the grid's own corners, `each` numbers a corner. `east`, `north`: which quarter (0 or 1).
export function quarterOf(read, width, height, east, north, out, each = 1) {
  const wide = quarterSide(width), high = quarterSide(height), left = east ? wide - 1 : 0, top = north ? 0 : high - 1;
  for (let row = 0; row < high; row++) for (let col = 0; col < wide; col++) {
    const from = (top + row) * width + left + col, to = row * wide + col;
    for (let k = 0; k < each; k++) out[to * each + k] = read(from * each + k);
  }
  return out;
}

// The tile made from a quarter of `data`, with the corners that are there, or null where the engine's own way is taken.
function quarterTile(C, data, east, north) {
  const mesh = data._mesh, encoding = mesh?.encoding, width = data._width, height = data._height, wide = quarterSide(width), high = quarterSide(height);
  const {heightScale = 1, heightOffset = 0, stride = 1, elementsPerHeight = 1} = data._structure ?? {};
  if (!wide || !high || typeof encoding?.decodeHeight !== 'function' || !mesh.vertices || heightScale !== 1 || heightOffset !== 0 || stride !== 1 || elementsPerHeight !== 1) return null;
  const heights = quarterOf(i => encoding.decodeHeight(mesh.vertices, i), width, height, east, north, new Float32Array(wide * high));
  if (!heights.every(Number.isFinite)) return null;
  return new C.HeightmapTerrainData({buffer: heights, width: wide, height: high, childTileMask: 0, structure: data._structure, createdByUpsampling: true});
}

// A direction in the two bytes the engine reads a normal from (AttributeCompression.octEncodeFloat).
function packed(x, y, z) {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let u = x / sum, v = y / sum;
  if (z < 0) {
    const was = u;
    u = (1 - Math.abs(v)) * (was < 0 ? -1 : 1);
    v = (1 - Math.abs(was)) * (v < 0 ? -1 : 1);
  }
  return 256 * Math.round((u * .5 + .5) * 255) + Math.round((v * .5 + .5) * 255);
}

// The mesh with the lie of the ground in it. Its skirt takes that of the edge it hangs from.
export function layTilts(C, mesh, tilts, width, height, rectangle) {
  const encoding = mesh?.encoding, before = mesh?.vertices, from = mesh?.stride;
  if (!encoding || encoding.hasVertexNormals || encoding.hasGeodeticSurfaceNormals || typeof encoding._calculateStrideAndOffsets !== 'function' ||
      typeof encoding.decodeTextureCoordinates !== 'function' || encoding.stride !== from || !(before?.length >= width * height * from)) return false;
  const count = before.length / from, coordinates = new C.Cartesian2();
  // Where a skirt's vertices belong is read from their place on the tile, while the mesh is still as it was.
  const rows = new Uint16Array(count - width * height), cols = new Uint16Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    encoding.decodeTextureCoordinates(before, width * height + i, coordinates);
    cols[i] = Math.min(width - 1, Math.max(0, Math.round(coordinates.x * (width - 1))));
    rows[i] = Math.min(height - 1, Math.max(0, Math.round((1 - coordinates.y) * (height - 1))));
  }
  encoding.hasVertexNormals = true;
  encoding._calculateStrideAndOffsets();
  const to = encoding.stride, place = encoding._offsetVertexNormal, after = new Float32Array(count * to);
  const eastward = Array.from({length: width}, (_, col) => {
    const longitude = rectangle.west + (rectangle.east - rectangle.west) * col / (width - 1);
    return [Math.cos(longitude), Math.sin(longitude)];
  });
  const normals = new Float32Array(width * height);
  for (let row = 0; row < height; row++) {
    const latitude = rectangle.north - (rectangle.north - rectangle.south) * row / (height - 1), cosLat = Math.cos(latitude), sinLat = Math.sin(latitude);
    for (let col = 0; col < width; col++) {
      const [cosLon, sinLon] = eastward[col], i = row * width + col, e = -tilts[i * 2] / TILT_STEPS, n = -tilts[i * 2 + 1] / TILT_STEPS, length = Math.hypot(e, n, 1);
      normals[i] = packed((-sinLon * e - sinLat * cosLon * n + cosLat * cosLon) / length,
        (cosLon * e - sinLat * sinLon * n + cosLat * sinLon) / length, (cosLat * n + sinLat) / length);
    }
  }
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < from; k++) after[i * to + k] = before[i * from + k];
    const at = i < width * height ? i : rows[i - width * height] * width + cols[i - width * height];
    after[i * to + place] = normals[at];
  }
  mesh.vertices = after;
  mesh.stride = to;
  // The engine's own search for the ground under a ray holds on to the vertices it was made with.
  mesh.updateExaggeration?.();
  return true;
}

// `data` (HeightmapTerrainData) gives its mesh, and those of the tiles made from it, with the lie of the ground.
// `tilts` is known for a tile made from its parent. Anything unexpected leaves the engine's own mesh.
export function withRelief(C, data, {tilts = null} = {}) {
  if (!data || typeof data.createMesh !== 'function' || wraps.has(data)) return data;
  wraps.add(data);
  const createMesh = data.createMesh, upsample = data.upsample, width = data._width, height = data._height;
  let lie = tilts;
  data.createMesh = function (options) {
    const heights = this._buffer, made = createMesh.call(this, options);
    if (!made?.then) return made;
    return made.then(mesh => {
      try {
        const rectangle = options.tilingScheme.tileXYToRectangle(options.x, options.y, options.level);
        if (!lie && heights?.length === width * height) {
          const middle = (rectangle.north + rectangle.south) / 2;
          lie = groundTilts(heights, width, height, (rectangle.east - rectangle.west) / (width - 1) * RADIUS_M * Math.cos(middle),
            (rectangle.north - rectangle.south) / (height - 1) * RADIUS_M);
        }
        if (lie) layTilts(C, mesh, lie, width, height, rectangle);
      } catch {}   // the ground is then drawn without relief, as before
      return mesh;
    });
  };
  if (typeof upsample === 'function') data.upsample = function (scheme, x, y, level, childX, childY, childLevel) {
    // The scheme counts its rows from the north.
    const east = childX % 2, north = 1 - childY % 2;
    let own = null;
    try {own = childLevel - level === 1 ? quarterTile(C, this, east, north) : null;} catch {}
    if (own) {
      const tilts = lie && quarterOf(i => lie[i], width, height, east, north, new Int16Array(own._width * own._height * 2), 2);
      return Promise.resolve(withRelief(C, own, {tilts}));
    }
    const made = upsample.call(this, scheme, x, y, level, childX, childY, childLevel);
    return made?.then ? made.then(child => withRelief(C, child, {tilts: lie && childTilts(lie, width, height, east, north)})) : made;
  };
  return data;
}
