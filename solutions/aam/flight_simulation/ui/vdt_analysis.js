import {iconLabel} from '../../../../platform/web/shell/icons.js';
import {TRACE_CHARTS, TRACE_GROUPS, TRACE_LAYOUTS, TRACE_CONTEXT, telemetryExport, transitionRegime} from './vdt_telemetry.js';
import {boundedTimeRange, drawTimePlot, plotArea, zoomTimeRange} from './vdt_time_plot.js';

const charts = new Map(TRACE_CHARTS.map(chart => [chart.id, chart]));
const reading = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
const precise = new Intl.NumberFormat('en-US', {maximumSignificantDigits: 3});
// Give the readout table and the plot cursor the same precision near zero.
export function readNumber(value) {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const magnitude = Math.abs(value);
  if (magnitude < 0.00001) return value.toExponential(2);
  return magnitude < 0.01 ? precise.format(value) : reading.format(value);
}
const timeLabel = value => `${value.toFixed(2)} s`;
const POINT = 'signal:';
const REGIMES = {
  hover: ['수직 비행', 'Hover'], cruise: ['순항 비행', 'Cruise'],
  transition_to_cruise: ['순항 전환', 'To cruise'], transition_to_hover: ['수직 비행 전환', 'To hover'],
};
const LIMITS = {
  airspeed: ['대기속도', 'Airspeed'], wing_lift: ['날개 양력', 'Wing lift'], sink_rate: ['하강률', 'Sink rate'],
  acceleration: ['가속도', 'Acceleration'],
};
const STAGES = {
  pitch_lead: ['기수 각도 먼저 조절', 'Pitch first'], tilt_lead: ['로터 먼저 기울이기', 'Tilt rotors first'],
  capture: ['중간 틸트 진입', 'Entering intermediate tilt'], hold: ['중간 틸트 유지', 'Holding intermediate tilt'],
  handover: ['양력 이관', 'Lift handover'],
};
const PALETTE = ['--adt-color-accent', '--adt-color-status-ok', '--adt-color-status-caution', '--adt-color-status-danger'];

export class VdtAnalysis {
  constructor(instruments, history, download) {
    this.instruments = instruments;
    this.history = history;
    this.download = download;
    this.selected = [...TRACE_LAYOUTS[0].charts];
    this.hiddenLines = new Map();
  }

  get win() { return this.instruments.win; }
  get doc() { return this.instruments.doc; }
  text(ko, en) { return this.instruments.label(ko, en); }
  title(entry) { return this.text(entry.ko, entry.en); }
  el(tag, text, cls) { return this.instruments.el(tag, text, cls); }
  button(ko, en, action, icon, label = true) {
    const title = this.text(ko, en);
    const button = this.instruments.button(title, action);
    if (icon) iconLabel(this.doc, button, icon, label ? title : '');
    button.title = title;
    if (!label) button.setAttribute('aria-label', title);
    return button;
  }

  newFlight() {
    this.range = this.hover = this.pin = null;
    this.selected = this.selected.filter(id => this.chart(id));
    if (this.focused && !this.chart(this.focused)) this.focused = null;
    for (const id of this.hiddenLines.keys()) if (!this.chart(id)) this.hiddenLines.delete(id);
    if (this.ui) { this.updateCards(); this.buildChoices(); }
  }

  chart(id) {
    if (charts.has(id)) return charts.get(id);
    if (!id.startsWith(POINT)) return null;
    const signal = this.history.signals.get(id.slice(POINT.length));
    return signal && {...signal, id, lines: [{id: signal.id}]};
  }

