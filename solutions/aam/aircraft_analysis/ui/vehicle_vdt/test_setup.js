// Each row owns its mission profile, wind, parameter sweeps and repeats. The aircraft and the run mode apply to the batch.
import {duration} from './ui_kit.js';
import {interiorText} from '../../../../../platform/web/shell/interior_language.js';
import {drawProfile, drawWindRose, procedureLevels, profileHeight} from './profile_diagram.js';
import {vdtSolver} from '../../../flight_simulation/ui/vdt_telemetry.js';

const WIND_FROM = [
  {id: 270, name: '서풍 270°'}, {id: 90, name: '동풍 90°'},
  {id: 0, name: '북풍 0°'}, {id: 180, name: '남풍 180°'},
  {id: 315, name: '북서풍 315°'}, {id: 225, name: '남서풍 225°'}, {id: 45, name: '북동풍 45°'}, {id: 135, name: '남동풍 135°'},
];
const RATE = 150; // How many seconds of flight a worker calculates in one second.
const UNITS = {transition_altitude_m: 'm', cruise_altitude_m: 'm', arrival_altitude_m: 'm',
  height_change_m: 'm', hover_s: '초', cruise_speed_mps: 'm/s'};
const PROFILE_LABELS = {transition_altitude_m: '첫 정지 비행 고도', hover_s: '정지 비행 시간', height_shape: '전환 중 고도', height_change_m: '고도 변화량',
  method: '전환 방식', pace: '전환 속도', return_method: '복귀 방식', arrival_altitude_m: '도착 고도'};
const PHASES = ['takeoff', 'conversion', 'cruise', 'return', 'arrival'];

// Keep procedure ids and height landmarks intact when changing the words on a control.
const PROCEDURE_NAMES = {
  T1: ['순항 고도에서 전환', '순항 고도에서 전환'],
  T2: ['상승하며 전환', '상승 후 하강하며 전환'],
  T3: ['하강하며 전환', '하강 후 상승하며 전환'],
  T4: ['전진 상승 중 전환', '하강하며 전환 후 전진 하강'],
  T5: ['전환 후 순항 고도까지 상승', '하강 후 고도를 유지하며 전환'],
};

function procedureChoice(item, arrival) {
  const labels = PROCEDURE_NAMES[item.id];
  const name = labels ? item.id + ' ' + labels[arrival ? 1 : 0] : (arrival ? item.reverse_name : null) ?? item.name;
  return {...item, name, tip: arrival ? item.reverse_tip : item.tip};
}

export class TestSetup {
  constructor({kit, window, studio}) {
    Object.assign(this, {kit, window, studio});
    const test = studio.catalog.test;
    this.options = test.plan;
    this.aircraft = studio.model;
    this.destination = this.destinations[0];
    this.windOptions = test.wind;
    this.limits = test.execution ?? {workers: 1, max_cases: 240, max_repeats: 30};
    this.rows = []; this.nextNumber = 1;
    this.addCondition();
    this.mode = 'data'; this.name = '';
    this.area = 'profile'; this.activePart = 'cruise';
    this.powertrain = 'python'; this.aeroSetup = 'flight_trim';
  }

  speeds() {return this.options.cruise_speeds_mps[this.studio.model] ?? [];}
  get destinations() {return this.studio.catalog.models.find(item => item.id === this.studio.model)?.test_destinations ?? [];}
  get route() {
    const {test, site} = this.studio.catalog;
    return test.routes?.[this.destination] ?? test.route ?? site.route;
  }
  get routeNames() {
    const {origin_name, destination_name} = this.route;
    if (origin_name && destination_name) return {origin: origin_name, destination: destination_name};
    return Object.fromEntries(this.studio.catalog.site.vertiports.filter(item => item.role !== 'other').map(item => [item.role, item.name]));
  }
  get plan() {return this.selected.plan;}
  get wind() {return this.selected.wind;}
  get vary() {return this.selected.vary;}

  addCondition() {
    const source = this.selected;
    if (this.rows.length >= this.limits.max_cases) return;
    const number = this.nextNumber++;
    const row = {number, name: `조건 ${number}`,
      plan: source ? {...source.plan} : {...this.options.default,
        cruise_altitude_m: this.nominalCruise(this.studio.model),
        cruise_speed_mps: this.speeds()[1] ?? this.speeds()[0]},
      wind: {...(source?.wind ?? this.windOptions.default)},
      invalidNumbers: new Map(source?.invalidNumbers),
      vary: new Map(Array.from(source?.vary ?? [], ([key, values]) => [key, [...values]])),
      customCruise: source?.customCruise ?? false, repeats: source?.repeats ?? 1};
    this.rows.push(row);
    this.selected = row;
  }

  removeCondition(row) {
    const at = this.rows.indexOf(row);
    this.rows.splice(at, 1);
    if (row === this.selected) this.selected = this.rows[Math.min(at, this.rows.length - 1)];
  }

  focusCondition() {
    this.repaint(true);
    (this.selectedButton ?? this.addButton)?.focus();
  }

  // The lowest transition height the buildings ahead of the deck leave this aircraft (0 without building data).
  lowestTransition() {return this.route.buildings?.transition_min_m?.[this.studio.model] ?? 0;}

  nominalCruise(model) {return this.options.cruise_altitude_by_model_m?.[model] ?? this.options.default.cruise_altitude_m;}

