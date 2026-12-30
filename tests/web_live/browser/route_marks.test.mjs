import {covers} from './owned_files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TUBE_CLEAR, TUBE_SHADE, TUBE_THIN, corridorAppearance, tubesReady} from '../../../visualization/web/corridor_appearance.js';
import {CLIMB_ALPHA, CLIMB_ALPHA_HOVER, EDGE_COLOR, FATO_NODE_RADIUS_M, FILL_ALPHA, FILL_ALPHA_HOVER, LINE_WIDTH, NODE_CORE, NODE_CORE_ALPHA,
  NODE_GROUND_METRES, NODE_HOLLOW_FROM, NODE_PIXELS, QUIET_ALPHA, RouteLayer} from '../../../visualization/web/route_layer.js';
import {RouteGeometryFade} from '../../../visualization/web/route_geometry_fade.js';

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

test('a body is drawn without a line, by its shades alone, and only the side that faces the eye', () => {
  assert.equal(tubesReady(bare()), false);
  assert.equal(corridorAppearance(bare()).plain, true, 'a plain fill where the shader cannot be had');
  const C = {...whole(), CullFace: {BACK: 'back'}};
  assert.equal(tubesReady(C), true);
  const appearance = corridorAppearance(C, {reach: 20000, begin: .6}), {vertexShaderSource: vertex, fragmentShaderSource: fragment} = appearance;
  for (const name of ['vec3 normal', 'float lean', 'float strength', 'float batchId']) assert.ok(vertex.includes(`in ${name};`), name);
  assert.deepEqual(appearance.renderState.cull, {enabled: true, face: 'back'}, 'one layer over the picture, and nothing of it from inside');
  assert.doesNotMatch(fragment, /edge|line|fwidth|dFdx/, 'no edge is drawn anywhere');
  assert.ok(fragment.includes(`tone*${TUBE_SHADE.toFixed(2)}`) && TUBE_SHADE < 1, 'deeper below than on top');
  assert.ok(fragment.includes('1.0-v_lean*v_lean'), 'in shades that go over the whole width');
  assert.ok(fragment.includes(`mix(${TUBE_THIN.toFixed(2)},1.0,smoothstep(0.0,0.22,facing))`) && fragment.includes('smoothstep(0.0,0.08,facing)'), 'thinnest where it turns away');
  // An aircraft and its chase camera fly in the corridor itself: its tint must not lie over the whole ground there.
  assert.ok(TUBE_CLEAR[0] >= 45 && TUBE_CLEAR[1] <= 600, 'clear for a chase camera, whole again well below map height');
  const clear = `smoothstep(${TUBE_CLEAR[0].toFixed(1)},${TUBE_CLEAR[1].toFixed(1)},metres)`;
  assert.ok(fragment.includes(clear) && fragment.indexOf('czm_sceneMode==czm_sceneMode3D') < fragment.indexOf(clear), 'and the flat map keeps it');
  assert.ok(fragment.includes('1.0/gl_FragCoord.w'), 'how far away a body is drawn is read where each pixel is');
  assert.ok(FILL_ALPHA <= .35 && CLIMB_ALPHA <= .4, 'the map shows through');
});

