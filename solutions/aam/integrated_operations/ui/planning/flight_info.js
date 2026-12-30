// The panel 비행 정보 of one flight on the map: what it is doing now and what was planned, and its height, speed and battery
// over the flight. It is closed until it is asked for, reads the page through `read()` and writes only what changed. A
// flight by hand has no record yet, so its lines are kept here from what the page says twice a second.
//
// read() -> {plan, sample, name, stage (its word), hand (true: flown by hand), recorded: [samples] or null, duration,
//            height (over the ground), traffic: node or null (주변 교통 where the aircraft has it), seek(seconds) or null}
import {buildElement, buildSvg, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {line, segmented, sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {figure} from '../../../../../platform/web/flight_readouts.js';
import {flightClock as clock, flownClock} from '../../../../../platform/web/shell/flight_strip.js';
import {flightSpan} from '../../../../../platform/web/flight_span.js';

const KMH = 3.6, WIDE = 300, HIGH = 72, POINTS = 240, KEPT = 7200;
const TRACES = [['height', '해발고도', 'm', sample => sample.position?.altitude_m, 20], ['speed', '대지속도', 'km/h', sample => sample.speed_mps * KMH, 40],
  ['battery', '배터리', '%', sample => sample.battery_pct, 10]];
const compass = degrees => ['북', '북동', '동', '남동', '남', '남서', '서', '북서'][Math.round((((degrees % 360) + 360) % 360) / 45) % 8];

// The sample at or before a time.
export function sampleAt(samples, seconds) {
  let low = 0, high = samples.length - 1;
  while (low < high) {const middle = (low + high + 1) >> 1; if (samples[middle].time_s <= seconds) low = middle; else high = middle - 1;}
  return samples[low] ?? null;
}
// One line of a graph over the whole flight, at most `points` long: {path, low, high}, or null with nothing to draw.
export function tracePath(samples, read, duration, {points = POINTS, least = 1, from = 0} = {}) {
  const rows = (samples ?? []).map(sample => [sample.time_s, read(sample)]).filter(([time, value]) => time >= from && time <= duration + .5 && Number.isFinite(value));
  if (rows.length < 2 || !(duration > from)) return null;
  let low = Infinity, high = -Infinity;
  for (const [, value] of rows) {low = Math.min(low, value); high = Math.max(high, value);}
  if (high - low < least) {const middle = (high + low) / 2; low = middle - least / 2; high = middle + least / 2;}
  const step = Math.max(1, Math.ceil(rows.length / points));
  const path = rows.filter((_, index) => index % step === 0 || index === rows.length - 1)
    .map(([time, value], index) => `${index ? 'L' : 'M'}${(WIDE * Math.min(1, (time - from) / (duration - from))).toFixed(1)},${(HIGH - 4 - (HIGH - 8) * (value - low) / (high - low)).toFixed(1)}`).join('');
  return {path, low, high};
}

export class FlightInfo {
  constructor({document = globalThis.document, host, read, onToggle = () => {}}) {
    Object.assign(this, {document, read}); this.tab = 'facts'; this.kept = []; this.lines = new Map(); this.traces = null;
    this.panel = sidePanel(document, host, {id: 'flight-info', title: '비행 정보', open: false, onToggle: on => {if (on) this.paint(); else this.letTraffic(); onToggle(on);}});
    this.facts = buildElement(document, 'div', {class: 'flight-info'}); this.graphs = buildElement(document, 'div', {class: 'flight-info flight-graphs'});
    this.traffic = buildElement(document, 'div', {class: 'flight-info'});
    this.panel.body.before(this.tabBox = buildElement(document, 'div', {class: 'adt-panel__tabs'}));
    this.panel.body.append(this.facts, this.graphs, this.traffic);
    this.offerTabs(false);
  }
  get isOpen() {return this.panel.isOpen;}
  toggle() {this.panel.toggle();}
  offerTabs(traffic) {
    if (this.hasTraffic === traffic) return;
    this.hasTraffic = traffic;
    if (!traffic && this.tab === 'traffic') this.tab = 'facts';
    const items = [{id: 'facts', label: '비행'}, {id: 'graphs', label: '그래프'}, ...(traffic ? [{id: 'traffic', label: '주변 교통'}] : [])];
    this.tabBox.replaceChildren(segmented(this.document, {items, value: this.tab, label: '비행 정보', full: true, onChange: id => {this.tab = id; this.paint();}}).root);
  }
  // Told twice a second, open or not: the lines of a flight by hand begin with the flight.
  observe() {
    const now = this.read?.();
    if (!now?.sample) return;
    if (now.hand && now.sample.time_s > (this.kept.at(-1)?.time_s ?? -1) + .4) {
      const {time_s, position, speed_mps, battery_pct} = now.sample;
      this.kept.push({time_s, position, speed_mps, battery_pct});
      if (this.kept.length > KEPT) this.kept = this.kept.filter((_, index) => index % 2 === 0);
    }
    if (this.isOpen) this.paint(now);
  }
  paint(now = this.read?.()) {
    this.offerTabs(Boolean(now?.traffic));
    this.facts.hidden = this.tab !== 'facts'; this.graphs.hidden = this.tab !== 'graphs'; this.traffic.hidden = this.tab !== 'traffic';
    if (!now?.sample) return;
    if (this.tab === 'facts') this.paintFacts(now); else if (this.tab === 'graphs') this.paintGraphs(now);
    if (this.tab === 'traffic') {if (this.traffic.firstChild !== now.traffic) this.traffic.replaceChildren(now.traffic);} else this.letTraffic();
  }
  letTraffic() {this.traffic.replaceChildren();}

  paintFacts({plan, sample, name, stage, hand, recorded, duration, height}) {
    const {departure, arrival, vehicle, totals = {}} = plan ?? {}, {from, until} = flightSpan(plan), place = end => [end?.name, end?.gate].filter(Boolean).join(' ');
    const climb = this.climb(sample, recorded), left = duration - sample.time_s;
    const rows = {
      지금: [['비행 단계', stage], ['조종', hand ? '직접' : '자동'], ['지상고', Number.isFinite(height) ? `${figure(height)} m` : null], ['해발고도', `${figure(sample.position?.altitude_m)} m`],
        ['대지속도', Number.isFinite(sample.speed_mps) ? `${figure(sample.speed_mps * KMH)} km/h` : null],
        ['수직 속도', Number.isFinite(climb) ? `${climb >= .05 ? '+' : ''}${figure(Math.abs(climb) < .05 ? 0 : climb, 1)} m/s` : null],
        ['기수 방위', Number.isFinite(sample.heading_deg) ? `${figure((Math.round(sample.heading_deg) + 360) % 360)}°, ${compass(sample.heading_deg)}` : null],
        ['로터 각도', Number.isFinite(sample.tilt_deg) ? `${figure(sample.tilt_deg)}°` : null],
        ['남은 시간', !hand && left > 0 ? clock(left) : null]],
      '비행 계획': [['기체', name || vehicle?.label], ['출발', place(departure)], ['도착', place(arrival)],
        ['승객', vehicle ? `${vehicle.passengers ?? 0}명, 최대 ${vehicle.capacity ?? 0}명` : null],
        ['비행 시간', until > from ? flownClock(until - from) : null],
        ['비행 거리', totals.air_distance_m ? `${figure(totals.air_distance_m / 1000, 1)} km` : null],
        ['전력 사용량', totals.energy_kwh ? `${figure(totals.energy_kwh, 1)} kWh` : null]],
    };
    for (const [title, list] of Object.entries(rows)) for (const [label, value] of list) this.line(title, label, value);
  }
  line(title, label, value) {
    let section = this.lines.get(title);
    if (!section) {section = {root: buildElement(this.document, 'section', {}, buildElement(this.document, 'h3', {text: title})), rows: new Map()}; this.lines.set(title, section); this.facts.append(section.root);}
    let row = section.rows.get(label);
    if (!row) {const strong = buildElement(this.document, 'b'); row = {root: line(this.document, label, strong), strong}; section.rows.set(label, row); section.root.append(row.root);}
    const gone = value === null || value === undefined || value === '';
    if (row.root.hidden !== gone) row.root.hidden = gone;
    if (!gone) updateReadout(row.strong, value);
  }
  climb(sample, recorded) {
    if (Array.isArray(sample.velocity_ned_mps)) return -sample.velocity_ned_mps[2];
    const samples = recorded ?? this.kept, before = sampleAt(samples, sample.time_s - 1), after = sampleAt(samples, sample.time_s + 1);
    const seconds = (after?.time_s ?? 0) - (before?.time_s ?? 0);
    return seconds > 0 && seconds < 6 ? (after.position.altitude_m - before.position.altitude_m) / seconds : NaN;
  }

  // from, duration: the stretch the clock of the strip counts (flight_span.js); the graphs show the same.
  paintGraphs({plan, sample, recorded, duration, seek, from: begins = 0}) {
    const samples = recorded ?? this.kept, end = recorded ? duration : Math.max(60, sample.time_s), from = recorded ? begins : 0;
    // A record is drawn once; a flight by hand grows, so its lines are drawn again every other second.
    const key = recorded ? recorded : Math.floor(sample.time_s / 2);
    if (from !== this.shown?.from) this.drawn = null;
    this.shown = {samples, from, end, seek, at: sample.time_s, now: sample};
    if (this.drawn !== key) {this.drawn = key; this.drawTraces(samples, end, recorded ? plan : null);}
    this.graphs.style.setProperty('--at', `${100 * Math.min(1, Math.max(0, sample.time_s - from) / (end - from))}%`);
    this.readTraces(this.hover ?? null);
  }
  drawTraces(samples, end, plan) {
    const {from} = this.shown;
    const el = (tag, props, ...nodes) => buildElement(this.document, tag, props, ...nodes);
    if (!this.traces) {
      this.time = el('b'); this.graphs.append(line(this.document, '비행 시각', this.time));
      this.traces = TRACES.map(([id, label, unit, read, least]) => {
        const value = el('b'), path = buildSvg(this.document, 'path', {fill: 'none', 'vector-effect': 'non-scaling-stroke'}), area = buildSvg(this.document, 'path', {class: 'flight-graph__area'});
        const marks = el('div', {class: 'flight-graph__marks'}), range = el('div', {class: 'flight-graph__range'}, el('span'), el('span'));
        const plot = el('div', {class: 'flight-graph__plot'}, buildSvg(this.document, 'svg', {viewBox: `0 0 ${WIDE} ${HIGH}`, preserveAspectRatio: 'none', 'aria-hidden': 'true'}, area, path), marks,
          el('i', {class: 'flight-graph__at'}), el('i', {class: 'flight-graph__hover'}), range);
        const seconds = event => {const box = plot.getBoundingClientRect(); const {from, end} = this.shown; return from + (end - from) * Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));};
        plot.onpointermove = event => this.readTraces(seconds(event));
        plot.onpointerleave = () => this.readTraces(null);
        plot.onclick = event => this.shown.seek?.(seconds(event));
        this.graphs.append(el('section', {class: 'flight-graph', 'data-trace': id}, line(this.document, label, value), plot));
        return {value, path, area, plot, marks, range, unit, read, least};
      });
    }
    for (const trace of this.traces) {
      const drawn = tracePath(samples, trace.read, end, {least: trace.least, from});
      trace.path.setAttribute('d', drawn?.path ?? ''); trace.area.setAttribute('d', drawn ? `${drawn.path}V${HIGH}H0Z` : '');
      updateReadout(trace.range.firstChild, drawn ? figure(drawn.high) : ''); updateReadout(trace.range.lastChild, drawn ? figure(drawn.low) : '');
      trace.plot.toggleAttribute('data-seek', Boolean(this.shown.seek));
      trace.marks.replaceChildren(...(plan?.legs ?? []).filter(leg => leg.start_s > from && leg.start_s < end).map(leg => {const mark = el('i'); mark.style.left = `${100 * (leg.start_s - from) / (end - from)}%`; return mark;}));
    }
  }
  // The values under the hand, or those of now.
  readTraces(seconds) {
    this.hover = seconds;
    const {samples, from, end, at, now} = this.shown, sample = seconds === null ? now : sampleAt(samples, seconds);
    this.graphs.toggleAttribute('data-hover', seconds !== null);
    if (seconds !== null) this.graphs.style.setProperty('--hover', `${100 * (seconds - from) / (end - from)}%`);
    updateReadout(this.time, clock(Math.max(0, (seconds ?? at) - from)));
    for (const {value, read, unit} of this.traces ?? []) updateReadout(value, sample ? `${figure(read(sample))} ${unit}` : '—');
  }
  destroy() {this.letTraffic(); this.panel.destroy();}
}
