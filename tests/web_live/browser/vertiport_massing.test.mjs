import {covers} from './owned_files.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {
  DECK_SLAB_M, DOOR_CLEAR_M, GARAGE_FLOOR_M, MASSING_FROM_M, NET_OUT_M, SCREEN_CALM_M, TOWER_CLEAR_M, TOWER_OUT_M, TOWER_UP_M, TOWER_W_M,
  fatoGap, insetRing, massingColour, massingMesh, massingPlan, screenRuns, siteSeed, stations, towerSites, trace,
} from '../../../visualization/web/vertiport_massing.js';
import {baseOf, massingOf, shellOf} from '../../../visualization/web/vertiport_layer.js';
import {DETAIL_REACH_M, SHEER_REACH_M, entranceOf, ringOf} from '../../../visualization/web/vertiport_base.js';

// A deck of the size the saved ones are: 140 m by 100 m, two FATOs along its
// north side, stands and their rail runs round the rest.
const deckOf = (height, extra = {}) => ({
  frame: {latitude: 37.5, longitude: 127, heading_deg: 0},
  platform: {corners_m: [[-70, -50], [70, -50], [70, 50], [-70, 50]], height_m: height},
  fatos: [{id: 'F1', center_m: [-30, 28], radius_m: 12, safety_radius_m: 16},
    {id: 'F2', center_m: [30, 28], radius_m: 12, safety_radius_m: 16}],
  gates: [{id: 'G1', center_m: [-30, -20], radius_m: 9.6}, {id: 'G2', center_m: [30, -20], radius_m: 9.6}],
  barrier: {height_m: 1.1, inset_m: 0.9, post_pitch_m: 3,
    runs_m: [[[-57, -49.1], [57, -49.1]], [[-69.1, -37], [-69.1, 37]], [[69.1, -37], [69.1, 37]], [[-8, 49.1], [8, 49.1]]]},
  terminal: {floor_drop_m: 4.6},
  ...extra,
});
const round = points => ({points, curved: true, width_m: 140, depth_m: 140});
const circle = (radius, count = 72) => Array.from({length: count}, (_, index) => {
  const angle = index / count * Math.PI * 2;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
});
const built = (layout, shell = shellOf(layout), profile = 'terminal') => {
  const plan = massingPlan(layout, shell, profile);
  return {plan, shell, mesh: massingMesh(layout, shell, plan)};
};
// How far a point lies outside a convex anticlockwise ring; negative inside.
const outside = (ring, [x, y]) => Math.max(...ring.map(([ax, ay], index) => {
  const [bx, by] = ring[(index + 1) % ring.length], length = Math.hypot(bx - ax, by - ay) || 1;
  return ((by - ay) * (x - ax) - (bx - ax) * (y - ay)) / length;
}));
const vertices = group => Array.from({length: group.positions.length / 3},
  (_, index) => group.positions.slice(index * 3, index * 3 + 3));

test('a platform too low or too small to be a building has no form of its own', () => {
  assert.equal(massingPlan(deckOf(1), shellOf(deckOf(1))), null);
  assert.equal(massingPlan(deckOf(MASSING_FROM_M - 0.1), shellOf(deckOf(MASSING_FROM_M - 0.1))), null);
  const small = {...deckOf(20), platform: {corners_m: [[-15, -15], [15, -15], [15, 15], [-15, 15]], height_m: 20}};
  assert.equal(massingPlan(small, shellOf(small)), null, 'rings set in from both sides have to leave something standing');
  assert.equal(massingPlan(deckOf(20), null), null);
  assert.equal(massingMesh(deckOf(20), shellOf(deckOf(20)), null), null);
  assert.equal(massingOf(deckOf(1)), null, 'and the layer draws it as the block it always was');
});

