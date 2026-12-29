// What stands on a deck is one solid drawing and one of glass (vertiport_deck_kit.js). The two layouts are the generator's
// own (models/vertiport_layout.py, eight stands for a 12 m aircraft): a split deck, where a pair of lounges shares a
// wall, and a radial one, where every cabinet has a heading of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deckKit, DeckKits, fireEquipment, freeOf} from '../../../visualization/web/vertiport_deck_kit.js';
import {DECK_PART_INDEX, deckPart} from '../../../visualization/web/vertiport_deck_parts.js';
import {chargerBoxes, deckFurniture, massingOf, shellOf} from '../../../visualization/web/vertiport_layer.js';
import {netBays} from '../../../visualization/web/vertiport_massing.js';

const layouts = JSON.parse(readFileSync(new URL('../fixtures/vertiport_deck_layouts.json', import.meta.url), 'utf8'));
const kitOf = layout => deckKit(layout, {boxes: chargerBoxes(layout, .02), furniture: deckFurniture(layout),
  net: netBays(layout, shellOf(layout), massingOf(layout).plan)});
const triangles = mesh => mesh.indices.length / 3;

test('every modelled piece unpacks to a closed set of corners in its own metres', () => {
  for (const name of Object.keys(DECK_PART_INDEX)) {
    const {positions, normals, colours, indices} = deckPart(name), corners = positions.length / 3;
    assert.equal(normals.length, positions.length);
    assert.equal(colours.length, corners * 4);
    assert.equal(indices.length % 3, 0);
    assert.ok(indices.every(i => i < corners), name);
    assert.equal(deckPart(name), deckPart(name), 'unpacked once');
  }
  assert.equal(deckPart('nothing of the kind'), null);
});

for (const [name, layout] of Object.entries(layouts)) {
  test(`${name}: a whole deck stays within its budget and each charger and lounge has a far piece`, () => {
    const kit = kitOf(layout);
    assert.ok(triangles(kit.solid) > 5000 && triangles(kit.solid) < 90000, `${triangles(kit.solid)}`);
    assert.ok(triangles(kit.sheer) < 1500);
    assert.ok(kit.solid.positions.every(Number.isFinite));
    assert.deepEqual(kit.standIns.map(s => s.id), [...layout.chargers.map(c => `charger:${c.id}`), ...layout.boarding_points.map(b => `boarding:${b.id}`)]);
    assert.ok(kit.standIns.reduce((sum, s) => sum + triangles(s.mesh), 0) < 12000);
  });

  test(`${name}: a cabinet turns its front to the stand it serves, at the size a person uses`, () => {
    const boxes = chargerBoxes(layout, .02);
    assert.equal(boxes.side, 2.376);
    assert.equal(boxes.height, 2.64);
    layout.chargers.forEach((charger, i) => {
      const gate = layout.gates.find(g => g.id === (charger.gate ?? layout.boarding_points.find(b => b.charger === charger.id)?.gate));
      const h = boxes.headings[i] * Math.PI / 180, to = [gate.center_m[0] - boxes.centres[i][0], gate.center_m[1] - boxes.centres[i][1]];
      assert.ok((Math.sin(h) * to[0] + Math.cos(h) * to[1]) / Math.hypot(...to) > .7, `${charger.id} looks at ${gate.id}`);
    });
  });

  test(`${name}: monitors and cabinets stand clear of aircraft, doors and walkways, inside the edge`, () => {
    const placed = fireEquipment(layout), free = freeOf(layout);
    assert.equal(placed.filter(p => p.kind === 'foam_monitor').length, 2);
    assert.ok(placed.filter(p => p.kind === 'fire_cabinet').length >= 2);
    for (const {at, inward} of placed) {
      assert.ok(free(at) > 0);
      for (const f of layout.fatos) assert.ok(Math.hypot(at[0] - f.center_m[0], at[1] - f.center_m[1]) > (f.safety_radius_m ?? f.radius_m) + 3);
      for (const g of layout.gates) assert.ok(Math.hypot(at[0] - g.center_m[0], at[1] - g.center_m[1]) > g.radius_m + 1.5);
      for (const b of layout.boarding_points) assert.ok(Math.hypot(at[0] - b.lounge.outside_m[0], at[1] - b.lounge.outside_m[1]) > 2.5);
      assert.ok(Math.abs(Math.hypot(...inward) - 1) < 1e-9);
    }
    assert.deepEqual(fireEquipment(layout), placed, 'the same places every time');
  });
}

