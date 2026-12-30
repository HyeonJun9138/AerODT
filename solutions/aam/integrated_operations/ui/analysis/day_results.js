// What a day came to, step 4 of 다중 운용 and the page 운항 결과: the same five views over the whole stage. A press on a
// graph leads to the flights behind it; a flight tells its own course in the panel.
import {buildElement, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {button, empty, line, picker, searchField, segmented, sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {columns, shares} from './result_charts.js';
import {MONITORED, MonitoredDay} from './monitored_day.js';
import {CAUSES, DECISIONS, EVENTS, MILESTONES, OUTCOMES, STATES, TONES, clock, decisionText, minutes, number, percent, recordName} from './result_words.js';

const BASE = '/api/simulation/analysis', POLL_MS = 5000;
const VIEWS = [{id: 'overview', label: '개요'}, {id: 'flights', label: '비행편'}, {id: 'delay', label: '대기 원인'}, {id: 'ports', label: '버티포트'}, {id: 'fleet', label: '기체'}];
const blank = () => ({vertiport: '', aircraft: '', status: '', query: '', fato: '', decision_reason: '', hour: -1, hold_hour: -1, delay_bin: -1});
const binName = label => String(label ?? '').replace('·', '와 ').replace('조기와', '조기,').replace('–', '~');
// Minutes waited in every hour of the day. Every flight counts with the time it really waited (hold_s); its intervals run from
// the instruction to wait to its end and say only when that was, as an aircraft that is let go on its way never stops.
export function waitedByHour(rows) {
  const hours = new Map(), put = (hour, seconds) => {if (seconds > 0) hours.set(hour, (hours.get(hour) ?? 0) + seconds / 60);};
  for (const row of rows) {
    const spans = (row.hold_intervals ?? []).filter(([from, to]) => to > from), whole = spans.reduce((sum, [from, to]) => sum + to - from, 0);
    if (!whole) {const at = row.actual_arrival_s ?? row.planned_arrival_s; if (Number.isFinite(at)) put(Math.floor(at / 3600), row.hold_s); continue;}
    for (const [from, to] of spans) for (let hour = Math.floor(from / 3600); hour * 3600 < to; hour++) put(hour, (Math.min(to, (hour + 1) * 3600) - Math.max(from, hour * 3600)) * row.hold_s / whole);
  }
  return hours;
}
const used = filters => Object.entries(filters).filter(([, value]) => value !== '' && value !== -1);

export class DayResults {
  // get(url, options): reads an answer. empty: the one action where there is nothing yet {label, press}. onAircraft(id): on the map.
  // onRecord(): another record, or its first answer.
  constructor({document = globalThis.document, host, get, emptyAction = null, onAircraft = null, onRecord = () => {}}) {
    Object.assign(this, {document, host, emptyAction, onAircraft, onRecord});
    // The day of 실시간 모니터링 is worked out here, every other one by the server.
    this.monitored = new MonitoredDay(get); this.get = url => url.includes('recording=' + MONITORED) ? this.monitored.read(url) : get(url);
    this.view = 'overview'; this.recording = null; this.records = []; this.filters = blank(); this.token = 0; this.report = null; this.recordsRead = false;
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  get isOpen() {return Boolean(this.root);}
  get available() {return Boolean(this.report?.available);}
  url(path = '', extra = {}) {return `${BASE}${path}?${new URLSearchParams({recording: this.recording ?? 'current', ...extra})}`;}
  mount() {
    if (this.root) return;
    const {document} = this;
    this.choice = segmented(document, {items: VIEWS, value: this.view, label: '운항 결과 보기', onChange: id => this.open(id)}); this.choice.root.classList.add('adt-seg--float');
    this.chips = this.el('div', {class: 'day-sheet__tools'}); this.body = this.el('div', {class: 'day-sheet__body res-page'});
    this.root = this.el('section', {class: 'day-sheet', 'aria-label': '운항 결과'}, this.choice.root, this.chips, this.body);
    this.host.append(this.root);
    this.side = sidePanel(document, this.host, {id: 'day-flight-panel', title: '비행편', open: false, onToggle: on => {if (!on) this.selected = null;}});
    this.side.root.setAttribute('data-map-cover', '');
    this.timer = setInterval(() => {if (!document.hidden && !this.settled) void this.read();}, POLL_MS);
    this.paint();
  }
  unmount() {if (!this.root) return; clearInterval(this.timer); this.token++; this.side.destroy(); this.root.remove(); this.root = null; this.selected = null;}
  // A finished record does not change any more.
  get settled() {const meta = this.report?.meta; return Boolean(this.report?.available && !this.error && meta?.recorded && meta.state === 'finished' && meta.scenario_id === this.recording);}
  async readRecords() {
    try {const answer = await this.get(`${BASE}/records`); this.records = answer.records ?? []; this.received = answer.current_source === 'physical';} catch {/* The day in sight remains. */}
    this.recordsRead = true;
    return this.records;
  }
  // current: the day that is running, monitored: that of 실시간 모니터링, physical: one received from outside, or a record.
  choose(id) {
    if (id === this.recording && this.report) {void this.read(); return;}
    this.recording = id; this.other = this.otherId = null; this.token++; this.report = null; this.error = ''; this.filters = blank(); this.view = 'overview'; this.choice?.set('overview'); this.side?.close();
    this.paint(); this.onRecord(); void this.read();
  }
  open(view, filters = null) {
    this.view = view; this.choice.set(view); if (filters) this.filters = {...blank(), ...filters};
    this.body.scrollTop = 0; this.paint();
  }
  // Another record beside this one: its value stands at each number of 개요, with the difference.
  async compare(id) {
    this.other = null; this.otherId = id; this.paint(); this.onRecord();
    if (!id) return;
    try {const report = await this.get(`${BASE}?${new URLSearchParams({recording: id})}`); if (this.otherId !== id) return; this.other = report?.available ? report : null;} catch {this.other = null;}
    if (!this.other) this.otherId = null;
    this.open('overview'); this.onRecord();
  }
  // Records that read alike are told apart by their order, the oldest first.
  label(record) {
    const name = recordName(record), alike = this.records.filter(item => recordName(item) === name);
    return alike.length > 1 ? `${name}, ${alike.length - alike.indexOf(record)}번째` : name;
  }
  get otherName() {if (this.otherId === MONITORED) return '실시간 운항'; const own = this.records.find(record => record.id === this.otherId); return own ? this.label(own) : '';}
  against(value, other, digits = 0) {
    if (!this.other) return null;
    const apart = value - other, name = this.otherId === MONITORED ? '실시간 운항' : '비교';
    return this.el('span', {class: 'res-other', title: this.otherName, text: Number.isFinite(other) ? `${name} ${number(other, digits)}` + (Number.isFinite(apart) ? `, 차이 ${apart > 0 ? '+' : apart < 0 ? '−' : '±'}${number(Math.abs(apart), digits)}` : '') : `${name} 자료 없음`});
  }
  async read() {
    if (this.reading === this.token || this.recording === null) return;
    const token = this.reading = this.token;
    try {
      const report = await this.get(this.url());
      if (token !== this.token) return;
      const first = !this.report, stamp = JSON.stringify(report);
      if (first || stamp !== this.stamp) {await this.readWaits(report); if (token !== this.token) return;}
      this.error = ''; this.report = report;
      if (stamp !== this.stamp || first) {this.stamp = stamp; this.paint(); this.onRecord();}
    } catch (error) {
      if (token !== this.token) return;
      this.error = this.recording === MONITORED || /404/.test(error?.message ?? '') ? '운항 결과 없음' : '운항 결과 수신 실패'; if (!this.report) this.paint();
    } finally {if (this.reading === token) this.reading = null;}
  }
  // A running day asks for them twice a minute at most: the list of the flights that waited can be long.
  async readWaits(report) {
    const own = this.recording !== MONITORED && report?.available, count = report?.totals?.held_sorties ?? 0, kept = this.waits?.token === this.token ? this.waits : null;
    if (!own || !count) {this.waits = {token: this.token, hours: own ? new Map() : null}; return;}
    if (kept?.at && Date.now() - kept.at < 30000 && report.meta?.state === 'running') return;
    const {token} = this, rows = [];
    try {
      for (let page = 1, pages = 1; page <= pages; page++) {const answer = await this.get(this.url('/sorties', {status: 'held', page, page_size: 100})); rows.push(...answer.rows); pages = answer.pages ?? 1;}
      if (token === this.token) this.waits = {token, at: Date.now(), hours: waitedByHour(rows)};
    } catch {if (token === this.token && !kept) this.waits = {token, hours: null};}
  }
  get name() {
    const own = this.records.find(record => record.id === this.recording), meta = this.report?.meta;
    if (own) return this.label(own);
    if (this.recording === MONITORED) return '실시간 운항'; if (this.recording === 'physical') return '수신한 운항';
    return meta?.date ? [meta.date, `${number(this.report.totals?.planned)}편`].join(', ') : '현재 운항';
  }
  // The flights of the table in sight, as far as the page holds them: the day of 실시간 모니터링 whole, any other as far as
  // the table has been read. null where no table of flights stands.
  get listing() {
    const {kept: table} = this;
    if (!this.available || this.view !== 'flights' || !table || table.key !== this.listed) return null;
    const rows = this.recording === MONITORED ? this.monitored.flights(table.own) : table.rows;
    return {rows: rows.map(row => ({...row, state: this.stateWord(row)})), total: table.total, name: this.name, portName: id => this.portName(id)};
  }
  portName(id) {return this.report?.vertiports?.find(port => port.id === id)?.name ?? id ?? '';}
  paint() {
    if (!this.root) return;
    this.paintChips();
    if (!this.available) {
      this.root.dataset.empty = ''; this.choice.root.hidden = true;
      this.body.replaceChildren(this.recording !== null && !this.report && !this.error ? this.el('div', {class: 'day-wait', 'aria-busy': 'true'}) : empty(this.document, this.error || '운항 결과 없음', this.error && !/없음/.test(this.error) ? {label: '다시 읽기', press: () => void this.read()} : this.emptyAction));
      return;
    }
    delete this.root.dataset.empty; this.choice.root.hidden = false;
    const views = this.recording === MONITORED ? 'monitored' : 'all';
    if (this.choice.root.dataset.views !== views) {this.choice.root.dataset.views = views; this.choice.fill(views === 'all' ? VIEWS : VIEWS.filter(item => item.id !== 'delay')); this.choice.set(this.view);}
    const scroll = this.body.scrollTop;
    ({overview: () => this.paintOverview(), delay: () => void this.paintDelay(), ports: () => this.paintPorts(), fleet: () => this.paintFleet(), flights: () => void this.paintFlights()})[this.view]();
    this.body.scrollTop = scroll;
  }
  // title: its words, or [words, the scale of the chart below].
  card(title, ...children) {
    const [words, scale] = [title].flat();
    return this.el('section', {class: 'res-card'}, words ? this.el('h3', {}, words, scale ? this.el('span', {text: scale}) : null) : null, ...children);
  }
  figures(items) {return this.el('div', {class: 'res-figures'}, ...items.filter(item => item && item[1] !== '–').map(([label, value, unit = '', tone = null, other = null]) => this.el('div', {class: 'adt-num', 'data-level': tone}, this.el('span', {class: 'adt-num__label', text: label}), this.el('b', {}, value, unit ? this.el('small', {text: unit}) : null), other)));}
  // heads: [words, a number, left out on a phone]. A column nobody has a value for is not there; `gone`: the columns left out of the first page of a long list.
  table(heads, rows, cells, onRow = null, gone = null) {
    const e = this.el.bind(this), grid = rows.map(cells); gone ??= new Set(heads.keys().filter(index => grid.length && grid.every(row => row[index] === '–')));
    const kept = list => list.filter((_, index) => !gone.has(index)); this.gone = gone;
    return e('div', {class: 'day-table', tabindex: '0'}, e('table', {}, e('thead', {}, e('tr', {}, ...kept(heads.map(([label, right, wide]) => e('th', {'data-num': right ? '' : null, text: label, 'data-wide': wide ? '' : null}))))), e('tbody', {}, ...rows.map((row, at) => {
      const node = e('tr', {}, ...kept(grid[at].map((cell, index) => cell?.nodeType ? e('td', {}, cell) : e('td', {'data-num': heads[index][1] ? '' : null, 'data-wide': heads[index][2] ? '' : null, text: String(cell ?? '')}))));
      if (onRow) {node.tabIndex = 0; node.onclick = () => onRow(row); node.onkeydown = event => {if (event.key === 'Enter') onRow(row);};}
      return node;
    }))));
  }
  // ---- 개요 ---------------------------------------------------------------------
  paintOverview() {
    const {report, document} = this, t = report.totals, o = this.other?.totals ?? {}, mean = from => Number.isFinite(from?.mean_s) ? from.mean_s / 60 : NaN, hours = (report.hourly ?? []).map(item => ({...item, hour: Math.floor(item.hour_s / 3600)})).filter(item => item.planned_arrivals || item.actual_arrivals);
    const first = hours[0]?.hour ?? 0, last = hours.at(-1)?.hour ?? 0, all = Array.from({length: last - first + 1}, (_, i) => hours.find(item => item.hour === first + i) ?? {hour: first + i, planned_arrivals: 0, actual_arrivals: 0});
    const waits = this.waits?.hours, waited = all.map(item => waits?.get(item.hour) ?? 0), longest = Math.max(0, ...waited);
    const two = hour => String(hour % 24).padStart(2, '0');
    const arrivals = columns(document, {label: '시간대별 도착', beside: true, tones: ['soft', ''], every: all.length > 14 ? 2 : 1, onPick: hour => this.open('flights', {hour}), rows: all.map(item => ({id: item.hour, label: two(item.hour), title: `${two(item.hour)}시, 계획 ${number(item.planned_arrivals)}편, 도착 ${number(item.actual_arrivals)}편`, parts: [item.planned_arrivals ?? 0, item.actual_arrivals ?? 0]}))});
    const holds = columns(document, {label: '시간대별 공중 대기', tones: ['caution'], every: all.length > 14 ? 3 : 2, onPick: hour => this.open('flights', {hold_hour: hour, status: 'held'}), rows: all.map((item, index) => ({id: item.hour, label: two(item.hour), title: `${two(item.hour)}시, 대기 ${number(waited[index], 1)}분`, parts: [waited[index]]}))});
    const delays = shares(document, {label: '도착 지연 분포', onPick: bin => this.open('flights', {delay_bin: bin}), rows: (report.delay_bins ?? []).map((item, index) => ({id: index, label: binName(item.label), value: item.count, text: `${number(item.count)}편`, tone: index > 1 ? 'caution' : null}))});
    const trouble = [[this.settled ? '미출발' : '출발 시각 지남', t.overdue], ['취소', t.cancelled], ['비행 오류', t.failed]].filter(([, value]) => value > 0);
    this.body.replaceChildren(this.figures([['도착', number(t.completed), ` / ${number(t.planned)}편`, null, this.against(t.completed, o.completed)], ['정시 도착률', Number.isFinite(t.on_time_pct) ? number(t.on_time_pct, 1) : '–', '%', null, this.against(t.on_time_pct, o.on_time_pct, 1)], ['평균 도착 지연', Number.isFinite(t.arrival_delay?.mean_s) ? number(t.arrival_delay.mean_s / 60, 1) : '–', '분', null, this.against(mean(t.arrival_delay), mean(o.arrival_delay), 1)],
      ['수송 승객', number(t.transported_passengers), '명', null, this.against(t.transported_passengers, o.transported_passengers)], ['공중 대기', Number.isFinite(t.hold_total_s) ? number(t.hold_total_s / 60, 0) : '–', `분, ${number(t.held_sorties)}편`, null, this.against(t.hold_total_s / 60, o.hold_total_s / 60)], ...trouble.map(([label, value]) => [label, number(value), '편', 'critical'])]),
      this.card(['시간대별 도착', `최대 ${number(Math.max(...all.flatMap(item => [item.planned_arrivals ?? 0, item.actual_arrivals ?? 0])))}편`], this.el('div', {class: 'res-key'}, this.el('span', {'data-tone': 'soft', text: '계획'}), this.el('span', {text: '도착'})), arrivals.root),
      waits ? this.el('div', {class: 'res-two'}, this.card('도착 지연 분포', delays.root), longest ? this.card(['시간대별 공중 대기', `최대 ${number(longest, 1)}분`], holds.root) : this.card('시간대별 공중 대기', empty(document, '대기 없음'))) : this.card('도착 지연 분포', delays.root));
  }
  // ---- 지연 ---------------------------------------------------------------------
  async paintDelay() {
    const {document, token} = this, stamp = this.stamp;
    if (this.diagnosis?.stamp !== stamp) {
      if (!this.diagnosis) this.body.replaceChildren(this.el('div', {class: 'day-wait', 'aria-busy': 'true'}));
      try {
        const data = await this.get(this.url('/diagnostics', {page: 1}));
        if (token !== this.token) return;
        this.diagnosis = {stamp, data};
      } catch {if (token === this.token && !this.diagnosis) this.body.replaceChildren(empty(document, '지연 원인 수신 실패', {label: '다시 읽기', press: () => void this.paintDelay()})); return;}
    }
    if (this.view !== 'delay' || !this.root) return;
    const {data} = this.diagnosis, waits = data.wait_summary ?? {observed: {}}, causes = (data.cause_rows ?? []).filter(row => row.total_s > 0).sort((a, b) => b.total_s - a.total_s);
    const reasons = this.report.decisions?.hold_reasons ?? [], decisions = this.report.decisions?.recent ?? [], groups = data.plan_fit?.groups ?? [], fatos = (data.fato_rows ?? []).filter(row => row.total_s > 0);
    this.body.replaceChildren(this.figures([['지상과 공중 대기', Number.isFinite(waits.total_s) ? number(waits.total_s / 60, 0) : '–', '분'], ['대기한 비행편', number(waits.affected_sorties), '편'], ['평균 대기', Number.isFinite(waits.observed?.mean_s) ? number(waits.observed.mean_s / 60, 1) : '–', '분'], ['가장 긴 대기', Number.isFinite(waits.observed?.max_s) ? number(waits.observed.max_s / 60, 1) : '–', '분']]),
      ...[this.el('div', {class: 'res-two'}, this.card('대기 원인', causes.length ? shares(document, {label: '대기 원인', rows: causes.map(row => ({id: row.code, label: CAUSES[row.code] ?? row.code, value: row.total_s, text: minutes(row.total_s)}))}).root : empty(document, '대기 없음')),
        this.card('대기 지시 사유', reasons.length ? shares(document, {label: '대기 지시 사유', onPick: reason => this.open('flights', {decision_reason: reason}), rows: reasons.slice(0, 8).map(row => ({id: row.reason, label: decisionText(row.reason), title: decisionText(row.reason), value: row.count, text: `${number(row.count)}건`}))}).root : empty(document, '대기 지시 없음'))),
      fatos.length ? this.card('FATO 진입 대기', this.table([['버티포트'], ['FATO'], ['운항'], ['합계', 1], ['비행편', 1], ['평균', 1], ['최대', 1]], fatos, row => [this.portName(row.vertiport), row.fato ?? '', row.operation === 'departure' ? '출발' : '도착', minutes(row.total_s), `${number(row.affected_sorties)}편`, minutes(row.observed?.mean_s), minutes(row.observed?.max_s)], row => this.open('flights', {vertiport: row.vertiport, fato: row.fato ?? ''}))) : null,
      groups.length ? this.card('구간별 소요 시간', this.table([['구간'], ['인승', 1], ['비행편', 1], ['계획', 1], ['실제', 1], ['차이', 1]], groups, row => {const m = row.metrics.block ?? row.metrics.off_block_to_touchdown; return [`${this.portName(row.origin)} → ${this.portName(row.destination)}`, number(row.seats), number(m.actual.count), minutes(m.planned.mean_s), minutes(m.actual.mean_s), minutes(m.delta?.p50_s)];})) : null,
      decisions.length ? this.card('관제 판단 기록', this.table([['시각'], ['비행편'], ['판단'], ['사유']], decisions, row => [clock(row.time_s), row.flight_id, `${DECISIONS[row.node] ?? row.node}, ${OUTCOMES[row.outcome] ?? row.outcome}`, decisionText(row.reason)], row => void this.pick(row.flight_id))) : null].filter(Boolean));
  }
  // ---- 버티포트, 기체 --------------------------------------------------------------
  paintPorts() {
    const ports = [...(this.report.vertiports ?? [])].sort((a, b) => (b.congestion_pct ?? 0) - (a.congestion_pct ?? 0)), names = new Map(ports.map(port => [port.id, port.name]));
    const pads = (this.report.fatos ?? []).filter(row => row.planned_departures || row.planned_arrivals || row.takeoffs || row.landings);
    this.body.replaceChildren(this.card('지연이나 대기가 있던 운항의 비율', shares(this.document, {label: '버티포트별 지연 비율', most: 100, onPick: id => this.open('flights', {vertiport: id}), rows: ports.slice(0, 12).map(port => ({id: port.id, label: port.name, value: port.congestion_pct ?? 0, text: percent(port.congestion_pct)}))}).root),
      this.card('버티포트별 운항', this.table([['버티포트'], ['출발', 1], ['도착', 1], ['승객', 1], ['평균 도착 대기', 1], ['동시 대기 최대', 1]], ports, port => [port.name, `${number(port.departure.departed)} / ${number(port.departure.planned)}`, `${number(port.arrival.completed)} / ${number(port.arrival.planned)}`, number(port.passenger_movements), minutes(port.arrival.hold?.mean_s), number(port.peak_holding)], port => this.open('flights', {vertiport: port.id}))),
      this.card('FATO별 운항', this.table([['버티포트'], ['FATO'], ['이륙', 1], ['착륙', 1], ['진입 대기', 1]], pads, row => [names.get(row.vertiport) ?? row.vertiport, row.fato, number(row.takeoffs), number(row.landings), minutes(row.terminal_wait_s)], row => this.open('flights', {vertiport: row.vertiport, fato: row.fato}))));
  }
  paintFleet() {
    const fleet = [...(this.report.aircraft ?? [])].sort((a, b) => b.hold_total_s - a.hold_total_s), held = fleet.filter(row => row.hold_total_s > 0).slice(0, 12);
    this.body.replaceChildren(...[held.length ? this.card('기체별 공중 대기', shares(this.document, {label: '기체별 공중 대기', onPick: id => this.open('flights', {aircraft: id}), rows: held.map(row => ({id: row.id, label: row.id, value: row.hold_total_s, text: minutes(row.hold_total_s)}))}).root) : null,
      this.card('기체별 운항', this.table([['기체'], ['도착', 1], ['승객', 1, 1], ['공중 대기', 1, 1], ['평균 출발 지연', 1], ['정시 도착률', 1]], fleet, row => [row.id, `${number(row.completed)} / ${number(row.planned)}`, number(row.transported_passengers), minutes(row.hold_total_s), minutes(row.departure_delay?.mean_s), percent(row.on_time_pct)], row => this.open('flights', {aircraft: row.id})))].filter(Boolean));
  }
  // ---- 비행편 --------------------------------------------------------------------
  paintChips() {
    const show = this.view === 'flights' && this.available;
    this.chips.toggleAttribute('data-none', !show);
    if (!show) {this.chips.replaceChildren(); this.chipKey = null; return;}
    const ports = this.report.vertiports ?? [], key = JSON.stringify([this.recording, ports.length]);
    if (this.chipKey !== key) {
      this.chipKey = key;
      this.search = searchField(this.document, {label: '비행편, 기체', value: this.filters.query, onInput: text => {clearTimeout(this.typing); this.typing = setTimeout(() => {this.filters.query = text.trim(); void this.paintFlights();}, 250);}});
      this.port = picker(this.document, {label: '버티포트', options: [{value: '', label: '모든 버티포트'}, ...ports.map(port => ({value: port.id, label: port.name}))], onChange: value => {this.filters.vertiport = value; void this.paintFlights();}});
      this.state = picker(this.document, {label: '운항 상태', options: [{value: '', label: '모든 상태'}, ...Object.entries(STATES).map(([value, label]) => ({value, label})), {value: 'held', label: '대기 발생'}], onChange: value => {this.filters.status = value; void this.paintFlights();}});
      this.clear = button(this.document, {label: '전체 보기', size: 's', press: () => this.open('flights', {})});
      this.picked = this.el('span', {class: 'adt-chip'});
      this.chips.replaceChildren(this.search.root, this.port.input, this.state.input, this.picked, this.clear);
    }
    const f = this.filters, two = hour => `${hour % 24}시`;
    if (this.document.activeElement !== this.search.input) this.search.set(f.query);
    this.port.set(f.vertiport); this.state.set(f.status);
    const words = [f.aircraft, f.fato, f.decision_reason && decisionText(f.decision_reason), f.hour >= 0 && `${two(f.hour)} 도착`, f.hold_hour >= 0 && `${two(f.hold_hour)} 대기`, f.delay_bin >= 0 && `지연 ${binName(this.report.delay_bins?.[f.delay_bin]?.label)}`].filter(Boolean).join(', ');
    this.picked.hidden = !words; updateReadout(this.picked, words); this.clear.hidden = !used(f).length;
  }
  async paintFlights() {
    if (this.view !== 'flights') return;
    this.paintChips();
    const {token} = this, ask = this.asked = Symbol('flights'), own = Object.fromEntries(used(this.filters)), key = JSON.stringify([this.recording, own]);
    const current = () => token === this.token && ask === this.asked && this.view === 'flights' && this.root;
    if (this.listed !== key) this.body.replaceChildren(this.el('div', {class: 'day-wait', 'aria-busy': 'true'}));
    try {
      const first = await this.get(this.url('/sorties', {...own, page: 1, page_size: 100}));
      if (!current()) return;
      const rows = [...first.rows]; let page = 1, busy = false;
      const cells = row => [row.flight_id, row.aircraft_id, `${this.portName(row.origin)} → ${this.portName(row.destination)}`, clock(row.actual_departure_s ?? row.planned_departure_s), clock(row.actual_arrival_s ?? row.planned_arrival_s), minutes(row.arrival_delta_s), minutes(row.hold_s), number(row.passengers), this.stateOf(row)];
      const heads = [['비행편'], ['기체', 0, 1], ['구간'], ['출발', 1, 1], ['도착', 1], ['도착 차이', 1, 1], ['공중 대기', 1, 1], ['승객', 1, 1], ['상태']], scroll = this.listed === key ? this.body.querySelector('.day-table')?.scrollTop ?? 0 : 0;
      this.kept = {key, own, rows, total: first.total ?? rows.length};
      if (!rows.length) {this.kept = null; this.listed = key; this.body.replaceChildren(empty(this.document, '해당 비행편 없음', {label: '전체 보기', press: () => this.open('flights', {})})); return;}
      const table = this.table(heads, rows, cells, row => void this.pick(row.flight_id)), {gone} = this, body = table.querySelector('tbody');
      table.onscroll = async () => {
        if (busy || page >= (first.pages ?? 1) || table.scrollTop + table.clientHeight < table.scrollHeight - 500) return;
        busy = true;
        try {const next = await this.get(this.url('/sorties', {...own, page: page + 1, page_size: 100})); if (current()) {page++; rows.push(...next.rows); body.append(...this.table(heads, next.rows, cells, row => void this.pick(row.flight_id), gone).querySelector('tbody').children);}} catch {/* Asked again with the next scroll. */} finally {busy = false;}
      };
      this.listed = key; this.body.replaceChildren(this.el('h3', {class: 'res-count', text: `비행편 ${number(first.total)}편`}), table); table.scrollTop = scroll;
    } catch {if (current()) {this.listed = null; this.body.replaceChildren(empty(this.document, '비행편 수신 실패', {label: '다시 읽기', press: () => void this.paintFlights()}));}}
  }
  // A flight still on its way when the day was ended did not arrive.
  cut(row) {return this.settled && row.status === 'active';}
  // 도착 alone is 'Arrival' in the dictionary, the head of a column.
  stateWord(row) {return this.cut(row) ? '미도착' : row.status === 'completed' && readHomeLanguage() === 'en' ? 'Arrived' : STATES[row.status] ?? row.status;}
  stateOf(row) {return this.el('span', {class: 'adt-chip', 'data-tone': this.cut(row) ? 'idle' : TONES[row.status] ?? 'idle', text: this.stateWord(row)});}
  // The course of one flight, in the panel.
  async pick(id) {
    const {token, document} = this; this.selected = id; this.side.title(id); this.side.body.replaceChildren(this.el('div', {class: 'day-wait', 'aria-busy': 'true'})); this.side.open();
    let answer;
    try {answer = await this.get(this.url(`/sorties/${encodeURIComponent(id)}`));} catch {if (token === this.token && this.selected === id) this.side.body.replaceChildren(empty(document, '비행편 수신 실패', {label: '다시 읽기', press: () => void this.pick(id)})); return;}
    if (token !== this.token || this.selected !== id || !this.root) return;
    const {row} = answer, events = row.events ?? [], charge = kind => events.find(item => item.kind === kind)?.energy?.soc_pct, value = text => this.el('b', {text});
    const course = list => this.el('ol', {class: 'res-course'}, ...list.map(item => this.el('li', {'data-kind': item.kind}, this.el('time', {text: clock(item.time_s)}), this.el('div', {}, this.el('strong', {text: EVENTS[item.kind] ?? item.kind}), this.el('span', {text: [item.energy ? `${number(item.energy.soc_pct, 1)} %` : '', decisionText(item.reason), item.fato, ...(item.blockers ?? []).map(one => one.flight_id)].filter(Boolean).join(', ')})))));
    const pair = (plan, actual) => `${clock(plan)} → ${clock(actual)}`, all = this.el('details', {class: 'ops-fold'}, this.el('summary', {}, this.el('span', {text: `전체 기록 ${number(events.length)}건`})), this.el('div', {class: 'ops-fold__body'}));
    all.addEventListener('toggle', () => {if (all.open && !all.lastChild.childElementCount) all.lastChild.append(course(events));});
    const failure = events.find(item => item.kind === 'pilot_failed'), start = charge('battery_flight_start'), end = charge('battery_flight_end');
    this.side.body.replaceChildren(...[this.el('section', {}, this.el('h3', {text: `${this.portName(row.origin)} → ${this.portName(row.destination)}`}, this.stateOf(row)), failure ? this.el('p', {class: 'day-note', text: decisionText(failure.reason) || '비행 오류'}) : null,
      line(document, '기체', value(row.aircraft_id)), Number.isFinite(row.passengers) ? line(document, '승객', value(`${number(row.passengers)}명`)) : null, Number.isFinite(row.hold_s) ? line(document, '공중 대기', value(minutes(row.hold_s))) : null, Number.isFinite(start) || Number.isFinite(end) ? line(document, '배터리', value([start, end].filter(Number.isFinite).map(level => `${number(level, 1)} %`).join(' → '))) : null),
      this.el('section', {}, this.el('h3', {text: '계획과 실제'}), line(document, '주기장 출발', value(pair(row.planned_departure_s, row.actual_departure_s))), line(document, '착륙', value(pair(row.planned_arrival_s, row.actual_arrival_s))), line(document, '주기장 도착', value(Number.isFinite(row.planned_in_block_s) ? pair(row.planned_in_block_s, row.actual_in_block_s) : clock(row.actual_in_block_s))),
        line(document, '출발 FATO', value([row.planned_departure_fato, row.departure_fato].filter((name, index, list) => name && list.indexOf(name) === index).join(' → ') || '–')), line(document, '도착 FATO', value([row.planned_arrival_fato, row.arrival_fato].filter((name, index, list) => name && list.indexOf(name) === index).join(' → ') || '–'))),
      this.el('section', {}, this.el('h3', {text: '비행 과정'}), course(events.filter(item => MILESTONES.has(item.kind)))), all,
      this.onAircraft && ['active'].includes(row.status) && ['current', 'simulation'].includes(this.recording) ? button(document, {label: '지도에서 보기', icon: 'locate', press: () => this.onAircraft(row.aircraft_id)}) : null].filter(Boolean));
    this.side.body.scrollTop = 0;
  }
}
