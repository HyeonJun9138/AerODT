// The strip under a flight that flies itself on the map: a planned flight and the replay of a record. It shows the player
// (planning/plan_panel.js) and owns no clock, no physics and no command. The strip itself is that of every flight
// (shell/flight_strip.js).
import {FlightStrip, flightClock, flownClock} from './shell/flight_strip.js';
import {STANDING, batteryLevel, figure, heightOverGround} from './flight_readouts.js';
import {totalSeconds} from './flight_plan.js';
import {flightSpan} from './flight_span.js';

// How a vehicle's own readings are worded, wherever they are read out.
export const MODE_LABEL = {multirotor: '수직 비행', transition: '전환 중', fixed_wing: '순항'};
const STAGE_TITLE = {gate_out: '지상 이동', takeoff: '이륙', climb: '순항 전환', cruise: '순항', descent: '착륙 전환', landing: '착륙',
  gate_in: '지상 이동', charge: '충전'};
const KMH = 3.6, READ_MS = 250;
const level = pct => ({critical: 'critical', low: 'caution'})[batteryLevel(pct)] ?? null;
const distance = metres => Number.isFinite(metres) ? figure(metres / 1000, 1) : '—';

// Every strip on this stage. More than one plan panel can exist, and there is one place for it.
const mounted = new Set();

export class FlightControlBar {
  // actions: {toggle, dismiss, scrub(seconds), again() (from the beginning), setRate(speed), speeds, groundAt(position),
  // replay() -> true while a record is shown again}
  constructor({document = globalThis.document, host = null, actions = {}} = {}) {
    Object.assign(this, {document, host, actions});
    this.root = null; this.seated = false;
  }

  show(plan, run, recorded) {
    if (!plan?.legs?.length) {this.destroy(); return;}
    if (this.root && this.plan === plan && this.run === run) return;
    this.destroy();
    const host = this.host ?? this.document.getElementById?.('map-stage') ?? this.document.body;
    for (const other of [...mounted]) if (other.stage === host) other.destroy();
    Object.assign(this, {plan, run, stage: host, playing: false, over: null, speed: this.speed ?? 1, readAt: -Infinity, readStage: null});
    this.charge = plan.legs.at(-1).stage === 'charge' && plan.legs.length > 1 ? plan.legs.at(-1) : null;
    this.strip = new FlightStrip(this.document, host, {id: 'flight-console'});
    this.root = this.strip.root;
    // A rounded plan boundary can precede the first recorded sample of a leg: a phase is entered where the record enters it.
    const first = new Map();
    for (const state of recorded ?? []) if (Number.isInteger(state.leg_index) && Number.isFinite(state.time_s)
      && !first.has(state.leg_index)) first.set(state.leg_index, state.time_s);
    this.phases = plan.legs.map((leg, index) => ({at: first.get(index) ?? leg.start_s, label: this.stageName(leg)}));
    // The clock counts the flight (flight_span.js). What follows it, the way to the stand and the charging, is played on.
    ({from: this.from, until: this.duration} = flightSpan(plan, index => first.get(index)));
    this.last = [...(recorded ?? [])].reverse().find(state => state.time_s <= this.duration) ?? null;
    this.strip.compact(this.seated);
    this.flying();
    mounted.add(this);
  }
  stageName(leg) {return STAGE_TITLE[leg?.stage] ?? leg?.stage_label ?? leg?.stage ?? '';}

  flying() {
    const {strip} = this;
    this.over = false; this.readAt = -Infinity; this.readStage = null;
    strip.readings([{id: 'height', label: '고도', unit: 'm'}, {id: 'speed', label: '속도', unit: 'km/h'}, {id: 'battery', label: '배터리', unit: '%'}]);
    const {from} = this;
    strip.timeline({duration: this.duration - from, phases: this.phases.filter(phase => phase.at >= from && phase.at < this.duration).map(phase => ({...phase, at: phase.at - from})), onSeek: seconds => this.actions.scrub?.(seconds + from)});
    this.offered = null; strip.next(null); strip.steps([]); strip.end({press: () => this.actions.dismiss?.()});
    this.transport({playing: this.playing, speed: this.speed});
  }
  // The flight is over: what it came to, once more or its record (the way back stands in the bar above). Its last scene plays on behind it.
  finished() {
    const {strip, plan} = this, totals = plan.totals ?? {}, replay = this.actions.replay?.();
    this.over = true;
    strip.readings([{id: 'time', label: '비행 시간'}, {id: 'distance', label: '비행 거리', unit: 'km'},
      {id: 'left', label: '남은 배터리', unit: '%'}]);
    strip.set('time', flownClock(this.duration - this.from));
    strip.set('distance', distance(totals.air_distance_m));
    // What the record says too; the last bit of it goes into the way to the stand.
    const left = totals.battery_landing_pct ?? this.last?.battery_pct;
    strip.set('left', figure(left), {level: level(left)});
    strip.timeline(null); strip.speed(null); strip.end(null); strip.play(null);
    strip.next({id: 'again', label: '다시 보기', icon: 'play', key: 'P', code: 'P', press: () => this.actions.again?.()});
    strip.steps([{id: 'records', label: '비행 기록', press: () => (!replay && this.actions.records ? this.actions.records() : this.actions.dismiss?.())}]);
  }

