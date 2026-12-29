import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CORNER_BYTES, readTerminalKit} from '../../../visualization/web/terminal_kit.js';
import {assemble, choose, concourse, floorMap, interiorBlocks, interiorPlacements, ringGap, signCell} from '../../../visualization/web/terminal_interior.js';

// The storey under a deck, put together from the modelled parts. The plan is the server's; what can go wrong here is a
// part standing in a wall or in another part's way, a sign nobody wrote, or a floor that costs more than it may.

const raw = readFileSync(new URL('../../../models/visual_assets/procedural/terminal_kit/terminal_kit.glb', import.meta.url));
const kit = readTerminalKit(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));

const rect = (cx, cy, w, d) => [[cx - w / 2, cy - d / 2], [cx + w / 2, cy - d / 2], [cx + w / 2, cy + d / 2], [cx - w / 2, cy + d / 2]];
const bench = (cx, cy) => ({outline_m: rect(cx, cy, 3.3, .6), seats_m: [[cx - 1, cy], [cx, cy], [cx + 1, cy]], facing_m: [0, 1]});
const lounge = (id, gate, core, x) => ({id, gate, core, center_m: [x, 0], outline_m: rect(x, 0, 3.3, 2.9), rows: [bench(x, -1.15), bench(x, 1.15)], seats: 10});
const core = (id, x) => ({id, center_m: [x, 6], landing_m: [x, 3], outline_m: rect(x, 6, 4, 4), size_m: [4, 4]});
const floorOf = () => ({frame: {latitude: 37.5, longitude: 127, heading_deg: 0}, gates: [{id: 'G1'}, {id: 'G2'}],
  terminal: {floor_drop_m: 4.6, clear_height_m: 3.4, outline_m: rect(0, 0, 120, 120), cores: [core('T1', -20), core('T2', 20)], plan: {
    entry: {center_m: [0, -40], size_m: [34, 20], outline_m: rect(0, -40, 34, 20), core_m: [0, -46.6], core_outline_m: rect(0, -46.6, 6, 6), facing_m: [0, 1]},
    security: {lanes: [{id: 'S1', center_m: [-1.7, -33.8], outline_m: rect(-1.7, -33.8, 1.7, 6.5)}, {id: 'S2', center_m: [1.7, -33.8], outline_m: rect(1.7, -33.8, 1.7, 6.5)}],
      runs_m: [[[-17, -33.8], [-2.55, -33.8]], [[2.55, -33.8], [17, -33.8]]], line_m: [[-17, -33.8], [17, -33.8]]},
    lounges: [lounge('L1', 'G1', 'T1', -20), lounge('L2', 'G2', 'T2', 20)],
    rest: [{id: 'R1', center_m: [0, 10], outline_m: rect(0, 10, 3.3, 1.3), rows: [bench(0, 9.7), bench(0, 10.3)], seats: 10}],
    units: [{id: 'U1', kind: 'mart', name: '마트 1', center_m: [-54, 20], size_m: [14.4, 10], outline_m: rect(-54, 20, 10, 14.4), facing_m: [1, 0]},
      {id: 'U2', kind: 'cafe', name: '카페 2', center_m: [54, 20], size_m: [14.4, 10], outline_m: rect(54, 20, 10, 14.4), facing_m: [1, 0]},
      {id: 'U3', kind: 'toilet', name: '화장실 3', center_m: [0, 54], size_m: [9, 10], outline_m: rect(0, 54, 9, 10), facing_m: [0, -1]}],
    board: {center_m: [0, -20], size_m: [7.2, 2.6], outline_m: rect(0, -20, 7.2, .5), facing_m: [0, -1]}, blocks_m: []}}});

test('the kit holds what its file says, and every part that thins out with distance has something to thin out to', () => {
  assert.equal(CORNER_BYTES, 24);
  for (const [name, part] of kit.modules) for (const kind of ['solid', 'clear']) {
    const own = part[kind];
    if (!own) continue;
    for (let k = 0; k < own.faceCount; k++) assert.ok(kit.faces[own.faceFirst + k] < own.count, name);
    if (name.endsWith('__far')) {
      const near = kit.modules.get(name.slice(0, -5));
      assert.ok(near, name);
      assert.ok(near[kind] && own.faceCount <= near[kind].faceCount, `${name} is the lighter one`);
    }
  }
});

