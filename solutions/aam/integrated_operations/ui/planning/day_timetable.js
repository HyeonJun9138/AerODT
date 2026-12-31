// Step 2 of 다중 운용: the timetable that was made. It takes the whole stage (flying over the land, by aircraft, as a list of
// flights, by the passengers of each connection) with the time of the day under it, and the panel says what it is worth and
// what did not fit into it.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {CONCEPT_AIRCRAFT} from '../../../../../platform/web/domains/concept_aircraft.js';
import {button, empty, line, picker, searchField, segmented} from '../../../../../platform/web/design_system/parts.js';
import {DayTime, SEAT_GROUPS, seatGroup} from './day_time.js';
import {ScheduleGantt, flightTip} from './schedule_gantt.js';
import {columns, shares} from '../analysis/result_charts.js';
import {AREAS} from '../../../flight_simulation/ui/mission/maps/areas.js';

const PICTURE = '/visual-assets/aircraft/civilian/';
// The land and what flies over it are asked for when they are first seen; a page that cannot draw them has the tables.
const readScene = async () => {
  const [{DayScene}, {handheld}] = await Promise.all([import('./day_scene.js'), import('/visualization/memory_class.js')]);
  return {DayScene, light: handheld()};
};
const MAP_STYLE = new URL('../../../flight_simulation/ui/mission/mission.css', import.meta.url).href;

