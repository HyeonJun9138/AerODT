// The map of 임무 생성: a relief of the land drawn beforehand (maps/, tools/visual_assets/render_operations_map.py), and
// over it the routes, the places a flight can begin or end at, and the route of the flight that is being chosen. It stands in
// where the 3D map (mission_scene.js, which has its marks and its hand from here) cannot be drawn. The wheel or two fingers change its size, a drag moves it, and both come
// to rest softly. What a press on a place means belongs to the page (onPick).
import {buildElement, buildSvg} from '../../../../../platform/web/dom_builder.js';
import {AREAS} from './maps/areas.js';
const {drawnLinks, linkPath} = await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/route_curves.js' : '/visualization/route_curves.js');

const FRAME_MS = 31;          // at most thirty pictures a second
const SETTLE_MS = 95;         // how softly the view follows
const LARGEST = 3.2;
const METRES = 111320;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const one = value => value.toFixed(1);

// Degrees to the picture's own pixels, and back.
export const onPicture = (area, longitude, latitude) => [(longitude - area.west) / (area.east - area.west) * area.width,
  (area.north - latitude) / (area.north - area.south) * area.height];
export const areaOf = (longitude, latitude) => Object.keys(AREAS).find(id => {
  const {west, east, south, north} = AREAS[id];
  return longitude >= west && longitude <= east && latitude >= south && latitude <= north;
}) ?? null;
// How wide a name is written, without asking the page to measure it.
export const nameWidth = (text, size = 12.5) => [...String(text)].reduce((sum, letter) => sum + (letter > '\u1100' ? .93 : letter === ' ' ? .3 : .56), 0) * size;

// The view that shows a box of the picture between the insets, never past the picture's own edge.
export function viewOf(box, frame, insets, picture, largest = LARGEST) {
  const least = Math.max(frame.width / picture.width, frame.height / picture.height);
  const wide = Math.max(40, frame.width - insets.left - insets.right), high = Math.max(40, frame.height - insets.top - insets.bottom);
  const k = clamp(Math.min(wide / Math.max(1, box[2] - box[0]), high / Math.max(1, box[3] - box[1])), least, largest);
  return held({k, x: insets.left + wide / 2 - (box[0] + box[2]) / 2 * k, y: insets.top + high / 2 - (box[1] + box[3]) / 2 * k}, frame, picture, largest);
}
export function held({k, x, y}, frame, picture, largest = LARGEST) {
  k = clamp(k, Math.max(frame.width / picture.width, frame.height / picture.height), largest);
  return {k, x: clamp(x, frame.width - picture.width * k, 0), y: clamp(y, frame.height - picture.height * k, 0)};
}
// Which side of its mark each name stands on so that no two lie on each other. marks: [{id, x, y, r, text, size}], the
// more important first; `last` keeps a name on the side it had. A name without a free side is left out.
const SIDES = {e: (r, w) => [r + 5, 0, 0, w], w: (r, w) => [-r - 5 - w, 0, 0, w], s: (r, w) => [-w / 2, r + 10, 0, w], n: (r, w) => [-w / 2, -r - 10, 0, w]};
export function nameSides(marks, last = new Map()) {
  const taken = marks.map(({x, y, r, id}) => ({id, box: [x - r - 1, y - r - 1, x + r + 1, y + r + 1]})), sides = new Map();
  for (const {id, x, y, r, text, size = 12.5} of marks) {
    const wide = nameWidth(text, size), order = ['e', 'w', 's', 'n'], kept = last.get(id);
    if (kept) order.unshift(kept);
    for (const side of order) {
      const [left, down] = SIDES[side](r, wide), box = [x + left - 2, y + down - 8, x + left + wide + 2, y + down + 8];
      if (taken.some(other => other.id !== id && box[0] < other.box[2] && box[2] > other.box[0] && box[1] < other.box[3] && box[3] > other.box[1])) continue;
      taken.push({id, box}); sides.set(id, {side, x: left, y: down, wide});
      break;
    }
  }
  return sides;
}

