// 비행 조건 (2026-12-26): the aircraft of a planned flight, how it is flown, where from and to, how many are aboard,
// the wind and the time of day, on one page beside what that flight is expected to be: its route, its stages and the
// height, the speed and the battery over its time. The page starts nothing. `request()` is what the map is asked to
// fly (integrated_operations/ui/planning/plan_page.js puts 시뮬레이션 시작 into the bar).
import {buildElement, buildSvg} from '../../../../../platform/web/dom_builder.js';
import {clock, metres, roundCorners, sampleFlight} from '../../../../../platform/web/flight_plan.js';
import {aircraftFor, calmOnly, flies, PLAN_GROUPS} from '../../../integrated_operations/ui/planning/single_flight_aircraft.js';
import {flightChart} from '../../../integrated_operations/ui/planning/flight_chart.js';
const {drawnLinks, linkPath} = await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/route_curves.js' : '/visualization/route_curves.js');

const STYLES = [new URL('./plan_setup.css', import.meta.url).href,
  new URL('../../../integrated_operations/ui/planning/flight_chart.css', import.meta.url).href];
// What this browser last chose, as a convenience of this browser only.
const DRAFT_KEY = 'aerodt.single.plan.v1';
const FORECAST_DELAY_MS = 220;
// The stages of a flight in a few words each, as the bar of the flight itself names them.
export const STAGE_NAMES = {gate_out: ['출발 지상이동', 'Taxi out'], takeoff: ['수직 이륙', 'Takeoff'],
  climb: ['상승 전환', 'Climb'], cruise: ['순항', 'Cruise'], descent: ['강하 전환', 'Descent'],
  landing: ['수직 착륙', 'Landing'], gate_in: ['도착 지상이동', 'Taxi in']};
export const CONTROL_MODES = [
  {id: 'autopilot', name: '자동 비행', name_en: 'Automatic'},
  {id: 'manual', name: '수동 비행', name_en: 'Manual'},
];
export const WIND_SPEEDS = [0, 3, 6, 9, 12];
// Where the wind comes from.
export const WIND_FROM = [[0, '북풍', 'North'], [45, '북동풍', 'Northeast'], [90, '동풍', 'East'], [135, '남동풍', 'Southeast'],
  [180, '남풍', 'South'], [225, '남서풍', 'Southwest'], [270, '서풍', 'West'], [315, '북서풍', 'Northwest']];

// The arrivals a departure is joined to, as the server worked out.
export const arrivalsOf = (options, from) => {
  const names = new Map((options?.vertiports ?? []).map(port => [port.id, port.name ?? port.id]));
  return (options?.reachable?.[from] ?? []).map(id => ({id, name: names.get(id) ?? id}));
};
export const departuresOf = options => (options?.vertiports ?? []).filter(port => arrivalsOf(options, port.id).length)
  .map(port => ({id: port.id, name: port.name ?? port.id}));

// The weather a flight is flown in: standard air with the chosen wind, or none at all. A calm flight carries no
// weather, so it is the very plan it was before the wind could be chosen here.
export function windRecord(speed, from) {
  if (!(speed > 0)) return undefined;
  const toward = Number(from) * Math.PI / 180, round = value => Number((-value * speed).toFixed(6)) + 0;
  return {version: 1, temperature_c: 15, pressure_hpa: 1013.25, wind_east_mps: round(Math.sin(toward)),
    wind_north_mps: round(Math.cos(toward)), rain_mm_h: 0, snow_water_mm_h: 0};
}

// The request the planned flight is asked with, or the reason it cannot be asked yet. It always says its own
// weather, also when that is none: what is set in the map's weather window belongs to the map.
export function planRequest(aircraft, draft, options) {
  if (!aircraft?.plan) return {problem: '계획 비행 기체 선택 필요'};
  const from = draft.from, to = draft.to;
  if (!from || !arrivalsOf(options, from).some(port => port.id === to)) return {problem: '출발지와 도착지 선택 필요'};
  const seats = Number.isFinite(aircraft.capacity) ? aircraft.capacity : 4;
  const passengers = Number(draft.passengers);
  if (!Number.isInteger(passengers) || passengers < 0 || passengers > seats) return {problem: `탑승객 0명부터 ${seats}명`, field: 'passengers'};
  return {request: {visual_asset_id: aircraft.plan, from_vertiport: from, to_vertiport: to, passengers,
    flight_weather: calmOnly(aircraft, draft.control_mode) ? undefined : windRecord(draft.wind_mps, draft.wind_from),
    ...(draft.control_mode === 'manual' && !aircraft.owned ? {control_mode: 'manual'} : {})}};
}

