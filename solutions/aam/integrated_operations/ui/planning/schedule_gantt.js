// User/Application: a generated day as a Gantt chart.
//
// One row is one aircraft and one bar is one flight, from the moment it leaves
// its stand to the moment it is on the next one, so the gaps along a row are
// that aircraft's time on the ground. Rows are grouped by the vertiport an
// aircraft starts its day at, which is how a fleet is read: deck by deck.
//
// The chart is one canvas the size of what can be seen, inside a scroller the
// size of the whole day. Scrolling, the wheel, a touchpad and the keyboard are
// therefore the browser's own; the canvas only redraws what the scroller shows.
// A day of two thousand flights is two thousand rectangles, which a canvas
// draws in a frame and two thousand positioned elements do not.
//
// It decides nothing about the schedule. The rows and bars are worked out by
// `ganttModel` from the flights the review was given, and that is a plain
// function so it can be checked without a screen.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {interiorText} from '../../../../../platform/web/shell/interior_language.js';

export const ROW_HEIGHT = 31, GROUP_HEIGHT = 36, AXIS_HEIGHT = 34, GUTTER_WIDTH = 154;
export const MIN_HOUR_PX = 24, MAX_HOUR_PX = 720;
// A flight with no arrival yet still has to be seen: it is drawn this long,
// dashed, so it reads as open-ended rather than as a short flight.
export const UNRESOLVED_SPAN_S = 900;
const HOUR = 3600, BAR_INSET = 5, PAD_RIGHT = 20, PAD_BOTTOM = 10;
const finite = Number.isFinite;
const seconds = value => (value === null || value === undefined || value === '' ? NaN : Number(value));

export function flightSpan(flight) {
  const start = seconds(flight?.off_block_s);
  if (!finite(start)) return null;
  const end = [flight.in_block_s, flight.touchdown_s].map(seconds).find(value => finite(value) && value > start);
  return {start, end: end ?? start + UNRESOLVED_SPAN_S, resolved: end !== undefined};
}

// What a flight is to the vertiport being looked at: a departure from it, an
// arrival at it, or nothing. With no vertiport chosen every flight counts.
export function flightRole(flight, port = '', direction = '') {
  if (!port) return 'any';
  if (direction !== 'arrival' && flight.origin_vertiport_id === port) return 'departure';
  if (direction !== 'departure' && flight.destination_vertiport_id === port) return 'arrival';
  return '';
}

export function ganttModel(flights, {portName = id => id, port = '', direction = '', matches = null} = {}) {
  const fleet = new Map();
  let start = Infinity, end = -Infinity;
  for (const flight of flights ?? []) {
    const span = flightSpan(flight);
    if (!span) continue;
    start = Math.min(start, span.start); end = Math.max(end, span.end);
    const id = flight.aircraft_id || '기체 미정';
    if (!fleet.has(id)) fleet.set(id, []);
    fleet.get(id).push({flight, ...span, role: matches && !matches.has(flight) ? '' : flightRole(flight, port, direction)});
  }
  if (!fleet.size) return {start: 0, end: 0, rows: [], height: 0, aircraft: 0, flights: 0};
  // The axis covers every flight of the day whatever is being looked at, so
  // choosing a vertiport does not move the hours under the reader.
  start = Math.floor(start / HOUR) * HOUR; end = Math.ceil(end / HOUR) * HOUR;
  const decks = new Map();
  let aircraft = 0, shown = 0;
  for (const [id, bars] of fleet) {
    bars.sort((a, b) => a.start - b.start);
    if (!bars.some(bar => bar.role)) continue;
    const home = bars[0].flight.origin_vertiport_id ?? '';
    if (!decks.has(home)) decks.set(home, []);
    decks.get(home).push({kind: 'aircraft', id, seats: bars[0].flight.seat_capacity, bars});
    aircraft++; shown += bars.filter(bar=>bar.role).length;
  }
  const rows = [];
  let top = 0;
  const ordered = [...decks].sort((a, b) => String(portName(a[0])).localeCompare(String(portName(b[0])), 'ko'));
  for (const [home, members] of ordered) {
    members.sort((a, b) => String(a.id).localeCompare(String(b.id), 'en', {numeric: true}));
    rows.push({kind: 'group', port: home, label: portName(home) || home || '출발지 미정', aircraft: members.length,
      flights: members.reduce((sum, row) => sum + row.bars.filter(bar=>bar.role).length, 0), top, height: GROUP_HEIGHT});
    top += GROUP_HEIGHT;
    for (const row of members) {rows.push(Object.assign(row, {top, height: ROW_HEIGHT})); top += ROW_HEIGHT;}
  }
  return {start, end, rows, height: top, aircraft, flights: shown};
}

