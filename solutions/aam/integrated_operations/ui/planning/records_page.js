// 비행 기록 (2026-12-26, one frame since 2026-12-30): the flights that were flown, without the map. One list out of the
// server's records of planned flights and of what this browser remembers of every flight (mission/flight_log.js), the graph
// and the numbers of the flight in hand, a second one beside it with 비교, 다시 보기, which plays a record on the map, and
// 다시 비행, which flies the same mission again. The page reads the summaries first and the stored states of the one or two
// records it draws; it computes nothing.
import {buildElement, buildSvg} from '../../../../../platform/web/dom_builder.js';
import {ask, button, empty, searchField, segmented} from '../../../../../platform/web/design_system/parts.js';
import {clock, replayable} from '../../../../../platform/web/flight_plan.js';
import {flownMetres, flownSeconds, offPad, recordSpan} from '../../../../../platform/web/flight_span.js';
import {formatKstClock} from '../../../../../platform/web/hud.js';
import {flightChart} from './flight_chart.js';
import {recordedAircraft} from './single_flight_aircraft.js';
import {placeId} from '../../../flight_simulation/ui/mission/mission_rules.js';

const STYLES = [new URL('./records_page.css', import.meta.url).href, new URL('./flight_chart.css', import.meta.url).href];
const PAGE_SIZE = 40;
// A search is offered once the list is longer than what is seen of it.
const SEARCH_FROM = 8;
const finite = Number.isFinite;
export const GRAPHS = [
  {id: 'height', field: 'altitude_m', ko: '고도', en: 'Height', unit: 'm', digits: 0, zero: true},
  {id: 'speed', field: 'speed_mps', ko: '속도', en: 'Speed', unit: 'km/h', digits: 0, zero: true, scale: 3.6},
  {id: 'battery', field: 'battery_pct', ko: '배터리', en: 'Battery', unit: '%', digits: 1},
];
// One graph's points of a record, as they were recorded, over the flight itself (flight_span.js). The height runs on through a flight: from the deck at the two
// vertiports, from the ground between them. A part flown at heights above the sea stands by itself.
export function recordPoints(run, series, graph) {
  const states = series?.states;
  if (series?.run_id !== run.run_id || !Array.isArray(states) || !states.length) throw Error('Missing flight states');
  const points = [], {from, until} = recordSpan(run, states);
  let sea = null;
  for (const state of states.filter(state => finite(state?.t) && state.t >= from && state.t <= until)) {
    if (graph.id === 'height') {
      if (sea !== null && sea !== (state.datum === 'msl')) points.push([state.t - from, null]);
      sea = state.datum === 'msl';
    }
    const value = state[graph.field];
    points.push([state.t - from, finite(value) ? value * (graph.scale ?? 1) : null]);
  }
  return points;
}
// The numbers under the graph: [name, what is read, how it is written, how a difference is written].
// A difference with its sign, taken between the two numbers as they stand in the table, so the row always adds up;
// nothing between them is a plain 0, without one.
const between = (step, write) => (from, to) => {
  const change = Math.round(to / step) - Math.round(from / step);
  return (change === 0 ? '' : change < 0 ? '-' : '+') + write(Math.abs(change) * step);
};
const number = (digits, unit) => value => value.toFixed(digits) + unit;
// The way as the strip of a flight writes it.
const way = value => value >= 1000 ? (value / 1000).toFixed(1) + ' km' : Math.round(value) + ' m';
// The first is the time that the strip and the list say; the two after it stand there only where they are another one.
export const NUMBERS = [
  ['비행 시간', 'Flight time', flownSeconds, clock, between(1, clock)],
  ['공중 비행 시간', 'Airborne time', run => run.summary?.flight_duration_s, clock, between(1, clock)],
  ['총 시간, 지상 이동 포함', 'Total time, taxiing included', run => run.totals?.flight_duration_s, clock, between(1, clock)],
  ['비행 거리', 'Distance flown', flownMetres, way, (from, to) => between(Math.max(from, to) >= 1000 ? 100 : 1, way)(from, to)],
  ['최고 속도', 'Top speed', run => finite(run.summary?.max_speed_mps) ? run.summary.max_speed_mps * 3.6 : null, number(0, ' km/h'), between(1, number(0, ' km/h'))],
  ['최고 고도', 'Top height', run => run.summary?.max_altitude_m, number(0, ' m'), between(1, number(0, ' m'))],
  ['소비 전력', 'Energy used', run => run.totals?.energy_kwh, number(1, ' kWh'), between(.1, number(1, ' kWh'))],
  ['남은 배터리', 'Battery left', run => run.totals?.battery_landing_pct, number(1, ' %'), between(.1, number(1, ' %'))],
];
// What a record was calculated with; two records are the same evidence only when it is the same one.
const MODELS = {
  'native-fastphysics-simpleflight': ['6자유도', '6-DOF'],
  'vdt-jsbsim-aerodt': ['6자유도 (KP-2A 모델)', '6-DOF (KP-2A model)'],
  electric_6dof: ['6자유도 (내 설계)', '6-DOF (own design)'],
  'kinematic-plan-integrator': ['경로 계산', 'Route only'],
};