  attach(parent) {
    const root = this.el('section', undefined, 'vdt-analysis');
    const ui = this.ui = {root, cards: new Map(), listeners: new AbortController()};
    const toolbar = this.el('div', undefined, 'vdt-analysis-toolbar');
    const layouts = this.el('div', undefined, 'vdt-layouts');
    layouts.setAttribute('role', 'group');
    layouts.setAttribute('aria-label', this.text('그래프 묶음', 'Chart layouts'));
    ui.layouts = TRACE_LAYOUTS.map(layout => {
      const button = this.button(layout.ko, layout.en, () => {
        this.selected = [...layout.charts];
        this.focused = null;
        this.hiddenLines.clear();
        for (const card of ui.cards.values()) card.stamp = null;
        this.updateCards();
      });
      layouts.append(button);
      return [layout, button];
    });
    const tools = this.el('div', undefined, 'vdt-time-tools');
    tools.setAttribute('role', 'group');
    tools.setAttribute('aria-label', this.text('비행 시간축', 'Flight time controls'));
    ui.earlier = this.button('이전 시간으로 이동', 'Pan earlier', () => this.pan(-0.25), 'back', false);
    ui.later = this.button('이후 시간으로 이동', 'Pan later', () => this.pan(0.25), 'forward', false);
    ui.out = this.button('축소', 'Zoom out', () => this.zoom(1.6), 'minus', false);
    ui.in = this.button('확대', 'Zoom in', () => this.zoom(1 / 1.6), 'plus', false);
    ui.fit = this.button('전체 시간', 'Fit time', () => this.setRange(this.history.extent()));
    ui.live = this.button('최신 구간', 'Latest', () => this.setRange(null));
    tools.append(ui.earlier, ui.later, ui.out, ui.in, ui.fit, ui.live);

    const exports = this.el('details', undefined, 'vdt-export');
    const exportTitle = this.el('summary');
    iconLabel(this.doc, exportTitle, 'download', this.text('내려받기', 'Download'));
    const menu = this.el('div', undefined, 'vdt-export-menu');
    const exportChoice = (ko, en, format, range) => this.button(ko, en, () => {
      exports.open = false;
      this.export(format, range);
    });
    ui.exportSelection = exportChoice('선택 그래프와 표시 구간 CSV', 'Selected charts and visible time CSV', 'csv', true);
    ui.exports = [ui.exportSelection, exportChoice('전체 기록 CSV', 'All captured data CSV', 'csv', false),
      exportChoice('전체 기록 JSON', 'All captured data JSON', 'json', false)];
    menu.append(...ui.exports);
    exports.append(exportTitle, menu);
    ui.timeToggle = this.button('시간 조절', 'Time range', () => {
      const open = ui.timeToggle.getAttribute('aria-expanded') !== 'true';
      ui.timeToggle.setAttribute('aria-expanded', String(open));
    });
    ui.timeToggle.className = 'vdt-time-toggle';
    ui.timeToggle.setAttribute('aria-expanded', 'false');
    toolbar.append(layouts, ui.timeToggle, tools, exports);

    const strip = this.el('div', undefined, 'vdt-time-strip');
    ui.windowLabel = this.el('span', undefined, 'vdt-time-window');
    ui.slider = this.el('input');
    ui.slider.type = 'range'; ui.slider.step = 'any';
    ui.slider.setAttribute('aria-label', this.text('표시 구간 이동', 'Move visible time window'));
    ui.slider.oninput = () => {
      const [left, right] = this.visibleRange();
      const start = Number(ui.slider.value);
      this.setRange([start, start + right - left]);
    };
    ui.cursorLabel = this.el('span', undefined, 'vdt-time-cursor');
    ui.cursorReset = this.button('고정한 커서 해제', 'Unpin cursor', () => { this.pin = this.hover = null; this.paintCursor(); }, 'close', false);
    const cursor = this.el('div', undefined, 'vdt-time-readout');
    cursor.append(ui.cursorLabel, ui.cursorReset);
    strip.append(ui.windowLabel, ui.slider, cursor);

    ui.board = this.el('div', undefined, 'vdt-analysis-board');
    ui.grid = this.el('div', undefined, 'vdt-charts');
    ui.empty = this.el('p', this.text('그래프 선택에서 보고 싶은 신호를 고르세요.', 'Choose a chart or an individual signal.'), 'vdt-analysis-empty');
    ui.picker = this.buildPicker();
    ui.board.append(ui.grid, ui.picker);
    ui.caption = this.el('div', undefined, 'vdt-analysis-caption');
    const phases = this.el('div', undefined, 'vdt-band-legend');
    for (const [i, phase] of ['transition_to_cruise', 'transition_to_hover'].entries()) {
      const key = this.el('span', this.text(...REGIMES[phase]));
      key.dataset.direction = i === 0 ? 'forward' : 'reverse';
      phases.append(key);
    }
    ui.recordInfo = this.el('span');
    ui.caption.append(phases, this.el('span', this.text('실선은 실제 값, 점선은 목표값', 'Solid = actual, dashed = target')),
      this.el('span', this.text('드래그 이동 / Shift+드래그 구간 확대', 'Drag to pan / Shift-drag to zoom to a range')), ui.recordInfo);
    ui.strip = strip;
    ui.toolbar = toolbar;
    ui.waiting = this.el('div', undefined, 'vdt-analysis-wait');
    ui.waiting.append(this.el('strong', this.text('첫 비행 데이터를 기다리고 있습니다', 'Waiting for flight data')),
      this.el('span', this.text('조종에서 비행을 시작하면 실시간 그래프가 나타납니다.', 'Start a flight in Controls to see live charts.')),
      this.button('조종 화면으로', 'Back to controls', () => {
        this.instruments.close();
        const studio = this.instruments.studio;
        studio.panels?.set('flight', true);
        studio.panel?.connect?.focus?.({preventScroll:true});
      }));
    root.append(toolbar, ui.caption, strip, ui.waiting, ui.board);
    parent.append(root);
    const signal = ui.listeners.signal;
    this.doc.addEventListener?.('scroll', () => this.queuePaint(), {capture: true, passive: true, signal});
    this.doc.addEventListener?.('visibilitychange', () => this.queuePaint(), {signal});
    this.win.addEventListener?.('resize', () => this.queuePaint(), {signal});
    if (this.win.MutationObserver) {
      ui.theme = new this.win.MutationObserver(() => {
        ui.colors = null;
        for (const card of ui.cards.values()) card.stamp = null;
        this.queuePaint();
      });
      ui.theme.observe(this.doc.documentElement, {attributes:true, attributeFilter:['data-theme']});
    }
    if (this.win.ResizeObserver) {
      ui.resize = new this.win.ResizeObserver(() => this.queuePaint());
      ui.resize.observe(ui.grid);
    }
    this.buildChoices();
    this.updateCards();
  }