export class MissionMap {
  // onPick(id): a place was pressed. onMoved(moved): whether the map shows something else than it opened with.
  constructor({document, window, host, label, onPick = () => {}, onMoved = () => {}}) {
    Object.assign(this, {document, window, host, onPick, onMoved});
    this.places = []; this.network = null; this.route = null; this.state = {}; this.sides = new Map(); this.marks = new Map();
    this.view = null; this.goal = null; this.moved = false; this.pointers = new Map(); this.hot = null;
    this.insets = {left: 40, right: 40, top: 60, bottom: 100};
    const svg = (tag, props, ...children) => buildSvg(document, tag, props, ...children);
    this.land = buildElement(document, 'div', {class: 'ms-land'});
    this.lanes = svg('path', {class: 'ms-lanes', fill: 'none'});
    this.edge = svg('path', {class: 'ms-route ms-route--edge', fill: 'none'});
    this.path = svg('path', {class: 'ms-route', fill: 'none', pathLength: 1});
    this.dot = svg('circle', {class: 'ms-dot', r: 7}); this.dot.style.display = 'none';
    this.pins = svg('g', {});
    this.root = buildElement(document, 'div', {class: 'ms-map', role: 'img', 'aria-label': label},
      this.land, svg('svg', {class: 'ms-over'}, this.lanes, this.edge, this.path, this.dot, this.pins));
    host.prepend(this.root);
    this.root.addEventListener('pointerdown', event => this.down(event));
    this.root.addEventListener('pointermove', event => this.move(event));
    for (const name of ['pointerup', 'pointercancel']) this.root.addEventListener(name, event => this.up(event));
    this.root.addEventListener('pointerleave', () => this.warm(null));
    this.root.addEventListener('wheel', event => {
      event.preventDefault();
      const at = this.point(event);
      this.zoom(Math.exp(-clamp(event.deltaY * (event.deltaMode === 1 ? 16 : 1), -240, 240) * .0022), at);
    }, {passive: false});
    this.watch = new window.ResizeObserver(() => this.sized());
    this.watch.observe(this.root);
  }
  get picture() {return AREAS[this.area];}
  setArea(id) {
    if (!AREAS[id] || this.area === id) return;
    this.area = id;
    // The pictures are held: a page that comes back from a flight shows its land at once.
    this.held = ['light', 'dark'].map(theme => {
      const src = new URL(`./maps/${id}_${theme}.webp`, import.meta.url).pathname;
      this.land.style.setProperty('--' + theme, `url("${src}")`);
      const now = theme === (this.document.documentElement?.dataset?.theme ?? 'light'); return this.window.Image && now ? Object.assign(new this.window.Image(), {src}) : null;
    });
    this.land.style.width = this.picture.width + 'px'; this.land.style.height = this.picture.height + 'px';
    this.view = this.goal = null; this.sides.clear();
    this.drawPins(); this.drawLanes(); this.drawRoute();
    this.fit(false);
  }
  // The land of the theme in sight has its picture.
  drawn() {return Promise.all(this.held.map(picture => picture?.decode?.().catch(() => {})));}
  // places: [{id, name, longitude, latitude, port}]
  setPlaces(places) {this.places = places; this.drawPins(); this.fit(false);}
  setNetwork(network) {this.network = network; this.drawLanes();}
  // from, to: ids. free(id): whether a place can be pressed now; the others step back.
  paint({from = null, to = null, free = () => true} = {}) {
    this.state = {from, to, free};
    for (const mark of this.marks.values()) this.dress(mark);
    this.pins.append(...[...this.marks.values()].filter(mark => mark.end).map(mark => mark.node));
    if (!this.moved && !this.route && from !== this.fitted) this.fit(this.fitted !== undefined);
    this.fitted = from;
    this.place();
  }
  setRoute(points) {
    this.route = points?.length > 1 ? points : null;
    this.drawRoute();
    if (!this.route || !this.view || areaOf(...this.route[0]) !== this.area) return;
    const box = this.box(this.route.map(([lon, lat]) => onPicture(this.picture, lon, lat)), 0), {k, x, y} = this.goal ?? this.view, {left, right, top, bottom} = this.insets;
    const seen = box[0] * k + x >= left && box[2] * k + x <= this.size.width - right && box[1] * k + y >= top && box[3] * k + y <= this.size.height - bottom;
    if (!seen) this.aim(viewOf(this.box(this.route.map(([lon, lat]) => onPicture(this.picture, lon, lat)), 60), this.size, this.insets, this.picture, 1.6));
  }
  // Where on the route the hand is over the graph.
  show(point) {this.at = point; this.place();}
  setInsets(insets) {
    if (JSON.stringify(insets) === JSON.stringify(this.insets)) return;
    this.insets = insets;
    if (!this.moved) this.fit(false);
  }
  box(points, pad) {
    const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
  }
  // Everything of this region, or the route once there is one.
  fit(soft = true) {
    if (!this.area || !this.size?.width) return;
    const here = this.places.filter(place => place.port && areaOf(place.longitude, place.latitude) === this.area);
    const route = this.route && areaOf(...this.route[0]) === this.area ? this.route : null, points = route ?? here.map(place => [place.longitude, place.latitude]);
    const box = points.length ? this.box(points.map(([lon, lat]) => onPicture(this.picture, lon, lat)), route ? 60 : 30) : [0, 0, this.picture.width, this.picture.height];
    const view = viewOf(box, this.size, this.insets, this.picture, 1.6), start = route ? null : this.marks.get(this.state.from);
    // Where the land is wider than the page, the start is what must be seen.
    if (start) {
      const {left, right} = this.insets, x = start.at[0] * view.k + view.x, room = Math.min(90, this.size.width / 4);
      view.x += Math.max(0, left + room - x) - Math.max(0, x - (this.size.width - right - room));
    }
    this.aim(held(view, this.size, this.picture), soft);
    this.tell(false);
  }
  tell(moved) {if (moved !== this.moved) {this.moved = moved; this.onMoved(moved);}}
  zoom(times, at = [this.size.width / 2, this.size.height / 2]) {
    if (!this.goal) return;
    const {k, x, y} = this.goal, least = Math.max(this.size.width / this.picture.width, this.size.height / this.picture.height);
    const next = clamp(k * times, least, LARGEST), rate = next / k;
    this.aim(held({k: next, x: at[0] - (at[0] - x) * rate, y: at[1] - (at[1] - y) * rate}, this.size, this.picture));
    this.tell(true);
  }
  aim(goal, soft = true) {
    this.goal = goal;
    if (!soft || !this.view || this.window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {this.view = {...goal}; this.place(); return;}
    this.last ??= 0; this.timer ??= this.window.requestAnimationFrame(now => this.step(now));
  }
  step(now) {
    this.timer = null;
    if (!this.goal || !this.view) return;
    const passed = now - (this.last || now - FRAME_MS);
    if (passed >= FRAME_MS - 3) {
      this.last = now;
      const share = 1 - Math.exp(-Math.min(passed, 120) / SETTLE_MS), {view, goal} = this;
      // The size and the place of the middle move together, so that the point under the hand stays under it.
      const k = view.k * Math.pow(goal.k / view.k, share);
      const part = Math.abs(goal.k - view.k) > 1e-6 ? (k - view.k) / (goal.k - view.k) : share;
      view.x += (goal.x - view.x) * part; view.y += (goal.y - view.y) * part; view.k = k;
      if (Math.abs(goal.k / view.k - 1) < 5e-4 && Math.hypot(goal.x - view.x, goal.y - view.y) < .3) {this.view = {...goal}; this.last = 0; this.place(); return;}
      this.place();
    }
    this.timer = this.window.requestAnimationFrame(next => this.step(next));
  }
  sized() {
    const {clientWidth: width, clientHeight: height} = this.root;
    if (!width || !height || width === this.size?.width && height === this.size?.height) return;
    this.size = {width, height};
    if (!this.view || !this.moved) this.fit(false);
    else {this.goal = held(this.goal, this.size, this.picture); this.view = {...this.goal}; this.place();}
  }

  drawLanes() {
    if (!this.area || !this.network) return;
    const {west, east, south, north} = this.picture, at = new Map(), cos = Math.cos((north + south) / 2 * Math.PI / 180);
    const midX = (west + east) / 2, midY = (south + north) / 2;
    for (const node of [...this.network.nodes ?? [], ...this.network.fatos ?? []]) at.set(node.id, [(node.longitude - midX) * cos * METRES, (node.latitude - midY) * METRES]);
    const put = ([x, y]) => onPicture(this.picture, midX + x / cos / METRES, midY + y / METRES);
    const inside = id => {const point = at.get(id); if (!point) return false; const [x, y] = put(point); return x > -80 && y > -80 && x < this.picture.width + 80 && y < this.picture.height + 80;};
    const near = (this.network.links ?? []).filter(link => inside(link.from) && inside(link.to));
    const scale = this.picture.height / ((north - south) * METRES);
    this.lanes.setAttribute('d', [...drawnLinks(near, id => at.get(id)).values()].map(shape => linkPath(shape, put, scale, 1)).join(''));
  }
  drawRoute() {
    const d = this.route && this.area ? 'M' + this.route.map(([lon, lat]) => onPicture(this.picture, lon, lat).map(one).join(' ')).join('L') : '';
    for (const node of [this.edge, this.path]) node.setAttribute('d', d);
    // A new route comes up softly.
    this.path.classList.remove('is-new'); void this.path.getBoundingClientRect?.(); if (d) this.path.classList.add('is-new');
  }
  drawPins() {
    if (!this.area) return;
    const svg = (tag, props, ...children) => buildSvg(this.document, tag, props, ...children);
    this.marks.clear();
    const here = this.places.filter(place => areaOf(place.longitude, place.latitude) === this.area);
    for (const place of here) {
      const mark = place.port ? svg('circle', {r: 7}) : svg('rect', {x: -5, y: -5, width: 10, height: 10, rx: 2.5}), letter = svg('text', {class: 'ms-pin__letter', y: 4.5, 'text-anchor': 'middle'});
      const name = svg('text', {class: 'ms-pin__name', text: place.name}), body = svg('g', {class: 'ms-pin__mark'}, mark, letter);
      const node = svg('g', {class: 'ms-pin' + (place.port ? '' : ' ms-pin--place'), 'data-place': place.id}, body, name);
      this.marks.set(place.id, {place, node, mark, letter, name, at: onPicture(this.picture, place.longitude, place.latitude)});
    }
    this.pins.replaceChildren(...[...this.marks.values()].map(mark => mark.node));
    for (const mark of this.marks.values()) this.dress(mark);
    this.place();
  }
  dress(mark) {
    const {from, to, free = () => true} = this.state, id = mark.place.id;
    mark.end = id === from ? 'a' : id === to ? 'b' : null;
    mark.off = !mark.end && !free(id);
    if (mark.end) mark.node.setAttribute('data-end', mark.end); else mark.node.removeAttribute('data-end');
    mark.node.toggleAttribute('data-off', mark.off);
    mark.letter.textContent = mark.end ? mark.end.toUpperCase() : '';
    mark.r = mark.end ? 13 : mark.place.port ? 7 : 5;
  }
  // Every mark at its place for the view of this moment. Marks keep their size, names their size and their side.
  place() {
    if (!this.view || !this.area) return;
    this.lay();
    const shown = [], ports = [];
    const rank = mark => mark.end ? 0 : mark === this.hot ? 1 : mark.off ? 4 : mark.place.port ? 2 : 3;
    for (const mark of [...this.marks.values()].sort((a, b) => rank(a) - rank(b))) {
      let [px, py] = this.spot(mark);
      // A landmark on top of a vertiport steps aside until the map is large enough to hold both.
      if (!mark.place.port) for (const port of ports) {
        const dx = px - port.px, dy = py - port.py, far = Math.hypot(dx, dy), apart = port.r + mark.r + 5;
        if (far < apart) {const turn = far > 1 ? Math.atan2(dy, dx) : .9; px = port.px + Math.cos(turn) * apart; py = port.py + Math.sin(turn) * apart;}
      }
      mark.px = px; mark.py = py;
      if (mark.place.port) ports.push(mark);
      const inside = px > -20 && py > -20 && px < this.size.width + 20 && py < this.size.height + 20;
      mark.node.style.display = inside ? '' : 'none';
      if (!inside) continue;
      mark.node.setAttribute('transform', `translate(${one(px)} ${one(py)})`);
      shown.push({id: mark.place.id, x: px, y: py, r: mark.r, text: mark.place.name, size: mark.end ? 14.5 : 12.5});
    }
    // A landmark that cannot be chosen now is a mark without a name until the hand is on it.
    const sides = nameSides(shown.filter(({id}) => {const mark = this.marks.get(id); return mark.place.port || !mark.off || mark === this.hot;}), this.sides);
    this.sides = new Map([...sides].map(([id, {side}]) => [id, side]));
    for (const {id} of shown) {
      const mark = this.marks.get(id), at = sides.get(id);
      mark.name.style.display = at ? '' : 'none'; mark.box = at ? [mark.px + at.x, mark.py + at.y - 9, mark.px + at.x + at.wide, mark.py + at.y + 9] : null;
      if (at) {mark.name.setAttribute('x', one(at.x)); mark.name.setAttribute('y', one(at.y + 4.5));}
    }
  }
  // The land and the ways on it for the view of this moment; where a place is on the page.
  lay() {
    const {k, x, y} = this.view, matrix = `matrix(${k} 0 0 ${k} ${one(x)} ${one(y)})`;
    this.land.style.transform = `translate(${one(x)}px,${one(y)}px) scale(${k})`;
    for (const node of [this.lanes, this.edge, this.path]) node.setAttribute('transform', matrix);
    if (this.at) {const [px, py] = onPicture(this.picture, ...this.at); this.dot.setAttribute('cx', one(px * k + x)); this.dot.setAttribute('cy', one(py * k + y));}
    this.dot.style.display = this.at ? '' : 'none';
  }
  spot(mark) {const {k, x, y} = this.view; return [mark.at[0] * k + x, mark.at[1] * k + y];}

  point(event) {const box = this.root.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top];}
  // The place under a point: its mark, with room for a finger, or its name.
  hit([x, y], reach) {
    let best = null, least = Infinity;
    for (const mark of this.marks.values()) {
      if (mark.node.style.display === 'none') continue;
      const inName = mark.box && x >= mark.box[0] - 2 && x <= mark.box[2] + 2 && y >= mark.box[1] && y <= mark.box[3];
      const far = inName ? reach * .7 : Math.hypot(x - mark.px, y - mark.py) - mark.r;
      if (far <= reach && far < least) {best = mark; least = far;}
    }
    return best;
  }
  warm(mark) {
    if (mark === this.hot) return;
    this.hot?.node.removeAttribute('data-hot'); this.hot = mark; mark?.node.setAttribute('data-hot', '');
    this.root.style.cursor = mark ? 'pointer' : '';
    if (mark) this.pins.append(mark.node);
    this.place();
  }
  down(event) {
    if (event.button > 0) return;
    this.root.setPointerCapture?.(event.pointerId);
    this.pointers.set(event.pointerId, this.point(event));
    this.press = this.pointers.size === 1 ? {at: this.point(event), still: true} : null;
  }
  move(event) {
    const at = this.point(event), before = this.pointers.get(event.pointerId);
    if (!before) {if (event.pointerType === 'mouse') this.warm(this.hit(at, 6)); return;}
    if (this.press?.still && Math.hypot(at[0] - this.press.at[0], at[1] - this.press.at[1]) < 6) return;
    if (this.press) this.press.still = false;
    if (!this.goal) return;
    if (this.pointers.size === 1) {
      const from = this.press?.last ?? this.press?.at ?? before;
      if (this.press) this.press.last = at;
      this.aim(held({...this.goal, x: this.goal.x + at[0] - from[0], y: this.goal.y + at[1] - from[1]}, this.size, this.picture));
    } else {
      const other = [...this.pointers].find(([id]) => id !== event.pointerId)[1];
      const was = Math.hypot(before[0] - other[0], before[1] - other[1]), now = Math.hypot(at[0] - other[0], at[1] - other[1]);
      const middle = [(at[0] + other[0]) / 2, (at[1] + other[1]) / 2], old = [(before[0] + other[0]) / 2, (before[1] + other[1]) / 2];
      this.goal = held({...this.goal, x: this.goal.x + middle[0] - old[0], y: this.goal.y + middle[1] - old[1]}, this.size, this.picture);
      if (was > 8) this.zoom(now / was, middle);
    }
    this.pointers.set(event.pointerId, at);
    this.tell(true); this.root.style.cursor = 'grabbing';
  }
  up(event) {
    const press = this.press, at = this.point(event);
    this.pointers.delete(event.pointerId); this.press = null; this.root.style.cursor = '';
    if (event.type !== 'pointerup' || !press?.still) return;
    const mark = this.hit(at, event.pointerType === 'mouse' ? 8 : 20);
    if (mark) this.onPick(mark.place.id);
  }
  destroy() {
    this.watch.disconnect(); if (this.timer) this.window.cancelAnimationFrame(this.timer);
    this.root.remove();
  }
}
