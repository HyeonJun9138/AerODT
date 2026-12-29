import {covers} from './owned_files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {COLUMN_BAND_M, COLUMN_SLICES, FatoColumns, HALO_SHARE, ROLE_S, SOLID_T, columnMesh, columnsReady}
  from '../../../visualization/web/fato_columns.js';
import {CASING_SETBACK, LinkCasings, casingReady, casingVertexShader} from '../../../visualization/web/link_casing.js';
import {CORRIDOR_CLEAR, CORRIDOR_EDGE_GAIN, CORRIDOR_FILL, corridorAppearance, corridorEdged} from '../../../visualization/web/corridor_appearance.js';
import {EDGE_COLOR, FATO_NODE_RADIUS_M, FILL_ALPHA, LINE_CASING_DARK, LINE_CASING_PX, LINE_WIDTH, NODE_CORE, NODE_CORE_ALPHA,
  NODE_GROUND_METRES, NODE_HOLLOW_FROM, NODE_PIXELS, QUIET_ALPHA, RouteLayer, casingColor}
  from '../../../visualization/web/route_layer.js';
import {RouteGeometryFade} from '../../../visualization/web/route_geometry_fade.js';

// The engine's polyline shader as this was written against it: the three reads the casing sets back.
const POLYLINE_VS = `in vec4 color;
void main()
{
    vec4 p = czm_computePosition();
    vec4 prev = czm_computePrevPosition();
    vec4 next = czm_computeNextPosition();
    gl_Position = p;
}
`;
class Cartesian3 {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});} static fromDegrees(lon, lat, h = 0) {return new Cartesian3(lon, lat, h);}}
class Entities {constructor() {this.values = [];} add(d) {const e = {...d}; this.values.push(e); return e;} remove(e) {this.values = this.values.filter(v => v !== e);}}
class Primitives {constructor() {this.values = [];} add(p) {this.values.push(p); return p;} remove(p) {this.values = this.values.filter(v => v !== p);}}
class Primitive {
  constructor(o) {Object.assign(this, o); this.ready = true; this.written = new Map();}
  getGeometryInstanceAttributes(id) {
    if (!this.geometryInstances.some(i => i.id === id)) return undefined;
    if (!this.written.has(id)) this.written.set(id, {color: null, show: null});
    return this.written.get(id);
  }
}
// The pieces of Cesium the layer touches, bare: every finer mark falls back to what it was.
const bare = () => ({Cartesian3, Cartesian2: class {constructor(x, y) {this.x = x; this.y = y;}},
  Color: {fromCssColorString: css => ({css, withAlpha(alpha) {return {css, alpha};}})},
  LabelStyle: {FILL_AND_OUTLINE: 'fo'}, VerticalOrigin: {BOTTOM: 'b'}, NearFarScalar: class {constructor(...a) {this.a = a;}},
  DistanceDisplayCondition: class {constructor(near, far) {this.near = near; this.far = far;}},
  PolylineDashMaterialProperty: class {constructor(o) {Object.assign(this, o); this.dashed = true;}},
  ArcType: {NONE: 'none'},
  Geometry: class {constructor(o) {Object.assign(this, o);}}, GeometryAttribute: class {constructor(o) {Object.assign(this, o);}},
  ComponentDatatype: {DOUBLE: 'double', FLOAT: 'float'}, PrimitiveType: {TRIANGLES: 'triangles'},
  BoundingSphere: {fromVertices: values => ({vertices: values.length / 3})},
  GeometryInstance: class {constructor(o) {Object.assign(this, o);}},
  ColorGeometryInstanceAttribute: {fromColor: color => ({color}), toValue: (color, result) => Object.assign(result ?? {}, {value: color})},
  DistanceDisplayConditionGeometryInstanceAttribute: {fromDistanceDisplayCondition: condition => ({condition})},
  PerInstanceColorAppearance: class {constructor(o) {Object.assign(this, o); this.plain = true;}},
  Primitive});
