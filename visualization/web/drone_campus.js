export const CAMPUS_GROUND_COLOR = '#718463';

const TAU = Math.PI * 2;
const SURFACES = {
  woodland: '#687853', park: '#788961', sports: '#778e63', plaza: '#b9b7ad',
  planter: '#738255', water: '#567c79',
};
const PATHS = {
  road: ['#979990', '#666c68'],
  avenue: ['#a5a499', '#626866'],
  service: ['#a29e91', '#76786e'],
  walk: ['#a39c8a', '#b4aea0'],
  plaza: ['#9b9a93', '#b7b5aa'],
  trail: ['#938c72', '#a59c83'],
  steps: ['#92928b', '#b4b0a3'],
};
const WINDOWS = ['#4a6168', '#536974', '#5e727a', '#64777f'];
const TREE_CROWNS = [
  ['#4c653f', '#587447', '#698451', '#788f5c'],
  ['#4e6949', '#5d7651', '#6b8355', '#7d9662'],
  ['#546b39', '#657c45', '#75894c', '#829856'],
];

const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const interpolate = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const shift = ([north, east], [dn, de], amount) => [north + dn * amount, east + de * amount];
const above = ([north, east], up) => [north, east, up];

function circularRing(center, radius, segments) {
  return Array.from({length: segments}, (_, index) => {
    const angle = index * TAU / segments;
    return shift(center, [Math.sin(angle), Math.cos(angle)], radius);
  });
}

// Same local true-north frame for terrain, the solid building footprints and flight.
// One primitive per static layer keeps the two live views independent of scene updates.
class CampusMesh {
  constructor(C, toWorld) {
    this.C = C;
    this.toWorld = toWorld;
    this.instances = [];
    this.batches = new Map();
  }

  color(css) {
    return this.C.ColorGeometryInstanceAttribute.fromColor(this.C.Color.fromCssColorString(css));
  }

  polygon(points, height, color, holes = []) {
    const C = this.C;
    const positions = ring => ring.map(([north, east]) => this.toWorld(north, east, height));
    this.instances.push(new C.GeometryInstance({
      geometry: new C.PolygonGeometry({
        polygonHierarchy: new C.PolygonHierarchy(
          positions(points),
          holes.map(ring => new C.PolygonHierarchy(positions(ring))),
        ),
        perPositionHeight: true,
        vertexFormat: C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
      }),
      attributes: {color: this.color(color)},
    }));
  }

  face(color, ...points) {
    let batch = this.batches.get(color);
    if (!batch) {
      batch = {positions: [], indices: []};
      this.batches.set(color, batch);
    }
    const offset = batch.positions.length / 3;
    for (const point of points) {
      const {x, y, z} = this.toWorld(...point);
      batch.positions.push(x, y, z);
    }
    batch.indices.push(offset, offset + 1, offset + 2);
    if (points.length === 4) batch.indices.push(offset, offset + 2, offset + 3);
  }

  strip(a, b, width, height, color) {
    const length = distance(a, b);
    if (length < 0.01) return;
    const direction = [(b[1] - a[1]) / length, (a[0] - b[0]) / length];
    const half = width / 2;
    this.face(color,
      above(shift(a, direction, half), height),
      above(shift(b, direction, half), height),
      above(shift(b, direction, -half), height),
      above(shift(a, direction, -half), height),
    );
  }

  disk(center, radius, height, color, segments = 14) {
    const ring = circularRing(center, radius, segments);
    const point = above(center, height);
    ring.forEach((a, index) => this.face(color, point, above(a, height), above(ring[(index + 1) % segments], height)));
  }

  attach(primitives) {
    const C = this.C;
    const surfaces = this.instances;
    for (const [color, {positions, indices}] of this.batches) {
      const values = new Float64Array(positions);
      surfaces.push(new C.GeometryInstance({
        geometry: new C.Geometry({
          attributes: {
            position: new C.GeometryAttribute({
              componentDatatype: C.ComponentDatatype.DOUBLE,
              componentsPerAttribute: 3,
              values,
            }),
          },
          indices: C.IndexDatatype.createTypedArray(values.length / 3, indices),
          primitiveType: C.PrimitiveType.TRIANGLES,
          boundingSphere: C.BoundingSphere.fromVertices(values),
        }),
        attributes: {color: this.color(color)},
      }));
    }
    return primitives.add(new C.Primitive({
      geometryInstances: surfaces,
      appearance: new C.PerInstanceColorAppearance({flat: true, translucent: false}),
      asynchronous: false,
      allowPicking: false,
    }));
  }
}