test('the form follows the deck: a stack under a tall one, a pavilion under a low one, a bowl under a round one', () => {
  const tall = massingPlan(deckOf(30), shellOf(deckOf(30)));
  assert.equal(tall.form, 'stack');
  assert.equal(tall.lobby_floor_m, 25.4, 'the glazed storey is the one the layout puts its terminal in');
  assert.equal(tall.wall_top_m, tall.lobby_floor_m);
  assert.ok(tall.over_m >= 3 && tall.over_m <= 5.5 && tall.recess_m > 0, 'the deck oversails the body, and the glazing stands back again');
  assert.equal(tall.slab_m, DECK_SLAB_M);
  const low = massingPlan(deckOf(10), shellOf(deckOf(10)), 'pavilion');
  assert.equal(low.form, 'pavilion');
  assert.equal(low.over_m, 3, 'the same three metres the terminal storey is set in');
  assert.equal(low.recess_m, 0);
  const bowl = massingPlan(deckOf(30), round(circle(70)), 'civic');
  assert.equal(bowl.form, 'bowl');
  assert.ok(bowl.over_m >= 7 && bowl.over_m <= 14, 'a round deck stands well out past its drum');
  // An unknown character is drawn as the ordinary one rather than not at all.
  assert.equal(massingPlan(deckOf(30), shellOf(deckOf(30)), 'nonsense').profile, 'terminal');
});

test('the body ring is the deck outline set in, point for point and in the same order', () => {
  const shell = shellOf(deckOf(30)), plan = massingPlan(deckOf(30), shell);
  assert.equal(plan.body.length, shell.points.length);
  assert.equal(plan.lobby.length, shell.points.length);
  shell.points.forEach((point, index) => {
    const moved = Math.hypot(point[0] - plan.body[index][0], point[1] - plan.body[index][1]);
    assert.ok(moved > plan.over_m - 0.6 && moved < plan.over_m * 1.5, `point ${index} moved ${moved}`);
    assert.ok(Math.hypot(...plan.body[index]) < Math.hypot(...point), 'inward');
  });
  // A ring given clockwise comes back clockwise: the painted walls are laid
  // out by walking the ring they were given.
  const clockwise = [...shell.points].reverse();
  const inset = insetRing(clockwise, 4);
  assert.ok(Math.hypot(inset[0][0] - clockwise[0][0], inset[0][1] - clockwise[0][1]) < 6);
  // What the layer hangs the walls on is this ring, a little proud of it.
  const massing = massingOf(deckOf(30));
  assert.deepEqual(massing.shell.points, massing.plan.body);
  assert.equal(massing.shell.cladding.length, massing.plan.body.length);
  assert.equal(massingOf(deckOf(30)) === massing, false, 'a different layout object is a different building');
  const same = deckOf(30);
  assert.equal(massingOf(same), massingOf(same), 'the same one is worked out once');
});

test('the clad wall runs from the podium to the glazed storey, in the half-metre steps its painting is cached at', () => {
  for (const height of [6, 10, 12, 14.4, 20, 30, 35, 50]) {
    const plan = massingPlan(deckOf(height), shellOf(deckOf(height)));
    assert.equal(plan.wall_m * 2, Math.round(plan.wall_m * 2), `${height} m`);
    const foot = plan.wall_top_m - plan.wall_m;
    if (plan.podium_m > 0) assert.ok(Math.abs(foot - plan.podium_m - plan.garage_m) <= 0.26, `${height} m starts on its podium: ${foot}`);
    else assert.ok(foot <= -1.9, `${height} m buries its foot: ${foot}`);
  }
});

test('where a building stands changes which building it is, and a nudge does not', () => {
  const here = deckOf(20), near = {...here, frame: {...here.frame, latitude: 37.50004}};
  assert.equal(siteSeed(here), siteSeed(near), 'forty metres is the same site');
  const reliefs = new Set(), seeds = new Set();
  for (let step = 0; step < 40; step++) {
    const there = {...here, frame: {...here.frame, latitude: 37.4 + step * 0.013, longitude: 126.8 + step * 0.017}};
    seeds.add(siteSeed(there));
    reliefs.add(massingPlan(there, shellOf(there)).relief);
  }
  assert.ok(seeds.size >= 38, 'sites do not share a number');
  assert.deepEqual([...reliefs].sort(), ['fins', 'frame', 'garage', 'ledges'], 'and between them they are every kind of building');
});

test('a car park under the terminal needs two decks, and leaves a clad floor above them', () => {
  let garage = null, refused = null;
  for (let step = 0; step < 80 && !(garage && refused); step++) {
    const frame = {latitude: 37.4 + step * 0.013, longitude: 126.8 + step * 0.017, heading_deg: 0};
    const tall = {...deckOf(30), frame}, squat = {...deckOf(16), frame};
    const plan = massingPlan(tall, shellOf(tall));
    if (plan.relief !== 'garage') continue;
    garage = plan;
    refused = massingPlan(squat, shellOf(squat));
  }
  assert.ok(garage, 'some site is a car park');
  assert.ok(garage.garage_m >= 2 * GARAGE_FLOOR_M);
  assert.ok(garage.wall_m >= 3, 'the terminal floors above are still a storey');
  assert.ok(Math.abs(garage.podium_m + garage.garage_m + garage.wall_m - garage.lobby_floor_m) <= 0.26);
  assert.notDeepEqual(garage.mass, garage.body, 'the solid behind open decks stands back out of the light');
  assert.equal(refused.garage_m, 0, 'sixteen metres has no room for two decks');
  assert.notEqual(refused.relief, 'garage');
  assert.deepEqual(refused.mass, refused.body);
});