  detach() {
    if (!this.ui) return;
    this.ui.listeners.abort();
    this.ui.theme?.disconnect();
    this.ui.resize?.disconnect();
    if (this.ui.raf) this.win.cancelAnimationFrame(this.ui.raf);
    this.ui = null;
    this.hover = null;
  }

  buildPicker() {
    const ui = this.ui;
    const picker = this.el('details', undefined, 'vdt-picker');
    picker.open = !this.instruments.side && this.win.innerWidth >= 1120;
    const summary = this.el('summary');
    ui.count = this.el('span', undefined, 'vdt-picker-count');
    summary.append(this.el('strong', this.text('그래프 선택', 'Choose charts')), ui.count);
    picker.append(summary);
    const body = this.el('div', undefined, 'vdt-picker-body');
    ui.search = this.el('input'); ui.search.type = 'search';
    ui.search.placeholder = this.text('이름이나 신호 경로 검색', 'Search by name or signal path');
    ui.search.setAttribute('aria-label', ui.search.placeholder);
    ui.search.oninput = () => this.buildChoices();
    const modes = this.el('div', undefined, 'vdt-picker-modes');
    ui.modes = [this.button('묶음 그래프', 'Grouped charts', () => { this.showSignals = false; this.buildChoices(); }),
      this.button('개별 신호', 'Individual signals', () => { this.showSignals = true; this.buildChoices(); })];
    modes.append(...ui.modes);
    ui.choices = this.el('div', undefined, 'vdt-choices');
    const raw = this.button('원시 신호 탐색', 'Browse raw signals', () => this.instruments.open('raw'));
    raw.className = 'vdt-raw-link';
    body.append(ui.search, modes, ui.choices, raw);
    picker.append(body);
    picker.ontoggle = () => this.queuePaint();
    return picker;
  }

