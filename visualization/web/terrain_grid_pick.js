// Where a ray meets the ground, asked of the few triangles it can meet.
//
// `globe.getHeight` and `globe.pick` send a ray through the tile's triangles (Cesium 1.143, TerrainPicker). The first
// rays into a tile are tried against all 8,192 of them, every corner unpacked again for every triangle that has it,
// while a worker sorts the triangles into a tree one level at a time. The map asks several times a frame (the ground
// scale, the steps of the camera, the clearance under it, the far districts, a hundred of them a frame), and while the
// camera turns every tile it asks is a new one. Measured 2026-12-28 turning over Jamsil for the first time: 7.5 ms of
// every frame on a fast desktop and 15 ms on an office laptop, up to 80 ms in one frame, and the garbage after it.
//
// The ground this app draws is a regular grid of heights (HeightmapTerrainData, 65 by 65: local_terrain_provider.js),
// and its two triangles over any place are known by their number. So the ray is followed through the tile only while it
// is between the tile's lowest and highest ground, cell by cell, and tried against the triangles of those cells with
// the engine's own test: one cell for a height, a dozen for a look at the ground. Where the ray comes in over the edge
// of a tile, the skirt that closes the seam to its neighbour there is tried as well. The answer is the engine's own,
// from the same triangles; there is no tree to sort and nothing is sent to a worker.
//
// What is not such a grid keeps the engine's way: another terrain, the makeshift ground under a tile still loading,
// 2D, an exaggerated ground. A look that finds no ground although it is pointed at the Earth is asked of the engine
// once more.
//
// Display only. Revalidate against the Cesium source when upgrading (TerrainMesh.pick, TerrainProvider's regular grid
// and skirt indices, Globe.pickWorldCoordinates).

// How far a triangle's edge may leave the line of latitude or longitude it follows, and a corner its place, in cells.
const EDGE = 0.05;
// Metres the ray is followed above the highest and below the lowest ground (and the rounding of a tile's corners,
// which are kept as 32-bit distances from its middle, for the widest tiles).
const MARGIN = 0.05, ROUNDING = 2e-7;
const EARTH = 6378137;