// ...and with everything the finer marks need.
const whole = () => ({...bare(),
  // An arriving network reads the bytes of each colour, as the real attribute carries them.
  ColorGeometryInstanceAttribute: {fromColor: color => ({color, value: new Uint8Array([10, 20, 30, Math.round((color.alpha ?? 1) * 255)])}),
    toValue: (color, result) => Object.assign(result ?? {}, {value: color})},
  Material: class {constructor(options) {this.options = options; this.uniforms = {...options.fabric.uniforms};}},
  MaterialAppearance: Object.assign(class {constructor(o) {Object.assign(this, o);}}, {MaterialSupport: {TEXTURED: 'textured'}}),
  Appearance: Object.assign(class {constructor(o) {Object.assign(this, o);}}, {getDefaultRenderState: (translucent, closed) => ({translucent, closed})}),
  // A frame that only moves: local metres are added to the foot, so a test can read heights back.
  Transforms: {eastNorthUpToFixedFrame: origin => ({origin})},
  Matrix4: {multiplyByPoint: (frame, p, result) => Object.assign(result, {x: frame.origin.x + p.x, y: frame.origin.y + p.y, z: frame.origin.z + p.z}),
    multiplyByPointAsVector: (frame, p, result) => Object.assign(result, {x: p.x, y: p.y, z: p.z})},
  PolylineGeometry: class {constructor(o) {Object.assign(this, o);}},
  PolylineColorAppearance: Object.assign(class {constructor(o) {Object.assign(this, o);}}, {VERTEX_FORMAT: 'polyline'}),
  ShowGeometryInstanceAttribute: Object.assign(class {constructor(show) {this.show = show;}}, {toValue: (show, result) => Object.assign(result ?? {}, {value: show})}),
  _shadersPolylineColorAppearanceVS: POLYLINE_VS, _shadersPolylineCommon: '// shared polyline functions',
  _shadersPerInstanceFlatColorAppearanceVS: 'in vec4 color;'});

const nodes = [
  {id: 'rn-a', name: '진입', latitude: 37.53, longitude: 126.93, altitude_m: 304.8, altitude_reference: 'agl'},
  {id: 'rn-b', name: '순항점', latitude: 37.53, longitude: 126.97, altitude_m: 600, altitude_reference: 'msl'},
  {id: 'rn-c', name: '강하점', latitude: 37.55, longitude: 126.99, altitude_m: 600, altitude_reference: 'msl'},
];
const fatos = [{id: 'fato:vp-1:F1', kind: 'fato', vertiport: 'vp-1', fato: 'F1', role: 'takeoff', latitude: 37.52, longitude: 126.92,
  platform_height_m: 12, takeoff_height_m: 30, landing_height_m: 30}];
const links = [
  {id: 'rl-1', name: '상승', from: 'fato:vp-1:F1', to: 'rn-a', segment: 'C'},
  {id: 'rl-2', name: '순항', from: 'rn-a', to: 'rn-b', segment: 'F', width_m: 400},
  {id: 'rl-3', name: '순항 2', from: 'rn-b', to: 'rn-c', segment: 'F', width_m: 300},
];
const setup = (C, options = {}) => {
  const entities = new Entities(), scene = {primitives: new Primitives(), requestRender() {}};
  const layer = new RouteLayer(C, {entities, scene}, {groundHeights: async points => points.map(() => 50), deckTop: () => 61.5, ...options});
  return {layer, entities, scene};
};
const rows = (values, size) => Array.from({length: values.length / size}, (_, index) => Array.from(values.slice(index * size, index * size + size)));