  buildChoices() {
    const {choices, modes, search} = this.ui;
    const query = search.value.toLowerCase().trim();
    modes.forEach((button, i) => button.setAttribute('aria-pressed', String(Boolean(i) === Boolean(this.showSignals))));
    const entries = this.showSignals ? [...this.history.signals.values()] : TRACE_CHARTS;
    const matches = entries.filter(entry => [entry.ko, entry.en, entry.id, ...(entry.lines ?? []).map(line => line.id)]
      .some(value => value.toLowerCase().includes(query)));
    this.ui.checks = new Map();
    const sections = [];
    for (const group of TRACE_GROUPS) {
      const options = matches.filter(entry => entry.group === group.id);
      if (!options.length) continue;
      const set = this.el('fieldset');
      set.append(this.el('legend', this.title(group)));
      for (const entry of options) {
        const id = this.showSignals ? POINT + entry.id : entry.id;
        const check = this.el('input'); check.type = 'checkbox';
        check.checked = this.selected.includes(id);
        check.onchange = () => this.select(id, check.checked);
        const title = this.title(entry);
        const label = this.el('label');
        label.title = this.showSignals ? entry.id : title;
        label.append(check, this.el('span', title));
        if (entry.unit) label.append(this.el('small', entry.unit));
        set.append(label);
        this.ui.checks.set(id, check);
      }
      sections.push(set);
    }
    choices.replaceChildren(...(sections.length ? sections : [this.el('p', this.text('일치하는 신호가 없습니다.', 'No matching signals.'))]));
  }

  showRaw(id) {
    this.showSignals = true;
    this.select(POINT + id, true);
    this.instruments.open('analysis');
  }

  select(id, selected) {
    if (selected) {
      if (!this.selected.includes(id) && this.chart(id)) this.selected.push(id);
      if (this.focused !== id) this.focused = null;
    } else {
      this.selected = this.selected.filter(value => value !== id);
      if (this.focused === id) this.focused = null;
    }
    if (this.ui) this.updateCards();
  }

  move(id, delta) {
    const from = this.selected.indexOf(id);
    const to = from + delta;
    if (to < 0 || to >= this.selected.length) return;
    [this.selected[from], this.selected[to]] = [this.selected[to], this.selected[from]];
    this.updateCards();
  }

  updateCards() {
    const ui = this.ui;
    const previousFocus = this.doc.activeElement;
    for (const id of ui.cards.keys()) if (!this.selected.includes(id)) ui.cards.delete(id);
    this.selected.forEach((id, index) => {
      if (!ui.cards.has(id)) ui.cards.set(id, this.buildCard(this.chart(id)));
      const card = ui.cards.get(id);
      card.root.hidden = Boolean(this.focused && this.focused !== id);
      card.focus.setAttribute('aria-pressed', String(this.focused === id));
      card.up.disabled = Boolean(this.focused || !index);
      card.down.disabled = Boolean(this.focused || index === this.selected.length - 1);
    });
    const count = this.focused ? 1 : this.selected.length;
    ui.grid.dataset.count = String(count);
    ui.grid.replaceChildren(...(this.selected.length ? this.selected.map(id => ui.cards.get(id).root) : [ui.empty]));
    if (previousFocus?.isConnected && ui.grid.contains?.(previousFocus)) previousFocus.focus({preventScroll: true});
    for (const [id, check] of ui.checks ?? []) check.checked = this.selected.includes(id);
    ui.count.textContent = this.text(`${this.selected.length}개`, `${this.selected.length} selected`);
    for (const [layout, button] of ui.layouts) {
      button.setAttribute('aria-pressed', String(layout.charts.length === this.selected.length &&
        layout.charts.every((id, index) => this.selected[index] === id)));
    }
    this.paint();
  }

