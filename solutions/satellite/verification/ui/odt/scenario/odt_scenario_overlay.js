// 운용 시나리오 viewer, what stands on the globe in HTML: the name plate of each satellite with its chips, the note
// pills, the story card beside the acting satellite, the rings round a satellite, the ground marks, the names of the
// two orbit planes and the tags on a link.
//
// Everything is made once in mount() and reused: a build of the story only changes words and attributes (show), a
// drawn frame only moves things (place). Nothing is created or removed while the story plays.
//
// Every word comes in the display list of the model (the plane names from the data module). What was written is kept
// here and never read back from the page: the English layer rewrites the text nodes, so the page is not a record of
// what this module said. A word goes out through updateReadout, one whole phrase in one text node.
//
// Each satellite, place, plane name and tag is one element of no size whose transform puts its origin on the mark;
// the sheet (odt_scenario_overlay.css) hangs the rest from that origin. A satellite carries one stack (plate, pills,
// card) on the outer side of its orbit plane, so the stacks of the four never meet.
import {updateReadout} from '../../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../../platform/web/shell/icons.js';
import {PLACES, PLANES, SATELLITES} from './odt_scenario_data.js';

const ROGUE = 'X';                               // 미확인 노드: a plate without a badge, never pressed
const NODES = [...SATELLITES, ROGUE];
const POOL = Object.freeze({chips: 3, nodeNotes: 3, placeNotes: 2, rows: 3, tags: 3});
// A side or a growing direction changes only when the marks differ by more than this, so nothing flickers at a tie.
const FLIP_PX = 24, GROW_PX = 24;
// Less room than this between a mark and the edge of the free part of the stage: the stack stands over the mark.
const ROOM_PX = 120;
// The story card stands this far from its mark (the stack's 28 px and the card's own 28 px) and is this wide (the
// sheet's widths): with that it is kept inside the free part, sliding toward its mark when a dock is near.
const CARD_GAP_PX = 56, CARD_PX = Object.freeze({ko: 240, en: 300});
// The name of an orbit plane starts 8 px right of its point and is about this big (궤도면 1, Orbit plane 1). It is
// only a guide: it stays off when it would leave the free part or touch the words of a ground mark.
const PLANE_NAME_PX = Object.freeze({from: 8, width: 96, half: 10});
const PLANE_CLEAR_PX = Object.freeze({left: 60, right: 110, y: 52});
// A tag on a link (새 경로 A → C → D) that would sit on a ground mark or its words rises just above them. Across, a tag
// and a mark's words meet when their middles are closer than this; a pill is 22 px high and keeps 4 px clear.
const TAG_MEET_PX = 110, TAG_HALF_PX = 11, TAG_CLEAR_PX = 4, MARK_HALF_PX = 12;
// How far the ring of an arrival, and the wider one of a call, spreads: 1 + reach times its progress.
const PULSE_REACH = 1.4, WAVE_REACH = 2.4;
// A ground mark's stack: a satellite mark closer than this to it (across, up or down) is a neighbour; one that stands
// lower than the place by more than HOLD_PX sends the stack over the mark, one higher sends it under; in between it
// stays. The heights are the sheet's: the stack starts 16 px from the point, the name is 18 px, a pill 22 px and a gap.
const NEAR_PX = Object.freeze({x: 140, y: 70}), HOLD_PX = 8;
const GROUND_STACK = Object.freeze({from: 16, name: 18, note: 26});

// Where the name of an orbit plane stands, or null when it would leave the free part of the stage or touch the words
// of a ground mark shown near it.
//   point   {x, y} on the stage or null;  free  as for sidesOf, or null;  places  [{x, y}, ...] of the ground marks shown
export function planeSpot(point, free = null, places = []) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  if (free && [free.left, free.top, free.right, free.bottom].every(Number.isFinite)) {
    const left = point.x + PLANE_NAME_PX.from, right = left + PLANE_NAME_PX.width;
    if (left < free.left || right > free.right || point.y - PLANE_NAME_PX.half < free.top || point.y + PLANE_NAME_PX.half > free.bottom) return null;
  }
  for (const place of places) {
    if (!place) continue;
    const dx = place.x - point.x, dy = place.y - point.y;
    if (dx > -PLANE_CLEAR_PX.left && dx < PLANE_CLEAR_PX.right && Math.abs(dy) < PLANE_CLEAR_PX.y) return null;
  }
  return point;
}

