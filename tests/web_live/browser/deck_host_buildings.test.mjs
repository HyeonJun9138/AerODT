import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CELL_DEGREES, HOSTS_MAX, HOST_OUTSET_M, HOST_POINTS_MAX, HOST_REACH_M, HostBuildings, NEIGHBOUR_GAP_M, cellsUnder, hostOutline, hostOutlines, hostReach, plotNeighbours}
  from '../../../visualization/web/deck_host_buildings.js';
import {insideFootprint, overlapsFootprint} from '../../../visualization/web/vertiport_layer.js';

const LONGITUDE = 127.0716, LATITUDE = 37.5154;
const EAST_M = 111320 * Math.cos(LATITUDE * Math.PI / 180), NORTH_M = 111320;
const at = (x, y) => [LONGITUDE + x / EAST_M, LATITUDE + y / NORTH_M];
// A deck's outline, `half` metres each way from (x, y) metres off the site.
const deckAt = (x, y, half) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => {
  const [longitude, latitude] = at(x + dx * half, y + dy * half);
  return {longitude, latitude};
});
// A building as the service gives it: a footprint closed on its first point.
const building = (id, x, y, halfX, halfY = halfX, height_m = 12) => {
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => at(x + dx * halfX, y + dy * halfY));
  return {id, height_m, rings: [{outer: [...corners, corners[0]]}]};
};
const tests = {overlaps: overlapsFootprint, inside: insideFootprint};
const metres = (ring, point) => [(point.longitude - LONGITUDE) * EAST_M, (point.latitude - LATITUDE) * NORTH_M];

test('the cells a deck touches are the ones the extruded city is built from', () => {
  assert.equal(CELL_DEGREES, 0.01);
  const ring = [{longitude: 127.005, latitude: 37.501}, {longitude: 127.015, latitude: 37.501}, {longitude: 127.015, latitude: 37.502}, {longitude: 127.005, latitude: 37.502}];
  assert.deepEqual(cellsUnder(ring), [[12700, 3750], [12701, 3750]]);
  assert.deepEqual(cellsUnder([{longitude: 127.0312, latitude: 37.5471}]), [[12703, 3754]]);
  assert.deepEqual(cellsUnder([]), []);
});

test('a footprint is opened, thinned and pushed out before the mesh is cut to it', () => {
  const [host] = [building('a', 0, 0, 40, 25)];
  const ring = hostOutline(host.rings[0].outer);
  assert.equal(ring.length, 4, 'the closing point is dropped');
  for (const point of ring) {
    const [x, y] = metres(ring, point), away = Math.hypot(x, y);
    assert.ok(Math.abs(away - (Math.hypot(40, 25) + HOST_OUTSET_M)) < 0.01, 'each corner is that much further from the middle');
  }
  assert.ok(Math.abs(ring.area_m2 - 80 * 50) < 1, 'the area is the footprint\'s own');
  assert.ok(ring.bounds.west < ring.bounds.east && ring.bounds.south < ring.bounds.north);
  // A stadium's 200 points are thinned evenly.
  const round = Array.from({length: 200}, (_, index) => at(Math.cos(index / 200 * 2 * Math.PI) * 90, Math.sin(index / 200 * 2 * Math.PI) * 90));
  const thinned = hostOutline([...round, round[0]]);
  assert.equal(thinned.length, HOST_POINTS_MAX);
  assert.ok(thinned.every(point => Math.abs(Math.hypot(...metres(thinned, point)) - (90 + HOST_OUTSET_M)) < 0.5));
  assert.equal(hostOutline([at(0, 0), at(1, 0), at(0, 0)]), null, 'two points are not a footprint');
  assert.equal(hostOutline(undefined), null);
});

test('only a building the deck stands in, and that reaches outside it, is cut whole', () => {
  const deck = deckAt(0, 0, 50), clip = deckAt(0, 0, 53);
  const stadium = building('stadium', 40, 0, 60), under = building('kiosk', 0, 0, 10), beside = building('neighbour', 90, 0, 30);
  const hosts = hostOutlines([deck], [clip], [under, stadium, beside, stadium], tests);
  assert.equal(hosts.length, 1, 'the one under the deck is gone with the deck; the one beside it stays; a repeat counts once');
  const xs = hosts[0].map(point => metres(hosts[0], point)[0]);
  assert.ok(Math.min(...xs) < -20 && Math.max(...xs) > 100, 'the whole footprint, not the part under the deck');
  // Many: the largest are kept.
  const many = Array.from({length: 6}, (_, index) => building(`b${index}`, 45, 0, 20 + index * 5));
  const kept = hostOutlines([deck], [clip], many, {...tests, limit: 3});
  assert.equal(kept.length, 3);
  assert.ok(kept[0].area_m2 > kept[1].area_m2 && kept[1].area_m2 > kept[2].area_m2);
  assert.ok(kept[2].area_m2 > (2 * 30) ** 2);
  assert.equal(HOSTS_MAX, 220);
  assert.deepEqual(hostOutlines([deck], [clip], undefined, tests), []);
});

