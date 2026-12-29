import {covers} from './owned_files.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {
  GLASS_ALPHA, LIT_IMAGE, LitImageMaterialProperty, SUN_SHADING, litImageReady, structureFragment, sunLit,
} from '../../../visualization/web/vertiport_materials.js';
import {BaseStructures} from '../../../visualization/web/vertiport_base.js';
import {Sleeve, sleeveMesh} from '../../../visualization/web/vertiport_windsock.js';
import {windVector} from '../../../visualization/web/drone_windsock.js';
import {updateAircraftLight} from '../../../visualization/web/kp2_optics.js';
import {VertiportFacilityDetail} from '../../../visualization/web/vertiport_facility_detail.js';
import {paintElevations} from '../../../visualization/web/vertiport_architecture.js';
import {PAINT, paintApron} from '../../../visualization/web/vertiport_paint.js';
import {shellOf} from '../../../visualization/web/vertiport_layer.js';

const read = name => readFileSync(new URL(`../../../visualization/web/${name}`, import.meta.url), 'utf8');

class DirectionalLight {}
// Enough of Cesium to build a building's primitives and its materials.
const cesium = () => ({
  DirectionalLight,
  Event: class {},
  Cartesian2: class {constructor(x, y) {this.x = x; this.y = y;}},
  Cartesian3: class {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}},
  Material: {DefaultImageId: 'default-image', _materialCache: {added: [], addMaterial(type, definition) {this.added.push({type, definition});}}},
  Color: {fromCssColorString: css => ({css, withAlpha(alpha) {return {css, alpha};}})},
  ColorGeometryInstanceAttribute: {fromColor: color => ({color})},
  ShowGeometryInstanceAttribute: class {constructor(show) {this.show = show;}},
  PerInstanceColorAppearance: class {constructor(options) {Object.assign(this, options);}},
  GeometryInstance: class {constructor(options) {Object.assign(this, options);}},
  Geometry: class {constructor(options) {Object.assign(this, options);}},
  GeometryAttribute: class {constructor(options) {Object.assign(this, options);}},
  ComponentDatatype: {DOUBLE: 'double', FLOAT: 'float'}, PrimitiveType: {TRIANGLES: 'triangles'},
  BoundingSphere: {fromVertices: values => ({vertices: values.length})},
  Primitive: class {constructor(options) {Object.assign(this, options);}},
  Matrix4: Object.assign(class {}, {clone: (matrix, result) => Object.assign(result ?? {}, matrix),
    getTranslation: (matrix, result) => Object.assign(result, matrix.origin ?? {x: 0, y: 0, z: 0})}),
});
const sceneWith = light => ({light, primitives: {values: [], add(item) {this.values.push(item); return item;}, remove(item) {this.values = this.values.filter(value => value !== item); return true;}}});
const triangle = {positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2], triangles: 1};
const building = {groups: [{name: 'wall', color: '#aaaaaa', ...triangle}, {name: 'glass', color: '#335566', gloss: true, ...triangle},
  {name: 'post', color: '#777777', tier: 'detail', ...triangle}, {name: 'net', color: '#222222', tier: 'sheer', alpha: 0.4, ...triangle}]};

// A recording 2D context with gradients, for the painters.
class Recording {
  constructor() {this.ops = []; this.fillStyle = ''; this.strokeStyle = ''; this.lineWidth = 1; this.globalCompositeOperation = 'source-over';}
  note(op, args) {this.ops.push({op, args, fill: this.fillStyle, stroke: this.strokeStyle, width: this.lineWidth, mode: this.globalCompositeOperation});}
  fillRect(...args) {this.note('fillRect', args);} strokeRect(...args) {this.note('strokeRect', args);}
  beginPath() {} closePath() {} moveTo() {} lineTo() {} arc(...args) {this.note('arc', args);}
  stroke() {this.note('stroke', []);} fill() {this.note('fill', []);}
  setLineDash() {} fillText(...args) {this.note('fillText', args);} measureText(text) {return {width: text.length * 6};}
  save() {} restore() {} translate() {} rotate() {}
  createLinearGradient(...at) {return {gradient: at, stops: [], addColorStop(offset, colour) {this.stops.push([offset, colour]);}};}
}
const createCanvas = (width, height) => {const ctx = new Recording(); return {width, height, ctx, getContext: () => ctx};};
const layout = {
  frame: {latitude: 37.5, longitude: 127, heading_deg: 0},
  dimensions: {charger_size_m: 2.4},
  platform: {corners_m: [[-70, -50], [70, -50], [70, 50], [-70, 50]], height_m: 30},
  fatos: [{id: 'F1', role: 'takeoff', center_m: [-30, 28], radius_m: 12, tlof_radius_m: 6.6, safety_radius_m: 16}],
  gates: [{id: 'G1', marking: 'G1', center_m: [-30, -20], radius_m: 9.6}],
  chargers: [{id: 'C1', center_m: [-30, -34]}],
  boarding_points: [{id: 'B1', center_m: [-24, -34], size_m: [2.6, 3.6]}],
  edges: [{id: 'E1', width_m: 11.2, points_m: [[-30, -20], [-30, 28]]}],
};