// The part of the stage a ground mark and its words take, up and down: {x, top, bottom}, or null.
//   grow  'up' or 'down', as growOfPlace answered;  notes  how many pills stand under (or over) its name
export function groundBox(point, grow, notes = 0, out = {x: 0, top: 0, bottom: 0}) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const words = GROUND_STACK.from + GROUND_STACK.name + Math.max(0, notes) * GROUND_STACK.note;
  out.x = point.x;
  out.top = grow === 'up' ? point.y - words : point.y - MARK_HALF_PX;
  out.bottom = grow === 'up' ? point.y + MARK_HALF_PX : point.y + words;
  return out;
}

// Where a tag stands: on its point, or just above the ground marks it would sit on. Writes into `out`.
export function tagSpot(point, boxes, out) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  let y = point.y;
  for (let pass = 0; pass < 2; pass += 1) {
    for (const box of boxes) {
      if (!box || box.shown === null || Math.abs(box.x - point.x) >= TAG_MEET_PX) continue;
      if (y + TAG_HALF_PX + TAG_CLEAR_PX > box.top && y - TAG_HALF_PX - TAG_CLEAR_PX < box.bottom) y = box.top - TAG_HALF_PX - TAG_CLEAR_PX;
    }
  }
  out.x = point.x;
  out.y = y;
  return out;
}

// To whole device pixels: text that lands between two is drawn soft.
export function snap(value, ratio) {
  return Math.round(value * ratio) / ratio;
}

// Which side of its mark the stack of each shown node hangs on, and which way it grows: {A:{side, grow}, ...}.
//   points  {A:{x, y}|null, ...} on the stage, CSS px
//   before  what this function answered for the frame before, or null: a tie keeps what stood
//   free    {left, top, right, bottom}, the edges of the free part of the stage in stage CSS px (right and bottom
//           are coordinates, not insets: width minus the right inset, height minus the bottom one), or null
// Plane 1 and the unknown node hang left, plane 2 right: the outer sides as the formation flies up the screen. Seen
// from the other side (plane 1 to the right of plane 2) the two change over. A node with too little room on its side
// takes `over`. In a pair the lower node grows down and the upper one up; alone, down. The unknown node grows up, and
// a satellite that would grow up into it (it stands above that satellite, on the side the stack hangs) grows down.
// The answer also carries `flip` (not listed among its keys), which the next call reads back from `before`.
export function sidesOf(points, before = null, free = null) {
  const at = id => {
    const point = points?.[id];
    return point && Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
  };
  const middle = ids => {
    let sum = 0, count = 0;
    for (const id of ids) {
      const point = at(id);
      if (point) { sum += point.x; count += 1; }
    }
    return count ? sum / count : null;
  };
  const roomy = (side, point) => {
    if (!free || !Number.isFinite(free.left) || !Number.isFinite(free.right)) return side;
    return (side === 'left' ? point.x - free.left : free.right - point.x) < ROOM_PX ? 'over' : side;
  };
  const first = middle(PLANES[0].satellites), second = middle(PLANES[1].satellites);
  let flip = before?.flip === true;
  if (first !== null && second !== null) {
    if (first - second > FLIP_PX) flip = true;
    else if (second - first > FLIP_PX) flip = false;
  }
  const sides = {};
  PLANES.forEach((plane, index) => {
    const side = (index === 0) !== flip ? 'left' : 'right';
    const [a, b] = plane.satellites, pa = at(a), pb = at(b);
    let lower = a;
    if (pa && pb) {
      if (before?.[a]?.grow === 'up' && before?.[b]?.grow === 'down') lower = b;
      if (pa.y - pb.y > GROW_PX) lower = a;
      else if (pb.y - pa.y > GROW_PX) lower = b;
    }
    for (const id of plane.satellites) {
      const point = at(id);
      if (point) sides[id] = {side: roomy(side, point), grow: !(pa && pb) || id === lower ? 'down' : 'up'};
    }
  });
  const rogue = at(ROGUE);
  if (rogue) {
    const side = flip ? 'right' : 'left';
    sides[ROGUE] = {side: roomy(side, rogue), grow: 'up'};
    for (const id of SATELLITES) {
      const hung = sides[id], point = at(id);
      if (hung && hung.grow === 'up' && hung.side === side && rogue.y < point.y && (side === 'left' ? rogue.x < point.x : rogue.x > point.x)) hung.grow = 'down';
    }
  }
  Object.defineProperty(sides, 'flip', {value: flip});
  return sides;
}