  buildCard(chart) {
    const {id, lines} = chart;
    const unit = this.history.signals.get(lines[0].id).unit;
    const root = this.el('article', undefined, 'vdt-trace-card');
    root.dataset.chart = id;
    const header = this.el('header', undefined, 'vdt-chart-head');
    const title = this.el('h2', this.title(chart));
    if (unit) title.append(this.el('small', unit));
    const actions = this.el('div', undefined, 'vdt-chart-actions');
    const focus = this.button('그래프 확대 보기', 'Focus chart', () => {
      this.focused = this.focused === id ? null : id;
      this.updateCards();
    }, 'expand', false);
    const up = this.button('그래프를 앞으로 이동', 'Move chart earlier', () => this.move(id, -1), 'up', false);
    const down = this.button('그래프를 뒤로 이동', 'Move chart later', () => this.move(id, 1), 'down', false);
    const remove = this.button('그래프 제거', 'Remove chart', () => this.select(id, false), 'close', false);
    actions.append(focus, up, down, remove);
    header.append(title, actions);
    const wrap = this.el('div', undefined, 'vdt-chart-plot');
    const canvas = this.el('canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', this.title(chart) + this.text(' 시간 그래프', ' time chart'));
    canvas.title = this.text('드래그로 이동, Shift+드래그 또는 Ctrl+휠로 확대, 클릭으로 커서 고정',
      'Drag to pan, Shift-drag or Ctrl+wheel to zoom, click to pin a sample');
    canvas.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight + - Home Escape');
    const cursor = this.el('span', undefined, 'vdt-plot-cursor');
    const brush = this.el('span', undefined, 'vdt-plot-brush');
    cursor.hidden = brush.hidden = true;
    for (const overlay of [cursor, brush]) overlay.setAttribute('aria-hidden', 'true');
    wrap.append(canvas, cursor, brush);
    const legend = this.el('div', undefined, 'vdt-trace-legend');
    const readings = lines.map(({id: signal, reference}, index) => {
      const spec = this.history.signals.get(signal);
      const label = this.title(spec);
      const button = this.instruments.button('', () => {
        if (!this.hiddenLines.has(id)) this.hiddenLines.set(id, new Set());
        const keys = this.hiddenLines.get(id);
        if (keys.has(signal)) keys.delete(signal); else keys.add(signal);
        card.stamp = null;
        this.paint();
      });
      button.setAttribute('aria-label', label);
      button.title = reference ? `${label} / ${this.title(this.history.signals.get(reference))}` : label;
      button.style.setProperty('--vdt-trace-color', `var(${PALETTE[index]})`);
      const value = this.el('span', '—', 'vdt-legend-value');
      const target = reference && this.el('span', '—', 'vdt-legend-target');
      button.append(this.el('i'), this.el('span', label, 'vdt-legend-name'), value);
      if (target) button.append(target);
      legend.append(button);
      return {button, signal, reference, value, target};
    });
    const card = {root, canvas, cursor, brush, focus, up, down, readings, chart};
    root.append(header, wrap, legend);
    this.bindPlot(card);
    return card;
  }

  visibleRange() {
    const [first, last] = this.history.extent();
    return this.range ? boundedTimeRange(this.range, [first, last]) : [Math.max(first, last - 45), last];
  }

  setRange(range) {
    this.range = range && boundedTimeRange(range, this.history.extent());
    this.hover = null;
    if (!range) this.pin = null;
    this.paint();
  }

  pan(fraction) {
    const [start, end] = this.visibleRange();
    const offset = (end - start) * fraction;
    this.setRange([start + offset, end + offset]);
  }

  zoom(factor, anchor) {
    const range = this.visibleRange();
    this.setRange(zoomTimeRange(range, this.history.extent(), factor, anchor ?? (range[0] + range[1]) / 2));
  }