test('a column is a wall that fades upward, a band at its foot, and a band and a halo at the hover height', () => {
  const mesh = columnMesh(10, 30, 'landing');
  const points = rows(mesh.positions, 3), st = rows(mesh.st, 2), normals = rows(mesh.normals, 3);
  assert.equal(points.length, 8 * (COLUMN_SLICES + 1), 'eight rings: two for the wall, two for each band, two for the halo');
  assert.equal(mesh.triangles, 4 * 2 * COLUMN_SLICES);
  assert.ok(mesh.indices.every(index => index < points.length));
  assert.ok(st.every(([s]) => s === ROLE_S.landing), 'every vertex says whose column it is');
  const wall = points.filter((_, index) => st[index][1] < SOLID_T);
  assert.deepEqual([...new Set(wall.map(point => point[2]))], [0, 30], 'the wall runs from the deck to the hover point');
  assert.deepEqual([...new Set(st.filter(([, t]) => t < SOLID_T).map(([, t]) => t))], [0, 1], 'and says how far up each end is');
  const solid = points.filter((_, index) => st[index][1] === SOLID_T);
  const heights = [...new Set(solid.map(point => Math.round(point[2] * 100) / 100))].sort((a, b) => a - b);
  assert.deepEqual(heights, [0.04, Math.round((0.04 + COLUMN_BAND_M) * 100) / 100, 30 - COLUMN_BAND_M, 30], 'a band a hand above the deck, a band under the hover height');
  // The halo lies flat at the hover height and faces up, for whoever looks down on it.
  const halo = points.map((point, index) => ({point, normal: normals[index]})).filter(({normal}) => normal[2] === 1);
  assert.equal(halo.length, 2 * (COLUMN_SLICES + 1));
  assert.ok(halo.every(({point}) => point[2] === 30));
  const reach = halo.map(({point}) => Math.hypot(point[0], point[1]));
  assert.ok(Math.abs(Math.min(...reach) - 10 * (1 - HALO_SHARE)) < 1e-9 && Math.abs(Math.max(...reach) - 10) < 1e-9);
  assert.ok(points.every(point => Math.hypot(point[0], point[1]) <= 10 + 1e-9), 'nothing stands outside the column');
  // A column hardly taller than its band still has a wall, and a role nobody named is "both".
  assert.ok(columnMesh(10, 0.5, 'takeoff').positions.every(Number.isFinite));
  assert.equal(columnMesh(10, 30, 'nonsense').st[0], ROLE_S.both);
});

test('all the columns of a network are one primitive, picked as their FATO and faded by two numbers', () => {
  assert.equal(columnsReady(bare()), false, 'an engine without custom materials keeps the cylinder');
  const C = whole();
  assert.equal(columnsReady(C), true);
  const scene = {primitives: new Primitives()};
  const columns = new FatoColumns(C, scene, {colors: {takeoff: '#6edc96', landing: '#78beff', both: '#c9eef5'}, radius: 10, strength: 0});
  const drawn = columns.show([{id: 'fato:a', longitude: 127, latitude: 37.5, base: 60, height: 90, role: 'takeoff'},
    {id: 'fato:b', longitude: 127.01, latitude: 37.5, base: 40, height: 70, role: 'landing'}], {range: {distanceDisplayCondition: 'range'}});
  assert.equal(drawn, 2);
  assert.equal(scene.primitives.values.length, 1);
  const primitive = scene.primitives.values[0];
  assert.deepEqual(primitive.geometryInstances.map(instance => instance.id), ['hub:fato:a', 'hub:fato:b'], 'the name the layer reads a pick by');
  assert.ok(primitive.geometryInstances.every(instance => instance.attributes.distanceDisplayCondition === 'range'));
  const first = primitive.geometryInstances[0].geometry.attributes;
  assert.deepEqual(Object.keys(first), ['position', 'normal', 'st']);
  const heights = rows(first.position.values, 3).map(point => point[2]);
  assert.equal(Math.min(...heights), 60, 'its foot is on the deck');
  assert.equal(Math.max(...heights), 90, 'its head at the hover point');
  assert.equal(primitive.appearance.translucent, true);
  assert.equal(primitive.appearance.flat, true, 'a mark, not a lit surface');
  assert.equal(primitive.allowPicking, true);
  const uniforms = primitive.appearance.material.uniforms;
  assert.deepEqual([uniforms.takeoff.css, uniforms.landing.css, uniforms.both.css], ['#6edc96', '#78beff', '#c9eef5']);
  assert.equal(uniforms.strength, 0, 'it arrives with the rest of the network');
  assert.equal(columns.setStrength(0.5), true);
  assert.equal(uniforms.strength, 0.5);
  assert.equal(columns.setStrength(0.5), false);
  assert.equal(columns.setQuiet(QUIET_ALPHA), true);
  assert.equal(uniforms.strength, 0.5 * QUIET_ALPHA, 'background mode takes its share of whatever the fade left');
  assert.equal(columns.setReach(14000), true);
  assert.equal(uniforms.reach, 14000);
  assert.equal(columns.setReach(14050), false, 'a change nobody could see is not written');
  const source = primitive.appearance.material.options.fabric.source;
  assert.match(source, /1\.0 \/ gl_FragCoord\.w/, 'how far away a column is drawn is read where each pixel is');
  assert.match(source, /role < 0\.25 \? takeoff : role < 0\.75 \? landing : both/);
  assert.match(source, /pow\(1\.0 - abs\(dot\(n, toEye\)\), 2\.5\)/, 'its sides show where they are seen edge on');
  // A redraw replaces it in one step; an empty network takes it away.
  columns.show([{id: 'fato:c', longitude: 127, latitude: 37.5, base: 0, height: 30, role: 'both'}]);
  assert.equal(scene.primitives.values.length, 1);
  assert.notEqual(scene.primitives.values[0], primitive);
  assert.equal(scene.primitives.values[0].appearance.material.uniforms.strength, 0.5 * QUIET_ALPHA, 'and keeps the strength it had');
  columns.setVisible(false);
  assert.equal(scene.primitives.values[0].show, false);
  assert.equal(columns.show([]), 0);
  assert.equal(scene.primitives.values.length, 0);
});