test('a shop turns its front to the floor, not to the outside wall 0.3 m behind it', () => {
  const units = concourse(floorOf().terminal).units;
  const faces = (index, x, y) => units[index].facing_m[0] === x && units[index].facing_m[1] === y;
  assert.ok(faces(0, 1, 0));
  assert.ok(faces(1, -1, 0), 'the plan pointed this one at the wall');
  assert.ok(faces(2, 0, -1));
});

test('every part placed is in the kit, inside the walls and carries a sign that exists', () => {
  const layout = floorOf(), plan = interiorPlacements(layout);
  assert.equal(interiorPlacements(layout), plan, 'worked out once');
  const parts = new Set(plan.items.map(item => item.part));
  for (const part of ['street_core', 'stair_core', 'security_lane', 'flight_board', 'checkin', 'column', 'luminaire', 'restroom', 'shop', 'cafe_counter']) assert.ok(parts.has(part), part);
  for (const item of plan.items) {
    assert.ok(kit.modules.has(item.part), item.part);
    assert.ok(Math.max(...item.at.map(Math.abs)) <= 60.4, `${item.part} at ${item.at}`);
    assert.ok(Math.abs(Math.hypot(...item.face) - 1) < 1e-6);
    if (item.sign !== undefined) assert.ok(plan.signs[item.sign], item.part);
  }
  const cells = plan.signs.map((_, index) => signCell(index).join());
  assert.equal(new Set(cells).size, cells.length, 'no two signs share a place on the sheet');
});

test('what a walker cannot pass stays clear of the benches, the lanes and the ways through', () => {
  const layout = floorOf(), plan = layout.terminal.plan, blocks = interiorBlocks(layout);
  assert.ok(blocks.length > 4);
  const keep = [...plan.lounges.map(item => item.outline_m), ...plan.security.lanes.map(item => item.outline_m), ...layout.terminal.cores.map(item => rect(...item.landing_m, 1, 1))];
  for (const block of blocks) for (const other of keep) assert.ok(ringGap(block, other) >= 0, JSON.stringify(block));
  assert.deepEqual(interiorBlocks({}), []);
});

test('the whole floor is two draws, with near parts in full and far ones lighter', async () => {
  const plan = interiorPlacements(floorOf()), made = await assemble(kit, plan, {rest: () => Promise.resolve()});
  assert.deepEqual(Object.keys(made).sort(), ['clear', 'solid']);
  for (const kind of ['solid', 'clear']) {
    const {faces, corners, pieces, place} = made[kind], count = corners.byteLength / CORNER_BYTES;
    assert.ok(faces.every(corner => corner < count));
    assert.equal(pieces.length % 9, 0);
    for (let k = 0; k < count; k++) {
      const z = place[k * 6 + 2];
      assert.ok(Number.isFinite(place[k * 6]) && Number.isFinite(place[k * 6 + 1]) && z > -6 && z < 4.3, `${kind} corner at ${z}`);
    }
  }
  const out = new Uint32Array(made.solid.faces.length);
  const middle = choose(made.solid, 0, -30, out) / 3, corner = choose(made.solid, -58, 58, out) / 3;
  assert.ok(middle < made.solid.faces.length / 3, 'not everything in full at once');
  assert.ok(middle > corner, 'the hall is where the parts are');
  assert.ok(middle < 200000, `${middle} triangles from the hall`);
});

test('the picture of the floor knows the inside from the outside and the daylight by the glass', () => {
  const {data, size, low, span} = floorMap(interiorPlacements(floorOf()));
  const cell = (x, y) => {
    const i = Math.floor((x - low[0]) / span * size), j = Math.floor((y - low[1]) / span * size);
    return data.subarray((j * size + i) * 4, (j * size + i) * 4 + 4);
  };
  assert.equal(cell(0, 25)[2], 255);
  assert.ok(cell(-59, -30)[1] > cell(-20, -20)[1], 'more day by the glass');
});