  bindPlot(card) {
    const {canvas, brush} = card;
    const position = (event, range = this.visibleRange()) => {
      const bounds = canvas.getBoundingClientRect();
      const area = plotArea(bounds.width, bounds.height);
      const width = area.right - area.left;
      const x = Math.max(area.left, Math.min(event.clientX - bounds.left, area.right));
      return {x, width, time: range[0] + (x - area.left) / width * (range[1] - range[0])};
    };
    let drag = null;
    canvas.onpointerdown = event => {
      if (!this.history.length || event.button !== 0 || !event.isPrimary) return;
      const range = this.visibleRange();
      drag = {range, x: event.clientX, start: position(event, range), brush: event.shiftKey, moved: false};
      canvas.setPointerCapture(event.pointerId);
    };
    canvas.onpointermove = event => {
      if (!this.history.length || !event.isPrimary) return;
      if (drag) {
        const offset = drag.x - event.clientX;
        if (Math.abs(offset) > 4) drag.moved = true;
        if (!drag.moved) return;
        if (drag.brush) {
          const end = position(event, drag.range).x;
          brush.style.left = `${Math.min(end, drag.start.x)}px`;
          brush.style.width = `${Math.abs(end - drag.start.x)}px`;
          brush.hidden = false;
        } else {
          const [start, end] = drag.range;
          const time = offset / drag.start.width * (end - start);
          this.range = boundedTimeRange([start + time, end + time], this.history.extent());
          this.hover = null;
          this.queuePaint();
        }
      } else {
        this.hover = position(event).time;
        this.queuePaint(true);
      }
    };
    canvas.onpointerup = event => {
      if (!drag || !event.isPrimary) return;
      if (drag.moved && drag.brush) {
        const end = position(event, drag.range).time;
        if (Math.abs(end - drag.start.time) > 0.05) this.setRange([Math.min(drag.start.time, end), Math.max(drag.start.time, end)]);
      } else if (!drag.moved) {
        const time = position(event).time;
        this.pin = this.pin != null && this.history.nearest(this.pin) === this.history.nearest(time) ? null : time;
      }
      drag = null;
      brush.hidden = true;
      this.hover = null;
      this.paint();
    };
    canvas.onlostpointercapture = () => { drag = null; brush.hidden = true; };
    canvas.onpointerleave = () => { this.hover = null; this.queuePaint(true); };
    canvas.addEventListener?.('wheel', event => {
      if (!event.ctrlKey || !this.history.length) return;
      event.preventDefault();
      this.zoom(event.deltaY < 0 ? 1 / 1.24 : 1.24, position(event).time);
    }, {passive: false});
    canvas.onkeydown = event => {
      if (!this.history.length) return;
      if (event.key === 'ArrowLeft') this.pan(-0.2);
      else if (event.key === 'ArrowRight') this.pan(0.2);
      else if (event.key === '+' || event.key === '=') this.zoom(1 / 1.6);
      else if (event.key === '-') this.zoom(1.6);
      else if (event.key === 'Home') this.setRange(this.history.extent());
      else if (event.key === 'Escape' && this.pin != null) { this.pin = this.hover = null; this.paintCursor(); }
      else return;
      event.preventDefault();
    };
  }

  queuePaint(cursorOnly = false) {
    const ui = this.ui;
    if (!ui || this.doc.hidden) return;
    if (!this.win.requestAnimationFrame) { if (cursorOnly) this.paintCursor(); else this.paint(); return; }
    if (!cursorOnly) ui.dirty = true;
    if (ui.raf) return;
    ui.raf = this.win.requestAnimationFrame(() => {
      ui.raf = null;
      if (ui.dirty) {ui.dirty = false; this.paint();}
      else this.paintCursor();
    });
  }