test('a deck that took a building\'s place is cleared as far as the nearest neighbour left standing', () => {
  const deck = deckAt(0, 0, 50), stand = building('stand', 40, 0, 30);
  assert.equal(hostReach(deck, [building('far', 400, 0, 30)], tests), 0, 'a deck on open ground has displaced nothing');
  assert.equal(hostReach(deck, [stand], tests), HOST_REACH_M, 'with nothing near, the most there is');
  // A neighbour 20 m from the deck's edge.
  const near = hostReach(deck, [stand, building('neighbour', 80, 0, 10)], tests);
  assert.ok(near > 20 - NEIGHBOUR_GAP_M - 0.3 && near <= 20 - NEIGHBOUR_GAP_M, `less a gap: ${near}`);
  // Kiosks and sheds do not stop it.
  assert.equal(hostReach(deck, [stand, building('kiosk', 60, 30, 3, 3, 12)], tests), HOST_REACH_M, 'too small to be a neighbour');
  assert.equal(hostReach(deck, [stand, building('shed', 80, 0, 10, 10, 3)], tests), HOST_REACH_M, 'too low to be a neighbour');
  assert.equal(hostReach(deck, [stand, building('wall', 51.5, 0, 0.6, 20)], tests), HOST_REACH_M);
  assert.equal(hostReach(deck, [stand, building('touching', 61, 0, 10)], tests), 0, 'a neighbour hard against the deck leaves no room');
});

test('each cell is asked for once, and a cell that fails is named', async () => {
  const asked = [];
  const deck = deckAt(0, 0, 50), clip = deckAt(0, 0, 53);
  const [column, row] = cellsUnder(deck)[0];
  let broken = true;
  const load = async (c, r) => {
    asked.push(`${c},${r}`);
    if (broken) throw new Error('offline');
    return {buildings: [building('stand', 40, 0, 30)]};
  };
  const hosts = new HostBuildings({load, ...tests});
  const first = await hosts.under([deck], [clip]);
  assert.deepEqual(first.failed, [`${column},${row}`]);
  assert.deepEqual(first.hosts, []);
  assert.deepEqual(first.reaches, [0]);
  broken = false;
  const second = await hosts.under([deck], [clip]);
  assert.deepEqual(second.failed, []);
  assert.equal(second.hosts.length, 1);
  assert.deepEqual(second.reaches, [HOST_REACH_M], 'one answer per deck, in the order given');
  assert.equal(second.cells, 1);
  await hosts.under([deck], [clip]);
  assert.deepEqual(asked, [`${column},${row}`, `${column},${row}`], 'a cell that answered is not asked again');
});