test('with an engine that can draw them, corridors, climbs and what stands over a FATO are bodies of one batch', async () => {
  const C = whole();
  const {layer, entities, scene} = setup(C, {fadeIn: true});
  await layer.show({nodes, fatos, links});
  assert.equal(entities.values.filter(entity => entity.cylinder || entity.polyline).length, 0, 'no line and no cylinder');
  assert.equal(scene.primitives.values.length, 1);
  assert.deepEqual([...layer.fills.keys()], ['link:rl-2', 'link:rl-3', 'trunk:rl-1', 'way:rl-1', 'hub:fato:vp-1:F1'], 'the climb leads into the corridor to the first waypoint');
  const instance = id => layer.primitive.geometryInstances.find(item => item.id === id);
  for (const {id, geometry: {attributes, indices}} of layer.primitive.geometryInstances) {
    const corners = attributes.position.values.length / 3;
    assert.ok(corners > 0 && indices.every(index => index < corners), id);
    assert.equal(attributes.normal.values.length, 3 * corners); assert.equal(attributes.strength.values.length, corners); assert.equal(attributes.lean.values.length, corners);
    for (const n of rows(attributes.normal.values, 3)) assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-5);
    assert.ok(Array.from(attributes.strength.values).every(value => value >= 0 && value <= 1));
  }
  // Which way a corner faces is told in the axes of the globe: the top of a corridor away from its middle.
  const cruise = instance('link:rl-2').geometry.attributes, east = 126.95 * Math.PI / 180, north = 37.53 * Math.PI / 180;
  const up = [Math.cos(north) * Math.cos(east), Math.cos(north) * Math.sin(east), Math.sin(north)];
  const heights = rows(cruise.position.values, 3).map(point => point[2]), facing = rows(cruise.normal.values, 3).map(n => n.reduce((sum, v, k) => sum + v * up[k], 0));
  assert.ok(facing[heights.indexOf(Math.max(...heights))] > .999 && facing[heights.indexOf(Math.min(...heights))] < -.999);
  assert.ok(Array.from(cruise.strength.values).every(value => value === 1));
  // Over the FATO an upright tube from the deck to the hover point.
  const hub = rows(instance('hub:fato:vp-1:F1').geometry.attributes.position.values, 3).map(point => point[2]);
  assert.equal(Math.min(...hub), 61.5); assert.ok(Math.abs(Math.max(...hub) - 91.5) < 1e-9);
  assert.equal(instance('hub:fato:vp-1:F1').attributes.color.color.css, '#ffb457', 'in the colour of the climbs that leave it');
  assert.deepEqual(layer.pick({id: 'hub:fato:vp-1:F1'}), {kind: 'node', id: 'fato:vp-1:F1'}, 'pointing at it is pointing at its FATO');
  assert.deepEqual(layer.pick({id: 'way:rl-1'}), {kind: 'link', id: 'rl-1'});
  assert.equal(instance('way:rl-1').attributes.color.color.css, instance('link:rl-2').attributes.color.color.css, 'the way down goes on in the colour of the corridors');
  const melted = Array.from(instance('way:rl-1').geometry.attributes.strength.values);
  assert.ok(Math.max(...melted) === 1 && melted[0] === 0 && melted.at(-1) === 0, 'neither end is seen: it comes out of nothing over the deck and thins out inside the corridor');
  // Pointed at, warned of and put in the background, the bodies are recoloured where they are.
  const mesh = layer.primitive, colour = id => mesh.getGeometryInstanceAttributes(id).color.value;
  layer.hover({kind: 'link', id: 'rl-1'}); assert.equal(colour('way:rl-1').alpha, FILL_ALPHA_HOVER);
  layer.hover({kind: 'node', id: 'fato:vp-1:F1'}); assert.equal(colour('hub:fato:vp-1:F1').alpha, CLIMB_ALPHA_HOVER); assert.equal(colour('way:rl-1').alpha, FILL_ALPHA);
  layer.hover(null); assert.equal(colour('hub:fato:vp-1:F1').alpha, CLIMB_ALPHA);
  layer.setConflicts({'rl-1': {collisions: 1}}); assert.equal(colour('way:rl-1').css, '#ff4d4d');
  layer.setConflicts({});
  layer.setQuiet(true); assert.ok(Math.abs(colour('way:rl-1').alpha - FILL_ALPHA * QUIET_ALPHA) < 1e-9);
  layer.setQuiet(false);
  assert.equal(layer.primitive, mesh);
  layer.setVisible(false); assert.equal(mesh.show, false); layer.setVisible(true);
  // A link that no longer fits its FATO is a dashed line.
  await layer.show({nodes, fatos, links: links.map(link => (link.id === 'rl-1' ? {...link, problem: 'fato'} : link))});
  assert.equal(layer.fills.has('way:rl-1'), false); assert.ok(layer.fills.has('hub:fato:vp-1:F1'));
  const line = layer.lines.get('rl-1').entity;
  assert.ok(line.polyline.material.dashed); assert.equal(line.polyline.width, LINE_WIDTH);
  layer.destroy();
  assert.equal(scene.primitives.values.length, 0);
  assert.equal(entities.values.length, 0);
});

