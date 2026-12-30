// Step 2 of 다중 운용: the timetable that was made. It takes the whole stage (by aircraft, as a list of flights, by the
// passengers of each connection), and the panel says what it is worth and what did not fit into it.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {CONCEPT_AIRCRAFT} from '../../../../../platform/web/domains/concept_aircraft.js';
import {button, empty, line, picker, searchField, segmented} from '../../../../../platform/web/design_system/parts.js';
import {ScheduleGantt} from './schedule_gantt.js';
import {hourBars} from '../analysis/result_charts.js';

// The names of the catalog in the words of the pages.
const NAMES = {AirTaxi: '에어택시', 'KP2A-SKID': 'KP-2A 스키드'};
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

export class DayTimetable {
  // host: the stage. body: the body of the panel. onEdit: back to the settings.
  constructor({document = globalThis.document, plan, host, body, onEdit = () => {}}) {
    Object.assign(this, {document, plan, host, body, onEdit});
    this.view = 'gantt'; this.filter = {port: '', hour: '', direction: '', query: ''};
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  portName(id) {return this.names.get(id) || id;}
  model(flight) {return this.models.get(flight.aircraft_asset_id)?.name ?? '';}
  mount() {
    const {document} = this, e = this.el.bind(this);
    if (this.root) return;
    this.choice = segmented(document, {items: [{id: 'gantt', label: '기체별'}, {id: 'flights', label: '비행편'}, {id: 'passengers', label: '승객 배정'}], value: this.view, label: '시간표 보기',
      onChange: id => {this.view = id; this.draw();}});
    this.choice.root.classList.add('adt-seg--float');
    this.search = searchField(document, {label: '비행편, 기체', onInput: text => {this.filter.query = text.trim().toLowerCase(); this.draw();}});
    this.port = picker(document, {label: '버티포트', onChange: value => {this.filter.port = value; this.draw();}});
    this.direction = picker(document, {label: '운항', options: [{value: '', label: '출발과 도착'}, {value: 'departure', label: '출발'}, {value: 'arrival', label: '도착'}], onChange: value => {this.filter.direction = value; this.draw();}});
    this.clear = button(document, {label: '전체 보기', size: 's', press: () => this.reset()});
    this.sheet = e('div', {class: 'day-sheet__body'});
    this.root = e('section', {class: 'day-sheet', 'aria-label': '시간표'}, this.choice.root, e('div', {class: 'day-sheet__tools'}, this.search.root, this.port.input, this.direction.input, this.clear), this.sheet);
    this.host.append(this.root);
    this.drawnFor = null; this.update();
  }
  unmount() {this.gantt?.destroy(); this.gantt = null; this.root?.remove(); this.root = null; this.drawnFor = null;}
  reset() {
    this.filter = {port: '', hour: '', direction: '', query: ''};
    this.search.set(''); this.port.set(''); this.direction.set(''); this.draw(); this.gantt?.fit();
  }
  update() {
    if (!this.root) return;
    const review = this.plan.review;
    if (this.drawnFor === review && review) return;
    this.drawnFor = review;
    if (!review) {
      this.sheet.replaceChildren(empty(this.document, this.plan.making ? '시간표 생성 중' : '시간표 없음'));
      this.root.dataset.empty = ''; this.body.replaceChildren(); return;
    }
    if (!review.flights.length) {
      this.gantt?.destroy(); this.gantt = null; this.root.dataset.empty = ''; this.body.replaceChildren();
      this.sheet.replaceChildren(empty(this.document, '운항 시간 안에 편성된 비행편 없음', {label: '운항 설정 변경', press: () => this.onEdit()})); return;
    }
    delete this.root.dataset.empty;
    this.models = new Map((review.summary?.by_aircraft_model ?? []).map(item => [item.asset_id, {...item, name: CONCEPT_AIRCRAFT[item.asset_id]?.[0] ?? modelName(item.name)}]));
    this.names = new Map([...this.plan.records.map(record => [record.id, record.name]), ...Object.entries(review.vertiports ?? {})]);
    const used = new Set();
    for (const flight of review.flights) {
      for (const [id, name] of [[flight.origin_vertiport_id, flight.origin_vertiport_name], [flight.destination_vertiport_id, flight.destination_vertiport_name]]) {used.add(id); if (name) this.names.set(id, name);}
    }
    this.port.fill([{value: '', label: '모든 버티포트'}, ...[...used].filter(Boolean).map(id => ({value: id, label: this.portName(id)})).sort((a, b) => a.label.localeCompare(b.label, 'ko'))], '');
    this.gantt?.destroy(); this.gantt = null;
    this.filter = {port: '', hour: '', direction: '', query: ''}; this.search.set(''); this.direction.set('');
    this.draw(); this.drawPanel(review);
  }
  matches(flight) {
    const {query} = this.filter;
    return !query || [flight.flight_plan_id, flight.aircraft_id, this.model(flight), this.portName(flight.origin_vertiport_id), this.portName(flight.destination_vertiport_id)].some(text => String(text ?? '').toLowerCase().includes(query));
  }
  draw() {
    const review = this.plan.review;
    if (!this.root || !review) return;
    const filtered = Object.values(this.filter).some(value => value !== '');
    this.clear.style.visibility = filtered ? '' : 'hidden';
    this.search.root.style.visibility = this.view === 'passengers' ? 'hidden' : '';
    this.root.dataset.view = this.view;
    this.paintHours?.();
    if (this.view === 'gantt') this.drawGantt(review); else if (this.view === 'flights') this.drawFlights(review); else this.drawPassengers(review);
  }
  drawGantt(review) {
    if (!this.gantt) {
      this.gantt = new ScheduleGantt({document: this.document, portName: id => this.portName(id), modelLabel: flight => this.model(flight), onSelect: flight => this.pick(flight)});
      this.gantt.build();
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
    this.picked.replaceChildren(this.el('h3', {text: flight.flight_plan_id}, button(document, {label: '선택 해제', icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: () => {this.gantt?.select(null); this.pick(null);}})),
      this.el('p', {class: 'day-way', text: `${this.portName(flight.origin_vertiport_id)} → ${this.portName(flight.destination_vertiport_id)}`}),
      line(document, '기체', this.el('b', {text: [flight.aircraft_id, this.model(flight)].filter(Boolean).join(', ')})), line(document, '출발', this.el('b', {text: clock(flight.off_block_s)})),
      line(document, '도착', this.el('b', {text: clock(flight.in_block_s ?? flight.touchdown_s)})), line(document, '승객', this.el('b', {text: `${count(flight.passenger_count ?? 0)}명 / ${count(flight.seat_capacity ?? 0)}석`})));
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
    this.sheet.replaceChildren(this.table([{label: '비행편'}, {label: '출발'}, {label: '도착'}, {label: '이륙 준비', num: true}, {label: '도착 완료', num: true}, {label: '기체'}, {label: '승객', num: true}, {label: '좌석', num: true}], rows,
      flight => [flight.flight_plan_id, this.portName(flight.origin_vertiport_id), this.portName(flight.destination_vertiport_id), clock(flight.off_block_s), clock(flight.in_block_s ?? flight.touchdown_s),
        [flight.aircraft_id, this.model(flight)].filter(Boolean).join(', '), count(flight.passenger_count ?? 0), count(flight.seat_capacity ?? 0)],
      flight => {this.view = 'gantt'; this.choice.set('gantt'); this.draw(); this.gantt.reveal(flight);}));
  }
  drawPassengers(review) {
    const rows = passengerPairs(review.demand, this.filter);
    if (!rows.length) {this.sheet.replaceChildren(empty(this.document, '해당 승객 없음', {label: '전체 보기', press: () => this.reset()})); return;}
    this.sheet.replaceChildren(this.table([{label: '출발'}, {label: '도착'}, {label: '수요', num: true}, {label: '탑승', num: true}, {label: '미배정', num: true}, {label: '배정률'}, {label: '미배정 까닭'}], rows,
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
    const battery = flights.map(flight => Number(flight.estimated_arrival_soc_pct ?? NaN)).filter(Number.isFinite), waits = flights.map(flight => Number(flight.departure_resource_wait_sec ?? NaN)).filter(Number.isFinite);
    const hours = scheduleMovements(flights).hours, bars = hourBars(document, {rows: hours.map(item => ({hour: item.hour, value: item.departure, title: `${item.hour % 24}시, 출발 ${count(item.departure)}편, 도착 ${count(item.arrival)}편`})), onPick: hour => {
      this.filter.hour = String(this.filter.hour) === String(hour) ? '' : String(hour); this.draw();
    }, label: '시간대별 출발'});
    this.paintHours = () => bars.set(this.filter.hour);
    const cabins = [...this.models.values()].filter(item => item.used_aircraft || item.flights);
    const limited = Object.entries(s.range_limited_aircraft ?? {}), blocked = review.blocked_routes ?? [], reasons = new Map();
    for (const item of passengerPairs(review.demand)) if (item.left > 0) for (const reason of item.reasons) reasons.set(reason, (reasons.get(reason) ?? 0) + item.left);
    const left = s.unserved_passengers;
    this.picked = e('section', {class: 'day-picked', hidden: ''}); this.picked.hidden = true;
    this.body.replaceChildren(...[this.picked,
      e('section', {class: 'day-figures'}, this.figure('편수', count(s.flights ?? flights.length), '편'), this.figure('기체', count(used), '대'), this.figure('승객', count(s.carried_passengers), '명')),
      e('section', {}, e('h3', {text: '시간대별 출발'}), bars.root),
      e('section', {class: 'day-rows'}, e('h3', {text: '가동'}), Number.isFinite(s.seat_load_pct) ? line(document, '좌석 탑승률', e('b', {text: `${s.seat_load_pct.toFixed(1)} %`})) : null, standing > 0 ? row('운항 없는 기체', standing, '대') : null,
        waits.length ? line(document, '평균 출발 대기', e('b', {text: `${count(Math.round(waits.reduce((a, b) => a + b, 0) / waits.length))}초`})) : null,
        battery.length ? line(document, '최소 배터리', e('b', {text: `${Math.min(...battery).toFixed(1)} %`})) : null,
        line(document, '마지막 도착', e('b', {text: clock(Math.max(...flights.map(flight => flight.in_block_s ?? flight.touchdown_s ?? -1)))}))),
      cabins.length ? e('section', {class: 'day-rows'}, e('h3', {text: '기종'}), ...cabins.map(item => line(document, item.name, e('b', {text: `${count(item.used_aircraft)}대, ${count(item.flights)}편`})))) : null,
      left > 0 || limited.length || blocked.length ? e('section', {class: 'day-rows'}, e('h3', {text: '배정하지 못한 것'}), left > 0 ? row('승객', left, '명') : null,
        ...[...reasons].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([reason, people]) => line(document, reason, e('b', {text: `${count(people)}명`}))),
        ...limited.map(([port, aircraft]) => line(document, `${this.portName(port)} 기체, 항속거리 부족`, e('b', {text: `${count(aircraft)}대`}))),
        blocked.length ? line(document, '항로 없는 구간', e('b', {text: `${count(blocked.length)}구간`})) : null) : null,
      Number.isFinite(s.capacity?.reference_passengers) ? e('section', {class: 'day-rows'}, e('h3', {text: '수요'}), row('예상 최대 승객', s.capacity.reference_passengers, '명'), row('설정 수요', s.capacity.percent, ' %'), row('목표 승객', s.capacity.target_passengers, '명'), Number.isFinite(s.seed) ? line(document, '난수 번호', e('b', {text: String(s.seed)})) : null) : null].filter(Boolean));
  }
  figure(label, value, unit) {return this.el('div', {class: 'day-figure'}, this.el('span', {text: label}), this.el('b', {text: value}, this.el('small', {text: unit})));}
}
