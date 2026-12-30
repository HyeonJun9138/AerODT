// The graphs of a flight test, laid out the way a flight log is reviewed: ready-made sheets (attitude tracking,
// control outputs, rotors, battery, conversion...) whose graphs all share one time axis, one cursor and one zoom,
// and any graph changed by picking its values from a searchable list. Each sheet keeps what was changed in it.
import {pageWidth} from '../../../../../platform/web/design_system/screen_edges.js';
import {PALETTE} from './series_plot.js';
import {PlotLink, curveStats, linkedPlot, lowerBound, nearestIndex} from './analysis_plot.js';
import {graphCsv, saveResultFile} from './result_exports.js';

const STORE_KEY = 'aerodt.vdt.analysis.v1';
const MAX_CURVES = 6;
// Each graph: {ys} along the shared axis, {x, ys} one value against another, or {kind: 'map'} the ground track.
export const SHEETS = [
  {id: 'overview', name: '개요', plots: [{kind: 'map'}, {ys: ['altitude_m']}, {ys: ['airspeed_mps', 'groundspeed_mps']},
    {ys: ['tilt_left_deg', 'tilt_right_deg']}, {ys: ['power_kw']}, {ys: ['soc_pct']}]},
  {id: 'attitude', name: '자세 추종', plots: [{ys: ['roll_deg']}, {ys: ['pitch_deg']}, {ys: ['heading_deg']}, {ys: ['beta_deg']}]},
  {id: 'rates', name: '각속도와 하중', plots: [{ys: ['p_dps']}, {ys: ['q_dps']}, {ys: ['r_dps']}, {ys: ['load_factor']}]},
  {id: 'motion', name: '위치와 속도', plots: [{kind: 'map'}, {ys: ['altitude_m']}, {ys: ['climb_mps']}, {ys: ['airspeed_mps']},
    {ys: ['groundspeed_mps']}, {ys: ['north_mps', 'east_mps']}]},
  {id: 'outputs', name: '제어 출력', plots: [{ys: ['roll_moment_cmd_nm', 'pitch_moment_cmd_nm', 'yaw_moment_cmd_nm']},
    {ys: ['up_force_cmd_n', 'forward_force_cmd_n', 'side_force_cmd_n']},
    {ys: ['rotor_cmd_1_pct', 'rotor_cmd_2_pct', 'rotor_cmd_3_pct', 'rotor_cmd_4_pct']},
    {ys: ['duty_1_pct', 'duty_2_pct', 'duty_3_pct', 'duty_4_pct']},
    {ys: ['aileron_deg', 'ruddervator_left_deg', 'ruddervator_right_deg']}, {ys: ['tilt_left_deg', 'tilt_right_deg']},
    {ys: ['allocation_residual']}]},
  {id: 'rotors', name: '로터와 모터', plots: [{ys: ['thrust_1_n', 'thrust_2_n', 'thrust_3_n', 'thrust_4_n']},
    {ys: ['rpm_1', 'rpm_2', 'rpm_3', 'rpm_4']},
    {ys: ['motor_current_1_a', 'motor_current_2_a', 'motor_current_3_a', 'motor_current_4_a']},
    {ys: ['axial_inflow_1_mps', 'axial_inflow_2_mps', 'axial_inflow_3_mps', 'axial_inflow_4_mps']},
    {ys: ['thrust_total_n']}, {ys: ['blade_deg']}, {ys: ['drives_limited']}]},
  {id: 'battery', name: '배터리', plots: [{ys: ['power_kw']}, {ys: ['current_a']}, {ys: ['voltage_v']}, {ys: ['cell_v', 'cell_ocv_v']},
    {ys: ['cell_margin_v']}, {ys: ['soc_pct']}, {ys: ['cell_temperature_c']}, {ys: ['drives_limited']}]},
  {id: 'aero', name: '공력', plots: [{ys: ['alpha_deg']}, {ys: ['beta_deg']}, {ys: ['qbar_pa']}, {ys: ['lift_n', 'drag_n']},
    {ys: ['wing_load']}, {x: 'alpha_deg', ys: ['beta_deg']}]},
  {id: 'conversion', name: '순항 전환 분석', zoom: ['conversion'], plots: [
    {ys: ['tilt_left_deg', 'tilt_right_deg']}, {ys: ['tilt_left_rate_dps', 'tilt_right_rate_dps']}, {ys: ['airspeed_mps']},
    {ys: ['altitude_m']}, {ys: ['pitch_deg', 'alpha_deg']}, {ys: ['wing_load']}, {ys: ['thrust_total_n']},
    {x: 'airspeed_mps', ys: ['tilt_left_deg', 'tilt_right_deg']}, {x: 'airspeed_mps', ys: ['alpha_deg']}]},
  {id: 'wind', name: '바람', plots: [{ys: ['wind_speed_mps']}, {ys: ['wind_from_deg']}, {ys: ['wind_up_mps']},
    {ys: ['airspeed_mps', 'groundspeed_mps']}]},
  {id: 'custom', name: '내 구성', plots: [{ys: ['altitude_m']}, {ys: ['airspeed_mps']}]},
];
const STAGE_TONES = {climb: 'rgba(25,169,121,.10)', depart_hover: 'rgba(25,169,121,.16)', conversion: 'rgba(148,94,207,.16)',
  route_cruise: 'rgba(11,132,204,.07)', recover: 'rgba(148,94,207,.16)', pad_approach: 'rgba(25,169,121,.16)',
  arrival_hover: 'rgba(25,169,121,.16)', land: 'rgba(25,169,121,.10)'};
