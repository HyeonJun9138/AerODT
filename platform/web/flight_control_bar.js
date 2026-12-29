// A view of recorded flight data. Owns only presentation (collapse/profile),
// never the playback clock, physics, pilot commands or authoritative state.
import {buildElement, buildSvg} from './dom_builder.js';
import {iconLabel} from './shell/icons.js';
import {FLIGHT_WORDS, FlightStrip, flightReadings, speedWord, heightOverGround, STANDING} from './flight_readouts.js';
import {STAGE_COLORS, clock, metres, totalSeconds} from './flight_plan.js';

// How a vehicle's own readings are worded and banded. The replay console no
// longer shows them - the vehicle answers for itself when it is selected - but
// the wording is the same wherever they are read out, so it lives here and is
// re-exported by the panel that shows them.
export const MODE_LABEL = {multirotor: '멀티로터', transition: '전환 중', fixed_wing: '고정익'};
const STAGE_TITLE = {gate_out: '출발 지상이동', takeoff: '수직 이륙', climb: '상승 전환',
  cruise: '순항', descent: '강하 전환', landing: '수직 착륙', gate_in: '도착 지상이동', charge: '충전'};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const text = (node, value) => {if (node && node.textContent !== value) node.textContent = value;};
const attribute = (node, name, value) => {if (node?.getAttribute(name) !== String(value)) node?.setAttribute(name, String(value));};

// Draw once per recorded run, at most 161 points regardless of flight length.
export function altitudeProfile(recorded, limit = 160) {
  const valid = (recorded ?? []).filter(s => Number.isFinite(s.time_s) && Number.isFinite(s.position?.altitude_m));
  if (!valid.length) return null;
  let low = Infinity, high = -Infinity;
  for (const s of valid) {low = Math.min(low, s.position.altitude_m); high = Math.max(high, s.position.altitude_m);}
  const start = valid[0].time_s, end = valid.at(-1).time_s;
  const span = Math.max(10, high - low), floor = low - span * .08, range = span * 1.16;
  const x = t => 4 + clamp((t - start) / Math.max(1, end - start), 0, 1) * 312;
  const y = h => 60 - clamp((h - floor) / range, 0, 1) * 52;
  const stride = Math.max(1, Math.ceil(valid.length / limit));
  const points = valid.filter((_, i) => i % stride === 0 || i === valid.length - 1);
  const path = points.map((s, i) => `${i ? 'L' : 'M'}${x(s.time_s).toFixed(2)},${y(s.position.altitude_m).toFixed(2)}`).join(' ');
  return {path, area: `${path} L316,64 L4,64 Z`, low, high, x, y, count: points.length};
}

// Every console mounted right now. There is one place on screen for it, and
// more than one plan panel can exist -- the editor's own and the copy inside
// the simulation window -- each mounting its own bar with the same id in the
// same spot. Stacked, they read as one: dismissing the top one uncovers the
// next and looks like a button that does nothing.
const mounted = new Set();