  // Another aircraft cruises at other speeds: keep the choice where it is offered, else take that aircraft's own.
  modelChanged() {
    if (this.aircraft !== this.studio.model) this.destination = this.destinations[0];
    const speeds = this.speeds(), bounds = this.options.numeric_ranges?.[this.studio.model]?.cruise_speed_mps;
    const allowed = value => bounds ? value >= bounds[0] && value <= bounds[1] : speeds.includes(value);
    for (const row of this.rows) {
      if (this.aircraft !== this.studio.model && !row.customCruise && !row.vary.has('cruise_altitude_m')) {
        row.plan.cruise_altitude_m = this.nominalCruise(this.studio.model);
      }
      if (this.aircraft !== this.studio.model) row.invalidNumbers.delete('cruise_speed_mps');
      const varied = row.vary.get('cruise_speed_mps');
      if (varied) {
        const retained = varied.filter(allowed);
        if (retained.length) {row.vary.set('cruise_speed_mps', retained); row.plan.cruise_speed_mps = retained[0];}
        else row.vary.delete('cruise_speed_mps');
      }
      if (!allowed(row.plan.cruise_speed_mps)) row.plan.cruise_speed_mps = speeds[1] ?? speeds[0];
    }
    this.aircraft = this.studio.model;
    if (this.studio.view === 'test') this.studio.paintTest();
  }

  choices(key) {
    const o = this.options, metres = values => values.map(value => ({id: value, name: value + ' m'}));
    switch (key) {
      // A height under what the buildings past the deck allow is flown at that height instead (route_obstacles.py).
      case 'transition_altitude_m': return o.transition_altitudes_m.map(value => {
        const lowest = this.lowestTransition();
        return {id: value, name: lowest > value ? `${value} m, 적용 ${lowest} m` : value + ' m'};
      });
      case 'cruise_altitude_m': return metres(o.cruise_altitudes_m);
      case 'arrival_altitude_m': return metres(o.arrival_altitudes_m);
      case 'height_change_m': return metres(o.height_changes_m);
      case 'hover_s': return o.hover_times_s.map(value => ({id: value, name: value + ' 초'}));
      case 'height_shape': return o.height_shapes.map(p => ({...p, name: p.name.replace('하며 천이', '하며 전환')}));
      case 'departure_procedure': return [...o.presets.map(p => procedureChoice(p, false)), {id: 'custom', name: '직접 설정'}];
      case 'arrival_procedure': return [{id: 'mirror', name: '출발 절차의 역순'}, ...o.presets.map(p => procedureChoice(p, true)),
        {id: 'custom', name: '직접 설정'}];
      case 'pace': return o.paces;
      case 'method': return o.methods;
      case 'return_method': return o.return_methods;
      case 'cruise_speed_mps': return this.speeds().map(value => ({id: value, name: `${value} m/s (${Math.round(value * 3.6)} km/h)`}));
      case 'wind.speed_mps': return this.windOptions.speeds_mps.map(value => ({id: value, name: value ? value + ' m/s' : '무풍'}));
      case 'wind.from_deg': return WIND_FROM;
      case 'wind.kind': return this.windOptions.kinds;
      case 'wind.intensity': return this.windOptions.intensities;
      default: return [];
    }
  }
  read(key, row = this.selected) {
    if (key === 'departure_procedure') return row.plan[key] ?? 'custom';
    if (key === 'arrival_procedure') return row.plan[key] ?? 'mirror';
    return key.startsWith('wind.') ? row.wind[key.slice(5)] : row.plan[key];
  }
  rowValues(row, key) {return row.vary.get(key) ?? [this.read(key, row)];}
  rowLabels(row, key) {
    const choices = this.choices(key);
    return this.rowValues(row, key).map(value => choices.find(item => item.id === value)?.name ?? this.valueLabel(key, value));
  }
  valueLabel(key, value) {
    if (key === 'transition_altitude_m' && value < this.lowestTransition()) return `${value} m, 적용 ${this.lowestTransition()} m`;
    return UNITS[key] ? value + ' ' + UNITS[key] : value;
  }
  write(key, value) {
    if (key === 'cruise_altitude_m') this.selected.customCruise = value !== this.nominalCruise(this.studio.model);
    if (key.startsWith('wind.')) this.wind[key.slice(5)] = value; else this.plan[key] = value;
  }
  typed(key, value) {
    const sample = this.choices(key)[0]?.id;
    return typeof sample === 'number' ? Number(value) : value;
  }