STAGE_TONES.rotor_climb = STAGE_TONES.rotor_descent = STAGE_TONES.depart_hover;
const ZOOM_STAGES = ['climb', 'depart_hover', 'rotor_climb', 'conversion', 'route_cruise', 'recover',
  'rotor_descent', 'pad_approach', 'arrival_hover', 'land'];
// Solid, dotted, dash-dot, then long dashes; a target keeps its own short dashes.
const LINE_PATTERNS = [null, [1.5, 3], [9, 3, 2, 3], [12, 5]];
const copyPlots = plots => plots.map(plot => ({...plot, ys: [...(plot.ys ?? [])]}));

export class FlightAnalysis {
  constructor({kit, window, columns, groups, stageNames, route}) {
    Object.assign(this, {kit, window, columns, groups, stageNames, route});
    this.link = new PlotLink();
    this.plots = [];
    let saved = null;
    try {saved = JSON.parse(window.localStorage.getItem(STORE_KEY));} catch { /* defaults */ }
    this.state = {sheet: 'overview', axis: 'time_s', refs: true, stats: false, sheets: {}, ...(saved && typeof saved === 'object' ? saved : {})};
    if (!this.state.sheets || typeof this.state.sheets !== 'object' || Array.isArray(this.state.sheets)) this.state.sheets = {};
    if (!SHEETS.some(sheet => sheet.id === this.state.sheet)) this.state.sheet = 'overview';
    if (!['time_s', 'track_m'].includes(this.state.axis)) this.state.axis = 'time_s';
    this.link.on(kind => {if (kind === 'cursor') this.showCursor(); else this.showSpan();});
  }

  save() {try {this.window.localStorage.setItem(STORE_KEY, JSON.stringify(this.state));} catch { /* lasts this visit */ }}

  sheet() {return SHEETS.find(sheet => sheet.id === this.state.sheet);}
  // The graphs of the sheet shown: as changed here, else as made.
  layout() {
    const kept = this.state.sheets[this.state.sheet];
    const valid = plot => plot && (plot.kind === 'map' || (Array.isArray(plot.ys) && plot.ys.every(id => this.columns.has(id)) && (!plot.x || this.columns.has(plot.x))));
    return Array.isArray(kept) && kept.every(valid) ? kept : copyPlots(this.sheet().plots).map(plot => ({...plot, ys: plot.ys.filter(id => this.columns.has(id))}));
  }
  change(mutate) {
    const plots = copyPlots(this.layout());
    mutate(plots);
    this.state.sheets[this.state.sheet] = plots;
    this.save(); this.paint();
  }

  name(id) {return this.kit.name(this.columns.get(id)) ?? id;}
  referenceChannel(id, record) {
    const reference = this.columns.get(id)?.reference;
    if (reference && record.has(reference)) return reference;
    if ((id === 'tilt_left_deg' || id === 'tilt_right_deg') && record.has('tilt_ref_deg')) return 'tilt_ref_deg';
    return null;
  }
  unit(id) {return this.columns.get(id)?.unit ?? '';}
  axisLabel(id) {const unit = this.unit(id); return unit ? `${this.name(id)} (${unit})` : this.name(id);}