test('walking a ring gives places a pitch apart with the way out of the building at each', () => {
  const square = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
  const samples = trace(square, 5);
  assert.equal(samples.length, 16);
  for (const sample of samples) {
    assert.ok(sample.point[0] * sample.normal[0] + sample.point[1] * sample.normal[1] > 0, 'outward');
    assert.ok(Math.abs(Math.hypot(...sample.normal) - 1) < 1e-9);
  }
  assert.ok(Math.abs(samples[0].mitre - Math.SQRT2) < 1e-9, 'an offset carried round a square corner reaches the corner');
  assert.equal(samples[1].mitre, 1);
  assert.equal(samples[0].flat, false, 'a corner is not a straight side');
  assert.equal(samples[2].flat, true);
  assert.equal(samples[2].room, 10, 'ten metres of straight edge either side of the middle');
  const open = trace([[0, 0], [9, 0]], 3, {closed: false});
  assert.deepEqual(open.map(sample => sample.point[0]), [0, 3, 6, 9], 'an open run ends on its last point');
  assert.deepEqual(trace([[0, 0]], 3), []);
  assert.deepEqual(trace(square, 0), []);
  const places = stations(square, 8, 0.5);
  assert.equal(places.length, 8);
  assert.deepEqual(places[0].point, [-5, -10], 'half a pitch along from the first corner');
  assert.deepEqual(stations(square, 0), []);
});

test('a tower stands on a straight side, clear of the flying and clear of the doors', () => {
  const layout = deckOf(30), shell = shellOf(layout), plan = massingPlan(layout, shell);
  const door = entranceOf(plan.body, 0).centre;
  const sites = towerSites(shell.points, plan, {fatos: layout.fatos, keepClear: [door]});
  assert.equal(sites.length, 2, 'a deck this size has two');
  for (const {point, normal} of sites) {
    assert.ok(fatoGap(layout.fatos, point) >= TOWER_CLEAR_M, `clear of the safety areas: ${fatoGap(layout.fatos, point)}`);
    assert.ok(Math.hypot(point[0] - door[0], point[1] - door[1]) >= TOWER_W_M / 2 + DOOR_CLEAR_M, 'clear of the way in');
    assert.ok(Math.abs(outside(ringOf(shell.points), point)) < 0.01, 'on the deck edge');
    assert.ok(Math.abs(normal[0]) > 0.999 || Math.abs(normal[1]) > 0.999, 'square to a straight side, not on a corner');
  }
  assert.ok(Math.hypot(sites[0].point[0] - sites[1].point[0], sites[0].point[1] - sites[1].point[1]) >= 40, 'never two together');
  // A deck that is all FATO has nowhere for one.
  const crowded = [[-45, 0], [0, 0], [45, 0], [-45, 35], [45, 35], [-45, -35], [45, -35], [0, 35], [0, -35]]
    .map(center_m => ({center_m, safety_radius_m: 30}));
  assert.deepEqual(towerSites(shell.points, plan, {fatos: crowded}), []);
  assert.equal(fatoGap([], [0, 0]), Infinity);
  assert.equal(fatoGap(layout.fatos, [-30, 28]), -16);
});

test('a screen grows only on the rail runs that nothing flies over', () => {
  const layout = deckOf(30), shell = shellOf(layout);
  const runs = screenRuns(layout, shell.points);
  assert.ok(runs.length >= 3);
  for (const run of runs) {
    assert.ok(run.length >= 4, 'a stretch worth building');
    for (const sample of run) {
      assert.ok(fatoGap(layout.fatos, sample.point) >= SCREEN_CALM_M);
      assert.ok(sample.point[0] * sample.normal[0] + sample.point[1] * sample.normal[1] > 0, 'out is away from the deck');
    }
  }
  // The short run between the two FATOs on the north side stays a low rail.
  assert.ok(!runs.some(run => run.some(sample => sample.point[1] > 45)));
  assert.deepEqual(screenRuns({...layout, barrier: undefined}, shell.points), []);
});