  // Numeric recommendations are suggestions. A comma-separated list supplies a whole sweep.
  numberChoice(key, label, options, [low, high], several) {
    const {kit, selected: row} = this, unit = UNITS[key], max = this.limits.max_values ?? 12;
    const wrap = kit.el('div', 'fs-number-choice'), box = kit.el('div', 'fs-number');
    const input = kit.el('input', 'adt-input adt-input--s'), note = kit.el('small', 'fs-number__note');
    const id = `fs-number-${row.number}-${key}`;
    input.type = several ? 'text' : 'number';
    input.required = true;
    input.setAttribute('aria-label', label);
    note.id = id + '-note';
    input.setAttribute('aria-describedby', note.id);
    const limits = `${low}~${high} ${unit}`;
    input.title = label + ' (' + limits + ')';
    const draft = row.invalidNumbers.get(key);
    input.value = draft?.text ?? this.rowValues(row, key).join(', ');
    box.append(input, kit.el('span', 'fs-number__unit', unit));
    wrap.append(box);
    let recommendations;
    if (several) {
      recommendations = kit.el('div');
    } else {
      Object.assign(input, {min: String(low), max: String(high), step: 'any'});
      const list = kit.el('datalist'); list.id = id + '-presets';
      input.setAttribute('list', list.id);
      for (const item of options) {
        const option = kit.el('option'); option.value = String(item.id); option.label = item.name; list.append(option);
      }
      wrap.append(list);
    }
    const hint = several ? '여러 값은 쉼표로 구분' : '';
    const validity = error => {
      input.setAttribute('aria-invalid', String(Boolean(error))); note.textContent = error || hint;
      note.dataset.error = String(Boolean(error));
    };
    const commit = (fromChips = false) => {
      const terms = (several ? input.value.split(',') : [input.value]).map(value => value.trim());
      const values = terms.map(Number);
      const error = terms.some((term, i) => !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(term) || !(low <= values[i] && values[i] <= high))
        ? '입력 범위 ' + limits : values.length > max ? `한 항목에 최대 ${max}개`
        : new Set(values).size !== values.length ? '중복된 값' : '';
      validity(error);
      if (error) {
        row.invalidNumbers.set(key, {text: input.value, error}); this.updateRow(row); this.paintCount(); return;
      }
      row.invalidNumbers.delete(key);
      if (several) row.vary.set(key, values);
      this.write(key, values[0]); this.changed(key);
      if (several && !fromChips) paintChoices();
    };
    const paintChoices = () => {
      const values = row.vary.get(key);
      const extra = values.filter(value => !options.some(item => item.id === value))
        .map(value => ({id: value, name: this.valueLabel(key, value)}));
      recommendations.replaceChildren(kit.chips([...options, ...extra], values, picked => {
        const retained = row.vary.get(key).filter(value => picked.includes(value));
        input.value = [...retained, ...picked.filter(value => !retained.includes(value))].join(', '); commit(true);
      }, label));
    };
    input.oninput = () => commit();
    validity(draft?.error);
    wrap.append(note);
    if (several) {paintChoices(); wrap.append(recommendations);}
    return wrap;
  }

  choice(key, label, hint) {
    const kit = this.kit, options = this.choices(key), several = this.vary.has(key);
    const wrap = kit.el('div', 'fs-choice');
    wrap.dataset.key = key; wrap.dataset.several = String(several);
    const head = kit.el('div', 'fs-choice__head');
    const name = kit.el('span', 'fs-field__label', label);
    if (hint) name.append(kit.hint(hint));
    const many = kit.el('button', 'fs-many');
    many.type = 'button'; many.title = several ? '한 값으로' : '여러 값으로 시험';
    many.setAttribute('aria-label', label + ' 여러 값'); many.setAttribute('aria-pressed', String(several));
    many.append(kit.icon('layers', 13) ?? '');
    many.onclick = () => {
      this.selected.invalidNumbers.delete(key);
      if (several) this.vary.delete(key); else this.vary.set(key, [this.read(key)]);
      this.repaint(false, key, '.fs-many');
    };
    head.append(name, many);
    const bounds = this.options.numeric_ranges?.[this.studio.model]?.[key];
    const control = bounds ? this.numberChoice(key, label, options, bounds, several) : several
      ? kit.chips(options, this.vary.get(key), values => {this.vary.set(key, values); this.write(key, values[0]); this.changed(key);}, label)
      : kit.select(options, this.read(key), value => {this.write(key, this.typed(key, value)); this.changed(key);}, {label});
    wrap.append(head, control);
    return wrap;
  }

  group(title, ...choices) {
    const node = this.kit.el('div', 'fs-part');
    node.append(this.kit.el('h3', 'adt-visually-hidden', title), ...choices.filter(Boolean));
    return node;
  }

  selectArea(id) {
    this.area = id;
    this.navigation.paint(id);
    for (const button of this.navigation.children) button.disabled = !this.selected && button.dataset.value !== 'craft';
    if (this.profile) this.profile.hidden = id !== 'profile';
    if (this.weather) this.weather.hidden = id !== 'wind';
    if (this.craft) this.craft.hidden = id !== 'craft';
    this.condition.hidden = id === 'craft';
  }

  selectPart(id) {
    this.activePart = id;
    this.phases.paint(id);
    for (const [i, part] of [...this.parts.children].entries()) part.hidden = id !== PHASES[i];
    this.figure.dataset.phase = id;
  }