// The height of a flight over its time in one small line, from the time its stages took: nothing more is read for it.
const RISE = {gate_out: [0, 0], takeoff: [0, .12], climb: [.12, 1], cruise: [1, 1], descent: [1, .12], landing: [.12, 0], gate_in: [0, 0]};
export function stageLine(run, width = 100, height = 24) {
  const counts = run.summary?.stage_states ?? {}, air = offPad(run.vehicle), stages = Object.keys(RISE).filter(stage => counts[stage] > 0 && !(air && stage.startsWith('gate_'))), all = stages.reduce((sum, stage) => sum + counts[stage], 0);
  if (!all) return '';
  let at = 0;
  return 'M' + stages.flatMap(stage => {
    const from = at; at += counts[stage] / all;
    return RISE[stage].map((share, i) => `${((i ? at : from) * width).toFixed(1)} ${(height - 2 - share * (height - 4)).toFixed(1)}`);
  }).join('L');
}

// The recorded states as a table for a spreadsheet: one row per state, the columns in the order they are recorded in.
export function statesTable(states) {
  const plain = value => value === null || typeof value !== 'object', columns = [...new Set(states.flatMap(state => Object.keys(state).filter(key => plain(state[key]))))];
  const cell = value => {const text = value === null || value === undefined ? '' : String(value); return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;};
  return [columns, ...states.map(state => columns.map(key => state[key]))].map(row => row.map(cell).join(',')).join('\r\n');
}

// A flight this browser remembers, in the form of a record: it has its numbers, and no states to draw or to play.
const CONTROLS = {manual: ['직접', 'Manual'], auto: ['자동', 'Automatic'], together: ['함께', 'Together']};
const ENDS = {landed: ['착륙', 'Landed'], crashed: ['충돌', 'Crashed'], left: ['비행 중 종료', 'Ended in the air']};
export const rememberedRecord = flight => ({run_id: 'flight_' + flight.at, created_at: new Date(flight.at).toISOString(), flight, vehicle: {label: flight.name ?? flight.modelId},
  departure: {id: flight.from}, arrival: {id: flight.to}, totals: {flight_duration_s: flight.seconds, battery_landing_pct: flight.battery}, summary: {distance_m: flight.metres}});