function addPaths(mesh, paths) {
  for (const path of paths) {
    const [curb, top] = PATHS[path.kind];
    const lift = path.kind === 'avenue' ? 0.105 : 0.076;
    for (let i = 1; i < path.points.length; i++) {
      const a = path.points[i - 1], b = path.points[i];
      mesh.strip(a, b, path.width_m + 0.37, lift, curb);
      mesh.strip(a, b, path.width_m, lift + 0.012, top);
      if (path.kind === 'avenue' || path.kind === 'road' && path.width_m > 5) {
        const length = distance(a, b);
        const stripe = path.kind === 'avenue' ? '#b8ab7b' : '#aeb2a0';
        for (let start = 2; start < length - 1; start += 9) {
          mesh.strip(interpolate(a, b, start / length), interpolate(a, b, Math.min(1, (start + 4) / length)),
            0.12, lift + 0.027, stripe);
        }
      }
    }
    for (const point of path.points) {
      mesh.disk(point, (path.width_m + 0.37) / 2, lift, curb, 8);
      mesh.disk(point, path.width_m / 2, lift + 0.012, top, 8);
    }
  }
}

function addPad(mesh, radius) {
  const center = [0, 0];
  mesh.disk(center, radius + 0.11, -0.014, '#2e3839', 44);
  mesh.disk(center, radius, -0.009, '#d58b34', 44);
  mesh.disk(center, radius - 0.16, -0.005, '#f5dab0', 44);
  mesh.disk(center, radius - 0.25, 0, '#414a46', 44);
  mesh.strip([-0.8, -0.48], [0.8, -0.48], 0.20, 0.006, '#f1e9d3');
  mesh.strip([-0.8, 0.48], [0.8, 0.48], 0.20, 0.006, '#f1e9d3');
  mesh.strip([0, -0.48], [0, 0.48], 0.18, 0.006, '#f1e9d3');
}

export function runwayPoint(site, along, right = 0) {
  const heading = site.heading_deg * Math.PI / 180;
  return [along * Math.cos(heading) - right * Math.sin(heading),
    along * Math.sin(heading) + right * Math.cos(heading)];
}

function addRunway(mesh, site) {
  const {length_m: length, width_m: width} = site.runway;
  const point = (along, right) => runwayPoint(site, along, right);
  mesh.strip(point(0), point(length), width, 0, '#575955');
  for (const side of [-1, 1]) {
    const edge = side * (width / 2 - .45);
    mesh.strip(point(1, edge), point(length - 1, edge), .16, .012, '#c2c3b8');
  }
  for (let along = 5; along < length - 6; along += 11) {
    mesh.strip(point(along), point(along + 4.2), .25, .012, '#d6d6c9');
  }
  for (const along of [1.6, length - 1.6]) {
    mesh.strip(point(along, -width / 2 + 1), point(along, width / 2 - 1), .30, .012, '#d6d6c9');
  }
}

function addPavingJoints(mesh, outline) {
  for (const axis of [0, 1]) {
    const stations = outline.map(point => point[axis]);
    const spacing = axis === 0 ? 1.45 : 1.9;
    const start = Math.ceil(Math.min(...stations) / spacing) * spacing;
    for (let line = start; line < Math.max(...stations); line += spacing) {
      const opposite = 1 - axis;
      const crossings = outline.flatMap((point, index) => {
        const next = outline[(index + 1) % outline.length];
        if ((point[axis] < line) === (next[axis] < line)) return [];
        const fraction = (line - point[axis]) / (next[axis] - point[axis]);
        return [interpolate(point, next, fraction)[opposite]];
      }).sort((a, b) => a - b);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const end = position => axis === 0 ? [line, position] : [position, line];
        mesh.strip(end(crossings[i]), end(crossings[i + 1]), .026, -.019, '#a6a49a');
      }
    }
  }
}