// Which way the stack of a ground mark (its name, then its pills) grows from the mark: 'down' or 'up'.
//   point   {x, y} of the place on the stage
//   nodes   {A:{x, y}, ...} what stands around: the satellites shown now and the other ground marks
//   before  what this function answered for the frame before, or null
//   free    the edges of the free part of the stage (as for sidesOf), or null
//   notes   how many pills the place carries now
// Under the mark, unless a plate stands just below it: a satellite 500 km up is seen over the ground about 300 km north
// of its own ground point, so 위성 A over 촬영 지역 stands on 지상국 and its plate would hide the station's name. Over the
// mark too when the stack would run past the foot of the free part.
export function growOfPlace(point, nodes, before = null, free = null, notes = 0) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return before === 'up' ? 'up' : 'down';
  let lower = null, nearest = Infinity;
  for (const node of Object.values(nodes ?? {})) {
    if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
    const across = node.x - point.x, down = node.y - point.y;
    if (Math.abs(across) >= NEAR_PX.x || Math.abs(down) >= NEAR_PX.y) continue;
    const distance = Math.hypot(across, down);
    if (distance < nearest) { nearest = distance; lower = down; }
  }
  let grow = 'down';
  if (lower !== null) grow = lower > HOLD_PX ? 'up' : lower < -HOLD_PX ? 'down' : before === 'up' ? 'up' : 'down';
  const height = GROUND_STACK.from + GROUND_STACK.name + Math.max(0, notes) * GROUND_STACK.note;
  if (free && Number.isFinite(free.bottom) && point.y + height > free.bottom) grow = 'up';
  return grow;
}

// ---- one element and what was last written to it
function cell(node) {
  return {node, hidden: false, text: '', attributes: {}, transform: '', opacity: ''};
}
function hide(kept, hidden) {
  if (kept.hidden === hidden) return;
  kept.hidden = hidden;
  kept.node.hidden = hidden;
}
function write(kept, text) {
  const next = String(text ?? '');
  if (kept.text === next) return;
  kept.text = next;
  updateReadout(kept.node, next);
}
// An attribute; null takes it away.
function mark(kept, name, value) {
  const next = value === null || value === undefined ? null : String(value);
  if ((kept.attributes[name] ?? null) === next) return;
  kept.attributes[name] = next;
  if (next === null) kept.node.removeAttribute(name);
  else kept.node.setAttribute(name, next);
}

// ---- a thing that stands on a point of the stage: shown when the build wants it and the frame has a point for it
function settle(item) {
  hide(item.cell, !(item.wanted && item.placed));
}
function put(item, point, ratio) {
  item.placed = Boolean(point) && Number.isFinite(point.x) && Number.isFinite(point.y);
  if (item.placed) {
    const x = snap(point.x, ratio), y = snap(point.y, ratio);
    // The string follows from the two numbers, so it is built and written only when one of them changed.
    if (x !== item.x || y !== item.y) {
      item.x = x;
      item.y = y;
      item.cell.node.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    }
  }
  settle(item);
}
// The ring that spreads from a mark: `progress` 0 to 1, or null for none.
function ripple(kept, progress, reach) {
  if (typeof progress !== 'number' || !(progress >= 0 && progress <= 1)) {
    hide(kept, true);
    return;
  }
  const transform = 'scale(' + Math.round((1 + reach * progress) * 1000) / 1000 + ')', opacity = String(Math.round((1 - progress) * 1000) / 1000);
  if (kept.transform !== transform) { kept.transform = transform; kept.node.style.transform = transform; }
  if (kept.opacity !== opacity) { kept.opacity = opacity; kept.node.style.opacity = opacity; }
  hide(kept, false);
}
// A row of pooled pills (chips or notes): the first ones take the entries, the rest hide.
function fill(pool, entries, attribute, key) {
  for (let index = 0; index < pool.length; index += 1) {
    const entry = entries[index];
    hide(pool[index], !entry);
    if (entry) {
      write(pool[index], entry.text);
      mark(pool[index], attribute, entry[key]);
    }
  }
}
// The fault or warning word of a node: {text, tone:'fault'|'warning'} or null.
function labelOf(label) {
  if (!label || !label.text) return null;
  return {text: label.text, tone: label.tone === 'warning' ? 'warning' : 'fault'};
}

export class OdtScenarioOverlay {
  constructor({document, host, onPress = () => {}} = {}) {
    Object.assign(this, {document, host, onPress});
    this.root = null;
    this.ratio = 1;
    this.sides = null;
    this.nodes = [];
    this.places = [];
    this.planes = [];
    this.tags = [];
    this.rippled = [];
  }