  // `records`: the compared cases' records in order; `cases`: their numbers; `selected`: the one chosen.
  render(view, {records, cases, selected, readout, testId}) {
    Object.assign(this, {view, readout, cases, testId});
    this.records = records;
    this.primary = records[cases.indexOf(selected)] ?? null;
    const key = testId + ':' + cases.join(',');
    if (key !== this.key) {this.key = key; this.link.view = null; this.link.cursor = null;}
    this.paint();
  }

  clear() {for (const plot of this.plots.splice(0)) plot.destroy(); this.closePicker();}

  // The shared axis of a record, and where a time falls along it.
  along(record) {return record.series(this.state.axis);}
  place(record, time) {
    if (this.state.axis === 'time_s') return time;
    const times = record.series('time_s'), i = Math.min(times.length - 1, lowerBound(times, time));
    return i < 0 ? time : this.along(record)[i];
  }
  domain() {
    let low = Infinity, high = -Infinity;
    for (const record of this.records) {
      if (!record) continue;
      const values = this.along(record).filter(Number.isFinite);
      if (values.length) {low = Math.min(low, values[0]); high = Math.max(high, values.at(-1));}
    }
    return Number.isFinite(low) ? [low, Math.max(high, low + 1)] : [0, 1];
  }

  paint() {
    const kit = this.kit, view = this.view;
    this.clear();
    const wrap = kit.el('div', 'fs-an');
    const tools = kit.el('div', 'fs-an__tools');
    const topics = kit.el('div','fs-an__topics');
    const sheets = kit.select(SHEETS,this.state.sheet,id=>{
      const sheet=SHEETS.find(item=>item.id===id);
      if (!sheet || sheet.id===this.state.sheet) return;
      this.state.sheet=sheet.id;
      this.save();
      this.link.cursor=null;
      if (sheet.zoom) this.zoomStages(sheet.zoom,false); else this.link.view=null;
      this.paint();
      this.sheetSelect?.focus?.({preventScroll:true});
    },{label:'분석 항목'});
    this.sheetSelect=sheets;
    const choices=[{id:'all',name:'전체 구간'}];
    this.stageIds=ZOOM_STAGES.filter(id=>this.primary?.stages.some(stage=>stage.id===id));
    const label={conversion:'순항 전환',recover:'착륙 전환'};
    for(const id of this.stageIds)choices.push({id,name:label[id]??this.stageNames[id]??id});
    choices.push({id:'custom',name:'선택 구간'});
    const stages=this.stageSelect=kit.select(choices,'all',id=>{
      if(id==='all')this.link.zoom(null);
      else if(this.stageIds.includes(id))this.zoomStages([id]);
    },{label:'비행 구간'});
    stages.children[choices.length-1].disabled=true;
    topics.append(kit.field('분석 항목',sheets),kit.field('비행 구간',stages));
    const axis = kit.seg([{id: 'time_s', name: kit.english?'Time':'시간'}, {id: 'track_m', name: '비행 거리'}], this.state.axis,
      value => {this.state.axis = value; this.link.view = null; this.link.cursor = null; this.save(); this.paint();}, '가로축');
    const toggle = (label, key, tip) => {
      const button = kit.el('button', 'fs-chip', label); button.type = 'button'; button.title = tip;
      button.setAttribute('aria-pressed', String(Boolean(this.state[key])));
      button.onclick = () => {this.state[key] = !this.state[key]; this.save(); this.paint();};
      return button;
    };
    const right = kit.el('div', 'fs-an__right');
    const sheetCsv = kit.button('CSV 저장', () => this.saveCsv(), {icon: 'download', title: '표시 중인 그래프와 구간을 CSV로 저장'});
    right.append(axis, toggle('목표값 표시', 'refs', '목표값 점선 표시'), toggle('구간 통계', 'stats', '보이는 구간의 최소, 최대, 평균, 지령 대비 RMS 오차'), sheetCsv,
      kit.button('그래프 추가', () => this.change(plots => plots.push({ys: []})), {icon: 'plus'}),
      kit.button('', () => {delete this.state.sheets[this.state.sheet]; this.save(); this.paint();}, {icon: 'undo', kind: 'quiet', title: '이 묶음을 처음 구성으로'}),
      kit.hint('그래프 위를 좌우로 끌면 모든 그래프가 그 구간으로 확대, 두 번 누르면 전체. 범례 이름을 누르면 곡선 숨기기, ×는 빼기.'));
    tools.append(topics, right);
    const grid = kit.el('div', 'fs-an__grid');
    wrap.append(tools, grid);
    view.replaceChildren(wrap);
    this.layout().forEach((plot, at) => grid.append(this.card(plot, at)));
    sheetCsv.disabled = !this.plots.some(entry => entry.hasData);
    if (!this.plots.length) grid.append(kit.el('p','adt-empty','표시할 그래프 없음'));
    this.showSpan(); this.showCursor();
  }