function addGround(mesh, site) {
  mesh.polygon(circularRing([0, 0], site.range_m + 100, 72), -0.06, CAMPUS_GROUND_COLOR);
  for (const lawn of site.lawns) {
    if (lawn.kind !== 'planter') mesh.polygon(lawn.points, -0.045, SURFACES[lawn.kind]);
  }
  for (const water of site.water) {
    mesh.polygon(water.points, 0.036, SURFACES.water, water.holes);
    for (let index = 0; index < water.points.length; index++) {
      mesh.strip(water.points[index], water.points[(index + 1) % water.points.length], 1.4, 0.054, '#84938a');
    }
  }
  for (const paving of site.paved) {
    mesh.polygon(paving.points, -0.026, SURFACES[paving.kind]);
    if (paving.kind === 'plaza') addPavingJoints(mesh, paving.points);
  }
  addPaths(mesh, site.paths);
  for (const lawn of site.lawns) {
    if (lawn.kind !== 'planter') continue;
    mesh.polygon(lawn.points, 0.157, SURFACES.planter);
    for (let index = 0; index < lawn.points.length; index++) {
      mesh.strip(lawn.points[index], lawn.points[(index + 1) % lawn.points.length], 0.25, 0.172, '#bbb8a7');
    }
  }
  if (site.runway) addRunway(mesh, site);
  else if (site.pad_radius_m) addPad(mesh, site.pad_radius_m);
}

function tint(css, amount) {
  const rgb = css.slice(1).match(/../g).map(channel => {
    const value = Number.parseInt(channel, 16);
    return Math.max(0, Math.min(255, Math.round(value + amount))).toString(16).padStart(2, '0');
  });
  return '#' + rgb.join('');
}

function addWall(mesh, a, b, building, index) {
  const length = distance(a, b);
  if (length < 0.08) return;
  const height = building.height_m;
  const outward = [(a[1] - b[1]) / length, (b[0] - a[0]) / length];
  const sun = Math.round((outward[0] * 0.35 - outward[1] * 0.55) * 3) * 8;
  const finish = tint(building.color, sun);
  const engineering = building.facade === 'new_engineering';
  const coord = (t, z, offset) => above(shift(interpolate(a, b, t), outward, offset), z);
  const panel = (color, start, end, low, high, offset) => {
    mesh.face(color, coord(start, low, offset), coord(end, low, offset), coord(end, high, offset), coord(start, high, offset));
  };
  panel(finish, 0, 1, -0.09, height, 0);
  panel(tint(finish, -21), 0, 1, 0.015, Math.min(0.8, height / 6), 0.02);
  panel(tint(finish, 14), 0, 1, height - 0.45, height, 0.027);
  if (length < 1.9 || building.facade === 'heritage') return;
  const bayCount = Math.max(1, Math.round(length / (engineering ? 2.86 : 3.9)));
  const floorHeight = height / building.levels;
  const gallery = engineering && length > 6 && outward[0] > 0.3;
  for (let floor = 0; floor < building.levels; floor++) {
    const bottom = floor * floorHeight;
    const groundFloor = floor === 0;
    const lowerCladding = engineering && floor < 2;
    if (lowerCladding) panel(tint('#ab9d87', sun), 0, 1, bottom + 0.07, bottom + floorHeight, 0.031);
    if (length > 4) panel(tint(finish, 15), 0, 1, bottom + floorHeight * 0.84, bottom + floorHeight * 0.89, 0.037);
    for (let bay = 0; bay < bayCount; bay++) {
      const edge = groundFloor && gallery ? 0.10 : engineering ? 0.14 : 0.20;
      const start = (bay + edge) / bayCount, end = (bay + 1 - edge) / bayCount;
      const low = bottom + floorHeight * (groundFloor && gallery ? 0.12 : 0.30);
      const high = bottom + floorHeight * (groundFloor ? 0.82 : 0.77);
      const glass = WINDOWS[(floor * 11 + bay * 7 + index * 3) % WINDOWS.length];
      panel(tint(finish, -25), start - 0.014 / bayCount, end + 0.014 / bayCount, low - 0.11, high + 0.08, 0.045);
      panel(glass, start, end, low, high, 0.057);
      if (engineering) {
        const center = (start + end) / 2;
        panel('#819095', center - 0.009 / bayCount, center + 0.009 / bayCount, low, high, 0.066);
        panel(tint(glass, 18), start, end, high - 0.21, high, 0.063);
      }
    }
  }
}