// What the three graphs draw, read from the plan's own stages: the height over the ground, the speed of each stage
// and the battery at its two ends.
export function planSeries(plan) {
  const height = [], speed = [], battery = [];
  const decks = {[plan?.departure?.datum]: plan?.departure?.deck_height_m, [plan?.arrival?.datum]: plan?.arrival?.deck_height_m};
  let end = 0;
  for (const leg of plan?.legs ?? []) {
    if (leg.stage === 'charge' || !(leg.duration_s > 0)) continue;
    const start = end;
    end += leg.duration_s;
    const path = leg.path ?? [], marks = [0];
    for (let i = 1; i < path.length; i++) {
      const cos = Math.cos((path[i][1] + path[i - 1][1]) / 2 * Math.PI / 180);
      marks.push(marks[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * cos, path[i][1] - path[i - 1][1]));
    }
    const total = marks.at(-1), points = leg.kind === 'ground' ? [path[0], path.at(-1)] : path;
    points.forEach((point, i) => {
      if (!point) return;
      const share = leg.kind === 'ground' || !(total > 0) ? i / Math.max(1, points.length - 1) : marks[i] / total;
      height.push([start + share * leg.duration_s, Number(point[2]) + (Number(decks[point[3]]) || 0)]);
    });
    speed.push([start, leg.speed_mps], [end, leg.speed_mps]);
    battery.push([start, leg.battery_start_pct], [end, leg.battery_end_pct]);
  }
  return {height, speed, battery, duration: end};
}

// Whether the straight piece from `a` to `b` runs through a box [left, top, right, bottom].
function meets([ax, ay], [bx, by], [left, top, right, bottom]) {
  let from = 0, to = 1;
  for (const [start, step, low, high] of [[ax, bx - ax, left, right], [ay, by - ay, top, bottom]]) {
    if (Math.abs(step) < 1e-9) {if (start < low || start > high) return false; continue;}
    const [enter, leave] = [(low - start) / step, (high - start) / step].sort((x, y) => x - y);
    from = Math.max(from, enter); to = Math.min(to, leave);
    if (from > to) return false;
  }
  return true;
}