test("a casing is its link's own path, set back from the eye so it is always behind the link", () => {
  const patched = casingVertexShader(POLYLINE_VS, '// shared');
  assert.ok(patched.startsWith('// shared\n'), "the functions the shader calls go in front, as the engine's own appearance puts them");
  const scale = (1 + CASING_SETBACK).toFixed(4);
  for (const name of ['p', 'prev', 'next']) assert.ok(patched.includes(`${name}.xyz *= ${scale};`), `${name} is set back`);
  assert.ok(CASING_SETBACK > 0.0001 && CASING_SETBACK < 0.005, 'too small to see as a shift, far larger than depth rounding');
  assert.equal(casingVertexShader('void main() {}', '// shared'), null, 'a shader this was not written against gets no casing');
  assert.equal(casingVertexShader(POLYLINE_VS, undefined), null);
  assert.equal(casingVertexShader(POLYLINE_VS + '\n    vec4 p = czm_computePosition();', '// shared'), null, 'nor one that reads a position twice');
  assert.equal(casingReady(bare()), false);
  assert.equal(casingReady(whole()), true);
  // Its colour is the link's own, most of the way to the dark the names are edged with.
  const part = (css, at) => parseInt(css.slice(at, at + 2), 16);
  for (const css of ['#ffb457', '#7fe9f5', '#a5c8ff']) {
    const cased = casingColor(css);
    assert.match(cased, /^#[0-9a-f]{6}$/);
    for (const at of [1, 3, 5]) {
      assert.ok(part(cased, at) < part(css, at), 'darker in every channel');
      assert.equal(part(cased, at), Math.round(part(css, at) + (part(EDGE_COLOR, at) - part(css, at)) * LINE_CASING_DARK));
    }
  }
  assert.ok(LINE_CASING_PX >= 0.8 && LINE_CASING_PX <= 1.5, 'an edge, not a second line');
});

test('casings are one primitive, each shown only while its link is whole and not dashed', () => {
  const C = whole(), scene = {primitives: new Primitives()};
  const casings = new LinkCasings(C, scene);
  const path = [new Cartesian3(0, 0, 0), new Cartesian3(1, 0, 0)];
  assert.equal(casings.show([{id: 'rl-1', positions: path, css: '#553311', strong: false}, {id: 'rl-9', positions: [path[0]], css: '#000000'}],
    {width: 4.4, range: {distanceDisplayCondition: 'range'}}), 1, 'a path of one point is not a line');
  const primitive = scene.primitives.values[0];
  assert.equal(primitive.geometryInstances[0].id, 'link:rl-1', 'picked as the link it edges');
  assert.equal(primitive.geometryInstances[0].geometry.width, 4.4);
  assert.equal(primitive.geometryInstances[0].attributes.show.show, false, 'hidden until its link says it has arrived');
  assert.equal(primitive.appearance.translucent, false, 'opaque: in the frame depth with the link');
  assert.ok(primitive.appearance.vertexShaderSource.includes('p.xyz *='));
  const written = () => primitive.getGeometryInstanceAttributes('link:rl-1');
  assert.equal(casings.flush(), true);
  assert.equal(written().show.value, false, 'its link is still fading in');
  assert.equal(casings.setStrong('rl-1', true), true);
  assert.equal(written().show.value, true);
  assert.equal(casings.setStrong('rl-1', true), false, 'the same word twice writes nothing');
  assert.equal(casings.style('rl-1', '#aa0000', true), true);
  assert.equal(written().color.value.css, '#aa0000', 'a warning recolours the casing with its link');
  assert.equal(casings.style('rl-1', '#aa0000', false), true);
  assert.equal(written().show.value, false, 'a dashed link has gaps, and a casing would fill them in');
  assert.equal(casings.setStrong('nobody', true), false);
  // Before the primitive has been through a frame nothing can be written; it is kept and written after.
  primitive.ready = false;
  assert.equal(casings.style('rl-1', '#00aa00', true), false);
  primitive.ready = true;
  assert.equal(casings.flush(), true);
  assert.deepEqual([written().color.value.css, written().show.value], ['#00aa00', true]);
  casings.setVisible(false);
  assert.equal(primitive.show, false);
  casings.clear();
  assert.equal(scene.primitives.values.length, 0);
});

test('a corridor is a light fill with a fine line along each edge', () => {
  assert.equal(corridorEdged(bare()), false);
  const C = whole();
  assert.equal(corridorEdged(C), true);
  const appearance = corridorAppearance(C, {reach: 20000, begin: .6});
  assert.match(appearance.vertexShaderSource, /in float edge;/);
  const fragment = appearance.fragmentShaderSource;
  assert.match(fragment, /float line=1\.0-smoothstep\(pixel\*0\.9,pixel\*2\.1,1\.0-across\);/, 'a pixel or two wide however far away');
  assert.ok(fragment.includes(`mix(${CORRIDOR_FILL[0].toFixed(2)},${CORRIDOR_FILL[1].toFixed(2)},across*across)`), 'thinnest down the middle');
  // An aircraft and its chase camera fly in the corridor's own plane: the tint must not lie over the whole ground there.
  assert.ok(CORRIDOR_CLEAR[0] >= 45 && CORRIDOR_CLEAR[1] <= 600, 'clear for a chase camera, whole again well below map height');
  assert.ok(fragment.includes(`body*=smoothstep(${CORRIDOR_CLEAR[0].toFixed(1)},${CORRIDOR_CLEAR[1].toFixed(1)},over)`), 'only the fill goes, edges and marks stay');
  assert.ok(fragment.indexOf('body*=') < fragment.indexOf('float alpha=mix(body') && fragment.includes('czm_sceneMode==czm_sceneMode3D'), 'and the flat map keeps it');
  assert.ok(fragment.includes(`v_color.a*${CORRIDOR_EDGE_GAIN.toFixed(1)}`));
  // The fill a corridor is asked for is the same number; what reaches the screen down its middle is under half of it.
  assert.ok(FILL_ALPHA * CORRIDOR_FILL[0] < 0.11 && FILL_ALPHA * CORRIDOR_EDGE_GAIN > 0.7 && FILL_ALPHA * CORRIDOR_EDGE_GAIN <= 1);
});

test('with an engine that can draw them, the layer gives corridors their edges, lines their casings and FATOs their columns', async () => {
  const C = whole();
  const {layer, entities, scene} = setup(C, {fadeIn: true});
  await layer.show({nodes, fatos, links});
  assert.equal(entities.values.filter(entity => entity.cylinder).length, 0, 'no cylinder entities');
  assert.equal(scene.primitives.values.length, 3, 'the corridors, the columns and the casings');
  // Every instance carries how far across itself each vertex is.
  const corridors = layer.primitive;
  assert.ok(corridors.geometryInstances.length >= 4);
  assert.equal(corridors.appearance.plain, undefined);
  for (const instance of corridors.geometryInstances) {
    const edge = instance.geometry.attributes.edge;
    assert.ok(edge, `${instance.id} carries its edge`);
    assert.equal(edge.values.length, instance.geometry.attributes.position.values.length / 3);
    assert.ok(Array.from(edge.values).every(value => value >= -1 && value <= 1));
  }
  const ribbon = Array.from(corridors.geometryInstances.find(instance => instance.id === 'link:rl-2').geometry.attributes.edge.values);
  assert.ok(ribbon.includes(-1) && ribbon.includes(1) && ribbon.some(value => Math.abs(value) < 0.2), 'one long edge, the other, and the middle between');
  // The column over the FATO.
  assert.equal(layer.columns.count, 1);
  assert.equal(layer.columns.primitive.geometryInstances[0].id, 'hub:fato:vp-1:F1');
  const heights = rows(layer.columns.primitive.geometryInstances[0].geometry.attributes.position.values, 3).map(point => point[2]);
  assert.deepEqual([Math.min(...heights), Math.max(...heights)], [61.5, 91.5], 'from the deck to the hover point');
  assert.deepEqual(layer.pick({id: 'hub:fato:vp-1:F1'}), {kind: 'node', id: 'fato:vp-1:F1'}, 'pointing at a column is pointing at its FATO');
  assert.equal(layer.columns.strength, 0, 'it fades in with the network');
  // The casing of the one link drawn as a line.
  const line = entities.values.find(entity => entity.polyline && entity.aerodtRoute?.id === 'rl-1');
  assert.equal(line.aerodtCased, 'rl-1');
  assert.equal(line.polyline.width, LINE_WIDTH);
  const casing = layer.casings.primitive.geometryInstances;
  assert.deepEqual(casing.map(instance => instance.id), ['link:rl-1']);
  assert.equal(casing[0].geometry.width, LINE_WIDTH + 2 * LINE_CASING_PX);
  assert.equal(casing[0].geometry.positions, line.polyline.positions, 'the very path its link is drawn along');
  assert.equal(layer.casings.wanted.get('rl-1').css, casingColor('#ffb457'));
  assert.equal(layer.casings.wanted.get('rl-1').strong, false, 'a link that arrives by fading gets its casing when it has arrived');
  // Background mode: the columns keep a share of themselves, and a faint line has no solid edge.
  layer.setQuiet(true);
  assert.equal(layer.columns.quiet, QUIET_ALPHA);
  assert.equal(layer.casings.primitive.show, false);
  layer.setQuiet(false);
  assert.equal(layer.casings.primitive.show, true);
  layer.setVisible(false);
  assert.equal(layer.columns.primitive.show, false);
  assert.equal(layer.casings.primitive.show, false);
  // A link that no longer fits its FATO is dashed, and loses its casing.
  layer.setVisible(true);
  await layer.show({nodes, fatos, links: links.map(link => (link.id === 'rl-1' ? {...link, problem: 'fato'} : link))});
  assert.equal(layer.casings.wanted.get('rl-1').shown, false);
  layer.destroy();
  assert.equal(scene.primitives.values.length, 0);
  assert.equal(entities.values.length, 0);
});

test('the fade that brings the network in brings the columns with it and tells each casing when its link is whole', async () => {
  const C = {...whole(), SceneMode: {SCENE2D: 2, SCENE3D: 3}};
  C.Cartesian3.distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  C.Color = {...C.Color, clone: color => ({...color})};
  const {layer} = setup(C, {fadeIn: true});
  await layer.show({nodes, fatos, links});
  const fade = new RouteGeometryFade(C);
  const viewer = {clock: {currentTime: 0}, scene: {mode: 3, globe: {getHeight: () => 0, tilesLoaded: true}},
    camera: {positionWC: new Cartesian3(126.92, 37.52, 100), positionCartographic: {longitude: 0, latitude: 0, height: 100000}}};
  // Entities hold plain colours here, as the layer wrote them.
  fade.update(layer, viewer, 0);
  assert.equal(layer.columns.primitive.appearance.material.uniforms.strength, 0, 'nothing has arrived yet');
  assert.equal(layer.casings.wanted.get('rl-1').strong, false);
  fade.update(layer, viewer, 450);
  const halfway = layer.columns.primitive.appearance.material.uniforms.strength;
  assert.ok(halfway > 0 && halfway < 1, `half way in: ${halfway}`);
  assert.equal(layer.casings.wanted.get('rl-1').strong, false, 'a fading link has no opaque edge');
  fade.update(layer, viewer, 5000);
  assert.equal(layer.columns.primitive.appearance.material.uniforms.strength, 1);
  assert.equal(layer.casings.wanted.get('rl-1').strong, true);
  assert.ok(layer.columns.reach > 0 && layer.columns.reach <= 260000, 'and the columns are drawn as far along the ground as the corridors');
  layer.setVisible(false);
  fade.update(layer, viewer, 5100);
  assert.equal(layer.columns.primitive.appearance.material.uniforms.strength, 0);
});

test('a waypoint is a ring with the map showing dimly through it, a dot when pointed at or too small', async () => {
  const {layer} = setup(bare());
  await layer.show({nodes, fatos, links});
  const point = id => layer.markers.get(id).entity.point;
  assert.deepEqual(point('rn-a').color, {css: NODE_CORE, alpha: NODE_CORE_ALPHA}, 'the middle');
  assert.equal(point('rn-a').outlineColor.alpha, 1, 'the ring carries the colour');
  assert.notEqual(point('rn-a').outlineColor.css, NODE_CORE);
  assert.equal(point('fato:vp-1:F1').outlineColor.css, '#6edc96', "a FATO's ring is its role's colour");
  layer.hover({kind: 'node', id: 'rn-a'});
  assert.deepEqual(point('rn-a').color, {css: '#ffffff', alpha: 1}, 'pointed at, it fills');
  layer.hover(null);
  assert.equal(point('rn-a').color.css, NODE_CORE);
  layer.select('rn-a');
  assert.equal(point('rn-a').color.css, '#fff2a8', 'the chosen one is tinted through');
  assert.ok(point('rn-a').color.alpha < 0.5);
  assert.equal(point('rn-a').outlineColor.css, '#fff2a8');
  layer.select(null);
  // Far out the ring would be thinner than a pixel: it is a plain dot of the colour, edged in dark.
  const far = NODE_GROUND_METRES / 3;
  assert.ok(3 / NODE_PIXELS < NODE_HOLLOW_FROM);
  layer.restyle = () => {throw Error('a zoom repaints markers, it does not restyle the network');};
  assert.equal(layer.setPixelScale(far), true);
  assert.equal(point('rn-a').color.alpha, 1);
  assert.notEqual(point('rn-a').color.css, NODE_CORE);
  assert.equal(point('rn-a').outlineColor.css, EDGE_COLOR);
  assert.equal(layer.setPixelScale(NODE_GROUND_METRES / 40), true);
  assert.deepEqual(point('rn-a').color, {css: NODE_CORE, alpha: NODE_CORE_ALPHA}, 'and a ring again close in');
});

test('the bare engine draws what it always drew, and the new marks belong to the map module', async () => {
  const {layer, entities, scene} = setup(bare());
  await layer.show({nodes, fatos, links});
  assert.equal(layer.columns, null);
  assert.equal(layer.casings, null);
  const column = entities.values.find(entity => entity.cylinder);
  assert.equal(column.cylinder.topRadius, FATO_NODE_RADIUS_M, 'the cylinder, where there is no column of light');
  assert.equal(scene.primitives.values.length, 1);
  assert.ok(scene.primitives.values[0].geometryInstances.every(instance => !instance.geometry.attributes.edge), 'no edge the plain fill could not read');
  assert.equal(scene.primitives.values[0].appearance.plain, true);
  assert.equal(entities.values.find(entity => entity.polyline && entity.aerodtRoute?.id === 'rl-1').aerodtCased, undefined);
  const spec = JSON.parse(readFileSync(new URL('../../../platform/modules/visualization.module.json', import.meta.url), 'utf8'));
  assert.ok(covers(spec.owns, 'visualization/web/route_layer.js'));
  assert.ok(spec.owns.includes('tests/web_live/browser/route_marks.test.mjs'));
});

test('a name is written on a small dark plate, a link\'s fainter than a waypoint\'s', async () => {
  const {LINK_PLATE_ALPHA, NAME_PLATE_ALPHA, NAME_PLATE_PADDING} = await import('../../../visualization/web/route_layer.js');
  const C = {...bare(), LabelStyle: {FILL: 'fill', FILL_AND_OUTLINE: 'fo'}};
  const {layer, entities} = setup(C);
  await layer.show({nodes, fatos, links});
  const named = text => entities.values.find(entity => entity.label?.text.startsWith(text)).label;
  const waypoint = named('진입'), link = named('F '), fato = named('F1 ');
  for (const label of [waypoint, link, fato]) {
    assert.equal(label.showBackground, true);
    assert.equal(label.backgroundColor.css, EDGE_COLOR, 'the same dark the markers are edged with');
    assert.deepEqual([label.backgroundPadding.x, label.backgroundPadding.y], NAME_PLATE_PADDING);
    assert.equal(label.style, 'fill', 'plain letters: a plate does the work an outline did');
    assert.equal(label.disableDepthTestDistance, 0, 'a name is still hidden by what stands in front of it');
  }
  assert.equal(waypoint.backgroundColor.alpha, NAME_PLATE_ALPHA);
  assert.equal(fato.backgroundColor.alpha, NAME_PLATE_ALPHA);
  assert.equal(link.backgroundColor.alpha, LINK_PLATE_ALPHA);
  assert.ok(LINK_PLATE_ALPHA < NAME_PLATE_ALPHA && NAME_PLATE_ALPHA < 0.7, 'the map still reads under a plate');
  assert.equal(link.fillColor.css, '#7fe9f5', 'a link is still named in its own colour');
  assert.ok(waypoint.pixelOffset.y <= -13, 'clear of the ring it names');
  // Hover and selection still recolour the letters and leave the plate alone.
  layer.select('rn-a');
  assert.equal(named('진입').fillColor.css, '#fff2a8');
  assert.equal(named('진입').backgroundColor.alpha, NAME_PLATE_ALPHA);
  // An engine with no plain style keeps the outlined letters it had.
  const old = setup(bare());
  await old.layer.show({nodes, fatos, links});
  assert.equal(old.entities.values.find(entity => entity.label).label.style, 'fo');
});

test('a flared crown meets each directed approach in the existing mesh batch, without swallowing dashed links', async () => {
  const C=whole(), {layer,scene}=setup(C);
  const inbound={id:'arrive',segment:'G',from:'rn-a',to:fatos[0].id,name:'착륙'};
  const port={...fatos[0],role:'both',landing_height_m:20};
  const network={nodes, fatos:[port], links:[...links,inbound]};
  await layer.show(network);
  assert.equal(scene.primitives.values.length,3);
  const attr=id=>layer.primitive.geometryInstances.find(i=>i.id==='link:'+id)?.geometry.attributes;
  const out=attr('rl-1'), back=attr('arrive');
  assert.ok(out && back);
  assert.equal(out.guide.componentsPerAttribute,2);
  assert.ok(out.guide.values[1]>0 && back.guide.values[1]<0);
  assert.equal(attr('rl-2').guide.values[1],0, 'a through corridor implies no direction');
  assert.equal(out.position.values[2],91.5);
  assert.equal(back.position.values[2],81.5);
  assert.equal(layer.lines.get('arrive').positions.at(-1)[2],81.5);
  const mark=layer.markers.get(port.id);
  layer.setPhaseCodes(false);
  assert.deepEqual([mark.entity.label.text,mark.arrival.label.text],['F1  이륙','F1  착륙']);
  layer.setPhaseCodes(true);
  assert.deepEqual([mark.entity.label.text,mark.arrival.label.text],['F1 이륙 B','F1 착륙 J']);
  const rings=rows(layer.columns.primitive.geometryInstances[0].geometry.attributes.position.values,3);
  for(const z of [81.5,91.5]){
    const radius=Math.max(...rings.filter(p=>p[2]===z).map(([x,y])=>Math.hypot(x-port.longitude,y-port.latitude)));
    assert.ok(radius>FATO_NODE_RADIUS_M);
    assert.equal(radius.toFixed(3),layer.columns.rimRadius.toFixed(3));
  }
  assert.equal(layer.pick({id:'link:arrive'}).id,'arrive');
  const mesh=layer.primitive;
  layer.hover({kind:'link',id:'arrive'});
  assert.equal(layer.primitive,mesh);
  layer.setConflicts({'arrive':{collisions:1}});
  assert.equal(mesh.getGeometryInstanceAttributes('link:arrive').color.value.css,'#ff4d4d');
  await layer.show({...network,links:network.links.map(l=>l===inbound?{...l,problem:'fato'}:l)});
  assert.equal(attr('arrive'),undefined);
  assert.ok(layer.lines.get('arrive').entity.polyline.material.dashed);
});