  // Builds the pool into the host. Every placed thing starts hidden: it shows once a build wants it and a frame has put it.
  mount() {
    if (this.root || !this.document || !this.host) return this;
    const ratio = Number(this.document.defaultView?.devicePixelRatio);
    this.ratio = ratio > 0 ? ratio : 1;
    const root = this.element('div', 'osc-overlay');
    this.planes = PLANES.map(plane => this.buildPlane(plane));
    this.places = Object.keys(PLACES).map(id => this.buildPlace(id, PLACES[id].kind));
    this.nodes = NODES.map(id => this.buildNode(id));
    this.tags = Array.from({length: POOL.tags}, () => this.buildTag());
    this.rippled = [...this.nodes, ...this.places];
    for (const item of [...this.planes, ...this.places, ...this.nodes, ...this.tags]) root.append(item.cell.node);
    this.host.append(root);
    this.root = root;
    return this;
  }

  element(tag, className, attributes = {}) {
    const node = this.document.createElement(tag);
    if (className) node.className = className;
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }
  // An element that starts hidden, and what was written to it.
  pooled(tag, className, attributes) {
    const kept = cell(this.element(tag, className, attributes));
    hide(kept, true);
    return kept;
  }
  placed(node, parts) {
    const item = {cell: cell(node), wanted: false, placed: false, x: NaN, y: NaN, lines: 0, ...parts};
    hide(item.cell, true);
    return item;
  }
  // A line icon put into `parent`. A document that cannot make one (a test's bare stand-in) leaves the place empty.
  icon(parent, name) {
    const icon = iconNode(this.document, name, {size: 14});
    if (icon) parent.append(icon);
  }

  buildPlane(plane) {
    const root = this.element('span', 'osc-plane', {'data-plane': plane.id});
    const name = this.element('span', 'osc-plane__name');
    updateReadout(name, plane.name);
    root.append(name);
    return this.placed(root, {id: plane.id});
  }

  buildPlace(id, kind) {
    const root = this.element('div', 'osc-place', {'data-place': id, 'data-kind': kind});
    const wave = this.pooled('span', 'osc-wave', {'aria-hidden': 'true'});
    const sign = this.element('span', 'osc-place__mark', {'aria-hidden': 'true'});
    if (kind === 'station') this.icon(sign, 'antenna');
    const stack = this.element('div', 'osc-place__stack');
    const notes = Array.from({length: POOL.placeNotes}, () => this.pooled('span', 'osc-note'));
    const name = cell(this.element('span', 'osc-place__name'));
    stack.append(...notes.map(note => note.node), name.node);
    root.append(wave.node, sign, stack);
    return this.placed(root, {id, wave, notes, name});
  }

  buildNode(id) {
    const rogue = id === ROGUE;
    const root = this.element('div', 'osc-node', {'data-node': id, 'data-kind': rogue ? 'rogue' : 'satellite'});
    const focus = this.pooled('span', 'osc-ring osc-ring--focus', {'aria-hidden': 'true'});
    const state = this.pooled('span', 'osc-ring osc-ring--state', {'aria-hidden': 'true'});
    const selected = this.pooled('span', 'osc-ring osc-ring--selected', {'aria-hidden': 'true'});
    const wave = this.pooled('span', 'osc-wave', {'aria-hidden': 'true'});
    const stack = this.element('div', 'osc-node__stack');
    const plate = cell(rogue ? this.element('div', 'osc-plate', {'data-node': id})
      : this.element('button', 'osc-plate', {type: 'button', 'data-node': id, 'aria-pressed': 'false'}));
    if (!rogue) {
      plate.attributes['aria-pressed'] = 'false';
      plate.node.onclick = () => this.onPress(id);
      const badge = this.element('span', 'osc-plate__badge', {'aria-hidden': 'true'});
      updateReadout(badge, id);
      plate.node.append(badge);
    }
    const name = cell(this.element('span', 'osc-plate__name'));
    const role = this.pooled('span', 'osc-plate__role');
    const chipBox = this.pooled('span', 'osc-chips');
    const label = this.pooled('span', 'osc-chip');
    const chips = Array.from({length: POOL.chips}, () => this.pooled('span', 'osc-chip'));
    chipBox.node.append(label.node, ...chips.map(chip => chip.node));
    plate.node.append(name.node, role.node, chipBox.node);
    const notes = Array.from({length: POOL.nodeNotes}, () => this.pooled('span', 'osc-note'));
    const card = rogue ? null : this.buildCard();
    stack.append(plate.node, ...notes.map(note => note.node));
    if (card) stack.append(card.cell.node);
    root.append(focus.node, state.node, selected.node, wave.node, stack);
    return this.placed(root, {id, pressable: !rogue, focus, state, selected, wave, plate, name, role, chipBox, label, chips, notes, card});
  }

