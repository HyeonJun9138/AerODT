import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RUNWAY_PAINT, mountDroneField, runwayAxis, runwayRectangles} from '../../../../digital_twin/visualization/web/drone_field.js';

class Options {
  constructor(options) {Object.assign(this, options);}
}
const C = {
  Cartesian2: class {constructor(x, y) {this.x = x; this.y = y;}},
  CircleGeometry: Options, PolygonGeometry: Options, PolygonHierarchy: Options, GeometryInstance: Options,
  GroundPrimitive: Options, Material: Options, MaterialAppearance: class extends Options {
    static MaterialSupport = {TEXTURED: {vertexFormat: {st: true}}};
  },
  PerInstanceColorAppearance: Options, ClassificationType: {TERRAIN: 'terrain'},
  Color: {fromCssColorString: css => css}, ColorGeometryInstanceAttribute: {fromColor: color => color},
  Cartesian3: {fromDegrees: (lon, lat) => [lon, lat]},
};
const pad = {at: [37.5473334, 127.1193925], radius_m: 2.6};
function mount(field) {
  const primitives = new Set();
  const scene = {groundPrimitives: {
    add(primitive) { primitives.add(primitive); primitive.ready = false; return primitive; },
    remove(primitive) { return primitives.delete(primitive); },
  }};
  const handle = mountDroneField(C, {scene}, {field}, {labels: false});
  return {handle, primitives};
}

test('one terrain surface carries the entire Gwangnaru pad and its painted H', () => {
  const {primitives} = mount({pads: [pad]});
  assert.equal(primitives.size, 1, 'ground classifications cannot compete for the same pad');
  const [surface] = primitives;
  assert.equal(surface.classificationType, C.ClassificationType.TERRAIN);
  assert.equal(surface.geometryInstances.length, 1);
  const {geometry} = surface.geometryInstances[0];
  assert.deepEqual(geometry.center, [pad.at[1], pad.at[0]]);
  assert.equal(geometry.radius, pad.radius_m + .11);
  assert.equal(surface.appearance.material.fabric.uniforms.padRadius, pad.radius_m);
});

test('weather and field light reach the pavement without remounting the runway or losing the practice pad',()=>{
  const runway={start:[37.546714,127.1189163],end:[37.5480963,127.1194259],width_m:30};
  const {handle,primitives}=mount({runway,pads:[pad]});
  for(const primitive of primitives)primitive.appearance.material.uniforms=primitive.appearance.material.fabric.uniforms;
  const original=[...primitives][0];
  handle.setLight({tones:{daylight:0},precipitation:{rain:.5,snow:0}});
  for(const primitive of primitives){
    const u=primitive.appearance.material.uniforms;
    assert.equal(u.pavementLight.x,0);
    assert.equal(u.pavementLight.y,.5);
  }
  handle.setLight({tones:{daylight:.7},precipitation:{rain:0,snow:.8}});
  handle.practiceGuide(true);
  assert.equal([...primitives][0],original);
  const next=[...primitives][1].appearance.material.fabric.uniforms;
  assert.equal(next.pavementSnow,.8);
  assert.equal(next.pavementLight.x,.7);
  assert.equal(next.pavementLight.y,0);
});

test('field readiness includes every runway and pad primitive in its own viewer', () => {
  const runway = {start: [37.546714, 127.1189163], end: [37.5480963, 127.1194259], width_m: 30};
  const {handle, primitives} = mount({runway, pads: [pad]});
  const other = mount({pads: [pad]});
  for (const primitive of primitives) {
    assert.equal(handle.ready, false);
    primitive.ready = true;
  }
  assert.equal(handle.ready, true);
  assert.equal(other.handle.ready, false);
  handle.destroy();
  assert.equal(primitives.size, 0);
});

// The runway's lines were polygons of their own over the asphalt. From the pilot's eye they are
// thinner than a pixel, so each small turn of the view lit different pixels: the lines broke into
// dashes that crawled (2026-11-21 user report; 11 to 23 of the runway's pixels changed for a fifth of
// a pixel's turn, none now). The runway is one surface that paints each pixel by how much of it a
// marking covers.
const gwangnaru = {start: [37.546714, 127.1189163], end: [37.5480963, 127.1194259], width_m: 30};

