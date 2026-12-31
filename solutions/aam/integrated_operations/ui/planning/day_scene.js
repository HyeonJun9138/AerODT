// A timetable over the land of 임무 생성 (mission_scene.js): at any moment of the day every aircraft that is in the air stands
// where its flight has brought it, with the light of the last stretch behind it. Loaded only where three.js can draw.
import * as T from 'three';
import {AREAS} from '../../../flight_simulation/ui/mission/maps/areas.js';
import {UP, raw} from '../../../flight_simulation/ui/mission/mission_land.js';
import {MissionScene} from '../../../flight_simulation/ui/mission/mission_scene.js';
import {airTime, seatGroup} from './day_time.js';
const {drawnLinks} = await import('/visualization/route_curves.js');

const METRES = 111320, CRUISE_M = 320, TAIL = 11;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const ease = share => share * share * (3 - 2 * share);

// From the pads up to the speed of the cruise and down again: the share of the way at a share of the time.
export const wayAt = share => {
  const UPWARD = .16, t = clamp(share, 0, 1), part = value => value * value / (2 * UPWARD), all = 1 - UPWARD;
  return (t < UPWARD ? part(t) : t > 1 - UPWARD ? all - part(1 - t) : t - UPWARD / 2) / all;
};
// The way of a flight as it is drawn on the map: the links it takes and the curves between them. ids: the places it passes.
// at(id): [east, north] in metres. shapes: route_curves.js, by the id of the link. Returns [[east, north] …].
export function flownWay(ids, at, links, shapes) {
  const way = [], link = (a, b) => links.get(a + '\n' + b) ?? links.get(b + '\n' + a), curve = ({x, y, radius, begin, sweep}) => {
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / .16)); return Array.from({length: steps + 1}, (_, i) => [x + radius * Math.cos(begin + sweep * i / steps), y + radius * Math.sin(begin + sweep * i / steps)]);
  };
  ids.forEach((id, i) => {
    const here = at(id); if (!here) return;
    const before = i && link(ids[i - 1], id), after = i < ids.length - 1 && link(id, ids[i + 1]), one = before && shapes.get(before.id), other = after && shapes.get(after.id);
    const arc = one && other && one.arcs.find(a => other.arcs.some(b => Math.hypot(a.x - b.x, a.y - b.y) < .01 && Math.abs(a.radius - b.radius) < .01));
    if (!arc) {way.push(here); return;}
    const back = other.arcs.find(b => Math.hypot(arc.x - b.x, arc.y - b.y) < .01 && Math.abs(arc.radius - b.radius) < .01);
    way.push(...curve(arc), ...curve(back).reverse().slice(1));
  });
  return way;
}

const TRAIL = {
  vertex: `attribute vec3 prior, next, tone; attribute vec2 look; uniform vec2 half_; uniform float wide; varying vec3 colour; varying float across, share;
void main(){
  vec4 p=projectionMatrix*viewMatrix*vec4(position,1.), a=projectionMatrix*viewMatrix*vec4(prior,1.), b=projectionMatrix*viewMatrix*vec4(next,1.);
  vec2 d=b.xy/b.w*half_-a.xy/a.w*half_; d=dot(d,d)>1e-6?normalize(d):vec2(1.,0.);
  p.xy+=vec2(-d.y,d.x)*look.x*wide/half_*p.w; across=look.x; share=look.y; colour=tone; gl_Position=p;
}`,
  fragment: `varying vec3 colour; varying float across, share; uniform float loud; void main(){float edge=1.-smoothstep(.45,1.,abs(across)); gl_FragColor=vec4(colour,edge*share*loud);}`,
};
const HEAD = {
  vertex: `attribute vec3 tone; attribute vec2 look; uniform float dot_; varying vec3 colour; varying float share, hot;
void main(){colour=tone;share=look.x;hot=look.y;gl_PointSize=dot_*(1.+.45*hot);gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);}`,
  fragment: `varying vec3 colour; varying float share, hot; uniform vec3 core; uniform float halo;
void main(){float r=length(gl_PointCoord-.5)*2., body=1.-smoothstep(.34,.42,r), ring=1.-smoothstep(.2,.27,r), glow=halo*pow(max(0.,1.-r),1.6);
  float a=max(body,glow); if(a*share<.01)discard; gl_FragColor=vec4(mix(colour,core,ring*body),a*share);}`,
};