  buildCard() {
    const root = this.pooled('div', 'osc-card');
    const number = this.pooled('span', 'osc-card__number');
    const title = cell(this.element('span', 'osc-card__title'));
    const head = this.element('div', 'osc-card__head');
    head.append(number.node, title.node);
    const body = this.pooled('p', 'osc-card__body');
    const list = this.pooled('ul', 'osc-card__rows');
    const rows = Array.from({length: POOL.rows}, () => {
      const row = this.pooled('li'), text = cell(this.element('span'));
      this.icon(row.node, 'check');
      row.node.append(text.node);
      list.node.append(row.node);
      return {row, text};
    });
    root.node.append(head, body.node, list.node);
    return {cell: root, number, title, body, list, rows};
  }

  buildTag() {
    const root = this.element('span', 'osc-tag');
    const text = cell(this.element('span', 'osc-tag__pill'));
    root.append(text.node);
    return this.placed(root, {text});
  }

  // The words and the data attributes of one moment of the story. Called when the display's signature or the
  // selection changes, not on every frame. `selected` is the id of the satellite the person chose, or null.
  show(display, {selected = null} = {}) {
    if (!this.root || !display) return;
    const nodes = display.nodes ?? [], places = display.places ?? [], tags = display.tags ?? [];
    const card = display.card ?? null, caller = display.call?.from ?? null;
    for (const item of this.nodes) {
      const node = nodes.find(entry => entry.id === item.id) ?? null;
      item.wanted = Boolean(node);
      if (node) this.showNode(item, node, {selected: selected === item.id, card: card && card.anchor === item.id ? card : null, calling: caller === item.id});
      settle(item);
    }
    for (const item of this.places) {
      const place = places.find(entry => entry.id === item.id) ?? null;
      item.wanted = Boolean(place);
      if (place) {
        write(item.name, place.name);
        mark(item.cell, 'data-active', place.active ? '' : null);
        fill(item.notes, place.notes ?? [], 'data-tone', 'tone');
        item.lines = Math.min((place.notes ?? []).length, item.notes.length);
      }
      settle(item);
    }
    for (const item of this.planes) {
      item.wanted = nodes.some(entry => entry.plane === item.id);
      settle(item);
    }
    this.tags.forEach((item, index) => {
      const tag = tags[index] ?? null;
      item.wanted = Boolean(tag);
      if (tag) {
        write(item.text, tag.text);
        mark(item.cell, 'data-tone', tag.tone);
      }
      settle(item);
    });
  }

  showNode(item, node, {selected, card, calling}) {
    const label = labelOf(node.label), chips = node.chips ?? [], role = node.role ?? '';
    write(item.name, node.name);
    write(item.role, role);
    hide(item.role, role === '');
    // The label of a fault or a warning is the first chip of the row.
    hide(item.label, !label);
    if (label) {
      write(item.label, label.text);
      mark(item.label, 'data-type', label.tone);
    }
    fill(item.chips, chips, 'data-type', 'type');
    hide(item.chipBox, !label && chips.length === 0);
    fill(item.notes, node.notes ?? [], 'data-tone', 'tone');
    hide(item.focus, !node.focus);
    hide(item.state, !label);
    if (label) mark(item.state, 'data-state', label.tone);
    hide(item.selected, !selected);
    if (item.pressable) mark(item.plate, 'aria-pressed', selected ? 'true' : 'false');
    mark(item.cell, 'data-call', calling ? '' : null);
    item.cardShown = Boolean(item.card && card);
    if (item.card) this.showCard(item.card, card);
  }

  // The story card: 상황, a step or 확인. Only the one in the stack of its anchor shows.
  showCard(kept, card) {
    hide(kept.cell, !card);
    if (!card) return;
    const number = card.number ?? null, body = card.body ?? '', rows = card.kind === 'checks' ? card.rows ?? [] : [];
    mark(kept.cell, 'data-kind', card.kind);
    hide(kept.number, number === null);
    if (number !== null) write(kept.number, number);
    write(kept.title, card.head);
    write(kept.body, body);
    hide(kept.body, body === '');
    hide(kept.list, rows.length === 0);
    kept.rows.forEach(({row, text}, index) => {
      hide(row, index >= rows.length);
      if (index < rows.length) write(text, rows[index]);
    });
  }

