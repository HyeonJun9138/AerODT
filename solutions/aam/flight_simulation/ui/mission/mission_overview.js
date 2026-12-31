// What the mission comes to, beside its map: the aircraft, the vertiports it can fly to with their distance, and with a
// destination the numbers of the flight, its height and its stages, which run with the aircraft on the map. On a wide stage it
// is the panel at the right, on a narrow one the small card over the map.
import {buildElement, buildSvg, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {clock} from '../../../../../platform/web/flight_plan.js';

export const PANEL_FROM = 1320;
// The stages of a flight in the words of the buttons that begin them.
export const PROFILE = {gate_out: '지상 이동', takeoff: '이륙', climb: '순항 전환', cruise: '순항', descent: '착륙 전환', landing: '착륙', gate_in: '지상 이동'};
const WIDTH = 300, HIGH = 92, METRES = 111.32;
export const apart = (a, b) => Math.hypot((a.longitude - b.longitude) * Math.cos((a.latitude + b.latitude) * Math.PI / 360), a.latitude - b.latitude) * METRES;

export class MissionOverview {
  // stage: what the panel stands on; card: where the small card goes. onPick(id): a vertiport of the list was pressed.
  // onHover(share): the hand is over that part of the flight's time, or null.
  constructor({document, window, stage, card, onPick = () => {}, onHover = () => {}, onToggle = () => {}}) {
    Object.assign(this, {document, window, stage, card, onPick, onHover});
    const el = this.el = (tag, props, ...children) => buildElement(document, tag, props, ...children), svg = (tag, props, ...children) => buildSvg(document, tag, props, ...children);
    this.photo = el('img', {alt: '', decoding: 'async', draggable: 'false'}); this.name = el('b', {}); this.seats = el('span', {});
    this.facts = el('dl', {class: 'mo-facts'}); this.craft = el('section', {class: 'mo-craft'}, this.photo, el('div', {}, this.name, this.seats), this.facts);
    this.guests = el('section', {class: 'mo-guests'}, el('h3', {text: '함께'})); this.guests.hidden = true;
    this.count = el('span', {}); this.list = el('div', {class: 'mo-list'});
    this.near = el('section', {class: 'mo-near'}, el('h3', {text: '도착 후보'}, this.count), this.list);
    this.title = el('h3', {}); this.ends = ['A', 'B'].map(letter => {const photo = el('img', {alt: '', decoding: 'async', draggable: 'false'}); return {photo, node: el('div', {}, photo, el('i', {class: 'ms-end', 'data-end': letter.toLowerCase(), text: letter}))};}); this.numbers = new Map(); const box = el('div', {class: 'ms-numbers'});
    for (const [id, label] of [['distance', '거리'], ['time', '비행 시간'], ['speed', '평균 속도'], ['height', '순항 고도'], ['energy', '소비 전력'], ['battery', '착륙 배터리']]) {
      const value = el('b', {}), unit = el('small', {}), node = el('div', {'data-id': id}, el('span', {text: label}), el('strong', {}, value, unit));
      box.append(node); this.numbers.set(id, {node, value, unit});
    }
    this.charge = el('i', {}); this.battery = el('div', {class: 'mo-battery', 'aria-hidden': 'true'}, this.charge);
    this.area = svg('path', {class: 'ms-profile__area'}); this.done = svg('path', {class: 'ms-profile__done'}); this.trace = svg('path', {class: 'ms-profile__line', fill: 'none'}); this.bands = svg('g', {class: 'ms-profile__bands'});
    this.mark = svg('line', {class: 'ms-profile__mark', y1: 0, y2: HIGH}); this.cut = svg('rect', {y: 0, height: HIGH, width: 0});
    const id = 'mission-flown'; this.done.setAttribute('clip-path', `url(#${id})`);
    this.graph = svg('svg', {class: 'ms-profile', viewBox: `0 0 ${WIDTH} ${HIGH}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': '고도 변화'}, svg('clipPath', {id}, this.cut), this.bands, this.area, this.done, this.trace, this.mark);
    this.bead = el('i', {class: 'mo-bead'}); this.now = ['b', 'span', 'span'].map(tag => el(tag, {})); this.stages = el('div', {class: 'mo-stages'});
    this.route = el('section', {class: 'mo-route'}, this.title, el('div', {class: 'mo-ends', 'aria-hidden': 'true'}, ...this.ends.map(end => end.node)), box, this.battery, el('div', {class: 'mo-height'}, el('h3', {text: '고도'}, el('span', {class: 'mo-now'}, ...this.now)), el('div', {class: 'mo-graph'}, this.graph, this.bead)), this.stages);
    this.root = el('div', {class: 'ms-card', 'data-on': 'false', 'data-way': 'none'}, this.craft, this.guests, this.near, this.route);
    card.append(this.root);
    this.panel = sidePanel(document, stage, {id: 'mission-panel', title: '비행 개요', open: false, onToggle});
    const over = event => {
      if (!this.flight) return;
      const place = this.graph.getBoundingClientRect(), share = Math.min(1, Math.max(0, (event.clientX - place.left) / place.width));
      this.hand = true; this.onHover(share); this.at(share);
    };
    this.graph.addEventListener('pointermove', over); this.graph.addEventListener('pointerdown', over);
    this.graph.addEventListener('pointerleave', () => {this.hand = false; this.onHover(null); this.at(this.share ?? 0);});
  }
  // Whether the stage is wide enough for the panel.
  seat(width) {
    const wide = width >= PANEL_FROM; if (wide === this.wide) return;
    this.wide = wide; (wide ? this.panel.body : this.card).append(this.root); this.panel.set(wide && this.closed !== true);
  }
  get open() {return Boolean(this.wide && this.panel.isOpen);}
  // The names of who flies together stand here while the panel is open, else over the bar they come from. Says whether they moved.
  seatGuests(node, bar) {
    const here = this.open && !node.hidden, to = here ? this.guests : bar; this.guests.hidden = !here;
    if (node.parentNode === to) return false;
    if (here) to.append(node); else to.prepend(node); return true;
  }
  // state: mission_rules.js read(); reach: the ids that can be flown to from the start.
  paint(state, {places, reach}) {
    const {craft, from, seats} = state;
    if (craft?.preview && this.photo.getAttribute('src') !== craft.preview) this.photo.src = craft.preview;
    this.photo.hidden = !craft?.preview; updateReadout(this.name, craft?.name ?? ''); updateReadout(this.seats, seats === null || seats === undefined ? '' : `승객 좌석 ${seats}석`);
    const {span, mass, rotors, minutes} = craft?.item?.facts ?? {}, known = value => Number.isFinite(value) && value > 0, facts = [];
    if (known(span)) facts.push(['너비', span >= 1 ? span.toFixed(1) + ' m' : Math.round(span * 100) + ' cm']);
    if (known(mass)) facts.push(['이륙 중량', mass >= 100 ? Math.round(mass).toLocaleString('en-US') + ' kg' : mass >= 1 ? mass.toFixed(1) + ' kg' : Math.round(mass * 1000) + ' g']);
    if (known(rotors)) facts.push(['로터', rotors + '개']); if (known(minutes)) facts.push(['체공 시간', minutes + '분']);
    const written = JSON.stringify(facts); if (written !== this.written) {this.written = written; this.facts.hidden = !facts.length; this.facts.replaceChildren(...facts.map(([label, value]) => this.el('div', {}, this.el('dt', {text: label}), this.el('dd', {text: value}))));}
    const open = state.way !== 'together' && !state.limits.to && from ? (reach[from.id] ?? []).map(id => places.find(place => place.id === id)).filter(Boolean).map(place => ({place, far: apart(from, place)})).sort((a, b) => a.far - b.far) : [];
    const key = from?.id + '|' + open.map(({place}) => place.id).join(); this.near.hidden = !open.length;
    if (key === this.nearKey) return;
    this.nearKey = key; updateReadout(this.count, `${open.length}곳`);
    this.list.replaceChildren(...open.map(({place, far}) => {
      const node = this.el('button', {type: 'button', class: 'mo-place'}, this.el('img', {src: place.preview ?? '', alt: '', loading: 'lazy', decoding: 'async', draggable: 'false'}), this.el('b', {text: place.name}), this.el('span', {text: far.toFixed(1) + ' km'}));
      node.onclick = () => this.onPick(place.id); return node;
    }));
  }
  put(id, value, unit = '') {const part = this.numbers.get(id); part.node.hidden = value === null; updateReadout(part.value, value ?? ''); updateReadout(part.unit, unit);}
  // A destination was chosen and its flight is being worked out.
  wait(state) {
    updateReadout(this.title, `${state.from.name} → ${state.to.name}`);
    [state.from, state.to].forEach((place, i) => {const {photo} = this.ends[i]; photo.hidden = !place.preview; if (place.preview && photo.getAttribute('src') !== place.preview) photo.src = place.preview;});
    this.root.dataset.waiting = ''; this.root.dataset.way = 'plan';
  }
  clear() {this.flight = null; this.root.dataset.way = 'none'; delete this.root.dataset.waiting;}
  fill(flight) {
    this.flight = flight; delete this.root.dataset.waiting;
    this.put('distance', (flight.distance_m / 1000).toFixed(1), 'km'); this.put('time', flight.duration_s === null ? null : clock(flight.duration_s));
    this.put('speed', flight.duration_s === null ? null : String(Math.round(flight.distance_m / flight.duration_s * 3.6)), 'km/h'); this.put('height', flight.cruise_m === null ? null : String(Math.round(flight.cruise_m / 10) * 10), 'm');
    this.put('energy', flight.energy_kwh === null ? null : flight.energy_kwh.toFixed(1), 'kWh'); this.put('battery', flight.battery_pct === null ? null : String(Math.round(flight.battery_pct)), '%');
    this.battery.hidden = flight.battery_pct === null; this.charge.style.setProperty('--left', Math.round(flight.battery_pct ?? 0) + '%');
    const heights = flight.height.map(point => point[1]), low = Math.min(...heights), top = Math.max(...heights), up = h => HIGH - 6 - (h - low) / Math.max(1, top - low) * (HIGH - 20);
    const points = flight.height.map(([t, h]) => `${(t / flight.span * WIDTH).toFixed(1)} ${up(h).toFixed(1)}`), filled = `M0 ${HIGH}L${points.join('L')}L${WIDTH} ${HIGH}Z`;
    this.level = seconds => {const list = flight.height, k = Math.max(1, list.findIndex(([t]) => t >= seconds)), [t0, h0] = list[k - 1], [t1, h1] = list[k] ?? list[k - 1]; return h0 + (h1 - h0) * (t1 > t0 ? Math.min(1, Math.max(0, (seconds - t0) / (t1 - t0))) : 1);};
    this.up = up; this.trace.setAttribute('d', 'M' + points.join('L')); this.area.setAttribute('d', filled); this.done.setAttribute('d', filled);
    this.bands.replaceChildren(...flight.stages.slice(1).map(({start}) => buildSvg(this.document, 'line', {x1: (start / flight.span * WIDTH).toFixed(1), x2: (start / flight.span * WIDTH).toFixed(1), y1: 0, y2: HIGH})));
    const longest = Math.max(...flight.stages.map(({duration}) => duration));
    this.rows = flight.stages.map(({stage, duration}) => {
      const bar = this.el('i', {}, this.el('b', {})); bar.firstElementChild.style.width = Math.max(3, duration / longest * 100).toFixed(1) + '%';
      return this.el('div', {}, this.el('span', {text: PROFILE[stage] ?? stage}), bar, flight.duration_s === null ? null : this.el('small', {text: clock(duration)}));
    });
    this.stages.replaceChildren(...this.rows); this.stage = null; this.at(this.share ?? 0);
  }
  // The aircraft is at this share of the flight's time.
  run(share) {this.share = share; if (!this.hand) this.at(share);}
  at(share) {
    const {flight} = this; if (!flight) return;
    const seconds = share * flight.span, x = (share * WIDTH).toFixed(1), height = this.level(seconds), index = Math.max(0, flight.stages.findLastIndex(({start}) => start <= seconds));
    this.mark.setAttribute('x1', x); this.mark.setAttribute('x2', x); this.cut.setAttribute('width', x);
    this.bead.style.left = (share * 100).toFixed(2) + '%'; this.bead.style.top = (this.up(height) / HIGH * 100).toFixed(2) + '%';
    [PROFILE[flight.stages[index].stage], flight.duration_s === null ? '' : clock(seconds), Math.round(height / 10) * 10 + ' m'].forEach((text, i) => updateReadout(this.now[i], text));
    if (index !== this.stage) {this.stage = index; this.rows.forEach((row, i) => row.toggleAttribute('data-now', i === index));}
  }
  destroy() {this.panel.destroy();}
}