// The route as a drawing, north up: the network of routes, the vertiports near it with their names, the plan's own
// path and its two ends lettered, all of it turning along the curves that are flown. `frame` is its size in pixels. Null
// when there is nothing to draw.
export function routePicture(document, {plan: planned, ports = [], network = null, frame, label = ''}) {
  const plan = roundCorners(planned);
  const width = Math.round(frame?.width ?? 0), height = Math.round(frame?.height ?? 0), points = [];
  if (width < 80 || height < 60) return null;
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const leg of plan?.legs ?? []) for (const [lon, lat] of leg.path ?? []) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon === points.at(-1)?.[0] && lat === points.at(-1)?.[1]) continue;
    west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
    points.push([lon, lat]);
  }
  if (points.length < 2) return null;
  const midX = (west + east) / 2, midY = (south + north) / 2, cos = Math.cos(midY * Math.PI / 180);
  const sides = Math.min(150, width * .2), ends = Math.min(64, height * .25);
  const scale = Math.min((width - 2 * sides) / Math.max(1e-5, (east - west) * cos), (height - 2 * ends) / Math.max(1e-5, north - south),
    // Two neighbours are drawn no larger than a kilometre in 130 px.
    130 * 111.32);
  const place = ([lon, lat]) => [width / 2 + (lon - midX) * cos * scale, height / 2 - (lat - midY) * scale];
  const inside = ([x, y], pad = 0) => x >= -pad && x <= width + pad && y >= -pad && y <= height + pad;
  const svg = (tag, props, ...children) => buildSvg(document, tag, props, ...children);
  const one = value => value.toFixed(1), line = list => list.map(([x, y]) => one(x) + ',' + one(y)).join(' ');
  const at = new Map(), METRES = 111320;
  for (const node of [...network?.nodes ?? [], ...network?.fatos ?? []]) at.set(node.id, [(node.longitude - midX) * cos * METRES, (node.latitude - midY) * METRES]);
  const put = ([x, y]) => [width / 2 + x / METRES * scale, height / 2 - y / METRES * scale];
  const near = (network?.links ?? []).filter(link => [link.from, link.to].some(id => at.has(id) && inside(put(at.get(id)), 60)));
  const lanes = [...drawnLinks(near, id => at.get(id)).values()].map(shape => linkPath(shape, put, scale / METRES, 1)).join('');
  const route = points.map(place), first = route[0], last = route.at(-1);
  // A name stands below its port, or above or beside it where the route or another name lies there; without a free
  // side it is left out.
  const taken = [], free = box => !taken.some(other => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1]);
  const badge = ([x, y], letter, name, tone, left) => {
    const wide = 12 + String(name ?? '').length * 13;
    taken.push(left ? [x - 24 - wide, y - 16, x + 16, y + 16] : [x - 16, y - 16, x + 24 + wide, y + 16]);
    return svg('g', {class: 'pf-end', 'data-tone': tone}, svg('circle', {cx: one(x), cy: one(y), r: 13}),
      svg('text', {class: 'pf-end__letter', x: one(x), y: one(y + 5), 'text-anchor': 'middle', text: letter}),
      svg('text', {class: 'pf-end__name', x: one(x + (left ? -20 : 20)), y: one(y + 5), 'text-anchor': left ? 'end' : 'start', text: name ?? ''}));
  };
  const leftFirst = first[0] <= last[0], badges = [badge(first, 'A', plan.departure?.name, 'from', leftFirst), badge(last, 'B', plan.arrival?.name, 'to', !leftFirst)];
  const dots = [];
  for (const port of ports) {
    if (port.id === plan.departure?.vertiport || port.id === plan.arrival?.vertiport || !Number.isFinite(port.longitude)) continue;
    const [x, y] = place([port.longitude, port.latitude]);
    const wide = [...String(port.name)].reduce((sum, letter) => sum + (letter > '\u1100' ? 11.5 : 6.6), 0);
    if (!inside([x, y], -14)) continue;
    const side = [[x - wide / 2, y + 7, 'middle', x, y + 17], [x - wide / 2, y - 20, 'middle', x, y - 9],
      [x + 8, y - 7, 'start', x + 9, y + 4], [x - 8 - wide, y - 7, 'end', x - 9, y + 4]]
      .map(([left, top, anchor, tx, ty]) => ({box: [left - 2, top, left + wide + 2, top + 14], anchor, tx, ty}))
      .find(({box}) => free(box) && !route.some((point, i) => i && meets(route[i - 1], point, box)));
    if (side) taken.push(side.box);
    dots.push(svg('g', {class: 'pf-port'}, svg('circle', {cx: one(x), cy: one(y), r: 4}),
      side ? svg('text', {x: one(side.tx), y: one(side.ty), 'text-anchor': side.anchor, text: port.name}) : null));
  }
  const kilometres = [1, 2, 5, 10, 20, 50].find(km => km / 111.32 * scale >= 46) ?? 50, bar = kilometres / 111.32 * scale;
  const marker = svg('circle', {class: 'pf-marker', r: 6});
  marker.style.display = 'none';
  const root = svg('svg', {class: 'pf-map__picture', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label},
    lanes ? svg('path', {class: 'pf-lanes', d: lanes}) : null, ...dots,
    svg('polyline', {class: 'pf-route pf-route--edge', points: line(route), fill: 'none'}),
    svg('polyline', {class: 'pf-route', points: line(route), fill: 'none'}), ...badges, marker,
    svg('path', {class: 'pf-north', d: `M${width - 22} 14l6 15-6-4-6 4Z`}),
    svg('path', {class: 'pf-scale', d: `M16 ${height - 20}v5h${one(bar)}v-5`, fill: 'none'}),
    svg('text', {class: 'pf-scale__text', x: one(22 + bar), y: height - 13, text: kilometres + ' km'}));
  return {root, show(seconds) {
    const position = seconds == null ? null : sampleFlight(plan, seconds)?.position;
    marker.style.display = position ? '' : 'none';
    if (!position) return;
    const [x, y] = place([position.longitude, position.latitude]);
    marker.setAttribute('cx', one(x)); marker.setAttribute('cy', one(y));
  }};
}

