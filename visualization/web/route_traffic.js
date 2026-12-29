// What a day's flights make of every link of the network: how many of them go over it in the hour round a moment. The light
// of the network (route_light.js) is stronger there and its waves run as often.
//
// A flight is told by the pads it leaves and reaches and by when it is in the air. The way between two pads is the shortest
// over the links, as the flights are planned: a link of a pad is flown one way, one between two waypoints both ways unless it
// says otherwise. A way is looked for once for every two pads.
import {distanceMetres} from './route_geometry.js';

export const HALF_WINDOW_S = 1800;      // to either side of the moment
export const STEP_S = 300;              // the moment moves on in steps of this

const padId = (port, fato) => `fato:${port}:${fato}`;

export class RouteWays {
  constructor(network) {
    this.places = new Map(); this.out = new Map(); this.into = new Map(); this.ways = new Map(); this.pads = new Map();
    for (const node of [...network?.nodes ?? [], ...network?.fatos ?? []]) this.places.set(node.id, node);
    for (const pad of network?.fatos ?? []) this.pads.set(pad.vertiport, [...this.pads.get(pad.vertiport) ?? [], pad.id]);
    for (const link of network?.links ?? []) {
      const [a, b] = [this.places.get(link.from), this.places.get(link.to)];
      if (!a || !b) continue;
      const length = distanceMetres(a, b), single = a.kind === 'fato' || b.kind === 'fato' || link.direction === 'forward';
      this.join({id: link.id, from: link.from, to: link.to, length, back: false});
      if (!single) this.join({id: link.id, from: link.to, to: link.from, length, back: true});
    }
  }
  join(leg) {
    for (const [map, key] of [[this.out, leg.from], [this.into, leg.to]]) {if (!map.has(key)) map.set(key, []); map.get(key).push(leg);}
  }
  // The pads a flight may mean: the one it names, or all of its vertiport that are flown from (or to).
  padsOf(port, fato, links) {
    const id = padId(port, fato);
    return links.has(id) ? [id] : (this.pads.get(port) ?? []).filter(pad => links.has(pad));
  }
  // The legs of the shortest way, in order, each {id, back}; none where there is no way.
  way(origin, departure, destination, arrival) {
    const key = `${origin} ${departure} ${destination} ${arrival}`;
    if (this.ways.has(key)) return this.ways.get(key);
    const ends = new Set(this.padsOf(destination, arrival, this.into)), best = new Map(), by = new Map(), open = new Set();
    for (const id of this.padsOf(origin, departure, this.out)) {best.set(id, 0); open.add(id);}
    let last = null;
    while (open.size) {
      let at = null;
      for (const id of open) if (at === null || best.get(id) < best.get(at)) at = id;
      open.delete(at);
      if (ends.has(at)) {last = at; break;}
      for (const leg of this.out.get(at) ?? []) {
        const far = best.get(at) + leg.length;
        // A pad on the way is no place to fly over.
        if (this.places.get(leg.to)?.kind === 'fato' && !ends.has(leg.to) || far >= (best.get(leg.to) ?? Infinity)) continue;
        best.set(leg.to, far); by.set(leg.to, leg); open.add(leg.to);
      }
    }
    const way = [];
    for (let leg = by.get(last); leg; leg = by.get(leg.from)) way.unshift(leg);
    this.ways.set(key, way);
    return way;
  }
  // link id -> {forward, back}: the flights an hour round `seconds`, from the link's first end and to it.
  around(flights, seconds, half = HALF_WINDOW_S) {
    const traffic = new Map(), one = 3600 / (2 * half);
    for (const flight of flights) {
      const [up, down] = [flight.takeoff ?? flight.departure, flight.arrival], middle = (up + down) / 2;
      if (!(Math.abs(middle - seconds) <= half)) continue;
      for (const {id, back} of this.way(flight.origin, flight.departure_fato, flight.destination, flight.arrival_fato)) {
        const flow = traffic.get(id) ?? {forward: 0, back: 0};
        flow[back ? 'back' : 'forward'] += one; traffic.set(id, flow);
      }
    }
    return traffic;
  }
  // The flights an hour that go over every link as a rule: those of the whole day over the hours it flies.
  usual(flights) {
    const counts = new Map();
    let first = Infinity, last = -Infinity;
    for (const flight of flights) {
      first = Math.min(first, flight.takeoff ?? flight.departure); last = Math.max(last, flight.arrival);
      for (const {id} of this.way(flight.origin, flight.departure_fato, flight.destination, flight.arrival_fato)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const hours = Math.max(1, (last - first) / 3600);
    for (const [id, count] of counts) counts.set(id, count / hours);
    return counts;
  }
}

// Keeps a map's network told of the flights of the day that is shown on it.
export class RouteTraffic {
  constructor(layer) {this.layer = layer; this.ways = null; this.network = null; this.shown = null; this.usual = null;}
  // `flights` of the day and the moment (s, in the day's own count). Cheap to ask at every step of a clock.
  show(flights, seconds) {
    const {network} = this.layer ?? {}, step = Math.round(seconds / STEP_S);
    if (!this.layer?.setTraffic || !network || this.shown?.flights === flights && this.shown.step === step && this.network === network) return false;
    if (this.network !== network) {this.network = network; this.ways = new RouteWays(network); this.usual = null;}
    if (!this.usual || this.shown?.flights !== flights) this.usual = this.ways.usual(flights);
    this.shown = {flights, step};
    const traffic = this.ways.around(flights, step * STEP_S);
    for (const [id, usual] of this.usual) traffic.set(id, {forward: 0, back: 0, ...traffic.get(id), usual});
    this.layer.setTraffic(traffic);
    return true;
  }
  clear() {
    if (!this.shown) return;
    this.shown = null; this.layer?.setTraffic?.(null);
  }
}

// Where nobody has a timetable the flights are counted as they go by: every aircraft in the air is looked for on the network
// from time to time, and a road it is carried along counts one flight. What is told is the last half hour of that, or what
// there has been of it.
const LOOK_BACK_S = 1800, LEAST_WINDOW_S = 600, ON_ROAD_M = 420, MOVED_M = 30, TELL_AFTER_MS = 12000, TELL_EVERY_MS = 60000;
export class SeenTraffic {
  constructor(layer) {this.layer = layer; this.reset(null);}
  reset(roads) {
    this.roads = roads; this.seen = new Map(); this.passed = []; this.began = NaN; this.last = NaN; this.toldAt = NaN; this.news = false;
    if (!roads?.length) {this.lines = []; return;}
    const {longitude: x0, latitude: y0} = roads[0].from, kx = 111320 * Math.cos(y0 * Math.PI / 180), ky = 110570;
    this.flat = (longitude, latitude) => [(longitude - x0) * kx, (latitude - y0) * ky];
    this.lines = roads.map(({from, to}) => {
      const [ax, ay] = this.flat(from.longitude, from.latitude), [bx, by] = this.flat(to.longitude, to.latitude), length = Math.hypot(bx - ax, by - ay) || 1;
      return {ax, ay, ux: (bx - ax) / length, uy: (by - ay) / length, length,
        west: Math.min(ax, bx) - ON_ROAD_M, east: Math.max(ax, bx) + ON_ROAD_M, south: Math.min(ay, by) - ON_ROAD_M, north: Math.max(ay, by) + ON_ROAD_M};
    });
  }
  // `flying`: [id, longitude, latitude] of all that is in the air at the moment `seconds`; `now` is the clock on the wall (ms).
  look(flying, seconds, now) {
    const {layer} = this;
    if (seconds < this.last - 1 || seconds > this.last + 900) this.reset(null);
    if (layer.lightRoads !== this.roads) {
      // The same network drawn anew keeps what has been counted on it.
      const roads = layer.lightRoads, same = this.roads?.length === roads.length && roads.every(({links}, i) => links[0] === this.roads[i].links[0]);
      if (same) {this.roads = roads; this.news = true; this.toldAt = now - TELL_EVERY_MS;} else this.reset(roads);
    }
    if (!this.lines.length || !Number.isFinite(seconds)) return;
    if (!Number.isFinite(this.began)) this.began = seconds;
    if (!Number.isFinite(this.toldAt)) this.toldAt = now + TELL_AFTER_MS - TELL_EVERY_MS;
    this.last = seconds;
    for (const [id, longitude, latitude] of flying) {
      const [x, y] = this.flat(longitude, latitude), was = this.seen.get(id);
      if (!was) {this.seen.set(id, {x, y, road: -1}); continue;}
      const dx = x - was.x, dy = y - was.y, moved = Math.hypot(dx, dy);
      if (moved < MOVED_M) continue;
      was.x = x; was.y = y;
      let best = -1, near = ON_ROAD_M, along = 0;
      this.lines.forEach((line, index) => {
        if (x < line.west || x > line.east || y < line.south || y > line.north) return;
        const px = x - line.ax, py = y - line.ay, at = px * line.ux + py * line.uy, aside = Math.abs(px * line.uy - py * line.ux), ahead = (dx * line.ux + dy * line.uy) / moved;
        if (at < 0 || at > line.length || aside >= near || Math.abs(ahead) < .8) return;
        best = index; near = aside; along = ahead;
      });
      if (best < 0 || best === was.road) continue;
      was.road = best; this.passed.push({seconds, road: best, back: along < 0}); this.news = true;
    }
    if (now - this.toldAt < TELL_EVERY_MS) return;
    this.toldAt = now;
    const before = this.passed.length;
    this.passed = this.passed.filter(pass => seconds - pass.seconds <= LOOK_BACK_S);
    if (this.news || before !== this.passed.length) this.tell(seconds);
    this.news = false;
    if (this.seen.size > 4 * flying.length + 64) {const here = new Set(flying.map(([id]) => id)); for (const id of this.seen.keys()) if (!here.has(id)) this.seen.delete(id);}
  }
  tell(seconds) {
    const one = 3600 / Math.min(LOOK_BACK_S, Math.max(LEAST_WINDOW_S, seconds - this.began)), flows = this.roads.map(() => ({forward: 0, back: 0}));
    for (const {road, back} of this.passed) flows[road][back ? 'back' : 'forward'] += one;
    this.layer.light?.setFlows(this.passed.length ? flows : null);
  }
}