  renderCondition() {
    this.figureResize?.disconnect();
    const kit = this.kit;
    const editor = this.condition;
    editor.replaceChildren();
    this.profile = this.weather = this.phases = this.parts = null;
    if (!this.selected) {
      this.figure = this.rose = null;
      editor.append(kit.card('fs-test__empty', kit.heading('timeline', '비행 경로'),
        kit.el('p', null, '조건 추가 후 비행 경로와 바람 설정')));
      this.selectArea('profile');
      return;
    }
    const names = this.routeNames;
    // 1. The mission profile.
    const route = kit.el('span', 'fs-route');
    route.append(kit.el('strong', null, names.origin), kit.icon('forward', 14) ?? '');
    if (this.destinations.length > 1) {
      const choices = this.destinations.map(id => {
        const item = this.studio.catalog.test.routes[id];
        return {id, name: item.destination_name, tip: item.via.join(', ')};
      });
      const select = kit.select(choices, this.destination, value => {
        this.destination = value; this.repaint(); this.routeSelect?.focus();
      }, {label: '시험 목적지'});
      select.title = '모든 시험 조건의 목적지';
      this.routeSelect = select;
      route.append(select);
    } else route.append(kit.el('strong', null, names.destination));
    route.append(kit.el('span', null, (this.route.length_m / 1000).toFixed(1) + ' km'));
    if (this.route.via?.length) route.append(kit.hint(this.route.via.join(', ') + ' 경유'));
    const buildings = this.route.buildings;
    if (buildings?.tallest?.length) {
      const top = buildings.tallest[0];
      const chip = kit.el('span', 'fs-route__buildings', `경로 아래 건물 최고 ${Math.round(top.height_m)} m`);
      chip.append(kit.hint(`V-World 건물정보 ${buildings.fetched}, 건물 ${buildings.count.toLocaleString()}동. `
        + `경로 좌우 ${buildings.side_m} m 안 건물 위 ${buildings.clearance_m} m 이상 유지, 부족 시 전환 고도와 도착 고도 상향`));
      route.append(chip);
    }
    const presets = kit.el('div', 'fs-presets');
    const aircraftPresets = this.options.model_presets?.[this.studio.model] ?? [];
    for (const preset of aircraftPresets) {
      const button = kit.button(preset.name, () => {
        const settings = {departure_procedure: 'custom', arrival_procedure: 'mirror', ...preset.plan};
        Object.assign(this.plan, settings);
        if (settings.cruise_altitude_m != null) this.selected.customCruise = settings.cruise_altitude_m !== this.nominalCruise(this.studio.model);
        for (const key of Object.keys(settings)) {this.vary.delete(key); this.selected.invalidNumbers.delete(key);}
        this.repaint();
      }, {title: preset.tip});
      presets.append(button);
    }
    const procedures = kit.el('div', 'fs-procedures');
    this.procedureNotes = [];
    for (const [key, label] of [['departure_procedure', '순항으로 전환'], ['arrival_procedure', '착륙으로 전환']]) {
      const field = this.choice(key, label);
      const note = kit.el('small', 'fs-procedure-note');
      this.procedureNotes.push(note); field.append(note); procedures.append(field);
    }
    this.figure = kit.el('div', 'fs-prof-wrap');
    if (this.window?.ResizeObserver) {
      this.figureResize ??= new this.window.ResizeObserver(entries => {
        const box = entries.find(e => e.target === this.figure)?.contentRect;
        const width = Math.round(box?.width ?? 0), height = Math.round(box?.height ?? 0);
        if (!width || width === this.figureWidth && height === this.figureHeight) return;
        Object.assign(this, {figureWidth: width, figureHeight: height});
        this.drawRoute();
      });
      this.figureResize.observe(this.figure);
    }
    const legend = kit.el('div', 'fs-legend');
    for (const [carry, word] of [['rotor', '로터 비행'], ['transition', '전환 중'], ['wing', '고정익']]) {
      const item = kit.el('span', null, word); item.dataset.carry = carry; legend.append(item);
    }
    const parts = this.parts = kit.el('div', 'fs-parts');
    const departures = this.vary.get('departure_procedure') ?? [this.plan.departure_procedure ?? 'custom'];
    const arrivals = this.vary.get('arrival_procedure') ?? [this.plan.arrival_procedure ?? 'mirror'];
    const custom = departures.includes('custom');
    const usesLow = departures.some(id => ['custom', 'T4', 'T5'].includes(id));
    const shaped = departures.concat(arrivals).some(id => ['T2', 'T3', 'T4'].includes(id)) ||
      (custom && (this.vary.has('height_shape') || this.plan.height_shape !== 'hold'));
    if (!usesLow) this.selected.invalidNumbers.delete('transition_altitude_m');
    if (!shaped) this.selected.invalidNumbers.delete('height_change_m');
    parts.append(
      this.group('수직 이륙', usesLow ? this.choice('transition_altitude_m', '첫 정지 비행 고도', '수직 이륙 후 처음으로 멈춰 떠 있을 고도')
        : kit.field('첫 정지 비행 고도', kit.el('span', 'fs-inherited-height', '순항 고도와 동일')),
        this.choice('hover_s', '정지 비행 시간', '순항 전환 전에 제자리에서 머무는 시간')),
      this.group('순항 전환', custom && this.choice('height_shape', '전환 중 고도', '로터를 기울일 때 고도를 바꾸는 방식'),
        shaped ? this.choice('height_change_m', '고도 변화량', 'T2와 T3는 순항 고도에서 벗어나는 높이, T4는 전환 중 바뀌는 높이. 출발과 도착에 함께 적용') : null,
        this.choice('method', '전환 방식', '먼저 기울이는 쪽, 로터 또는 기수'),
        this.choice('pace', '전환 속도', '전환 중 가속도와 로터를 기울이는 속도')),
      this.group('순항', this.choice('cruise_altitude_m', '순항 고도', 'T1~T3에서 순항 전환을 시작하는 고도'),
        this.choice('cruise_speed_mps', '순항 속도')),
      this.group('착륙 전환', this.choice('return_method', '복귀 방식', '순항에서 수직 비행으로 돌아오는 방식')),
      this.group('수직 착륙', this.choice('arrival_altitude_m', '도착 고도', '착륙 직전 도착지 위에서 잠시 머무는 고도')));
    const row = this.selected;
    const title = kit.el('input', 'adt-input adt-input--s');
    const defaultName = `조건 ${row.number}`;
    Object.assign(title, {type: 'text', maxLength: 80, value: row.name === defaultName ? interiorText(defaultName) : row.name});
    title.oninput = () => {row.name = title.value; this.updateRow(row);};
    title.onchange = () => {
      row.name = row.name.trim() || defaultName;
      title.value = row.name === defaultName ? interiorText(defaultName) : row.name;
      this.updateRow(row);
    };
    const head = kit.el('header', 'fs-card__head');
    head.append(kit.field('조건 이름', title), route);
    const phaseOptions = [...parts.children].map((node, i) => ({id: PHASES[i], name: node.querySelector('h3').textContent}));
    const phases = this.phases = kit.seg(phaseOptions, this.activePart, id => this.selectPart(id), '비행 단계');
    phases.className += ' fs-phases';
    for (const button of phases.children) button.className = 'fs-phase';
    this.selectPart(this.activePart);
    this.profile = kit.card('fs-test__profile', head, ...(aircraftPresets.length ? [presets] : []),
      procedures, this.figure, legend, phases, parts);
    // 2. Wind.
    this.rose = kit.el('div', 'fs-rose-wrap');
    const turbulent = this.vary.get('wind.kind')?.includes('turbulence') || this.wind.kind === 'turbulence';
    const seed = kit.el('input', 'adt-input adt-input--s');
    Object.assign(seed, {type: 'number', min: '0', max: '99999', step: '1', value: String(this.wind.seed)});
    seed.onchange = () => {
      row.wind.seed = Math.max(0, Math.min(99999, Math.round(seed.valueAsNumber || 0)));
      seed.value = String(row.wind.seed);
      this.updateRow(row);
    };
    const windFields = kit.el('div', 'fs-wind__fields');
    windFields.append(this.choice('wind.speed_mps', '풍속'), this.choice('wind.from_deg', '풍향', '바람이 불어오는 방위'),
      this.choice('wind.kind', '종류', '일정풍, 돌풍, 풍향 변화 돌풍, 난류'));
    if (turbulent) windFields.append(this.choice('wind.intensity', '난류 세기', '평균풍 대비 변동 크기. 약함 10%, 보통 20%, 강함 30%'),
      kit.field('난수 번호', seed, '같은 번호는 같은 난류. 반복 시험은 회차마다 번호가 1씩 증가'));
    const windBody = kit.el('div', 'fs-wind');
    windBody.append(this.rose, windFields);
    this.weather = kit.card('fs-test__wind', kit.heading('forecast', row.name || '바람'), windBody);
    editor.append(this.profile, this.weather);
    this.selectArea(this.area);
    this.paintFigure(); this.paintRose();
  }