export class PlanSetup {
  // `service`: {aircraft(signal), options(), preview(request), network?(), scene?}. `scene` is the time of day of the
  // map: {options: [{id, name}], value(), set(id)}. `choice`: the aircraft chosen before the page ({key} or {plan}).
  constructor({kit, window, service, choice = null, onChange = () => {}}) {
    Object.assign(this, {kit, window, service, onChange});
    this.document = kit.document;
    this.list = []; this.options = null; this.network = null; this.sequence = 0; this.timer = null; this.charts = [];
    this.draft = {control_mode: 'autopilot', from: null, to: null, passengers: null, wind_mps: 0, wind_from: 270, key: null, ...this.saved()};
    if (!CONTROL_MODES.some(mode => mode.id === this.draft.control_mode)) this.draft.control_mode = 'autopilot';
    if (!WIND_SPEEDS.includes(this.draft.wind_mps)) this.draft.wind_mps = 0;
    if (!WIND_FROM.some(([from]) => from === this.draft.wind_from)) this.draft.wind_from = 270;
    this.choose(choice);
  }
  el(tag, props, ...children) {return buildElement(this.document, tag, props, ...children);}
  word(ko, en) {return this.english ? en : ko;}

  saved() {
    try {
      const raw = JSON.parse(this.window.localStorage?.getItem(DRAFT_KEY) ?? 'null');
      if (!raw || typeof raw !== 'object') return {};
      return {key: typeof raw.key === 'string' ? raw.key : null, control_mode: raw.control_mode, from: raw.from, to: raw.to, passengers: raw.passengers,
        ...(Number.isFinite(raw.wind_mps) ? {wind_mps: raw.wind_mps} : {}), ...(Number.isFinite(raw.wind_from) ? {wind_from: raw.wind_from} : {})};
    } catch {return {};}
  }
  keep() {
    const {key, control_mode, from, to, passengers, wind_mps, wind_from} = this.draft;
    try {this.window.localStorage?.setItem(DRAFT_KEY, JSON.stringify({key, control_mode, from, to, passengers, wind_mps, wind_from}));} catch { /* not kept */ }
  }
  // The aircraft chosen before the page was opened: by the key of this page's list or by the planned flight's name.
  choose(choice) {
    const key = choice?.key ?? choice?.plan;
    if (!key) return;
    const row = this.list.find(row => row.key === key || row.plan === key);
    this.draft.key = row?.key ?? key;
    // Made after this list was read: load() brings the one that has it, and nothing is flown from the old one meanwhile.
    if (!row) {this.list = []; this.options = null;}
    if (this.root?.isConnected) {if (row) this.paint(); this.onChange();}
  }
  get offered() {return this.list.filter(row => flies(row, 'plan'));}
  get aircraft() {
    const wanted = this.offered.find(row => row.plan === this.draft.key);
    return aircraftFor(this.offered, {key: wanted?.key ?? this.draft.key}, 'plan');
  }
  get ready() {return Boolean(this.options && this.aircraft && departuresOf(this.options).length);}
  get english() {return this.kit.english;}