export class DayScene extends MissionScene {
  // onFlight(flight or null, pressed): the aircraft under the hand, or the one that was pressed.
  constructor({onFlight = () => {}, ...options}) {
    super(options); this.onFlight = onFlight; this.rows = []; this.moment = 0; this.chosen = null; this.over_ = null; this.kept = () => true; this.fleet = new T.Group(); this.flight.over.add(this.fleet);
    this.root.addEventListener('pointerleave', () => {if (this.over_) {this.over_ = null; this.onFlight(null, false, [0, 0]);}});
  }
  // flights: of the timetable. network: {nodes, fatos, links} with longitude and latitude.
  setFlights(flights, most) {
    this.rows = (flights ?? []).map(flight => {const air = airTime(flight); return air && {flight, from: air[0], to: air[1], group: seatGroup(flight.seat_capacity)};}).filter(Boolean).sort((a, b) => a.from - b.from);
    this.longest = Math.max(0, ...this.rows.map(({from, to}) => to - from)); this.makeFleet(Math.max(1, most ?? this.rows.length)); this.placeWays();
  }
  setNetwork(network) {super.setNetwork(network); this.placeWays();}
  raise(land) {super.raise(land); this.placeWays();}
  // The ways in the units of the land, one for each row of places.
  placeWays() {
    if (!this.network || !this.land3?.levels) return;
    const {west, east, south, north} = AREAS[this.area], midX = (west + east) / 2, midY = (south + north) / 2, cos = Math.cos(midY * Math.PI / 180), {wide, high} = this.frame, at = new Map();
    for (const node of [...this.network.nodes ?? [], ...this.network.fatos ?? []]) at.set(node.id, [(node.longitude - midX) * cos * METRES, (node.latitude - midY) * METRES]);
    const near = (this.network.links ?? []).filter(({from, to}) => [from, to].every(id => {const point = at.get(id); return point && Math.abs(point[0]) < wide * 500 && Math.abs(point[1]) < high * 500;}));
    const links = new Map(near.map(link => [link.from + '\n' + link.to, link])), shapes = drawnLinks(near, id => at.get(id)), made = new Map();
    for (const row of this.rows) {
      const ids = row.flight.route_path?.length > 1 ? row.flight.route_path : null, key = ids?.join('|') ?? `${row.flight.origin_vertiport_id}>${row.flight.destination_vertiport_id}`;
      if (!made.has(key)) made.set(key, this.lift(ids ? flownWay(ids, id => at.get(id), links, shapes) : this.straight(row.flight)));
      row.way = made.get(key);
    }
    // How many flights of the day take each link.
    this.many = new Map(); for (const {flight: {route_path: ids}} of this.rows) for (let i = 1; i < (ids?.length ?? 0); i++) {const id = (links.get(ids[i - 1] + '\n' + ids[i]) ?? links.get(ids[i] + '\n' + ids[i - 1]))?.id; if (id !== undefined) this.many.set(id, (this.many.get(id) ?? 0) + 1);}
    if (this.lanes) this.layLanes(this.lanes);
    this.setMoment(this.moment, false); if (this.chosen) this.choose(this.chosen);
  }
  // The more of the day's flights a lane carries, the wider and clearer it is; one that nobody takes stays faint.
  layLanes(lanes) {
    const most = Math.max(1, ...(this.many?.values() ?? [])), groups = [[.7, .16], [1, .34], [1.6, .5], [2.4, .66]].map(([wide, share]) => ({ways: [], wide, share}));
    for (const {id, way} of lanes) {const share = (this.many?.get(id) ?? 0) / most; groups[!share ? 0 : share < .25 ? 1 : share < .6 ? 2 : 3].ways.push(way);}
    this.flight.setLanes([], groups);
  }
  straight(flight) {
    const {west, east, south, north} = AREAS[this.area], cos = Math.cos((south + north) / 2 * Math.PI / 180);
    return [flight.origin_vertiport_id, flight.destination_vertiport_id].map(id => this.marks.get(id)?.place).filter(Boolean).map(({longitude, latitude}) => [(longitude - (west + east) / 2) * cos * METRES, (latitude - (south + north) / 2) * METRES]);
  }
  // Up from the first pad to the height of the corridors and down to the last one.
  lift(way) {
    const {wide, high} = this.frame; if (way.length < 2 || way.some(([x, y]) => Math.abs(x) > wide * 500 || Math.abs(y) > high * 500)) return null;
    const dense = [];
    way.forEach((point, i) => {if (i) {const [x, y] = way[i - 1], long = Math.hypot(point[0] - x, point[1] - y), steps = Math.max(1, Math.ceil(long / 420)); for (let k = 1; k < steps; k++) dense.push([x + (point[0] - x) * k / steps, y + (point[1] - y) * k / steps]);} dense.push(point);});
    const marks = [0]; for (let i = 1; i < dense.length; i++) marks.push(marks[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
    const long = marks.at(-1), climb = Math.min(2600, long * .3);
    const points = dense.map(([x, y], i) => {
      const px = x / 1000, pz = -y / 1000, ground = this.height(px, pz), top = Math.max(CRUISE_M / 1000 * UP, ground + .12 * UP), up = ease(clamp(Math.min(marks[i], long - marks[i]) / climb, 0, 1));
      return [px, ground + .02 + (top - ground) * up, pz];
    });
    return {points, marks: marks.map(value => value / 1000), long: long / 1000};
  }
  on(way, far, out) {
    const {points, marks} = way, at = clamp(far, 0, way.long); let low = 0, high = marks.length - 1;
    while (high - low > 1) {const middle = (low + high) >> 1; if (marks[middle] <= at) low = middle; else high = middle;}
    const part = (at - marks[low]) / (marks[high] - marks[low] || 1), a = points[low], b = points[high];
    for (let k = 0; k < 3; k++) out[k] = a[k] + (b[k] - a[k]) * part;
    return out;
  }

  // --- the aircraft in the air -------------------------------------------------------------------------------------
  makeFleet(most) {
    this.clearFleet(); this.most = most;
    const line = new T.BufferGeometry(), corners = most * TAIL * 2, index = [];
    for (const [name, size] of [['position', 3], ['prior', 3], ['next', 3], ['tone', 3], ['look', 2]]) line.setAttribute(name, new T.BufferAttribute(new Float32Array(corners * size), size).setUsage(T.DynamicDrawUsage));
    for (let k = 0; k < most; k++) for (let i = 1; i < TAIL; i++) {const at = (k * TAIL + i) * 2; index.push(at - 2, at - 1, at, at, at - 1, at + 1);}
    line.setIndex(index);
    const heads = new T.BufferGeometry(); for (const [name, size] of [['position', 3], ['tone', 3], ['look', 2]]) heads.setAttribute(name, new T.BufferAttribute(new Float32Array(most * size), size).setUsage(T.DynamicDrawUsage));
    this.tails = new T.Mesh(line, new T.ShaderMaterial({uniforms: {half_: this.flight.shared.half_, wide: {value: 3}, loud: {value: .8}}, vertexShader: TRAIL.vertex, fragmentShader: TRAIL.fragment, transparent: true, depthWrite: false, depthTest: false, side: T.DoubleSide}));
    this.heads = new T.Points(heads, new T.ShaderMaterial({uniforms: {dot_: {value: 20}, core: {value: raw('#ffffff')}, halo: {value: .4}}, vertexShader: HEAD.vertex, fragmentShader: HEAD.fragment, transparent: true, depthWrite: false, depthTest: false}));
    for (const [mesh, order] of [[this.tails, 6], [this.heads, 7]]) {mesh.frustumCulled = false; mesh.renderOrder = order; this.fleet.add(mesh);}
    this.tint();
  }
  clearFleet() {for (const mesh of [this.tails, this.heads]) {mesh?.removeFromParent(); mesh?.geometry.dispose(); mesh?.material.dispose();} this.tails = this.heads = null;}
  tint() {
    super.tint(); if (!this.heads) return;
    const dark = this.theme === 'dark', style = this.window.getComputedStyle(this.document.documentElement);
    this.tones = ['--adt-color-seat-2', '--adt-color-seat-4', '--adt-color-seat-6'].map(name => raw(/^#[0-9a-f]{6}$/i.exec(style.getPropertyValue(name).trim())?.[0] ?? '#3f9be0'));
    // The lanes are quiet, so that the aircraft in the colours of their seats are what is seen.
    this.flight.colour.value.copy(raw(dark ? '#a9c0cf' : '#51697a')); this.heads.material.uniforms.halo.value = dark ? .62 : .4; this.tails.material.uniforms.loud.value = dark ? .95 : .8; this.setMoment(this.moment, false);
  }
  // The vertiport the day is looked at from keeps its light.
  setPort(id) {this.port = id || null; this.warm(null);}
  warm(mark) {super.warm(mark ?? this.marks.get(this.port) ?? null); if (!mark) this.root.style.cursor = '';}
  // keep(flight): the others step back.
  setKept(keep) {this.kept = keep ?? (() => true); this.setMoment(this.moment, false); if (this.still) this.draw(0);}
  setMoment(moment, drawn = true) {
    this.moment = moment; if (!this.tails) return;
    const {position: place, prior, next, tone, look} = this.tails.geometry.attributes, head = this.heads.geometry.attributes, points = this.spots ??= Array.from({length: TAIL + 2}, () => [0, 0, 0]), wide = [this.tails.geometry, this.heads.geometry];
    // The light behind an aircraft is as long on the page at any distance.
    const tail = clamp((this.view?.d ?? 40) * .062, .8, 4.2); let k = 0; this.air = [];
    // Those that left within the longest flight of the day can still be in the air.
    let low = 0, high = this.rows.length; while (low < high) {const middle = (low + high) >> 1; if (this.rows[middle].from < moment - this.longest) low = middle + 1; else high = middle;}
    for (let r = low; r < this.rows.length && this.rows[r].from <= moment && k < this.most; r++) {
      const row = this.rows[r]; if (row.to <= moment || !row.way) continue;
      const time = (moment - row.from) / (row.to - row.from), far = wayAt(time) * row.way.long, quiet = this.kept(row.flight) ? 1 : .12, colour = this.tones?.[row.group] ?? raw('#3f9be0'), come = clamp(Math.min(moment - row.from, row.to - moment) / 40, 0, 1);
      for (let i = 0; i < TAIL + 2; i++) this.on(row.way, far - tail * (i - 1) / (TAIL - 1), points[i]);
      for (let i = 0; i < TAIL; i++) {
        const [px, py, pz] = points[i + 1], a = points[i], b = points[i + 2], share = quiet * come * (1 - i / (TAIL - 1)) ** 1.4;
        for (let side = 0; side < 2; side++) {const at = (k * TAIL + i) * 2 + side; place.setXYZ(at, px, py, pz); prior.setXYZ(at, a[0], a[1], a[2]); next.setXYZ(at, b[0], b[1], b[2]); tone.setXYZ(at, colour.r, colour.g, colour.b); look.setXY(at, side ? 1 : -1, share);}
      }
      head.position.setXYZ(k, ...points[1]); head.tone.setXYZ(k, colour.r, colour.g, colour.b); head.look.setXY(k, quiet * come, row.flight === this.over_ || row.flight === this.chosen ? 1 : 0);
      this.air.push({flight: row.flight, at: [...points[1]], quiet: quiet < 1}); k++;
    }
    wide[0].setDrawRange(0, k * (TAIL - 1) * 6); wide[1].setDrawRange(0, k);
    for (const one of [place, prior, next, tone, look, head.position, head.tone, head.look]) one.needsUpdate = true;
    if (drawn && this.still) this.draw(0);
  }
  pose() {
    const size = clamp(this.size.width * .015, 20, 34); if (this.heads) {this.heads.material.uniforms.dot_.value = size * this.ratio; this.tails.material.uniforms.wide.value = size * .125;}
    return null;
  }
  // The whole day is seen a little from the side, so that the land has its hills and the aircraft their height; the narrower
  // the page, the more from above. The land has an end: it fills the page, and where not every vertiport finds room beside
  // the others, the page stands over the part most flights begin and end in.
  fit(soft = true) {
    if (!this.area || !this.size?.width) return;
    const {width, height} = this.size, {wide, high} = this.frame, tilt = clamp(.8 + (2.2 - width / height) * .5, .8, 1.3), ports = [...this.marks].map(([id, mark]) => [id, this.worldOf(mark)]);
    const goal = this.viewOf(ports.length > 1 ? ports.map(([, at]) => at) : [[-8, 0, -6], [8, 0, 6]], 0, tilt, width < 700 ? 8 : 20, 10), half = this.probe.fov * Math.PI / 360;
    const near = Math.cos(tilt) - Math.sin(tilt) / Math.tan(tilt + half), far = Math.sin(tilt) / Math.tan(tilt - half) - Math.cos(tilt), most = high * .985 / (near + far);
    if (goal.d > most) {
      goal.d = most; const many = new Map(), seen = 2 * most * Math.tan(half) * width / height, room = seen * (width < 700 ? .8 : .9);
      for (const {flight} of this.rows) for (const id of [flight.origin_vertiport_id, flight.destination_vertiport_id]) many.set(id, (many.get(id) ?? 0) + 1);
      let best = -1; const row = ports.map(([id, [x]]) => [x, many.get(id) ?? 0]).sort((a, b) => a[0] - b[0]);
      row.forEach(([left], i) => {const part = row.slice(i).filter(([x]) => x <= left + room), sum = part.reduce((all, [, value]) => all + value, 0); if (sum > best) {best = sum; goal.x = (left + part.at(-1)[0]) / 2;}});
      goal.x = clamp(goal.x, Math.min(0, seen / 2 - wide / 2), Math.max(0, wide / 2 - seen / 2));
    }
    goal.z = clamp(goal.z, Math.min(0, far * goal.d - high / 2), Math.max(0, high / 2 - near * goal.d));
    this.aim(goal, soft, 430); this.tell(false);
  }
  // The way of one flight, lit.
  choose(flight) {
    this.chosen = flight; const row = flight && this.rows.find(one => one.flight === flight), way = row?.way, colour = {value: this.tones?.[row?.group] ?? raw('#3f9be0')};
    for (const node of this.shown ?? []) {node.removeFromParent(); node.geometry.dispose(); node.material.dispose();} this.shown = null;
    if (way) {this.shown = [this.flight.line([way.points], {wide: 13, share: this.theme === 'dark' ? .5 : .36, soft: 1, order: 4, depth: false, colour}), this.flight.line([way.points], {wide: 2.4, share: .95, order: 5, depth: false, colour})]; for (const node of this.shown) {node.material.uniforms.now = {value: 2}; this.flight.over.add(node);}}
    this.setMoment(this.moment);
  }

  // --- the hand ----------------------------------------------------------------------------------------------------
  aircraftAt([x, y], reach) {
    let found = null, near = reach;
    for (const {flight, at, quiet} of this.air ?? []) {if (quiet) continue; const [px, py, seen] = this.project(at), far = seen ? Math.hypot(px - x, py - y) : Infinity; if (far < near) {near = far; found = flight;}}
    return found;
  }
  move(event) {
    if (!this.pointers.size && !this.turning && event.pointerType === 'mouse') {
      const at = this.point(event), flight = this.aircraftAt(at, 13);
      if (flight !== this.over_ || flight) {this.over_ = flight; this.root.style.cursor = flight ? 'pointer' : ''; this.onFlight(flight, false, at);}
      if (flight) {this.warm(null); return;}
    }
    super.move(event);
  }
  up(event) {
    const flight = this.press?.still && event.type === 'pointerup' && !this.turning ? this.aircraftAt(this.point(event), event.pointerType === 'mouse' ? 13 : 24) : null;
    if (flight) this.press = null;
    super.up(event); if (flight) this.onFlight(flight, true, this.point(event));
  }
  destroy() {this.choose(null); this.clearFleet(); super.destroy();}
}
