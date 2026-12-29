// User/Application: edit intent -> prepare immutable plan -> execute -> replay.
// Playback consumes recorded states; it does not command a pilot or grant
// traffic clearance. In particular, player pause must never mean airborne hold.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {planReview} from './plan_review.js';
import {clock, readRun, replayable, resolvePlan, sampleRun, totalSeconds} from '../../../../../platform/web/flight_plan.js';
import {FlightControlBar} from '../../../../../platform/web/flight_control_bar.js';
import {FLIGHT_SPEEDS} from '../../../../../platform/web/flight_readouts.js';
export {MODE_LABEL} from '../../../../../platform/web/flight_control_bar.js';

// The player advances on animation frames rather than on a timer: a flight
// stepped ten times a second reads as a stutter however smooth the path is,
// and at ×30 each step would be a jump of half a kilometre. A frame callback
// moves it every frame the map draws instead.
export const SPEEDS = FLIGHT_SPEEDS;
export const DEFAULT_SPEED = 1;
// The one place of the server's flight calculation: how often it is asked for again, how long an answer has to last
// until it is said to be computing, and when the waiting ends.
const PLACE = Object.freeze({again_ms: 600, said_ms: 1500, limit_ms: 180000});
const CLEAR_NOTE = '현재 계획 선택과 재생 제거, 저장된 계획과 실행 기록은 유지';
// The arrivals a departure can actually be flown to, as the server worked out.
export function arrivalsFor(options, departure) {
  const names = new Map((options?.vertiports ?? []).map(item => [item.id, item.name]));
  return (options?.reachable?.[departure] ?? []).map(id => ({id, name: names.get(id) ?? id}));
}

// The first pair the network joins, so the tab opens on something flyable
// instead of asking the operator to hunt for one.
export function firstFlyablePair(options) {
  for (const item of options?.vertiports ?? []) {
    const arrivals = arrivalsFor(options, item.id);
    if (arrivals.length) return {from: item.id, to: arrivals[0].id};
  }
  return null;
}