test('both pages cut a streamed city to the buildings its decks stand in', () => {
  const read = path => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8'), source = read('visualization/web/vertiport_world.js');
  assert.match(source, /this\.cut\(footprintsOf\(layouts\)\);\s*this\.askHosts\(layouts, signature\);/, 'after the decks themselves');
  assert.match(source, /new HostBuildings\(\{overlaps: overlapsFootprint, inside: insideFootprint\}\)/);
  assert.match(source, /if \(this\.signature !== signature \|\| this\.closed\) return;/,
    'an answer about decks that have since moved is dropped');
  assert.match(source, /footprintsOf\(\[site\.layout\], HOST_OUTSET_M \+ reaches\[index\]\)\[0\]/, 'a deck that displaced a building is cleared that much further out');
  assert.match(source, /this\.cut\(\[\.\.\.decks, \.\.\.hosts\]\)/);
  assert.match(source, /attempt < HOST_RETRIES/);
  for (const page of ['visualization/web/globe.js', 'solutions/aam/flight_simulation/ui/site_vertiports.js']) {
    assert.match(read(page), /new VertiportWorld\(/, page);
    assert.doesNotMatch(read(page), /new (HostBuildings|VertiportLayer|RouteLayer)\(/, page + ' holds none of its own');
  }
});

test('a far footprint can be ruled out before copying it for local projection',()=>{
  const far=building('other-city',12000,8000,180),near=building('deck',40,0,30);
  far.rings[0].outer.slice=()=>{throw new Error('projected a distant footprint');};
  assert.equal(hostReach(deckAt(0,0,50),[far,near],tests),HOST_REACH_M);
});

test('city surveys share two background lanes, still read every cell once and stop starting work on abort',async()=>{
  const decks=Array.from({length:17},(_,i)=>deckAt(i*1600,0,10));
  let active=0,peak=0;
  const seen=[];
  const load=async (x,y,{signal})=>{
    ++active;peak=Math.max(peak,active);seen.push(x+','+y);
    await new Promise(resolve=>setImmediate(resolve));
    --active;
    signal?.throwIfAborted();
    return {buildings:[]};
  };
  const hosts=new HostBuildings({load,...tests});
  const [a,b]=await Promise.all([hosts.under(decks,decks),hosts.under(decks,decks)]);
  assert.equal(peak,2);
  assert.equal(a.cells,seen.length);assert.ok(a.cells>=17);
  assert.deepEqual(a,b);
  assert.equal(a.reaches.length,17);
  const ctrl=new AbortController(),other=new HostBuildings({load,...tests});
  const stopped=other.under(decks,decks,{signal:ctrl.signal});
  ctrl.abort();
  const result=await stopped;
  assert.equal(result.failed.length,result.cells);
  assert.ok(seen.length<=a.cells+2);
  const retry=await other.under(decks,decks);
  assert.deepEqual(retry.failed,[]);
});

test('a city survey tests footprint vertices only near their own decks, even if a response straddles cells',async()=>{
  const decks=Array.from({length:27},(_,i)=>deckAt(i*1500,0,12));
  const cells=new Map(),all=[];
  for(let j=0;j<decks.length;j++){
    const key=cellsUnder(decks[j])[0].join(',');
    const items=[building('own'+j,j*1500,0,15),building('adjacent'+j,j*1500+34+j%4,0,6)];
    cells.set(key,items);all.push(...items);
  }
  // This neighbour arrived in a different cell. Only the actual WGS84
  // coordinates (not the provider's request key) determine the clearance.
  const crossing=building('adjacentX',1500+22,0,5,11);
  cells.values().next().value.push(crossing);all.push(crossing);
  const expected=decks.map(d=>hostReach(d,all,tests));
  const outlines=hostOutlines(decks,decks,all,tests);
  assert.ok(expected[1]<expected[0]);
  let reads=0;
  for(const b of all){
    const ring=b.rings[0].outer;
    Object.defineProperty(b.rings[0],'outer',{get:()=>{reads++;return ring;}});
  }
  const view=new HostBuildings({...tests,load:async(x,y)=>({buildings:cells.get(x+','+y)??[]})});
  const result=await view.under(decks,decks);
  assert.deepEqual(result.hosts,outlines);assert.deepEqual(result.reaches,expected);
  assert.ok(reads<all.length*7,`revisited ${reads} rings across ${decks.length} decks`);
  const again=await view.under(decks,decks);
  assert.deepEqual(again,result);
});

test('a thin shed still limits paving while a taller neighbour determines the mesh cut', () => {
  const deck = deckAt(0, 0, 30);
  const through = building('occupied', 25, 0, 12);
  const shed = building('shed', 34, 0, 2, 5, 1);
  const east = building('e', 49, 2, 10);
  const west = building('w', -46, 2, 10);
  const buildings = [through, shed, east, west];
  const original = structuredClone(buildings);
  const reach = hostReach(deck, buildings, tests);
  assert.ok(Math.abs(reach - (6 - NEIGHBOUR_GAP_M)) < .11);
  assert.deepEqual(plotNeighbours(deck, buildings, tests), [shed.rings[0].outer.slice(0, -1)]);
  assert.deepEqual(buildings, original);
});

test('a neighbour on the plot is told to the forecourt; one in the deck or further off is not', () => {
  const deck = deckAt(0, 0, 30);
  const beside = building('beside', 42, 0, 10), through = building('through', 30, 0, 10), away = building('away', 0, 60, 10), hut = building('hut', -32, 0, 1);
  const found = plotNeighbours(deck, [beside, through, away, hut], tests);
  assert.deepEqual(found, [beside.rings[0].outer.slice(0, -1)]);
});
