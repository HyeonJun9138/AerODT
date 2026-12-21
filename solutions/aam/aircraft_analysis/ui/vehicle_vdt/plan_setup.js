// 계획 비행 on the flight desk (2026-12-17): the aircraft, how it is flown, where from and to and how many are
// aboard, on one page beside what that flight is expected to be. It is laid out as the model page is (the
// aircraft's card on the left, the cards of its settings on the right) so that the single flight reads the same
// whichever way it is flown. The page starts nothing: the bar's 시뮬레이션 시작 hands `request()` to the map,
// which saves the plan, flies it and stands it on the map in one pass.
import {buildSvg} from '../../../../../platform/web/dom_builder.js';
import {STAGE_COLORS, clock, metres} from '../../../../../platform/web/flight_plan.js';
import {aircraftFor, flies} from '../../../integrated_operations/ui/planning/single_flight_aircraft.js';
import {aircraftPortrait} from './aircraft_portrait.js';

// What this browser last chose, as a convenience of this browser only.
const DRAFT_KEY = 'aerodt.single.plan.v1';
const FORECAST_DELAY_MS = 220;
// The stages of a flight in a few words each, as the replay's own bar names them.
const STAGE_NAMES = {gate_out: '출발 지상이동', takeoff: '수직 이륙', climb: '상승 전환', cruise: '순항',
  descent: '강하 전환', landing: '수직 착륙', gate_in: '도착 지상이동'};
export const CONTROL_MODES = [
  {id: 'autopilot', name: '자동 비행', name_en: 'Automatic', tip: '계획 항로 자동 비행, 기록 재생'},
  {id: 'manual', name: '수동 비행', name_en: 'Manual', tip: '출발 게이트 조종석에서 직접 조종, 항로는 참고선'},
];

// The arrivals a departure is joined to, as the server worked out (the same reading as the map's own panel).
const arrivalsOf = (options, from) => {
  const names = new Map((options?.vertiports ?? []).map(port => [port.id, port.name ?? port.id]));
  return (options?.reachable?.[from] ?? []).map(id => ({id, name: names.get(id) ?? id}));
};
const departuresOf = options => (options?.vertiports ?? []).filter(port => arrivalsOf(options, port.id).length)
  .map(port => ({id: port.id, name: port.name ?? port.id}));

// The request the planned flight is asked with, or the reason it cannot be asked yet.
export function planRequest(aircraft, draft, options) {
  if (!aircraft?.plan) return {problem: '계획 비행 기체를 선택하세요.'};
  const from = draft.from, to = draft.to;
  if (!from || !arrivalsOf(options, from).some(port => port.id === to)) return {problem: '출발지와 도착지를 선택하세요.'};
  const seats = Number.isFinite(aircraft.capacity) ? aircraft.capacity : 4;
  const passengers = Number(draft.passengers);
  if (!Number.isInteger(passengers) || passengers < 0 || passengers > seats) {
    return {problem: `탑승객은 0명부터 ${seats}명까지 입력하세요.`, field: 'passengers'};
  }
  return {request: {visual_asset_id: aircraft.plan, from_vertiport: from, to_vertiport: to, passengers,
    ...(draft.control_mode === 'manual' ? {control_mode: 'manual'} : {})}};
}