export function installGridPick(C) {
  const mesh = C?.TerrainMesh?.prototype, whole = mesh?.pick, globe = C?.Globe?.prototype, look = globe?.pickWorldCoordinates;
  const meets = C?.IntersectionTests?.rayTriangleParametric, ellipsoid = C?.Ellipsoid?.WGS84;
  if (typeof whole !== 'function' || typeof meets !== 'function' || typeof ellipsoid?.cartesianToCartographic !== 'function'
    || !C.Cartesian3 || !C.Cartographic || typeof C.Ray?.getPoint !== 'function' || !C.SceneMode) return null;
  if (mesh.aerodtGridPick) return mesh.aerodtGridPick;
  const {Cartesian3, Cartographic, Ray} = C, flat3D = C.SceneMode.SCENE3D;
  const stats = {grid: 0, engine: 0, cells: 0, misses: 0, again: 0};
  const corners = [new Cartesian3(), new Cartesian3(), new Cartesian3(), new Cartesian3()];
  const point = new Cartesian3(), place = new Cartographic();
  let off = false;          // while the engine is asked again about a look that found nothing

  // The grid a mesh was made of, or null when it is not one whose triangles can be named.
  function gridOf(m) {
    if (m.aerodtGrid !== undefined) return m.aerodtGrid;
    m.aerodtGrid = null;
    const side = Math.sqrt(m.vertexCountWithoutSkirts), r = m.rectangle, i = m.indices, cells = side - 1;
    if (!Number.isInteger(side) || side < 3 || !i || !r || !(r.east > r.west) || !(r.north > r.south)
      || m.indexCountWithoutSkirts !== cells * cells * 6 || typeof m.encoding?.decodePosition !== 'function') return null;
    const last = m.indexCountWithoutSkirts - 6, far = side * (side - 2) + side - 2;
    for (const [at, first] of [[0, 0], [last, far]]) {
      if (i[at] !== first || i[at + 1] !== first + side || i[at + 2] !== first + 1
        || i[at + 3] !== first + 1 || i[at + 4] !== first + side || i[at + 5] !== first + side + 1) return null;
    }
    const grid = {side, cells, west: r.west, north: r.north, column: (r.east - r.west) / cells, row: (r.north - r.south) / cells, skirts: 0};
    // Rows and columns lie evenly in longitude and latitude (they do not in a Mercator tile).
    const middle = Math.floor(side / 2);
    for (const [column, row] of [[0, 0], [middle, middle], [cells, middle], [cells, cells]]) {
      const at = position(ellipsoid.cartesianToCartographic(m.encoding.decodePosition(m.vertices, row * side + column, point), place), grid);
      if (!at || Math.abs(at[0] - column) > EDGE || Math.abs(at[1] - row) > EDGE) return null;
    }
    const wide = grid.column * EARTH * Math.cos((r.north + r.south) / 2), high = grid.row * EARTH;
    grid.metres = Math.max(1, Math.min(wide, high));
    grid.margin = MARGIN + cells * Math.max(wide, high) * ROUNDING;
    // The middle of a triangle lies this far under the curve of the Earth between its corners.
    grid.sag = (wide * wide + high * high) / (8 * EARTH);
    // The skirts: round the west side (from the south), the south (from the east), the east (from the north) and the
    // north (from the west), two triangles to a cell, hanging from the edge's own corners.
    if (i.length === m.indexCountWithoutSkirts + 4 * cells * 6
      && i[m.indexCountWithoutSkirts] === side * cells && i[m.indexCountWithoutSkirts + 1] === side * (cells - 1)
      && i[m.indexCountWithoutSkirts + 2] === side * side && i[i.length - 5] === cells) grid.skirts = m.indexCountWithoutSkirts;
    return m.aerodtGrid = grid;
  }
  function position(at, grid) {
    if (!at) return null;
    let longitude = at.longitude - grid.west;
    if (longitude > 2 * Math.PI - .01) longitude -= 2 * Math.PI;
    else if (longitude < -Math.PI) longitude += 2 * Math.PI;
    return [longitude / grid.column, (grid.north - at.latitude) / grid.row];
  }
  // Where the ray's line enters and leaves the surface `height` metres over the ellipsoid, or null.
  function shell(ray, height) {
    const radii = ellipsoid.radii, x = 1 / (radii.x + height), y = 1 / (radii.y + height), z = 1 / (radii.z + height);
    const {origin: o, direction: d} = ray;
    const ox = o.x * x, oy = o.y * y, oz = o.z * z, dx = d.x * x, dy = d.y * y, dz = d.z * z;
    const a = dx * dx + dy * dy + dz * dz, b = ox * dx + oy * dy + oz * dz, c = ox * ox + oy * oy + oz * oz - 1, under = b * b - a * c;
    if (!(under >= 0) || !(a > 0)) return null;
    const root = Math.sqrt(under);
    // The larger of the two roots is worked out first, and the other from it: no difference of near-equal numbers.
    const q = b > 0 ? -b - root : root - b;
    if (q === 0) return [0, 0];
    const one = q / a, two = c / q;
    return one < two ? [one, two] : [two, one];
  }
  // Where the ray is inside the ball round the tile, let out by a cell so that it comes in over an edge.
  function sphere(ray, m, grid) {
    const s = m.boundingSphere3D;
    if (!s) return [-Infinity, Infinity];
    const {origin: o, direction: d} = ray, x = o.x - s.center.x, y = o.y - s.center.y, z = o.z - s.center.z;
    const b = x * d.x + y * d.y + z * d.z, c = x * x + y * y + z * z - (s.radius + grid.metres) ** 2, under = b * b - c;
    if (!(under >= 0)) return null;
    const root = Math.sqrt(under);
    return [-b - root, root - b];
  }
  // The nearest place where the ray meets a triangle of one cell.
  function cell(m, grid, column, row, ray, cull) {
    const {side} = grid, first = row * side + column, buffer = m.vertices, e = m.encoding;
    const a = e.decodePosition(buffer, first, corners[0]), b = e.decodePosition(buffer, first + side, corners[1]);
    const c = e.decodePosition(buffer, first + 1, corners[2]), d = e.decodePosition(buffer, first + side + 1, corners[3]);
    stats.cells++;
    const one = meets(ray, a, b, c, cull), two = meets(ray, c, b, d, cull);
    const near = one !== undefined && one >= 0 ? one : Infinity;
    return two !== undefined && two >= 0 && two < near ? two : near;
  }
  // The nearest place where the ray meets the skirt hanging from cell `k` of one side (0 west, 1 south, 2 east, 3 north).
  function hanging(m, grid, sideOf, k, ray, cull) {
    let near = Infinity;
    const {cells, skirts} = grid, i = m.indices, e = m.encoding, buffer = m.vertices;
    for (let cellOf = Math.max(0, Math.floor(k - EDGE)); cellOf <= Math.min(cells - 1, Math.floor(k + EDGE)); cellOf++) {
      const at = skirts + 6 * (sideOf * cells + (sideOf < 2 ? cells - 1 - cellOf : cellOf));
      for (const first of [at, at + 3]) {
        const t = meets(ray, e.decodePosition(buffer, i[first], corners[0]), e.decodePosition(buffer, i[first + 1], corners[1]), e.decodePosition(buffer, i[first + 2], corners[2]), cull);
        if (t !== undefined && t >= 0 && t < near) near = t;
      }
    }
    return near;
  }
  // The skirts under the edges the ray goes over between two places of the grid.
  function seam(m, grid, before, now, ray, cull) {
    const {cells} = grid;
    let near = Infinity;
    for (const [axis, line, sideOf] of [[0, 0, 0], [1, cells, 1], [0, cells, 2], [1, 0, 3]]) {
      const a = before[axis] - line, b = now[axis] - line;
      if (a > EDGE && b > EDGE || a < -EDGE && b < -EDGE) continue;
      const along = a === b ? 0 : Math.max(0, Math.min(1, a / (a - b))), k = before[1 - axis] + (now[1 - axis] - before[1 - axis]) * along;
      if (k < -EDGE || k > cells + EDGE) continue;
      near = Math.min(near, hanging(m, grid, sideOf, k, ray, cull));
    }
    return near;
  }
  // Along one stretch of the ray, from `from` to `to` metres.
  function follow(m, grid, ray, cull, from, to) {
    const last = grid.side - 2, steps = Math.max(1, Math.ceil((to - from) / grid.metres));
    let best = Infinity, before = position(ellipsoid.cartesianToCartographic(Ray.getPoint(ray, from, point), place), grid);
    for (let k = 1; k <= steps; k++) {
      const until = k === steps ? to : from + (to - from) * k / steps;
      const now = position(ellipsoid.cartesianToCartographic(Ray.getPoint(ray, until, point), place), grid);
      if (before && now) {
        const west = Math.max(0, Math.floor(Math.min(before[0], now[0]) - EDGE)), east = Math.min(last, Math.floor(Math.max(before[0], now[0]) + EDGE));
        const north = Math.max(0, Math.floor(Math.min(before[1], now[1]) - EDGE)), south = Math.min(last, Math.floor(Math.max(before[1], now[1]) + EDGE));
        for (let row = north; row <= south; row++) for (let column = west; column <= east; column++) {
          const t = cell(m, grid, column, row, ray, cull);
          if (t < best) best = t;
        }
        if (grid.skirts) {
          // Met only beyond this stretch, a skirt hangs behind the neighbour's ground (through).
          const hung = seam(m, grid, before, now, ray, cull);
          if (hung < best && hung <= to + grid.margin) best = hung;
        }
        // A cell beside the ray's own may be met further on: only what is met by now is sure to be the first.
        if (best <= until + grid.margin) return best;
      }
      before = now;
    }
    return best;
  }
  function through(m, grid, ray, cull) {
    const upper = shell(ray, m.maximumHeight + grid.margin), inside = upper && sphere(ray, m, grid);
    if (!inside) return Infinity;
    const from = Math.max(0, upper[0], inside[0]), to = Math.min(upper[1], inside[1]);
    if (!(to >= from)) return Infinity;
    const lower = shell(ray, m.minimumHeight - grid.sag - grid.margin);
    if (!lower) return follow(m, grid, ray, cull, from, to);
    // Down to the lowest ground, and (a ray from below, which is how a height is asked) up from it. A skirt is met
    // only above the tile's lowest ground, as in the engine's tree: under that the neighbour's own ground is in front.
    if (lower[0] >= from) {
      const near = follow(m, grid, ray, cull, from, Math.min(to, lower[0]));
      if (near !== Infinity) return near;
    }
    return lower[1] <= to ? follow(m, grid, ray, cull, Math.max(from, lower[1]), to) : Infinity;
  }
  mesh.pick = function (ray, cull, mode, projection) {
    const grid = !off && mode === flat3D && this.encoding?.exaggeration === 1 && Number.isFinite(this.minimumHeight) ? gridOf(this) : null;
    if (!grid) {stats.engine++; return whole.call(this, ray, cull, mode, projection);}
    stats.grid++;
    const t = through(this, grid, ray, cull);
    if (t === Infinity) {stats.misses++; return undefined;}
    return Ray.getPoint(ray, t);
  };
  if (typeof look === 'function') globe.pickWorldCoordinates = function (ray, scene, cull, result) {
    const before = stats.misses, hit = look.call(this, ray, scene, cull, result);
    if (hit !== undefined || off || stats.misses === before) return hit;
    const earth = shell(ray, 0);
    if (!earth || earth[1] < 0) return hit;
    stats.again++; off = true;
    try {return look.call(this, ray, scene, cull, result);} finally {off = false;}
  };
  return mesh.aerodtGridPick = {stats, whole, look,
    // For a check against the engine: its own answer to the same question.
    engine(run) {const was = off; off = true; try {return run();} finally {off = was;}},
    uninstall() {mesh.pick = whole; if (typeof look === 'function') globe.pickWorldCoordinates = look; delete mesh.aerodtGridPick;}};
}