  render() {
    this.leave();
    this.abort = new this.window.AbortController();
    this.content = this.el('div', {class: 'pf-content'});
    this.root = this.el('section', {class: 'pf', 'aria-label': this.word('비행 조건', 'Flight setup')},
      ...STYLES.map(href => this.el('link', {rel: 'stylesheet', href})), this.content);
    if (this.options && this.list.length) this.paint();
    else this.content.append(this.el('p', {class: 'adt-empty', role: 'status', text: this.word('기체와 항로 불러오는 중', 'Loading aircraft and routes')}));
    void this.load();
    return this.root;
  }
  // The lists are read again each time the page is shown: a route drawn meanwhile is offered at once.
  async load() {
    const {signal} = this.abort, painted = Boolean(this.options && this.list.length);
    try {
      const asked = this.service.options(), [list, options] = await Promise.all([this.service.aircraft(signal, asked), asked]);
      if (signal.aborted) return;
      const same = painted && JSON.stringify([this.list, this.options]) === JSON.stringify([list, options]);
      this.list = Array.isArray(list) ? list : []; this.options = options;
      if (!same) this.paint();
    } catch {
      if (signal.aborted || this.options) return;
      this.content.replaceChildren(this.el('p', {class: 'adt-empty', role: 'alert', text: this.word('기체와 항로 불러오기 실패', 'Aircraft and routes not loaded')}),
        this.kit.button(this.word('다시 시도', 'Try again'), () => this.load(), {icon: 'undo'}));
      return;
    }
    this.onChange();
    if (!this.network && this.service.network) this.service.network().then(network => {
      if (signal.aborted) return;
      this.network = network;
      this.drawRoute();
    }, () => { /* the route is drawn without the other lanes */ });
  }
  leave() {
    this.abort?.abort();
    if (this.timer !== null) this.window.clearTimeout(this.timer);
    this.timer = null; this.sequence += 1;
    this.watch?.disconnect(); this.watch = null;
    for (const chart of this.charts) chart.destroy();
    this.charts = [];
  }

  // --- the page --------------------------------------------------------------------------------------------
  paint() {
    const aircraft = this.aircraft, departures = departuresOf(this.options);
    if (!aircraft || !departures.length) {
      this.content.replaceChildren(this.el('p', {class: 'adt-empty', text: aircraft ? this.word('연결된 항로 없음', 'No connected route')
        : this.word('계획 비행 기체 없음', 'No aircraft for a planned flight')}));
      return;
    }
    const draft = this.draft;
    draft.key = aircraft.key;
    if (!departures.some(port => port.id === draft.from)) draft.from = departures[0].id;
    const arrivals = arrivalsOf(this.options, draft.from);
    if (!arrivals.some(port => port.id === draft.to)) draft.to = arrivals[0]?.id ?? null;
    const seats = this.seats(aircraft);
    const wanted = Number.isInteger(draft.passengers) ? draft.passengers : this.options.defaults?.passengers ?? 2;
    draft.passengers = Math.max(0, Math.min(seats, wanted));
    this.watch?.disconnect();
    for (const chart of this.charts) chart.destroy();
    this.charts = [];
    this.content.replaceChildren(this.aircraftCard(aircraft), this.conditionsCard(aircraft), this.forecastCard());
    this.keep();
    this.forecast(0);
  }
  seats(aircraft) {return Number.isFinite(aircraft?.capacity) ? aircraft.capacity : this.options?.aircraft?.[0]?.passenger_capacity ?? 4;}
  heading(icon, title, ...end) {return this.el('header', {class: 'pf-head'}, this.el('h2', {}, this.kit.icon(icon, 18), this.el('span', {text: title})), ...end);}
  field(label, control, name) {return this.el('label', {class: 'pf-field', 'data-field': name}, this.el('span', {text: label}), control);}
  select(name, label, options, value, change) {
    const node = this.kit.select(options, value, change, {small: false, label});
    node.dataset.planField = name;
    return node;
  }