// The plan's own path, north up, with its two ends lettered. Null when the plan has no path to draw.
export function routeSketch(document, plan, {width = 560, height = 190} = {}) {
  const points = [];
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const leg of plan?.legs ?? []) for (const point of leg.path ?? []) {
    const lon = point?.[0], lat = point?.[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lon === points.at(-1)?.[0] && lat === points.at(-1)?.[1]) continue;
    west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
    points.push([lon, lat]);
  }
  if (points.length < 2) return null;
  const midX = (west + east) / 2, midY = (south + north) / 2, cos = Math.cos(midY * Math.PI / 180);
  const scale = Math.min((width - 96) / Math.max(1e-9, (east - west) * cos), (height - 72) / Math.max(1e-9, north - south));
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const place = ([lon, lat]) => [Number((width / 2 + (lon - midX) * cos * scale).toFixed(1)), Number((height / 2 - (lat - midY) * scale).toFixed(1))];
  const route = points.map(place);
  const svg = (tag, props, ...children) => buildSvg(document, tag, props, ...children);
  const end = ([x, y], letter, name, tone) => {
    const left = x > width / 2;
    return svg('g', {class: 'fs-plan__end', 'data-tone': tone},
      svg('circle', {cx: x, cy: y, r: 11}), svg('text', {x, y: y + 4.5, 'text-anchor': 'middle', class: 'fs-plan__letter', text: letter}),
      svg('text', {x: x + (left ? -17 : 17), y: y + 4.5, 'text-anchor': left ? 'end' : 'start', class: 'fs-plan__place', text: name ?? ''}));
  };
  return svg('svg', {class: 'fs-plan__sketch', viewBox: `0 0 ${width} ${height}`, role: 'img',
    'aria-label': `계획 항로, 위쪽이 북쪽, ${plan.departure?.name ?? ''} 출발, ${plan.arrival?.name ?? ''} 도착`},
    svg('polyline', {points: route.map(point => point.join(',')).join(' '), fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round'}),
    end(route[0], 'A', plan.departure?.name, 'from'), end(route.at(-1), 'B', plan.arrival?.name, 'to'),
    svg('path', {class: 'fs-plan__north', d: `M${width - 20} 14 l5 13 -5 -3 -5 3Z`}),
    svg('text', {x: width - 20, y: 42, 'text-anchor': 'middle', class: 'fs-plan__north', text: 'N'}));
}

export class PlanSetup {
  // `service`: {aircraft(signal), options(), preview(request)} from the map; `choice`: the aircraft chosen there.
  constructor({kit, window, service, choice = null, onChange = () => {}}) {
    Object.assign(this, {kit, window, service, onChange});
    this.document = kit.document;
    this.list = []; this.options = null; this.sequence = 0; this.timer = null;
    this.draft = {control_mode: 'autopilot', from: null, to: null, passengers: null, ...this.saved(), key: null};
    if (!CONTROL_MODES.some(mode => mode.id === this.draft.control_mode)) this.draft.control_mode = 'autopilot';
    this.choose(choice);
  }

  saved() {
    try {
      const raw = JSON.parse(this.window.localStorage?.getItem(DRAFT_KEY) ?? 'null');
      return raw && typeof raw === 'object' ? {control_mode: raw.control_mode, from: raw.from, to: raw.to, passengers: raw.passengers} : {};
    } catch {return {};}
  }
  keep() {
    const {control_mode, from, to, passengers} = this.draft;
    try {this.window.localStorage?.setItem(DRAFT_KEY, JSON.stringify({control_mode, from, to, passengers}));} catch { /* not kept */ }
  }
  // The aircraft chosen on the map's panel, taken when the page is opened for it.
  choose(choice) {
    if (!choice?.key) return;
    this.draft.key = choice.key;
    if (this.list.length && this.root?.isConnected) this.paint();
  }
  get offered() {return this.list.filter(row => flies(row, 'plan'));}
  get aircraft() {return aircraftFor(this.offered, {key: this.draft.key}, 'plan');}
  get ready() {return Boolean(this.options && this.aircraft && departuresOf(this.options).length);}
  get english() {return this.kit.english;}

  render() {
    this.leave();
    this.abort = new this.window.AbortController();
    const kit = this.kit;
    const root = this.root = kit.el('section', 'vdt-model fs-plan');
    root.setAttribute('aria-label', '비행 조건');
    this.content = kit.el('div', 'vdt-content');
    root.append(this.content);
    if (this.options && this.list.length) this.paint();
    else {
      const waiting = kit.el('p', 'adt-empty', '기체와 항로 불러오는 중…');
      waiting.setAttribute('role', 'status');
      this.content.append(waiting);
    }
    void this.load();
    return root;
  }
  // The catalogue is read again each time the page is shown: a route drawn meanwhile is offered at once.
  async load() {
    const {signal} = this.abort;
    try {
      const [list, options] = await Promise.all([this.service.aircraft(signal), this.service.options()]);
      if (signal.aborted) return;
      this.list = Array.isArray(list) ? list : []; this.options = options;
    } catch {
      if (signal.aborted || this.options) return;
      const kit = this.kit, note = kit.el('p', 'adt-empty', '기체와 항로를 불러오지 못했습니다.');
      note.setAttribute('role', 'alert');
      this.content.replaceChildren(note, kit.button('다시 불러오기', () => this.load(), {icon: 'undo'}));
      return;
    }
    this.paint();
    this.onChange();
  }
  leave() {
    this.abort?.abort();
    if (this.timer !== null) this.window.clearTimeout(this.timer);
    this.timer = null; this.sequence += 1;
  }

  // --- the page --------------------------------------------------------------------------------------------
  paint() {
    const kit = this.kit, aircraft = this.aircraft, departures = departuresOf(this.options);
    if (!aircraft || !departures.length) {
      const text = aircraft ? '운항 설계에서 두 버티포트를 잇는 항로를 먼저 만들어 주세요.' : '계획 비행 기체가 없습니다.';
      this.content.replaceChildren(kit.el('p', 'adt-empty', text));
      return;
    }
    const draft = this.draft;
    draft.key = aircraft.key;
    if (aircraft.owned) draft.control_mode = 'autopilot';
    if (!departures.some(port => port.id === draft.from)) draft.from = departures[0].id;
    const arrivals = arrivalsOf(this.options, draft.from);
    if (!arrivals.some(port => port.id === draft.to)) draft.to = arrivals[0]?.id ?? null;
    const seats = this.seats(aircraft);
    const wanted = Number.isInteger(draft.passengers) ? draft.passengers : this.options.defaults?.passengers ?? 2;
    draft.passengers = Math.max(0, Math.min(seats, wanted));
    const columns = kit.el('div', 'vdt-columns'), side = kit.el('div', 'vdt-side'), data = kit.el('div', 'vdt-data');
    side.append(this.aircraftCard(aircraft));
    data.append(this.conditionsCard(aircraft), this.forecastCard());
    columns.append(side, data);
    this.content.replaceChildren(columns);
    this.keep();
    this.forecast(0);
  }
  seats(aircraft) {return Number.isFinite(aircraft?.capacity) ? aircraft.capacity : this.options?.aircraft?.[0]?.passenger_capacity ?? 4;}

  selectAircraft(key) {
    if (!this.offered.some(row => row.key === key) || key === this.draft.key) return;
    this.draft.key = key;
    this.paint();
    this.onChange();
    const pressed = this.content.querySelector('.vdt-pick button[aria-pressed=true]') ??
      this.content.querySelector(this.aircraft?.owned ? '[data-plan-field=owned]' : '[data-plan-field=concept]');
    pressed?.focus?.({preventScroll: true});
  }

  // The aircraft is changed here as on the model page: its line-up side by side over its picture.
  aircraftCard(aircraft) {
    const kit = this.kit, card = kit.el('section', 'vdt-aircraft');
    card.dataset.model = aircraft.key;
    const lineUp = this.offered.filter(row => !row.concept && !row.owned);
    const head = kit.el('div', 'vdt-label');
    const pick = kit.seg(lineUp.map(row => ({id: row.key, name: row.name})), aircraft.concept || aircraft.owned ? '' : aircraft.key,
      key => this.selectAircraft(key), this.english ? 'Aircraft' : '비행체');
    pick.className += ' vdt-pick';
    head.append(kit.el('h2', null, this.english ? 'Aircraft' : '비행체'), pick);
    const visual = kit.el('div', 'vdt-visual');
    visual.dataset.state = 'loading';
    this.portrait(visual, aircraft);
    card.append(head, visual);
    for (const [field, label] of [['owned', this.english ? 'My designs' : '내 설계'],
                                 ['concept', this.english ? 'Concept aircraft' : '개념 기체']]) {
      const group = this.offered.filter(row => row[field]);
      if (!group.length) continue;
      const select = kit.select([{id: '', name: label + ' ' + group.length},
        ...group.map(row => ({id: row.key, name: row.name}))],
        aircraft[field] ? aircraft.key : '', key => {
          if (key) this.selectAircraft(key);
          else select.value = this.aircraft[field] ? this.aircraft.key : '';
        }, {label});
      select.dataset.planField = field;
      select.className += ' fs-plan__concept';
      card.append(select);
    }
    card.append(this.specs(aircraft));
    return card;
  }
  // A line-up picture is cut out of its backdrop as the model page's is; a concept airframe keeps its library picture.
  portrait(visual, aircraft) {
    const kit = this.kit;
    const photo = () => {
      if (!visual.isConnected && visual.dataset.state !== 'loading') return;
      const art = kit.el('img');
      art.src = aircraft.preview; art.alt = aircraft.name;
      visual.append(art); visual.dataset.state = 'photo';
    };
    if (!aircraft.preview) {visual.dataset.state = 'photo'; return;}
    if (aircraft.concept || aircraft.owned) {photo(); return;}
    aircraftPortrait(this.document, aircraft.preview, this.abort.signal).then(source => {
      if (this.abort.signal.aborted || visual.childElementCount) return;
      if (!source?.width || !source.height) {photo(); return;}
      // The cut picture may be on the model page already: this card draws its own copy.
      const canvas = kit.el('canvas');
      canvas.width = source.width; canvas.height = source.height;
      canvas.getContext('2d').drawImage(source, 0, 0);
      canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', aircraft.name);
      visual.append(canvas); visual.dataset.state = 'cut';
    }).catch(() => {if (!this.abort.signal.aborted && !visual.childElementCount) photo();});
  }
  specs(aircraft) {
    const kit = this.kit, flight = aircraft.flight ?? {};
    const specs = kit.el('dl', 'vdt-specs');
    for (const [label, value, unit] of [
      ['탑승 정원', this.seats(aircraft), '명'],
      ['로터', Number.isInteger(flight.rotor_count) ? flight.rotor_count : null, '개'],
      ['틸트 구동기', Number.isInteger(flight.tilt_count) ? flight.tilt_count : null, '개'],
    ]) {
      if (value == null) continue;
      const pair = kit.el('div'), dd = kit.el('dd', null, String(value));
      dd.append(kit.el('small', null, ' ' + unit));
      pair.append(kit.el('dt', null, label), dd);
      specs.append(pair);
    }
    const model = aircraft.note ? kit.el('div', 'fs-plan__model') : null;
    if (model) {model.append(kit.el('dt', null, '비행 모델'), kit.el('dd', null, aircraft.note)); specs.append(model);}
    return specs;
  }

  conditionsCard(aircraft) {
    const kit = this.kit, draft = this.draft, card = kit.el('section', 'vdt-card fs-plan__conditions');
    const head = kit.el('header', 'vdt-head'), title = kit.el('h2', 'vdt-section-title', '비행 조건');
    title.prepend(kit.icon('sliders', 18) ?? '');
    head.append(title);
    const supported = aircraft.owned ? CONTROL_MODES.filter(mode => mode.id === 'autopilot') : CONTROL_MODES;
    const modes = kit.seg(supported.map(mode => ({id: mode.id, name: this.english ? mode.name_en : mode.name, tip: mode.tip})),
      draft.control_mode, id => {draft.control_mode = id; this.changed();}, '조종 방식');
    modes.className += ' fs-plan__modes';
    const fromSelect = this.fromSelect = kit.select(departuresOf(this.options), draft.from, id => {
      draft.from = id;
      const arrivals = arrivalsOf(this.options, id);
      if (!arrivals.some(port => port.id === draft.to)) draft.to = arrivals[0]?.id ?? null;
      this.paintArrivals();
      this.changed();
    }, {small: false, label: '출발지'});
    fromSelect.dataset.planField = 'from';
    this.toSelect = kit.select([], '', id => {draft.to = id; this.paintSwap(); this.changed();}, {small: false, label: '도착지'});
    this.toSelect.dataset.planField = 'to';
    this.swap = kit.button('', () => this.reverse(), {icon: 'swap', small: false, title: '출발지와 도착지 바꾸기'});
    this.swap.className += ' fs-plan__swap';
    const route = kit.el('div', 'fs-plan__route');
    route.append(kit.field('출발지', fromSelect), this.swap, kit.field('도착지', this.toSelect));
    const seats = this.seats(aircraft);
    const passengers = this.passengers = kit.el('input', 'adt-input');
    passengers.type = 'number'; passengers.min = '0'; passengers.max = String(seats); passengers.step = '1';
    passengers.inputMode = 'numeric'; passengers.value = String(draft.passengers);
    passengers.dataset.planField = 'passengers';
    passengers.oninput = () => {
      const value = passengers.value === '' ? NaN : Number(passengers.value);
      draft.passengers = Number.isInteger(value) ? value : NaN;
      this.changed();
    };
    const rows = kit.el('div', 'fs-plan__fields');
    rows.append(kit.field('조종 방식', modes), route, kit.field(`탑승객 (최대 ${seats}명)`, passengers));
    card.append(head, rows);
    this.paintArrivals();
    return card;
  }
  paintArrivals() {
    const kit = this.kit, arrivals = arrivalsOf(this.options, this.draft.from);
    this.toSelect.replaceChildren(...arrivals.map(port => {
      const option = kit.el('option', null, port.name);
      option.value = port.id;
      return option;
    }));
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
    this.swap.title = possible ? '출발지와 도착지 바꾸기' : '반대 방향으로 연결된 항로가 없습니다.';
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
    const kit = this.kit, card = kit.el('section', 'vdt-card fs-plan__forecast');
    const head = kit.el('header', 'vdt-head'), title = kit.el('h2', 'vdt-section-title', '예상 비행');
    title.prepend(kit.icon('route', 18) ?? '');
    this.forecastState = kit.el('span', 'fs-plan__state');
    this.forecastState.setAttribute('role', 'status');
    head.append(title, this.forecastState);
    this.sketch = kit.el('div', 'fs-plan__map');
    this.measures = kit.el('dl', 'fs-plan__measures');
    this.stages = kit.el('ol', 'fs-plan__stages');
    this.stages.setAttribute('aria-label', '비행 단계별 예상 시간');
    card.append(head, this.sketch, this.measures, this.stages);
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
    this.forecastState.textContent = '계산 중';
    this.timer = this.window.setTimeout(async () => {
      this.timer = null;
      let plan = null, failure = '';
      try {plan = (await this.service.preview(request))?.plan ?? null;}
      catch (error) {failure = '이 조건으로는 비행 계획을 만들 수 없습니다.';}
      if (sequence !== this.sequence || this.abort.signal.aborted) return;
      this.paintForecast(plan, plan ? '' : failure || '예상 경로를 계산하지 못했습니다.');
    }, delay);
  }
  paintForecast(plan, problem = '') {
    const kit = this.kit, totals = plan?.totals ?? {};
    const custom = plan?.aircraft?.electric_visual;
    this.forecastState.textContent = problem || (custom ?
      (this.english ? 'Estimated recharge ' : '예상 충전 ') + clock(Math.max(0,totals.duration_s-totals.flight_duration_s)) : '');
    this.forecastState.dataset.error = String(Boolean(problem));
    const sketch = plan ? routeSketch(this.document, plan) : null;
    this.sketch.replaceChildren(sketch ?? kit.el('p', 'adt-empty', plan ? '경로 자료 없음' : problem ? '' : '경로 계산 중'));
    const number = (value, render) => Number.isFinite(value) ? render(value) : '—';
    const measure = (label, text) => {
      const pair = kit.el('div');
      pair.append(kit.el('dt', null, label), kit.el('dd', null, text));
      return pair;
    };
    this.measures.replaceChildren(
      measure(plan?.aircraft?.electric_visual ? (this.english ? 'Trip, excl. charging' : '운항 시간(충전 제외)') : '예상 총시간',
        number(plan?.aircraft?.electric_visual ? totals.flight_duration_s : totals.duration_s, clock)),
      measure('공중 이동 거리', number(totals.air_distance_m, metres)),
      measure('예상 에너지 소모', number(totals.energy_kwh, value => value.toFixed(1) + ' kWh')),
      measure('착륙 시 배터리', number(totals.battery_landing_pct, value => value.toFixed(1) + '%')));
    const legs = (plan?.legs ?? []).filter(leg => leg.stage !== 'charge' && Number.isFinite(leg.duration_s) && leg.duration_s > 0);
    this.stages.hidden = !legs.length;
    this.stages.replaceChildren(...legs.map(leg => {
      const item = kit.el('li', 'fs-plan__stage');
      item.style.setProperty('--stage', STAGE_COLORS[leg.stage] ?? 'var(--adt-color-accent)');
      item.style.flexGrow = String(Math.max(1, Math.round(leg.duration_s)));
      const name = STAGE_NAMES[leg.stage] ?? leg.stage_label ?? leg.stage;
      item.title = name + ' ' + clock(leg.duration_s);
      item.append(kit.el('span', null, name), kit.el('b', null, clock(leg.duration_s)));
      return item;
    }));
  }

  // What the map is asked to fly, or null with the field that needs correcting in hand.
  request() {
    const {request, problem, field} = planRequest(this.aircraft, this.draft, this.options);
    if (request) return request;
    this.problem = problem;
    if (field === 'passengers') {this.passengers?.focus?.(); this.passengers?.reportValidity?.();}
    return null;
  }
}