  update(sample) {
    if (!this.root || !sample) return;
    const {plan} = this, over = Boolean(sample.done || (this.duration < totalSeconds(plan) && sample.time_s >= this.duration));
    if (over !== this.over) {if (over) this.finished(); else this.flying();}
    this.now = sample.time_s;
    if (over) {this.strip.word(this.boarding(sample)); return;}
    this.strip.at(Math.max(0, sample.time_s - this.from));
    this.offer(sample.time_s);
    // The figures change by themselves too fast to read: four times a second, and at once when the time is moved.
    const now = globalThis.performance?.now?.() ?? 0, stage = sample.leg_index;
    if (this.playing && stage === this.readStage && now - this.readAt < READ_MS) return;
    this.strip.word(`${this.boarding(sample) ?? this.stageName(plan.legs[stage] ?? sample)}, 남은 시간 ${flightClock(this.duration - sample.time_s)}`);
    this.readAt = now; this.readStage = stage;
    const {altitude_m = null} = sample.position ?? {};
    const height = heightOverGround({altitude_m, ground_m: this.actions.groundAt?.(sample.position), standing: STANDING.has(sample.stage)});
    this.strip.set('height', figure(height ?? altitude_m));
    this.strip.set('speed', figure(Number.isFinite(sample.speed_mps) ? sample.speed_mps * KMH : null));
    this.strip.set('battery', figure(sample.battery_pct), {level: level(sample.battery_pct)});
  }
  // While it still stands or rolls before the take-off, the take-off is one press away.
  offer(seconds) {
    const takeoff = this.phases.find((phase, index) => this.plan.legs[index].stage === 'takeoff')?.at ?? 0, before = seconds < takeoff;
    if (before === this.offered) return;
    this.offered = before;
    this.strip.next(before ? {id: 'takeoff', label: '이륙부터', press: () => this.actions.scrub?.(takeoff)} : null);
  }
  // While people walk to or from the aircraft: how many of them are done.
  boarding(sample) {
    const {plan, charge} = this, arriving = Boolean(plan.alighting && charge && sample.time_s >= charge.start_s);
    const people = arriving ? plan.alighting : plan.boarding, local = sample.time_s - (arriving ? charge.start_s : 0);
    if (!people?.count || local < 0 || local >= people.duration_s) return null;
    const done = people.release_s?.filter((release, i) =>
      local >= release + (people.passenger_routes?.[i]?.walk_s ?? people.walk_s) + people.enter_s).length ?? 0;
    return `승객 ${arriving ? '하차' : '탑승'} ${done}/${people.count}`;
  }
  transport({playing, speed}) {
    this.playing = playing; this.speed = speed;
    if (!this.root || this.over) return;
    this.strip.play({paused: !playing, press: () => this.actions.toggle?.()});
    this.strip.speed({value: speed, values: this.actions.speeds, onChange: value => this.actions.setRate?.(value)});
  }
  // In the cockpit the strip is small, so that the instruments can be read over it.
  setSeated(on) {this.seated = Boolean(on); this.strip?.compact(this.seated);}
  // What the instruments of the cockpit say of the player (cockpit_view.js).
  get clockText() {
    const {now = 0, duration = 0, from = 0} = this;
    return `${flightClock(Math.max(0, Math.min(now, duration) - from))} / ${flightClock(Math.round(duration - from))}`;
  }
  destroy() {
    mounted.delete(this);
    this.strip?.destroy(); this.strip = null; this.root = null; this.plan = null; this.run = null;
  }
}