test('lounges that share floor end at one wall, and nothing of either stands in the other', () => {
  const furniture = deckFurniture(layouts.split), shared = furniture.boarding.filter(p => p.party);
  assert.equal(shared.length, 2);
  assert.ok(deckFurniture(layouts.radial).boarding.every(p => !p.party));
  // The full model's envelope is an L (5.54 m of full depth, 4.33 m beyond; published in the manifest).
  const wall = JSON.parse(readFileSync(new URL('../../../models/visual_assets/procedural/vertiport_facilities/manifest.json', import.meta.url)))
    .assets.find(a => a.file === 'gate_lounge_party.glb').party_wall_m;
  const holds = (p, east, north) => {
    const h = (p.bearing - 90) * Math.PI / 180, x = [Math.cos(h), -Math.sin(h)], e = east - p.centre[0], n = north - p.centre[1];
    const a = e * x[0] + n * x[1] + p.size[0] / 2, d = e * x[1] - n * x[0] + p.size[1] / 2;
    return a > .02 && d > .02 && a < p.size[0] - .02 && d < (a > wall.from ? wall.depth : p.size[1]) - .02;
  };
  const doors = layouts.split.boarding_points;
  for (const point of doors) for (const room of shared) {
    assert.equal(holds(room, ...point.lounge.outside_m), false, 'nothing in front of a door');
    if (room.id === point.id) for (const place of [...point.lounge.queue_m, ...point.lounge.aisle_m, ...point.lounge.lift_way_m, ...point.lounge.crew_m.spots])
      assert.equal(holds(room, ...place), true, 'everybody still has their place inside');
  }
  for (const p of shared) for (const q of shared) if (p.id !== q.id)
    for (let e = -5; e <= 5; e += .1) for (let n = -5; n <= 5; n += .1) {
      const at = [p.centre[0] + e, p.centre[1] + n];
      assert.ok(!(holds(p, ...at) && holds(q, ...at)), `${p.id} and ${q.id}`);
    }
});

// As much of the engine as a kit needs.
function engine() {
  const made = [], bag = name => class {constructor(options) {Object.assign(this, options); this.is = name;}};
  class Primitive {constructor(options) {Object.assign(this, options); this.ready = false; made.push(this);
    this.held = new Map([].concat(options.geometryInstances).map(i => [i.id, {show: [1]}]));}
  getGeometryInstanceAttributes(id) {return this.ready ? this.held.get(id) : undefined;}}
  class Show {constructor(value) {this.value = value;} static toValue(value) {return [Number(value)];}}
  const C = {Primitive, Geometry: bag('geometry'), GeometryAttribute: bag('attribute'), GeometryInstance: bag('instance'),
    PerInstanceColorAppearance: bag('appearance'), ShowGeometryInstanceAttribute: Show, Transforms: {eastNorthUpToFixedFrame() {}},
    ComponentDatatype: {UNSIGNED_BYTE: 1, FLOAT: 2, DOUBLE: 3}, PrimitiveType: {TRIANGLES: 4}, ShadowMode: {DISABLED: 0, CAST_ONLY: 2},
    BoundingSphere: {fromVertices: () => ({})}, Cartesian3: class {static distance(a, b) {return Math.abs(a.x - b.x);}},
    Matrix4: class {static clone(m) {return {...m};} static getTranslation(m) {return {x: m.x};}}};
  const list = new Set(), scene = {camera: {positionWC: {x: 0}}, requestRender() {}, primitives: {add(p) {list.add(p); return p;}, remove(p) {return list.delete(p);}}};
  return {C, scene, made, list};
}

test('a deck is two drawings; a full model that comes up moves its far piece aside, and back when it goes', () => {
  const {C, scene, made, list} = engine(), layout = layouts.split;
  assert.equal(DeckKits.able(C, scene), true);
  assert.equal(DeckKits.able({}, scene), false);
  const kits = new DeckKits(C, scene);
  let asked = 0;
  const make = () => {asked++; return kitOf(layout);};
  kits.set('P', make, {layout, matrix: {x: 10}});
  assert.equal(list.size, 2);
  const [solid] = made, piece = kits.standIn('P', `charger:${layout.chargers[0].id}`), shown = () => solid.held.get(`charger:${layout.chargers[0].id}`).show[0];
  piece.show = false;
  assert.equal(shown(), 1, 'the engine has not put the kit on the card yet');
  solid.ready = true; kits.tick();
  assert.equal(shown(), 0);
  piece.show = true;
  assert.equal(shown(), 1);
  // the same layout on ground measured anew is moved, not built
  kits.set('P', make, {layout, matrix: {x: 50}, far: 100});
  assert.equal(asked, 1); assert.equal(solid.modelMatrix.x, 50);
  kits.tick(); assert.equal(solid.show, true);
  scene.camera.positionWC = {x: 400}; kits.tick(); assert.equal(solid.show, false);
  scene.camera.positionWC = {x: 0}; kits.setVisible(false); assert.equal(solid.show, false);
  kits.destroy(); assert.equal(list.size, 0);
});