test('the fade that brings the network in brings the climbs and what stands over a FATO with it', async () => {
  const C = {...whole(), SceneMode: {SCENE2D: 2, SCENE3D: 3}};
  C.Cartesian3.distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  C.Color = {...C.Color, clone: color => ({...color})};
  const {layer} = setup(C, {fadeIn: true});
  await layer.show({nodes, fatos, links});
  const bodies = ['hub:fato:vp-1:F1', 'way:rl-1', 'link:rl-2'];
  for (const id of bodies) {
    assert.ok(layer.fadeMeshes.some(mesh => mesh.id === id), id);
    assert.equal(layer.primitive.geometryInstances.find(instance => instance.id === id).attributes.color.value[3], 0, 'nothing has arrived yet');
  }
  // As the engine gives a colour back: four bytes, new each time.
  const bytes = new Map(bodies.map(id => [id, new Uint8Array([10, 20, 30, 0])]));
  layer.primitive.getGeometryInstanceAttributes = id => (bytes.has(id) ? {get color() {return Uint8Array.from(bytes.get(id));}, set color(value) {bytes.set(id, Uint8Array.from(value));}} : undefined);
  const fade = new RouteGeometryFade(C);
  const viewer = {clock: {currentTime: 0}, scene: {mode: 3, globe: {getHeight: () => 0, tilesLoaded: true}},
    camera: {positionWC: new Cartesian3(126.92, 37.52, 100), positionCartographic: {longitude: 0, latitude: 0, height: 100000}}};
  const strengths = now => {fade.update(layer, viewer, now); return bodies.map(id => bytes.get(id)[3]);};
  assert.deepEqual(strengths(0), [0, 0, 0]);
  const halfway = strengths(450), arrived = strengths(5000);
  assert.ok(halfway.every((value, k) => value > 0 && value < arrived[k]), `${halfway} on the way to ${arrived}`);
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
  const column = entities.values.find(entity => entity.cylinder);
  assert.equal(column.cylinder.topRadius, FATO_NODE_RADIUS_M, 'a cylinder, where there are no bodies');
  assert.equal(column.cylinder.outline, false);
  assert.equal(scene.primitives.values.length, 1);
  assert.ok(scene.primitives.values[0].geometryInstances.every(instance => !instance.geometry.attributes.strength), 'nothing the plain fill could not read');
  assert.equal(scene.primitives.values[0].appearance.plain, true);
  assert.ok(entities.values.some(entity => entity.polyline && entity.aerodtRoute?.id === 'rl-1'), 'and a line for the climb');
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

test('the climbs and approaches of a FATO for both are one body, and each keeps its own height', async () => {
  const C = whole(), {layer, scene, entities} = setup(C);
  const inbound = {id: 'arrive', segment: 'G', from: 'rn-a', to: fatos[0].id, name: '착륙'};
  const port = {...fatos[0], role: 'both', landing_height_m: 20};
  await layer.show({nodes, fatos: [port], links: [...links, inbound]});
  assert.equal(scene.primitives.values.length, 1);
  const heights = id => rows(layer.primitive.geometryInstances.find(instance => instance.id === id).geometry.attributes.position.values, 3).map(point => point[2]);
  assert.ok(!layer.fills.has('way:arrive')); assert.deepEqual(layer.fills.get('way:rl-1').links, ['rl-1', 'arrive']);
  const low = Math.min(...heights('way:rl-1')); assert.ok(low > 79 && low < 82, `${low}: from half way between the two`);
  assert.ok(Math.max(...heights(`hub:${port.id}`)) >= 91.5, 'one upright tube as far as the higher of the two');
  assert.equal(layer.lines.get('rl-1').positions[0][2], 91.5); assert.equal(layer.lines.get('arrive').positions.at(-1)[2], 81.5, 'the way an approach is flown ends over the pad');
  assert.equal(entities.values.filter(entity => entity.polyline).length, 0);
  const mark = layer.markers.get(port.id);
  layer.setPhaseCodes(false);
  assert.deepEqual([mark.entity.label.text, mark.arrival.label.text], ['F1  이륙', 'F1  착륙']);
  layer.setPhaseCodes(true);
  assert.deepEqual([mark.entity.label.text, mark.arrival.label.text], ['F1 이륙 B', 'F1 착륙 J']);
});