  paint() {
    if (!this.ui || this.doc.hidden) return;
    const ui = this.ui, history = this.history;
    ui.waiting.hidden = Boolean(history.length);
    ui.toolbar.hidden = ui.strip.hidden = ui.caption.hidden = ui.board.hidden = !history.length;
    if (!history.length) return;
    const range = this.visibleRange();
    const [first, last] = history.extent();
    const [left, right] = range;
    const total = last - first, duration = right - left;
    const label = `${left.toFixed(2)} – ${timeLabel(right)}`;
    if (ui.windowLabel.textContent !== label) {
      ui.windowLabel.textContent = label;
      ui.slider.setAttribute('aria-valuetext', label);
    }
    const disable = (button, value) => {if (button.disabled !== value) button.disabled = value;};
    disable(ui.slider, total - duration < 1e-6);
    if (ui.slider.min !== String(first)) ui.slider.min = first;
    const limit = Math.max(last - duration, first);
    if (ui.slider.max !== String(limit)) ui.slider.max = limit;
    if (ui.slider.value !== String(left)) ui.slider.value = left;
    disable(ui.earlier, left <= first + 1e-6);
    disable(ui.later, right >= last - 1e-6);
    disable(ui.out, duration >= total - 1e-6);
    disable(ui.in, duration <= 1.001);
    disable(ui.fit, !history.length);
    disable(ui.live, !history.length);
    if (ui.live.getAttribute('aria-pressed') !== String(!this.range)) ui.live.setAttribute('aria-pressed', String(!this.range));
    const empty = !history.length || !this.selected.some(id => this.chart(id).lines.some(line => !this.hiddenLines.get(id)?.has(line.id))) ||
      history.lowerBound(left) === history.lowerBound(right, false);
    for (const button of ui.exports) disable(button, button === ui.exportSelection ? empty : !history.length);
    const samples = history.length.toLocaleString();
    const recordInfo = history.first > 0 ? this.text(`최근 데이터 ${samples}개`, `Last ${samples} samples`) :
      this.text(`데이터 ${samples}개`, `${samples} samples`);
    if (ui.recordInfo.textContent !== recordInfo) ui.recordInfo.textContent = recordInfo;
    this.paintPlots(range);
    this.paintCursor(range);
  }

  paintPlots(range) {
    const ui = this.ui, history = this.history;
    const lastIndex = history.lowerBound(range[1], false);
    const dataStamp = [range[0], range[1], history.first, lastIndex, lastIndex === history.end ? history.revision : 'history'];
    const bandsStamp = dataStamp.join('/');
    const dpr = this.win.devicePixelRatio || 1;
    // Avoid repainting fully scrolled-off charts or recalculating the same frozen view on new data.
    // Read the viewport once per card before drawing. Pointer moves can reuse these measurements.
    for (const card of ui.cards.values()) {
      const bounds = !card.root.hidden && card.canvas.getBoundingClientRect?.();
      card.bounds = bounds && bounds.width >= 80 && bounds.height >= 80 && bounds.bottom >= -180 && bounds.top <= this.win.innerHeight + 180
        ? bounds : null;
    }
    for (const card of ui.cards.values()) {
      const bounds = card.bounds;
      if (!bounds) continue;
      const stamp = `${bandsStamp}/${bounds.width}/${bounds.height}/${dpr}`;
      if (card.stamp === stamp) continue;
      if (ui.bandsStamp !== bandsStamp) {
        ui.bands = history.transitions(...range);
        ui.bandsStamp = bandsStamp;
      }
      if (!ui.colors) {
        const style = this.win.getComputedStyle(ui.root);
        const color = name => style.getPropertyValue(name).trim();
        if (!color('--adt-color-accent')) continue;
        ui.colors = {palette: PALETTE.map(color), forward: color('--adt-color-accent'), reverse: color('--adt-color-status-ok'),
          text: color('--adt-color-text-2'), grid: color('--adt-color-border'), axis: color('--adt-color-border-strong')};
      }
      card.stamp = stamp;
      const lines = card.chart.lines.flatMap(({id, reference}, index) => {
        if (this.hiddenLines.get(card.chart.id)?.has(id)) return [];
        const color = ui.colors.palette[index];
        return [{signal: history.signals.get(id), color}, ...(reference ? [{signal: history.signals.get(reference), color, reference: true}] : [])];
      });
      const unit = history.signals.get(card.chart.lines[0].id).unit;
      drawTimePlot(card.canvas, bounds.width, bounds.height, dpr, history, range, lines, ui.bands, ui.colors,
        lines.length ? this.text('이 구간 수신값 없음', 'No values received in this range') : this.text('모든 곡선 숨김', 'All traces hidden'),
        {x: this.text('비행 시간 [s]', 'Flight time [s]'), y: this.title(card.chart) + (unit ? ` [${unit}]` : '')});
    }
  }