  conditionPanel() {
    const kit = this.kit;
    this.rowNodes = new Map();
    this.selectedButton = null;
    this.addButton = kit.button('조건 추가', () => {this.addCondition(); this.focusCondition();}, {
      icon: 'plus', title: '선택한 조건을 복사해 새 조건으로 추가'});
    this.addButton.disabled = this.rows.length >= this.limits.max_cases;
    const list = kit.el('ol', 'fs-conditions');
    list.setAttribute('aria-label', '시험 조건');
    for (const row of this.rows) {
      const line = kit.el('li', 'fs-condition'), chosen = row === this.selected;
      line.dataset.selected = String(chosen);
      const pick = kit.el('button', 'fs-condition__pick');
      pick.type = 'button'; pick.setAttribute('aria-pressed', String(chosen));
      pick.onclick = () => {if (this.selected !== row) {this.selected = row; this.focusCondition();}};
      if (chosen) this.selectedButton = pick;
      const name = kit.el('strong'), combinations = kit.el('span', 'fs-condition__count');
      const detail = kit.el('div', 'fs-condition__summary');
      detail.id = 'fs-condition-summary-' + row.number;
      pick.setAttribute('aria-describedby', detail.id);
      pick.append(name, combinations);
      const repeat = kit.el('input', 'adt-input adt-input--s');
      Object.assign(repeat, {type: 'number', min: '1', max: String(this.limits.max_repeats), step: '1', value: String(row.repeats)});
      repeat.oninput = () => {
        const value = Number(repeat.value);
        if (Number.isInteger(value) && value >= 1 && value <= this.limits.max_repeats) {
          row.repeats = value; this.paintCount();
        }
      };
      repeat.onchange = () => {
        repeat.value = String(Math.max(1, Math.min(this.limits.max_repeats, Math.round(Number(repeat.value) || 1))));
        repeat.oninput();
      };
      const remove = kit.button('', () => {this.removeCondition(row); this.focusCondition();}, {icon: 'trash', kind: 'quiet'});
      line.append(pick, kit.field('반복 수', repeat), remove, detail);
      this.rowNodes.set(row, {name, combinations, detail, repeat, remove});
      this.updateRow(row); list.append(line);
    }
    const panel = kit.card('fs-test__conditions', kit.heading('list', '시험 조건', this.addButton));
    panel.append(this.rows.length ? list : kit.el('p', 'fs-conditions__empty', '등록된 시험 조건 없음'));
    return panel;
  }