function addBuilding(mesh, building) {
  mesh.polygon(building.footprint, building.height_m, building.roof_color, building.holes);
  for (const ring of [building.footprint, ...(building.holes ?? []).map(hole => [...hole].reverse())]) {
    ring.forEach((a, index) => addWall(mesh, a, ring[(index + 1) % ring.length], building, index));
  }
  if (building.facade !== 'new_engineering') return;
  // The opening report confirms rooftop solar panels. Fit the arrays to the two wing outlines.
  const panelRows = [
    [[-33, -17], [-37, 8]], [[-37, -17], [-41, 8]],
    [[6, 31], [-32, 27]], [[6, 35], [-32, 31]],
  ];
  for (const [a, b] of panelRows) {
    const count = Math.floor(distance(a, b) / 2.35);
    for (let panel = 0; panel < count; panel++) {
      const start = interpolate(a, b, panel / count);
      const end = interpolate(a, b, (panel + 0.87) / count);
      mesh.strip(start, end, 1.55, building.height_m + 0.19, '#42515b');
      mesh.strip(start, end, 1.29, building.height_m + 0.245, '#526570');
    }
  }
}

function addTree(mesh, tree, index) {
  const [north, east, height] = tree;
  const center = [north, east];
  const crown = TREE_CROWNS[index % TREE_CROWNS.length];
  const radius = height * (0.26 + 0.015 * (index % 5));
  const sides = 12;
  const trunk = circularRing(center, 0.13 + height * 0.017, 5);
  trunk.forEach((a, i) => {
    const b = trunk[(i + 1) % trunk.length];
    mesh.face('#736653', above(a, 0), above(b, 0), above(b, height * 0.53), above(a, height * 0.53));
  });
  const rings = [[.44, .34], [1., .57], [.87, .73], [.53, .88]].map(([width, elevation], level) =>
    Array.from({length: sides}, (_, side) => {
      const angle = (side + .21 * level) * TAU / sides;
      const irregular = .88 + .16 * Math.cos(3 * angle + index * 1.3 + level);
      return above(shift(center, [Math.sin(angle), Math.cos(angle)], radius * width * irregular),
        height * (elevation + .024 * Math.cos(angle * 4 + index + level)));
    }));
  for (let side = 0; side < sides; side++) {
    const next = (side + 1) % sides;
    for (let level = 0; level < rings.length - 1; level++) {
      mesh.face(crown[Math.min(3, level + (side < sides / 2 ? 1 : 0))],
        rings[level][side], rings[level][next], rings[level + 1][next], rings[level + 1][side]);
    }
    const top = rings.at(-1);
    mesh.face(crown[side < sides / 2 ? 3 : 2], top[side], top[next], [north + radius * 0.12, east, height]);
  }
}

function addLabels(C, primitives, site, toWorld) {
  const labels = primitives.add(new C.LabelCollection());
  for (const id of ['new_engineering', 'engineering', 'ilgam_lake']) {
    const location = site.landmarks.find(landmark => landmark.id === id);
    if (!location) continue;
    labels.add({
      position: toWorld(location.north_m, location.east_m, location.height_m),
      text: location.label,
      font: '600 14px sans-serif',
      fillColor: C.Color.fromCssColorString('#f0eee4'),
      outlineColor: C.Color.fromCssColorString('#29352f'),
      outlineWidth: 3,
      style: C.LabelStyle.FILL_AND_OUTLINE,
      distanceDisplayCondition: new C.DistanceDisplayCondition(50, 240),
      scaleByDistance: new C.NearFarScalar(70, 1.0, 240, 0.72),
    });
  }
  return labels;
}

export function mountDroneCampus(C, viewer, site, toWorld, {labels = true} = {}) {
  const primitives = viewer.scene.primitives;
  const ground = new CampusMesh(C, toWorld);
  const structures = new CampusMesh(C, toWorld);
  const trees = new CampusMesh(C, toWorld);
  addGround(ground, site);
  for (const building of site.buildings) addBuilding(structures, building);
  site.trees.forEach((tree, index) => addTree(trees, tree, index));
  const buildings = structures.attach(primitives);
  const meshes = [ground.attach(primitives), buildings, trees.attach(primitives)];
  const placeLabels = labels ? addLabels(C, primitives, site, toWorld) : null;
  return {
    get ready() { return meshes.every(mesh => !mesh.show || mesh.ready); },
    showBuildings(show) { buildings.show = show; },
    destroy() {
      for (const primitive of meshes.splice(0)) primitives.remove(primitive);
      if (placeLabels) primitives.remove(placeLabels);
    },
  };
}