test('the runway is one surface: asphalt and paint cannot be drawn apart', () => {
  const {primitives} = mount({runway: gwangnaru});
  assert.equal(primitives.size, 1);
  const [surface] = primitives;
  assert.equal(surface.classificationType, C.ClassificationType.TERRAIN);
  assert.equal(surface.geometryInstances.length, 1);
  assert.deepEqual(surface.geometryInstances[0].geometry.vertexFormat, {st: true}, 'the surface knows where on itself a pixel is');
  const {fabric} = surface.appearance.material;
  assert.equal(fabric.type, 'DroneRunway');
  assert.equal(surface.appearance.flat, true);
  // Each marking's share of the pixel, from the pixel's own size on the ground.
  assert.match(fabric.source, /float alongPixel = fwidth\(along\), rightPixel = fwidth\(right\);/);
  assert.match(fabric.source, /float runwaySpan\(float at, float low, float high, float pixel\)/);
  assert.ok(fabric.source.match(/runwaySpan\(/g).length >= 10, 'every marking is weighed, none is all or nothing');
  assert.doesNotMatch(fabric.source, /[^h]step\(/, 'no hard edge inside the paint');
  // Mixed as light: a quarter of a pixel of white is a quarter of its light.
  assert.match(fabric.source, /vec3 light = mix\(runwayLight\(asphalt\.rgb\), runwayLight\(edgePaint\.rgb\), edge\);/);
  assert.match(fabric.source, /material\.diffuse = czm_gammaCorrect\(pavement\(pow\(light, vec3\(1\.0 \/ 2\.2\)\),vec2\(right,along\),track\)\);/);
  const source = readFileSync(new URL('../../../../digital_twin/visualization/web/drone_field.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /PerInstanceColorAppearance/, 'no marking is a polygon of its own');
});

test('the surface finds each marking where the rectangles put it', () => {
  const {primitives} = mount({runway: gwangnaru});
  const {uniforms, source} = [...primitives][0].appearance.material.fabric;
  const {length, heading} = runwayAxis(gwangnaru), width = gwangnaru.width_m;
  assert.ok(Math.abs(uniforms.sizeM.x - length) < 1e-9 && uniforms.sizeM.y === width);
  assert.ok(Math.abs(uniforms.axisEN.x - Math.sin(heading * Math.PI / 180)) < 1e-12 && Math.abs(uniforms.axisEN.y - Math.cos(heading * Math.PI / 180)) < 1e-12);
  // What the surface works out for a place, as its shader does: its own square is the outline's
  // bounds with north up, then along the runway from its start and right of its centre line.
  assert.match(source, /vec2 en = \(materialInput\.st - 0\.5\) \* extentM;\s+float along = dot\(en, axisEN\) \+ 0\.5 \* sizeM\.x;\s+float right = en\.x \* axisEN\.y - en\.y \* axisEN\.x;/);
  const rects = runwayRectangles(gwangnaru), [outline] = rects.asphalt;
  const lats = outline.map(p => p[0]), lons = outline.map(p => p[1]);
  const south = Math.min(...lats), north = Math.max(...lats), west = Math.min(...lons), east = Math.max(...lons);
  const place = ([lat, lon]) => {
    const en = [((lon - west) / (east - west) - .5) * uniforms.extentM.x, ((lat - south) / (north - south) - .5) * uniforms.extentM.y];
    return [en[0] * uniforms.axisEN.x + en[1] * uniforms.axisEN.y + .5 * uniforms.sizeM.x, en[0] * uniforms.axisEN.y - en[1] * uniforms.axisEN.x];
  };
  const near = (value, wanted) => assert.ok(Math.abs(value - wanted) < 1e-3, `${value} against ${wanted}`);
  // The outline's corners are the runway's own.
  for (const [k, [along, right]] of [[0, -width / 2], [length, -width / 2], [length, width / 2], [0, width / 2]].entries()) {
    const [a, r] = place(outline[k]); near(a, along); near(r, right);
  }
  const p = RUNWAY_PAINT, spans = rects.marks.map(({ring}) => {
    const at = ring.map(place), a = at.map(q => q[0]), r = at.map(q => q[1]);
    return [Math.min(...a), Math.max(...a), Math.min(...r), Math.max(...r)];
  });
  // A line down each side, the dashes of the centre line, a bar across each end.
  const edges = spans.filter(([a0, a1]) => a1 - a0 > length / 2);
  assert.equal(edges.length, 2);
  for (const [a0, a1, r0, r1] of edges) {
    near(a0, p.edgeEndM); near(a1, length - p.edgeEndM);
    near(Math.abs((r0 + r1) / 2), width / 2 - p.edgeInsetM); near(r1 - r0, 2 * p.edgeHalfM);
  }
  const dashes = spans.filter(([a0, a1, r0, r1]) => Math.abs(a1 - a0 - p.dashLongM) < 1e-3 && r1 - r0 < 1);
  assert.equal(dashes.length, 14);
  dashes.forEach(([a0, , r0, r1], k) => {near(a0, p.dashFirstM + k * p.dashEveryM); near(r0, -p.dashHalfM); near(r1, p.dashHalfM);});
  near(uniforms.dashEndM, Math.max(...dashes.map(([, a1]) => a1)));
  const bars = spans.filter(([a0, a1, r0, r1]) => r1 - r0 > width / 2 && a1 - a0 < 1);
  assert.deepEqual(bars.map(([a0, a1]) => +((a0 + a1) / 2).toFixed(3)), [p.barAtM, +(length - p.barAtM).toFixed(3)]);
  assert.equal(edges.length + dashes.length + bars.length, rects.marks.length, 'every rectangle is one of these');
  // And the shader's own numbers are these.
  for (const text of [`side - ${p.edgeHalfM.toFixed(3)}, side + ${p.edgeHalfM.toFixed(3)}`, `mod(along - ${p.dashFirstM.toFixed(3)}, ${p.dashEveryM.toFixed(3)})`,
    `runwaySpan(right, -${p.dashHalfM.toFixed(3)}, ${p.dashHalfM.toFixed(3)}, rightPixel)`, `runwaySpan(along, ${(p.barAtM - p.barHalfM).toFixed(3)}, ${(p.barAtM + p.barHalfM).toFixed(3)}, alongPixel)`])
    assert.ok([...primitives][0].appearance.material.fabric.source.includes(text), text);
});

test('a runway of another length ends its centre line where its last dash ends', () => {
  for (const metres of [40, 97, 160.3, 400]) {
    const short = {start: [37.5, 127.1], end: [37.5 + metres / 111320, 127.1], width_m: 18};
    const {primitives} = mount({runway: short});
    const {uniforms} = [...primitives][0].appearance.material.fabric;
    const dashes = runwayRectangles(short).marks.filter(({ring}) => {
      const north = ring.map(p => (p[0] - 37.5) * 111320);
      return Math.abs(Math.max(...north) - Math.min(...north) - RUNWAY_PAINT.dashLongM) < 1e-3;
    });
    const last = Math.max(...dashes.flatMap(({ring}) => ring.map(p => (p[0] - 37.5) * 111320)));
    assert.ok(Math.abs(uniforms.dashEndM - last) < 1e-3, `${metres} m: ${uniforms.dashEndM} against ${last}`);
    assert.ok(Math.abs(uniforms.sizeM.x - metres) < 1e-6 && Math.abs(uniforms.extentM.y - metres) < 1e-6 && Math.abs(uniforms.extentM.x - 18) < 1e-6);
  }
});

test('the practice guide is clipped before the runway and leaves one surface at the original launch point', () => {
  const runway = {start: [37.546714, 127.1189163], end: [37.5480963, 127.1194259], width_m: 30};
  const {handle, primitives} = mount({runway, pads: [pad]});
  const [strip, original] = primitives;
  strip.ready = original.ready = true;
  handle.practiceGuide(true);
  assert.equal(primitives.size, 2);
  assert.ok(primitives.has(strip));
  assert.ok(!primitives.has(original));
  const [,guide] = primitives;
  const {geometry} = guide.geometryInstances[0];
  assert.deepEqual(geometry.center, [pad.at[1], pad.at[0]]);
  assert.ok(geometry.radius > 5 && geometry.radius < 5.9);
  assert.equal(guide.appearance.material.fabric.uniforms.padRadius, pad.radius_m, 'the centre target stays at real size');
  assert.equal(handle.ready, false);
  guide.ready = true;
  handle.practiceGuide(true);
  assert.equal(handle.ready, true, 'changing between full-size models keeps the guide');
  assert.ok(primitives.has(guide));
  handle.practiceGuide(false);
  assert.ok(!primitives.has(guide));
  assert.equal([...primitives][1].geometryInstances[0].geometry.radius, pad.radius_m + .11);
  assert.equal(pad.radius_m, 2.6);
  handle.destroy();
  assert.equal(primitives.size, 0);
});