  // The span of some stages of the chosen case, a little wider so each is seen entering and leaving.
  stageRange(ids) {
    const record = this.primary, spans = record?.stages.filter(stage => ids.includes(stage.id)) ?? [];
    if (!spans.length) return null;
    const from = Math.min(...spans.map(stage => stage.start_s)), to = Math.max(...spans.map(stage => stage.end_s));
    const margin = Math.max(2, (to - from) * 0.06);
    return [this.place(record, Math.max(0, from - margin)), this.place(record, to + margin)];
  }

  zoomStages(ids, emit = true) {
    const range = this.stageRange(ids);
    if (emit) this.link.zoom(range); else this.link.view = range;
  }

  // One graph: its legend with the values under the cursor, its tools, the drawing, and its figures if asked.
  card(plot, at) {
    const kit = this.kit, figure = kit.el('figure', 'fs-an-plot');
    const head = kit.el('figcaption', 'fs-an-plot__head');
    const legend = kit.el('div', 'fs-an-plot__legend');
    const single = this.cases.length === 1;
    const available = id => this.records.some(record => record?.has(id));
    const entries = [];
    const curves = [];
    const mapped = plot.kind === 'map';
    const ys = mapped ? [] : plot.ys;
    ys.forEach((id, position) => {
      const chip = kit.el('span', 'fs-an-chip');
      const tone = PALETTE[position % PALETTE.length];
      // Compared cases take the colours, so the values of one graph are told apart by their line.
      const pattern = single ? null : LINE_PATTERNS[position % LINE_PATTERNS.length];
      if (single) chip.style.setProperty('--tone', tone); else chip.dataset.pattern = String(position % LINE_PATTERNS.length);
      const missing = !available(id);
      if (missing) {chip.dataset.missing = 'true'; chip.title = '이 기록에는 없는 값 (이전 시험)';}
      const hidden = (plot.hidden ?? []).includes(id);
      chip.dataset.hidden = String(hidden);
      const label = kit.el('button', 'fs-an-chip__name', this.name(id)); label.type = 'button';
      label.title = hidden ? '다시 보이기' : '숨기기';
      label.onclick = () => this.change(plots => {
        const set = new Set(plots[at].hidden ?? []);
        if (set.has(id)) set.delete(id); else set.add(id);
        plots[at].hidden = [...set];
      });
      const value = kit.el('span', 'fs-an-chip__value');
      const drop = kit.el('button', 'fs-an-chip__drop', '×'); drop.type = 'button'; drop.title = '빼기';
      drop.setAttribute('aria-label', this.name(id) + ' 빼기');
      drop.onclick = () => this.change(plots => {plots[at].ys = plots[at].ys.filter(item => item !== id);});
      chip.append(label, value, drop);
      legend.append(chip);
      entries.push({id, value, curves: []});
      this.records.forEach((record, caseAt) => {
        if (!record?.has(id) || !record.has(this.state.axis) || (plot.x && !record.has(plot.x))) return;
        const color = single ? tone : PALETTE[caseAt % PALETTE.length];
        const tag = single ? '' : kit.english ? '#'+(this.cases[caseAt]+1)+' ' : `${this.cases[caseAt] + 1}번 `;
        const s = this.along(record), reference = this.referenceChannel(id, record);
        const target = reference ? record.series(reference) : null;
        const sample = {record, caseNumber: this.cases[caseAt] + 1};
        const curve = {...sample, channel: id, name: tag + this.name(id), color, pattern, hidden, y: record.series(id), ref: target,
          x: plot.x ? record.series(plot.x) : s, s: plot.x ? s : undefined, unit: this.unit(id), slot: curves.length};
        curves.push(curve); entries.at(-1).curves.push(curve);
        // Its target, dashed, along the shared axis, for the case chosen.
        if (target && !plot.x && this.state.refs && (single || record === this.primary)
            && !curves.some(c => c.record === record && c.channel === reference && !c.hidden)) {
          curves.push({...sample, channel: reference, name: tag + this.name(reference), color, dashed: true, hidden, y: target, x: s});
        }
      });
    });
    if (mapped) {
      legend.append(kit.el('span', 'fs-an-plot__title', '지상 항적'));
      this.records.forEach((record, caseAt) => {
        if (!record?.has('east_m') || !record.has('north_m') || !record.has(this.state.axis)) return;
        curves.push({record, caseNumber: this.cases[caseAt] + 1, channel: 'north_m',
          name: single ? '항적' : `${this.cases[caseAt] + 1}번`, color: PALETTE[(single ? 0 : caseAt) % PALETTE.length],
          x: record.series('east_m'), y: record.series('north_m'), s: this.along(record)});
      });
      if (this.route?.line?.length) legend.append(kit.el('span', 'fs-an-plot__note', '점선: 계획 경로'));
    }
    const tools = kit.el('div', 'fs-an-plot__tools');
    const options = kit.el('div','fs-plot-options');
    options.hidden = true;
    if (!mapped) {
      const add = kit.button('값 추가', event => this.openPicker(event.currentTarget, at, plot), {icon: 'plus', title: '이 그래프에 값 추가'});
      add.disabled = plot.ys.length >= MAX_CURVES;
      const xSelect = this.xSelect(plot.x ?? '', value => this.change(plots => {if (value) plots[at].x = value; else delete plots[at].x;}));
      tools.append(add);
      options.append(xSelect);
    }
    const csv = kit.button('CSV 저장', () => this.saveCsv(at), {kind: 'quiet', title: '이 그래프의 표시 데이터 저장 (CSV)'});
    const route = mapped ? this.route?.line : null;
    const hasData = Boolean(route?.length || curves.some(curve => !curve.hidden && curve.x.length));
    csv.disabled = !hasData;
    const show = (open) => {
      options.hidden=!open;
      more.setAttribute('aria-expanded',String(open));
    };
    const more=kit.button('설정',()=>show(options.hidden),{icon:'down',kind:'quiet',title:'이 그래프의 설정과 저장'});
    more.setAttribute('aria-label', (at+1)+'번 그래프 설정');
    more.setAttribute('aria-expanded','false');
    tools.append(more);
    options.append(csv,kit.button('PNG 저장',()=>this.savePicture(at),{icon:'image',kind:'quiet',title:'그림 저장 (PNG)'}),
      kit.button('그래프 지우기',()=>this.change(plots=>plots.splice(at,1)),{icon:'close',kind:'quiet'}));
    figure.onkeydown=event=>{
      if(event.key!=='Escape'||options.hidden)return;
      event.preventDefault();event.stopPropagation();show(false);more.focus();
    };
    head.append(legend, tools);
    const host = kit.el('div', 'fs-an-plot__canvas');
    if (mapped) host.dataset.map = 'true';
    figure.append(head, options, host);
    const record = this.primary;
    const names={conversion:kit.english?'To cruise':'순항 전환',recover:kit.english?'To landing':'착륙 전환'};
    const shades = !plot.x && !mapped && record ? record.stages.filter(stage => STAGE_TONES[stage.id]).map(stage => ({
      from: this.place(record, stage.start_s), to: this.place(record, stage.end_s), name: names[stage.id]??this.stageNames[stage.id], tone: STAGE_TONES[stage.id]})) : [];
    const units = [...new Set(ys.map(id => this.unit(id)))];
    const yLabel = mapped ? (kit.english?'North (m)':'북쪽 (m)') : ys.length === 1 ? this.axisLabel(ys[0]) : units.length === 1 && units[0] ? `[${units[0]}]` : '';
    const background = mapped && this.route?.line ? [{x: this.route.line.map(point => point[1]), y: this.route.line.map(point => point[0])}] : [];
    const graph = linkedPlot(host, {link: this.link, mode: mapped ? 'map' : plot.x ? 'xy' : 'line', domain: this.domain(), series: curves,
      xLabel: mapped ? (kit.english?'East (m)':'동쪽 (m)') : this.axisLabel(plot.x ?? this.state.axis), yLabel, shades, background,
      label: mapped ? '지상 항적' : ys.map(id => this.name(id)).join(', '), empty: ys.length ? (kit.english?'Signal unavailable':'이 기록에 없는 값') : (kit.english?'Select Add signal to start':'값 추가로 표시할 값 선택')});
    const stats = kit.el('table', 'fs-an-stats');
    if (this.state.stats && !mapped && entries.length) figure.append(stats);
    this.plots.push({destroy: graph.destroy, graph, entries, stats, plot, mapped, hasData,
      data: {curves, x: mapped ? 'east_m' : plot.x ?? this.state.axis, route}});
    return figure;
  }