// The names of the catalog in the words of the pages.
const NAMES = {AirTaxi: '에어택시', 'KP2A-SKID': 'KP-2A 스키드'};
// So many vertiports and types stand in the panel at first.
const FIRST_ROWS = 6;
export const modelName = name => NAMES[name] ?? String(name ?? '').replace(/ eVTOL$/, '');
const HOUR = 3600, PAGE = 120;
export const count = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('ko-KR') : '–';
export const clock = seconds => {
  if (!Number.isFinite(seconds)) return '미정';
  const minutes = Math.floor(seconds / 60), day = Math.floor(minutes / 1440), at = minutes % 1440;
  return `${day ? `+${day}일 ` : ''}${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
};
const hourOf = seconds => Number.isFinite(seconds) ? Math.floor(seconds / HOUR) : null;
const serviceHour = row => row.service_hour ?? row.hour;

// The flights that leave or reach the chosen vertiport in the chosen hour, in the order of time, and how many of both in
// each hour of the day whatever hour is chosen.
export function scheduleMovements(flights, {port = '', hour = '', direction = ''} = {}) {
  const rows = [], hours = new Map();
  let departures = 0, arrivals = 0;
  for (const flight of flights) {
    const leaves = direction !== 'arrival' && (!port || port === flight.origin_vertiport_id);
    const comes = direction !== 'departure' && (!port || port === flight.destination_vertiport_id), arrivalHour = hourOf(flight.touchdown_s);
    const matches = [];
    for (const [kind, included, at, seconds] of [['departure', leaves, hourOf(flight.off_block_s), flight.off_block_s], ['arrival', comes, arrivalHour, flight.touchdown_s]]) {
      if (!included || at === null) continue;
      if (!hours.has(at)) hours.set(at, {hour: at, departure: 0, arrival: 0});
      hours.get(at)[kind]++;
      if (hour !== '' && Number(hour) !== at) continue;
      matches.push(seconds);
      if (kind === 'departure') departures++; else arrivals++;
    }
    // An arrival that is still open stays on the board of its vertiport.
    if (matches.length || comes && arrivalHour === null && hour === '') rows.push({flight, time: matches.length ? Math.min(...matches) : Infinity});
  }
  rows.sort((a, b) => a.time - b.time || String(a.flight.flight_plan_id).localeCompare(String(b.flight.flight_plan_id)));
  return {rows: rows.map(row => row.flight), departures, arrivals, hours: [...hours.values()].sort((a, b) => a.hour - b.hour)};
}
// The passengers of each connection: asked for, carried, left, and why.
export function passengerPairs(demand, {port = '', hour = '', direction = ''} = {}) {
  const pairs = new Map();
  for (const row of demand ?? []) {
    if (hour !== '' && serviceHour(row) !== Number(hour)) continue;
    if (port && !(direction !== 'arrival' && row.from === port) && !(direction !== 'departure' && row.to === port)) continue;
    const key = row.from + '|' + row.to, pair = pairs.get(key) ?? {from: row.from, to: row.to, asked: 0, carried: 0, reasons: new Set()};
    pair.asked += row.passengers ?? 0; pair.carried += row.carried_passengers ?? 0;
    for (const reason of row.reasons ?? []) pair.reasons.add(reason);
    pairs.set(key, pair);
  }
  return [...pairs.values()].map(pair => ({...pair, left: pair.asked - pair.carried, reasons: [...pair.reasons]})).sort((a, b) => b.left - a.left || b.asked - a.asked);
}

const areaAt = record => Object.keys(AREAS).find(id => {const {west, east, south, north} = AREAS[id]; return record.longitude > west && record.longitude < east && record.latitude > south && record.latitude < north;});

export class DayTimetable {
  // host: the stage. body: the body of the panel. network(): the routes the flights take. onEdit: back to the settings.
  constructor({document = globalThis.document, window = document.defaultView ?? globalThis, plan, host, body, network = async () => null, onEdit = () => {}, scene = readScene}) {
    Object.assign(this, {document, window, plan, host, body, network, onEdit, readScene: scene});
    this.view = 'map'; this.filter = {port: '', hour: '', direction: '', query: ''};
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  portName(id) {return this.names.get(id) || id;}
  model(flight) {return this.models.get(flight.aircraft_asset_id)?.name ?? '';}
  mount() {
    const {document} = this, e = this.el.bind(this);
    if (this.root) return;
    this.choice = segmented(document, {items: [{id: 'map', label: '지도'}, {id: 'gantt', label: '기체별'}, {id: 'flights', label: '비행편'}, {id: 'passengers', label: '승객 배정'}], value: this.view, label: '시간표 보기',
      onChange: id => {this.view = id; this.draw();}});
    this.key = e('span', {class: 'day-key'}, ...SEAT_GROUPS.map(({id, label}) => e('span', {'data-seat': id}, e('i', {}), e('span', {text: label}))));
    this.search = searchField(document, {label: '비행편, 기체', onInput: text => {this.filter.query = text.trim().toLowerCase(); this.draw();}});
    this.port = picker(document, {label: '버티포트', onChange: value => {this.filter.port = value; this.draw();}});
    this.direction = picker(document, {label: '운항', options: [{value: '', label: '출발과 도착'}, {value: 'departure', label: '출발'}, {value: 'arrival', label: '도착'}], onChange: value => {this.filter.direction = value; this.draw();}});
    this.clear = button(document, {label: '전체 보기', size: 's', press: () => this.reset()});
    this.sheet = e('div', {class: 'day-sheet__body'});
    this.time = new DayTime({document, onTime: (time, playing) => {this.gantt?.setMoment(time, playing); this.map?.setMoment(time);}});
    this.root = e('section', {class: 'day-sheet', 'aria-label': '시간표'}, e('link', {rel: 'stylesheet', href: MAP_STYLE}),
      e('div', {class: 'day-sheet__tools'}, this.choice.root, this.key, this.clear, this.search.root, this.port.input, this.direction.input), this.sheet, this.time.root);
    this.host.append(this.root);
    this.drawnFor = null; this.update();
  }
  unmount() {this.closeMap(); this.time?.destroy(); this.time = null; this.gantt?.destroy(); this.gantt = null; this.root?.remove(); this.root = null; this.drawnFor = null;}
  reset() {
    this.filter = {port: '', hour: '', direction: '', query: ''};
    this.search.set(''); this.port.set(''); this.direction.set(''); this.draw(); this.gantt?.fit(); if (this.map) {this.map.moved = false; this.map.fit(true);} this.offer();
  }
  // What a table without flights shows in their place.
  blank(node) {this.closeMap(); this.gantt?.destroy(); this.gantt = null; this.time.set([]); this.root.dataset.empty = ''; this.body.replaceChildren(); this.sheet.replaceChildren(node);}
  update() {
    if (!this.root) return;
    const review = this.plan.review;
    if (this.drawnFor === review && review) return;
    this.drawnFor = review;
    if (!review) {this.blank(empty(this.document, this.plan.making ? '시간표 생성 중' : '시간표 없음')); return;}
    if (!review.flights.length) {this.blank(empty(this.document, '운항 시간 안에 편성된 비행편 없음', {label: '운항 설정 변경', press: () => this.onEdit()})); return;}
    delete this.root.dataset.empty;
    this.models = new Map((review.summary?.by_aircraft_model ?? []).map(item => [item.asset_id, {...item, name: CONCEPT_AIRCRAFT[item.asset_id]?.[0] ?? modelName(item.name)}]));
    this.names = new Map([...this.plan.records.map(record => [record.id, record.name]), ...Object.entries(review.vertiports ?? {})]);
    const used = this.used = new Set();
    for (const flight of review.flights) {
      for (const [id, name] of [[flight.origin_vertiport_id, flight.origin_vertiport_name], [flight.destination_vertiport_id, flight.destination_vertiport_name]]) {used.add(id); if (name) this.names.set(id, name);}
    }
    this.port.fill([{value: '', label: '모든 버티포트'}, ...[...used].filter(Boolean).map(id => ({value: id, label: this.portName(id)})).sort((a, b) => a.label.localeCompare(b.label, 'ko'))], '');
    this.gantt?.destroy(); this.gantt = null; this.closeMap();
    this.filter = {port: '', hour: '', direction: '', query: ''}; this.search.set(''); this.direction.set('');
    this.time.set(review.flights); this.draw(); this.drawPanel(review);
    // The day that was made is seen flying, once through; whoever wants less movement starts it by hand.
    if (!this.window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) this.time.play();
  }
  matches(flight) {
    const {query} = this.filter;
    return !query || [flight.flight_plan_id, flight.aircraft_id, this.model(flight), this.portName(flight.origin_vertiport_id), this.portName(flight.destination_vertiport_id)].some(text => String(text ?? '').toLowerCase().includes(query));
  }
  // 전체 보기 stands there while something is left out or the map was moved.
  offer() {this.clear.style.visibility = Object.values(this.filter).some(value => value !== '') || this.view === 'map' && this.map?.moved ? '' : 'hidden';}
  draw() {
    const review = this.plan.review;
    if (!this.root || !review?.flights?.length) return;
    this.root.dataset.view = this.view; this.offer();
    this.search.root.style.visibility = this.view === 'passengers' ? 'hidden' : '';
    this.paintHours?.(); if (this.view !== 'gantt') this.time.setSpan(null);
    if (this.view !== 'map') this.map?.sleep();
    if (this.view === 'map') void this.drawMap(review); else if (this.view === 'gantt') this.drawGantt(review); else if (this.view === 'flights') this.drawFlights(review); else this.drawPassengers(review);
  }
  // ---- the day over the land ---------------------------------------------------
  shown(review) {
    const {rows} = scheduleMovements(review.flights, this.filter), kept = new Set(rows.filter(flight => this.matches(flight)));
    return kept.size === review.flights.length ? null : kept;
  }
  async drawMap(review) {
    const kept = this.shown(review), keep = kept && (flight => kept.has(flight));
    if (this.map) {if (this.map.root.parentNode !== this.mapHost || this.mapHost.parentNode !== this.sheet) this.sheet.replaceChildren(this.mapHost); this.map.setKept(keep); this.map.setPort(this.filter.port); this.map.setMoment(this.time.now); this.map.wake(); return;}
    if (this.opening) return;
    const mine = this.opening = {}, {document, window} = this, host = this.mapHost = this.el('div', {class: 'day-map'}); this.sheet.replaceChildren(host);
    try {
      const [{DayScene, light}, network] = await Promise.all([this.readScene(), Promise.resolve(this.network()).catch(() => null)]);
      if (this.opening !== mine || !this.root) return;
      const places = this.plan.records.filter(record => this.used.has(record.id)).map(({id, name, longitude, latitude}) => ({id, name, longitude: Number(longitude), latitude: Number(latitude), port: true})), many = new Map();
      for (const flight of review.flights) {const area = areaAt(places.find(({id}) => id === flight.origin_vertiport_id) ?? {}); if (area) many.set(area, (many.get(area) ?? 0) + 1);}
      const area = [...many].sort((a, b) => b[1] - a[1])[0]?.[0]; if (!area) throw new Error('no land under these vertiports');
      const map = this.map = new DayScene({document, window, host, label: '시간표 지도', light, onMoved: () => this.offer(), onLost: () => this.withoutMap(),
        onPick: id => {this.filter.port = this.filter.port === id ? '' : id; this.port.set(this.filter.port); this.draw();}, onFlight: (flight, pressed, at) => {if (pressed) {const same = this.map.chosen === flight; this.map.choose(same ? null : flight); this.pick(same ? null : flight);} else this.tell(flight, at);}});
      map.setInsets({left: 60, right: 60, top: 40, bottom: 40}); map.setArea(area); map.setPlaces(places); if (network) map.setNetwork(network); map.paint({});
      map.setFlights(review.flights, this.time.traffic.most + 4); map.setKept(keep); map.setMoment(this.time.now); map.fit(false);
      map.setPort(this.filter.port); await map.drawn(); if (this.map !== map) return; host.dataset.drawn = ''; if (this.view === 'map') {map.setMoment(this.time.now); map.wake();}
    } catch {if (this.opening === mine) this.withoutMap();} finally {if (this.opening === mine) this.opening = null;}
  }
  // The aircraft under the hand.
  tell(flight, at) {
    this.mapTip ??= this.el('div', {class: 'sg-tip', role: 'tooltip'}); const {mapTip: tip, mapHost: host} = this; tip.hidden = !flight; if (!flight) return;
    if (tip.parentNode !== host) host.append(tip);
    if (this.told !== flight) {this.told = flight; tip.replaceChildren(...flightTip(this.el.bind(this), flight, {portName: id => this.portName(id), modelLabel: one => this.model(one)}));}
    const {clientWidth: width, clientHeight: height} = host, wide = tip.offsetWidth, high = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(width - wide - 4, at[0] + 16)) + 'px'; tip.style.top = (at[1] + 20 + high > height ? Math.max(4, at[1] - high - 14) : at[1] + 20) + 'px';
  }
  closeMap() {this.opening = null; this.told = null; this.mapTip = null; this.map?.destroy(); this.map = null; this.mapHost = null;}
  withoutMap() {
    this.closeMap(); if (!this.root) return;
    this.choice.fill([{id: 'gantt', label: '기체별'}, {id: 'flights', label: '비행편'}, {id: 'passengers', label: '승객 배정'}]); if (this.view === 'map') this.view = 'gantt'; this.choice.set(this.view); this.draw();
  }
  drawGantt(review) {
    if (!this.gantt) {
      this.gantt = new ScheduleGantt({document: this.document, portName: id => this.portName(id), modelLabel: flight => this.model(flight), onSelect: flight => this.pick(flight), onSeek: time => {this.time.pause(); this.time.seek(time);}, onSpan: span => this.view === 'gantt' && this.time?.setSpan(span)});
      this.gantt.build(); this.gantt.setMoment(this.time.now);
    }
    if (this.gantt.root.parentNode !== this.sheet) this.sheet.replaceChildren(this.gantt.root);
    const {port, direction, hour} = this.filter, shown = new Set(scheduleMovements(review.flights, this.filter).rows.filter(flight => this.matches(flight)));
    const asked = this.gantt.asked; this.gantt.asked = hour;
    this.gantt.setData(review.flights, {port, direction, hour, matches: shown.size === review.flights.length ? null : shown});
    if (hour !== '' && asked !== hour) this.gantt.showHour(Number(hour)); else if (hour === '' && asked) this.gantt.fit();
  }
  // The flight that was pressed, over the figures of the panel.
  pick(flight) {
    if (!this.picked) return;
    this.picked.hidden = !flight; if (!flight) return;
    const {document} = this;
    const battery = Number(flight.estimated_arrival_soc_pct ?? NaN), fact = (label, text) => line(document, label, this.el('b', {text}));
    this.picked.replaceChildren(...[this.el('div', {class: 'day-picked__head'}, this.picture(flight.aircraft_asset_id), this.el('div', {}, this.el('b', {text: `${this.portName(flight.origin_vertiport_id)} → ${this.portName(flight.destination_vertiport_id)}`}), this.el('span', {text: flight.flight_plan_id})),
      button(document, {label: '선택 해제', icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: () => {this.gantt?.select(null); this.map?.choose(null); this.pick(null);}})),
      fact('기체', [flight.aircraft_id, this.model(flight)].filter(Boolean).join(', ')), fact('출발 시각', clock(flight.off_block_s)), fact('도착 시각', clock(flight.in_block_s ?? flight.touchdown_s)),
      fact('승객', `${count(flight.passenger_count ?? 0)}명 / ${count(flight.seat_capacity ?? 0)}석`), Number.isFinite(battery) ? fact('착륙 배터리', `${Math.round(battery)} %`) : null].filter(Boolean));
    this.body.scrollTop = 0;
  }
  table(heads, rows, cells, onRow = null) {
    const e = this.el.bind(this), body = e('tbody', {}), more = () => {
      const next = rows.slice(body.children.length, body.children.length + PAGE);
      body.append(...next.map(row => {
        const node = e('tr', {}, ...cells(row).map((cell, index) => cell?.nodeType ? e('td', {'data-num': heads[index].num ? '' : null}, cell) : e('td', {'data-num': heads[index].num ? '' : null, text: String(cell)})));
        if (onRow) {node.tabIndex = 0; node.onclick = () => onRow(row); node.onkeydown = event => {if (event.key === 'Enter') onRow(row);};}
        return node;
      }));
    };
    const scroll = e('div', {class: 'day-table', tabindex: '0'}, e('table', {}, e('thead', {}, e('tr', {}, ...heads.map(head => e('th', {'data-num': head.num ? '' : null, text: head.label})))), body));
    scroll.onscroll = () => {if (scroll.scrollTop + scroll.clientHeight > scroll.scrollHeight - 600 && body.children.length < rows.length) more();};
    more();
    return scroll;
  }
  drawFlights(review) {
    const rows = scheduleMovements(review.flights, this.filter).rows.filter(flight => this.matches(flight));
    if (!rows.length) {this.sheet.replaceChildren(empty(this.document, '해당 비행편 없음', {label: '전체 보기', press: () => this.reset()})); return;}
    this.sheet.replaceChildren(this.table([{label: '비행편'}, {label: '출발'}, {label: '도착'}, {label: '출발 시각', num: true}, {label: '도착 시각', num: true}, {label: '기체'}, {label: '승객', num: true}, {label: '좌석', num: true}], rows,
      flight => [flight.flight_plan_id, this.portName(flight.origin_vertiport_id), this.portName(flight.destination_vertiport_id), clock(flight.off_block_s), clock(flight.in_block_s ?? flight.touchdown_s),
        this.el('span', {}, flight.aircraft_id, this.model(flight) && this.el('span', {'data-wide': '', text: ', ' + this.model(flight)})), count(flight.passenger_count ?? 0), count(flight.seat_capacity ?? 0)],
      flight => {this.view = 'gantt'; this.choice.set('gantt'); this.draw(); this.gantt.reveal(flight);}));
  }
  drawPassengers(review) {
    const rows = passengerPairs(review.demand, this.filter);
    if (!rows.length) {this.sheet.replaceChildren(empty(this.document, '해당 승객 없음', {label: '전체 보기', press: () => this.reset()})); return;}
    this.sheet.replaceChildren(this.table([{label: '출발'}, {label: '도착'}, {label: '목표', num: true}, {label: '배정', num: true}, {label: '미배정', num: true}, {label: '배정률'}, {label: '미배정 사유'}], rows,
      row => {
        const share = row.asked ? Math.round(row.carried / row.asked * 100) : 0, bar = this.el('i', {class: 'day-share', title: `${share} %`}, this.el('b', {})); bar.firstElementChild.style.width = share + '%';
        return [this.portName(row.from), this.portName(row.to), count(row.asked), count(row.carried), count(row.left), bar, row.reasons.join(', ')];
      }));
  }
  // ---- the panel -------------------------------------------------------------
  drawPanel(review) {
    const {document} = this, e = this.el.bind(this), s = review.summary ?? {}, flights = review.flights;
    const row = (label, value, unit = '') => Number.isFinite(value) ? line(document, label, e('b', {text: count(value) + unit})) : null;
    const used = s.used_aircraft ?? new Set(flights.map(flight => flight.aircraft_id)).size, standing = Number.isFinite(s.aircraft) ? s.aircraft - used : NaN;
    const battery = flights.map(flight => Number(flight.estimated_arrival_soc_pct ?? NaN)).filter(Number.isFinite), waits = flights.map(flight => Number(flight.departure_resource_wait_s ?? flight.departure_resource_wait_sec ?? NaN)).filter(Number.isFinite);
    // Every hour of the timetable has its column, also one without a departure.
    const {hours} = scheduleMovements(flights), first = hours[0]?.hour ?? 0, last = hours.at(-1)?.hour ?? 0, byHour = Array.from({length: last - first + 1}, (_, i) => ({hour: first + i, parts: SEAT_GROUPS.map(() => 0), arrival: hours.find(({hour}) => hour === first + i)?.arrival ?? 0}));
    for (const flight of flights) {const at = hourOf(flight.off_block_s); if (at !== null) byHour[at - first].parts[seatGroup(flight.seat_capacity)]++;}
    const sum = parts => parts.reduce((all, value) => all + value, 0);
    const bars = columns(document, {label: '시간대별 출발', tones: SEAT_GROUPS.map(({id}) => id), every: byHour.length > 12 ? 3 : byHour.length > 8 ? 2 : 1,
      rows: byHour.map(({hour, parts, arrival}) => ({id: hour, label: String(hour % 24).padStart(2, '0'), title: `${hour % 24}시, 출발 ${count(sum(parts))}편, 도착 ${count(arrival)}편`, parts})),
      onPick: hour => {this.filter.hour = String(this.filter.hour) === String(hour) ? '' : String(hour); this.draw();}});
    // The vertiports by their movements; a press looks at one of them.
    const moves = new Map(); for (const flight of flights) for (const id of [flight.origin_vertiport_id, flight.destination_vertiport_id]) moves.set(id, (moves.get(id) ?? 0) + 1);
    const busiest = [...moves].sort((a, b) => b[1] - a[1]), ports = this.few(busiest, list => {
      const part = shares(document, {label: '버티포트별 운항', most: busiest[0]?.[1], rows: list.map(([id, value]) => ({id, label: this.portName(id), value, text: `${count(value)}회`})),
        onPick: id => {this.filter.port = this.filter.port === id ? '' : id; this.port.set(this.filter.port); this.draw();}}); this.portBars = part; return part.root;});
    this.paintHours = () => {bars.set(this.filter.hour); this.portBars?.set(this.filter.port);};
    const cabins = [...this.models.values()].filter(item => item.used_aircraft || item.flights).sort((a, b) => (b.flights ?? 0) - (a.flights ?? 0)), most = Math.max(1, ...cabins.map(item => item.flights ?? 0));
    const types = this.few(cabins, list => e('div', {class: 'day-types'}, ...list.map(item => {
      const bar = e('i', {}); bar.style.width = Math.round(100 * (item.flights ?? 0) / most) + '%';
      return e('div', {class: 'day-type', 'data-seat': SEAT_GROUPS[seatGroup(item.seats)].id}, this.picture(item.asset_id), e('span', {text: item.name}), e('b', {text: `${count(item.used_aircraft)}대, ${count(item.flights)}편`}), e('span', {class: 'day-type__track'}, bar));
    })));
    const limited = Object.entries(s.range_limited_aircraft ?? {}), blocked = review.blocked_routes ?? [], reasons = new Map();
    for (const item of passengerPairs(review.demand)) if (item.left > 0) for (const reason of item.reasons) reasons.set(reason, (reasons.get(reason) ?? 0) + item.left);
    const left = s.unserved_passengers, wanted = s.capacity?.target_passengers ?? s.demand_passengers, carried = s.carried_passengers;
    this.picked = e('section', {class: 'day-picked', hidden: ''}); this.picked.hidden = true;
    this.body.replaceChildren(...[this.picked,
      e('section', {class: 'day-figures', 'data-many': ''}, this.figure('비행편', count(s.flights ?? flights.length), '편'), this.figure('기체', count(used), '대'), this.figure('승객', count(carried), '명'),
        Number.isFinite(s.seat_load_pct) ? this.figure('좌석 탑승률', s.seat_load_pct.toFixed(1), '%') : null),
      e('section', {}, e('h3', {text: '시간대별 출발'}), bars.root),
      busiest.length > 1 ? e('section', {}, e('h3', {text: '버티포트별 이착륙'}, e('span', {text: `${count(busiest.length)}곳`})), ports) : null,
      cabins.length ? e('section', {}, e('h3', {text: '기종'}, e('span', {text: `${count(cabins.length)}종`})), types) : null,
      wanted > 0 && Number.isFinite(carried) ? e('section', {class: 'day-rows'}, e('h3', {text: '승객 배정'}, e('span', {text: `${Math.min(100, Math.round(100 * carried / wanted))} %`})), this.meter(carried / wanted), row('목표 승객', wanted, '명'), row('배정 승객', carried, '명'), left > 0 ? row('미배정 승객', left, '명') : null,
        ...[...reasons].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([reason, people]) => line(document, reason, e('b', {text: `${count(people)}명`})))) : null,
      e('section', {class: 'day-rows'}, e('h3', {text: '운항 여유'}), waits.length ? line(document, '평균 출발 대기', e('b', {text: `${count(Math.round(waits.reduce((a, b) => a + b, 0) / waits.length))}초`})) : null,
        battery.length ? line(document, '최소 착륙 배터리', e('b', {text: `${Math.min(...battery).toFixed(1)} %`})) : null, standing > 0 ? row('운항 없는 기체', standing, '대') : null,
        line(document, '마지막 도착', e('b', {text: clock(Math.max(...flights.map(flight => flight.in_block_s ?? flight.touchdown_s ?? -1)))})),
        ...limited.map(([port, aircraft]) => line(document, `${this.portName(port)} 기체, 항속거리 부족`, e('b', {text: `${count(aircraft)}대`}))),
        blocked.length ? line(document, '항로 없는 구간', e('b', {text: `${count(blocked.length)}구간`})) : null)].filter(Boolean));
    this.paintHours();
  }
  picture(id) {const node = this.el('img', {src: `${PICTURE}${id}/practice.webp`, alt: '', decoding: 'async', draggable: 'false'}); node.onerror = () => {node.style.visibility = 'hidden';}; return node;}
  // The first of a long list, all of it with a press.
  few(rows, make) {
    const box = this.el('div', {class: 'day-few'}, make(rows.slice(0, FIRST_ROWS)));
    if (rows.length > FIRST_ROWS + 1) box.append(button(this.document, {label: '모두 보기', size: 's', kind: 'bare', press: () => {box.replaceChildren(make(rows)); this.paintHours?.();}})); else box.replaceChildren(make(rows));
    return box;
  }
  meter(share) {const bar = this.el('b', {}); bar.style.width = Math.round(100 * Math.min(1, share)) + '%'; return this.el('i', {class: 'day-share', 'data-wide': ''}, bar);}
  figure(label, value, unit) {return this.el('div', {class: 'day-figure'}, this.el('span', {text: label}), this.el('b', {text: value}, this.el('small', {text: unit})));}
}