  selectAircraft(key) {
    if (!this.offered.some(row => row.key === key) || key === this.draft.key) return;
    this.draft.key = key;
    this.paint();
    this.onChange();
    this.content.querySelector('[data-plan-field=aircraft]')?.focus?.({preventScroll: true});
  }
  aircraftCard(aircraft) {
    const pick = this.el('select', {class: 'adt-select', 'aria-label': this.word('비행체', 'Aircraft'), 'data-plan-field': 'aircraft',
      onchange: () => this.selectAircraft(pick.value)});
    for (const [group, ko, en] of PLAN_GROUPS) {
      const rows = this.offered.filter(row => (row.group ?? (row.owned ? 'own' : row.concept ? 'concept' : 'aam')) === group);
      if (rows.length) pick.append(this.el('optgroup', {label: this.word(ko, en)}, ...rows.map(row => this.el('option', {value: row.key, text: row.name}))));
    }
    pick.value = aircraft.key;
    const picture = this.el('div', {class: 'pf-aircraft__picture'});
    if (aircraft.preview) {
      const image = this.el('img', {alt: aircraft.name, decoding: 'async', onerror: () => image.remove()});
      image.src = aircraft.preview;
      picture.append(image);
    }
    this.facts = this.el('dl', {class: 'pf-facts'});
    this.paintFacts(null);
    return this.el('section', {class: 'pf-card pf-aircraft', 'data-model': aircraft.key},
      this.heading('plane', this.word('비행체', 'Aircraft')), pick, picture, this.facts);
  }
  // What the aircraft is, and with its plan also what it flies at.
  paintFacts(plan) {
    const aircraft = this.aircraft, flight = aircraft?.flight ?? {}, craft = plan?.aircraft ?? {}, english = this.english;
    const cruise = (plan?.legs ?? []).find(leg => leg.stage === 'cruise');
    const count = (value, unit, one) => Number.isInteger(value) && value > 0 ? value + (english ? '' : unit) : null;
    const rows = [
      [this.word('탑승 정원', 'Seats'), count(this.seats(aircraft), '명')],
      [this.word('이륙 중량', 'Takeoff mass'), Number.isFinite(flight.mass_kg) ? Math.round(flight.mass_kg).toLocaleString('en-US') + ' kg' : null],
      [this.word('로터', 'Rotors'), count(flight.rotor_count, '개')],
      [this.word('틸트 구동기', 'Tilt actuators'), count(flight.tilt_count, '개')],
      [this.word('배터리 용량', 'Battery capacity'), Number.isFinite(craft.battery_capacity_kwh) ? craft.battery_capacity_kwh + ' kWh' : null],
      [this.word('순항 속도', 'Cruise speed'), Number.isFinite(cruise?.speed_mps) ? cruise.speed_mps.toFixed(1) + ' m/s' : null],
      [this.word('순항 고도', 'Cruise height'), Number.isFinite(cruise?.path?.[0]?.[2]) ? Math.round(cruise.path[0][2]) + ' m' : null],
    ].filter(row => row[1]);
    this.facts.replaceChildren(...rows.map(([name, value]) => this.el('div', {}, this.el('dt', {text: name}), this.el('dd', {text: value}))));
  }