  windSummary(row) {
    const {kit} = this, {wind, vary} = row;
    const speeds = this.rowValues(row, 'wind.speed_mps'), kinds = this.rowValues(row, 'wind.kind');
    const turbulent = kinds.includes('turbulence');
    const windGroup = kit.el('div', 'fs-condition__wind');
    const measure = kit.el('div', 'fs-condition__measure');
    measure.append(kit.el('span', 'fs-condition__caption', turbulent ? '평균 풍속' : '풍속'),
      kit.el('strong', 'fs-condition__speed', speeds.join(', ')), kit.el('span', 'fs-condition__unit', ' m/s'));
    const weather = kit.el('div', 'fs-condition__weather');
    const tag = text => kit.el('span', 'fs-condition__tag', text);
    const calm = speeds.every(speed => speed === 0);
    if (!calm || vary.has('wind.from_deg') || wind.from_deg !== this.windOptions.default.from_deg) {
      weather.append(...this.rowLabels(row, 'wind.from_deg').map(tag));
    }
    if (calm && kinds.length === 1 && kinds[0] === 'steady') weather.append(tag('무풍'));
    else weather.append(...this.rowLabels(row, 'wind.kind').map(tag));
    if (turbulent) {
      const parameters = kit.el('div', 'fs-condition__turbulence');
      parameters.append(kit.el('span', null, '난류 세기 ' + this.rowLabels(row, 'wind.intensity').join(', ')),
        kit.el('span', null, '난수 번호 ' + wind.seed));
      weather.append(parameters);
    }
    windGroup.append(measure, weather);
    return windGroup;
  }

  updateRow(row) {
    const nodes = this.rowNodes?.get(row);
    if (!nodes) return;
    const {kit} = this, name = row.name.trim() || `조건 ${row.number}`;
    const count = this.combinations(row);
    nodes.name.textContent = name;
    nodes.combinations.textContent = row.invalidNumbers.size ? '입력 확인' : count > 1 ? count + '개 조합' : '';
    nodes.repeat.setAttribute('aria-label', name + ' 반복 횟수');
    nodes.remove.title = name + ' 삭제'; nodes.remove.setAttribute('aria-label', nodes.remove.title);
    const fact = (label, value) => {
      const item = kit.el('div', 'fs-condition__fact');
      item.append(kit.el('dt', null, label), kit.el('dd', null, value));
      return item;
    };
    const group = (kind, label, ...facts) => {
      const section = kit.el('div', 'fs-condition__group fs-condition__' + kind);
      const list = kit.el('dl');
      list.append(...facts);
      section.append(kit.el('span', 'fs-condition__caption', label), list);
      return section;
    };
    const cruise = group('cruise', '순항',
      fact('고도', this.rowValues(row, 'cruise_altitude_m').join(', ') + ' m'),
      fact('속도', this.rowValues(row, 'cruise_speed_mps').join(', ') + ' m/s'));
    const departures = this.rowValues(row, 'departure_procedure');
    const mirror = departures.length === 1 && departures[0] !== 'custom' ? departures[0] + ' 역순' : '출발의 역순';
    const procedures = {custom: '직접 설정', mirror};
    const procedureNames = ids => ids.map(id => procedures[id] ?? id).join(', ');
    const transition = group('procedure', '비행 전환',
      fact('출발', procedureNames(departures)), fact('도착', procedureNames(this.rowValues(row, 'arrival_procedure'))));
    nodes.detail.replaceChildren(this.windSummary(row), cruise, transition);
    const extra = kit.el('dl', 'fs-condition__settings');
    for (const [key, label] of Object.entries(PROFILE_LABELS)) {
      if (row.plan[key] !== this.options.default[key] || row.vary.has(key)) extra.append(fact(label, this.rowLabels(row, key).join(', ')));
    }
    if (extra.children.length) nodes.detail.append(extra);
  }