  xSelect(value, change) {
    const kit = this.kit, node = kit.el('select', 'adt-select adt-select--s fs-an-plot__x');
    node.setAttribute('aria-label', '가로축');
    node.title = '가로축: 공유 축이면 모든 그래프와 함께 확대';
    const prefix=kit.english?'X axis: ':'가로축 ';
    const shared = kit.el('option', null, prefix + (this.state.axis === 'time_s' ? (kit.english?'Time':'시간') : (kit.english?'Distance':'비행 거리'))); shared.value = '';
    node.append(shared);
    for (const group of this.groups) {
      const section = kit.el('optgroup'); section.label = kit.name(group);
      for (const column of this.columns.values()) {
        if (column.group !== group.id || column.id === 'time_s') continue;
        const option = kit.el('option', null, prefix + kit.name(column)); option.value = column.id; section.append(option);
      }
      node.append(section);
    }
    node.value = value;
    node.onchange = () => change(node.value);
    return node;
  }

  // The values that may be drawn, grouped and searchable; a tick draws or removes one.
  openPicker(anchor, at, plot) {
    this.closePicker();
    const kit = this.kit, document = this.window.document;
    const panel = kit.el('div', 'fs-picker'); panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', '그래프에 그릴 값');
    const search = kit.el('input', 'adt-input adt-input--s fs-picker__search'); search.type = 'search'; search.placeholder = '값 찾기';
    search.setAttribute('aria-label', '값 찾기');
    const list = kit.el('div', 'fs-picker__list');
    const chosen = new Set(plot.ys);
    const fill = () => {
      const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      list.replaceChildren();
      for (const group of this.groups) {
        const items = [...this.columns.values()].filter(column => column.group === group.id && column.id !== 'time_s'
          && words.every(word => `${column.name} ${column.id} ${group.name} ${column.name_en??''} ${group.name_en??''}`.toLowerCase().includes(word)));
        if (!items.length) continue;
        list.append(kit.el('p', 'fs-picker__group', kit.name(group)));
        for (const column of items) {
          const row = kit.el('label', 'fs-picker__item');
          const tick = kit.el('input'); tick.type = 'checkbox'; tick.checked = chosen.has(column.id);
          const present = this.records.some(record => record?.has(column.id));
          tick.disabled = !present || (!tick.checked && chosen.size >= MAX_CURVES);
          if (!present) row.title = '이 기록에는 없는 값 (이전 시험)';
          tick.onchange = () => {
            if (tick.checked) chosen.add(column.id); else chosen.delete(column.id);
            this.pending = {at, ys: [...plot.ys.filter(id => chosen.has(id)), ...[...chosen].filter(id => !plot.ys.includes(id))]};
            fill();
          };
          row.append(tick, kit.el('span', null, kit.name(column)), kit.el('small', null, column.unit ?? ''));
          list.append(row);
        }
      }
      if (!list.children.length) list.append(kit.el('p', 'fs-picker__group', '맞는 값 없음'));
    };
    search.oninput = fill;
    const done = kit.button('완료', () => this.closePicker(true), {kind: 'primary'});
    panel.append(search, list, done);
    document.body.append(panel);
    const rect = anchor.getBoundingClientRect(), width = 300;
    panel.style.left = Math.max(8, Math.min(pageWidth(this.window) - width - 8, rect.left)) + 'px';
    panel.style.top = Math.min(this.window.innerHeight - 380, rect.bottom + 4) + 'px';
    fill(); search.focus();
    const outside = event => {if (!panel.contains(event.target) && event.target !== anchor) this.closePicker(true);};
    const key = event => {if (event.key === 'Escape') this.closePicker(true);};
    setTimeout(() => document.addEventListener('pointerdown', outside), 0);
    document.addEventListener('keydown', key);
    this.picker = {panel, off: () => {document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key);}};
  }

  closePicker(apply = false) {
    if (!this.picker) return;
    this.picker.off(); this.picker.panel.remove(); this.picker = null;
    const pending = this.pending; this.pending = null;
    if (apply && pending) this.change(plots => {if (plots[pending.at]) plots[pending.at].ys = pending.ys;});
  }

  // The cursor's place, its stage, and every legend's value there.
  showCursor() {
    const cursor = this.link.cursor, record = this.primary;
    if (this.readout) {
      if (!Number.isFinite(cursor) || !record) this.readout.textContent = '';
      else {
        const i = nearestIndex(this.along(record), cursor), time = record.series('time_s')[i];
        const stage = record.stages.find(item => time >= item.start_s && time < item.end_s);
        const unit = this.state.axis === 'time_s' ? ' s' : ' m';
        this.readout.textContent = `${this.state.axis === 'time_s' ? '시간' : '비행 거리'} ${cursor.toLocaleString('ko-KR', {maximumFractionDigits: 1})}${unit}`
          + (this.state.axis === 'time_s' ? '' : `, 시간 ${(time ?? 0).toLocaleString('ko-KR', {maximumFractionDigits: 1})} s`)
          + (stage ? `, ${this.stageNames[stage.id] ?? stage.id}` : '');
      }
    }
    for (const {entries, graph} of this.plots) {
      const values = Number.isFinite(cursor) ? graph.valuesAt(cursor) : [];
      for (const entry of entries) {
        entry.value.replaceChildren();
        if (!Number.isFinite(cursor)) continue;
        for (const curve of entry.curves) {
          const value = values[curve.slot]?.[1];
          if (!Number.isFinite(value)) continue;
          const text = this.kit.el('b', null, value.toLocaleString('ko-KR', {maximumFractionDigits: Math.abs(value) >= 100 ? 1 : 3}));
          if (entry.curves.length > 1) text.style.color = curve.color;
          entry.value.append(text);
        }
        if (entry.value.children.length && entry.curves[0]?.unit) entry.value.append(this.kit.el('small', null, entry.curves[0].unit));
      }
    }
  }

  // A hand-drawn range stays distinct from a named stage and the entire flight.
  showSpan() {
    const view = this.link.view;
    if(this.stageSelect){
      const match=(this.stageIds??[]).find(id=>{
        const range=this.stageRange([id]);
        return view && range && Math.abs(view[0]-range[0])<1e-6 && Math.abs(view[1]-range[1])<1e-6;
      });
      this.stageSelect.value=view?match??'custom':'all';
    }
    if (!this.state.stats) return;
    const kit = this.kit;
    for (const {entries, stats, mapped} of this.plots) {
      if (mapped || !entries.length) continue;
      stats.replaceChildren();
      const head = kit.el('tr');
      for (const word of ['값', '최소', '최대', '평균', '지령 대비 RMS']) head.append(kit.el('th', null, word));
      const thead = kit.el('thead'); thead.append(head);
      const body = kit.el('tbody');
      for (const entry of entries) for (const curve of entry.curves) {
        const figures = curveStats(curve, view);
        const row = kit.el('tr');
        const name = kit.el('th', null, curve.name); name.style.setProperty('--tone', curve.color);
        row.append(name);
        const cell = value => kit.el('td', null, Number.isFinite(value) ? value.toLocaleString('ko-KR', {maximumFractionDigits: Math.abs(value) >= 100 ? 1 : 3}) : '—');
        row.append(cell(figures?.min), cell(figures?.max), cell(figures?.mean), cell(figures?.rms));
        body.append(row);
      }
      stats.append(thead, body);
    }
  }

  saveCsv(at) {
    const selected = at == null ? this.plots : [this.plots[at]];
    const file = graphCsv(selected.map(entry => entry.data), this.state.axis, this.link.view, this.columns);
    const name = [this.testId, this.state.sheet, at == null ? 'sheet' : 'graph-' + (at + 1)].join('-');
    saveResultFile(this.kit, this.window, name + '.csv', file);
  }

  savePicture(at) {
    const entry = this.plots[at];
    if (!entry) return;
    const anchor = this.kit.el('a');
    const name = entry.mapped ? '지상_항적' : (entry.plot.ys ?? []).join('_') || 'graph';
    anchor.href = entry.graph.picture(); anchor.download = `vdt_${name}.png`;
    anchor.click();
  }

  destroy() {this.clear();}
}