  // One drawn frame: where everything stands. A null point hides its item.
  //   frame = {nodes:{A:{x, y}|null, ...}, places:{G, G2, T}, planes:{P1, P2}, tags:[{x, y}|null, ...],
  //            pulses:{A:0..1|null, ..., G:...}, wave:{id, p}|null, free:{left, top, right, bottom}}
  // Besides the positions the only styles written here are the rings of an arrival and of a call.
  place(frame) {
    if (!this.root || !frame) return;
    const ratio = this.ratio, nodes = frame.nodes ?? {}, places = frame.places ?? {}, planes = frame.planes ?? {}, tags = frame.tags ?? [];
    const pulses = frame.pulses ?? {}, wave = frame.wave ?? null;
    for (const item of this.nodes) put(item, nodes[item.id], ratio);
    for (const item of this.places) put(item, places[item.id], ratio);
    const grounds = [];
    for (const item of this.places) if (item.wanted && item.placed) grounds.push(places[item.id]);
    for (const item of this.planes) put(item, planeSpot(planes[item.id], frame.free ?? null, grounds), ratio);
    // The sides are worked out from the nodes that stand on the stage now, not from a point given for a node the
    // scenario does not hold.
    const shown = {};
    for (const item of this.nodes) if (item.wanted && item.placed) shown[item.id] = nodes[item.id];
    const sides = this.sides = sidesOf(shown, this.sides, frame.free ?? null);
    for (const item of this.nodes) {
      const hung = sides[item.id];
      if (!hung) continue;
      mark(item.cell, 'data-side', hung.side);
      mark(item.cell, 'data-grow', hung.grow);
    }
    for (const item of this.nodes) if (item.card) this.keepCard(item, sides[item.id]?.side ?? null, frame.free ?? null);
    // A ground mark keeps its words off the satellites shown and off the other ground marks (지상국 1 and 지상국 2).
    for (const item of this.places) {
      if (!(item.wanted && item.placed)) continue;
      const around = {...shown};
      for (const other of this.places) if (other !== item && other.wanted && other.placed) around[other.id] = places[other.id];
      mark(item.cell, 'data-grow', growOfPlace(places[item.id], around, item.cell.attributes['data-grow'] ?? null, frame.free ?? null, item.lines));
    }
    // Kept between frames: one box a ground mark, filled in place.
    const boxes = this.groundBoxes ??= this.places.map(() => ({x: 0, top: 0, bottom: 0, shown: null}));
    this.places.forEach((item, index) => {
      boxes[index].shown = item.wanted && item.placed ? groundBox(places[item.id], item.cell.attributes['data-grow'], item.lines, boxes[index]) : null;
    });
    const spots = this.tagSpots ??= this.tags.map(() => ({x: 0, y: 0}));
    for (let index = 0; index < this.tags.length; index += 1) put(this.tags[index], tagSpot(tags[index], boxes, spots[index]), ratio);
    for (const item of this.rippled) {
      if (wave && wave.id === item.id && typeof wave.p === 'number') ripple(item.wave, wave.p, WAVE_REACH);
      else ripple(item.wave, pulses[item.id], PULSE_REACH);
    }
  }

  // The story card stays clear of the docks: on the side of a dock it slides toward its mark, never past the edge of
  // the free part. Written only when the slide changes.
  keepCard(item, side, free) {
    let slide = 0;
    if (item.cardShown && item.placed && side && free && Number.isFinite(free.left) && Number.isFinite(free.right)) {
      const width = this.document?.documentElement?.lang === 'en' ? CARD_PX.en : CARD_PX.ko;
      const left = side === 'left' ? item.x - CARD_GAP_PX - width : side === 'right' ? item.x + CARD_GAP_PX : item.x - width / 2;
      if (left < free.left) slide = free.left - left;
      else if (left + width > free.right) slide = free.right - left - width;
      slide = Math.round(slide);
    }
    if (slide === (item.cardSlide ?? 0)) return;
    item.cardSlide = slide;
    item.card.cell.node.style.translate = slide ? slide + 'px 0' : '';
  }

  destroy() {
    this.root?.remove?.();
    this.root = null;
    this.sides = null;
    this.nodes = [];
    this.places = [];
    this.planes = [];
    this.tags = [];
    this.rippled = [];
  }
}