  render() {
    const kit = this.kit;
    const root = this.root = kit.el('div', 'fs-test');
    const editor = kit.el('div', 'fs-test__editor'), sidebar = this.sidebar = kit.el('aside', 'fs-test__sidebar');
    this.navigation = kit.seg([{id:'profile',name:'비행 경로'}, {id:'wind',name:'바람'}, {id:'craft',name:'기체와 제어기'}],
      this.area, id => this.selectArea(id), '시험 설정');
    this.navigation.className += ' fs-editor-switch';
    this.navigation.children[1].className = 'fs-wind-switch';
    this.condition = kit.el('div', 'fs-test__condition');
    this.renderCondition();
    sidebar.append(this.conditionPanel());
    // 3. How it is run.
    const mode = kit.seg([{id: 'data', name: '데이터만 계산', tip: '화면 없이 빠르게 계산, 여러 시험 동시 진행'},
      {id: 'visual', name: '화면으로 보기', tip: '3D 화면에서 한 비행씩 진행, 배속 변경 가능'}], this.mode, value => {this.mode = value; this.paintCount();}, '실행 방식');
    const name = kit.el('input', 'adt-input adt-input--s');
    Object.assign(name, {type: 'text', maxLength: 80, value: this.name, placeholder: `${this.studio.modelName} 시험`});
    name.oninput = () => {this.name = name.value;};
    this.summary = kit.el('dl', 'fs-plan-sum');
    const runBody = kit.el('div', 'fs-runset');
    runBody.append(kit.field('실행 방식', mode), kit.field('시험 이름', name), this.summary);
    const run = kit.card('fs-test__run', kit.heading('play', '실행'), runBody);
    // 4. What is flown: the aircraft's configuration and controller, as the model step left them.
    const catalog = this.studio.catalog;
    const choices = ['python', ...(catalog.kfds_available ? ['kfds'] : []), ...(catalog.vdt_dynamic_available ? ['vdt_dynamic'] : [])];
    const bindings = catalog.models.find(item => item.id === this.studio.model)?.dynamics_options;
    const source = kit.el('strong', 'fs-craft__name');
    let trimField;
    const showSource = () => {
      const binding = bindings?.[this.powertrain];
      const delivery = this.powertrain === 'vdt_dynamic';
      source.textContent = delivery ? (binding?.model ?? 'VDT Dynamic') : this.studio.models.db.name;
      if (trimField) trimField.hidden = delivery;
    };
    const engine = kit.select(choices.map(id => ({id, name:vdtSolver(id), tip:vdtSolver(id, bindings?.[id])})),
      this.powertrain, value => {this.powertrain = value; showSource();}, {label: '동역학 실행기'});
    const aero = kit.select([{id: 'flight_trim', name: '공력표에 맞춰 자동'}, {id: 'source', name: '원본 모멘트표'}], this.aeroSetup,
      value => {this.aeroSetup = value;}, {label: '공력 보정'});
    this.controllerSelect = kit.el('div');
    const craft = kit.el('div', 'fs-craft');
    craft.append(kit.field('기체', kit.el('strong', 'fs-craft__name', this.studio.modelName)),
      kit.field('AeroDB', source),
      kit.field('제어기', this.controllerSelect, '제어기 조정과 가져오기는 제어기 튜닝 단계'),
      kit.field('동역학 실행기', engine));
    if (this.studio.model === 'kp2a_v04') {
      const setup = this.studio.models.setup;
      const trim = setup.aero !== setup.model && !setup.aerodb ? kit.el('strong', 'fs-craft__name', '원본 모멘트표') : aero;
      trimField = kit.field('공력 보정', trim, 'KP-2A 기체와 그 공력표에 추정 피치 트림 적용');
      craft.append(trimField);
    }
    showSource();
    this.craft = kit.card('fs-test__craft', kit.heading('plane', '기체와 제어기',
      kit.button('기체 설정', () => this.studio.show('model'), {icon: 'database', kind: 'quiet'})), craft);
    this.craft.hidden = this.area !== 'craft';
    editor.append(this.navigation, this.condition, this.craft); sidebar.append(run); root.append(editor, sidebar);
    this.paintCount();
    void this.paintControllers();
    return root;
  }

  async paintControllers() {
    const kit = this.kit, studio = this.studio, host = this.controllerSelect;
    let list = [];
    try {list = await studio.controllerPanel.load();} catch (error) {
      if (studio.active && studio.view === 'test' && host === this.controllerSelect) studio.note(error.message, true);
    }
    if (!list || host !== this.controllerSelect || !studio.active || studio.view !== 'test') return;
    const chosen = studio.controllerFor();
    host.replaceChildren(kit.select([{id: '', name: '기본 제어기'}, ...list.map(item => ({id: item.id, name: item.name + (item.matches ? '' : ' (다른 구성)')}))],
      list.some(item => item.id === chosen) ? chosen : '', value => {
        studio.useController(studio.model, value || null);
        if (studio.models.section === 'controller' && studio.models.panel) studio.controllerPanel.refresh();
      }, {label: '제어기'}));
  }

  // Only the selected condition depends on its plan. The batch execution settings and controller query stay put.
  repaint(rowsChanged = false, key, focus = 'select') {
    if (this.studio.view !== 'test') return;
    this.renderCondition();
    if (rowsChanged) {
      const scrollTop = this.sidebar.querySelector('.fs-conditions')?.scrollTop;
      this.sidebar.children[0].remove();
      this.sidebar.prepend(this.conditionPanel());
      const list = this.sidebar.querySelector('.fs-conditions');
      if (list && scrollTop) list.scrollTop = scrollTop;
    } else if (this.selected) this.updateRow(this.selected);
    this.paintCount();
    if (key) this.condition.querySelector(`[data-key="${key}"]`)?.querySelector(focus)?.focus({preventScroll:true});
  }
  changed(key) {
    // The amount of the height change shows only while a changing shape is chosen; the wind's extra choices likewise.
    if (['height_shape', 'wind.kind', 'departure_procedure', 'arrival_procedure'].includes(key)) {this.repaint(false, key); return;}
    if (key === 'wind.speed_mps' || key === 'wind.from_deg') this.paintRose();
    if (['transition_altitude_m', 'cruise_altitude_m', 'arrival_altitude_m', 'height_change_m'].includes(key)) this.paintFigure();
    this.updateRow(this.selected); this.paintCount();
  }

