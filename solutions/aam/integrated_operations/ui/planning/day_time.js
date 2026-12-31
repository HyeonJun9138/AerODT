// The time of a timetable: how many aircraft are in the air at every minute of it, and the strip under its views that plays
// the day and is drawn along by hand. What shows the day at a moment (the map, the chart of the aircraft) is told that moment.
import {buildElement, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {interiorText} from '../../../../../platform/web/shell/interior_language.js';
import {button} from '../../../../../platform/web/design_system/parts.js';

const HOUR = 3600, MINUTE = 60;
// One second shows three minutes of the day, so that a flight across the city takes some four seconds.
export const PACE = 180;
const FRAME_MS = 31;
const finite = Number.isFinite, seconds = value => (value === null || value === undefined || value === '' ? NaN : Number(value));

export const SEAT_GROUPS = [{id: 'seat2', label: '2인승', most: 2}, {id: 'seat4', label: '4인승', most: 4}, {id: 'seat6', label: '6인승', most: Infinity}];
export const seatGroup = seats => (Number(seats) > 0 ? SEAT_GROUPS.findIndex(({most}) => Number(seats) <= most) : 1);

// When a flight is in the air: from the lift-off to the touchdown, or as near to them as the timetable knows.
export function airTime(flight) {
  const from = [flight?.lift_off_s, flight?.off_block_s].map(seconds).find(finite), to = [flight?.touchdown_s, flight?.in_block_s].map(seconds).find(value => finite(value) && value > from);
  return finite(from) && finite(to) ? [from, to] : null;
}
// Minute by minute: {start, end, total: [], parts: [[], [], []], most}; the hours are whole ones.
export function airTraffic(flights) {
  const spans = [];
  let start = Infinity, end = -Infinity;
  for (const flight of flights ?? []) {
    const air = airTime(flight); if (!air) continue;
    spans.push([...air, seatGroup(flight.seat_capacity)]);
    start = Math.min(start, seconds(flight.off_block_s) || air[0], air[0]); end = Math.max(end, seconds(flight.in_block_s) || air[1], air[1]);
  }
  if (!spans.length) return {start: 0, end: 0, total: [], parts: SEAT_GROUPS.map(() => []), most: 0};
  start = Math.floor(start / HOUR) * HOUR; end = Math.ceil(end / HOUR) * HOUR;
  const steps = Math.round((end - start) / MINUTE) + 1, parts = SEAT_GROUPS.map(() => new Array(steps).fill(0)), total = new Array(steps).fill(0);
  for (const [from, to, group] of spans) for (let i = Math.ceil((from - start) / MINUTE); i < steps && start + i * MINUTE < to; i++) {parts[group][i]++; total[i]++;}
  return {start, end, total, parts, most: Math.max(...total)};
}
export const clockOf = value => {
  const minutes = Math.floor(value / 60), hour = Math.floor(minutes / 60);
  return `${hour >= 24 ? `+${Math.floor(hour / 24)}일 ` : ''}${String(hour % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

export class DayTime {
  // onTime(seconds, playing): the moment that is shown, thirty times a second while the day plays.
  constructor({document = globalThis.document, onTime = () => {}} = {}) {
    Object.assign(this, {document, onTime}); this.window = document.defaultView ?? globalThis;
    this.traffic = airTraffic([]); this.now = 0; this.playing = false; this.hover = null; this.span = null;
    const e = buildElement.bind(null, document);
    this.play_ = button(document, {label: '재생', icon: 'start', kind: 'soft', iconOnly: true, press: () => this.toggle()}); this.play_.classList.add('day-time__play');
    this.clock = e('b', {class: 'day-time__clock', text: '00:00'});
    this.canvas = e('canvas', {'aria-hidden': 'true'});
    this.tip = e('div', {class: 'day-time__tip', role: 'status'}); this.tip.hidden = true;
    this.plot = e('div', {class: 'day-time__plot', role: 'slider', tabindex: '0', 'aria-label': '시간표 시각', 'aria-orientation': 'horizontal'}, this.canvas, this.tip);
    this.count = e('b', {}); this.root = e('div', {class: 'day-time', role: 'group', 'aria-label': '시간표 미리 보기'}, this.play_, this.clock, this.plot,
      e('span', {class: 'day-time__count'}, e('span', {text: '비행 중'}), e('span', {}, this.count, e('small', {text: '대'}))));
    const {plot} = this;
    plot.onpointerdown = event => {if (event.button) return; plot.setPointerCapture?.(event.pointerId); this.pulled = {playing: this.playing}; this.pause(); this.seek(this.timeAt(event));};
    plot.onpointermove = event => {if (this.pulled) this.seek(this.timeAt(event)); this.point(event);};
    plot.onpointerup = plot.onpointercancel = () => {const {pulled} = this; this.pulled = null; if (pulled?.playing) this.play();};
    plot.onpointerleave = () => this.point(null);
    plot.onkeydown = event => {
      const step = {ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageUp: 60, PageDown: -60}[event.key];
      if (event.key === ' ') {event.preventDefault(); this.toggle(); return;}
      if (step === undefined && !['Home', 'End'].includes(event.key)) return;
      event.preventDefault(); this.seek(event.key === 'Home' ? this.traffic.start : event.key === 'End' ? this.traffic.end : this.now + step * MINUTE);
    };
    if (this.window.ResizeObserver) {this.sizes = new this.window.ResizeObserver(() => this.draw()); this.sizes.observe(plot);}
    if (this.window.MutationObserver) {this.themes = new this.window.MutationObserver(() => {this.colours = null; this.draw();}); this.themes.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});}
    this.seen = () => {if (document.hidden) this.halt(); else if (this.playing) this.run();}; document.addEventListener?.('visibilitychange', this.seen);
  }
  // A new timetable. It opens a minute before the first aircraft lifts off.
  set(flights) {
    this.traffic = airTraffic(flights); this.pause();
    const first = this.traffic.total.findIndex(value => value > 0); this.first = this.traffic.start + Math.max(0, first - 1) * MINUTE;
    this.plot.setAttribute('aria-valuemin', String(this.traffic.start)); this.plot.setAttribute('aria-valuemax', String(this.traffic.end));
    this.seek(this.first);
  }
  get length() {return Math.max(1, this.traffic.end - this.traffic.start);}
  inTheAir(time = this.now) {return this.traffic.total[Math.max(0, Math.min(this.traffic.total.length - 1, Math.round((time - this.traffic.start) / MINUTE)))] ?? 0;}
  seek(time) {
    const {start, end} = this.traffic; this.now = Math.max(start, Math.min(end, time));
    updateReadout(this.clock, clockOf(this.now)); updateReadout(this.count, String(this.inTheAir()));
    const spoken = clockOf(this.now); if (this.spoken !== spoken) {this.spoken = spoken; this.plot.setAttribute('aria-valuenow', String(Math.round(this.now))); this.plot.setAttribute('aria-valuetext', spoken);}
    this.draw(); this.onTime(this.now, this.playing);
  }
  toggle() {if (this.playing) this.pause(); else this.play();}
  play() {
    if (this.playing || !this.traffic.most) return;
    if (this.now >= this.traffic.end - 1) this.seek(this.first);
    this.playing = true; this.mark(); this.run();
  }
  pause() {this.halt(); if (!this.playing) return; this.playing = false; this.mark(); this.onTime(this.now, false);}
  mark() {
    const label = this.playing ? '일시정지' : '재생', fresh = button(this.document, {label, icon: this.playing ? 'pause' : 'start', kind: 'soft', iconOnly: true});
    this.play_.replaceChildren(...fresh.childNodes); for (const name of ['title', 'aria-label']) {const value = fresh.getAttribute(name); if (value) this.play_.setAttribute(name, value);}
  }
  run() {
    if (this.timer || !this.window.requestAnimationFrame) return;
    let last = 0;
    const step = at => {
      this.timer = this.window.requestAnimationFrame(step);
      const passed = last ? at - last : FRAME_MS; if (passed < FRAME_MS - 3) return;
      last = at; const next = this.now + Math.min(passed, 120) / 1000 * PACE;
      this.seek(next); if (next >= this.traffic.end) this.pause();
    };
    this.timer = this.window.requestAnimationFrame(step);
  }
  halt() {if (this.timer) this.window.cancelAnimationFrame(this.timer); this.timer = null;}
  // The part of the day the chart of the aircraft shows while it is drawn larger, or null for all of it.
  setSpan(span) {if (JSON.stringify(span) === JSON.stringify(this.span)) return; this.span = span; this.draw();}

  // ---- the hand ---------------------------------------------------------------
  timeAt(event) {const box = this.plot.getBoundingClientRect(); return this.traffic.start + Math.max(0, Math.min(1, (event.clientX - box.left) / (box.width || 1))) * this.length;}
  point(event) {
    const {traffic} = this; this.hover = event && traffic.most ? this.timeAt(event) : null; this.tip.hidden = this.hover === null; this.draw();
    if (this.hover === null) return;
    const i = Math.max(0, Math.min(traffic.total.length - 1, Math.round((this.hover - traffic.start) / MINUTE))), e = buildElement.bind(null, this.document);
    this.tip.replaceChildren(e('strong', {text: `${clockOf(this.hover)}, ${traffic.total[i]}대`}), ...SEAT_GROUPS.map(({id, label}, k) => e('span', {'data-seat': id}, e('i', {}), e('span', {text: label}), e('b', {text: String(traffic.parts[k][i])}))));
    const share = (this.hover - traffic.start) / this.length; this.tip.style.left = `calc(${(share * 100).toFixed(2)}% - ${Math.round(share * (this.tip.offsetWidth || 120))}px)`;
  }

  // ---- the picture ------------------------------------------------------------
  palette() {
    if (this.colours) return this.colours;
    const style = this.window.getComputedStyle?.(this.root), read = (name, other) => style?.getPropertyValue(name)?.trim() || other;
    return this.colours = {seats: ['--adt-color-seat-2', '--adt-color-seat-4', '--adt-color-seat-6'].map(name => read(name, '#3f9be0')), text: read('--adt-color-text-1', '#14212b'), soft: read('--adt-color-text-3', '#55666f'),
      track: read('--adt-color-track', 'rgba(20,33,43,.08)'), line: read('--adt-color-border', 'rgba(20,33,43,.12)'), accent: read('--adt-color-accent', '#0a66aa'), font: read('--adt-font', 'sans-serif')};
  }
  draw() {
    const {canvas, plot, traffic} = this, width = plot.clientWidth, height = plot.clientHeight, context = width && height ? canvas.getContext?.('2d') : null;
    if (!context) return;
    const ratio = Math.max(1, this.window.devicePixelRatio || 1), c = this.palette(), AXIS = 17, floor = height - AXIS, top = 4;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);}
    context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, width, height);
    if (!traffic.most) return;
    const x = time => (time - traffic.start) / this.length * width, steps = traffic.total.length, y = value => floor - value / traffic.most * (floor - top), now = x(this.now);
    // Stacked from the smallest aircraft up; what is still to come is paler.
    const below = new Array(steps).fill(0);
    const areas = traffic.parts.map(part => {
      const path = new this.window.Path2D(), low = [...below];
      for (let i = 0; i < steps; i++) {below[i] += part[i]; const at = i / (steps - 1) * width; if (i) path.lineTo(at, y(below[i])); else path.moveTo(at, y(below[i]));}
      for (let i = steps - 1; i >= 0; i--) path.lineTo(i / (steps - 1) * width, y(low[i]));
      path.closePath(); return path;
    });
    for (const [from, wide, share] of [[now, width - now, .34], [0, now, .92]]) {
      context.save(); context.beginPath(); context.rect(from, 0, Math.max(0, wide), floor); context.clip(); context.globalAlpha = share;
      areas.forEach((path, k) => {context.fillStyle = c.seats[k]; context.fill(path);}); context.restore();
    }
    context.fillStyle = c.line; context.fillRect(0, floor, width, 1);
    if (this.span) {const [a, b] = this.span.map(x); context.fillStyle = c.text; context.globalAlpha = .55; context.fillRect(a, floor, Math.max(3, b - a), 2); context.globalAlpha = 1;}
    // The hours, as many as there is room for.
    context.font = `500 12px ${c.font}`; context.textBaseline = 'alphabetic'; context.fillStyle = c.soft;
    const hours = Math.round(this.length / HOUR), every = [1, 2, 3, 4, 6].find(step => width / hours * step > 40) ?? 6;
    for (let k = 0; k <= hours; k += every) {
      const text = interiorText(`${String((traffic.start / HOUR + k) % 24).padStart(2, '0')}시`), at = x(traffic.start + k * HOUR);
      context.textAlign = k === 0 ? 'left' : k === hours ? 'right' : 'center'; context.fillText(text, at, height - 2);
    }
    if (this.hover !== null && !this.pulled) {context.globalAlpha = .4; context.fillStyle = c.text; context.fillRect(x(this.hover) - .5, 0, 1, floor); context.globalAlpha = 1;}
    context.fillStyle = c.text; context.fillRect(Math.min(width - 2, Math.max(0, now - 1)), 0, 2, floor);
    context.beginPath(); context.arc(Math.min(width - 5, Math.max(5, now)), 5, 5, 0, Math.PI * 2); context.fill();
  }
  destroy() {this.halt(); this.playing = false; this.sizes?.disconnect(); this.themes?.disconnect(); this.document.removeEventListener?.('visibilitychange', this.seen); this.root.remove();}
}