  conditionsCard(aircraft) {
    const draft = this.draft, english = this.english, word = (ko, en) => this.word(ko, en);
    // An own design is flown by its controller only; the other way stays in sight and says why it cannot be pressed.
    const modes = this.kit.seg(CONTROL_MODES.map(mode => ({id: mode.id, name: english ? mode.name_en : mode.name})),
      aircraft.owned ? 'autopilot' : draft.control_mode, id => {draft.control_mode = id; this.paintWind(); this.changed();}, word('조종 방식', 'Control'));
    modes.className += ' pf-modes';
    if (aircraft.owned) {
      const byHand = modes.lastElementChild;
      byHand.disabled = true; byHand.title = word('자동 비행 전용', 'Automatic flight only');
    }
    const fromSelect = this.fromSelect = this.select('from', word('출발지', 'From'), departuresOf(this.options), draft.from, id => {
      draft.from = id;
      const arrivals = arrivalsOf(this.options, id);
      if (!arrivals.some(port => port.id === draft.to)) draft.to = arrivals[0]?.id ?? null;
      this.paintArrivals();
      this.changed();
    });
    this.toSelect = this.select('to', word('도착지', 'To'), [], '', id => {draft.to = id; this.paintSwap(); this.changed();});
    this.swap = this.kit.button('', () => this.reverse(), {icon: 'swap', small: false, title: word('출발지와 도착지 바꾸기', 'Swap from and to')});
    this.swap.className += ' pf-swap';
    const seats = this.seats(aircraft);
    this.passengers = this.select('passengers', word('탑승객', 'Passengers'),
      Array.from({length: seats + 1}, (_, n) => ({id: n, name: english ? String(n) : n + '명'})), draft.passengers,
      value => {draft.passengers = Number(value); this.changed();});
    const from = this.windFrom = this.select('wind_from', word('풍향', 'Wind from'), WIND_FROM.map(([id, ko, en]) => ({id, name: word(ko, en)})), draft.wind_from,
      value => {draft.wind_from = Number(value); this.changed();});
    const wind = this.wind = this.select('wind_mps', word('풍속', 'Wind speed'), [], '', value => {
      draft.wind_mps = Number(value); from.hidden = !draft.wind_mps; this.changed();});
    this.paintWind();
    const scene = this.service.scene;
    const time = scene?.options?.length ? this.select('time', word('시각', 'Time of day'), scene.options, scene.value(), id => scene.set(id)) : null;
    const card = this.el('section', {class: 'pf-card pf-conditions'}, this.heading('sliders', word('비행 조건', 'Flight conditions')),
      this.el('div', {class: 'pf-fields'},
        this.el('div', {class: 'pf-field', 'data-field': 'mode'}, this.el('span', {text: word('조종 방식', 'Control')}), modes),
        this.el('div', {class: 'pf-way', 'data-field': 'route'}, this.field(word('출발지', 'From'), fromSelect, 'from'), this.swap,
          this.field(word('도착지', 'To'), this.toSelect, 'to')),
        this.field(word('탑승객', 'Passengers'), this.passengers, 'passengers'),
        this.el('div', {class: 'pf-field', 'data-field': 'wind'}, this.el('span', {text: word('바람', 'Wind')}), this.el('div', {class: 'pf-pair'}, wind, from)),
        time ? this.field(word('시각', 'Time of day'), time, 'time') : null));
    this.paintArrivals();
    return card;
  }
  // An aircraft whose planned flight is flown in still air says so in the field itself.
  paintWind() {
    const calm = calmOnly(this.aircraft, this.draft.control_mode), speeds = calm ? [0] : WIND_SPEEDS;
    this.wind.replaceChildren(...speeds.map(speed => this.el('option', {value: speed,
      text: speed ? speed + ' m/s' : calm ? this.word('무풍 전용', 'Still air only') : this.word('무풍', 'Calm')})));
    this.wind.value = String(calm ? 0 : this.draft.wind_mps);
    this.wind.disabled = calm;
    this.windFrom.hidden = calm || !this.draft.wind_mps;
  }
  paintArrivals() {
    this.toSelect.replaceChildren(...arrivalsOf(this.options, this.draft.from).map(port => this.el('option', {value: port.id, text: port.name})));
    this.toSelect.value = this.draft.to ?? '';
    this.paintSwap();
  }
  canReverse() {
    const {from, to} = this.draft;
    return Boolean(from && to && from !== to && arrivalsOf(this.options, to).some(port => port.id === from));
  }
  paintSwap() {
    const possible = this.canReverse();
    this.swap.disabled = !possible;
    this.swap.title = possible ? this.word('출발지와 도착지 바꾸기', 'Swap from and to') : this.word('반대 방향 항로 없음', 'No route back');
    this.swap.setAttribute('aria-label', this.swap.title);
  }
  reverse() {
    if (!this.canReverse()) return;
    const {from, to} = this.draft;
    this.draft.from = to; this.draft.to = from;
    this.fromSelect.value = to;
    this.paintArrivals();
    this.changed();
  }
  changed() {
    this.keep();
    this.forecast();
    this.onChange();
  }