  paintFigure() {
    const presets = this.options.presets, plan = this.plan, cruise = plan.cruise_altitude_m;
    for (const [i, note] of (this.procedureNotes ?? []).entries()) {
      const p = procedureLevels(plan, presets, i === 1);
      if (!p) {note.textContent = ''; note.title = ''; continue;}
      const heights = (a, b) => (a === b ? String(a) : `${a}에서 ${b}`) + ' m';
      const sequence = i ? [`고정익 ${heights(cruise, p.wingEntry)}`, `착륙 전환 ${heights(p.wingEntry, p.rotorEnd)}`,
        `${p.id === 'T4' ? '로터 전진 하강' : '로터'} ${heights(p.rotorEnd, plan.arrival_altitude_m)}`]
        : [`정지 비행 ${p.hover} m`, ...(p.id === 'T4' ? [`로터 전진 상승 ${heights(p.hover, p.rotorEnd)}`] : []),
          `순항 전환 ${heights(p.rotorEnd, p.wingEntry)}`, `고정익 ${heights(p.wingEntry, cruise)}`];
      const preset = presets.find(item => item.id === p.id);
      note.title = i ? preset.reverse_tip : preset.tip;
      note.replaceChildren(...sequence.map(term => this.kit.el('span', null, term)));
    }
    this.drawRoute();
  }
  // The picture lies in its frame, which takes the height the desk has left over (flight_sim.css).
  drawRoute() {
    this.figure?.style.setProperty('min-height', profileHeight(this.figureWidth ?? 1000) + 'px');
    this.figure?.replaceChildren(drawProfile(this.kit.document, this.plan, {names: this.routeNames,
      presets: this.options.presets, width: this.figureWidth, height: this.figureHeight, onSpan: id => this.selectPart(id)}));
  }
  destroy() {
    this.figureResize?.disconnect();
    this.figure = null;
  }
  paintRose() {
    this.rose?.replaceChildren(drawWindRose(this.kit.document, {fromDeg: this.wind.from_deg, speed: this.wind.speed_mps}));
  }

  combinations(row) {return [...row.vary.values()].reduce((count, values) => count * values.length, 1);}
  total() {return this.rows.reduce((sum, row) => sum + this.combinations(row) * row.repeats, 0);}
  canStart() {const total = this.total(); return total > 0 && total <= this.limits.max_cases && !this.rows.some(row => row.invalidNumbers.size);}
  // About how long one flight of the plan lasts, in its own seconds.
  flightSeconds({plan, wind}) {
    const speed = Math.max(5, plan.cruise_speed_mps - 0.6 * wind.speed_mps);
    const out = procedureLevels(plan, this.options.presets), back = procedureLevels(plan, this.options.presets, true);
    return 60 + (out?.rotorEnd ?? plan.transition_altitude_m) / 1.9 + Math.max(0, (back?.rotorEnd ?? 0) - plan.arrival_altitude_m) / 1.5
      + plan.hover_s + this.route.length_m / speed + 120
      + plan.arrival_altitude_m / 1.1;
  }
  expectedSeconds() {
    if (!this.canStart()) return 0;
    const visual = this.mode === 'visual';
    const lanes = Array(visual ? 1 : Math.min(this.limits.workers, this.total())).fill(0);
    for (const row of this.rows) {
      const seconds = this.flightSeconds(row) / (visual ? 1 : RATE);
      const flights = this.combinations(row) * row.repeats;
      for (let i = 0; i < flights; i++) lanes[lanes.indexOf(Math.min(...lanes))] += seconds;
    }
    return Math.max(...lanes);
  }

  paintCount() {
    const kit = this.kit, total = this.total(), over = total > this.limits.max_cases;
    const invalid = this.rows.find(row => row.invalidNumbers.size);
    if (this.phases) {
      for (const [i, part] of [...this.parts.children].entries()) {
        const button = this.phases.children[i];
        const error = [...part.querySelectorAll('.fs-choice')].some(node => this.selected.invalidNumbers.has(node.dataset.key));
        button.dataset.error = String(error);
        button.title = error ? '입력 확인' : '';
      }
    }
    // A calculation of some seconds is over before its length is read: only a longer one says how long.
    const length = total && !over && !invalid ? this.expectedSeconds() : 0;
    const time = length >= 10 ? '약 ' + duration(length) : '';
    if (this.summary) {
      this.summary.replaceChildren();
      const row = (term, value) => {const pair = kit.el('div'); pair.append(kit.el('dt', null, term), kit.el('dd', null, value)); this.summary.append(pair);};
      row('시험 조건', this.rows.length + '개');
      row('시험 수', total + '건');
      row(this.mode === 'visual' ? '3D 동시 비행' : '동시 계산', (this.mode === 'visual' ? Math.min(1, total) : Math.min(this.limits.workers, total)) + '건');
      if (time) row(this.mode === 'visual' ? '비행 시간 합계' : '예상 소요', time);
      this.summary.dataset.over = String(over);
    }
    if (this.studio.testMeta) this.studio.testMeta.textContent = invalid ? (invalid.name.trim() || `조건 ${invalid.number}`) + ' 입력 확인'
      : over ? `시험 ${total}건, 한 번에 ${this.limits.max_cases}건까지`
      : total ? `시험 ${total}건${time && ', ' + time}` : '시험 조건 없음';
    if (this.studio.startButton) this.studio.startButton.disabled = Boolean(this.studio.busy) || !this.canStart();
  }

  // What the server is asked to fly.
  request() {
    const conditions = this.rows.map(({name, plan, wind, vary, repeats}) =>
      ({name: name.trim(), plan: {...plan}, wind: {...wind}, vary: Object.fromEntries(vary), repeats}));
    return {conditions, ...(this.destination ? {destination: this.destination} : {}),
      mode: this.mode, name: this.name.trim(), powertrain: this.powertrain,
      aero_setup: this.studio.model === 'kp2a_v04' && this.powertrain !== 'vdt_dynamic' ? this.aeroSetup : 'source'};
  }
}