export class PlanPanel {
  constructor({api, notify = () => {}, document = globalThis.document, onPlan = () => {},
    onSample = () => {}, onFocus = () => {}, onFollow = () => {}, onFocusMode = () => {}, onCockpit = () => {}, onManual = null, onManualStop = () => {}, onDismiss = null, twinBusy = () => null, controlHost = document.body,
    groundHeights = async () => null, groundAt = () => null, deckTop = () => null, demandPanel = null, onReplayReady = null,
    onPickFlightRoute = null, onFlightEndpoints = null,
    departure = () => ({}), waitForScene = null, requireTerrain = false,
    setTimer = globalThis.requestAnimationFrame?.bind(globalThis),
    clearTimer = globalThis.cancelAnimationFrame?.bind(globalThis),
    later = (run, ms) => globalThis.setTimeout(run, ms),
    now = () => (globalThis.performance?.now?.() ?? Date.now())}) {
    Object.assign(this, {api, notify, later, document, onPlan, onSample, onFocus, onFollow, onFocusMode, onCockpit, onManual, onManualStop, onDismiss, twinBusy, groundHeights, groundAt, deckTop,
      demandPanel, onReplayReady, onPickFlightRoute, onFlightEndpoints, departure, waitForScene,requireTerrain,setTimer, clearTimer, now});
    // Whether the camera rides with the aircraft, like tracking a live one.
    this.following = false;
    this.controls = new FlightControlBar({document, host: controlHost, actions: {
      toggle: () => this.toggle(), stop: () => this.stop(), dismiss: () => (this.onDismiss ? this.onDismiss() : this.clearFlight()),
      reopen:api.run?id=>this.openRun(id):null,
      seek: time => {this.pause(); this.seek(time);}, scrub: time => this.seek(time),
      skip: delta => this.seek(this.time + delta),
      speeds:SPEEDS, setRate:value=>this.setSpeed(value),
      rate: () => this.setSpeed(SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length]),
      // One button steps up and wraps; the right one is the way back to real
      // time without stepping round the whole list to find it.
      resetRate: () => this.setSpeed(SPEEDS[0]),
      follow: () => this.setFollowing(!this.following),
      cockpit: () => {this.setFollowing(true);this.onCockpit();},
      focus: () => {const sample = sampleRun(this.recorded, this.time); if (sample) this.onFocus(sample);},
      // Focus mode is a view, not a camera command: it asks to follow first, so
      // that what is left on the empty screen is the aircraft and not the map.
      focusMode: () => {this.setFollowing(true); this.onFocusMode();},
      groundAt: position => this.groundAt(position),
    }});
    this.options = null; this.plan = null; this.body = null; this.ready = Promise.resolve(); this.purpose = null;
    // What the simulation engine produced and the Data Layer kept: the states
    // this panel plays back. It computes nothing about the flight itself.
    this.run = null; this.recorded = null;
    this.time = 0; this.speed = DEFAULT_SPEED; this.timer = null; this.lastTick = null;
    this.requestEpoch = 0;
    this.replayHidden = false;
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}

  // The Simulation top buttons choose single or multi flight. The direct PlanPanel still
  // keeps its two tabs for legacy callers; selecting a button only changes
  // the editor and never treats that choice as an execution command.
  setPurpose(purpose) {
    if (!['single', 'multi', 'example', 'custom'].includes(purpose)) return false;
    this.purpose = purpose;
    this.activeTab = purpose === 'single' ? 'single' : 'multi';
    if (this.demandPanel) this.demandPanel.viewMode = purpose === 'example' ? 'example' : 'custom';
    return true;
  }

  render(body) {
    this.releaseRouteMap();
    this.leavePendingSave();
    if (this.formSlot?.querySelector('[name=from_vertiport]')) this.draft = this.values();
    this.body = body;
    body.textContent = '';
    this.stepNodes=null;this.reverseButton=null;this.routeButton=null;this.guidance=null;
    this.error = this.el('p', {class: 'sim-error', role: 'alert', id: 'plan-error'});
    this.formSlot = this.el('div', {id: 'plan-form-slot'});
    this.formSlot.oninput = this.formSlot.onchange = () => this.invalidatePrepared();
    this.reviewSlot = this.el('div', {id: 'plan-review-slot', 'aria-live': 'polite'});
    this.monitorSlot = this.el('div', {id: 'plan-monitor-slot'});
    this.progress=this.el('p',{id:'plan-progress',role:'status',text:this.progressText??''});
    this.history=this.el('div',{id:'plan-history'});
    this.paintHistory();
    // What cancelling keeps is said on hover; the line under the button only reports what was done.
    this.clearButton = this.el('button', {type: 'button', id: 'plan-clear', class: 'plan-clear', title: CLEAR_NOTE,
      text: '비행 닫기', onclick: () => this.clearFlight(), disabled: true});
    this.clearNote = this.el('p', {id: 'plan-clear-note', class: 'route-note', role: 'status',
      text: this.clearMessage ?? ''});
    this.single = this.el('div', {id: 'plan-single', role: 'tabpanel', 'aria-labelledby': 'plan-tab-single'});
    // The multi-flight tab is a setup, not a form: which vertiports, how much
    // demand between which of them, when the day runs, which seed and what
    // stands on the decks. Generating the flights from it is asked for; this
    // page neither works them out nor plays them back.
    this.demandSlot = this.el('div', {id: 'demand-slot'});
    this.multi = this.el('div', {id: 'plan-multi', role: 'tabpanel', 'aria-labelledby': 'plan-tab-multi'},
      ...(this.purpose ? [] : [this.el('h3', {class: 'sim-heading', text: '다수 비행 설정'})]),
      this.demandPanel ? this.demandSlot : this.el('p', {class: 'sim-empty',
        title: '비행 계획에서 기체 한 대의 경로를 설정할 수 있습니다.', text: '다수 비행 준비 중'}));
    const tabs = this.el('div', {class: 'plan-tabs', role: 'tablist', 'aria-label': '비행 계획 유형'});
    this.tabs = ['single', 'multi'].map((id, i) => this.el('button', {type: 'button', role: 'tab',
      id: `plan-tab-${id}`, 'aria-controls': `plan-${id}`,
      text: i ? (this.demandPanel ? '다수 비행' : '다수 비행 (준비 중)') : '단일 비행',
      onclick: () => this.selectTab(id)}));
    tabs.append(...this.tabs);
    if (this.purpose) tabs.hidden = true;
    const hint = this.purpose ? null : this.el('p', {class: 'sim-empty', id: 'plan-hint',
      title: '자동 비행은 비행 기록 재생, 수동 비행은 실시간 수동 조작', text: '계획 저장과 검토 후 실행'});
    this.single.append(...(hint ? [hint] : []),
      this.formSlot, this.error,
      ...(this.purpose ? [this.el('div', {class: 'plan-playback-actions'}, this.monitorSlot, this.history)]
        : [this.monitorSlot, this.history]),
      this.el('div', {class: 'plan-clear-actions'}, this.clearButton, this.clearNote));
    body.append(tabs, this.single, this.multi);
    this.selectTab(this.activeTab ?? 'single');
    // The multi-flight page owns its own data. Fetching the single-flight catalogue
    // there also invalidated the saved single plan when switching back and forth.
    this.ready = this.purpose && this.activeTab === 'multi'
      ? Promise.resolve(this.demandPanel?.ready) : this.load(body);
    return this.ready;
  }
  selectTab(id) {
    this.activeTab = id;
    this.single.hidden = id !== 'single'; this.multi.hidden = id !== 'multi';
    this.tabs.forEach((tab, i) => tab.setAttribute('aria-selected', String((i === 0) === (id === 'single'))));
    // The multi-flight setup draws on the map while it is open; leaving it
    // takes that back rather than leaving a network hanging over the globe.
    if (this.demandPanel) {
      if (id === 'multi') this.demandPanel.render(this.demandSlot);
      else this.demandPanel.deactivate();
    }
    if(id==='single')this.previewEndpoints();else this.releaseRouteMap();
    // The detached replay controls remain usable in other editing tabs.
  }
  async load(body) {
    const slot = this.formSlot;
    slot.textContent = '';
    slot.append(this.el('p', {class: 'plan-loading', role: 'status', text: '기체와 항로를 불러오는 중…'}));
    let options;
    try {
      options = await this.api.options();
    } catch {
      if (this.destroyed || this.body !== body || this.formSlot !== slot) return;
      slot.textContent = '';
      slot.append(this.el('p', {role: 'alert', text: '기체와 항로를 불러오지 못했습니다.'}),
        this.el('button', {type: 'button', text: '다시 시도', onclick: () => {this.ready = this.load(body);}}));
      this.notify('error', '비행 계획 정보 불러오기 실패');
      return;
    }
    if (this.destroyed || this.body !== body || this.formSlot !== slot) return;
    this.options = options;
    this.drawForm();
    // A plan already made survives a tab switch, so the monitor comes back with it.
    if (this.recorded&&!this.building) this.drawMonitorLink();
  }
  // Closing an editor is not stopping the independent flight replay.
  leavePendingSave(){
    if(!this.preparing)return;
    // The immutable plan may still be saved. Never apply its late answer to a different editor.
    ++this.requestEpoch;this.preparing=false;this.describe('');
  }
  deactivate() {
    this.releaseRouteMap();
    this.leavePendingSave();
    if (this.formSlot?.querySelector('[name=from_vertiport]')) this.draft = this.values();
    this.demandPanel?.deactivate();
    this.body = null;
  }

  // ---- choosing the flight ---------------------------------------------
  drawForm() {
    const options = this.options;
    const places = options?.vertiports ?? [];
    const pair = firstFlyablePair(options);
    this.formSlot.textContent = '';
    if (!pair) {
      // An empty state in a few words; where to make a pair is said on hover.
      this.formSlot.append(this.el('p', {class: 'sim-empty', id: 'plan-no-pair',
        title: '출발지와 도착지의 이착륙장을 항로로 연결하세요.', text: '운항 설계에서 두 버티포트를 잇는 항로를 먼저 만들어 주세요.'}));
      return;
    }
    const select = (label, name, items, value, onchange) => {
      const node = this.el('select', {name, id: `plan-${name}`, onchange});
      for (const item of items) node.append(this.el('option', {value: item.id, text: item.name ?? item.id,
        selected: item.id === value ? '' : undefined}));
      node.value = value;
      return this.el('label', {for: `plan-${name}`}, this.el('span', {text: label}), node);
    };
    const departures = places.filter(item => arrivalsFor(options, item.id).length);
    this.fromField = select('출발지', 'from_vertiport', departures, pair.from, () => this.syncArrivals());
    this.toSlot = this.el('div', {id: 'plan-to-slot'});
    const number = (label, name, props) => this.el('label', {for: `plan-${name}`},
      this.el('span', {text: label}), this.el('input', {name, id: `plan-${name}`, type: 'number', ...props}));
    const defaults = options.defaults ?? {};
    const capacity = options.aircraft?.[0]?.passenger_capacity ?? 4;
    const models = options.visual_models ?? [{id: 'projectairsim_airtaxi', name: 'AirTaxi', note: '기준 기체'}];
    const selected = models.some(m => m.id === this.draft?.visual_asset_id) ? this.draft.visual_asset_id : models[0].id;
    this.modelPreview = this.el('div', {class: 'plan-model-preview', id: 'plan-model-preview'});
    const modelField = select('비행할 기체', 'visual_asset_id', models, selected, () => this.showModel());
    this.passengerField = number('탑승객', 'passengers', {min: '0', max: String(capacity), step: '1',
      value: String(this.draft?.passengers ?? defaults.passengers ?? 3)});
    const section = (title, ...children) => this.el('section', {class: 'plan-section', 'aria-label': title}, ...children);
    // The next action explains what changes when switching to manual control.
    const phases=['조건 입력','계획 검토','비행 보기'];
    this.stepNodes=phases.map((text,index)=>this.el('li',{},
      this.el('b',{'aria-hidden':'true',text:String(index+1)}),this.el('span',{text})));
    this.guidance=this.el('p',{id:'plan-guidance',class:'route-note'});
    this.reverseButton=this.el('button',{type:'button',id:'plan-reverse',class:'plan-reverse',
      'aria-label':'출발지와 도착지 바꾸기',onclick:()=>this.reverseRoute()},iconNode(this.document,'swap',{size:18}));
    if (this.onPickFlightRoute) {
      this.routeButton=this.el('button',{type:'button',id:'plan-pick-route',onclick:()=>this.pickFlightRoute()},
        iconNode(this.document,'focus',{size:15}),this.el('span',{text:'지도에서 두 곳 선택'}));
    }
    const controlField = select('조종 방식', 'control_mode', [{id:'autopilot',name:'자동 비행'},{id:'manual',name:'수동 비행'}], this.controlMode??'autopilot',()=>{this.controlMode=this.formSlot.querySelector('[name=control_mode]').value;this.invalidatePrepared();});
    controlField.title = '수동: Z/X 고정익과 멀티로터, W/S 출력 증가와 감소, Q/E 요잉, 방향키 조종\n고정익 모드는 운용 설정의 순항 속도 기준으로 레버가 목표 속도 조절, 피치로 상승과 하강 조절\nAP는 계획의 구간 속도 추종\nX를 누르면 감속하며 수직 모드 복귀\n평면 지면 접촉만 지원, 건물 충돌 판정 없음';
    this.formSlot.append(
      this.el('ol',{id:'plan-steps',class:'plan-steps','aria-label':'비행 계획 단계'},...this.stepNodes),
      section('기체와 조작 모드', this.el('div', {class: 'sim-row'}, modelField, controlField), this.modelPreview),
      section('비행 경로', this.el('div', {class: 'sim-row plan-route'}, this.fromField, this.reverseButton, this.toSlot), this.routeButton),
      section('탑승 및 에너지',
      this.el('div', {class: 'sim-row'},
        this.passengerField,
        number('출발 배터리 (%)', 'battery_start_pct', {min: '0', max: '100', step: '1', value: String(this.draft?.battery_start_pct ?? defaults.battery_start_pct ?? 100)}))),
      this.guidance,this.progress,this.reviewSlot,
      this.el('div', {class: 'sim-actions'},
        this.el('button', {type: 'button', id: 'plan-prepare', text: '계획 확인',
          onclick: () => this.changeReview()}),
        this.el('button', {type: 'button', id: 'plan-build', 'aria-describedby':'plan-guidance', text: '저장된 계획 실행',
          onclick: () => void this.build()})));
    if (departures.some(p => p.id === this.draft?.from_vertiport)) this.fromField.querySelector('select').value = this.draft.from_vertiport;
    this.syncArrivals();
    const arrival = this.toSlot.querySelector('select');
    if (arrivalsFor(options, this.fromField.querySelector('select').value).some(p => p.id === this.draft?.to_vertiport)) arrival.value = this.draft.to_vertiport;
    this.showModel();
    this.invalidatePrepared();
  }
  setAssets(catalog) {
    this.visualAssets = new Map((catalog?.assets ?? []).map(asset => [asset.asset_id, asset]));
    if (this.options && this.formSlot?.querySelector('[name=visual_asset_id]')) this.showModel();
  }
  showModel() {
    const id = this.formSlot.querySelector('[name=visual_asset_id]')?.value;
    const model = this.options.visual_models?.find(m => m.id === id) ?? {id: 'projectairsim_airtaxi', name: 'AirTaxi', note: '기준 기체'};
    const capacity = model.passenger_capacity ?? this.options.aircraft?.[0]?.passenger_capacity ?? 4;
    const passengers = this.passengerField.querySelector('input');
    passengers.max = String(capacity);
    if (Number(passengers.value) > capacity) passengers.value = String(capacity);
    this.passengerField.querySelector('span').textContent = `탑승객 (최대 ${capacity}명)`;
    this.modelPreview.textContent = '';
    // Share the library's versioned current-model portrait, never a guessed
    // legacy thumbnail filename. Late catalog arrival refreshes this preview.
    const thumbnail = model.electric_design ? model.preview_url : this.visualAssets?.get(model.id)?.thumbnail;
    if (thumbnail) this.modelPreview.append(this.el('img', {src: thumbnail, alt: model.name, loading: 'lazy', decoding: 'async'}));
    const description = this.el('div', {}, this.el('strong', {text: model.name}), this.el('p', {text: model.note ?? ''}));
    const flight = model.flight_model;
    if (flight) {
      const shared = model.dynamics_asset_id && model.dynamics_asset_id !== model.id;
      const parts = [flight.label, Number.isInteger(flight.rotor_count) && `로터 ${flight.rotor_count}개`,
        `틸트 구동기 ${flight.tilt_count}개`, '속도는 운용 설정 적용'];
      const version = flight.package_version ? `, 모델 ${flight.package_version}` : '';
      description.append(this.el('details', {class:'plan-specs'},
        this.el('summary',{text:shared ? '대표 기체 동역학 적용' : '기체 사양 보기'}),
        this.el('p', {class: 'plan-dynamics-note', text: parts.filter(Boolean).join(', ')}),
        this.el('small', {text: `제어기 ${flight.controller_id}${version}`})));
    }
    this.modelPreview.append(description);
  }
  // The arrivals depend on the departure, so they are redrawn with it.
  syncArrivals() {
    const from = this.formSlot?.querySelector('[name=from_vertiport]')?.value;
    const arrivals = arrivalsFor(this.options, from);
    const previous = this.toSlot?.querySelector('[name=to_vertiport]')?.value;
    const chosen = arrivals.some(item => item.id === previous) ? previous : arrivals[0]?.id;
    this.toSlot.textContent = '';
    const node = this.el('select', {name: 'to_vertiport', id: 'plan-to_vertiport'});
    for (const item of arrivals) node.append(this.el('option', {value: item.id, text: item.name,
      selected: item.id === chosen ? '' : undefined}));
    node.value = chosen ?? '';
    this.toSlot.append(this.el('label', {}, this.el('span', {text: '도착지'}), node));
  }
  // Only the open editor marks its endpoints. Displaying a recorded flight
  // restores its own path, independently of changes to the form.
  previewEndpoints(){
    if(!this.onFlightEndpoints)return;
    const active=this.body && !this.destroyed && this.activeTab==='single'
      && !this.building && !this.displayedPlan;
    const from=active && this.formSlot?.querySelector('[name=from_vertiport]')?.value;
    const to=active && this.formSlot?.querySelector('[name=to_vertiport]')?.value;
    if(from && to)this.onFlightEndpoints({from,to});
    else if(this.showingEndpoints)this.onFlightEndpoints(null);
    this.showingEndpoints=Boolean(from && to);
  }
  releaseRouteMap(){
    if(this.mapPick){
      this.mapPick=null;
      this.onPickFlightRoute?.(null);
    }
    if(this.showingEndpoints)this.onFlightEndpoints?.(null);
    this.showingEndpoints=false;
  }
  pickFlightRoute(){
    if(!this.onPickFlightRoute || !this.routeButton || this.routeButton.disabled || this.mapPick)return;
    // The first pick is provisional. The selects and any reviewed plan are
    // changed together, only after the second endpoint has been validated.
    const title='출발지를 선택하세요.';
    let origin=null;
    const request={
      title,
      pick:id=>{
        if(this.mapPick!==request || !this.body || this.destroyed)return null;
        const site=this.options.vertiports.find(p=>p.id===id);
        if(!origin || id===origin.id){
          if(!site || !arrivalsFor(this.options,id).length)return '여기서는 출발할 수 없습니다. 다른 곳을 선택하세요.';
          origin=origin ? null : site;
          this.onFlightEndpoints?.({from:origin?.id??null,to:null});
          return origin ? `${origin.name||origin.id} 출발, 도착지 선택` : title;
        }
        if(!site || !arrivalsFor(this.options,origin.id).some(p=>p.id===id))
          return '연결된 항로가 없습니다. 다른 도착지를 선택하세요.';
        this.fromField.querySelector('select').value=origin.id;
        this.syncArrivals();
        this.toSlot.querySelector('select').value=id;
        this.invalidatePrepared();
        return null;
      },
      finish:()=>{
        if(this.mapPick!==request)return;
        this.mapPick=null;
        this.previewEndpoints();
      },
      restore:()=>this.routeButton?.focus?.({preventScroll:true}),
    };
    this.mapPick=request;
    this.onFlightEndpoints?.({from:null,to:null});
    if(!this.onPickFlightRoute(request)){
      request.finish();
      this.error.textContent='지도에서 버티포트를 표시하거나 목록에서 선택하세요.';
    }else this.error.textContent='';
  }
  canReverse(){
    const from=this.fromField?.querySelector('select')?.value,to=this.toSlot?.querySelector('select')?.value;
    return Boolean(from&&to&&from!==to&&this.options?.reachable?.[to]?.includes(from)
      &&this.options?.vertiports?.some(place=>place.id===to));
  }
  reverseRoute(){
    if(this.preparing||this.building||!this.reverseButton||!this.canReverse())return;
    const departure=this.fromField.querySelector('select'),from=departure.value;
    departure.value=this.toSlot.querySelector('select').value;
    this.syncArrivals();
    this.toSlot.querySelector('select').value=from;
    this.invalidatePrepared();
  }
  values() {
    const read = name => this.formSlot?.querySelector(`[name=${name}]`)?.value;
    return {...this.departure(),...(this.controlMode==='manual'?{control_mode:'manual'}:{}),from_vertiport: read('from_vertiport'), to_vertiport: read('to_vertiport'),
      passengers: Number(read('passengers')), battery_start_pct: Number(read('battery_start_pct')),
      ...(this.options?.visual_models ? {visual_asset_id: read('visual_asset_id')} : {})};
  }
  invalidatePrepared() {
    if (this.prepared && this.preparedValues !== JSON.stringify(this.values())) {
      this.prepared=null;this.retry=null;
      if(this.building){
        ++this.requestEpoch;this.pendingScene?.abort();this.building=false;
        this.cancelStaged();
      }
      this.describe('');
      this.error.textContent='입력이 변경됐습니다. 현재 값으로 다시 저장하세요.';
    }
    this.showPreparation();
  }
  describe(message){
    this.progressText=message;
    if(this.progress)this.progress.textContent=message;
  }
  validateInputs(){
    for(const [name,label] of [['passengers','탑승객 수'],['battery_start_pct','출발 배터리']]){
      const field=this.formSlot.querySelector(`[name=${name}]`);
      const value=Number(field?.value);
      if(field?.value!==''&&Number.isInteger(value)&&value>=0&&value<=Number(field?.max||field?.getAttribute?.('max')||100))continue;
      this.error.textContent=label+' 입력 범위를 확인하세요.';
      field?.focus?.();return false;
    }
    return true;
  }
  changeReview(){
    if(this.preparing||this.building)return;
    if(!this.prepared){void this.prepare();return;}
    this.invalidatePrepared();
    if(!this.prepared)return;
    this.editingPrepared=!this.editingPrepared;
    this.describe(this.editingPrepared?'':'저장 완료. 계획을 검토하세요.');
    this.showPreparation();
    if(this.editingPrepared){
      this.formSlot.querySelector('[name=visual_asset_id]')?.focus?.({preventScroll:true});
      this.formSlot.scrollIntoView?.({block:'start'});
    }else this.reviewSlot.querySelector('.plan-review')?.focus?.({preventScroll:true});
  }
  reviewedRun(){
    if(!this.prepared?.plan_id||!this.recorded||this.controlMode==='manual')return null;
    return this.run?.summary?.execution?.plan_id===this.prepared.plan_id?this.run:null;
  }
  showSteps(){
    if(!this.stepNodes)return;
    this.previewEndpoints();
    if(this.routeButton){
      this.routeButton.disabled=Boolean(this.preparing||this.building||this.displayedPlan);
      this.routeButton.title=this.displayedPlan?'비행을 닫은 후 지도에서 경로를 선택할 수 있습니다.':'';
    }
    const manual=this.controlMode==='manual';
    const done=this.reviewedRun();
    const active=this.editingPrepared?0:this.building||this.retry||done?2:this.prepared?1:0;
    this.stepNodes.forEach((node,i)=>{
      if(i===active)node.setAttribute('aria-current','step');
      else node.removeAttribute('aria-current');
      node.setAttribute('data-complete',String(i<active));
    });
    this.stepNodes[2].querySelector('span').textContent=manual?'수동 조종':'비행 보기';
    const reversible=this.canReverse();
    this.reverseButton.disabled=Boolean(!reversible||this.preparing||this.building);
    this.reverseButton.title=reversible?'출발지와 도착지 바꾸기':'반대 방향으로 연결된 항로가 없습니다.';
    this.guidance.textContent=this.retry?'저장된 기록을 다시 확인합니다. 비행을 다시 계산하지 않습니다.':
      manual?'경로를 확인하고 조종석에서 직접 조종하세요.':'비행을 계산하면 첫 장면에서 재생할 수 있습니다.';
  }
  showPreparation() {
    if(!this.prepared)this.editingPrepared=false;
    const reviewing=Boolean(this.prepared&&!this.editingPrepared);
    const result=reviewing?this.reviewedRun():null;
    this.showSteps();
    const prepare = this.formSlot?.querySelector('#plan-prepare');
    const execute = this.formSlot?.querySelector('#plan-build');
    this.formSlot?.setAttribute('data-reviewing',String(reviewing));
    if (prepare) {
      prepare.disabled = Boolean(this.preparing || this.building);
      prepare.textContent=this.preparing?'계획 저장 중…':reviewing?'조건 수정':this.editingPrepared?'검토로 돌아가기':'계획 확인';
    }
    if (execute) {
      execute.hidden = !reviewing && !this.retry && !this.building;
      execute.disabled = Boolean(!this.prepared&&!this.retry || this.preparing || this.building||this.editingPrepared);
      execute.textContent = this.building ? '준비 중…' : this.retry?.planId?'기록 확인':this.retry?'장면 다시 열기':this.controlMode==='manual'?'수동 비행 시작':result?'다시 계산':'비행 계산';
      execute.title = this.retry?'저장된 기록으로 다시 열기':result?'같은 계획으로 새 비행 기록을 만듭니다.':this.prepared?this.guidance?.textContent:'계획 저장 후 실행, 입력을 바꾸면 다시 저장';}
    if (this.clearButton) this.clearButton.disabled = !(this.prepared || this.plan || this.preparing || this.building);
    if (!this.reviewSlot||!prepare) return;
    const resultId=result?.run_id??'';
    if(reviewing&&this.reviewSlot.dataset.planId===this.prepared.plan_id&&
      this.reviewSlot.dataset.resultId===resultId&&this.reviewSlot.children.length)return;
    this.reviewSlot.textContent = '';
    if (!reviewing) return;
    this.reviewSlot.dataset.planId=this.prepared.plan_id;
    this.reviewSlot.dataset.resultId=resultId;
    const {plan, plan_id} = this.prepared;
    if(plan.control_mode==='manual'){
      this.reviewSlot.append(this.el('section',{class:'plan-section plan-review'},this.el('h3',{text:'수동 비행 계획',title:'지상은 방향키 저속 이동(최대 1.5m/s), 공중은 완만한 자세 조종\n수직 비행은 스로틀 10%에서 감속 후 고도 유지, 7~10%에서 하강, 10~13%에서 상승\n0%는 모터 정지\n고정익은 출발면 15m 위에서 가속 후 전환\n창 전환 중에는 입력 보호, 복귀하면 자동 재개, 배터리 부족은 기록만'}),this.el('p',{text:`${plan.departure?.name??''} ${plan.departure?.gate??''} 배치, 조종석 진입, 항로 참고용`}),this.el('small',{class:'plan-source',text:`계획 ID: ${plan_id}`})));
      return;
    }
    this.reviewSlot.append(planReview(this.document,this.prepared,result));
  }
  async prepare() {
    if (this.destroyed || this.preparing || this.building) return;
    if(!this.validateInputs())return;
    this.retry=null;this.describe('입력 확인 완료, 계획 저장 중');
    const epoch = this.requestEpoch;
    this.clearMessage = null;
    if (this.clearNote) this.clearNote.textContent = '';
    const values = this.values(), signature = JSON.stringify(values);
    this.preparing = true; this.prepared = null; this.error.textContent = ''; this.showPreparation();
    try {
      const answer = await this.api.prepare(values);
      if (this.destroyed || epoch !== this.requestEpoch) return;
      if (!answer?.plan_id || !answer?.plan) throw new Error('invalid prepared plan');
      if (JSON.stringify(this.values()) !== signature) {
        this.error.textContent = '저장 중 입력 변경, 현재 입력으로 다시 저장 필요';
        return;
      }
      this.prepared = answer; this.preparedValues = signature;
      this.describe('저장 완료. 계획을 검토하세요.');
    } catch (failure) {
      if (this.destroyed || epoch !== this.requestEpoch) return;
      this.error.textContent = failure?.data?.message ?? '계획 저장 실패';
    } finally {
      if (!this.destroyed && epoch === this.requestEpoch) {
        this.preparing=false;
        if(!this.prepared)this.describe('');
        this.showPreparation();
        if(this.prepared&&this.body&&this.activeTab==='single'){
          this.reviewSlot?.querySelector('.plan-review')?.focus?.({preventScroll:true});
          this.formSlot?.querySelector('#plan-build')?.scrollIntoView?.({block:'nearest'});
        }
      }
    }
  }
  async build() {
    if (this.destroyed || this.building || this.preparing || this.editingPrepared) return;
    // One globe, one clock, one fleet. A whole day already driving them and a
    // single flight starting beside it is two sets of aircraft on one map --
    // refused by name here rather than allowed to start and then fight for the
    // screen. The manual side is refused by the server as well; this is so the
    // answer arrives before anything is built.
    const busy = this.twinBusy?.();
    if (busy) {this.error.textContent = busy; return;}
    this.invalidatePrepared();
    if(this.retry)return this.execute(this.retry);
    if (!this.prepared) {this.error.textContent = '먼저 비행 계획을 확인하세요.'; return;}
    if(this.controlMode==='manual')return this.seat();
    return this.execute({create:this.prepared.plan_id});
  }

  // The pilot's seat in the saved plan's aircraft, at its gate. True once the cockpit is entered, false when it
  // could not be (the reason is in the error line), nothing when another request took its place meanwhile.
  async seat() {
    this.pause();this.onManualStop();this.manualSample=null;this.building=true;this.showPreparation();
    const manualEpoch=this.requestEpoch;
    const current=()=>!this.destroyed&&manualEpoch===this.requestEpoch;
    try{
      this.stage?.('terrain');
      const resolved=await resolvePlan(this.prepared.plan,{groundHeights:this.groundHeights,deckTop:this.deckTop});
      if(!current())return;
      if(!this.onManual)throw new Error('수동 실행 연결 없음');
      this.plan=resolved;this.recorded=null;if(this.controls.root)this.controls.root.hidden=true;this.onPlan(resolved);
      this.stage?.('scene');
      const result=await this.onManual({plan_id:this.prepared.plan_id,plan:resolved});
      if(!current())return;
      this.run={run_id:result.run_id};
      return true;
    }catch(error){
      if(!current())return;
      this.error.textContent=error.message;this.onManualStop();
      return false;
    }finally{if(current()){this.building=false;this.showPreparation();}}
  }

  // 계획 비행 from the flight desk (2026-12-17): the plan is saved, flown (or the pilot seated) and stood on the
  // map in one pass, with no review asked for in between. `request` is what the form would have read; `onStage`
  // hears how far it is ('plan', 'fly', 'record', 'terrain', 'scene'). Answers once the flight is on the map and
  // throws with the reason when it is not. A cancelled launch throws too, with `cancelled` set.
  async launch(request,{onStage=()=>{}}={}) {
    const stopped=()=>Object.assign(Error('비행 준비 취소'),{cancelled:true});
    if(this.destroyed)throw stopped();
    if(this.preparing||this.building)throw Error('다른 비행 준비 중');
    const busy=this.twinBusy?.();
    if(busy)throw Error(busy);
    this.error??=this.el('p');
    this.pause();this.onManualStop();
    // A recording put aside gives its place to this flight. The map is often ready before the plan and would bring it back.
    if(this.replayHidden)this.plan=this.run=this.recorded=null;
    const epoch=++this.requestEpoch;
    const manual=request?.control_mode==='manual';
    this.controlMode=manual?'manual':'autopilot';
    this.retry=null;this.prepared=null;this.preparedValues=null;this.error.textContent='';
    this.clearMessage=null;
    this.stage=onStage;
    try{
      onStage('plan');
      this.preparing=true;
      let answer;
      try{answer=await this.api.prepare({...this.departure(),...request,...(manual?{control_mode:'manual'}:{})});}
      catch(failure){
        if(this.destroyed||epoch!==this.requestEpoch)throw stopped();
        throw Error(failure?.data?.message??'비행 계획 저장 실패');
      }finally{if(epoch===this.requestEpoch)this.preparing=false;}
      if(this.destroyed||epoch!==this.requestEpoch)throw stopped();
      if(!answer?.plan_id||!answer?.plan)throw Error('비행 계획 응답 오류');
      this.prepared=answer;
      let shown=manual?await this.seat():await this.execute({create:answer.plan_id});
      // The first drawing of an aircraft can outlast the scene's wait. The saved record is stood on the map once
      // more before giving up; nothing is computed again.
      if(shown===false&&!manual&&this.retry?.runId){
        this.error.textContent='';
        shown=await this.execute(this.retry);
      }
      if(shown===undefined)throw stopped();
      if(!shown||(!manual&&this.replayHidden))throw Error(this.error.textContent||'비행 화면 열기 실패');
      return {plan:this.plan,run:this.run};
    }finally{if(this.stage===onStage)this.stage=null;}
  }

  // One saved plan has a unique ID. A lost response is looked up by that ID,
  // never by "latest", which could be a different user's flight.
  async recover(planId,signal) {
    // A disconnected POST keeps running on the server. Only read the exact
    // prepared plan, and stop on navigation, ambiguity or a bounded wait.
    for(let n=0;n<=20;n++){
      signal.throwIfAborted();
      const {runs}=await this.api.runs(signal);
      const matches=runs.filter(r=>r.summary?.execution?.plan_id===planId);
      if(matches.length===1)return matches[0].run_id;
      if(matches.length>1)throw Error('같은 계획의 기록 여러 건, 비행 기록에서 선택');
      if(n<20)await this.waitForRun(signal);
    }
    throw Error('완료된 기록 없음, 잠시 후 비행 기록에서 확인');
  }

  waitForRun(signal){
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const stop=()=>{clearTimeout(timer);reject(signal.reason);};
      const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},2000);
      signal.addEventListener('abort',stop,{once:true});
    });
  }

  async readRecord(runId){
    const [data,series]=await Promise.all([this.api.run(runId),this.api.states(runId)]);
    if(data?.run?.run_id!==runId||series?.run_id!==runId)throw Error('요청한 기록과 다른 응답');
    return {...data,states:series.states};
  }

  // 다시 보기 (2026-12-26): a stored record stood on the map under the caller's cover. Answers when it is there and
  // throws with the reason when it is not, as launch() does.
  async replay(runId,{onStage=()=>{}}={}) {
    const stopped=()=>Object.assign(Error('기록 열기 취소'),{cancelled:true});
    if(this.destroyed)throw stopped();
    if(this.preparing||this.building)throw Error('다른 비행 준비 중');
    const busy=this.twinBusy?.();
    if(busy)throw Error(busy);
    this.error??=this.el('p');
    this.controlMode='autopilot';this.prepared=null;this.preparedValues=null;this.clearMessage=null;
    this.stage=onStage;
    try{
      const shown=await this.execute({runId},{archive:true});
      if(shown===undefined)throw stopped();
      if(!shown||this.replayHidden)throw Error(this.error.textContent||'기록 화면 열기 실패');
      return {plan:this.plan,run:this.run};
    }finally{if(this.stage===onStage)this.stage=null;}
  }

  openRun(runId) {
    if(!runId||this.building||this.preparing||this.destroyed)return;
    const busy=this.twinBusy?.();
    if(busy){this.error.textContent=busy;return;}
    return this.execute({runId},{archive:true});
  }

  paintHistory(){
    if(!this.api.run||!this.history)return;
    const box=this.history;
    box.textContent='';
    const button=(id,text,onclick)=>this.el('button',{type:'button',id,text,onclick});
    const rows=this.el('div',{class:'plan-history-rows'});
    const toggle=button('plan-runs','운항 기록',async()=>{
      if(rows.childElementCount){rows.textContent='';toggle.setAttribute('aria-expanded','false');return;}
      toggle.disabled=true;toggle.setAttribute('aria-expanded','true');
      try{
        const {runs}=await this.api.runs();
        if(this.history!==box||this.destroyed)return;
        const batch=runs.filter(replayable);
        if(!batch.length)rows.textContent='저장된 자동 비행 기록 없음';
        else for(const run of batch){
          const item=button('plan-open-'+run.run_id,run.label||run.run_id,()=>this.openRun(run.run_id));
          item.append(this.el('small',{text:run.run_id}));rows.append(item);
        }
      }catch{if(this.history===box)rows.textContent='기록 목록 읽기 실패, 다시 시도';}
      finally{toggle.disabled=false;}
    });
    toggle.setAttribute('aria-expanded','false');if(!this.purpose)box.append(toggle);
    if(this.lastRunId){
      const last=this.lastRunId;
      const reopen=button('plan-reopen','마지막 기록 다시 열기',()=>this.openRun(last));
      reopen.title=last;box.append(reopen);
    }
    if(!this.purpose)box.append(rows);
  }

  cancelStaged(){
    if(!this.staging)return;
    this.staging=false;this.setFollowing(false);
    this.plan=this.run=this.recorded=null;this.time=0;this.controls.destroy();
    this.onPlan(null);
  }

  get displayedPlan() {
    return this.replayHidden && this.recorded ? null : this.plan;
  }

  // A recording belongs to one task. Leaving the editor for the map is fine,
  // but switching to scheduling or reporting releases the map and the clock.
  async setReplayVisible(visible) {
    if (this.destroyed || this.replayHidden === !visible) return;
    if (visible && this.twinBusy?.()) return;
    this.replayHidden = !visible;
    if (!this.recorded) return;
    if (!visible) {
      this.pause();
      if (this.staging) {
        ++this.requestEpoch;
        this.pendingScene?.abort();
        this.staging = this.building = false;
      }
      if (this.following) this.onFollow(null);
      this.controls.destroy();
      this.onPlan(null);
      return;
    }
    if (this.building) return;
    const epoch=++this.requestEpoch;
    this.building=true;
    this.pendingScene=new AbortController();
    this.describe('기체 표시 준비 중');
    try {
      await this.presentRecording(this.pendingScene.signal);
      if (this.destroyed || epoch !== this.requestEpoch) return;
      this.describe('재생 준비 완료');
    } catch (error) {
      if (this.destroyed || epoch !== this.requestEpoch) return;
      this.replayHidden=true;
      this.staging=false;
      this.onFollow(null);
      this.onPlan(null);
      this.describe('저장 기록 유지');
      if (this.error) this.error.textContent=error.message;
      this.notify('warning',error.message);
    } finally {
      if (epoch === this.requestEpoch) {
        this.building=false;this.pendingScene=null;
        this.showPreparation();
      }
    }
  }

  async presentRecording(signal) {
    this.staging=true;
    this.onPlan(this.plan);
    if (this.waitForScene) {
      const sample=sampleRun(this.recorded,this.time);
      this.onSample(sample);
      if (this.following) this.onFollow(sample,{reset:true});
      await this.waitForScene({signal});
      if (signal.aborted || this.replayHidden || this.destroyed) return;
    }
    this.staging=false;
    this.building=false;
    this.drawMonitor();
  }

  // The server computes one flight at a time. While the calculation of a start that was called off, or of another
  // visitor, still holds the place, this start asks again until it is free. Null when it was called off itself.
  async flown(plan_id,current) {
    const since=this.now();
    for(let refused=false;;refused=true) {
      let asking=true;
      if(refused)this.later(()=>{if(asking&&current())this.stage?.('fly');},PLACE.said_ms);
      else this.stage?.('fly');
      try{return await this.api.fly({plan_id});}
      catch(error){if(error.data?.error!=='run_busy'||this.now()-since>PLACE.limit_ms)throw error;}
      finally{asking=false;}
      if(current())this.stage?.('wait');
      await new Promise(done=>this.later(done,PLACE.again_ms));
      if(!current())return null;
    }
  }
  async execute(request,{archive=false}={}) {
    const origin=this.body;
    this.onManualStop();this.pause();
    const epoch=++this.requestEpoch;
    const current=()=>!this.destroyed&&epoch===this.requestEpoch;
    this.pendingScene=new AbortController();
    this.building=true;if(!archive)this.retry=null;this.error.textContent='';
    this.showPreparation();
    let recovery=request;
    try {
      let answer=request.answer;
      if(request.create){
        this.describe('계획 확인 완료, 비행 계산 결과 대기 중');
        try{
          answer=await this.flown(request.create,current);
          if(!current())return;
          if(!answer?.run?.run_id)throw Error('기록 미확인');
        }catch(error){
          if(!current())return;
          if(!this.api.run||error.status>=400&&error.status<500&&error.status!==408){
            recovery=null;throw Error(error.data?.message??'비행 생성 실패');
          }
          recovery={planId:request.create};
        }
      }
      if(!current())return;
      if(!answer?.run?.run_id){
        this.describe('저장된 운항 기록 확인 중');this.stage?.('record');
        const runId=recovery.runId??await this.recover(recovery.planId,this.pendingScene.signal);
        if(!current())return;
        recovery={runId};
        answer=await this.readRecord(runId);
      }
      if(!current())return;
      recovery={runId:answer.run.run_id};
      const expected=request.create??request.planId;
      const received=answer.run.summary?.execution?.plan_id;
      if(expected&&received&&expected!==received){
        recovery={planId:expected};throw Error('계획 번호 불일치');
      }
      if(!answer.plan?.legs?.length||!answer.states?.length)throw Error('기록에 비행 단계 또는 상태 없음');
      this.lastRunId=answer.run.run_id;
      this.describe('운항 기록 확인 완료, 지형 높이 확인 중');this.stage?.('terrain');
      // A retry reads this exact saved run. Keep the immutable response only
      // for embedded clients with no read endpoint.
      if(!this.api.run)recovery={answer};
      const signal=this.pendingScene.signal;
      const resolved=await resolvePlan(answer.plan,{groundHeights:points=>this.groundHeights(points,{signal}),deckTop:this.deckTop,requireTerrain:this.requireTerrain});
      if(!current())return;
      const recorded=readRun(resolved,answer.states);
      this.describe('지형 확인 완료, 기체 표시 준비 중');this.stage?.('scene');
      this.controls.destroy();
      this.plan=resolved;this.run=answer.run;this.recorded=recorded;this.time=0;
      this.following=true;
      if(this.replayHidden){
        this.describe('비행 기록 준비 완료');
        return true;
      }
      await this.presentRecording(this.pendingScene.signal);
      if(!current())return;
      this.describe('재생 준비 완료');
      this.onReplayReady?.(this.controls,origin);
      const summary=this.run.summary??{};
      this.notify('ready',`재생 준비 완료, ${this.plan.departure?.name} 출발, ${this.plan.arrival?.name} 도착`
        +`, 상태 ${summary.states??recorded.length}개 (${summary.rate_hz??'?'} Hz), 저장 ${this.run.run_id}`);
      return true;
    }catch(error){
      if(!current())return;
      this.cancelStaged();if(!archive)this.retry=recovery;
      this.describe(recovery?.planId?'계산 결과 미확인':recovery?'저장 기록 유지':'');
      this.error.textContent=error.name==='AbortError'?'장면 전환으로 표시 취소':error.message;
      this.notify('warning',this.error.textContent);
      return false;
    }finally{
      if(current()){
        this.building=false;this.pendingScene=null;this.paintHistory();this.showPreparation();
      }
    }
  }

  clearFlight() {
    this.onManualStop();this.manualSample=null;
    if (this.destroyed) return;
    const pending = this.preparing || this.building;
    ++this.requestEpoch; // Discard every late save/run/terrain response.
    this.pendingScene?.abort();this.staging=false;this.retry=null;this.describe('');this.paintHistory();
    this.preparing = false; this.building = false;
    this.pause(); this.setFollowing(false);
    this.prepared = null; this.preparedValues = null;
    this.plan = null; this.run = null; this.recorded = null; this.time = 0;
    this.onPlan(null); this.drawMonitor();
    if (this.error) this.error.textContent = '';
    this.clearMessage = pending
      ? '결과 표시 취소, 서버의 저장과 계산은 계속될 수 있음, 결과가 도착해도 화면에 표시 안 함'
      : '계획 선택과 재생을 화면에서 제거, 저장된 계획과 실행 기록은 유지';
    if (this.clearNote) this.clearNote.textContent = this.clearMessage;
    this.showPreparation();
    if (this.body) this.formSlot?.querySelector('#plan-prepare')?.focus?.();
    this.notify('ready', this.clearMessage);
  }

  // ---- playing it -------------------------------------------------------
  emit({resetCamera=false}={}) {
    const sample = this.recorded ? sampleRun(this.recorded, this.time) : null;
    if (sample) this.showSample(sample);
    this.onSample(sample);
    if (sample && this.following) this.onFollow(sample,{reset:resetCamera});
    return sample;
  }
  // The camera rides with the aircraft, as it does for a tracked live one.
  acceptManualSample(sample) {
    this.manualSample=sample;
    if(this.controlMode==='manual'&&this.following&&sample)this.onFollow(sample);
  }
  setFollowing(following) {
    this.following = Boolean(following);
    this.showTransport();
    // Letting go hands the camera back rather than leaving it locked.
    if (!this.following) {this.onFollow(null); return;}
    if (this.recorded) this.onFollow(sampleRun(this.recorded, this.time));
    else if(this.controlMode==='manual'&&this.manualSample)this.onFollow(this.manualSample);
  }
  play() {
    if (this.destroyed || this.building || this.replayHidden || !this.recorded?.length || this.timer !== null) return;
    if (sampleRun(this.recorded, this.time)?.done) this.time = 0;
    this.lastTick = this.now();
    this.timer = this.setTimer(() => this.tick());
    this.showTransport();
  }
  pause() {
    if (this.timer === null) return;
    this.clearTimer(this.timer);
    this.timer = null; this.lastTick = null;
    this.showTransport();
  }
  toggle() {if (this.timer === null) this.play(); else this.pause();}
  stop() {
    this.pause();
    this.seek(0);
  }
  tick() {
    const now = this.now();
    // A frame that arrives after a long stall (a tab in the background, a
    // terrain load) would jump the aircraft across the city; a frame's worth
    // of flight is the most any one step may advance.
    const elapsed = Math.min(0.25, Math.max(0, (now - (this.lastTick ?? now)) / 1000));
    this.lastTick = now;
    const total = totalSeconds(this.plan);
    this.time = Math.min(total, this.time + elapsed * this.speed);
    const sample = this.emit();
    // The flight ends where it ends; it does not loop on its own.
    if (sample?.done) {this.time = total; this.pause(); return;}
    if (this.timer !== null) this.timer = this.setTimer(() => this.tick());
  }
  seek(seconds) {
    this.time = Math.min(totalSeconds(this.plan), Math.max(0, Number(seconds) || 0));
    this.emit({resetCamera:true});
  }
  setSpeed(multiple) {
    this.speed = SPEEDS.includes(Number(multiple)) ? Number(multiple) : DEFAULT_SPEED;
    this.showTransport();
  }

  // ---- what it shows ----------------------------------------------------
  // The provenance of the numbers on screen: the stored run, how densely it
  // was recorded, and what produced it. A flight the C++ airframe and its
  // controller actually flew says so; one integrated from the plan's own
  // speeds says that instead, so the two are never read as the same evidence.
  sourceLine() {
    if (!this.run) return '';
    const summary = this.run.summary ?? {};
    const engines = {
      'native-fastphysics-simpleflight': '동역학 및 제어 비행 (FastPhysics + SimpleFlight)',
      'vdt-jsbsim-aerodt': 'VDT 6자유도 비행 (JSBSim + AeroDT VDT 제어기)',
      'kinematic-plan-integrator': '계획 적분 (동역학 없음)',
    };
    const engine = engines[summary.engine] ?? summary.engine ?? '';
    const ground = summary.ground_engine && summary.ground_engine !== summary.engine
      ? ', 지상 구간은 계획 적분' : '';
    return `${engine}${ground}, ${summary.states ?? 0}개 상태 @ ${summary.rate_hz ?? '?'} Hz`
      + `, ${this.run.run_id}`;
  }

  drawMonitor() {
    this.controls.show(this.plan, this.run, this.recorded, this.sourceLine());
    this.drawMonitorLink();
    this.showTransport();this.emit();
  }
  // Revisiting an editor must not reset a running player or emit a duplicate sample.
  drawMonitorLink(){
    if (this.monitorSlot) {
      this.monitorSlot.textContent = '';
      // The button says where the run is played; that its information is there too is said on hover.
      if (this.displayedPlan) this.monitorSlot.append(
        this.el('button', {type: 'button', id: 'plan-open-controls', text: '비행 컨트롤 펼치기',
          title: '지도 하단에서 재생하고 실행 정보 확인',
          onclick: () => {this.controls.setCollapsed(false);this.controls.setSteps(true);this.controls.playButton?.focus?.();}}));
    }
  }
  showSample(sample) {this.controls.update(sample);}
  showTransport() {
    this.controls.transport({playing: this.timer !== null, speed: this.speed, following: this.following});
  }
  destroy() {
    this.releaseRouteMap();
    this.onManualStop();
    this.destroyed = true;
    this.pendingScene?.abort();
    ++this.requestEpoch;
    this.pause();
    if (this.following) this.setFollowing(false);
    this.controls.destroy();
    this.body = null;
  }
}
