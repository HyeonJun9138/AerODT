// Step 1 of 다중 운용: everything a day is made of, on one page of one panel. A choice counts at once; what is rarely
// touched is folded under 고급. The figures and the request are day_plan.js, the looks are platform/web/day_page.css.
import {buildElement, buildSvg, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {ask, button, empty, enable, line, number, picker, segmented, slider} from '../../../../../platform/web/design_system/parts.js';
import {FILL_MODES, SEAT_CLASSES, fitMix, fleetRows, operatingMinutes, outsideRange, sharesOf} from '../../../../../platform/web/demand_setup.js';

const PICTURE = '/visual-assets/aircraft/civilian/';
// What flies with each cabin (models/aam_fleet.py decides between those of the same number of seats).
export const CABINS = {seat2: {name: '에어택시', picture: PICTURE + 'projectairsim_airtaxi/practice.webp'},
  seat4: {name: 'KP-2A, Joby S4, X-57', picture: PICTURE + 'kp2a/practice.webp'}, seat6: {name: 'AMVLab, 개념 기체', picture: PICTURE + 'amvlab_evtol/practice.webp'}};
const OWN = '*';
const HALF = 30, DAY = 24 * 60;
const minutesOf = text => {const [h, m] = String(text ?? '').split(':').map(Number); return h * 60 + (m || 0);};
const clock = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const count = value => Number(value ?? 0).toLocaleString('ko-KR');
const PLANNING = [['fato_headway_s', '같은 FATO 사용 간격'], ['arrival_entry_headway_s', '같은 진입점 사용 간격'],
  ['native_air_allowance_s', '비행 시간 여유'], ['turnaround_recovery_s', '다음 비행 전 여유']];
const PHASES = [['gate_out', '출발 지상 이동'], ['takeoff', '이륙'], ['climb', '상승'], ['descent', '강하'], ['landing', '착륙'], ['gate_in', '도착 지상 이동']];

// The demand over the day as a quiet area, the hours of service lit as high as the demand that is asked for, with a handle
// at each end.
export class HoursCurve {
  constructor(document, {onChange}) {
    Object.assign(this, {document, onChange});
    const e = buildElement.bind(null, document), W = 288, H = 88;
    this.size = {W, H};
    this.back = buildSvg(document, 'path', {class: 'day-curve__back'}); this.lit = buildSvg(document, 'path', {class: 'day-curve__lit'});
    this.clip = buildSvg(document, 'rect', {y: 0, height: H});
    const id = 'day-hours-' + Math.random().toString(36).slice(2, 7);
    const picture = buildSvg(document, 'svg', {viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true'},
      buildSvg(document, 'clipPath', {id}, this.clip), this.back, buildSvg(document, 'g', {'clip-path': `url(#${id})`}, this.lit));
    this.tip = e('span', {class: 'day-curve__tip', role: 'status'}); this.tip.hidden = true;
    const end = (label, name) => {
      const input = e('input', {type: 'range', class: 'adt-range--own', min: '0', max: String(DAY - HALF), step: String(HALF), 'aria-label': label, 'data-end': name});
      input.oninput = () => this.moved(name); input.onchange = () => this.onChange({start: clock(Number(this.start.value)), end: clock(Number(this.end.value))});
      return input;
    };
    this.start = end('운항 시작 시각', 'start'); this.end = end('운항 종료 시각', 'end');
    this.root = e('div', {class: 'day-curve'}, picture, this.start, this.end, this.tip,
      e('div', {class: 'day-curve__hours', 'aria-hidden': 'true'}, ...[0, 6, 12, 18, 24].map(hour => e('span', {text: String(hour).padStart(2, '0')}))));
    this.root.onpointermove = event => this.point(event); this.root.onpointerleave = () => this.point(null);
  }
  // What part of the day's demand the hour under the hand has.
  point(event) {
    const box = event && this.root.getBoundingClientRect(), share = box ? (event.clientX - box.left) / box.width : -1; this.tip.hidden = !(share >= 0 && share < 1) || !this.values; if (this.tip.hidden) return;
    const hour = Math.floor(share * 24), sum = this.values.reduce((all, value) => all + value, 0) || 1; updateReadout(this.tip, `${String(hour).padStart(2, '0')}시, 하루 수요의 ${(this.values[hour] / sum * 100).toFixed(1)} %`);
    this.tip.style.left = `calc(${(share * 100).toFixed(1)}% - ${Math.round(share * (this.tip.offsetWidth || 120))}px)`;
  }
  // The two ends never pass each other.
  moved(name) {
    const from = Number(this.start.value), to = Number(this.end.value);
    if (to - from < HALF) {if (name === 'start') this.start.value = String(to - HALF); else this.end.value = String(from + HALF);}
    this.light(); this.onMove?.({start: clock(Number(this.start.value)), end: clock(Number(this.end.value))});
  }
  light() {
    const {W} = this.size, from = Number(this.start.value) / DAY * W, to = Number(this.end.value) / DAY * W;
    this.clip.setAttribute('x', from.toFixed(1)); this.clip.setAttribute('width', Math.max(0, to - from).toFixed(1));
  }
  set({start, end}, shares, demand = 100) {
    const {W, H} = this.size, values = shares?.length === 24 ? shares : Array(24).fill(1), top = Math.max(...values, 1e-6); this.values = values;
    const key = values.join();
    if (this.key !== key) {
      this.key = key;
      const at = hour => [(hour + .5) / 24 * W, H - values[hour] / top * (H - 6)];
      let path = `M0 ${H} L0 ${at(0)[1].toFixed(1)}`;
      for (let hour = 0; hour < 24; hour++) {
        const [x, y] = at(hour), [px, py] = hour ? at(hour - 1) : [0, y], mid = ((px + x) / 2).toFixed(1);
        path += ` C${mid} ${py.toFixed(1)} ${mid} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
      }
      path += ` L${W} ${at(23)[1].toFixed(1)} L${W} ${H} Z`;
      this.back.setAttribute('d', path); this.lit.setAttribute('d', path);
    }
    const view = this.document.activeElement;
    if (view !== this.start) this.start.value = String(minutesOf(start)); if (view !== this.end) this.end.value = String(Math.min(DAY - HALF, minutesOf(end)));
    if (this.lit.style) this.lit.style.transform = `scaleY(${Math.max(.02, demand / 100)})`;
    this.light();
  }
}
// What flies: the three cabins with how many there are, and one bar of their shares with a handle between two of them.
export class FleetMix {
  constructor(document, {onInput = () => {}, onChange = () => {}} = {}) {
    Object.assign(this, {document, onInput, onChange}); const e = buildElement.bind(null, document);
    this.tiles = new Map(SEAT_CLASSES.map(({id, seats}) => {
      const number = e('b', {}); return [id, {number, root: e('div', {class: 'day-mix__tile', 'data-seat': id, title: CABINS[id].name}, e('img', {src: CABINS[id].picture, alt: '', decoding: 'async', draggable: 'false'}), e('span', {class: 'day-mix__name'}, e('i', {}), e('span', {text: `${seats}인승`})), e('span', {}, number, e('small', {text: '대'})))}];
    }));
    this.parts = SEAT_CLASSES.map(({id}) => e('i', {'data-seat': id}));
    const handle = (label, name) => {
      const input = e('input', {type: 'range', class: 'adt-range--own', min: '0', max: '100', step: '1', 'aria-label': label, 'data-handle': name});
      input.oninput = () => {
        // The two never pass each other.
        if (Number(this.low.value) > Number(this.high.value)) {if (name === 'low') this.high.value = this.low.value; else this.low.value = this.high.value;}
        this.paint(); this.onInput(this.value);
      };
      input.onchange = () => this.onChange(this.value); return input;
    };
    this.low = handle('2인승과 4인승의 경계', 'low'); this.high = handle('4인승과 6인승의 경계', 'high');
    this.root = e('div', {class: 'day-mix'}, e('div', {class: 'day-mix__tiles'}, ...[...this.tiles.values()].map(({root}) => root)), e('div', {class: 'day-mix__bar'}, e('div', {class: 'day-mix__parts', 'aria-hidden': 'true'}, ...this.parts), this.low, this.high));
  }
  get value() {const low = Number(this.low.value), high = Number(this.high.value); return {seat2: low, seat4: high - low, seat6: 100 - high};}
  paint() {
    const {value} = this; SEAT_CLASSES.forEach(({id}, i) => {if (this.parts[i].style) this.parts[i].style.flexGrow = String(value[id]); updateReadout(this.parts[i], value[id] >= 14 ? `${value[id]} %` : ''); this.tiles.get(id).root.toggleAttribute('data-none', !value[id]);});
    // Where both stand at one place, the one that can still move lies on top.
    if (this.low.style) this.low.style.zIndex = Number(this.low.value) >= 50 ? '2' : '1';
    this.low.setAttribute('aria-valuetext', `2인승 ${value.seat2} %`); this.high.setAttribute('aria-valuetext', `6인승 ${value.seat6} %`);
  }
  set(shares, counts) {
    const {activeElement: held} = this.document; if (held !== this.low) this.low.value = String(shares.seat2); if (held !== this.high) this.high.value = String(shares.seat2 + shares.seat4);
    this.count(counts); this.paint();
  }
  count(counts) {for (const [id, {number}] of this.tiles) updateReadout(number, count(counts[id]));}
}

export class DaySetup {
  // weather: {text(), open(button)}; rules: {text(), open()}; speeds: the profile of the pilots {read, write, reset};
  // onRegion(): another region was chosen, the map goes there. onLook(): another vertiport's connections are looked at (`looked`).
  constructor({document = globalThis.document, plan, body, weather, rules, network = null, onArea = null, areaOn = null, speeds = null, onRegion = () => {}, onLook = () => {}, notify = () => {}}) {
    Object.assign(this, {document, plan, body, weather, rules, network, onArea, areaOn, speeds, onRegion, onLook, notify});
    this.own = false; this.build(); if (speeds) void this.readSpeeds();
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  heading(text) {const value = this.el('span', {}); return {root: this.el('h3', {text}, value), set: words => updateReadout(value, words)};}
  build() {
    const {document, plan} = this, e = this.el.bind(this);
    // 버티포트
    this.portHead = this.heading('버티포트');
    this.region = segmented(document, {items: [{id: OWN, label: '직접 선택'}], value: OWN, label: '버티포트 선택', full: true, onChange: id => {
      this.own = id === OWN;
      if (id !== OWN) {plan.setRegion(id); this.onRegion();} else this.paint();
    }});
    this.chips = e('div', {class: 'day-chips'});
    this.areaButton = button(document, {label: '지도에서 영역 선택', icon: 'locate', size: 's', press: () => this.onArea?.(this.areaButton.getAttribute('aria-pressed') !== 'true')}); this.areaButton.hidden = true;
    this.loose = e('div', {class: 'day-loose', role: 'status'}, e('p', {class: 'day-note'}), button(document, {label: '선택에서 빼기', size: 's', press: () => {const out = new Set(plan.loose); plan.setScope(plan.state.scope.filter(id => !out.has(id)));}}));
    // 운항 시간과 수요
    this.hoursHead = this.heading('운항 시간');
    this.hours = new HoursCurve(document, {onChange: next => plan.setHours(next)});
    this.hours.onMove = next => {this.hoursHead.set(`${next.start} ~ ${next.end}`); this.paintFigures(next);};
    this.demand = slider(document, {label: '수요', min: 1, max: 100, value: 80, unit: '%', onInput: value => this.hours.set(plan.state.operating, plan.state.hourly_departure_pct, value), onChange: value => plan.setDemand(value)});
    this.demand.root.classList.add('day-wide');
    // 기체 구성
    this.fleetHead = this.heading('기체 구성');
    this.mix = new FleetMix(document, {onInput: shares => {const rows = fleetRows(plan.scopeRecords(), {...plan.state.fleet, overrides: {}, seat_class: 'aam_mix', shares}); this.mix.count(this.byCabin(rows)); this.paintFigures(null, rows);}, onChange: shares => void this.mixTo(shares)});
    // How large the day is, at a glance.
    this.figures = new Map([['aircraft', '기체', '대'], ['seats', '좌석', '석'], ['hours', '운항', '시간']].map(([id, label, unit]) => {const value = e('span', {}); return [id, {value, root: e('div', {class: 'day-figure'}, e('span', {text: label}), e('b', {}, value, e('small', {text: unit})))}];}));
    // 날씨와 바람, 관제 규칙, 항로망
    this.networkButton = this.network && button(document, {label: '편집', size: 's', press: () => this.network.open()});
    if (this.network) {this.networkLine = line(document, '항로망', this.networkButton); this.networkName = e('span', {class: 'day-value'}); this.networkButton.before(this.networkName);}
    this.weatherButton = button(document, {label: '', size: 's', press: () => this.weather.open(this.weatherButton)});
    this.rulesButton = button(document, {label: '', size: 's', press: () => this.rules.open()});
    this.more = e('details', {class: 'day-more'}, e('summary', {}, e('span', {text: '고급'}), iconNode(document, 'down', {size: 16, className: 'adt-icon'})));
    this.more.ontoggle = () => {if (this.more.open) this.buildMore(); this.onLook();};
    // What is rarely changed stands under 고급, above the figures of buildMore().
    this.moreRows = e('div', {class: 'day-more__body'}, e('section', {class: 'day-rows'}, line(document, '관제 규칙', this.rulesButton), ...(this.network ? [this.networkLine] : [])));
    this.more.append(this.moreRows);
    this.list = [e('section', {class: 'day-figures'}, ...[...this.figures.values()].map(({root}) => root)), e('section', {}, this.portHead.root, this.region.root, this.loose, this.chips, this.areaButton),
      e('section', {}, this.hoursHead.root, this.hours.root, this.demand.root),
      e('section', {}, this.fleetHead.root, this.mix.root),
      e('section', {class: 'day-rows'}, line(document, '날씨', this.weatherButton)), this.more];
    this.paint();
  }
  // ---- 고급 --------------------------------------------------------------
  buildMore() {
    if (this.moreBuilt) {this.paintMore(); return;}
    this.moreBuilt = true;
    const {document, plan} = this, e = this.el.bind(this), part = (title, ...nodes) => e('section', {}, e('h3', {text: title}), ...nodes);
    this.seed = number(document, {label: '난수 번호', min: 1, step: 1, onChange: value => plan.setSeed(Math.max(1, Math.round(value)))});
    this.fields = new Map();
    const seconds = (key, label, phase) => {
      const field = number(document, {label, min: 0, max: 3600, step: .1, unit: '초', onChange: value => plan.setPlanning(key, Math.max(0, Math.min(3600, value)), phase)});
      this.fields.set((phase ? 'phase.' : '') + key, field); return field.root;
    };
    this.planningReset = button(document, {label: '기본값', size: 's', press: () => plan.resetPlanning()});
    if (this.speeds) {
    this.speedBox = e('div', {class: 'day-stack'}); this.speedReset = button(document, {label: '기본값', size: 's', press: () => void this.writeSpeeds(null)}); if (this.profile) this.paintSpeeds(); else void this.readSpeeds();
    }
    this.nearest = number(document, {label: '최소 거리', min: 0, step: 1, unit: 'km', onChange: value => plan.setRange({min: value})});
    this.farthest = number(document, {label: '최대 거리', min: 0, step: 1, unit: 'km', onChange: value => plan.setRange({max: value})});
    for (const [field, key] of [[this.nearest, 'min'], [this.farthest, 'max']]) {
      const change = field.input.onchange;
      field.input.onchange = () => field.input.value === '' ? plan.setRange({[key]: ''}) : change();
    }
    this.from = picker(document, {label: '출발 버티포트', onChange: () => {this.paintLinks(); this.onLook();}});
    this.links = e('div', {class: 'day-region'});
    this.joinAll = button(document, {label: '모두 연결', size: 's', press: () => plan.joinAll()});
    this.fill = picker(document, {label: '배치', options: FILL_MODES.map(([value, label]) => ({value, label})), onChange: value => plan.setFleet({fill: value})});
    this.each = number(document, {label: '버티포트당 기체', min: 1, max: 20, step: 1, unit: '대', onChange: value => plan.setFleet({fill: 'count', count: Math.max(1, Math.round(value))})});
    this.decks = e('div', {class: 'day-decks'});
    this.moreRows.append(
      e('section', {}, this.seed.root, button(document, {label: '새 번호', size: 's', press: () => plan.newSeed()})),
      part('시간표 규칙', ...PLANNING.map(([key, label]) => seconds(key, label, false)), ...PHASES.map(([key, label]) => seconds(key, '최소 ' + label, true)), this.planningReset),
      ...(this.speeds ? [part('조종사 속도', this.speedBox, this.speedReset)] : []),
      part('연결', this.nearest.root, this.farthest.root, this.from.root, this.links, this.joinAll),
      part('버티포트별 기체', this.fill.root, this.each.root, this.decks));
    this.paintMore();
  }
  async readSpeeds() {
    try {this.profile = await this.speeds.read(); this.paintSpeeds();}
    catch {this.speedBox?.replaceChildren(empty(this.document, '조종사 속도 수신 실패', {label: '다시 읽기', press: () => void this.readSpeeds()}));}
  }
  // One field is sent as it is changed; the server answers with the whole profile.
  async writeSpeeds(values) {
    if (this.profile?.read_only) return;
    try {this.profile = values ? await this.speeds.write({...this.profile.values, ...values}) : await this.speeds.reset(); this.paintSpeeds();}
    catch (error) {this.notify('error', error?.message ?? '조종사 속도 저장 실패'); this.paintSpeeds();}
  }
  paintSpeeds() {
    const profile = this.profile; if (!profile) return;
    this.plan.setSpeeds(profile.values); if (!this.speedBox) return;
    this.speedBox.replaceChildren(...(profile.fields ?? []).map(field => {
      const part = number(this.document, {label: field.label, value: profile.values?.[field.name] ?? '', min: field.min, max: field.max, step: field.step, unit: field.unit,
        onChange: value => void this.writeSpeeds({[field.name]: value})});
      part.input.disabled = Boolean(profile.read_only); part.root.title = field.note ?? '';
      return part.root;
    }));
    enable(this.speedReset, !profile.read_only, '운항 종료 뒤 변경 가능');
  }
  paintMore() {
    if (!this.moreBuilt || !this.more.open) return;
    const {plan} = this, {seed, schedule_planning: planning, range, fleet} = plan.state;
    this.seed.set(seed.value ?? 1);
    for (const [key, field] of this.fields) {
      const value = key.startsWith('phase.') ? planning?.phase_floor_s?.[key.slice(6)] : planning?.[key];
      field.root.hidden = value === undefined; field.set(value ?? '');
    }
    enable(this.planningReset, JSON.stringify(planning) !== JSON.stringify(plan.planningDefaults), '기본값과 같음');
    this.nearest.set(range?.min ?? ''); this.farthest.set(range?.max ?? '');
    const records = plan.scopeRecords(), chosen = this.from.value;
    this.from.fill(records.map(record => ({value: record.id, label: record.name})), records.some(record => record.id === chosen) ? chosen : records[0]?.id ?? '');
    enable(this.joinAll, Boolean(plan.state.broken.length || plan.state.excluded.length || range), '모두 연결됨');
    this.paintLinks();
    this.fill.set(fleet.fill); this.each.set(fleet.count); this.each.root.hidden = fleet.fill !== 'count';
    this.paintDecks();
  }
  // The vertiport whose connections are being looked at, while 고급 is open.
  get looked() {return this.more?.open && this.from?.value || null;}
  // The connections of one vertiport: a press cuts or joins the pair.
  paintLinks() {
    const {plan} = this, from = this.from.value, pairs = plan.pairs().filter(pair => pair.from === from || pair.to === from);
    this.links.replaceChildren(...pairs.map(pair => {
      const other = pair.from === from ? pair.to : pair.from, far = outsideRange(pair.key, plan.state);
      const node = this.chip(plan.known(other)?.name ?? other, pair.kept, () => plan.cutPair(pair.key));
      if (far) enable(node, false, '거리 제한 밖');
      return node;
    }));
  }
  paintDecks() {
    const e = this.el.bind(this), {plan} = this;
    if (this.decks.contains(this.document.activeElement)) return;
    this.decks.replaceChildren(e('div', {class: 'day-decks__row day-decks__head'}, e('span', {text: '버티포트'}), ...SEAT_CLASSES.map(({label}) => e('span', {text: label + '승'}))),
      ...plan.fleet().map(row => e('div', {class: 'day-decks__row'}, e('span', {text: row.name}), ...SEAT_CLASSES.map(({id, label}) => {
        const input = e('input', {type: 'number', min: '0', max: String(row.gates), step: '1', value: String(row.mix[id]), 'aria-label': `${row.name} ${label}승 기체`});
        input.onchange = () => {
          const mix = fitMix(row.mix, id, Math.max(0, Math.round(Number(input.value) || 0)), row.gates), fleet = plan.state.fleet;
          input.blur(); plan.put({fleet: {...fleet, overrides: {...fleet.overrides, [row.id]: mix}}});
        };
        return input;
      }))));
  }
  // ---- 그리기 ------------------------------------------------------------
  chip(label, on, press, title = null) {
    const node = this.el('button', {type: 'button', class: 'day-chip', 'aria-pressed': String(on), title}, this.el('span', {text: label}));
    node.onclick = () => {if (node.getAttribute('aria-disabled') !== 'true') press();};
    return node;
  }
  byCabin(rows) {return Object.fromEntries(SEAT_CLASSES.map(({id}) => [id, rows.reduce((sum, row) => sum + row.mix[id], 0)]));}
  paintFigures(hours = null, rows = null) {
    const {plan} = this, all = rows ?? plan.fleet(), set = (id, text) => updateReadout(this.figures.get(id).value, text), minutes = operatingMinutes(hours ?? plan.state.operating);
    set('aircraft', count(all.reduce((sum, row) => sum + row.aircraft, 0))); set('seats', count(all.reduce((sum, row) => sum + row.seats, 0))); set('hours', minutes ? String(Math.round(minutes / 6) / 10) : '0');
  }
  paint() {
    const {plan} = this, {state} = plan;
    if (plan.listState === 'loading' && !plan.records.length) {this.show([this.el('div', {class: 'day-wait', 'aria-busy': 'true'})], 'wait'); return;}
    if (plan.listState === 'error') {this.show([empty(this.document, '버티포트 목록 수신 실패', {label: '다시 읽기', press: () => void plan.reload()})], 'error'); return;}
    if (plan.listState === 'ready' && !plan.records.length) {this.show([empty(this.document, '저장된 버티포트 없음', {label: '버티포트 설계', press: () => {this.document.defaultView.location.hash = '#/uam/design_analysis/vertiport';}})], 'none'); return;}
    this.show(this.list, 'list');
    const regions = plan.regions(), region = plan.region, key = JSON.stringify(regions.map(item => item.name));
    if (this.regionKey !== key) {this.regionKey = key; this.region.fill([...regions.map(item => ({id: item.name, label: item.name})), {id: OWN, label: '직접 선택'}]);}
    const chosen = this.own || !region ? OWN : region;
    this.region.set(chosen);
    this.portHead.set(`${count(state.scope.length)}곳`);
    // A region says how many; the map shows which. One by one they are chosen only by hand.
    this.chips.hidden = chosen !== OWN; if (chosen === OWN) this.paintChips();
    const {loose} = plan, names = loose.map(id => plan.known(id)?.name ?? id);
    this.loose.hidden = !loose.length; updateReadout(this.loose.firstElementChild, loose.length ? `연결된 항로 없음: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}곳` : ''}` : '');
    this.areaButton.hidden = chosen !== OWN || !this.onArea; if (chosen !== OWN) this.onArea?.(false); this.areaButton.setAttribute('aria-pressed', String(Boolean(this.areaOn?.())));
    const {start, end} = state.operating;
    this.hours.set({start, end}, state.hourly_departure_pct, state.demand.capacity_pct);
    this.hoursHead.set(operatingMinutes(state.operating) ? `${start} ~ ${end}` : '시각 확인');
    this.demand.set(state.demand.capacity_pct);
    this.mix.set(this.shownShares(), this.byCabin(plan.fleet())); this.paintFigures();
    this.weatherButton.querySelector('.adt-btn__label').textContent = this.weather.text() || '날씨';
    this.rulesButton.querySelector('.adt-btn__label').textContent = this.rules.text(); if (this.network) updateReadout(this.networkName, this.network.text());
    this.paintMore();
  }
  async mixTo(shares) {
    const {plan} = this, own = Object.keys(plan.state.fleet.overrides ?? {}).length;
    if (own && !await ask(this.document, {title: '버티포트별 기체 수 변경', detail: `직접 정한 ${own}곳도 새 비율로 변경`, action: '모두 변경'})) {this.document.activeElement?.blur?.(); this.paint(); return;}
    plan.setFleet({seat_class: 'aam_mix', shares});
  }
  // Own numbers on single decks: the shares say what stands there, not what was asked for.
  shownShares() {
    const {fleet} = this.plan.state;
    if (!Object.keys(fleet.overrides ?? {}).length) return sharesOf(fleet);
    const rows = this.plan.fleet(), total = rows.reduce((sum, row) => sum + row.aircraft, 0);
    if (!total) return sharesOf(fleet);
    const part = id => Math.round(rows.reduce((sum, row) => sum + row.mix[id], 0) / total * 100), seat2 = part('seat2'), seat4 = part('seat4');
    return {seat2, seat4, seat6: 100 - seat2 - seat4};
  }
  show(nodes, key) {if (this.shown !== key) {this.shown = key; this.body.replaceChildren(...nodes);}}
  paintChips() {
    const {plan} = this, scope = new Set(plan.state.scope);
    const groups = plan.regions().map(({name, ids}) => ({name, ids, records: ids.map(id => plan.known(id)).sort((a, b) => a.name.localeCompare(b.name, 'ko'))})), key = JSON.stringify(groups.map(group => [group.name, group.records.map(record => [record.id, record.name, scope.has(record.id)])]));
    if (this.chipKey === key) return;
    this.chipKey = key;
    // By region, and a whole region with one press: two of many are chosen from none.
    this.chips.replaceChildren(...groups.map(({name, ids, records}) => {
      const some = ids.some(id => scope.has(id)), whole = button(this.document, {label: some ? '모두 해제' : '모두 선택', size: 's', kind: 'bare', title: `${name} ${some ? '모두 해제' : '모두 선택'}`,
        press: () => plan.setScope(some ? plan.state.scope.filter(id => !ids.includes(id)) : [...plan.state.scope, ...ids])});
      return this.el('div', {class: 'day-region', role: 'group', 'aria-label': name}, this.el('div', {class: 'day-region__head'}, this.el('span', {text: name}), whole),
        ...records.map(record => this.chip(record.name, scope.has(record.id), () => {this.own = true; plan.toggle(record.id);})));
    }));
  }
}