export class FlightControlBar {
  constructor({document = globalThis.document, host = document.body, actions = {}} = {}) {
    Object.assign(this, {document, host, actions});
    this.collapsed = false; this.phaseIndex = -1;
    this.dismissGroup = event => {
      if (this.expanded && !this.root?.contains?.(event.target)) this.setGroup(null);
    };
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  svg(tag, props = {}, ...children) {return buildSvg(this.document, tag, props, ...children);}

  show(plan, run, recorded, source) {
    if (!plan?.legs?.length) {this.destroy(); return;}
    if (this.root && this.plan === plan && this.run === run) return;
    // The panel showing a plan now is the one driving the map, so it takes the
    // spot; any other console sharing this host steps down rather than hiding
    // underneath. Its own panel keeps its plan and can show it again.
    for (const other of [...mounted]) if (other !== this && other.host === this.host) other.destroy();
    this.resizeObserver?.disconnect();
    this.root?.remove();
    this.plan = plan; this.run = run; this.duration = totalSeconds(plan); this.phaseIndex = -1;
    // Charging at the gate follows the flight. The clock counts the flight to its end, then the charging by itself.
    this.charge = plan.legs.at(-1).stage === 'charge' && plan.legs.length > 1 ? plan.legs.at(-1) : null;
    this.playing=false;this.atStart=true;this.done=false;this.statusKey=null;
    const el = this.el.bind(this);
    const button = (id, label, action, {icon, ...props} = {}) => {
      const node = el('button', {type: 'button', id, text: label, onclick: action, ...props});
      return icon ? iconLabel(this.document, node, icon, label) : node;
    };
    this.root = el('section', {id: 'flight-console', class: 'flight-console', 'aria-label': '비행 기록 재생'});
    this.surface = el('div', {class: 'flight-console-surface'});
    this.stageTag = el('span', {id: 'plan-stage', class: 'flight-phase-badge'});
    this.clockText = el('span', {id: 'plan-clock', class: 'flight-console-clock'});
    this.playButton = button('plan-play', '재생', () => this.actions.toggle?.(), {icon:'play',class: 'flight-play', 'aria-pressed': 'false'});
    this.stateText=el('span',{id:'plan-transport-state',role:'status',text:'재생 준비'});
    this.showSteps=button('plan-show-steps','비행 단계',()=>this.setSteps(!this.stepsOpen),
      {icon:'timeline',title:'단계를 골라 해당 시각으로 이동','aria-controls':'flight-console-content','aria-expanded':'false'});
    this.collapseButton = button('flight-console-toggle', '', () => this.setCollapsed(!this.collapsed),
      {icon:'minus', title:'제어창 접기', 'aria-label': '컨트롤 바 최소화', 'aria-expanded': 'true', 'aria-controls': 'flight-console-content', class: 'flight-collapse'});
    this.dismissButton = button('flight-console-dismiss', '재생 닫기', () => this.actions.dismiss?.(),
      {class: 'flight-dismiss', icon: 'close', 'aria-label': '재생 닫기',
        title: '비행 기록을 유지하고 재생 화면 닫기'});
    const route = [[plan.departure?.name, '출발'], [plan.arrival?.name, '도착']].filter(([name]) => name).map(pair => pair.join(' ')).join(', ');
    this.currentStage = el('span', {class:'flight-console-route'});
    this.vehicle = el('div', {id:'plan-vehicle', class:'flight-console-identity', title:plan.vehicle?.id},
      el('strong', {text:route || plan.vehicle?.id || 'AAM'}), this.currentStage);

    // Height, speed and battery stand over the console in the strip every flight has (flight_readouts.js), the rest
    // in the summary that opens when the aircraft is pressed.
    this.strip = new FlightStrip(this.document);

    this.phaseCount = el('span', {id: 'flight-phase-count'});
    this.timeline = el('ol', {class: 'flight-phase-flow', id: 'plan-legs', 'aria-label': '운항 단계, 선택하면 해당 시각으로 이동'});
    this.phaseButtons = []; this.phaseProgress = [];
    // A rounded plan boundary can precede the first recorded sample of a leg.
    // Seek the recording, so selecting a phase cannot highlight its predecessor.
    const firstSamples = new Map();
    for (const state of recorded ?? []) if (Number.isInteger(state.leg_index) && Number.isFinite(state.time_s)
      && !firstSamples.has(state.leg_index)) firstSamples.set(state.leg_index, state.time_s);
    for (const [index, leg] of plan.legs.entries()) {
      const seekTime = firstSamples.get(index) ?? leg.start_s;
      const progress = el('i', {class: 'flight-phase-progress'});
      const phase = button(`plan-leg-${index}`, '', () => this.actions.seek?.(seekTime),
        {class: 'flight-phase', 'data-state': 'next', 'data-stage': leg.stage,
          style: `--stage:${STAGE_COLORS[leg.stage] ?? '#a9d7e8'}`,
          'aria-label': `${index + 1}. ${leg.stage_label ?? leg.stage}, ${clock(seekTime)}로 이동`, title: leg.name});
      phase.append(el('span', {class: 'flight-phase-number', text: String(index + 1).padStart(2, '0')}),
        el('strong', {text: STAGE_TITLE[leg.stage] ?? leg.stage_label ?? leg.stage}),
        el('small', {text: clock(leg.duration_s)}), progress);
      this.timeline.append(el('li', {}, phase)); this.phaseButtons.push(phase); this.phaseProgress.push(progress);
    }
    this.scrub = el('input', {type: 'range', id: 'plan-scrub', min: 0, max: Math.max(.1, this.duration), step: .1, value: 0,
      'aria-label': '비행 시각', oninput: () => this.actions.scrub?.(Number(this.scrub.value))});
    const [speedName] = FLIGHT_WORDS.speed;
    this.speedButton = button('plan-rate', speedWord(1), () => {
      if (!this.rateButtons.size) return this.actions.rate?.();
      this.setGroup(this.expanded === 'speed' ? null : 'speed');
    }, {'aria-label':speedName, title:'배속, 오른쪽 클릭으로 ×1',
      'aria-controls':'plan-speeds', 'aria-expanded':'false'});
    this.speedButton.oncontextmenu = this.resetRate.bind(this);
    this.rates = el('div', {class:'flight-rates', id:'plan-speeds', role:'group', 'aria-label':speedName},
      el('span', {text:speedName}));
    this.rateButtons = new Map();
    for (const n of this.actions.speeds ?? []) {
      const rate = button('plan-speed-'+n, speedWord(n), () => {
        this.setGroup(null, true);
        this.actions.setRate?.(n);
      }, {'data-sound':'ui.step'});
      this.rates.append(rate);
      this.rateButtons.set(n, rate);
    }
    this.more = button('plan-more', '더보기', () => this.setGroup(this.expanded === 'tools' ? null : 'tools'),
      {'aria-controls':'plan-tools', 'aria-expanded':'false'});
    const header = el('header',{class:'flight-console-header'},this.vehicle,
      el('div',{class:'flight-console-live'},this.stateText,this.clockText),
      el('div',{class:'flight-scrubber'},this.scrub),
      el('div',{class:'flight-console-primary'},this.playButton,this.speedButton,this.showSteps,this.more,this.collapseButton));
    const transport = el('div', {class: 'flight-console-transport'},
      button('plan-stop', '처음으로', () => this.actions.stop?.(), {icon:'to_start',title: '처음으로 되감고 일시정지'}),
      button('flight-back', '−10초', () => this.actions.skip?.(-10)), button('flight-forward', '+10초', () => this.actions.skip?.(10)));
    // Where the aircraft is seen from and 시야 집중 are the bar's; what is known of the flight is under 데이터 (facts).
    this.source = source;
    if(this.actions.reopen)transport.append(button('flight-reopen','기록 다시 열기',()=>this.actions.reopen(run.run_id),
      {icon:'history',title:'현재 기록을 처음부터 다시 불러오기'}));
    transport.append(this.dismissButton);
    this.tools = el('div', {id:'plan-tools', class:'flight-console-body'}, transport);
    const body = el('div', {class: 'flight-console-body'},
      el('div', {class: 'flight-phase-caption'}, this.stageTag, this.phaseCount),
      this.timeline);
    this.content = el('div', {id: 'flight-console-content', class: 'flight-console-content'}, el('div', {class: 'flight-console-clip'}, body));
    // Minimised, this is one row at the bottom, the same shape the scheduled
    // day's console takes: what an operator presses while watching, and nothing
    // that has to be read.
    this.miniClock = el('span', {id: 'flight-mini-clock', class: 'flight-mini-clock', text: '0:00'});
    this.miniPlay = button('flight-mini-play', '', () => this.actions.toggle?.(), {class: 'flight-mini-icon', icon: 'play', 'aria-label': '재생', title: '재생'});
    this.miniRate = button('flight-mini-rate', speedWord(1), () => this.actions.rate?.(),
      {class: 'flight-mini-rate', title: '누르면 한 단계 빠르게, 오른쪽 버튼은 ×1로'});
    this.miniRate.oncontextmenu = this.resetRate.bind(this);
    const extra = el('div', {class:'flight-mini-tray'},
      button('flight-mini-stop', '', () => this.actions.stop?.(), {class: 'flight-mini-icon', icon: 'to_start', 'aria-label': '처음으로', title: '처음으로'}),
      button('flight-mini-back', '−10초', () => this.actions.skip?.(-10)),
      button('flight-mini-forward', '+10초', () => this.actions.skip?.(10)),
      this.miniRate,
      button('flight-mini-dismiss', '', () => this.actions.dismiss?.(), {class: 'flight-mini-close flight-mini-icon', icon: 'close', 'aria-label': '닫기', title: '닫기'}));
    const summary=el('summary',{text:'재생 도구'});
    const tools=el('details',{class:'flight-mini-tools','data-escape-local':''},summary,extra);
    tools.onfocusout=event=>{if(!tools.contains?.(event.relatedTarget))tools.open=false;};
    this.miniTools=tools;
    this.mini = el('div', {id: 'flight-mini', class: 'flight-mini'},
      this.miniClock, this.miniPlay, tools,
      button('flight-mini-expand', '', () => this.setCollapsed(false), {class: 'flight-collapse flight-mini-icon', icon: 'down', 'aria-label': '펼치기', title: '펼치기'}));
    this.surface.append(this.content,this.rates,this.tools,header,this.mini); this.root.append(this.strip.root,this.surface); this.host.append(this.root);
    mounted.add(this);
    this.document.addEventListener?.('pointerdown', this.dismissGroup, true);
    this.document.addEventListener?.('focusin', this.dismissGroup, true);
    this.root.onkeydown = event => {
      if(event.key!=='Escape')return;
      if(this.collapsed){
        if(tools.open){event.stopPropagation();tools.open=false;summary.focus?.();}
        return;
      }
      event.stopPropagation();
      if(this.expanded)this.setGroup(null,true);else this.setCollapsed(true);
    };
    // Keep the active phase in view when the drawer or viewport changes width,
    // including while paused. No polling or additional animation frame loop.
    const Observer = this.document.defaultView?.ResizeObserver;
    if (Observer) {
      this.resizeObserver = new Observer(() => {
        if (!this.root) return;
        const height = this.surface.getBoundingClientRect?.().height;
        if (height) this.document.body?.style?.setProperty('--flight-console-height', `${Math.ceil(height)}px`);
        this.revealPhase();
      });
      this.resizeObserver.observe(this.surface);
      this.resizeObserver.observe(this.timeline);
    }
    this.setSteps(false);this.setCollapsed(false);
  }

  // The right button on either speed button goes straight back to real time.
  // The browser's own menu is swallowed, or it would open over the map instead.
  resetRate(event) {
    event?.preventDefault?.();
    this.setGroup(null);
    this.actions.resetRate?.();
    return false;
  }
  setGroup(group, restore = false){
    const previous = this.expanded;
    this.expanded = group;
    this.stepsOpen = group === 'steps';
    for (const [key, trigger, panel] of [
      ['speed',this.speedButton,this.rates],['tools',this.more,this.tools],['steps',this.showSteps,this.content],
    ]) {
      attribute(trigger,'aria-expanded',key === group);
      panel.hidden = key !== group;
      if (restore && key === previous) trigger.focus?.();
    }
    if (this.stepsOpen) this.revealPhase();
    if (group === 'speed') this.rateButtons.get(this.currentSpeed)?.focus?.();
    if (group === 'tools') this.tools.querySelector('#plan-stop')?.focus?.();
  }
  setSteps(open){ this.setGroup(open ? 'steps' : null); }
  setCollapsed(collapsed) {
    const focused = this.document.activeElement;
    const inFull = this.content?.contains?.(focused) || focused === this.collapseButton || focused === this.playButton;
    const inMini = this.mini?.contains?.(focused);
    if (collapsed) this.setGroup(null);
    this.collapsed = Boolean(collapsed);
    if (this.miniTools) this.miniTools.open=false;
    attribute(this.root, 'data-collapsed', this.collapsed);
    attribute(this.collapseButton, 'aria-expanded', !this.collapsed);
    attribute(this.collapseButton, 'aria-label', this.collapsed ? '비행 컨트롤 바 펼치기' : '컨트롤 바 최소화');
    if (this.content) {this.content.inert = this.collapsed; attribute(this.content, 'aria-hidden', this.collapsed);}
    if (this.collapsed && inFull) this.mini?.querySelector?.('#flight-mini-expand')?.focus?.();
    if (!this.collapsed && inMini) this.collapseButton.focus?.();
    if (!this.collapsed) this.revealPhase();
  }
  revealPhase() {
    if (this.collapsed) return;
    const item = this.phaseButtons?.[this.phaseIndex];
    if (!item?.getBoundingClientRect || !this.timeline?.scrollTo) return;
    if (this.timeline.scrollWidth <= this.timeline.clientWidth) return;
    const at = item.getBoundingClientRect(), rail = this.timeline.getBoundingClientRect();
    if (at.left < rail.left || at.right > rail.right)
      this.timeline.scrollTo({left: this.timeline.scrollLeft + at.left - rail.left - (rail.width - at.width) / 2, behavior: 'auto'});
  }
  update(sample) {
    if (!this.root || !sample) return;
    const plan = this.plan, charge = plan.legs.find(leg => leg.stage === 'charge');
    const arriving = plan.alighting && charge && sample.time_s >= charge.start_s;
    const boarding = arriving ? plan.alighting : plan.boarding;
    const local = sample.time_s - (arriving ? charge.start_s : 0);
    const completed = boarding?.release_s?.filter((release,i) =>
      local >= release + (boarding.passenger_routes?.[i]?.walk_s ?? boarding.walk_s) + boarding.enter_s).length ?? 0;
    text(this.stageTag, boarding && local >= 0 && local < boarding.duration_s
      ? `승객 ${arriving ? '하차' : '탑승'} ${completed}/${boarding.count}명` : sample.done ? '운항 완료' : sample.stage_label);
    text(this.currentStage, sample.done ? '비행 완료' : STAGE_TITLE[plan.legs[sample.leg_index]?.stage] ?? sample.stage_label);
    attribute(this.stageTag, 'style', `--stage:${sample.color}`);
    const elapsed = clock(sample.time_s), charging = this.charge && !sample.done && sample.time_s >= this.charge.start_s;
    const total = this.charge?.start_s ?? this.duration;
    const time = charging ? `${clock(sample.time_s - this.charge.start_s)} / ${clock(this.duration - total)}`
      : `${clock(Math.min(sample.time_s, total))} / ${clock(total)}`;
    attribute(this.root,'data-elapsed',Math.max(0,Math.round(sample.time_s)));
    attribute(this.root,'data-elapsed-label',elapsed);
    text(this.clockText, time);
    text(this.miniClock, time);
    text(this.phaseCount, `${sample.leg_index + 1} / ${plan.legs.length}`);
    this.scrub.value = String(sample.time_s);
    attribute(this.scrub, 'aria-valuetext', `${clock(sample.time_s)}, ${sample.stage_label ?? ''}`);
    attribute(this.scrub, 'style', `--progress:${clamp(sample.time_s / Math.max(.1, this.duration), 0, 1) * 100}%`);
    const index = sample.leg_index;
    if (this.phaseIndex !== index || this.done !== sample.done) {
      this.phaseIndex = index; this.done = sample.done;
      this.phaseButtons.forEach((button, i) => {
        attribute(button, 'data-state', i < index || sample.done ? 'done' : i === index ? 'now' : 'next');
        if (i === index && !sample.done) attribute(button, 'aria-current', 'step'); else button.removeAttribute('aria-current');
        attribute(this.phaseProgress[i], 'style', `width:${i < index || sample.done ? 100 : 0}%`);
      });
      this.revealPhase();
    }
    this.atStart=sample.time_s<=0;
    this.paintStatus();
    this.paintStrip(sample);
    const leg = plan.legs[index];
    // Time progress, not path fraction (a vertical leg can have zero distance).
    if (leg) attribute(this.phaseProgress[index], 'style', `width:${clamp((sample.time_s - leg.start_s) / Math.max(.001, leg.duration_s), 0, 1) * 100}%`);
  }
  // What is known of this flight, for the page 데이터 of the menu (planning/flight_tiles.js): [name, value] pairs.
  facts() {
    const {plan} = this, totals = plan?.totals ?? {};
    if (!this.root) return [];
    const {departure, arrival, vehicle} = plan, place = end => [end?.name, end?.gate].filter(Boolean).join(' ');
    return [['기체', vehicle?.label ?? vehicle?.id], ['출발', place(departure)], ['도착', place(arrival)],
      ['탑승', `${vehicle?.passengers ?? 0}/${vehicle?.capacity ?? 0}명`],
      ['비행 시간', clock(totals.flight_duration_s)], ['충전 포함', clock(totals.duration_s)],
      ['비행 거리', metres(totals.air_distance_m)], ['소모 전력량', `${(totals.energy_kwh ?? 0).toFixed(1)} kWh`],
      ['기록', this.source]].filter(([, value]) => value && value !== '-');
  }
  // The figures change by themselves too fast to read: four times a second, and at once when the time is moved.
  paintStrip(sample) {
    const now = globalThis.performance?.now?.() ?? 0, stage = `${sample.leg_index}:${Boolean(sample.done)}`;
    if (this.playing && stage === this.stripStage && now - this.stripAt < 250) return;
    this.stripAt = now; this.stripStage = stage;
    const {altitude_m = null} = sample.position ?? {};
    this.strip.paint(flightReadings({altitude_m, speed_mps: sample.speed_mps, battery_pct: sample.battery_pct,
      height_m: heightOverGround({altitude_m, ground_m: this.actions.groundAt?.(sample.position), standing: STANDING.has(sample.stage)})}));
  }
  paintStatus(){
    if(!this.root)return;
    const state=this.done?'done':this.playing?'playing':this.atStart?'ready':'paused';
    if(this.statusKey===state)return;
    this.statusKey=state;
    const label={done:'재생 완료',playing:'재생 중',ready:'재생 준비',paused:'일시정지'}[state];
    text(this.stateText,label);
    attribute(this.root,'data-playback',state);
    attribute(this.miniClock,'title',label);
  }
  transport({playing, speed}) {
    if(!this.root)return;
    this.playing=playing;this.paintStatus();
    // Stopped on its way it is resumed, from its beginning and after its end it is played.
    const label=playing?FLIGHT_WORDS.pause[0]:this.atStart||this.done?'재생':FLIGHT_WORDS.resume[0],icon=playing?'pause':'play';
    iconLabel(this.document,this.playButton,icon,label);attribute(this.playButton, 'aria-pressed', playing);
    attribute(this.playButton, 'title', `${label} (P)`);
    this.currentSpeed = speed;
    for (const [n, button] of this.rateButtons) attribute(button,'aria-pressed',speed === n);
    text(this.speedButton, speedWord(speed));
    iconLabel(this.document,this.miniPlay,icon);attribute(this.miniPlay,'title',label);attribute(this.miniPlay,'aria-label',label);attribute(this.miniPlay,'aria-pressed',playing);
    text(this.miniRate, speedWord(speed));
  }
  destroy() {
    if (mounted.delete(this)) this.document.body?.style?.removeProperty('--flight-console-height');
    this.document.removeEventListener?.('pointerdown', this.dismissGroup, true);
    this.document.removeEventListener?.('focusin', this.dismissGroup, true);
    this.resizeObserver?.disconnect(); this.resizeObserver = null;
    this.root?.remove(); this.root = null; this.plan = null; this.run = null; this.profile = null;
  }
}