// The mission of a record, for 임무 생성 to fly it again.
export function missionOf(run, aircraft) {
  const {flight} = run, port = end => end?.vertiport ?? end?.datum?.replace(/^deck:/, '') ?? null;
  if (flight) return {modelId: flight.modelId, exterior: flight.exterior ?? undefined, name: flight.name, from: flight.from, to: flight.to, control: flight.control, ...(flight.passengers === null ? {} : {passengers: flight.passengers}), start: true};
  return {plan: aircraft?.id, name: aircraft?.name, from: placeId(port(run.departure)), to: placeId(port(run.arrival)), control: run.control_mode === 'manual' ? 'manual' : 'auto',
    ...(finite(run.passengers) ? {passengers: run.passengers} : {}), start: true};
}

export class RecordsPage {
  // `service`: {runs(signal), states(id), options(), flights(): what this browser remembers, forget({at, runId}), remove(id): of the server's records, choices(signal): the aircraft and
  // places of flight_choices.js}. `onReplay(run, {name, preview, route})` plays a record on the map, `onFly(mission)` flies it again.
  constructor({document, window, host, service, language = 'ko', busy = () => false, onReplay, onFly = () => {}, onReturn = () => {}, onPlan = null}) {
    Object.assign(this, {document, window, host, service, busy, onReplay, onFly, onReturn, onPlan});
    this.english = language === 'en';
    this.language = language;
    this.runs = null; this.options = null; this.picked = []; this.comparing = false; this.graph = GRAPHS[0]; this.limit = PAGE_SIZE;
    this.series = new Map(); this.version = 0; this.playing = false;
    const el = (tag, props, ...children) => buildElement(document, tag, props, ...children), word = (ko, en) => this.english ? en : ko;
    Object.assign(this, {el, word});
    this.note = el('div', {class: 'rec-notice'}); this.note.hidden = true;
    this.search = searchField(document, {label: word('항로 또는 기체 검색', 'Search route or aircraft'), onInput: () => {this.limit = PAGE_SIZE; this.paintList();}});
    this.list = el('div', {class: 'rec-list', role: 'group', 'aria-label': word('비행 기록 목록', 'Flight records')});
    this.graphs = segmented(document, {items: GRAPHS.map(graph => ({id: graph.id, label: word(graph.ko, graph.en)})), value: this.graph.id, label: word('그래프', 'Graph'),
      onChange: id => {this.graph = GRAPHS.find(graph => graph.id === id); void this.draw();}});
    this.chartHost = el('div', {class: 'rec-chart'});
    this.numbers = el('div', {class: 'rec-numbers'});
    this.head = el('div', {class: 'rec-title'});
    this.body = el('div', {class: 'rec-body'}, el('section', {class: 'rec-side'}, this.search.root, this.list),
      el('section', {class: 'rec-detail'}, el('header', {class: 'rec-head'}, this.head, this.graphs.root), this.chartHost, this.numbers));
    this.empty = el('div', {class: 'rec-empty', role: 'status'});
    this.root = el('section', {class: 'rec', 'aria-label': word('비행 기록', 'Flight records')},
      ...STYLES.map(href => el('link', {rel: 'stylesheet', href})), this.note, this.empty, this.body);
    this.body.hidden = true;
  }
  start() {
    this.host.studioFrame?.scene?.();
    this.host.append(this.root);
    this.list.addEventListener?.('keydown', event => this.step(event));
    this.paintBar();
    void this.load();
    return this;
  }
  activate() {void this.load();}
  deactivate() {this.request?.abort();}
  destroy() {
    this.deactivate(); this.version++;
    this.chart?.destroy();
    this.host.studioFrame?.bar?.set({tools: [], menu: null, primary: null}); this.root.remove();
  }
  async load() {
    this.request?.abort();
    const request = this.request = new this.window.AbortController();
    try {
      const [answer, options] = await Promise.all([this.service.runs(request.signal), this.options ?? this.service.options().catch(() => null)]);
      if (request.signal.aborted) return;
      this.options = options;
      const kept = (answer?.runs ?? []).filter(replayable), known = new Set(kept.map(run => run.run_id)), flights = this.service.flights?.() ?? [];
      const mine = flights.filter(flight => !known.has(flight.runId)).map(rememberedRecord);
      this.runs = [...kept, ...mine].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      if (mine.length && !this.names) {
        const choices = await this.service.choices?.(request.signal).catch(() => null);
        if (request.signal.aborted) return;
        this.names = {places: new Map((choices?.places?.items ?? []).map(place => [place.id, place.label ?? place.name])), crafts: (choices?.groups ?? []).flatMap(group => group.items)};
      }
    } catch {
      if (request.signal.aborted || this.runs) return;
      this.empty.replaceChildren(empty(this.document, this.word('비행 기록 불러오기 실패', 'Flight records not loaded'), {label: this.word('다시 시도', 'Try again'), icon: 'undo', press: () => void this.load()}));
      return;
    }
    // A record stays chosen by its number while the list is read again; the newest one is chosen on a first visit.
    this.picked = this.picked.map(old => this.runs.find(run => run.run_id === old.run_id)).filter(Boolean);
    if (!this.picked.length && this.runs.length) this.picked = [this.runs[0]];
    this.body.hidden = !this.runs.length; this.empty.hidden = Boolean(this.runs.length);
    if (!this.runs.length) this.empty.replaceChildren(empty(this.document, this.word('비행 기록 없음', 'No flight records'),
      this.onPlan && {label: this.word('임무 생성', 'New flight'), icon: 'plus', press: () => this.onPlan()}));
    this.search.root.hidden = this.runs.length <= SEARCH_FROM;
    if (this.runs.length < 2) this.comparing = false;
    this.paintList(); this.paintBar();
    void this.draw();
  }
  // --- names -------------------------------------------------------------------------------------------------
  place(end) {
    if (!end?.id) return this.service.place?.(end?.name ?? '') ?? end?.name ?? '';
    const port = this.options?.vertiports?.find(port => placeId(port.id) === end.id)?.name;
    return port ? this.service.place?.(port) ?? port : this.names?.places.get(end.id) ?? '';
  }
  route(run) {return [run.departure, run.arrival].map(end => this.place(end)).filter(Boolean).join(' → ');}
  aircraft(run) {
    if (run.flight) {
      const {modelId, exterior, name} = run.flight, own = this.names?.crafts.filter(item => item.modelId === modelId || item.plan === modelId) ?? [], item = own.find(item => (item.exterior ?? 'wheels') === (exterior ?? 'wheels')) ?? own[0];
      // A concept aircraft of the planned flights stands in the list of the server.
      const concept = item ? null : recordedAircraft(this.options?.visual_models?.find(model => model.id === modelId)?.name, this.options, this.language);
      return {name: item?.name ?? name ?? modelId, preview: item?.preview ?? concept?.preview ?? null};
    }
    return recordedAircraft(run.vehicle?.label ?? run.vehicle?.id, this.options, this.language);
  }
  control(run) {return this.word(...CONTROLS[run.flight?.control ?? (run.control_mode === 'manual' ? 'manual' : 'auto')] ?? CONTROLS.manual);}
  model(run) {return this.word(...(MODELS[run.summary?.engine] ?? [run.summary?.engine ?? '', run.summary?.engine ?? '']));}
  when(run) {
    const time = new Date(run.created_at).getTime();
    return finite(time) ? formatKstClock(time) : '';
  }
  // --- the list ----------------------------------------------------------------------------------------------
  paintList() {
    const {el} = this, runs = this.runs ?? [], words = this.search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const found = words.length ? runs.filter(run => {
      const text = [this.route(run), run.departure?.name, run.arrival?.name, this.aircraft(run).name, run.vehicle?.label, this.when(run), run.run_id].join(' ').toLocaleLowerCase();
      return words.every(part => text.includes(part));
    }) : runs;
    const rows = found.slice(0, this.limit).map(run => {
      const at = this.picked.indexOf(run), craft = this.aircraft(run), letter = this.comparing && at >= 0 ? 'AB'[at] : '', seconds = NUMBERS[0][2](run), d = stageLine(run);
      return el('button', {type: 'button', class: 'rec-row', 'data-record': run.run_id, 'aria-pressed': String(at >= 0), onclick: () => this.pick(run)},
        craft.preview ? el('img', {src: craft.preview, alt: '', loading: 'lazy', decoding: 'async'}) : el('span', {class: 'rec-row__blank'}),
        el('span', {class: 'rec-row__name'}, letter ? el('b', {'data-letter': letter, text: letter}) : null, el('strong', {text: this.route(run)})),
        d ? buildSvg(this.document, 'svg', {class: 'rec-row__line', viewBox: '0 0 100 24', preserveAspectRatio: 'none', 'aria-hidden': 'true'}, buildSvg(this.document, 'path', {d, fill: 'none'})) : el('span', {class: 'rec-row__line'}),
        el('span', {class: 'rec-row__craft', text: craft.name + ', ' + this.control(run)}),
        el('span', {class: 'rec-row__time', text: finite(seconds) ? clock(seconds) : ''}),
        el('time', {text: this.when(run).slice(0, 16), title: this.when(run)}));
    });
    if (found.length > this.limit) rows.push(button(this.document, {label: this.word('더 보기', 'Show more'), kind: 'bare', press: () => {this.limit += PAGE_SIZE; this.paintList();}}));
    if (!rows.length) rows.push(empty(this.document, this.word('검색 결과 없음', 'No results')));
    const at = this.list.scrollTop;
    this.list.replaceChildren(...rows);
    this.list.scrollTop = at;
  }
  // The arrows go from record to record, and the one they stand on is the one in hand.
  step(event) {
    const by = {ArrowDown: 1, ArrowUp: -1}[event.key], rows = by ? [...this.list.querySelectorAll('[data-record]')] : [], at = rows.indexOf(this.document.activeElement);
    if (at < 0 || !rows[at + by]) return;
    event.preventDefault(); rows[at + by].focus(); if (!this.comparing) rows[at + by].click();
  }
  pick(run) {
    if (!this.comparing) this.picked = [run];
    else if (this.picked.includes(run)) {if (this.picked.length > 1) this.picked = this.picked.filter(other => other !== run);}
    else this.picked = [this.picked[0], run];
    const row = this.document.activeElement?.closest?.('[data-record]')?.dataset.record;
    this.paintList(); this.paintBar();
    if (row) [...this.list.querySelectorAll('[data-record]')].find(node => node.dataset.record === row)?.focus?.({preventScroll: true});
    void this.draw();
  }
  // Two records beside each other: the one in hand stays A, the next one pressed becomes B.
  compare(on) {
    this.comparing = Boolean(on);
    if (!on) this.picked = this.picked.slice(0, 1);
    else if (this.picked.length === 1) {
      const next = this.runs?.find(run => run !== this.picked[0]);
      if (next) this.picked = [this.picked[0], next];
    }
    this.paintList(); this.paintBar();
    void this.draw();
  }
  paintBar() {
    const many = (this.runs?.length ?? 0) > 1, busy = Boolean(this.busy()), {word} = this;
    const run = this.picked[0], replay = run && !run.flight, again = {label: word('다시 비행', 'Fly again'), icon: 'plane', press: () => this.fly()};
    this.host.studioFrame?.bar?.set({
      menu: !run ? [] : [{id: 'export', icon: 'download', label: word('CSV 내보내기', 'Export CSV'), ...(replay ? {} : {disabled: true, reason: word('수치만 있는 기록', 'Record with numbers only')}), press: () => void this.export()},
        {id: 'delete', icon: 'trash', label: word('기록 삭제', 'Delete record'), danger: true, press: () => void this.remove()}],
      tools: [...(many ? [{id: 'compare', icon: 'compare', label: word('비교', 'Compare'), text: true, pressed: this.comparing, press: () => this.compare(!this.comparing)}] : []),
        ...(replay ? [{id: 'again', ...again, text: true}] : [])],
      primary: !this.runs?.length ? null : replay ? {label: word('다시 보기', 'Replay'), icon: 'start', press: () => void this.replay(), busy: this.playing, disabled: busy, reason: word('다중 운용 진행 중', 'Fleet operations running')} : again});
    if (busy) this.say(word('다중 운용 진행 중', 'Fleet operations running'), {label: word('다중 운용으로 돌아가기', 'Back to fleet operations'), press: () => this.onReturn()});
    else if (this.note.dataset.busy) this.say('');
  }
  say(text, action = null, tone = 'caution') {
    this.note.hidden = !text;
    this.note.dataset.tone = tone;
    this.note.setAttribute('role', tone === 'danger' ? 'alert' : 'status');
    if (action) this.note.dataset.busy = 'true'; else delete this.note.dataset.busy;
    this.note.replaceChildren(...(text ? [this.el('strong', {text}), action ? button(this.document, {label: action.label, icon: 'back', press: action.press}) : ''] : []));
  }
  // --- the record in hand --------------------------------------------------------------------------------------
  async draw() {
    const version = ++this.version, picked = this.picked, graph = this.graph, {el} = this;
    if (!picked.length) return;
    const letters = picked.length > 1;
    this.head.replaceChildren(...picked.map((run, i) => el('span', {class: 'rec-title__one'}, letters ? el('b', {'data-letter': 'AB'[i], text: 'AB'[i]}) : null,
      el('strong', {text: this.route(run)}), el('span', {text: this.aircraft(run).name + ', ' + this.when(run).slice(0, 16)}))));
    this.paintTable();
    let series = null;
    const drawn = picked.filter(run => !run.flight);
    try {
      series = await Promise.all(drawn.map(async run => {
        if (!this.series.has(run.run_id)) this.series.set(run.run_id, this.service.states(run.run_id));
        try {return await this.series.get(run.run_id);} catch (error) {this.series.delete(run.run_id); throw error;}
      }));
    } catch { /* said below */ }
    if (version !== this.version) return;
    for (const id of this.series.keys()) if (!picked.some(run => run.run_id === id)) this.series.delete(id);
    this.chart?.destroy(); this.chart = null;
    let lines = null;
    try {lines = series?.map((states, i) => ({name: letters ? 'AB'[picked.indexOf(drawn[i])] : '', tone: letters ? 'ab'[picked.indexOf(drawn[i])] : graph.id, points: recordPoints(drawn[i], states, graph)}));}
    catch { /* a record without its states */ }
    this.graphs.root.hidden = !drawn.length;
    // A flight without states shows its aircraft where the graph of the others stands.
    if (!drawn.length) {
      const photos = picked.map(run => this.aircraft(run).preview).filter(Boolean);
      this.chartHost.replaceChildren(el('div', {class: 'rec-photos'}, ...photos.map(src => el('img', {class: 'rec-photo', src, alt: ''}))));
      return;
    }
    if (!lines) {
      this.chartHost.replaceChildren(empty(this.document, this.word('기록 상세 불러오기 실패', 'Record not loaded'), {label: this.word('다시 시도', 'Try again'), icon: 'undo', press: () => void this.draw()}));
      return;
    }
    const chart = this.chart = flightChart({document: this.document, label: this.word(graph.ko, graph.en), unit: graph.unit, digits: graph.digits, zero: graph.zero,
      timeLabel: this.word('경과 시간', 'Elapsed time'), onCursor: at => chart.setCursor(at)});
    this.chartHost.replaceChildren(chart.root);
    chart.draw(lines);
  }
  // One record: its numbers side by side. Two: a table with the difference between them.
  paintTable() {
    const {el} = this, picked = this.picked, two = picked.length > 1;
    const rows = [[this.word('기체', 'Aircraft'), run => this.aircraft(run).name], [this.word('비행 모델', 'Flight model'), run => run.flight ? '' : this.model(run)],
      ...(picked.some(run => run.flight) ? [[this.word('비행 종료', 'End of the flight'), run => run.flight?.end ? this.word(...ENDS[run.flight.end]) : '']] : []),
      ...NUMBERS.filter(([, , read], at) => at !== 1 && at !== 2 || picked.some(run => finite(read(run)) && Math.round(read(run)) !== Math.round(flownSeconds(run))))
        .map(([ko, en, read, write, differ]) => [this.word(ko, en), run => {const value = read(run); return finite(value) ? write(value) : '';}, read, differ])];
    if (!two) {
      this.numbers.replaceChildren(el('dl', {class: 'rec-facts'}, ...rows.slice(1).map(([name, say]) => [name, say(picked[0])]).filter(([, value]) => value)
        .map(([name, value]) => el('div', {}, el('dt', {text: name}), el('dd', {text: value})))));
      return;
    }
    this.numbers.replaceChildren(el('table', {class: 'rec-table'},
      el('thead', {}, el('tr', {}, el('th', {}), ...['A', 'B'].map(letter => el('th', {scope: 'col'}, el('b', {'data-letter': letter, text: letter}))), el('th', {scope: 'col', text: this.word('차이', 'Difference')}))),
      el('tbody', {}, ...rows.filter(([, say]) => picked.some(run => say(run))).map(([name, say, read, differ]) => {
        const values = read ? picked.map(read) : [];
        return el('tr', {}, el('th', {scope: 'row', text: name}), ...picked.map(run => el('td', {text: say(run)})), el('td', {text: read && values.every(finite) ? differ(...values) : ''}));
      }))));
  }
  // The same mission once more: 임무 생성 fills itself with it and starts.
  fly() {const run = this.picked[0]; if (run) this.onFly(missionOf(run, run.flight ? null : this.aircraft(run)));}
  async export() {
    const run = this.picked[0], {document, window} = this;
    if (!run || run.flight) return;
    try {
      const {states} = await (this.series.get(run.run_id) ?? this.service.states(run.run_id));
      const url = window.URL.createObjectURL(new window.Blob(['\ufeff', statesTable(states)], {type: 'text/csv;charset=utf-8'}));
      this.el('a', {href: url, download: `${this.route(run).replace(' → ', '-')} ${this.when(run).slice(0, 16).replace(':', '')}.csv`}).click();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    } catch {this.say(this.word('기록 상세 불러오기 실패', 'Record not loaded'), null, 'danger');}
  }
  async remove() {
    const run = this.picked[0], {word} = this;
    if (!run || !await ask(this.document, {title: word('비행 기록 삭제', 'Delete flight record'), detail: [this.route(run), this.aircraft(run).name, this.when(run).slice(0, 16)].join(', '),
      action: word('삭제', 'Delete'), cancel: word('취소', 'Cancel'), danger: true})) return;
    const next = this.runs[this.runs.indexOf(run) + 1];
    // This browser remembers a flight of the server too: gone is gone in both.
    try {if (!run.flight) await this.service.remove(run.run_id); this.service.forget?.(run.flight ?? {runId: run.run_id});}
    catch {return this.say(word('기록 삭제 실패', 'Record not deleted'), null, 'danger');}
    this.comparing = false; this.picked = next ? [next] : [];
    await this.load();
  }
  async replay() {
    const run = this.picked[0];
    if (!run || run.flight || this.playing || this.busy()) return this.paintBar();
    this.playing = true; this.say(''); this.paintBar();
    try {await this.onReplay(run, {...this.aircraft(run), route: this.route(run)});}
    catch (error) {this.say(error?.message || this.word('다시 보기 실패', 'Replay not opened'), null, 'danger');}
    finally {this.playing = false; this.paintBar();}
  }
}