// The row under a height, by halving: rows are in order and know their own top.
export function rowAt(rows, y) {
  let low = 0, high = rows.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1, row = rows[middle];
    if (y < row.top) high = middle - 1;
    else if (y >= row.top + row.height) low = middle + 1;
    else return row;
  }
  return null;
}
// The bar of a row at a time. Bars on one row never overlap (one aircraft flies
// one flight at a time), so the last one that has started is the only candidate.
export function barAt(row, time) {
  if (row?.kind !== 'aircraft') return null;
  let low = 0, high = row.bars.length - 1, found = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (row.bars[middle].start <= time) {found = row.bars[middle]; low = middle + 1;}
    else high = middle - 1;
  }
  return found && time <= found.end ? found : null;
}

export const clockText = value => {
  if (!finite(value)) return '미정';
  const hour = Math.floor(value / HOUR), minute = Math.floor(value / 60) % 60;
  return `${hour >= 24 ? `+${Math.floor(hour / 24)}일 ` : ''}${String(hour % 24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};
// The finest tick an hour's width has room for, in seconds.
export function tickStep(hourPx) {
  if (hourPx >= 480) return 300;
  if (hourPx >= 240) return 600;
  if (hourPx >= 120) return 1800;
  return hourPx < 40 ? 2 * HOUR : HOUR;
}

const TOKENS = {
  ground: ['--adt-color-surface-overlay-solid', '#f6f9fb'], band: ['--adt-color-surface-raised', 'rgba(20,33,43,.05)'],
  line: ['--adt-color-border', 'rgba(20,33,43,.12)'], strong: ['--adt-color-border-strong', 'rgba(20,33,43,.26)'],
  text: ['--adt-color-text-1', '#14212b'], soft: ['--adt-color-text-2', '#3f505d'], faint: ['--adt-color-text-3', '#55666f'],
  accent: ['--adt-color-accent', '#0b6fb8'], onAccent: ['--adt-color-on-accent', '#ffffff'],
  arrival: ['--adt-color-status-ok', '#1e7b4f'], open: ['--adt-color-status-caution', '#8a5a00'],
  font: ['--adt-font', 'sans-serif'],
};

export class ScheduleGantt {
  constructor({document = globalThis.document, portName = id => id, modelLabel = () => '', onSelect = () => {}} = {}) {
    Object.assign(this, {document, portName, modelLabel, onSelect});
    this.model = ganttModel([]); this.hourPx = 0; this.fitted = true;
    this.hover = null; this.selected = null; this.frame = 0; this.colours = null; this.widths = new Map();
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}

  build() {
    this.canvas = this.el('canvas', {class: 'sg-canvas', 'aria-hidden': 'true'});
    this.size = this.el('div', {class: 'sg-size'}, this.canvas);
    this.scroller = this.el('div', {class: 'sg-scroll', tabindex: '0', role: 'img', 'aria-label': '기체별 운항 간트 차트',
      onscroll: () => {this.hideTip(); this.request();}, onmousemove: event => this.point(event), onmouseleave: () => this.point(null),
      onclick: event => this.pick(event), onkeydown: event => this.key(event)}, this.size);
    this.scroller.addEventListener?.('wheel', event => this.wheel(event), {passive: false});
    this.tip = this.el('div', {class: 'sg-tip', role: 'tooltip', hidden: ''});
    this.tip.hidden = true;
    this.root = this.el('div', {class: 'sg'}, this.scroller, this.tip);
    const view = this.document.defaultView ?? globalThis;
    if (view.ResizeObserver) {this.resizes = new view.ResizeObserver(() => this.layout()); this.resizes.observe(this.scroller);}
    // The chart is painted, not styled: a theme change has to be heard, or the
    // bars keep the colours of the theme they were first drawn in.
    if (view.MutationObserver && this.document.documentElement) {
      this.themes = new view.MutationObserver(() => {this.colours = null; this.request();});
      this.themes.observe(this.document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'lang']});
    }
    return this.root;
  }
  destroy() {
    this.resizes?.disconnect(); this.themes?.disconnect();
    const view = this.document.defaultView ?? globalThis;
    if (this.frame) view.cancelAnimationFrame?.(this.frame);
    this.frame = 0; this.root?.remove(); this.root = this.canvas = this.scroller = this.tip = null;
  }

  // ---- what is shown -------------------------------------------------------
  setData(flights, filter = {}) {
    const keep = this.selected?.flight?.flight_plan_id;
    this.model = ganttModel(flights, {portName: this.portName, ...filter});
    this.highlight=filter.hour!==''&&filter.hour!=null?Number(filter.hour):null;
    this.hover = null; this.selected = null; this.hideTip();
    if (keep) for (const row of this.model.rows) {
      const found = row.bars?.find(bar => bar.flight.flight_plan_id === keep);
      if (found?.role) {this.selected = found; break;}
    }
    this.scroller?.setAttribute('aria-label',
      `기체별 운항 간트 차트, 기체 ${this.model.aircraft}대, 비행 ${this.model.flights}편`);
    this.layout();
  }
  get hours() {return Math.max(1, (this.model.end - this.model.start) / HOUR);}
  viewport() {return {width: this.scroller?.clientWidth ?? 0, height: this.scroller?.clientHeight ?? 0};}
  fitHourPx() {return Math.max(MIN_HOUR_PX, (this.viewport().width - GUTTER_WIDTH - PAD_RIGHT) / this.hours);}
  layout() {
    if (!this.scroller) return;
    if (this.fitted || !this.hourPx) this.hourPx = this.fitHourPx();
    const style = this.size.style;
    if (style) {
      style.width = `${Math.ceil(GUTTER_WIDTH + this.hours * this.hourPx + PAD_RIGHT)}px`;
      style.height = `${Math.ceil(AXIS_HEIGHT + this.model.height + PAD_BOTTOM)}px`;
    }
    this.request();
  }
  fit() {this.fitted = true; this.layout();}
  // Zooming keeps the moment under `anchorX` (the pointer, or the middle of
  // the plot) where it is, so the reader does not lose the flight being read.
  zoom(factor, anchorX) {
    if (!this.scroller) return;
    const {width} = this.viewport();
    const anchor = finite(anchorX) ? Math.max(GUTTER_WIDTH, anchorX) : GUTTER_WIDTH + (width - GUTTER_WIDTH) / 2;
    const time = this.timeAt(anchor);
    // Never further out than the whole day across the window: past that there is only empty chart.
    const fit = this.fitHourPx();
    const next = Math.min(MAX_HOUR_PX, Math.max(fit, this.hourPx * factor));
    if (next === this.hourPx) return;
    this.hourPx = next; this.fitted = next === fit;
    this.layout();
    this.scroller.scrollLeft = Math.max(0, (time - this.model.start) / HOUR * this.hourPx - (anchor - GUTTER_WIDTH));
    this.request();
  }
  // Bring an hour of the day to the left of the plot, close enough to read its flights.
  showHour(hour) {
    if (!this.scroller || !finite(hour)) return;
    const room = this.viewport().width - GUTTER_WIDTH;
    this.hourPx = Math.min(MAX_HOUR_PX, Math.max(this.hourPx, room / 3)); this.fitted = false;
    this.layout();
    this.scroller.scrollLeft = Math.max(0, (hour * HOUR - this.model.start) / HOUR * this.hourPx - this.hourPx / 4);
    this.request();
  }
  timeAt(x) {return this.model.start + (x - GUTTER_WIDTH + (this.scroller?.scrollLeft ?? 0)) / this.hourPx * HOUR;}
  xOf(time) {return GUTTER_WIDTH + (time - this.model.start) / HOUR * this.hourPx - (this.scroller?.scrollLeft ?? 0);}
  barUnder(event) {
    const box = this.scroller.getBoundingClientRect?.() ?? {left: 0, top: 0};
    const x = event.clientX - box.left, y = event.clientY - box.top;
    if (x < GUTTER_WIDTH || y < AXIS_HEIGHT) return {x, y, bar: null};
    const row = rowAt(this.model.rows, y - AXIS_HEIGHT + this.scroller.scrollTop);
    const bar = row && Math.abs(y - AXIS_HEIGHT + this.scroller.scrollTop - row.top - row.height / 2) <= row.height / 2 - 1
      ? barAt(row, this.timeAt(x)) : null;
    return {x, y, bar:bar?.role ? bar : null};
  }

  // ---- the pointer ---------------------------------------------------------
  // What the tip described may no longer be under the pointer once the chart has moved.
  hideTip() {if (this.tip) this.tip.hidden = true; if (this.hover) {this.hover = null; this.request();}}
  point(event) {
    if (!this.scroller) return;
    const hit = event ? this.barUnder(event) : {bar: null};
    if (hit.bar !== this.hover) {this.hover = hit.bar; this.request();}
    if (this.scroller.style) this.scroller.style.cursor = hit.bar ? 'pointer' : '';
    if (!hit.bar) {this.tip.hidden = true; return;}
    const f = hit.bar.flight;
    const model = this.modelLabel(f);
    this.tip.replaceChildren(
      this.el('strong', {text: `${f.flight_plan_id}, ${f.aircraft_id}`}),
      ...(model ? [this.el('span', {text: model})] : []),
      this.el('span', {text: `${this.portName(f.origin_vertiport_id)} → ${this.portName(f.destination_vertiport_id)}`}),
      this.el('span', {text: `${clockText(hit.bar.start)} – ${hit.bar.resolved ? clockText(hit.bar.end) : '도착 미정'}, ${f.passenger_count ?? 0}명 / ${f.seat_capacity ?? 0}석`}));
    this.tip.hidden = false;
    const {width, height} = this.viewport(), tipWidth = this.tip.offsetWidth || 220, tipHeight = this.tip.offsetHeight || 64;
    if (this.tip.style) {
      this.tip.style.left = `${Math.max(4, Math.min(width - tipWidth - 4, hit.x + 14))}px`;
      this.tip.style.top = `${hit.y + 18 + tipHeight > height ? Math.max(4, hit.y - tipHeight - 10) : hit.y + 18}px`;
    }
  }
  pick(event) {
    const {bar} = this.barUnder(event);
    this.select(bar && bar === this.selected ? null : bar);
  }
  select(bar) {
    this.selected = bar ?? null;
    this.request();
    this.onSelect(this.selected?.flight ?? null);
  }
  // Keep the same flight in view when coming back from the list or moving
  // the keyboard selection. Only matched bars are interactive.
  reveal(flight) {
    const row=this.model.rows.find(item=>item.id===flight?.aircraft_id && item.bars?.some(b=>b.flight===flight&&b.role));
    const bar=row?.bars.find(b=>b.flight===flight);
    if(!bar)return false;
    this.select(bar);
    const {width,height}=this.viewport();
    if(row.top<this.scroller.scrollTop||row.top+row.height>this.scroller.scrollTop+height-AXIS_HEIGHT)
      this.scroller.scrollTop=Math.max(0,row.top-(height-AXIS_HEIGHT-row.height)/2);
    if(this.xOf(bar.start)<GUTTER_WIDTH||this.xOf(bar.end)>width)
      this.scroller.scrollLeft=Math.max(0,((bar.start+bar.end)/2-this.model.start)/HOUR*this.hourPx-(width-GUTTER_WIDTH)/2);
    this.hideTip();
    return true;
  }
  wheel(event) {
    if (!event.ctrlKey && !event.metaKey) return;      // an ordinary wheel scrolls, as everywhere else
    event.preventDefault();
    const box = this.scroller.getBoundingClientRect?.() ?? {left: 0};
    this.zoom(event.deltaY < 0 ? 1.25 : .8, event.clientX - box.left);
  }
  key(event) {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const bars=this.model.rows.flatMap(row=>row.bars?.filter(b=>b.role)??[]);
      if(!bars.length)return;
      event.preventDefault();event.stopPropagation();
      const step=event.key==='ArrowRight'?1:-1;
      const index=bars.indexOf(this.selected);
      const next=index<0?(step>0?0:bars.length-1):Math.max(0,Math.min(bars.length-1,index+step));
      this.reveal(bars[next].flight);
    }
    else if (event.key === '+' || event.key === '=') {event.preventDefault(); this.zoom(1.5);}
    else if (event.key === '-') {event.preventDefault(); this.zoom(1 / 1.5);}
    else if (event.key === '0') {event.preventDefault(); this.fit();}
    else if (event.key === 'Escape' && this.selected) {event.stopPropagation(); this.select(null);}
  }

  // ---- drawing -------------------------------------------------------------
  request() {
    if (this.frame || !this.canvas) return;
    const view = this.document.defaultView ?? globalThis;
    if (!view.requestAnimationFrame) {this.draw(); return;}
    this.frame = view.requestAnimationFrame(() => {this.frame = 0; this.draw();});
  }
  palette() {
    if (this.colours) return this.colours;
    const view = this.document.defaultView ?? globalThis;
    const style = view.getComputedStyle?.(this.root ?? this.document.documentElement);
    const colours = {};
    for (const [name, [token, fallback]] of Object.entries(TOKENS))
      colours[name] = style?.getPropertyValue(token)?.trim() || fallback;
    this.widths.clear();
    return this.colours = colours;
  }
  textWidth(context, text) {
    let width = this.widths.get(text);
    if (width === undefined) {width = context.measureText(text).width; this.widths.set(text, width);}
    return width;
  }
  draw() {
    const canvas = this.canvas, context = canvas?.getContext?.('2d');
    if (!context || !this.scroller) return;
    const view = this.document.defaultView ?? globalThis, ratio = Math.max(1, view.devicePixelRatio || 1);
    const {width, height} = this.viewport();
    if (!width || !height) return;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
      canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
    }
    const c = this.palette(), {rows, start, end} = this.model, scrollTop = this.scroller.scrollTop;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = c.ground; context.fillRect(0, 0, width, height);
    context.textBaseline = 'middle';
    const fromTime = this.timeAt(GUTTER_WIDTH), toTime = this.timeAt(width);
    const firstRow = Math.max(0, rows.findIndex(row => row.top + row.height > scrollTop));

    // The plot: grid first, then the bars over it.
    context.save();
    context.beginPath(); context.rect(GUTTER_WIDTH, AXIS_HEIGHT, width - GUTTER_WIDTH, height - AXIS_HEIGHT); context.clip();
    const step = tickStep(this.hourPx);
    if(finite(this.highlight)){
      context.globalAlpha=.08;context.fillStyle=c.accent;
      context.fillRect(this.xOf(this.highlight*HOUR),AXIS_HEIGHT,this.hourPx,height-AXIS_HEIGHT);
    }
    for (let time = Math.ceil(Math.max(start, fromTime) / step) * step; time <= Math.min(end, toTime); time += step) {
      const x = Math.round(this.xOf(time)) + .5;
      context.strokeStyle = time % HOUR ? c.line : c.strong;
      context.globalAlpha = time % HOUR ? .6 : .7;
      context.beginPath(); context.moveTo(x, AXIS_HEIGHT); context.lineTo(x, height); context.stroke();
    }
    context.globalAlpha = 1;
    context.font = `600 11px ${c.font}`;
    for (let index = firstRow; index < rows.length; index++) {
      const row = rows[index], y = AXIS_HEIGHT + row.top - scrollTop;
      if (y > height) break;
      if (row.kind === 'group') {context.fillStyle = c.band; context.fillRect(GUTTER_WIDTH, y, width - GUTTER_WIDTH, row.height); continue;}
      if(row.bars.includes(this.selected)||row.bars.includes(this.hover)){
        context.fillStyle=c.accent;context.globalAlpha=.09;context.fillRect(GUTTER_WIDTH,y,width-GUTTER_WIDTH,row.height);
      }
      context.strokeStyle = c.line; context.globalAlpha = .5;
      context.beginPath(); context.moveTo(GUTTER_WIDTH, Math.round(y + row.height) - .5); context.lineTo(width, Math.round(y + row.height) - .5); context.stroke();
      context.globalAlpha = 1;
      for (const bar of row.bars) {
        if (bar.end < fromTime) continue;
        if (bar.start > toTime) break;
        this.drawBar(context, c, bar, y);
      }
    }
    context.restore();

    // The names down the side stay put while the hours scroll under them.
    context.fillStyle = c.ground; context.fillRect(0, AXIS_HEIGHT, GUTTER_WIDTH, height - AXIS_HEIGHT);
    context.save();
    context.beginPath(); context.rect(0, AXIS_HEIGHT, width, height - AXIS_HEIGHT); context.clip();
    for (let index = firstRow; index < rows.length; index++) {
      const row = rows[index], y = AXIS_HEIGHT + row.top - scrollTop, middle = y + row.height / 2;
      if (y > height) break;
      if (row.kind === 'group') {
        context.fillStyle = c.band; context.fillRect(0, y, GUTTER_WIDTH, row.height);
        context.textAlign = 'left';
        context.fillStyle = c.text; context.font = `600 12px ${c.font}`;
        const label=interiorText(row.label),stats=interiorText(`기체 ${row.aircraft}대, 비행 ${row.flights}편`);
        const nameWidth=context.measureText(label).width,room=GUTTER_WIDTH-20;
        const stack=nameWidth+10+context.measureText(stats).width>room;
        context.fillText(label,12,stack?middle-6:middle,room);
        context.fillStyle = c.soft; context.font = `500 11px ${c.font}`;
        context.fillText(stats,stack?12:22+nameWidth,stack?middle+7:middle,room);
        continue;
      }
      const focused=row.bars.includes(this.selected)||row.bars.includes(this.hover);
      if(focused){context.fillStyle=c.accent;context.fillRect(0,y+4,3,row.height-8);}
      context.fillStyle=focused?c.accent:c.text;
      context.font = `500 11px ${c.font}`; context.textAlign = 'left';
      context.fillText(String(row.id), 12, middle,GUTTER_WIDTH-60);
      if (row.seats) {context.fillStyle = c.faint; context.textAlign = 'right'; context.fillText(interiorText(`${row.seats}석`), GUTTER_WIDTH - 10, middle);}
    }
    context.restore();
    context.strokeStyle = c.strong; context.beginPath();
    context.moveTo(GUTTER_WIDTH - .5, 0); context.lineTo(GUTTER_WIDTH - .5, height); context.stroke();

    // The hours across the top stay put while the rows scroll under them.
    context.fillStyle = c.ground; context.fillRect(0, 0, width, AXIS_HEIGHT);
    context.save();
    context.beginPath(); context.rect(GUTTER_WIDTH, 0, width - GUTTER_WIDTH, AXIS_HEIGHT); context.clip();
    context.font = `500 11px ${c.font}`; context.textAlign = 'left';
    let nextLabel = GUTTER_WIDTH;
    for (let time = Math.ceil(Math.max(start, fromTime - step) / step) * step; time <= Math.min(end, toTime); time += step) {
      const x = this.xOf(time), whole = time % HOUR === 0;
      context.fillStyle = whole ? c.soft : c.faint;
      const hour = Math.floor(time / HOUR);
      const text = whole ? `${hour >= 24 ? `+${Math.floor(hour / 24)}일 ` : ''}${String(hour % 24).padStart(2, '0')}시`
        : `${String(Math.floor(time / 60) % 60).padStart(2, '0')}분`;
      const label = interiorText(text), right = x + 5 + context.measureText(label).width;
      if (x + 5 < nextLabel || right > width - 2) continue;
      context.fillText(label, x + 5, AXIS_HEIGHT / 2);
      nextLabel = right + 8;
    }
    context.restore();
    context.fillStyle = c.soft; context.font = `500 11px ${c.font}`; context.textAlign = 'left';
    context.fillText(interiorText('기체 / 좌석'), 12, AXIS_HEIGHT / 2);
    context.strokeStyle = c.strong; context.beginPath();
    context.moveTo(0, AXIS_HEIGHT - .5); context.lineTo(width, AXIS_HEIGHT - .5); context.stroke();
  }
  drawBar(context, c, bar, rowTop) {
    const x = this.xOf(bar.start), right = this.xOf(bar.end);
    const width = Math.max(2, right - x - 1), y = rowTop + BAR_INSET, height = ROW_HEIGHT - BAR_INSET * 2;
    const active = bar === this.selected || bar === this.hover;
    const colour = !bar.resolved ? c.open : bar.role === 'arrival' ? c.arrival : c.accent;
    // A lightly tinted block keeps a dense day legible. Its leading edge
    // marks departure and stays visible even when the name will not fit.
    context.globalAlpha=bar.role ? (active ? 1 : width<24 ? .8 : .24) : .09;
    context.fillStyle=colour;
    const radius=Math.min(4,width/2);
    context.beginPath();
    if(context.roundRect)context.roundRect(x,y,width,height,radius);else context.rect(x,y,width,height);
    context.fill();
    if(bar.role&&!active&&width>=24){
      context.globalAlpha=1;
      context.fillRect(x,y+2,3,height-4);
    }
    if(bar.role&&width>=24){
      const f=bar.flight;
      const from=interiorText(this.portName(f.origin_vertiport_id)),to=interiorText(this.portName(f.destination_vertiport_id));
      const short=bar.role==='arrival'?from:to;
      const labels=[`${from} → ${to}`,bar.role==='arrival'?`${from} →`:`→ ${to}`,short];
      context.font=`600 11px ${c.font}`;
      const text=labels.find(label=>this.textWidth(context,label)<=width-9);
      if(text){
        context.fillStyle=active?c.onAccent:c.text;context.textAlign='center';context.globalAlpha=1;
        context.fillText(text,x+width/2+1,y+height/2+.5);
        context.textAlign='left';
      }
    }
    context.globalAlpha = 1;
    if (bar === this.selected || bar === this.hover) {
      context.strokeStyle = c.text; context.lineWidth = bar === this.selected ? 2 : 1;
      context.beginPath();
      if (context.roundRect) context.roundRect(x - 1, y - 1, width + 2, height + 2, radius + 1); else context.rect(x - 1, y - 1, width + 2, height + 2);
      context.stroke(); context.lineWidth = 1;
    }
  }
}
