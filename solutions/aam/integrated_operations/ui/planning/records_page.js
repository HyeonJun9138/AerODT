// 비행 기록 (2026-12-26): the planned flights that were flown, without the map. One list, the graph and the numbers
// of the record in hand, a second one beside it with 비교, and 다시 보기, which plays the record on the map. The page
// reads the summaries first and the stored states of the one or two records it draws; it computes nothing.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {clock, metres, replayable} from '../../../../../platform/web/flight_plan.js';
import {formatKstClock} from '../../../../../platform/web/hud.js';
import {Kit} from '../../../aircraft_analysis/ui/vehicle_vdt/ui_kit.js';
import {flightChart} from './flight_chart.js';
import {recordedAircraft} from './single_flight_aircraft.js';

const STYLES = [new URL('./records_page.css', import.meta.url).href, new URL('./flight_chart.css', import.meta.url).href];
const PAGE_SIZE = 40;
const finite = Number.isFinite;
export const GRAPHS = [
  {id: 'height', field: 'altitude_m', ko: '고도', en: 'Height', unit: 'm', digits: 0, zero: true},
  {id: 'speed', field: 'speed_mps', ko: '속도', en: 'Speed', unit: 'm/s', digits: 1, zero: true},
  {id: 'battery', field: 'battery_pct', ko: '배터리', en: 'Battery', unit: '%', digits: 1},
];
// One graph's points of a record, as they were recorded. The height runs on through a flight: from the deck at the two
// vertiports, from the ground between them. A part flown at heights above the sea stands by itself.
export function recordPoints(run, series, graph) {
  const states = series?.states;
  if (series?.run_id !== run.run_id || !Array.isArray(states) || !states.length) throw Error('Missing flight states');
  const points = [];
  // The charging after the flight is recorded too: the graph ends where the total time ends.
  const end = finite(run.totals?.flight_duration_s) ? run.totals.flight_duration_s : Infinity;
  let sea = null;
  for (const state of states.filter(state => finite(state?.t) && state.t <= end)) {
    if (graph.id === 'height') {
      if (sea !== null && sea !== (state.datum === 'msl')) points.push([state.t, null]);
      sea = state.datum === 'msl';
    }
    const value = state[graph.field];
    points.push([state.t, finite(value) ? value : null]);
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
export const NUMBERS = [
  ['총시간', 'Total time', run => run.totals?.flight_duration_s ?? run.summary?.duration_s, clock, between(1, clock)],
  ['공중 비행 시간', 'Airborne time', run => run.summary?.flight_duration_s, clock, between(1, clock)],
  ['비행 거리', 'Distance flown', run => run.summary?.distance_m, metres, between(10, metres)],
  ['최고 속도', 'Top speed', run => run.summary?.max_speed_mps, number(1, ' m/s'), between(.1, number(1, ' m/s'))],
  ['최고 고도', 'Top height', run => run.summary?.max_altitude_m, number(0, ' m'), between(1, number(0, ' m'))],
  ['소비 전력량', 'Energy used', run => run.totals?.energy_kwh, number(1, ' kWh'), between(.1, number(1, ' kWh'))],
  ['착륙 시 배터리', 'Battery at landing', run => run.totals?.battery_landing_pct, number(1, ' %'), between(.1, number(1, ' %'))],
];
// What a record was calculated with; two records are the same evidence only when it is the same one.
const MODELS = {
  'native-fastphysics-simpleflight': ['6자유도 (FastPhysics)', '6-DOF (FastPhysics)'],
  'vdt-jsbsim-aerodt': ['6자유도 (VDT, JSBSim)', '6-DOF (VDT, JSBSim)'],
  electric_6dof: ['6자유도 (내 설계)', '6-DOF (own design)'],
  'kinematic-plan-integrator': ['경로 계산', 'Route only'],
};

export class RecordsPage {
  // `service`: {runs(signal), states(id), options()}. `onReplay(run, {name, preview, route})` plays a record on the map.
  constructor({document, window, host, service, language = 'ko', busy = () => false, onReplay, onReturn = () => {}, onPlan = null}) {
    Object.assign(this, {document, window, host, service, busy, onReplay, onReturn, onPlan});
    this.english = language === 'en';
    this.language = language;
    this.runs = null; this.options = null; this.picked = []; this.comparing = false; this.graph = GRAPHS[0]; this.limit = PAGE_SIZE;
    this.series = new Map(); this.version = 0; this.playing = false;
    const el = (tag, props, ...children) => buildElement(document, tag, props, ...children), word = (ko, en) => this.english ? en : ko;
    Object.assign(this, {el, word});
    const kit = this.kit = new Kit(document);
    this.compareButton = kit.button(word('비교', 'Compare'), () => this.compare(!this.comparing), {icon: 'compare', small: false});
    this.replayButton = kit.button(word('다시 보기', 'Replay'), () => void this.replay(), {icon: 'start', kind: 'primary', small: false});
    this.replayButton.dataset.recordReplay = '';
    this.note = el('div', {class: 'rec-notice'}); this.note.hidden = true;
    this.count = el('span', {text: word('비행 기록', 'Flight records')});
    this.search = el('input', {type: 'search', class: 'adt-input', placeholder: word('항로 또는 기체 검색', 'Search route or aircraft'),
      'aria-label': word('비행 기록 검색', 'Search flight records'), oninput: () => {this.limit = PAGE_SIZE; this.paintList();}});
    this.list = el('div', {class: 'rec-list', role: 'group', 'aria-label': word('비행 기록 목록', 'Flight records')});
    this.graphs = kit.seg(GRAPHS.map(graph => ({id: graph.id, name: word(graph.ko, graph.en)})), this.graph.id, id => {
      this.graph = GRAPHS.find(graph => graph.id === id); void this.draw();
    }, word('그래프', 'Graph'));
    this.chartHost = el('div', {class: 'rec-chart'});
    this.table = el('table', {class: 'rec-table'});
    this.head = el('div', {class: 'rec-title'});
    this.detail = el('section', {class: 'rec-card rec-detail'}, el('header', {class: 'rec-head'}, this.head, this.graphs), this.chartHost, el('div', {class: 'rec-numbers'}, this.table));
    this.body = el('div', {class: 'rec-body'},
      el('section', {class: 'rec-card rec-side'}, el('header', {class: 'rec-head'}, el('h2', {}, kit.icon('history', 18), this.count)), this.search, this.list), this.detail);
    this.empty = el('div', {class: 'rec-empty adt-empty', role: 'status', text: word('비행 기록 불러오는 중', 'Loading flight records')});
    this.root = el('section', {class: 'rec', 'aria-label': word('비행 기록', 'Flight records')},
      ...STYLES.map(href => el('link', {rel: 'stylesheet', href})), this.note, this.empty, this.body);
    this.body.hidden = true;
  }
  start() {
    this.host.append(this.root);
    for (const button of [this.compareButton, this.replayButton]) button.setAttribute('class', button.getAttribute('class') + ' fc-bar');
    (this.host.studioFrame?.tools ?? this.host).append(this.compareButton, this.replayButton);
    this.paintBar();
    void this.load();
    return this;
  }
  activate() {void this.load();}
  deactivate() {this.request?.abort();}
  destroy() {
    this.deactivate(); this.version++;
    this.chart?.destroy();
    this.compareButton.remove(); this.replayButton.remove(); this.root.remove();
  }
  async load() {
    this.request?.abort();
    const request = this.request = new this.window.AbortController();
    try {
      const [answer, options] = await Promise.all([this.service.runs(request.signal), this.options ?? this.service.options().catch(() => null)]);
      if (request.signal.aborted) return;
      this.options = options;
      this.runs = (answer?.runs ?? []).filter(replayable);
    } catch {
      if (request.signal.aborted || this.runs) return;
      this.empty.replaceChildren(this.el('p', {text: this.word('비행 기록 불러오기 실패', 'Flight records not loaded')}),
        this.kit.button(this.word('다시 시도', 'Try again'), () => void this.load(), {icon: 'undo'}));
      return;
    }
    // A record stays chosen by its number while the list is read again; the newest one is chosen on a first visit.
    this.picked = this.picked.map(old => this.runs.find(run => run.run_id === old.run_id)).filter(Boolean);
    if (!this.picked.length && this.runs.length) this.picked = [this.runs[0]];
    this.body.hidden = !this.runs.length; this.empty.hidden = Boolean(this.runs.length);
    if (!this.runs.length) this.empty.replaceChildren(this.el('p', {text: this.word('저장된 비행 기록 없음', 'No flight records')}),
      this.onPlan ? this.kit.button(this.word('계획 비행', 'Planned flight'), () => this.onPlan(), {icon: 'route'}) : '');
    this.paintList(); this.paintBar();
    void this.draw();
  }
  // --- names -------------------------------------------------------------------------------------------------
  route(run) {
    const [from, to] = [run.departure, run.arrival].map(end => this.service.place?.(end?.name ?? '') ?? end?.name ?? '');
    return this.english ? `${from} to ${to}` : `${from} 출발, ${to} 도착`;
  }
  aircraft(run) {return recordedAircraft(run.vehicle?.label ?? run.vehicle?.id, this.options, this.language);}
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
    this.count.textContent = this.english ? (found.length === 1 ? '1 record' : found.length + ' records') : `기록 ${found.length}건`;
    const rows = found.slice(0, this.limit).map(run => {
      const at = this.picked.indexOf(run), craft = this.aircraft(run), letter = this.comparing && at >= 0 ? 'AB'[at] : '';
      const facts = NUMBERS.filter((_, i) => [0, 2, 6].includes(i)).map(([, , read, write]) => {const value = read(run); return finite(value) ? write(value) : '';}).filter(Boolean);
      return el('button', {type: 'button', class: 'rec-row', 'data-record': run.run_id, 'aria-pressed': String(at >= 0), onclick: () => this.pick(run)},
        craft.preview ? el('img', {src: craft.preview, alt: '', loading: 'lazy', decoding: 'async'}) : el('span'),
        el('span', {class: 'rec-row__name'}, letter ? el('b', {'data-letter': letter, text: letter}) : null, el('strong', {text: this.route(run)})),
        el('span', {class: 'rec-row__craft', text: craft.name}), el('span', {class: 'rec-row__facts'}, ...facts.map(text => el('span', {text}))),
        el('time', {text: this.when(run).slice(0, 16), title: this.when(run)}));
    });
    if (found.length > this.limit) rows.push(this.kit.button(this.word('더 보기', 'Show more'), () => {this.limit += PAGE_SIZE; this.paintList();}));
    if (!rows.length) rows.push(el('p', {class: 'adt-empty', text: this.word('검색 결과 없음', 'No results')}));
    const at = this.list.scrollTop;
    this.list.replaceChildren(...rows);
    this.list.scrollTop = at;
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
    const many = (this.runs?.length ?? 0) > 1, busy = Boolean(this.busy());
    this.compareButton.setAttribute('aria-pressed', String(this.comparing));
    this.compareButton.disabled = !many;
    this.compareButton.title = many ? '' : this.word('기록 두 건부터', 'Two records needed');
    this.replayButton.disabled = this.playing || busy || !this.picked.length;
    this.replayButton.title = busy ? this.word('다수 비행 진행 중', 'Multiple flights running') : '';
    if (busy) this.say(this.word('다수 비행 진행 중', 'Multiple flights running'), {label: this.word('다수 비행으로 돌아가기', 'Back to multiple flights'), press: () => this.onReturn()});
    else if (this.note.dataset.busy) this.say('');
  }
  say(text, action = null, tone = 'caution') {
    this.note.hidden = !text;
    this.note.dataset.tone = tone;
    this.note.setAttribute('role', tone === 'danger' ? 'alert' : 'status');
    if (action) this.note.dataset.busy = 'true'; else delete this.note.dataset.busy;
    this.note.replaceChildren(...(text ? [this.el('strong', {text}), action ? this.kit.button(action.label, action.press, {icon: 'back'}) : ''] : []));
  }
  // --- the record in hand --------------------------------------------------------------------------------------
  async draw() {
    const version = ++this.version, picked = this.picked, graph = this.graph, {el} = this;
    if (!picked.length) return;
    const letters = picked.length > 1;
    this.head.replaceChildren(...picked.map((run, i) => el('span', {class: 'rec-title__one'}, letters ? el('b', {'data-letter': 'AB'[i], text: 'AB'[i]}) : null,
      el('strong', {text: this.route(run)}), el('span', {text: this.aircraft(run).name}))));
    this.paintTable();
    let series = null;
    try {
      series = await Promise.all(picked.map(async run => {
        if (!this.series.has(run.run_id)) this.series.set(run.run_id, this.service.states(run.run_id));
        try {return await this.series.get(run.run_id);} catch (error) {this.series.delete(run.run_id); throw error;}
      }));
    } catch { /* said below */ }
    if (version !== this.version) return;
    for (const id of this.series.keys()) if (!picked.some(run => run.run_id === id)) this.series.delete(id);
    this.chart?.destroy(); this.chart = null;
    let lines = null;
    try {lines = series?.map((states, i) => ({name: letters ? this.word('기록 ' + 'AB'[i], 'Record ' + 'AB'[i]) : '', tone: letters ? 'ab'[i] : graph.id, points: recordPoints(picked[i], states, graph)}));}
    catch { /* a record without its states */ }
    if (!lines) {
      this.chartHost.replaceChildren(el('div', {class: 'adt-empty', role: 'alert'}, el('p', {text: this.word('기록 상세 불러오기 실패', 'Record not loaded')}),
        this.kit.button(this.word('다시 시도', 'Try again'), () => void this.draw(), {icon: 'undo'})));
      return;
    }
    const chart = this.chart = flightChart({document: this.document, label: this.word(graph.ko, graph.en), unit: graph.unit, digits: graph.digits, zero: graph.zero,
      timeLabel: this.word('경과 시간', 'Elapsed time'), onCursor: at => chart.setCursor(at)});
    this.chartHost.replaceChildren(chart.root);
    chart.draw(lines);
  }
  paintTable() {
    const {el} = this, picked = this.picked, two = picked.length > 1;
    const cell = (run, read, write) => {const value = read(run); return el('td', {text: finite(value) ? write(value) : ''});};
    this.table.replaceChildren(
      el('thead', {}, el('tr', {}, el('th', {scope: 'col', text: this.word('항목', 'Item')}), ...(two ? ['A', 'B'].map(letter => el('th', {scope: 'col', text: this.word('기록 ' + letter, 'Record ' + letter)}))
        : [el('th', {scope: 'col', text: this.word('기록', 'Record')})]), two ? el('th', {scope: 'col', text: this.word('차이', 'Difference')}) : null)),
      el('tbody', {}, el('tr', {}, el('th', {scope: 'row', text: this.word('비행체', 'Aircraft')}), ...picked.map(run => el('td', {text: this.aircraft(run).name})), two ? el('td') : null),
        el('tr', {}, el('th', {scope: 'row', text: this.word('비행 모델', 'Flight model')}), ...picked.map(run => el('td', {text: this.model(run)})), two ? el('td') : null),
        ...NUMBERS.map(([ko, en, read, write, differ]) => {
          const values = picked.map(read);
          return el('tr', {}, el('th', {scope: 'row', text: this.word(ko, en)}), ...picked.map(run => cell(run, read, write)),
            two ? el('td', {text: values.every(finite) ? differ(...values) : ''}) : null);
        })));
  }
  async replay() {
    const run = this.picked[0];
    if (!run || this.playing || this.busy()) return this.paintBar();
    this.playing = true; this.say(''); this.paintBar();
    try {await this.onReplay(run, {...this.aircraft(run), route: this.route(run)});}
    catch (error) {this.say(error?.message || this.word('다시 보기 실패', 'Replay not opened'), null, 'danger');}
    finally {this.playing = false; this.paintBar();}
  }
}