  // --- what the flight is expected to be -------------------------------------------------------------------
  forecastCard() {
    const word = (ko, en) => this.word(ko, en);
    this.forecastState = this.el('span', {class: 'pf-state', role: 'status'});
    this.map = this.el('div', {class: 'pf-map'});
    this.measures = this.el('dl', {class: 'pf-measures'});
    this.stages = this.el('ol', {class: 'pf-stages', 'aria-label': word('비행 단계별 예상 시간', 'Expected time of each stage')});
    const onCursor = seconds => {for (const chart of this.charts) chart.setCursor(seconds); this.picture?.show(seconds);};
    const make = (label, unit, digits, zero) => flightChart({document: this.document, label, unit, digits, zero, small: true, onCursor});
    this.charts = [make(word('고도', 'Height'), 'm', 0, true), make(word('속도', 'Speed'), 'm/s', 1, true), make(word('배터리', 'Battery'), '%', 1, false)];
    const card = this.el('section', {class: 'pf-card pf-forecast'}, this.heading('route', word('예상 비행', 'Expected flight'), this.forecastState),
      this.map, this.measures, this.stages, this.el('div', {class: 'pf-graphs'}, ...this.charts.map(chart => chart.root)));
    this.plan = null; this.picture = null;
    if (this.window.ResizeObserver) {
      this.watch = new this.window.ResizeObserver(() => this.drawRoute());
      this.watch.observe(this.map);
    }
    this.paintForecast(null);
    return card;
  }
  // The plan is worked out again a moment after the last change; only the newest answer is drawn.
  forecast(delay = FORECAST_DELAY_MS) {
    if (this.timer !== null) this.window.clearTimeout(this.timer);
    const sequence = ++this.sequence;
    const {request, problem} = planRequest(this.aircraft, this.draft, this.options);
    if (!request) {this.timer = null; this.paintForecast(null, problem); return;}
    if (!this.service.preview) return;
    this.forecastState.textContent = this.word('계산 중', 'Calculating');
    this.forecastState.dataset.error = 'false';
    this.timer = this.window.setTimeout(async () => {
      this.timer = null;
      let plan = null;
      try {plan = (await this.service.preview(request))?.plan ?? null;} catch { /* said below */ }
      if (sequence !== this.sequence || this.abort.signal.aborted) return;
      this.paintForecast(plan, plan ? '' : this.word('비행 계획 계산 불가', 'Flight plan not available'));
    }, delay);
  }
  drawRoute() {
    const map = this.map;
    if (!map?.isConnected && this.plan) return;
    this.picture = this.plan ? routePicture(this.document, {plan: this.plan, ports: this.options?.vertiports, network: this.network,
      frame: {width: map.clientWidth, height: map.clientHeight},
      label: this.english ? `Planned route, north up, ${this.plan.departure?.name ?? ''} to ${this.plan.arrival?.name ?? ''}`
        : `계획 항로, 위쪽이 북쪽, ${this.plan.departure?.name ?? ''} 출발, ${this.plan.arrival?.name ?? ''} 도착`}) : null;
    map.replaceChildren(...(this.picture ? [this.picture.root] : []));
  }
  paintForecast(plan, problem = '') {
    const word = (ko, en) => this.word(ko, en), totals = plan?.totals ?? {};
    this.plan = plan;
    this.forecastState.textContent = problem;
    this.forecastState.dataset.error = String(Boolean(problem));
    this.drawRoute();
    this.paintFacts(plan);
    // One time for every aircraft: that of the stages on the page. The recharge after the landing is not part of it.
    const measure = (label, value, render) => this.el('div', {}, this.el('dt', {text: label}), this.el('dd', {text: Number.isFinite(value) ? render(value) : ''}));
    this.measures.replaceChildren(
      measure(word('예상 총시간', 'Expected time'), totals.flight_duration_s ?? totals.duration_s, clock),
      measure(word('비행 거리', 'Distance flown'), totals.air_distance_m, metres),
      measure(word('예상 소비 전력량', 'Expected energy'), totals.energy_kwh, value => value.toFixed(1) + ' kWh'),
      measure(word('착륙 시 배터리', 'Battery at landing'), totals.battery_landing_pct, value => value.toFixed(1) + ' %'));
    const legs = (plan?.legs ?? []).filter(leg => leg.stage !== 'charge' && leg.duration_s > 0);
    this.stages.hidden = !legs.length;
    this.stages.replaceChildren(...legs.map(leg => {
      const name = STAGE_NAMES[leg.stage]?.[this.english ? 1 : 0] ?? leg.stage_label ?? leg.stage;
      const item = this.el('li', {'data-stage': leg.stage, title: name + ' ' + clock(leg.duration_s)}, this.el('span', {text: name}), this.el('b', {text: clock(leg.duration_s)}));
      item.style.flexGrow = String(Math.max(1, Math.round(leg.duration_s)));
      return item;
    }));
    const series = planSeries(plan), [height, speed, battery] = this.charts;
    height?.draw([{tone: 'height', points: series.height}], series.duration);
    speed?.draw([{tone: 'speed', points: series.speed}], series.duration);
    battery?.draw([{tone: 'battery', points: series.battery}], series.duration);
  }

  // What the map is asked to fly, or null with the field that needs correcting in hand.
  request() {
    const {request, problem, field} = planRequest(this.aircraft, this.draft, this.options);
    if (request) return request;
    this.problem = problem;
    if (field === 'passengers') this.passengers?.focus?.();
    return null;
  }
}