for (const [name, layout, shell, profile] of [
  ['stack', deckOf(30), undefined, 'terminal'],
  ['pavilion', deckOf(10), undefined, 'pavilion'],
  ['bowl', {...deckOf(30), fatos: [{center_m: [0, 0], safety_radius_m: 16}], barrier: {height_m: 1.1, post_pitch_m: 3, runs_m: [circle(69.1, 48)]}},
    round(circle(70)), 'civic'],
]) {
  test(`a ${name} is a finite mesh that stays by its deck and out of the way of the flying`, () => {
    const {plan, mesh, shell: used} = built(layout, shell ?? shellOf(layout), profile);
    const ring = ringOf(used.points), top = plan.height_m;
    assert.equal(mesh.form, name);
    const walked = mesh.groups.filter(group => group.tier === 'near').reduce((sum, group) => sum + group.triangles, 0);
    assert.ok(mesh.triangles - walked > 1500 && mesh.triangles - walked < 21000, `${mesh.triangles - walked} triangles`);
    assert.ok(walked < 45000, `${walked} triangles drawn only from close by`);
    let farthest = 0, highest = 0;
    for (const group of mesh.groups) {
      assert.equal(group.positions.length, group.normals.length);
      assert.ok(group.positions.every(Number.isFinite) && group.normals.every(Number.isFinite), `${group.name} is finite`);
      assert.ok(group.indices.every(index => index < group.positions.length / 3));
      assert.ok(group.positions.length / 3 <= 65535, `${group.name} fits sixteen-bit indices`);
      assert.match(group.color, /^#[0-9a-f]{6}$/);
      for (const [x, y, z] of vertices(group)) {
        farthest = Math.max(farthest, outside(ring, [x, y]));
        highest = Math.max(highest, z);
        if (z > top + 0.05) {
          assert.ok(fatoGap(layout.fatos, [x, y]) >= 2, `${group.name} stands in a safety area at ${x},${y},${z}`);
        }
      }
    }
    // Three metres are cleared on the ground. Only the eaves of a tower's roof,
    // high above it, reach a hand further, and further still round a curve.
    assert.ok(farthest <= 3.6, `nothing reaches past the cleared three metres: ${farthest}`);
    assert.ok(farthest >= NET_OUT_M - 0.1, 'the net does stand out from the edge');
    assert.ok(highest <= top + TOWER_UP_M + 6.5, `the mast is the highest thing: ${highest - top}`);
    // What is fine or see-through says so, so it can be left out far away.
    const tier = part => mesh.groups.find(group => group.name === part)?.tier;
    assert.equal(tier('net'), 'sheer');
    assert.equal(tier('screen'), 'sheer');
    assert.equal(tier('mullion'), 'detail');
    assert.equal(tier('downlight'), 'detail');
    assert.equal(tier('reveal'), 'detail');
    assert.equal(tier('batten'), 'detail');
    const blades=vertices(mesh.groups.find(group=>group.name==='batten'));
    assert.ok(blades.every(([, ,z])=>z>plan.lobby_floor_m && z<top-plan.slab_m));
    assert.equal(tier('post'), 'detail');
    assert.equal(tier('fascia'), undefined);
    assert.equal(tier('glass'), undefined);
    assert.ok(mesh.groups.find(group => group.name === 'net').alpha < 1);
    assert.ok(mesh.groups.filter(group => !group.tier).reduce((sum, group) => sum + group.triangles, 0) < 9000,
      'the part drawn from across town is small');
    assert.ok(mesh.towers.length >= 1 && mesh.masts >= 2 && mesh.screens >= 1 && mesh.cone === true);
    assert.ok(fatoGap(layout.fatos, mesh.windsock) >= 5, 'room to turn towards the FATO');
    assert.ok(mesh.windsock[2] >= top + plan.screen_top_m + 2.5, 'a hanging sleeve clears the screens');
    assert.ok(!mesh.groups.some(group => group.name === 'sock'), 'no fixed cone under the turning sleeve');
    if (name === 'stack') assert.equal(mesh.columns, 0); else assert.ok(mesh.columns >= 8, 'raking columns carry the rim');
  });
}

test('the building carries the pivot in local ENU, and no loose sock without a FATO or room to turn', () => {
  const deck = deckOf(30);
  assert.deepEqual(baseOf(deck).massing.windsock, built(deck).mesh.windsock);
  for (const fatos of [[], [{center_m: [0, 0], safety_radius_m: 98}]]) {
    const {mesh} = built(deckOf(30, {fatos}));
    assert.equal(mesh.windsock, null);
    assert.equal(mesh.cone, false);
  }
});

test('the storey under the deck is glazed between the floor the layout gives it and the slab', () => {
  const {plan, mesh} = built(deckOf(30));
  const glass = vertices(mesh.groups.find(group => group.name === 'glass'));
  const heights = glass.map(point => point[2]);
  assert.ok(Math.min(...heights) > plan.lobby_floor_m && Math.min(...heights) < plan.lobby_floor_m + 0.5);
  assert.ok(Math.max(...heights) < plan.height_m - plan.slab_m);
  // And it stands back from the deck edge by the overhang and the recess.
  const ring = ringOf(shellOf(deckOf(30)).points);
  const inset = -Math.max(...glass.map(([x, y]) => outside(ring, [x, y])));
  assert.ok(Math.abs(inset - (plan.over_m + plan.recess_m)) < 0.2, `set in ${inset}`);
  // The fascia covers the slab the layer draws, a hand's width proud of it.
  const fascia = vertices(mesh.groups.find(group => group.name === 'fascia'));
  assert.ok(Math.max(...fascia.map(point => point[2])) < plan.height_m, 'short of the deck paint');
  assert.ok(Math.max(...fascia.map(([x, y]) => outside(ring, [x, y]))) > 0.05);
});

test('a tower is a shaft outside the deck edge with a cab above the deck', () => {
  const {plan, mesh} = built(deckOf(30));
  const tower = mesh.towers[0], ring = ringOf(shellOf(deckOf(30)).points);
  const cab = vertices(mesh.groups.find(group => group.name === 'cab'));
  assert.ok(Math.min(...cab.map(point => point[2])) > plan.height_m + 4, 'the cab looks over everything on the deck');
  const core = vertices(mesh.groups.find(group => group.name === 'core'));
  assert.ok(Math.min(...core.map(point => point[2])) < 0, 'the shaft is buried, so a slope shows no gap under it');
  // Above the deck the shaft is wholly outside the edge: nothing of it stands on the deck.
  for (const [x, y, z] of core) if (z > plan.height_m) assert.ok(outside(ring, [x, y]) > 0.1, `${x},${y},${z}`);
  assert.ok(Math.max(...core.map(([x, y]) => outside(ring, [x, y]))) <= TOWER_OUT_M + 0.01);
  assert.ok(tower.point.every(Number.isFinite) && Math.abs(Math.hypot(...tower.normal) - 1) < 1e-9);
});

test('every part has a colour in every character, and the layer wires the finer tiers by distance', () => {
  for (const profile of ['terminal', 'civic', 'pavilion', 'operations']) {
    const {mesh} = built(deckOf(30), undefined, profile);
    const fallback = mesh.groups.filter(group => group.color === '#9aa2a8').map(group => group.name);
    assert.deepEqual(fallback, [], `${profile} leaves no part without a colour`);
    assert.match(massingColour(profile, 'fascia'), /^#[0-9a-f]{6}$/);
  }
  assert.equal(massingColour('nonsense', 'fascia'), massingColour('terminal', 'fascia'));
  assert.ok(DETAIL_REACH_M < SHEER_REACH_M, 'a post goes before the tint of a screen does');
  const layer = readFileSync(new URL('../../../visualization/web/vertiport_layer.js', import.meta.url), 'utf8');
  const building = readFileSync(new URL('../../../visualization/web/vertiport_building.js', import.meta.url), 'utf8');
  assert.match(building, /joinMeshes\(ground, massing \? yield\* massingSteps\(layout, shell, massing\.plan, \{open\}\) : null, profile, siteMeasures\(layout, massing, ground\?\.hall\)\)/);
  assert.match(layer, /id: prefix \+ 'mass', polygon/);
  const spec = JSON.parse(readFileSync(new URL('../../../platform/modules/visualization.module.json', import.meta.url), 'utf8'));
  assert.ok(covers(spec.owns, 'visualization/web/vertiport_massing.js'), 'the module that owns the map owns this');
  assert.ok(spec.owns.includes('tests/web_live/browser/vertiport_massing.test.mjs'));
});