  paintCursor(range = this.visibleRange()) {
    if (!this.ui || this.doc.hidden) return;
    const ui = this.ui, history = this.history;
    const cursorTime = this.hover ?? this.pin;
    const index = cursorTime != null ? history.nearest(cursorTime) : history.lowerBound(range[1], false) - 1;
    const time = history.timeAt(index);
    const inRange = time >= range[0] && time <= range[1];
    const context = inRange ? history.contextAt(index) : null;
    const regime = context && REGIMES[transitionRegime(context)];
    const limit = context && LIMITS[context[TRACE_CONTEXT['vdt.control.tilt_limit']]];
    const stage = context && STAGES[context[TRACE_CONTEXT['vdt.control.transition.stage']]];
    const direction = context?.[TRACE_CONTEXT['vdt.control.transition.direction']];
    const active = context?.[TRACE_CONTEXT['vdt.control.transition.active']];
    const mode = history.meta.transition_modes?.[direction]?.find(item => item.id === active);
    const status = context && [timeLabel(time), regime && this.text(...regime), mode && this.text(mode.name, mode.name_en),
      stage && this.text(...stage),
      limit && this.text(`틸트 제한 ${limit[0]}`, `Tilt limited by ${limit[1].toLowerCase()}`)].filter(Boolean).join(' / ');
    const label = status ? `${this.pin != null && this.hover == null ? this.text('고정 ', 'Pinned ') : ''}${status}` : '—';
    if (ui.cursorLabel.textContent !== label) ui.cursorLabel.textContent = label;
    if (ui.cursorReset.hidden !== (this.pin == null)) ui.cursorReset.hidden = this.pin == null;
    const showCursor = cursorTime != null && inRange;
    // Chart readouts reference the same published frame, rather than separately interpolated values.
    for (const card of ui.cards.values()) {
      if (!card.bounds) continue;
      if (card.cursor.hidden !== !showCursor) card.cursor.hidden = !showCursor;
      if (showCursor) {
        const plot = plotArea(card.bounds.width, card.bounds.height);
        const position = `${plot.left + (time - range[0]) / (range[1] - range[0]) * (plot.right - plot.left)}px`;
        if (card.cursor.style.left !== position) card.cursor.style.left = position;
      }
      for (const line of card.readings) {
        const shown = String(!this.hiddenLines.get(card.chart.id)?.has(line.signal));
        if (line.button.getAttribute('aria-pressed') !== shown) line.button.setAttribute('aria-pressed', shown);
        const actual = readNumber(inRange ? history.valueAt(index, line.signal) : null);
        if (line.value.textContent !== actual) line.value.textContent = actual;
        if (line.target) {
          const target = readNumber(inRange ? history.valueAt(index, line.reference) : null);
          if (line.target.textContent !== target) line.target.textContent = target;
        }
      }
    }
  }

  export(format, selection) {
    if (!this.history.length || (selection && !this.selected.length)) return;
    const options = {format};
    if (selection) {
      options.range = this.visibleRange();
      options.ids = this.selected.flatMap(id => this.chart(id).lines.filter(line => !this.hiddenLines.get(id)?.has(line.id))
        .flatMap(({id: signal, reference}) => reference ? [signal, reference] : [signal]));
    }
    const {model = 'vdt', run_id: run} = this.history.meta;
    const name = [model, run, selection ? 'visible' : 'flight-data'].filter(Boolean).join('-');
    this.download(`${name}.${format}`, telemetryExport(this.history, options), format === 'json' ? 'application/json' : 'text/csv;charset=utf-8');
  }
}
