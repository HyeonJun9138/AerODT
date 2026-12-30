// The panel 운항 of a running day: how the day stands, its aircraft, its vertiports and what the control (PSU) is doing,
// and in their place the aircraft or the vertiport that was chosen. Its parts are those of 실시간 모니터링 (AircraftCard,
// PortBoard); its values are the answers of the running day.
import {buildElement, updateAttribute, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {button, empty, enable, line, searchField, segmented, sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {occupancyFrom} from '../../../../../platform/web/vertiport_occupancy.js';
import {resourcesOf} from '../../../../../platform/web/vertiport_operations.js';
import {entitySpeed} from '../../../../../platform/web/entity_details.js';
import {AircraftCard, aircraftType} from '../integrated_operations/aircraft_card.js';
import {PortBoard, flightRow} from '../integrated_operations/port_board.js';
import {phaseWord} from '../integrated_operations/watch_words.js';
import {useSheet} from '../integrated_operations/watch_sheet.js';
import {roomForPanel} from '../integrated_operations/watch_side.js';
import {shares} from '../analysis/result_charts.js';
import {describePilotDecision, reportedArrivalOrder} from './pilot_decision.js';
import {regionStatus} from './psu_monitor.js';
import {readValue} from '../../../../../platform/web/decision_flow.js';

const count = value => Number(value ?? 0).toLocaleString('ko-KR');
const clock = seconds => Number.isFinite(seconds) ? [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60].map(n => String(n).padStart(2, '0')).join(':') : '';
const span = seconds => seconds < 60 ? `${Math.round(seconds)}초` : `${Math.floor(seconds / 60)}분`;
const GROUND = new Set(['parked', 'gate_out', 'gate_in', 'charge']);
const STAGES = [['지상 이동', ['gate_out', 'gate_in']], ['이륙, 순항 전환', ['takeoff', 'climb']], ['순항', ['cruise']], ['공중 대기', ['hold', 'hold_exit', 'hold_return']], ['착륙 전환, 착륙', ['descent', 'landing']]];
const PAGE = 80;
// The stages of a hold are one word here; the rest are those of the monitored day.
const stage = phase => phase === 'charge' ? '충전 중' : phaseWord(['hold_exit', 'hold_return'].includes(phase) ? 'hold' : phase, false) || '';
const plainRule = text => String(text).replace(/게이트|GATE/g, '주기장').replace(/패드/g, 'FATO');
const plainId = id => String(id ?? '').replace(/^scenario:/, '');

export class RunningPanel {
  // api: {pilots(), aircraft(id), deck(id), schedule(id), record(id), offers(), rules()}. globe(): the map.
  // focus: {aircraft(id), deck(id)} go there. follow(on), cockpit(): the camera of the chosen aircraft. fly(id): by hand.
  // rules(): the page of the rules. visit(id): into the terminal building of a vertiport, visitHeld(): why not just now, or ''.
  constructor({document, stage: host, window = globalThis.window, api, globe, focus, follow = () => {}, following = () => false, cockpit = () => {}, cockpitReady = () => false,
    fly = () => {}, rules = null, folds = [], visit = null, visitHeld = () => '', groundAt = () => null, onOpen = () => {}, onLeave = () => {}, notify = () => {}}) {
    useSheet(document);
    Object.assign(this, {document, api, globe, focus, following, cockpitReady, fly, visit, visitHeld, groundAt, onLeave, notify, tab: 'now', view: 'now', stamps: {}, read: {}, port: ''});
    const el = this.el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
    this.panel = sidePanel(document, host, {id: 'day-run-panel', title: '운항 현황', value: 'now', open: roomForPanel(window),
      tabs: [{id: 'now', label: '현황'}, {id: 'fleet', label: '기체'}, {id: 'ports', label: '버티포트'}, {id: 'control', label: '관제'}],
      onTab: id => {this.tab = id; this.show(id);}, onToggle: on => {onOpen(on); if (on) this.tick();}});
    this.panel.root.setAttribute('data-map-cover', '');
    this.back = button(document, {label: '운항 현황', icon: 'back', kind: 'bare', title: '목록으로', press: () => this.leave()});
    this.back.classList.add('ops-back'); this.back.hidden = true; this.panel.head.prepend(this.back);
    // What is asked for only sometimes; the two common ones come from the page (주변 교통, 카메라).
    this.facts = el('div', {class: 'day-facts'});
    this.card = new AircraftCard(document, {onFollow: on => on ? this.focus.aircraft(this.chosen.aircraft) : follow(false), onCockpit: cockpit, onPort: id => id && this.openPort(id),
      folds: [{id: 'pilot', label: '조종사 판단', open: body => {body.append(this.facts); this.paintFacts();}}, ...folds]});
    this.hand = button(document, {label: '직접 조종', icon: 'cursor', title: '이 기체를 직접 조종', press: () => this.fly(this.chosen.aircraft)});
    this.card.actions.append(this.hand);
    this.reason = el('p', {class: 'day-note', role: 'status'}); this.card.readings.after(this.reason);
    this.board = new PortBoard(document, {onAircraft: id => this.openAircraft(id)});
    this.pages = {now: this.buildNow(), fleet: this.buildFleet(), ports: this.buildPorts(), control: this.buildControl(rules), card: this.card.root, board: this.board.root};
    this.panel.body.append(...Object.values(this.pages));
    this.show('now');
    this.timer = setInterval(() => this.tick(), 700);
  }
  get isOpen() {return this.panel.isOpen;}
  show(view) {
    const chosen = view === 'card' || view === 'board', {panel} = this;
    if (this.view === 'card' && view !== 'card') this.card.close();
    if (this.view !== view) panel.body.scrollTop = 0;
    this.view = view; updateAttribute(panel.root, 'data-view', view);
    for (const [name, page] of Object.entries(this.pages)) page.hidden = name !== view;
    panel.tabs.root.parentElement.hidden = chosen; this.back.hidden = !chosen;
    panel.head.querySelector('.adt-panel__title').hidden = chosen;
    if (!chosen) panel.tabs.set(view);
    this.stamps = {}; this.tick();
  }
  leave() {const {chosen} = this; this.chosen = null; this.show(this.tab); this.onLeave(chosen);}

  // ---- what the day answers ---------------------------------------------------
  // Asked at most every `every` ms, one at a time; what came last stays until the next has come.
  ask(name, every, call) {
    const held = this.read[name] ??= {value: null, at: -Infinity, pending: false}, now = performance.now();
    if (!held.pending && now - held.at >= every) {
      held.pending = true; held.at = now;
      Promise.resolve().then(call).then(value => {held.value = value; if (!this.gone) this.paint();}, () => {}).finally(() => {held.pending = false;});
    }
    return held.value;
  }
  setStatus(status) {this.status = status; if (this.isOpen) this.paint();}
  setWhole(whole) {this.whole = whole; this.stamps = {};}
  setDecks(decks, environment) {this.decks = decks; this.environment = environment; this.region = null; this.offered = null;}
  regionNow() {return this.region ??= this.decks ? regionStatus(this.decks, this.environment) : null;}
  portName(id) {return this.regionNow()?.byId.get(id)?.name ?? this.globe()?.vertiportLayer?.records?.get(id)?.name ?? id ?? '';}
  tick() {if (this.gone || !this.isOpen || !this.status || this.document.hidden) return; this.paint();}
  paint() {
    if (!this.status) return;
    ({now: () => this.paintNow(), fleet: () => this.paintFleet(), ports: () => this.paintPorts(), control: () => this.paintControl(), card: () => this.paintCard(), board: () => this.paintBoard()})[this.view]?.();
  }
  fleet() {return this.ask('pilots', 2500, () => this.api.pilots())?.aircraft ?? null;}

  // ---- 현황 ---------------------------------------------------------------------
  buildNow() {
    const {el} = this, number = (label, unit) => {const value = el('span', {text: '–'}); return {value, root: el('div', {class: 'adt-num'}, el('span', {class: 'adt-num__label', text: label}), el('b', {}, value, el('small', {text: unit})))};};
    this.numbers = {departed: number('출발', '편'), arrived: number('도착', '편'), people: number('탑승객', '명')};
    this.stages = STAGES.map(([label]) => {const value = el('b'), bar = el('i'); return {value, bar, root: el('div', {class: 'ops-bar'}, el('span', {text: label}), el('span', {class: 'ops-bar__track'}, bar), value)};});
    this.flying = el('span'); this.trouble = el('div', {class: 'ops-list'}); this.troubles = el('span');
    this.troubleBox = el('section', {}, el('h3', {text: '확인할 기체'}, this.troubles), this.trouble);
    this.busy = el('div'); this.busySection = el('section', {}, el('h3', {text: '대기가 많은 버티포트'}), this.busy);
    return el('div', {class: 'ops-page'}, el('div', {class: 'ops-readings'}, ...Object.values(this.numbers).map(item => item.root)),
      this.troubleBox, el('section', {}, el('h3', {text: '운항 중인 기체'}, this.flying), el('div', {class: 'ops-bars'}, ...this.stages.map(item => item.root))), this.busySection);
  }
  paintNow() {
    const {status} = this, rows = this.fleet() ?? [], failed = status.pilot_failure;
    updateReadout(this.numbers.departed.value, count(status.flights_departed ?? (status.flights_completed ?? 0) + (status.active ?? 0)));
    updateReadout(this.numbers.arrived.value, count(status.flights_completed)); updateReadout(this.numbers.people.value, count(status.passengers_carried));
    const counts = STAGES.map(([, phases]) => rows.filter(row => phases.includes(row.phase)).length), most = Math.max(1, ...counts);
    updateReadout(this.flying, `${count(counts.reduce((sum, value) => sum + value, 0))}대`);
    this.stages.forEach((item, index) => {updateReadout(item.value, String(counts[index])); item.bar.style.setProperty('--share', Math.round(100 * counts[index] / most) + '%');});
    const alerts = (this.regionNow()?.rows ?? []).filter(row => row.alert), list = [
      ...(failed ? [{id: failed.aircraft_id, title: `${this.portName(failed.origin)} → ${this.portName(failed.destination)}`, meta: failed.flight_id, status: '비행 오류', tone: 'danger', note: clock(failed.time_s)}] : []),
      ...alerts.filter(row => row.aircraft_id !== failed?.aircraft_id).slice(0, 6).map(row => ({id: row.aircraft_id, title: `${this.portName(row.origin)} → ${this.portName(row.destination ?? row.port)}`, meta: row.risk || row.reason || row.flight_id, status: row.title, tone: 'caution'}))];
    this.troubleBox.hidden = !list.length; updateReadout(this.troubles, `${count(alerts.length + (failed && !alerts.some(row => row.aircraft_id === failed.aircraft_id) ? 1 : 0))}대`);
    this.fill(this.trouble, 'trouble', list);
    const ports = (this.regionNow()?.ports ?? []).filter(port => port.wait > 0).slice(0, 5), stamp = ports.map(port => port.id + port.wait).join();
    this.busySection.hidden = !ports.length;
    if (this.stamps.busy !== stamp) {this.stamps.busy = stamp; this.busy.replaceChildren(shares(this.document, {label: '대기가 많은 버티포트', onPick: id => this.openPort(id), rows: ports.map(port => ({id: port.id, label: port.name, value: port.wait, text: `${port.wait}대`}))}).root);}
  }
  // A list of aircraft is only made anew when it says something else.
  fill(host, name, rows, none = '') {
    const stamp = rows.map(row => Object.values(row).join()).join('|') || none;
    if (this.stamps[name] === stamp) return;
    this.stamps[name] = stamp;
    const held = this.document.activeElement?.closest?.('.ops-row')?.dataset.id;
    host.replaceChildren(...(rows.length ? rows.map(row => flightRow(this.document, {...row, aircraft: row.id}, id => this.openAircraft(id))) : none ? [empty(this.document, none)] : []));
    if (held) [...host.children].find(node => node.dataset?.id === held)?.focus({preventScroll: true});
  }

  // ---- 기체 ---------------------------------------------------------------------
  buildFleet() {
    this.query = searchField(this.document, {label: '편명, 기체, 버티포트', onInput: () => {this.most = PAGE; this.paint();}}); this.list = this.el('div', {class: 'ops-list'}); this.most = PAGE;
    this.kind = segmented(this.document, {items: [{id: 'air', label: '비행 중'}, {id: 'parked', label: '주기장'}, {id: 'hand', label: '조종 가능'}], value: 'air', full: true, label: '기체 구분', onChange: id => {this.kind.value = id; this.most = PAGE; this.stamps.fleet = null; this.paint();}});
    this.panel.body.addEventListener('scroll', () => {const {scrollTop, clientHeight, scrollHeight} = this.panel.body; if (this.view === 'fleet' && scrollTop + clientHeight > scrollHeight - 200 && this.more > this.most) {this.most += PAGE; this.paint();}}, {passive: true});
    return this.el('div', {class: 'ops-page'}, this.query.root, this.kind.root, this.list);
  }
  // The control answers only for the aircraft that are under way: those that stand are read from the map.
  standing(rows) {
    const busy = new Set(rows.filter(row => row.phase !== 'parked' && row.phase !== 'charge').map(row => row.aircraft_id)), at = new Map((this.decks?.vertiports ?? this.decks?.decks ?? []).flatMap(deck => (deck.stands ?? deck.gates ?? []).map(stand => [stand.aircraft_id, deck.id])));
    return [...(this.globe()?.items?.values() ?? [])].map(item => item.entity).filter(entity => entity?.source === 'scenario').map(entity => ({aircraft_id: plainId(entity.entity_id), phase: entity.flight_phase, battery_pct: entity.battery_pct, vertiport: entity.vertiport_id ?? at.get(plainId(entity.entity_id))}))
      .filter(row => !busy.has(row.aircraft_id) && (row.phase === 'parked' || row.phase === 'charge'));
  }
  offers() {return this.ask('offers', 5000, () => this.api.offers())?.flights ?? null;}
  paintFleet() {
    const rows = this.fleet(), kind = this.kind.value, words = this.query.value.trim().toLowerCase(), offers = kind === 'hand' ? this.offers() : null;
    if (!rows || kind === 'hand' && !offers) return this.fill(this.list, 'fleet', [], '불러오는 중');
    const route = row => row.origin && row.destination ? `${this.portName(row.origin)} → ${this.portName(row.destination)}` : this.portName(row.vertiport ?? row.origin);
    const ready = new Map((offers ?? []).map(row => [row.aircraft_id, row]));
    const shown = kind === 'hand' ? [...ready.values()].map(row => ({...rows.find(one => one.aircraft_id === row.aircraft_id), ...row})) : kind === 'parked' ? this.standing(rows) : rows.filter(row => row.phase !== 'parked' && row.phase !== 'charge');
    const list = shown.filter(row => !words || [row.aircraft_id, row.flight_id, route(row)].join(' ').toLowerCase().includes(words)).sort((a, b) => String(a.aircraft_id).localeCompare(String(b.aircraft_id)));
    this.more = list.length;
    this.fill(this.list, 'fleet', list.slice(0, this.most).map(row => ({id: row.aircraft_id, title: kind === 'parked' ? row.aircraft_id : row.flight_id || row.aircraft_id, meta: route(row),
      status: kind === 'hand' ? `${clock(row.departure_s ?? row.off_block_s)} 출발` : row.pilot_failed ? '비행 오류' : stage(row.phase), tone: row.pilot_failed ? 'danger' : String(row.phase).startsWith('hold') ? 'caution' : kind === 'parked' ? 'idle' : '',
      note: Number.isFinite(row.battery_pct) ? Math.round(row.battery_pct) + '%' : ''})), kind === 'hand' ? '지금 조종 가능한 기체 없음' : '해당 기체 없음');
  }

  // ---- 버티포트 -------------------------------------------------------------------
  buildPorts() {this.portList = this.el('div', {class: 'ops-list'}); return this.el('div', {class: 'ops-page'}, this.portList);}
  paintPorts() {
    const ports = this.regionNow()?.ports.filter(port => port.deck) ?? null;
    const rows = (ports ?? []).map(({id, name, deck, wait}) => ({id, title: name, meta: `주기 ${deck.standing ?? 0}대, 도착 중 ${deck.inbound ?? 0}대, 출발 중 ${deck.outbound ?? 0}대`, status: wait ? `대기 ${wait}대` : '', tone: wait ? 'caution' : ''}));
    const stamp = rows.map(row => Object.values(row).join()).join('|') || String(Boolean(ports));
    if (this.stamps.ports === stamp) return;
    this.stamps.ports = stamp;
    const held = this.document.activeElement?.closest?.('.ops-row')?.dataset.id;
    this.portList.replaceChildren(...(rows.length ? rows.map(row => flightRow(this.document, {...row, aircraft: row.id}, id => this.openPort(id))) : [empty(this.document, ports ? '버티포트 없음' : '불러오는 중')]));
    if (held) [...this.portList.children].find(node => node.dataset?.id === held)?.focus({preventScroll: true});
  }

  // ---- 관제 ---------------------------------------------------------------------
  buildControl(rules) {
    const {el, document} = this;
    this.waits = segmented(document, {items: [{id: 'air', label: '공중 대기'}, {id: 'ground', label: '지상 대기'}, {id: 'approach', label: '접근'}, {id: 'alert', label: '주의'}], value: 'air', full: true, label: '관제 상태', onChange: id => {this.waits.value = id; this.stamps.waits = null; this.paint();}});
    this.waitList = el('div', {class: 'ops-list'}); this.ruleBox = el('div', {class: 'day-rules'});
    const fold = el('details', {class: 'ops-fold'}, el('summary', {}, el('span', {text: '적용 중인 관제 규칙'})), el('div', {class: 'ops-fold__body'}, this.ruleBox, rules ? button(document, {label: '관제 규칙 열기', size: 's', press: rules}) : null));
    fold.addEventListener('toggle', () => {if (fold.open) void this.paintRules();});
    return el('div', {class: 'ops-page'}, this.waits.root, this.waitList, fold);
  }
  paintControl() {
    const region = this.regionNow();
    if (!region) return this.fill(this.waitList, 'waits', [], '불러오는 중');
    const has = {air: row => row.wait === 'air', ground: row => row.wait === 'ground', approach: row => row.approach, alert: row => row.alert}, labels = {air: '공중 대기', ground: '지상 대기', approach: '접근', alert: '주의'};
    for (const node of this.waits.root.querySelectorAll('button')) {
      const {id} = node.dataset; updateReadout(node.querySelector('span'), `${labels[id]} ${region.rows.filter(has[id]).length}`);
    }
    const kind = this.waits.value, rows = region.rows.filter(has[kind]);
    this.fill(this.waitList, 'waits', rows.slice(0, PAGE).map(row => ({id: row.aircraft_id, title: `${row.flight_id ?? row.aircraft_id}, ${this.portName(row.port)}`, meta: row.risk || row.reason || '',
      status: row.order ? `${row.arrival?.fato ?? ''} ${row.order}번째`.trim() : row.title, tone: row.alert ? 'caution' : '', note: Number.isFinite(row.elapsed) && row.elapsed > 0 ? span(row.elapsed) : ''})), {air: '공중 대기 없음', ground: '지상 대기 없음', approach: '접근 중인 기체 없음', alert: '주의할 기체 없음'}[kind]);
  }
  async paintRules() {
    if (this.ruled) return;
    this.ruled = true;
    try {
      const answer = await this.api.rules(), values = answer.values ?? {};
      this.ruleBox.replaceChildren(...(answer.charts ?? []).map(chart => {
        const rows = (chart.parameters ?? []).map(item => line(this.document, plainRule(item.label ?? item.name), this.el('b', {text: plainRule(readValue(item, values[item.name] ?? values[item.id] ?? item.value ?? item.default))})));
        return rows.length ? this.el('section', {}, this.el('h3', {text: chart.name}), ...rows) : null;
      }).filter(Boolean));
    } catch {this.ruled = false; this.ruleBox.replaceChildren(empty(this.document, '관제 규칙 수신 실패'));}
  }

  // ---- one aircraft ----------------------------------------------------------------
  // From a list: the camera goes there, and the map says that it was chosen (select).
  openAircraft(id) {this.focus.aircraft(id); this.select(id);}
  // The map says which aircraft is chosen, or that none is.
  select(id) {
    const plain = id ? plainId(id) : null;
    if (!plain) {if (this.chosen?.aircraft) {this.chosen = null; if (this.view === 'card') this.show(this.tab);} return;}
    if (this.chosen?.aircraft === plain) return;
    this.chosen = {aircraft: plain}; delete this.read.aircraft;
    this.show('card'); this.panel.open(); this.paint();
  }
  entity() {return this.globe()?.items?.get('scenario:' + this.chosen?.aircraft)?.entity ?? null;}
  paintCard() {
    const id = this.chosen?.aircraft;
    if (!id) return;
    const detail = this.ask('aircraft', 1500, async () => {const answer = await this.api.aircraft(id); return this.chosen?.aircraft === id ? answer : this.read.aircraft?.value;}), offers = this.offers(), entity = this.entity();
    const state = detail?.state?.aircraft_id === id ? detail.state : null, flight = state ? detail.flight : null, pace = state?.adherence, asset = entity?.visual_asset_id;
    const under = Boolean(state?.flight_id), port = (key, name) => ({id: key, name: name || this.portName(key)});
    const height = entity ? Number(entity.altitude_m) - Number(this.groundAt(entity.longitude_deg, entity.latitude_deg) ?? NaN) : NaN;
    const phase = entity?.flight_phase ?? state?.phase, battery = entity?.battery_pct ?? state?.battery_pct, parked = phase === 'parked' || phase === 'charge';
    this.decision = state ? describePilotDecision(detail) : null;
    const late = Number.isFinite(pace?.delay_s) ? Math.round(pace.delay_s / 60) : 0, left = pace?.remaining_s, order = state && reportedArrivalOrder(state, detail.clearance ?? state.clearance);
    // Under way the flight is what it is called by, as on the map and in the lists.
    const flies = under && !parked;
    this.card.set({id, name: flies ? state.flight_id : id, type: aircraftType(asset), picture: this.globe()?.entityScene?.assets?.get(asset)?.thumbnail ?? null, flight: flies ? id : state?.flight_id ?? (state?.stand ? `${this.portName(state.vertiport)}, 주기장 ${state.stand}` : ''),
      phase: state?.pilot_failed ? '비행 오류' : stage(phase), tone: state?.pilot_failed ? 'danger' : String(phase).startsWith('hold') ? 'caution' : parked ? 'idle' : 'info',
      from: under ? {...port(state.origin, flight?.origin_name), time: clock(flight?.departure_s ?? flight?.off_block_s)} : null, to: under ? {...port(state.destination, flight?.destination_name), time: clock(flight?.arrival_s ?? flight?.touchdown_s)} : null,
      progress: pace?.progress, left: under && Number.isFinite(left) && left > 0 ? `${Math.max(1, Math.round(left / 60))}분 남음` : '',
      readings: [!GROUND.has(phase) && Number.isFinite(height) ? {id: 'height', label: '고도', value: Math.max(0, Math.round(height)), unit: 'm'} : null,
        !parked && entity ? {id: 'speed', label: '속도', value: Math.round((entitySpeed(entity) ?? 0) * 3.6), unit: 'km/h'} : null,
        Number.isFinite(battery) ? {id: 'battery', label: '배터리', value: Math.round(battery), unit: '%', level: battery < 20 ? 'critical' : battery < 30 ? 'caution' : null} : null,
        Number.isFinite(state?.on_board ?? state?.passengers) ? {id: 'people', label: '탑승객', value: `${state.on_board ?? state.passengers}${state.seats ? ' / ' + state.seats : ''}`, unit: '명'} : null,
        order ? {id: 'order', label: '착륙 순서', value: order, unit: '번째'} : null,
        late >= 1 ? {id: 'late', label: '지연', value: late, unit: '분', level: late >= 5 ? 'caution' : null} : null],
      following: this.following(), cockpit: this.cockpitReady() ? true : parked ? '주기 중' : '조종석 없는 기체'});
    const {decision} = this, words = state?.pilot_failed ? '조종사 실행 오류' : decision?.waiting ? [decision.title, decision.reason, state.hold_seconds > 0 ? span(state.hold_seconds) : ''].filter(Boolean).join(', ') : '';
    this.reason.hidden = !words; updateReadout(this.reason, words);
    const offered = offers?.some(row => row.aircraft_id === id);
    this.hand.hidden = !offered && !parked; enable(this.hand, Boolean(offered) && !this.status?.manual_aircraft, this.status?.manual_aircraft ? '다른 기체 직접 조종 중' : '주기장에서만, 출발 45분 전부터');
    this.paintFacts();
  }
  paintFacts() {
    if (!this.facts.isConnected || !this.decision) return;
    const rows = [['판단', this.decision.title], ['까닭', this.decision.reason], ['근거', this.decision.source], ...this.decision.fields.map(item => [item.label, item.value])].filter(([, value]) => value);
    const stamp = JSON.stringify(rows);
    if (this.stamps.facts === stamp && this.facts.childElementCount) return;
    this.stamps.facts = stamp; this.facts.replaceChildren(...rows.map(([label, value]) => line(this.document, plainRule(label), this.el('b', {text: plainRule(value)}))));
  }

  // ---- one vertiport -----------------------------------------------------------------
  async openPort(id, {pressed = false} = {}) {
    const chosen = this.chosen = {port: id, record: null};
    delete this.read.deck; delete this.read.schedule;
    this.show('board'); this.panel.open();
    if (!pressed) void this.focus.deck(id);
    chosen.record = await Promise.resolve(this.api.record(id)).catch(() => null);
    if (this.chosen === chosen) this.paint();
  }
  paintBoard() {
    const {chosen} = this, id = chosen?.port;
    if (!id) return;
    const own = async call => {const value = await call(); return this.chosen === chosen ? value : null;};
    const live = this.ask('deck', 2500, () => own(() => this.api.deck(id))), plan = this.ask('schedule', 6000, () => own(() => this.api.schedule(id))), now = this.status.time_s;
    if (this.boardName !== id) {this.boardName = id; this.panel.root.setAttribute('aria-label', this.portName(id));}
    const rows = side => (plan?.movements ?? []).filter(row => row.direction === side && (side === 'arrival' ? row.ata_s : row.atd_s) == null && row.time_s > now - 3600).sort((a, b) => a.time_s - b.time_s).slice(0, 40)
      .map(row => ({id: row.flight_id + side, time: clock(row.time_s), place: row.counterpart_name ?? this.portName(row.counterpart), flight: [row.flight_id, row.fato, row.gate].filter(Boolean).join(', '), status: row.status_text ?? '', tone: '', aircraft: row.aircraft_id}));
    this.board.set({id, name: chosen.record?.name ?? this.portName(id), record: chosen.record, states: live && chosen.record ? occupancyFrom(live, resourcesOf(chosen.record)) : null,
      arrivals: rows('arrival'), departures: rows('departure'), visit: this.visit && chosen.record?.layout?.terminal?.plan ? () => this.visit(id) : null, visitHeld: this.visitHeld()});
  }
  destroy() {this.gone = true; clearInterval(this.timer); this.card.close(); this.panel.destroy();}
}