test('the sun shades a building only while the scene is lit by a chosen sun', () => {
  const C = cesium();
  assert.equal(sunLit(C, {light: new DirectionalLight()}), true);
  assert.equal(sunLit(C, {light: {}}), false, "Cesium's own light follows the clock, not the look");
  assert.equal(sunLit(C, {}), false);
  assert.equal(sunLit({}, {light: new DirectionalLight()}), false);
  assert.equal(sunLit(null, null), false);
});

test('a lit building is shaded from the light, its glass mirrors the sky, and an unlit one is as Cesium draws it', () => {
  const lit = structureFragment({lit: true}), plain = structureFragment(), sheer = structureFragment({lit: true, sheer: true});
  assert.ok(lit.includes(SUN_SHADING) && sheer.includes(SUN_SHADING));
  assert.match(lit, /czm_normal \* vec3\(0\.0, 0\.0, 1\.0\)/, "up is the building frame's own z");
  assert.match(lit, /aerodtSunLit\(color\.rgb, n, up, sun\)/);
  assert.match(lit, /float glass = 1\.0 - step\(0\.75, color\.a\)/, 'glass is told by its alpha');
  assert.match(lit, /out_FragColor = vec4\(mix\(shaded, aerodtGlass\(shaded, n, toEye, up, sun\), glass\), 1\.0\)/, 'and the marker never reaches the frame');
  assert.ok(GLASS_ALPHA < 0.75 && GLASS_ALPHA > 0);
  assert.doesNotMatch(plain, /aerodtSunLit/);
  assert.match(plain, /czm_phong\(toEye, material, czm_lightDirectionEC\)/);
  assert.match(plain, /material\.alpha = 1\.0;/, 'unlit too, an opaque building writes no transparency');
  assert.match(sheer, /mix\(color\.a, min\(1\.0, color\.a \+ 0\.42\), graze\)/, 'a net closes up as it is looked along');
  for (const source of [lit, plain, sheer]) {
    assert.match(source, /in vec3 v_positionEC;\s+in vec3 v_normalEC;\s+in vec4 v_color;/, "the per-instance colour appearance's own varyings");
    assert.match(source, /#ifdef FACE_FORWARD/);
  }
  // The light: no direct sun below the horizon, less of it under cloud, and
  // less of everything at night.
  assert.match(SUN_SHADING, /czm_lightColorHdr/);
  assert.match(SUN_SHADING, /smoothstep\(-0\.06, 0\.10, dot\(sun, up\)\)/);
  assert.match(SUN_SHADING, /pow\(1\.0 - max\(dot\(n, toEye\), 0\.0\), 3\.0\)/, 'glass mirrors more the more it is looked along');
});

test('a building is one opaque primitive whatever it is made of, and changes light without being rebuilt', () => {
  const C = cesium(), scene = sceneWith(new DirectionalLight());
  const bases = new BaseStructures(C, scene);
  assert.equal(bases.lit, true);
  const primitive = bases.set('vp', {mesh: building, matrix: {origin: {x: 1, y: 2, z: 3}}, key: 'a'});
  assert.equal(scene.primitives.values.length, 3, 'the mass, the fine parts and the see-through ones');
  assert.deepEqual(primitive.geometryInstances.map(instance => instance.attributes.color.color.alpha), [1, GLASS_ALPHA]);
  assert.match(primitive.appearance.fragmentShaderSource, /aerodtSunLit/);
  assert.equal(primitive.appearance.translucent, false);
  const [detail, sheer] = scene.primitives.values.slice(1);
  assert.match(detail.appearance.fragmentShaderSource, /aerodtSunLit/);
  assert.equal(sheer.appearance.translucent, true);
  assert.equal(sheer.appearance.closed, false);
  assert.match(sheer.appearance.fragmentShaderSource, /graze/);
  assert.equal(sheer.geometryInstances[0].attributes.color.color.alpha, 0.4);
  // The look goes plain: the same primitives, shaded Cesium's way.
  scene.light = {};
  bases.tick();
  assert.equal(bases.lit, false);
  assert.equal(scene.primitives.values[0], primitive, 'nothing is rebuilt');
  assert.doesNotMatch(primitive.appearance.fragmentShaderSource, /aerodtSunLit/);
  assert.equal(sheer.appearance.fragmentShaderSource, undefined, "a plain net is Cesium's own translucent colour");
  assert.equal(bases.setLit(false), false, 'asking for the light it has changes nothing');
  // A faint building is being edited: plain colour, faint all over, glass included.
  bases.set('vp', {mesh: building, matrix: {origin: {x: 1, y: 2, z: 3}}, key: 'b', fade: 0.3});
  const faint = scene.primitives.values[0];
  assert.equal(faint.appearance.fragmentShaderSource, undefined);
  assert.equal(faint.appearance.translucent, true);
  assert.deepEqual(faint.geometryInstances.map(instance => instance.attributes.color.color.alpha), [0.3, 0.3]);
  bases.destroy();
  assert.equal(scene.primitives.values.length, 0);
});

test('windows, roof lights, and GLBs use the same weather as the deck without rebuilding or crossing views', () => {
  const C = cesium(), scene = sceneWith(new DirectionalLight());
  C.Cartesian4 = class {constructor(x,y,z,w) {Object.assign(this,{x,y,z,w});}};
  C.UniformType = {VEC4:'vec4'};
  let released = 0;
  C.CustomShader = class {constructor(options) {Object.assign(this,options);} destroy(){released++;}};
  const layer = new VertiportFacilityDetail(C,scene);
  const air = layer.shader.uniforms.u_facilitySky.value;
  const mesh = {groups:[...building.groups,{name:'downlight',tier:'detail',color:'#ffe5bd',...triangle}]};
  const bases = new BaseStructures(C,scene);
  const shell = bases.set('vp',{mesh,matrix:{origin:{x:1,y:2,z:3}},key:'one'});
  const wall = new LitImageMaterialProperty(C,{scene,image:{}});
  const other = new LitImageMaterialProperty(C,{scene:{},image:{}});
  updateAircraftLight(C,scene,{tones:{daylight:.1},precipitation:{rain:.8,snow:0}},16);
  assert.equal(wall.getValue().vpClimate,air);
  assert.equal(shell.appearance.uniforms.u_vpClimate,air);
  const detail = scene.primitives.values[1];
  assert.equal(detail.appearance.uniforms.u_vpClimate,air);
  assert.equal(detail.geometryInstances[1].attributes.color.color.alpha,.875);
  assert.deepEqual([air.x,air.y,air.z,air.w],[.1,.8,0,16]);
  updateAircraftLight(C,scene,{tones:{daylight:.7},precipitation:{snow:1}},16);
  assert.deepEqual([air.x,air.y,air.z,air.w],[.7,0,1,16]);
  assert.equal(other.getValue().vpClimate.z,0);
  updateAircraftLight(C,scene,null,0);
  assert.deepEqual([air.x,air.y,air.z,air.w],[1,0,0,0]);
  layer.destroy();layer.destroy();assert.equal(released,1);
});

test('a painted wall or deck takes the same light through a material of its own', () => {
  const C = cesium();
  assert.equal(litImageReady({}), false, 'a Cesium without custom materials keeps the plain image');
  assert.equal(litImageReady(C), true);
  assert.equal(litImageReady(C), true);
  assert.equal(C.Material._materialCache.added.length, 1, 'registered once');
  const {type, definition} = C.Material._materialCache.added[0];
  assert.equal(type, LIT_IMAGE);
  assert.deepEqual(Object.keys(definition.fabric.uniforms), ['image', 'repeat', 'up', 'lit', 'vpClimate', 'rooms', 'relief', 'eave']);
  assert.equal(definition.fabric.uniforms.vpClimate.x, 1);
  assert.equal(definition.translucent, false);
  const source = definition.fabric.source;
  assert.match(source, /float glass = clamp\(\(1\.0 - texel\.a\) \* 2\.0, 0\.0, 1\.0\)/, "the picture's alpha says where it is glass");
  assert.match(source, /czm_viewRotation \* up/, 'up comes from where the building stands');
  assert.match(source, /material\.diffuse = vec3\(0\.0\);\s+material\.emission = /, 'nothing is left for the camera light to add');
  assert.match(source, /if \(lit < 0\.5\) \{\s+material\.diffuse = albedo;/, 'and the plain look is the plain image');
  let lit = true;
  const image = {canvas: true}, up = new C.Cartesian3(0, 0, 1);
  const property = new LitImageMaterialProperty(C, {image, up, lit: () => lit});
  assert.equal(property.getType(), LIT_IMAGE);
  assert.equal(property.isConstant, false, 'read every frame, so a change of look is a uniform');
  const uniforms = property.getValue(0, {});
  assert.equal(uniforms.image, image);
  assert.equal(uniforms.up, up);
  assert.deepEqual([uniforms.repeat.x, uniforms.repeat.y, uniforms.lit], [1, 1, 1]);
  lit = false;
  assert.equal(property.getValue(0, uniforms).lit, 0);
  assert.equal(property.equals(property), true);
  assert.equal(property.equals(new LitImageMaterialProperty(C, {image, up})), false, 'each surface is its own batch');
  // The layer uses it for every wall and deck that is not being edited.
  const layer = read('vertiport_layer.js');
  assert.match(layer, /material: this\.picture\(span\.canvas, tint, state\.world\.origin, new C\.Cartesian2\(1, 1\),\s+wallMeasures\(/);
  assert.match(layer, /material: this\.picture\(painted\.canvas, tint, state\.world\.origin\)/);
  assert.match(layer, /if \(tint\.transparent \|\| !litImageReady\(C\)/);
  // And the deck a pilot is close to takes it too, so coming into range is no change of brightness.
  const close = read('vertiport_pilot_detail.js');
  assert.match(close, /if\(lit>0\.5\)\{vec3 up=normalize\(czm_normal\*vec3\(0\.0,0\.0,1\.0\)\);c=aerodtSunLit\(c,up,up,normalize\(czm_lightDirectionEC\)\);\}/);
  assert.match(close, /uniforms\.lit=next\?1:0/);
});

test('a painted wall has panels, panes that differ, glass marked as glass, and the shade of what oversails it', () => {
  const shell = shellOf(layout);
  const {elevations} = paintElevations(layout, shell, 17, createCanvas);
  const side = elevations.find(span => span.kind === 'side' && span.face === 'entry');
  const ops = side.canvas.ctx.ops;
  const glazed = ops.filter(op => op.mode === 'destination-out');
  assert.ok(glazed.length >= 5, 'every band of glazing on every floor gives up half its opacity');
  assert.ok(glazed.every(op => op.op === 'fillRect' && op.fill === 'rgba(0,0,0,0.5)'));
  assert.equal(side.canvas.ctx.globalCompositeOperation, 'source-over', 'and the painter is left as it was found');
  // Frames and blinds go on after the glazing is marked, so they are not glass.
  const last = ops.lastIndexOf(glazed.at(-1));
  assert.ok(ops.slice(last + 1).some(op => op.fill === 'rgba(25,34,35,.24)'), 'mullions over the glass');
  assert.ok(ops.some(op => op.fill === 'rgba(224,226,217,.62)'), 'some blinds are down');
  assert.ok(ops.some(op => op.fill === 'rgba(6,14,18,.17)') && ops.some(op => op.fill === 'rgba(214,232,236,.11)'), 'no two panes quite the same');
  assert.ok(ops.filter(op => op.fill === 'rgba(18,24,26,.17)').length > 20, 'the cladding is jointed panel by panel');
  const shades = ops.filter(op => op.fill?.gradient && op.fill.stops.some(([, colour]) => colour.startsWith('rgba(18,24,26')));
  assert.equal(shades.length, 2, 'shade under the overhang, grime at the foot');
  assert.deepEqual(shades[0].fill.stops.map(([, colour]) => colour), ['rgba(18,24,26,0.3)', 'rgba(18,24,26,0)'], 'darkest right under what oversails');
  assert.equal(ops.at(-1), shades[1], 'the weather goes on last, over everything');
  // The same wall is the same wall: painted twice, stroke for stroke.
  const again = paintElevations(layout, shell, 17, createCanvas).elevations.find(span => span.kind === 'side' && span.face === 'entry');
  assert.deepEqual(again.canvas.ctx.ops.map(op => [op.op, op.fill?.gradient ? 'gradient' : op.fill, ...op.args]),
    ops.map(op => [op.op, op.fill?.gradient ? 'gradient' : op.fill, ...op.args]));
  // A curve carries no glazing, so none of it is marked as glass.
  const corner = elevations.find(span => span.kind === 'corner');
  assert.equal(corner.canvas.ctx.ops.filter(op => op.mode === 'destination-out').length, 0);
});

test('a painted deck is worn like one: edged asphalt, a polished lane, rubber, stains, and shade round what stands on it', () => {
  const ops = paintApron(layout, '시험', createCanvas).canvas.ctx.ops;
  assert.equal(ops[0].fill, PAINT.deck);
  const strokes = ops.filter(op => op.op === 'stroke');
  const kerb = strokes.findIndex(op => op.stroke === PAINT.kerb), asphalt = strokes.findIndex(op => op.stroke === PAINT.asphalt);
  assert.ok(kerb >= 0 && kerb < asphalt, 'the dark edge goes down before the lane');
  assert.ok(strokes[kerb].width > strokes[asphalt].width, 'and stands out either side of it');
  assert.equal(strokes.filter(op => op.stroke === PAINT.worn).length, 2, 'the middle of the lane is polished paler, in two steps');
  assert.ok(ops.filter(op => op.op === 'fill' && op.fill === PAINT.rubber).length >= 20, 'rubber where aircraft touch down and stand');
  assert.ok(ops.filter(op => op.op === 'fill' && (op.fill === PAINT.stain || op.fill === PAINT.bleach)).length >= 30, 'and stains across the concrete');
  assert.equal(ops.filter(op => op.op === 'fillRect' && op.fill === PAINT.contact).length, 6, 'three steps of shade round the cabinet and round the shelter');
  assert.equal(strokes.filter(op => op.stroke === PAINT.grime).length, 2, 'dirt along the deck edge');
  assert.ok(ops.some(op => op.fill?.gradient), 'one long change of tone across the whole deck');
  // None of it competes with a marking: every wear colour is all but transparent.
  for (const name of ['stain', 'bleach', 'grime', 'worn', 'rubber', 'contact']) {
    const alpha = Number(PAINT[name].match(/,([\d.]+)\)$/)[1]);
    assert.ok(alpha > 0 && alpha <= 0.08, `${name} is ${alpha}`);
  }
  // The centreline is painted after all of it, at full strength.
  const centreline = ops.findLastIndex(op => op.op === 'stroke' && op.stroke === PAINT.centreline);
  assert.ok(centreline > ops.findLastIndex(op => op.op === 'stroke' && op.stroke === PAINT.worn));
});

test('the roof sleeve follows the drone wind in geographic axes, droops, fills and flutters without moving the hoop', () => {
  const sleeve = new Sleeve(class {}, [12, -7, 35]);
  const mouth = sleeve.rings[0], tail = sleeve.rings.at(-1);
  const air = (from, speed) => {
    const [north, east] = windVector(from, speed);
    return [east, north];
  };
  sleeve.update(0, [0, 0]);
  assert.ok(tail.z < -2 && tail.w < .07);
  sleeve.update(2, air(270, 3));
  assert.ok(tail.x > 1 && tail.z > -2 && tail.z < -1);
  sleeve.update(4, air(270, 9));
  assert.ok(tail.x > 2.5 && Math.abs(tail.z) < .2 && tail.w > .1);
  const hoop = {...mouth}, before = {...tail};
  sleeve.update(4.2, air(270, 9));
  assert.deepEqual({...mouth}, hoop);
  assert.notDeepEqual({...tail}, before);
  const held = {...tail};
  sleeve.update(4.2, air(270, 9));
  assert.deepEqual({...tail}, held, 'the same flight time gives the same picture');
  sleeve.update(4.22, air(90, 9));
  assert.ok(tail.x > 2, 'a wind reversal does not snap the swivel');
  sleeve.update(6, air(90, 9));
  assert.ok(tail.x < -2.5);
  sleeve.update(8, air(179, 9));
  sleeve.update(8.13, air(181, 9));
  assert.ok(tail.y > 2.5, 'the swivel crosses north the short way');
  for (const from of [0, 43, 90, 180, 270]) for (const speed of [0, .05, 2, 7.7, 12, 150]) {
    sleeve.update(sleeve.last + 2, air(from, speed));
    for (const ring of sleeve.rings) {
      assert.ok(Math.hypot(ring.x, ring.y, ring.z) + ring.w < 3);
      assert.ok(Math.hypot(ring.x, ring.y) > ring.w + .08);
    }
  }
});

test('the sleeve is an open, striped skin with no triangles capping its ends', () => {
  const {positions, indices, colors} = sleeveMesh();
  assert.equal(colors.length / 4, positions.length / 3);
  assert.ok(positions.every(Number.isFinite));
  assert.ok(indices.every(i => i >= 0 && i < positions.length / 3));
  const orange = new Set(), white = new Set();
  for (let i = 0; i < positions.length / 3; i++) {
    const x = positions[i * 3];
    if (x < 0 || Number.isInteger(x)) continue;
    (colors[i * 4 + 1] < 150 ? orange : white).add(Math.floor(x));
  }
  assert.deepEqual([...orange], [0, 2, 4]);
  assert.deepEqual([...white], [1, 3]);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3).map(j => positions[j * 3]);
    assert.ok(a !== b || a !== c);
  }
});

test('near roofs follow the local sky and clock with one reusable draw, released with the building', () => {
  const C = cesium(), scene = sceneWith(null), listeners = new Set();
  C.Cartesian4 = class {};
  C.SceneMode = {SCENE3D: 3};
  C.BoundingSphere = class {static fromVertices() {return {}; }};
  C.Matrix4.multiplyByTranslation = (matrix, offset, result) => Object.assign(result, {z: matrix.origin.z + offset.z});
  scene.mode = 3;
  scene.preRender = {addEventListener(fn) {listeners.add(fn); return () => listeners.delete(fn);}};
  const wind = [8, 0], view = {z: 1};
  scene.aerodtAtmosphere = {active: true, parameters: {precipitation: {wind}}, values: {view}};
  const eye = {x: 0, y: 0, z: 4000};
  scene.camera = {positionWC: eye};
  const bases = new BaseStructures(C, scene), mesh = {...building, massing: {windsock: [12, -5, 35]}};
  const put = z => bases.set('port', {mesh, key: 'fixed', matrix: {origin: {x: 0, y: 0, z}}});
  put(50);
  assert.equal(scene.primitives.values.length, 3);
  assert.equal(listeners.size, 0);
  eye.z = 120; bases.tick();
  const draw = scene.primitives.values.at(-1), tail = draw.appearance.uniforms.u_sleeve5;
  assert.equal(draw.modelMatrix.z, 85);
  assert.ok(tail.x > 2);
  assert.equal(listeners.size, 1);
  wind[0] = 0; wind[1] = -8; view.z = 3;
  for (const render of listeners) render();
  assert.ok(tail.y < -2);
  eye.z = 1200; bases.tick();
  const previous = {...tail};
  view.z = 3.05;
  for (const render of listeners) render();
  assert.deepEqual({...tail}, previous, 'a distant sleeve reuses the previous pose');
  view.z = 3.3;
  for (const render of listeners) render();
  assert.notDeepEqual({...tail}, previous);
  scene.light = new DirectionalLight();
  put(60); bases.tick();
  assert.equal(draw.modelMatrix.z, 95);
  assert.equal(draw.appearance.uniforms.u_sleeve5, tail);
  assert.match(draw.appearance.fragmentShaderSource, /aerodtSunLit/);
  scene.mode = 2; bases.tick();
  assert.equal(draw.show, false);
  assert.equal(listeners.size, 0);
  scene.mode = 3; bases.tick();
  bases.setVisible(false);
  assert.equal(draw.show, false);
  assert.equal(listeners.size, 0);
  bases.setVisible(true);
  eye.z = 4000; bases.tick();
  assert.equal(listeners.size, 0);
  eye.z = 100; bases.tick();
  assert.equal(draw.show, true);
  assert.equal(scene.primitives.values.length, 4);
  bases.destroy();
  assert.equal(listeners.size, 0);
  assert.equal(scene.primitives.values.length, 0);
});

test('the module that owns the map owns the materials and their test', () => {
  const spec = JSON.parse(readFileSync(new URL('../../../platform/modules/visualization.module.json', import.meta.url), 'utf8'));
  assert.ok(covers(spec.owns, 'visualization/web/vertiport_materials.js'));
  assert.ok(spec.owns.includes('tests/web_live/browser/vertiport_materials.test.mjs'));
});

test('a distant vertiport does no synchronous primitive work until approached, using the latest placement and sun', () => {
  const C=cesium(), scene=sceneWith(null), eye={x:0,y:0,z:120000};
  scene.camera={positionWC:eye};
  const bases=new BaseStructures(C,scene), put=(id,z)=>bases.set(id,{mesh:building,
    matrix:{origin:{x:0,y:0,z}},key:'same',far:16000});
  put('port',0);put('moved',260);put('removed',10);
  assert.equal(scene.primitives.values.length,0);
  assert.equal(bases.clear('removed'),true);
  put('port',2000);
  scene.light=new DirectionalLight();
  bases.setVisible(false);eye.z=19800;
  assert.equal(bases.tick(),0);
  assert.equal(scene.primitives.values.length,0);
  bases.setVisible(true);eye.z=18250;
  assert.equal(bases.tick(),0);
  const [mass,detail,sheer]=scene.primitives.values;
  assert.equal(mass.show,false,'primed outside the unchanged visibility threshold');
  assert.equal(mass.modelMatrix.origin.z,2000);
  assert.match(mass.appearance.fragmentShaderSource,/aerodtSunLit/);
  eye.z=18000;
  assert.equal(bases.tick(),1);
  assert.equal(mass.show,true);assert.equal(detail.show,false);assert.equal(sheer.show,false);
  eye.z=2000;
  assert.equal(bases.tick(),2);
  assert.equal(scene.primitives.values.length,6);
  assert.ok(scene.primitives.values.every(p=>p.show));
  eye.z=95000;
  put('pending',0);bases.destroy();
  eye.z=0;
  assert.equal(bases.tick(),0);assert.deepEqual(scene.primitives.values,[]);
});

test('watched, a building comes up a part at a time, the nearest first and each finer tier near its own distance', () => {
  const C=cesium(), scene=sceneWith(null), eye={x:0,y:0,z:40000};
  scene.camera={positionWC:eye};
  const bases=new BaseStructures(C,scene,{paced:true}), at=z=>({origin:{x:0,y:0,z}}), count=()=>scene.primitives.values.length;
  bases.set('far',{mesh:building,matrix:at(-9000),key:'k',far:16000});
  bases.set('near',{mesh:building,matrix:at(0),key:'k',far:16000});
  assert.equal(count(),0);assert.equal(bases.pending,0,'neither is near enough yet');
  eye.z=7500;
  assert.equal(bases.pending,2);
  bases.tick();
  assert.deepEqual([...bases.byId.keys()],['near'],'the nearest mass first');
  assert.equal(count(),1,'and only its mass: the finer tiers stop at 2.5 and 5 km');
  assert.equal(bases.byId.get('near').later.length,2);
  bases.tick(false);assert.equal(count(),1,'not in a frame that has built already');
  bases.tick();assert.deepEqual([...bases.byId.keys()],['near','far']);
  for(let k=0;k<4;k++)bases.tick();
  assert.equal(count(),2);assert.equal(bases.pending,0);
  eye.z=5800;assert.equal(bases.pending,1);bases.tick();
  const near=bases.byId.get('near');
  assert.deepEqual(near.extras.map(e=>e.tier),['sheer']);assert.equal(near.extras[0].primitive.show,false,'ready before its distance');
  eye.z=4900;bases.tick();assert.equal(near.extras[0].primitive.show,true);
  eye.z=3400;bases.tick();
  assert.deepEqual(near.extras.map(e=>e.tier),['sheer','detail']);assert.equal(near.later.length,0);
  // Moved, every part goes along, also one still to come; replaced, it is whole again in the same frame.
  const far=bases.byId.get('far');
  bases.set('far',{mesh:building,matrix:at(-9100),key:'k',far:16000});
  assert.equal(bases.byId.get('far'),far);assert.equal(far.primitive.modelMatrix.origin.z,-9100);
  const before=count();
  bases.set('near',{mesh:building,matrix:at(0),key:'other',far:16000});
  assert.equal(count(),before);assert.equal(bases.byId.get('near').extras.length,2,'nothing blinks');
  // Behind a cover a frame goes on for as long as it is given.
  eye.z=-8000;bases.tick(true,1000);
  assert.equal(bases.byId.get('far').extras.length,2);assert.equal(bases.pending,0);
  bases.destroy();assert.equal(count(),0);
});
