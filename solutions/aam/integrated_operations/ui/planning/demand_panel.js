// A multi-flight day starts with ports, links, demand, hours and fleet. Reproducibility,
// scheduling rules and the manual request are optional. The scheduler checks
// the fleet capacity and assigns the requested share in one job.
//
// The panel collects and shows; it works nothing out itself. Every number it
// derives comes from demand_setup.js, and everything it draws on the map goes
// through the callbacks it was given. It does not generate the flights: that is
// asked for and the answer is reported.
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {installDemandPreferences} from './demand_preferences.js';
import {ScheduleReview} from './schedule_review.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {AAM_MIX, DEFAULT_WEIGHT, DIRECTIONS, FILL_MODES, SEAT_CHOICES, SEAT_CLASSES, WEIGHT_MAX, WEIGHT_MIN, WEIGHT_STEP,
  allPairs, buildRequest, clampWeight, defaultState, describeDemand, describeHours, describeWeights,
  dailyTrips, fitMix, fleetRows, fleetTotals, initialStateDocument, livePairs, pairCounts,
  odDemandPlan, operatingMinutes, operatingTrips, resolveSeed, togglePair, weightRows, routeDistances, outsideRange, rangeError} from '../../../../../platform/web/demand_setup.js';

const SCRAP_HINT = '지도 드래그 시 사각형 안 버티포트 모두 선택, 하나만 누르면 그것만 추가 또는 제외';
const PAIR_HINT = '목록의 버티포트 클릭 시 그 연결만 지도에 진하게 표시, 지도의 선 클릭 시 그 쌍만 끊기 또는 다시 잇기';
const SEED_HINT = '같은 번호로 반복하면 승객을 똑같이 배정합니다. 새로 배정할 때는 결과에서 번호를 확인할 수 있습니다.';
const FLEET_HINT = '버티포트별로 기체 수를 바꿀 수 있습니다. 주기장 수를 넘으면 다른 기종의 대수가 줄어듭니다.';
const WEIGHT_HINT = '100% = 평균 버티포트\n기본값은 받은 서울시 통행 비율을 평균 대비로 환산한 값\n10% 단위 조정, 0%면 그 버티포트 출발(또는 도착) 없음';
const STEPS = [['scope', '버티포트 범위'], ['demand', '수요'], ['hours', '이용 시간'], ['seed', '수요 재현'],
  ['fleet', '초기 상태'], ['planning', '시간표 규칙'], ['manual', '수동 비행']];
// Nobody is assigned an aircraft until the day is running, so what can be asked
// for here is a cabin size and a place to leave from -- the two things that are
// true of the plan rather than of a flight that does not exist yet.
const BASIC_TITLES={scope:'버티포트 선택',links:'연결 확인',demand:'스케줄링',hours:'운항 시간',fleet:'기체 배치'};
const ADVANCED_TITLES={seed:'배정 번호',planning:'시간표 규칙',manual:'수동 비행'};
const NEXT_LABEL={links:'다음: 연결 확인',demand:'다음: 스케줄링',hours:'다음: 운항 시간',fleet:'다음: 기체 배치'};
const MANUAL_SEATS = [['', '아무 기체'], ['2', '2인'], ['4', '4인'], ['6', '6인']];

const count = value => Number(value ?? 0).toLocaleString('ko-KR');

// The browser saves the file itself; nothing is sent anywhere. False when the
// page cannot make one, so the panel can say so rather than claim it saved.
export function saveFile(document, name, text) {
  try {
    const url = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url; link.download = name;
    document.body.append(link); link.click(); link.remove();
    globalThis.setTimeout?.(() => URL.revokeObjectURL(url), 0);
    return true;
  } catch {
    return false;
  }
}

// The schedule a run id belongs to: the id is the schedule's own hash and six hex digits for the run.
const scheduleOf = id => String(id ?? '').replace(/-[0-9a-f]{6}$/, '');
const sameSchedule = (a, b) => Boolean(a && b) && scheduleOf(a) === scheduleOf(b) && scheduleOf(a) !== String(a);

export class DemandPanel {
  constructor({api, notify = () => {}, document = globalThis.document, onPairs = () => {},
    onScrap = () => {}, onDemandEditor = () => {}, onFocus = () => {}, onQuiet = () => {},
    plans = null, onPlanLoaded = () => {}, onControlPanel = () => {}, onManualRequest = () => {}, onSummary = null,
    download = null, now = () => new Date(), storage, canReview = () => true, onReviewEdit = null, onReviewReady = show => show(),
    controlOpen = () => false, applyBlocked = () => '', withFlightView = enter => enter()}) {
    Object.assign(this, {api, notify, document, onPairs, onScrap, onDemandEditor, onFocus, onQuiet, now});
    // A day somebody else planned, read from a file instead of generated here.
    // The panel does not parse it: the file is handed over whole and the server
    // answers with what the day contains and where the aircraft start.
    Object.assign(this, {plans, onPlanLoaded, onControlPanel, onManualRequest, onSummary});
    this.plan = null; this.planBusy = ''; this.planError = '';
    this.download = download ?? ((name, text) => saveFile(document, name, text));
    installDemandPreferences(this, this.defaults(), storage);
    this.reviewWindow = new ScheduleReview({document});
    this.canReview = canReview; this.onReviewEdit = onReviewEdit; this.onReviewReady = onReviewReady;
    this.controlOpen = controlOpen; this.applyBlocked = applyBlocked; this.withFlightView = withFlightView;
    try {
      this.reviewStorage = storage ?? globalThis.localStorage;
      this.reviewId = this.reviewStorage?.getItem('aerodt.uam.schedule_review_id') || null;
    } catch {this.reviewId = null;}
    this.records = []; this.root = null; this.open = 'scope'; this.scrapping = false;
    // Direct callers keep the complete editor; Simulation's purpose picker
    // selects a focused example or custom view without changing the request.
    this.viewMode = this.api?.capacity?'custom':'all'; this.advancedOpen = false;
    // Which vertiport's own connections are drawn strongly; null draws them all alike.
    this.focused = null;
    this.result = null; this.ready = Promise.resolve();
  }
  defaults(){
    const settings=defaultState({capacity:this.viewMode==='custom'||typeof this.api?.capacity==='function'});
    const {mode,capacity_pct,objective}=settings.demand;
    if(mode==='capacity')settings.demand={mode,capacity_pct,objective};
    return settings;
  }
  el(tag, props = {}, ...children) {return buildElement(this.document, tag, props, ...children);}
  known(id) {return this.records.find(record => record.id === id) ?? null;}
  scopeRecords() {return this.state.scope.map(id => this.known(id)).filter(Boolean);}

  // Reuse the map's current saved infrastructure, never a live feed.
  // Only a version stamp and the derived distance table survive tab changes.
  forgetCatalog() {
    this.catalogReady=false;
    this.scopeQuery='';this.scopePicked=false;
  }
  setCatalog(answer, distances) {
    const records=Array.isArray(answer)?answer:answer?.vertiports??[];
    this.records=records.filter(record=>record?.layout);
    const live=new Set(this.records.map(record=>record.id));
    // A busy server can answer with a list that lacks decks for a moment. What was chosen comes back with its deck.
    const chosen=[...new Set([...this.state.scope,...(this.missingScope??[])])];
    this.missingScope=chosen.filter(id=>!live.has(id));
    this.state={...this.state,distances,scope:chosen.filter(id=>live.has(id))};
    this.listState='ready';
  }
  render(root) {
    this.root=root;
    const guided=this.viewMode==='custom';
    const catalog=guided?this.api.catalog?.():null;
    if(guided && this.catalogReady && catalog?.revision===this.catalogRevision){
      this.draw();
      return this.ready=Promise.resolve();
    }
    this.probe=null;
    this.catalogReady=false;
    this.catalogRevision=catalog?.revision;
    const revision=this.loadRevision=1+(this.loadRevision??0);
    this.listState='loading';
    this.preparing=Boolean(catalog);
    if(catalog)this.setCatalog(catalog,routeDistances(catalog.network));
    this.ready=this.load(root,revision,guided,Boolean(catalog));
    this.draw();
    return this.ready;
  }
  async load(root,revision,guided,fromMap) {
    const current=()=>this.root===root && revision===this.loadRevision;
    const distances=!fromMap&&guided&&this.api.network
      ? Promise.resolve().then(()=>this.api.network()).then(routeDistances).catch(()=>null)
      : null;
    const defaults=guided?this.readWeightDefaults(revision):null;
    const plan=this.plan;
    if(!fromMap){
      let answer;
      try {answer=await this.api.list();}
      catch {
        if(!current())return;
        this.listState='error';
        this.draw();
        this.notify('error','버티포트 목록 불러오기 실패');
        return;
      }
      const routes=await distances;
      if(!current())return;
      this.setCatalog(answer,routes);
    }
    await Promise.all([defaults??this.readWeightDefaults(revision),this.readPlan(revision)]);
    if(!current())return;
    this.preparing=false;
    this.catalogReady=guided&&Boolean(this.state.distances||!this.api.network);
    if(!fromMap||plan!==this.plan||this.open==='planning')this.repaint();
    else{
      this.paintFigures();
      this.syncScheduleButton();
    }
  }
  // How much of a day each deck carries, before the operator changes anything.
  // Held on the state rather than merged into the weights, so a setup nobody has
  // touched carries the forecast itself instead of a copy that has to be kept in
  // step with it.
  async readWeightDefaults(revision=this.loadRevision) {
    if (typeof this.api?.demandDefaults !== 'function') return null;
    try {
      const answer = await this.api.demandDefaults();
      if(revision!==this.loadRevision)return;
      const defaults = {};
      for (const row of answer?.vertiports ?? []) {
        defaults[row.vertiport] = {departure: row.departure, arrival: row.arrival,
          known: row.known !== false, source: row.source ?? ''};
      }
      this.weightSource = answer?.source ?? '';
      this.planningDefaults = answer?.schedule_planning ? structuredClone(answer.schedule_planning) : null;
      this.state = {...this.state, weight_defaults: defaults,
        hourly_departure_pct: answer?.profile?.hourly_departure_pct ?? [],
        od_redistribution_rate: answer?.profile?.od_redistribution_rate ?? 0.85,
        schedule_planning: this.state.schedule_planning ?? structuredClone(this.planningDefaults)};
      return defaults;
    } catch {
      return null; // Every deck simply starts at the average.
    }
  }
  weightRows() {
    return weightRows(this.state.scope ?? [], this.state, this.state.weight_defaults ?? {},
      new Map(this.records.map(record => [record.id, record])));
  }
  setWeight(id, direction, value) {
    const weights = {...(this.state.weights ?? {})};
    weights[id] = {...(weights[id] ?? {}), [direction]: clampWeight(value)};
    this.state = {...this.state, weights};
    this.paintWeightRow(id);
    this.paintFigures();
  }
  // Back to the forecast, or flat. Two buttons because they are two different
  // intentions: "undo what I did" and "I do not want this shaping the day".
  resetWeights(mode) {
    if (mode === 'reference') {
      this.state = {...this.state, weights: {}};
    } else {
      const weights = {};
      for (const id of this.state.scope ?? []) {
        weights[id] = Object.fromEntries(DIRECTIONS.map(([direction]) => [direction, DEFAULT_WEIGHT]));
      }
      this.state = {...this.state, weights};
    }
    this.repaint();
  }
  paintWeightRow(id) {
    const held = this.weightInputs?.get(id);
    if (!held) return;
    const row = this.weightRows().find(item => item.id === id);
    if (!row) return;
    for (const [direction] of DIRECTIONS) {
      const input = held.inputs[direction];
      const next = String(row[direction]);
      if (input && input.value !== next) input.value = next;
      const bar = held.bars[direction];
      if (bar) bar.style.width = `${Math.round(row[`${direction}_share`] * 100)}%`;
    }
    held.item.setAttribute('data-state', row.departure === 0 && row.arrival === 0 ? 'off' : 'on');
    held.item.setAttribute('data-changed', String(row.changed));
    held.share.textContent = this.weightShareText(row);
  }
  weightShareText(row) {
    return `출발 ${(row.departure_share * 100).toFixed(1)}%, 도착 ${(row.arrival_share * 100).toFixed(1)}%`;
  }

  // A day loaded before this page was opened is still loaded on the server, and
  // a card that says otherwise would have the operator load it again.
  async readPlan(revision=this.loadRevision) {
    if (typeof this.plans?.describe !== 'function') return null;
    try {
      const answer = await this.plans.describe();
      if(revision!==this.loadRevision)return;
      this.plan = answer?.loaded ? answer : null;
      // Reading an existing day must not replace another window's manual request.
      if (this.plan) await this.onPlanLoaded(this.plan);
      return this.plan;
    } catch {
      return null; // The card simply offers to load one.
    }
  }
  // The map lets go of everything this panel put on it. The root goes first so
  // nothing tries to draw into a panel that is on its way off screen.
  deactivate() {
    this.loadRevision=1+(this.loadRevision??0);
    this.root = null;this.refreshScope=null;
    this.setScrapping(false);
    this.onDemandEditor(null);
    this.onPairs([], {focus: null});
    this.onQuiet(false);
  }

  // ---- steps -------------------------------------------------------------
  goto(id) {
    if(this.viewMode==='custom' && id===this.open && id in BASIC_TITLES)return;
    this.showStep(this.open===id?null:id,id);
  }
  showStep(id,focus=id){
    if(this.open in BASIC_TITLES)this.lastBasic=this.open;
    this.open=id??(this.viewMode==='custom'?this.lastBasic??'scope':null);
    this.advancedOpen = this.open in ADVANCED_TITLES;
    if(id!=='scope')this.setScrapping(false,false);
    this.repaint();
    const target=this.root?.querySelector(focus?'#dm-head-'+focus:'#demand-summary');
    target?.focus?.({preventScroll:true});
    target?.scrollIntoView?.({block:this.advancedOpen?'start':'nearest'});
  }
  // The step of the guided list that is on show. It stays while a section of 고급 설정 is open under it, so the window
  // has no empty part and the vertiports can be chosen beside the wish to fly one aircraft by hand.
  get basicStep(){
    return this.viewMode!=='custom'||this.open in BASIC_TITLES?this.open:this.lastBasic??'scope';
  }
  // 운항 중 한 대 탑승: the section 수동 비행. Asked for before the day, the aircraft is wanted at once; in a day that
  // runs the pilot first says which one, since it is handed over with the choice.
  showRide(running=false){
    if(!running&&!this.manualRequest().want){
      this.state={...this.state,manual:{...this.manualRequest(),want:true}};
      this.onManualRequest(this.manualRequest());
    }
    this.showStep('manual');
  }
  setScrapping(active,redraw=true) {
    const wanted = Boolean(active) && this.basicStep === 'scope';
    if (wanted === this.scrapping) return;
    this.scrapping = wanted;
    // Each open work window has its own instance of this form. End selection
    // on the one that started it, even when another form has the same IDs.
    this.onScrap(wanted ? {
      records: () => this.records, selected: () => this.state.scope,
      onScrap: ids => this.addScope(ids), onToggle: id => this.toggleScope(id),
      finish: () => this.setScrapping(false),
      restore: () => this.root?.querySelector('#demand-scrap')?.focus?.({preventScroll:true}),
    } : null);
    if(redraw)this.repaint();
  }
  addScope(ids = []) {
    const scope = new Set(this.state.scope);
    const before = scope.size;
    for (const id of ids) if (this.known(id)) scope.add(id);
    this.state = {...this.state, scope: [...scope]};
    // An empty box is a miss, not a selection of nothing.
    this.notify('ok', scope.size > before ? `버티포트 ${scope.size - before}곳 선택`
      : '사각형 안에 새로 선택할 버티포트 없음');
    this.scopeChanged();
  }
  toggleScope(id) {
    if (!this.known(id)) return;
    const scope = new Set(this.state.scope);
    if (scope.has(id)) scope.delete(id); else scope.add(id);
    this.setScope(scope);
  }
  setScope(ids) {
    this.state = {...this.state, scope: [...ids]};
    if (!this.state.scope.length) this.missingScope = [];  // everything taken out on purpose
    this.scopeChanged();
  }
  scopeChanged(){
    if(!this.root)return;
    if(this.viewMode!=='custom'||this.basicStep!=='scope'||!this.refreshScope){this.repaint();return;}
    this.refreshScope();
    this.paintFigures();
    if(this.error)this.error.textContent='';
  }

  // ---- the map -----------------------------------------------------------
  // The pairs are drawn only while the step that edits them is open, so the
  // network does not hang over the map through the rest of the setup.
  paintMap() {
    // The route network joins the same decks with the same kind of line. While
    // this setup owns the map it drops to background for the whole tab, not
    // only while the pairs are on screen, because the vertiports are being
    // picked out of it in the first step too.
    this.onQuiet(this.viewMode !== 'example');
    const showing = this.viewMode !== 'example' && this.basicStep === (this.viewMode==='custom'?'links':'demand') && this.state.scope.length >= 2;
    this.onDemandEditor(showing ? {onPair: pair => this.cutPair(pair.key)} : null);
    this.onPairs(showing ? allPairs(this.state.scope, this.state) : [], {focus: showing ? this.focused : null});
  }
  cutPair(key) {
    if(outsideRange(key,this.state)){
      this.say('거리 제한을 조정한 뒤 다시 연결하세요.',{error:true});
      return;
    }
    this.state = togglePair(this.state, key);
    this.repaint();
  }
  toggleParticipant(id) {
    const excluded = new Set(this.state.excluded);
    if (excluded.has(id)) excluded.delete(id); else excluded.add(id);
    this.state = {...this.state, excluded: [...excluded]};
    this.repaint();
  }

  // ---- drawing -----------------------------------------------------------
  repaint() {
    const root = this.root;
    if (!root) return;
    // Re-drawing a step must not throw the operator back to the top of a list
    // they were part way down.
    const scope=root.getRootNode?.(),active=scope?.activeElement;
    const focusId=active?.id&&root.contains?.(active)?active.id:null;
    const tops = new Map();
    for (const node of root.querySelectorAll?.('.dm-table') ?? []) if (node.id) tops.set(node.id, node.scrollTop);
    this.draw();
    if(focusId)scope.getElementById?.(focusId)?.focus?.({preventScroll:true});
    for (const node of root.querySelectorAll?.('.dm-table') ?? []) if (tops.has(node.id)) node.scrollTop = tops.get(node.id);
  }
  draw() {
    const root = this.root;
    if (!root) return;
    root.textContent = '';this.refreshScope=null;
    if(this.listState==='loading'||this.listState==='error'){
      root.append(this.listState==='loading'
        ?this.el('p',{class:'dm-note',role:'status',text:'버티포트 목록 불러오는 중'})
        :this.button('demand-list-retry','버티포트 목록 다시 불러오기',()=>this.render(root)));
      return;
    }
    // Only the active step needs editors. Model inputs live in this.state.
    // Drop detached controls before building a different step.
    this.weightInputs=this.fleetInputs=null;
    this.demandFigure=this.weightFigure=this.hoursFigure=this.fleetFigure=null;
    const guided = this.viewMode === 'custom';
    if(guided && this.state.demand.mode!=='capacity'){
      const {demand}=this.defaults();
      const {start,end}=this.state.operating;
      this.state={...this.state,demand,operating:{start,end},weights:{}};
    }
    const bodies = {scope: () => this.scopeStep(), links:()=>this.connectionStep(),
      demand: () => guided?this.schedulingStep():this.demandStep(), hours: () => this.hoursStep(),
      seed: () => this.seedStep(), fleet: () => this.fleetStep(), planning: () => this.planningStep(), manual: () => this.manualStep()};
    const summaries = {scope: () => this.scopeSummary(),
      links:()=>`${livePairs(this.state.scope,this.state).length} / ${this.state.scope.length*(this.state.scope.length-1)/2}쌍`,
      demand: () => guided?`수요 ${this.state.demand.capacity_pct}%`:describeDemand(this.state.demand),
      hours: () => describeHours(this.state.operating), seed: () => this.seedSummary(), fleet: () => this.fleetSummary(),
      planning: () => this.planningSummary(), manual: () => this.manualSummary()};
    // The steps name themselves; the method behind them is said on hover over the readiness heading.
    const shell = this.el('div', {class: 'dm'});
    // The headers are kept so a figure typed into an open step can refresh the
    // one above it: a header still saying 400 seats over a total saying 416 is
    // the panel disagreeing with itself.
    this.summaries = summaries; this.summaryNodes = new Map();
    if (this.viewMode === 'example') {
      root.append(this.planSection({allowLoad: true}));
      this.error = null;
      this.status = this.el('p', {class: 'dm-note', role: 'status', id: 'demand-status', text: this.result ?? ''});
      root.append(this.status);
      this.paintMap();
      return;
    }
    if (guided) {
      shell.className='dm dm-guided';
      const current = this.open;
      const steps = Object.keys(BASIC_TITLES).map((id,index,ids) =>
        this.step(id,index+1,BASIC_TITLES[id],summaries[id](),
          this.basicStep===id?bodies[id]():null,ids[index+1]));
      this.readiness=this.readinessSection();
      const advanced = this.el('details', {class:'sim-advanced-settings', id:'sim-advanced-settings',
        open: this.advancedOpen ? '' : undefined,
        ontoggle: event => {
          if(this.root?.querySelector('#sim-advanced-settings')!==event.target)return;
          this.advancedOpen=event.target.open;
          if(!this.advancedOpen && this.open in ADVANCED_TITLES)this.showStep(this.lastBasic??'scope');
          else if(this.advancedOpen && this.open in BASIC_TITLES)event.target.scrollIntoView?.({block:'nearest'});
        }},
        this.el('summary', {text:'고급 설정'}),
        this.el('div',{class:'sim-advanced-body'}, ...Object.entries(ADVANCED_TITLES).map(([id,title],i) =>
          // While a day runs the choice counts at once: the next flight that fits it is flown by hand.
          this.step(id,i+1,id==='manual'&&this.controlOpen()?'수동 비행 배정':title,summaries[id](),current===id?bodies[id]():null))));
      advanced.open = this.advancedOpen;
      shell.append(this.el('div',{class:'dm-wizard'},...steps),
        this.el('div',{class:'dm-more'},this.readiness,advanced));
    } else {
      shell.append(...STEPS.map(([id,title],index)=>this.step(id,index+1,title,summaries[id](),bodies[id]())));
    }
    this.error = this.el('p', {class: 'sim-error', role: 'alert', id: 'demand-error'});
    this.status = this.el('p', {class: 'dm-note', role: 'status', id: 'demand-status', text: this.result ?? ''});
    const actions = this.el('div', {class: 'dm-actions'},
      this.el('button', {type:'button', class:'dm-run', id:'demand-summary', 'aria-haspopup':'dialog',
        'data-sound':'ui.tick', text:guided?'스케줄링 시작':'생성 요약', onclick:()=>this.reviewSettings()}),
      this.el('button', {type: 'button', id: 'demand-reset', text: '초기화', onclick: () => this.reset()}));
    if (this.reviewId) actions.append(this.el('button',{type:'button',id:'demand-review-open',
      text:'최근 시간표 보기',onclick:()=>void this.showReview()}));
    const plan=this.planSection({allowLoad:!guided});
    if(guided){
      if(plan.children.length)shell.append(plan);
      root.append(shell,this.error,this.status,actions);
    }else root.append(shell,this.error,actions,plan,this.status);
    this.syncScheduleButton();
    this.paintMap();
  }

  syncScheduleButton(){
    const button=this.root?.querySelector('#demand-summary');
    if(!button)return;
    const running=Boolean(this.pendingGeneration);
    button.disabled=Boolean(this.preparing||running);
    button.setAttribute('aria-busy',String(running));
    if(this.viewMode==='custom')button.textContent=running?'스케줄링 중…':'스케줄링 시작';
  }

  readinessSection() {
    const scope = this.scopeRecords();
    const pairs = livePairs(this.state.scope, this.state);
    const input=this.state.demand;
    const aircraft = fleetTotals(fleetRows(scope, this.state.fleet)).aircraft;
    const checks = [
      ['scope', '버티포트 2곳 이상', scope.length >= 2, `${scope.length}곳 선택`],
      ['links', '버티포트 연결', pairs.length>0&&!rangeError(this.state.range), `${pairs.length}쌍`],
      ['demand','수요 1~100%',Number.isInteger(input.capacity_pct)&&input.capacity_pct>=1&&input.capacity_pct<=100,
        `${input.capacity_pct}%`],
      ['hours', '운항 시간', operatingMinutes(this.state.operating)>0, describeHours(this.state.operating)],
      ['fleet', '기체 배치', aircraft>0, `${aircraft}대`],
    ];
    const next=checks.find(([, ,ready])=>!ready);
    this.incompleteStep=next?.[0];
    const complete=checks.filter(([, ,ready])=>ready).length;
    const section=this.el('details', {class:'sim-readiness','aria-label':'계획 생성 준비 상태','data-ready':String(!next)},
      this.el('summary', {},
        this.el('strong', {text:'조건 점검'}),
        this.el('span', {text:next?.[1]??'준비 완료'}),
        this.el('progress',{max:String(checks.length),value:String(complete),'aria-hidden':'true'}),
        this.el('small', {text:complete+' / '+checks.length})),
      this.el('div', {class: 'sim-readiness-list'}, ...checks.map(([step, label, ready, value]) =>
        this.el('button', {type: 'button', class: 'sim-readiness-item', 'data-ready': String(ready),
          onclick: () => this.showStep(step)},
          this.el('span', {text: `${ready ? '✓' : '○'} ${label}`}), this.el('small', {text: value})))));
    section.open=Boolean(this.readiness?.open);
    return section;
  }

  // ---- a day read from a file --------------------------------------------
  // Loading is two steps and they are different questions. The first reads the
  // plan and stands the fleet on the decks, which is a picture of the morning
  // before anything has happened. The second hands the twin over to that day,
  // which stops the live traffic being drawn — so it is asked for separately.
  planSection({allowLoad = true} = {}) {
    const section = this.el('div', {class: 'dm-plan', id: 'demand-plan'});
    if (allowLoad) {
      section.append(this.el('p', {class: 'dm-plan-warn',
        text: '예시 계획 적용 시 이 서버를 함께 쓰는 사람의 현재 계획 교체, 실행 중인 운항은 먼저 종료 필요'}),
        this.el('button', {type: 'button', class: 'dm-save', id: 'demand-plan-load',
          text: '예시 비행계획 적용 (공유 계획 교체)', disabled: this.planBusy ? '' : undefined,
          onclick: () => void this.loadPlan()}));
    }
    if (this.planBusy) {
      section.append(this.el('p', {class: 'dm-plan-busy', role: 'status', id: 'demand-plan-busy'},
        this.el('span', {text: this.planBusy}), this.el('span', {class: 'adt-loader__bar', 'aria-hidden': 'true'})));
    }
    if (this.planError) {
      section.append(this.el('p', {class: 'sim-error', role: 'alert', id: 'demand-plan-error', text: this.planError}));
    }
    const summary = this.plan?.schedule;
    if (summary) {
      const cell = (label, value) => this.el('div', {class: 'dm-plan-cell'},
        this.el('span', {text: label}), this.el('strong', {text: value}));
      section.append(this.el('div', {class: 'dm-plan-summary', id: 'demand-plan-summary'},
        cell('비행', `${count(summary.flights)}편`),
        cell('기체', `${count(summary.aircraft)}대`),
        cell('버티포트', `${count(summary.vertiports)}곳`),
        cell('탑승객', `${count(summary.passengers)}명`),
        cell('운항 시간', `${summary.window?.start ?? ''}~${summary.window?.end ?? ''}`),
        cell('미해결 도착', `${count(summary.unresolved)}편`)));
      const models = this.el('div', {class: 'dm-plan-models', id: 'demand-plan-models'});
      for (const item of summary.by_aircraft_model ?? summary.by_seat_class ?? []) {
        models.append(this.el('span', {class: 'dm-plan-model',
          text: item.name ? `${item.name} (${item.seats}인승) ${count(item.flights)}편`
            : `${item.label} ${count(item.flights)}편 (${item.asset_id})`}));
      }
      section.append(models);
      const excluded = summary.planning_exclusions ?? [];
      if (excluded.length) {
        section.append(this.el('div', {class:'dm-plan-warn'},
          this.el('strong', {text:`요청 ${count(summary.requested_flights)}편, 확정 ${count(summary.flights)}편, 제외 ${count(excluded.length)}편`}),
          ...excluded.map(row => this.el('div', {},
            this.el('span', {text:`${row.flight_id}, ${row.origin} → ${row.destination}: `}),
            this.el('span', {text:`최종 주기 ${count(row.required)}대, 주기장 ${count(row.capacity)}곳`})
          ))));
      }
      // A flight the file itself could not resolve an arrival for is the case
      // this whole rehearsal is about, so it is said before anything is flown.
      if (summary.unresolved) {
        section.append(this.el('p', {class: 'dm-plan-warn',
          text: `도착 미정 비행 ${count(summary.unresolved)}편, 재생 시 PSU가 순서 결정`}));
      }
      if(summary.provisional_routes) section.append(this.el('p',{class:'dm-plan-warn',
        text:`${count(summary.provisional_routes)}편: 지점 20은 앞뒤 경유점 임시 연결, 수정 계획 적용 시 재확인`}));
      if(summary.invalid_routes) section.append(this.el('p',{class:'sim-error',
        text:`경로 확인 필요 ${count(summary.invalid_routes)}편, 직항 대체 없음`}));
      if (this.plan.initial_state?.reassigned?.length) {
        section.append(this.el('p', {class: 'dm-plan-warn',
          text: `주기장 중복 ${count(this.plan.initial_state.reassigned.length)}대, 빈 자리로 이동`}));
      }
      section.append(this.el('button', {type: 'button', class: 'dm-run', id: 'demand-plan-open',
        // The answer to the press is heard once (shell/sound): the console standing ready, or
        // the reason above this button why it is not. The notices of this panel are silent.
        text: '운항 모드로 전환 (재생은 별도)', onclick: () => void this.openControlPanel()
          .then(status => soundCue(status ? 'ntf.ready' : 'ntf.error', {}, this.document))}));
    }
    return section;
  }
  async loadPlan() {
    if(this.planBusy)return null;
    if (typeof this.plans?.example !== 'function') {
      this.planError = '비행계획 불러오기 미연결';
      this.repaint();
      return null;
    }
    // This read-only check prevents an ordinary stale tab from replacing an
    // active day. The server still needs an atomic guard for simultaneous IPs.
    if (typeof this.plans.status === 'function') {
      try {
        const status = await this.plans.status();
        if (status?.control_open || ['playing', 'paused'].includes(status?.state)) {
          this.planError = '다른 화면에서 운항 중 또는 일시정지 중, 운항 종료 후 계획 적용 가능';
          this.repaint();
          return null;
        }
      } catch {
        this.planError = '공유 운항 상태 확인 실패, 계획 교체 안 함, 연결 확인 필요';
        this.repaint();
        return null;
      }
    }
    this.plan = null; this.planError = '';
    this.planBusy = '비행 준비 중 (계획 읽는 중)';
    this.repaint();
    try {
      const answer = await this.plans.example();
      this.plan = answer;
      this.planBusy = '비행 준비 중 (기체 배치 중)';
      this.repaint();
      // Preparation alone does not activate simulation or put aircraft on the map.
      await this.onPlanLoaded(answer, this.manualRequest());
      this.planBusy = '';
      this.repaint();
      this.notify('ok', `비행계획 ${count(answer.schedule?.flights ?? 0)}편 불러오기 완료`);
      return answer;
    } catch (error) {
      this.plan = null;
      this.planBusy = '';
      this.planError = error?.message ?? '비행계획 불러오기 실패';
      this.repaint();
      this.notify('error', this.planError);
      return null;
    }
  }
  // A day this panel asked for, already read and set out by the server. There is
  // one place a loaded day is shown, so a generated one arrives here rather than
  // growing a second version of the same panel.
  async adoptPlan(description) {
    if (!description) return null;
    this.plan = description; this.planError = ''; this.planBusy = '';
    this.repaint();
    await this.onPlanLoaded(description, this.manualRequest());
    return description;
  }
  // The day was thrown away elsewhere - the console closed. Whatever this panel
  // is showing about a loaded plan is no longer true, so it stops showing it.
  forgetPlan() {
    if (!this.plan) return false;
    this.plan = null; this.planError = ''; this.planBusy = '';
    if (this.root) this.repaint();
    return true;
  }
  openControlPanel() {
    return this.withFlightView(() => this.enterControlPanel());
  }
  async enterControlPanel() {
    if (!this.plan) return null;
    this.planError = '';
    this.planBusy = '공유 운항 모드 전환 중';
    this.repaint();
    try {
      if (this.plan.scenario_id && typeof this.plans?.status === 'function') {
        const current = await this.plans.status();
        // A day that was stopped and set out again is the same schedule under
        // a new run id (`<schedule>-<run>`): still the plan that was applied.
        if (current.scenario_id !== this.plan.scenario_id && sameSchedule(current.scenario_id, this.plan.scenario_id))
          this.plan = {...this.plan, scenario_id: current.scenario_id};
        if (current.scenario_id !== this.plan.scenario_id) {
          this.planError = '공유 운항의 계획이 바뀌었습니다. 적용할 시간표를 다시 확인해 주세요.';
          this.plan = null;
          return null;
        }
      }
      const status = await this.onControlPanel(this.plan, this.manualRequest());
      if (!status) {
        this.planError = '운항 모드 전환 실패, 계획은 저장됨, 운항 모드 전환 재시도 필요';
        return null;
      }
      // Show an occupied departure deck even when the setup was made while
      // looking at another city. Positions still come from the live snapshot.
      const occupied = new Set((this.plan.initial_state?.placements ?? []).map(item => item.vertiport_id));
      const preferred = this.manualRequest()?.vertiport ?? this.plan.schedule?.busiest_origin;
      const record = this.records.find(item => item.id === preferred && occupied.has(item.id))
        ?? this.records.find(item => occupied.has(item.id));
      if (record) this.onFocus(record, {opening: true});
      return status;
    } catch (error) {
      this.planError = `운항 모드 전환 실패: ${error?.message ?? '서버 연결 확인 필요'}`;
      this.notify('error', this.planError);
      return null;
    } finally {
      this.planBusy = '';
      this.repaint();
    }
  }
  step(id, index, title, summary, children, next) {
    const open = this.open === id || this.viewMode === 'custom' && this.basicStep === id;
    const said = this.el('span', {class: 'dm-sum', text: summary});
    this.summaryNodes?.set(id, said);
    const guided=this.viewMode==='custom' && id in BASIC_TITLES;
    const head = this.el('button', {type: 'button', class: 'dm-head', id: `dm-head-${id}`,
      'aria-expanded': String(open), 'aria-controls': `dm-body-${id}`, onclick: () => this.goto(id)},
      this.el('span', {class: 'dm-num', text: String(index)}),
      this.el('span', {class: 'dm-title', text: title}),
      guided?null:said);
    const body = this.el('div', {class: 'dm-body', id: `dm-body-${id}`, hidden: open ? undefined : ''});
    body.hidden = !open;
    if (guided) {
      head.setAttribute('aria-label',title);
      if(open)head.setAttribute('aria-current','step');
      if(open)body.append(this.el('div',{class:'dm-step-title'},this.el('strong',{text:title}),said));
    }
    if(children){
      body.append(...children);
      if(!guided || next)body.append(this.el('button',{type:'button',class:'dm-confirm',
        text:guided?NEXT_LABEL[next]:'확인',
        onclick:()=>this.showStep(next)}));
    }
    return this.el('section', {class: 'dm-step'}, head, body);
  }
  tools(...buttons) {return this.el('div', {class: 'dm-tools'}, ...buttons);}
  button(id, label, onclick, pressed) {
    return this.el('button', {type: 'button', id, text: label, onclick,
      'aria-pressed': pressed === undefined ? undefined : String(pressed)});
  }
  table(id, rows, empty) {
    const list = this.el('ul', {class: 'dm-rows'});
    if (!rows.length) list.append(this.el('li', {class: 'dm-row dm-row-empty', text: empty}));
    for (const row of rows) list.append(row);
    return this.el('div', {class: 'dm-table', id}, list);
  }
  field(label, input) {return this.el('label', {class: 'dm-field'}, this.el('span', {text: label}), input);}
  number(id, value, {min, max, step = '1', oninput}) {
    return this.el('input', {type: 'number', id, value: String(value), min: String(min), max: max === undefined ? undefined : String(max),
      step, oninput: event => oninput(event.target.value)});
  }
  radio(name, id, label, checked, onchange) {
    const input = this.el('input', {type: 'radio', name, id, checked: checked ? '' : undefined, onchange: () => onchange()});
    input.checked = checked;
    return this.el('label', {class: 'dm-choice'}, input, this.el('span', {text: label}));
  }

  planningSummary() {
    const p = this.state.schedule_planning;
    return p ? `이착륙 간격 ${p.fato_headway_s}초, 다음 비행 전 ${p.turnaround_recovery_s ?? '—'}초 추가` : '서버 기본값 확인 필요';
  }
  planningStep() {
    const p = this.state.schedule_planning;
    if (!p) return [this.el('p', {class: 'sim-error', text: '계획 기준 불러오기 실패, 생성 시 서버 기본값 사용'}),
      this.button('dm-planning-retry', '기준 다시 불러오기', async () => {await this.readWeightDefaults(); this.repaint();})];
    const rows = [];
    const control = (key, label, help, phase = false) => {
      const value = phase ? p.phase_floor_s?.[key] : p[key];
      const input = this.number(`dm-planning-${key}`, value, {min: 0, max: 3600, step: '0.1',
        oninput: raw => {
          const n = raw.trim() === '' ? null : Number(raw);
          const valid = n !== null && Number.isFinite(n) && n >= 0 && n <= 3600;
          input.setAttribute('aria-invalid', String(!valid));
          const current = this.state.schedule_planning;
          this.state = {...this.state, schedule_planning: phase
            ? {...current, phase_floor_s: {...current.phase_floor_s, [key]: n}}
            : {...current, [key]: n}};
          this.summaryNodes.get('planning').textContent = valid ? this.planningSummary() : '0~3600초 범위 확인 필요';
        }});
      // What a figure means is its description on hover (the title is read as the field's description);
      // the model's own figures beside a phase floor are values, so they stay on the page.
      if (!phase) input.setAttribute('title', help);
      return this.el('div', {}, this.field(`${label} (초)`, input), phase ? this.el('p', {class: 'dm-note', text: help}) : null);
    };
    rows.push(control('fato_headway_s', '같은 이착륙 지점 사용 간격', '같은 패드의 이륙과 착륙이 공유하는 간격\n다른 FATO는 동시 사용 가능, 0이어도 패드 점유 시간은 보호\n새로 생성하는 계획에만 적용, 실제 운항 중 PSU 허가 기준은 변경 없음'));
    rows.push(control('arrival_entry_headway_s', '같은 진입점 사용 간격', '여러 출발지와 착륙 FATO가 같은 최종 진입점을 쓰면 함께 예약, 현재 PSU 기준 150초'));
    rows.push(control('native_air_allowance_s', '예상 비행시간 보정', '교통 없는 FastPhysics + SimpleFlight 12편 관측으로 잡은 계획 보정, 항로 순항 거리와 실제 비행 제어는 변경 없음'));
    rows.push(control('turnaround_recovery_s', '다음 비행 전 추가 대기', '충전과 승객 처리 후 추가하는 시간 (120초 = 2분)\n반복 운항은 도착지에서 이어지며, 기체별 준비 및 회복 완료와 주기장 충전 완료 중 늦은 시각에 다음 편 배정\n대표 에너지 모델의 20% 예비잔량을 남길 수 없는 편은 미수송 수요로 표시'));
    const advanced = this.el('details', {class: 'dm-planning-advanced'}, this.el('summary', {text: '단계별 최소 시간',
      title: '계산시간이 입력값보다 짧을 때만 하한 적용, 순항은 항로별 계산값 유지\n값은 물리 비행 실측이 아닌 현재 모델의 계획 계산 결과'}));
    for (const [key, label] of [['gate_out','출발 지상이동'],['takeoff','수직 이륙'],['climb','상승 전환'],['descent','강하 전환'],['landing','수직 착륙'],['gate_in','도착 지상이동']]) {
      advanced.append(control(key, label, `모델 평균 ${p.phase_mean_s?.[key] ?? '—'}초, 서버 기준${this.planningDefaults?.phase_floor_s?.[key] ?? '—'}초`, true));
    }
    rows.push(advanced, this.button('dm-planning-reset', '계획 기준만 기본값으로', () => {
      this.state = {...this.state, schedule_planning: structuredClone(this.planningDefaults)}; this.repaint();
    }));
    return rows;
  }

  // ---- 1. which vertiports ----------------------------------------------
  scopeSummary() {return `${this.state.scope.length} / ${this.records.length}곳`;}
  // The decks a study covers are a network, not nineteen separate choices: once
  // there is a 울산 beside a 수도권, picking one of them is the usual request
  // and ticking eleven boxes to get it is the wrong way to ask.
  scopeGroups() {
    const groups = new Map();
    for (const record of this.records) {
      const name = String(record.group ?? '').trim() || '미분류';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(record);
    }
    // Alphabetical, but anything still unfiled sinks: it is a to-do, not a place.
    return [...groups].sort(([a], [b]) =>
      (a === '미분류') - (b === '미분류') || a.localeCompare(b, 'ko'));
  }
  setGroupScope(records, on) {
    const ids = new Set(this.state.scope);
    for (const record of records) on ? ids.add(record.id) : ids.delete(record.id);
    this.setScope([...ids]);
  }
  scopeStep() {
    const guided=this.viewMode==='custom';
    const normal=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
    const rows=[],groups=[];
    for(const [name,members] of this.scopeGroups()){
      // The heading always identifies the classification, even for one group.
      const count=this.el('small');
      const group={members:[],visible:members};
      const toggle=this.el('button',{type:'button',class:'dm-mini',id:'dm-group-'+name,
        onclick:()=>this.setGroupScope(group.visible,!group.all)});
      const head=this.el('li',{class:'dm-row dm-row-group','data-group':name},
        this.el('div',{class:'dm-row-name'},this.el('strong',{text:name}),count),toggle);
      rows.push(head);groups.push(Object.assign(group,{head,count,toggle}));
      for(const record of members){
        const id='dm-scope-'+record.id;
        const box=this.el('input',{type:'checkbox',id,onchange:()=>this.toggleScope(record.id)});
        const title=this.el('strong',{text:record.name});
        const row=this.el('li',{class:'dm-row','data-id':record.id,'data-group':name},box,
          this.el('label',{class:'dm-row-name',for:id},title,
            this.el('small',{text:`주기장 ${record.gates}곳, 이착륙장 ${(record.fatos??[]).length}곳`})),
          this.el('button',{type:'button',class:'dm-mini',text:'보기',onclick:()=>this.onFocus(record)}));
        group.members.push({row,box,title,record,text:normal([name,record.id,record.name].join(' '))});
        rows.push(row);
      }
    }
    const scrap=this.button('demand-scrap',this.scrapping?'영역 선택 끄기':'지도에서 영역 선택',
      ()=>this.setScrapping(!this.scrapping),this.scrapping);
    scrap?.setAttribute?.('title',SCRAP_HINT);
    const table=this.table('demand-scope-table',rows,'저장된 버티포트 없음, 운용 환경에서 추가');
    let visible=null;
    const all=this.button('demand-scope-all','전체 선택',()=>visible?this.setGroupScope(visible,true):this.setScope(this.records.map(r=>r.id)));
    const none=this.button('demand-scope-none','모두 해제',()=>visible?this.setGroupScope(visible,false):this.setScope([]));
    const tools=this.tools(scrap,all,none);
    const search=this.el('input',{type:'search',id:'demand-scope-search',placeholder:'버티포트 이름, 분류 또는 ID',
      maxlength:80,'aria-label':'버티포트 검색','aria-controls':'demand-scope-table'});
    search.value=this.scopeQuery??'';
    const picked=this.button('demand-scope-picked','선택만 보기',()=>{
      this.scopePicked=!this.scopePicked;filter();
    });
    const status=this.el('p',{role:'status',id:'demand-scope-result',class:'dm-note'});
    const setText=(node,text)=>{if(node.textContent!==text)node.textContent=text;};
    // Selection changes only touch the existing boxes, group totals and the
    // derived readouts. Keep the scroll offset and focus even on long lists.
    const update=()=>{
      const ids=new Set(this.state.scope),term=guided?normal(search.value):'',only=guided&&this.scopePicked;
      visible=term||only?[]:null;
      for(const group of groups){
        group.visible=[];
        let n=0;
        for(const {row,box,record,title,text} of group.members){
          const checked=ids.has(record.id);
          const hide=Boolean((only&&!checked)||(term&&!text.includes(term)&&!normal(title.textContent).includes(term)));
          if(box.checked!==checked)box.checked=checked;
          if(row.getAttribute('aria-selected')!==String(checked))row.setAttribute('aria-selected',String(checked));
          if(row.hidden!==hide)row.hidden=hide;
          if(hide)continue;
          group.visible.push(record);
          if(checked)n++;
        }
        visible?.push(...group.visible);
        const total=group.visible.length;
        group.head.hidden=!total;
        group.all=n===total;
        group.head.setAttribute('data-state',group.all?'all':n?'some':'none');
        setText(group.count,n+' / '+total+'곳');
        setText(group.toggle,group.all?'이 분류 해제':'이 분류 선택');
      }
      if(!guided)return;
      picked.setAttribute('aria-pressed',String(Boolean(only)));
      setText(all,visible?'결과 선택':'전체 선택');
      setText(none,visible?'결과 해제':'모두 해제');
      all.disabled=Boolean(only||!this.records.length||visible?.length===0);
      none.disabled=!ids.size||visible?.length===0;
      status.hidden=!visible;
      if(visible)setText(status,visible.length?'검색 결과 '+visible.length+'곳':'일치하는 버티포트가 없습니다.');
    };
    const filter=()=>{this.scopeQuery=search.value;table.scrollTop=0;update();};
    search.oninput=filter;
    search.onkeydown=event=>{
      if(event.key!=='Escape'||event.isComposing||!search.value)return;
      event.preventDefault();event.stopPropagation();search.value='';filter();
    };
    update();
    if(!guided)return [tools,table];
    this.refreshScope=update;
    return [this.el('div',{class:'dm-scope-filter'},search,picked),tools,status,table];
  }

  // ---- Connections and scheduling --------------------------------
  // The distance rule and the operator's individual cuts are independent.
  // Keep editing the same input while the count, list and map change.
  connectionStep() {
    const {scope, distances, range}=this.state;
    if (scope.length<2||!scope.includes(this.focused)) this.focused=null;
    const back=()=>{this.focused=null;this.repaint();};
    const result=this.el('p',{class:'dm-note',role:'status',id:'demand-distance-status'});
    const redraw=()=>{
      const view=this.connectionRows();
      table.replaceChildren(...view);
      const error=rangeError(this.state.range);
      const limited=allPairs(scope,this.state).filter(pair=>outsideRange(pair.key,this.state)).length;
      result.textContent=error || (!distances?'항로 정보를 불러오지 못했습니다.':
        this.state.range?`거리 조건에서 제외한 구간 ${limited}쌍`:'');
      result.hidden=!result.textContent;
      result.setAttribute('data-error',String(Boolean(error||!distances)));
    };
    const field=key=>this.number('demand-distance-'+key,range?.[key]??'',{min:0,step:'any',oninput:()=>{
      this.state={...this.state,range:low.value||high.value?{min:low.value,max:high.value}:null};
      redraw();this.paintFigures();this.paintMap();
    }});
    const low=field('min'),high=field('max');
    low.placeholder='0';high.placeholder='제한 없음';
    low.disabled=high.disabled=!distances;
    const clear=this.button('demand-distance-clear','제한 해제',()=>{
      this.state={...this.state,range:null};this.repaint();
    });
    const rule=this.el('div',{class:'dm-range'},
      this.field('최소 거리 (km)',low),this.field('최대 거리 (km)',high),clear);
    const tools=this.tools(
      this.button('demand-link-all','모두 연결',()=>{
        this.state={...this.state,broken:[],excluded:[]};this.repaint();
      }),
      this.button('demand-link-none','모두 끊기',()=>{
        this.state={...this.state,broken:allPairs(scope).map(pair=>pair.key)};this.repaint();
      }));
    if(this.focused)tools.append(this.button('demand-link-back','전체 목록',back));
    if(!distances&&this.api.network)tools.append(this.button('demand-network-retry','항로 다시 불러오기',()=>{
      this.catalogReady=false;this.render(this.root);
    }));
    const table=this.el('div',{class:'dm-table',id:'demand-pair-table'});
    redraw();
    return [rule,result,tools,...(this.focused?[this.el('p',{class:'dm-note',text:`${this.known(this.focused).name} 연결 구간`})]:[]),table];
  }

  connectionRows() {
    const {scope,distances,excluded}=this.state;
    const list=this.el('ul',{class:'dm-rows'});
    if(scope.length<2){
      list.append(this.el('li',{class:'dm-row dm-row-empty',text:'버티포트 2곳 이상 선택'}));
    }else if (!this.focused){
      const counts=pairCounts(scope,this.state);
      for(const port of this.scopeRecords()){
        const select=()=>{
          this.focused=port.id;this.repaint();this.root?.querySelector('#demand-link-back')?.focus?.();
        };
        const enabled=!excluded.includes(port.id),links=counts.get(port.id);
        const box=this.el('input',{type:'checkbox',id:'dm-pair-'+port.id,'aria-label':port.name,
          onchange:()=>this.toggleParticipant(port.id)});
        box.checked=enabled;
        list.append(this.el('li',{class:'dm-row','data-state':enabled&&links?'on':'off'},box,
          this.el('button',{type:'button',class:'dm-row-name dm-row-pick',onclick:select},this.el('strong',{text:port.name}),
          this.el('small',{text:enabled?`연결 ${links}개`:'제외'})),
          this.el('button',{type:'button',class:'dm-mini',text:'구간 보기',onclick:select})));
      }
    }else{
      for(const pair of allPairs(scope,this.state)){
        if(pair.from!==this.focused && pair.to!==this.focused)continue;
        const other=this.known(pair.from===this.focused?pair.to:pair.from);
        const bounds=distances?.get(pair.key),blocked=outsideRange(pair.key,this.state);
        const distance=bounds?(bounds.min.toFixed(1)===bounds.max.toFixed(1)?
          bounds.max.toFixed(1):bounds.min.toFixed(1)+'–'+bounds.max.toFixed(1))+' km':'왕복 항로 미확인';
        const box=this.el('input',{type:'checkbox',id:'dm-link-'+other.id,'aria-label':other.name,
          onchange:()=>this.cutPair(pair.key)});
        box.checked=pair.kept;box.disabled=blocked;
        list.append(this.el('li',{class:'dm-row','data-state':pair.kept?'on':'off'},box,
          this.el('label',{class:'dm-row-name',for:'dm-link-'+other.id},
            this.el('strong',{text:other.name}),this.el('small',{text:distance})),
          this.el('label',{class:'dm-row-note',for:'dm-link-'+other.id,text:blocked?'거리 제한':pair.kept?'연결':'끊김'})));
      }
    }
    return [list];
  }

  schedulingStep() {
    const pct=this.state.demand.capacity_pct;
    const set=value=>{
      const capacity_pct=Number(value);
      this.state={...this.state,demand:{...this.state.demand,capacity_pct}};
      if(value!=='')slider.value=String(value);
      this.paintFigures();
    };
    const number=this.number('demand-capacity-percent',pct,{min:1,max:100,oninput:set});
    number.setAttribute('aria-label','수요 (%)');
    const slider=this.el('input',{type:'range',id:'demand-capacity-slider',min:'1',max:'100',step:'1',
      value:String(pct),'aria-label':'수요 (%)',oninput:e=>{number.value=e.target.value;set(e.target.value);}});
    this.demandFigure=this.el('strong',{id:'demand-trips'});
    const section=this.el('div',{class:'dm-target'},
      this.el('div',{class:'dm-target-value'},this.el('label',{for:'demand-capacity-percent',text:'수요'}),
        number,this.el('span',{text:'%'})),
      slider,
      this.el('div',{class:'dm-presets'},...[1,25,50,75,100].map(p=>this.el('button',{
        type:'button',class:'adt-btn adt-btn--s',text:p+'%',onclick:()=>{number.value=String(p);set(p);}}))),
      this.el('div',{class:'dm-figure'},this.el('span',{text:'예상 수요'}),this.demandFigure));
    this.paintDemand();
    return [section];
  }

  paintDemand(){
    if(!this.demandFigure)return;
    if(this.viewMode!=='custom'){this.demandFigure.textContent=this.demandReading();return;}
    const pct=this.state.demand.capacity_pct;
    const ok=Number.isInteger(pct)&&pct>=1&&pct<=100;
    const estimate=ok?this.estimate():null;
    this.demandFigure.textContent=!ok?'1~100 사이의 정수를 입력하세요.':estimate?
      `${count(estimate.target_passengers)}명`:'스케줄링 시 계산';
    this.demandFigure.setAttribute('data-error',String(!ok));
  }

  capacityKey(){
    if(this.state.demand.mode!=='capacity')return null;
    const {request}=buildRequest(this.state,this.records);
    if(!request)return null;
    return JSON.stringify({...request,demand:{...request.demand,capacity_pct:100}});
  }
  estimate(){
    if(!this.probe||this.probe.key!==this.capacityKey())return null;
    const pct=this.state.demand.capacity_pct,peak=this.probe.capacity.reference_passengers;
    return {...this.probe.capacity,percent:pct,target_passengers:peak?Math.max(1,Math.round(peak*pct/100)):0};
  }
  async calculateCapacity(){
    if(this.calculating)return this.calculating;
    const {request,errors}=buildRequest(this.state,this.records);
    if(errors){this.say(errors.join(', '),{error:true});return false;}
    const key=this.capacityKey(),revision=this.loadRevision;
    if(!key||!this.api?.capacity)return false;
    const run=async()=>{
      try{
        const {capacity,seed}=await this.api.capacity(request);
        if(this.loadRevision!==revision||!this.root)return false;
        if(this.catalogChanged()||key!==this.capacityKey()){
          this.say('계산 중 조건이 바뀌었습니다. 운항 조건을 다시 검토하세요.',{error:true});
          return false;
        }
        if(!Number.isSafeInteger(capacity?.reference_passengers)||!Number.isSafeInteger(seed))
          throw new Error('최대 탑승 인원을 확인할 수 없습니다.');
        this.state={...this.state,seed:{mode:'fixed',value:seed}};
        this.probe={capacity,key:this.capacityKey()};
        this.repaint();
        this.say('');
        return true;
      }catch(error){
        if(this.loadRevision===revision)this.say(error.message,{error:true});
        return false;
      }
    };
    this.calculating=run().finally(()=>{this.calculating=null;});
    return this.calculating;
  }
  catalogChanged(){
    return this.viewMode==='custom' && this.catalogRevision!==this.api.catalog?.()?.revision;
  }
  reviewSettings(options){
    if(this.preparing)return null;
    if(this.catalogChanged()&&this.root){
      this.render(this.root);
      this.say('항로가 바뀌었습니다. 연결을 확인하고 스케줄링을 다시 시작하세요.',{error:true});
      return null;
    }
    if(this.viewMode==='custom')return this.generate();
    if(this.capacityKey()&&!this.estimate()){
      if(!this.api?.capacity){this.say('운항 조건 계산 기능에 연결할 수 없습니다.',{error:true});return null;}
      if(this.pendingReview)return this.pendingReview;
      this.pendingReview=this.calculateCapacity().then(ok=>ok&&this.canReview()?this.openSummary(options):null)
        .finally(()=>{this.pendingReview=null;});
      return this.pendingReview;
    }
    return this.openSummary(options);
  }
  demandReading(){
    const demand=this.state.demand;
    if(demand.mode==='window')return `${count(demand.window_trips)}명`;
    if(demand.mode!=='capacity')return `${count(dailyTrips(demand))}명`;
    const estimate=this.estimate();
    return estimate?`${count(estimate.target_passengers)}명`:`${demand.capacity_pct}%`;
  }
  demandStep() {
    const demand = this.state.demand;
    const setDemand = patch => {this.state = {...this.state, demand: {...this.state.demand, ...patch}}; this.paintFigures();};
    const baseline = this.el('div', {class: 'dm-inline dm-indent'},
      this.field('기준 교통량 (명/일)', this.number('demand-baseline', demand.baseline, {min: 0, step: '1000', oninput: value => setDemand({baseline: Number(value)})})),
      this.field('UAM 전환률 (%)', this.number('demand-conversion', demand.conversion_pct, {min: 0, max: 100, step: '0.1', oninput: value => setDemand({conversion_pct: Number(value)})})));
    const direct = this.el('div', {class: 'dm-inline dm-indent'},
      this.field('1일 이용객 (명)', this.number('demand-riders', demand.riders, {min: 0, step: '100', oninput: value => setDemand({riders: Number(value)})})));
    const mode = value => {this.state = {...this.state, demand: {...this.state.demand, mode: value}}; this.repaint();};
    const capacity=demand.mode==='capacity', estimate=this.estimate();
    const optimize=demand.objective==='max_flights';
    const objective=this.el('select',{id:'demand-objective',onchange:event=>{
      setDemand({objective:event.target.value});
      this.repaint();
    }},
      this.el('option',{value:'max_flights',text:'운항 편수 우선'}),
      this.el('option',{value:'passengers',text:'탑승 인원 우선'}));
    objective.value=optimize?'max_flights':'passengers';
    this.demandFigure = this.el('strong', {id: 'demand-trips', text:this.demandReading()});
    const setPercent=value=>{
      setDemand({capacity_pct:Number(value)});
      if(value!=='')slider.value=String(value);
    };
    const percent=this.number('demand-capacity-percent',demand.capacity_pct,{min:1,max:100,oninput:setPercent});
    const slider=this.el('input',{type:'range',min:'1',max:'100',step:'1',value:String(demand.capacity_pct),
      'aria-label':'시험 최대 대비 목표 (%)',id:'demand-capacity-slider',
      oninput:e=>{percent.value=e.target.value;setPercent(e.target.value);}});
    const settings=this.el('div',{class:'dm-capacity'},
      this.el('div',{class:'dm-percent'},slider,percent,this.el('span',{text:'%'})),
      this.el('div',{class:'dm-presets'},...[50,70,80,90,100].map(pct=>this.el('button',{
        type:'button',class:'adt-btn adt-btn--s',text:`${pct}%`,onclick:()=>{percent.value=String(pct);setPercent(pct);}}))),
      this.el('div',{class:'dm-benchmark'},this.el('span',{text:'시험 최대'}),
        this.el('strong',{id:'demand-capacity-result',text:estimate?
          `${count(estimate.reference_passengers)}명, ${count(estimate.reference_flights)}편`:'계산 전'})),
      this.el('button',{type:'button',id:'demand-capacity-check',class:'adt-btn',text:'수송력 계산',
        onclick:()=>void this.calculateCapacity()}),
      this.el('p',{class:'dm-note',text:optimize?
        '시험에서 운항 편수가 가장 많은 시간표의 탑승 인원에 목표 비율을 적용합니다.':
        '같은 기체와 항로로 두 번 시험해 탑승 인원이 더 많은 시간표를 기준으로 삼습니다. 계산한 배정 번호는 유지됩니다.'}));
    const windowCount=this.field('운항 시간 내 승객',this.number('demand-window-trips',demand.window_trips,
      {min:1,oninput:value=>setDemand({window_trips:Number(value)})}));
    const timing=this.el('select',{id:'demand-od-timing',onchange:e=>setDemand({od_timing:e.target.value})},
      this.el('option',{value:'compare',text:optimize?'두 방식 중 운항 편수가 많은 안':'두 방식 중 탑승 인원이 많은 안'}),
      this.el('option',{value:'proportional',text:'시간대마다 같은 구간 비중'}));
    timing.value=demand.od_timing??'compare';
    const scope = this.state.scope;
    const counts = pairCounts(scope, this.state);
    const excluded = new Set(this.state.excluded);
    const rows = this.scopeRecords().map(record => {
      const on = !excluded.has(record.id);
      const box = this.el('input', {type: 'checkbox', id: `dm-pair-${record.id}`, checked: on ? '' : undefined,
        onchange: () => this.toggleParticipant(record.id)});
      box.checked = on;
      const links = counts.get(record.id) ?? 0;
      // The row wears the same two colours the map does, so the list and the
      // network say the same thing about the same facility.
      return this.el('li', {class: 'dm-row', 'data-id': record.id, 'data-state': on && links ? 'on' : 'off',
        'aria-selected': String(this.focused === record.id)},
        box,
        this.el('button', {type: 'button', class: 'dm-row-name dm-row-pick',
          onclick: () => {this.focused = this.focused === record.id ? null : record.id; this.repaint();}},
          this.el('strong', {text: record.name}), this.el('small', {text: `연결 ${links}개`})),
        this.el('span', {class: 'dm-row-note', text: on ? (links ? '' : '고립') : '제외'}));
    });
    const live = livePairs(scope, this.state).length, total = allPairs(scope, this.state).length;
    const linkTools = this.tools(
      this.button('demand-link-all', '모두 연결', () => {this.state = {...this.state, broken: [], excluded: []}; this.repaint();}),
      this.button('demand-link-none', '모두 끊기', () => {this.state = {...this.state, broken: allPairs(this.state.scope, {}).map(pair => pair.key)}; this.repaint();}));
    return [
      this.field('편성 목표',objective),
      this.el('p',{class:'dm-note',text:optimize?
        '충전기와 운반차, 주기장, 유도로, 이착륙장, 항로를 함께 예약합니다. 편수가 같으면 더 많이 태운 안을 선택합니다.':
        '충전기와 운반차, 주기장, 유도로, 이착륙장, 항로를 함께 예약합니다. 탑승 인원이 같으면 편수가 더 많은 안을 선택합니다.'}),
      this.radio('demand-mode','demand-mode-capacity','시험 수송력의 비율',capacity,()=>mode('capacity')),
      ...(capacity?[settings]:[]),
      this.radio('demand-mode','demand-mode-window','운항 시간 내 승객 직접 입력',demand.mode==='window',()=>mode('window')),
      ...(demand.mode==='window'?[windowCount]:[]),
      this.radio('demand-mode', 'demand-mode-direct', '1일 이용객 직접 입력', demand.mode === 'direct', () => mode('direct')),
      ...(demand.mode==='direct'?[direct]:[]),
      this.radio('demand-mode', 'demand-mode-baseline', '기준 교통량 × 전환률', demand.mode === 'baseline', () => mode('baseline')),
      ...(demand.mode==='baseline'?[baseline]:[]),
      this.el('div',{class:'dm-figure'},this.el('span',{id:'dm-demand-label',text:capacity?(estimate?'목표 인원':'목표 비율'):demand.mode==='window'?'운항 시간 내 승객':'하루 수요'}),this.demandFigure),
      ...(!capacity?[this.field('구간별 시간 배정',timing),
        this.el('p',{class:'dm-note',text:'비교할 때는 시간대별 총인원과 구간별 하루 총인원을 유지하면서 왕복 승객을 같은 시간대에 모은 안도 계산합니다.'})]:[]),
      ...(!capacity&&demand.mode!=='window'?[this.el('p',{class:'dm-note',text:'24시간 수요 중 운항 시간에 해당하는 인원만 배정합니다.'})]:[]),
      this.el('h4', {class: 'dm-sub', text: `수요를 요청할 구간 ${live} / ${total}쌍`}),
      linkTools,
      // The key names the two line styles; how to use them is said on hover.
      this.el('p', {class: 'dm-key', title: `${PAIR_HINT}\n항로는 이 설정 중 옅게 표시`},
        this.el('span', {class: 'dm-key-item dm-key-on', text: '연결'}),
        this.el('span', {class: 'dm-key-item dm-key-off', text: '끊김'})),
      this.table('demand-pair-table', rows, '버티포트 2곳 이상 선택'),
      ...this.weightSection(),
    ];
  }

  // ---- how much of the day each deck carries -----------------------------
  weightSection() {
    const rows = this.weightRows();
    this.weightInputs = new Map();
    const head = this.el('li', {class: 'dm-row dm-row-weight dm-row-head'},
      this.el('span', {text: '버티포트'}),
      ...DIRECTIONS.map(([, label]) => this.el('span', {text: label})));
    const items = rows.map(row => {
      const bars = {}, inputs = {};
      const share = this.el('small', {class: 'dm-weight-share', text: this.weightShareText(row)});
      const name = this.el('div', {class: 'dm-row-name'},
        this.el('strong', {text: row.name}), share);
      const item = this.el('li', {class: 'dm-row dm-row-weight', 'data-id': row.id,
        'data-state': row.departure === 0 && row.arrival === 0 ? 'off' : 'on',
        'data-changed': String(row.changed)}, name);
      for (const [direction] of DIRECTIONS) {
        bars[direction] = this.el('i', {class: 'dm-weight-fill'});
        bars[direction].style.width = `${Math.round(row[`${direction}_share`] * 100)}%`;
        inputs[direction] = this.number(`dm-weight-${row.id}-${direction}`, row[direction],
          {min: WEIGHT_MIN, max: WEIGHT_MAX, step: String(WEIGHT_STEP),
           oninput: value => this.setWeight(row.id, direction, value)});
        item.append(this.el('div', {class: 'dm-weight-cell'}, inputs[direction],
          this.el('span', {class: 'dm-weight-bar'}, bars[direction])));
      }
      this.weightInputs.set(row.id, {item, inputs, bars, share});
      return item;
    });
    this.weightFigure = this.el('strong', {id: 'demand-weight-summary', text: describeWeights(rows)});
    return [
      this.el('h4', {class: 'dm-sub', text: '버티포트별 수요 비율', title: WEIGHT_HINT}),
      this.tools(
        this.button('demand-weight-reference', '기본값 (받은 자료)', () => this.resetWeights('reference')),
        this.button('demand-weight-flat', '모두 100%', () => this.resetWeights('flat'))),
      this.el('div', {class: 'dm-figure'}, this.el('span', {text: '분배'}), this.weightFigure),
      this.table('demand-weight-table', [head, ...items], '버티포트 미선택'),
    ];
  }

  // ---- the operating day ---------------------------------------------
  hoursStep() {
    const set = patch => {this.state = {...this.state, operating: {...this.state.operating, ...patch}}; this.paintFigures();};
    this.hoursFigure = this.el('strong', {id: 'demand-hours', text: describeHours(this.state.operating)});
    const release=this.viewMode==='custom'?null:this.el('select',{id:'demand-release','aria-label':'시간대 수요 배치',onchange:event=>set({demand_release:event.target.value})},
      this.el('option',{value:'spread',text:'운영 구간 안에 나눠 배치'}),
      this.el('option',{value:'hour_start',text:'시간대 시작에 일괄 배치'}));
    if(release)release.value=this.state.operating.demand_release??'spread';
    return [
      this.el('div', {class: 'dm-inline'},
        this.field('운항 시작', this.el('input', {type: 'time', id: 'demand-start', value: this.state.operating.start,
          oninput: event => set({start: event.target.value})})),
        this.field('운항 종료', this.el('input', {type: 'time', id: 'demand-end', value: this.state.operating.end,
          oninput: event => set({end: event.target.value})}))),
      this.el('div', {class: 'dm-figure'}, this.el('span', {text: '운항 시간'}), this.hoursFigure),
      ...(release?[this.field('시간대 수요 배치',release)]:[]),
    ];
  }

  // ---- the seed -------------------------------------------------------
  seedSummary() {
    const value = resolveSeed(this.state.seed);
    return this.state.seed.mode === 'fixed' ? (value === null ? '배정 번호 확인 필요' : `배정 번호 ${value}`) : '매번 새로 배정';
  }
  seedStep() {
    const seed = this.state.seed;
    const mode = value => {this.state = {...this.state, seed: {...this.state.seed, mode: value}}; this.repaint();};
    const input = this.number('demand-seed', seed.value, {min: 1, step: '1',
      oninput: value => {
        this.state = {...this.state, seed: {...this.state.seed, value}};
        input.setAttribute('aria-invalid', String(resolveSeed(this.state.seed) === null));
        this.paintFigures();
      }});
    if (seed.mode !== 'fixed') {input.setAttribute('disabled', ''); input.disabled = true;}
    return [
      this.radio('demand-seed-mode', 'demand-seed-random', '매번 새로 배정', seed.mode !== 'fixed', () => mode('random')),
      this.radio('demand-seed-mode', 'demand-seed-fixed', '동일 조건 반복', seed.mode === 'fixed', () => mode('fixed')),
      this.el('div', {class: 'dm-inline dm-indent', title: SEED_HINT}, this.field('배정 번호', input)),
    ];
  }

  // ---- 5. what stands on the decks --------------------------------------
  fleetSummary() {
    const totals = fleetTotals(fleetRows(this.scopeRecords(), this.state.fleet));
    return `기체 ${totals.aircraft}대, ${count(totals.seats)}석`;
  }
  // What the operator wants to fly themselves, decided with the plan rather
  // than bolted onto the console that runs it. Nothing is assigned here: the
  // day picks a matching flight when it is opened and running.
  manualRequest() {
    const asked = this.state.manual ?? {};
    return {want: Boolean(asked.want), seats: asked.seats || null, vertiport: asked.vertiport || null};
  }
  // The flight by hand is over, and the wish for it: the next one is asked for with one press again.
  manualOver() {
    if (!this.manualRequest().want) return;
    this.state = {...this.state, manual: {...this.manualRequest(), want: false}};
    this.repaint();
  }
  manualSummary() {
    const asked = this.manualRequest();
    if (!asked.want) return '수동 비행 없음, 전부 자동 비행';
    const seats = asked.seats ? `${asked.seats}인` : '아무 기체';
    const port = asked.vertiport ? (this.known(asked.vertiport)?.name ?? asked.vertiport) : '아무 출발지';
    return `${seats}, ${port}에서 한 대 배정 요청`;
  }
  manualStep() {
    const asked = this.manualRequest();
    const set = patch => {
      this.state = {...this.state, manual: {...this.manualRequest(), ...patch}};
      this.onManualRequest(this.manualRequest());
      this.repaint();
    };
    const want = this.el('input', {type: 'checkbox', id: 'demand-manual-want',
      onchange: event => set({want: Boolean(event.target.checked)})});
    want.checked = asked.want;
    if (asked.want) want.setAttribute('checked', '');
    const seats = this.el('select', {id: 'demand-manual-seats',
      onchange: event => set({seats: event.target.value || null})});
    for (const [value, label] of MANUAL_SEATS) seats.append(this.el('option', {value, text: label}));
    seats.value = asked.seats ?? '';
    const port = this.el('select', {id: 'demand-manual-port',
      onchange: event => set({vertiport: event.target.value || null})});
    port.append(this.el('option', {value: '', text: '아무 출발지'}));
    for (const record of this.scopeRecords()) port.append(this.el('option', {value: record.id, text: record.name ?? record.id}));
    port.value = asked.vertiport ?? '';
    if (!asked.want) {
      for (const node of [seats, port]) {node.setAttribute('disabled', ''); node.disabled = true;}
    }
    // A step body is the list of things in it, the way every other step's is.
    return [
      this.el('label', {class: 'dm-manual-want',
        title: '새 계획에서 선택한 인승과 출발지의 첫 편을 가능한 이른 시간에 우선 배치\n수요, 항로, 자원 조건 유지, 기존 계획은 변경 없음\n수동 조종 중 배속 ×1'}, want,
        this.el('span', {text: '한 대 직접 조종'})),
      this.el('div', {class: 'dm-manual-row'},
        this.el('label', {class: 'dm-manual-field'}, this.el('span', {text: '기체'}), seats),
        this.el('label', {class: 'dm-manual-field'}, this.el('span', {text: '출발지'}), port))];
  }
  fleetStep() {
    const fleet = this.state.fleet;
    const setFleet = patch => {this.state = {...this.state, fleet: {...this.state.fleet, ...patch}}; this.repaint();};
    const fill = this.el('select', {id: 'demand-fill', onchange: event => setFleet({fill: event.target.value})});
    for (const [id, label] of FILL_MODES) fill.append(this.el('option', {value: id, text: label, selected: id === fleet.fill ? '' : undefined}));
    fill.value = fleet.fill;
    const per = this.number('demand-fill-count', fleet.count, {min: 0, step: '1',
      oninput: value => {this.state = {...this.state, fleet: {...this.state.fleet, count: Number(value)}}; this.paintFigures();}});
    if (fleet.fill !== 'count') {per.setAttribute('disabled', ''); per.disabled = true;}
    const seat = this.el('select', {id: 'demand-seat', onchange: event => setFleet({seat_class: event.target.value})});
    for (const [id, label] of SEAT_CHOICES) seat.append(this.el('option', {value: id, text: label, selected: id === fleet.seat_class ? '' : undefined}));
    seat.value = fleet.seat_class;
    // One column per size, so a deck can start the day with a mix rather than
    // with one kind of aircraft repeated.
    const head = this.el('li', {class: 'dm-row dm-row-fleet dm-row-head'},
      this.el('span', {text: '시설'}), ...SEAT_CLASSES.map(item => this.el('span', {text: item.label})));
    // The rows are held onto so a spinner can update its own row in place. A
    // full redraw would replace the arrow under the cursor between clicks.
    this.fleetInputs = new Map();
    const rows = fleetRows(this.scopeRecords(), fleet).map(row => {
      const summary = this.el('small', {text: this.fleetLine(row)});
      const item = this.el('li', {class: 'dm-row dm-row-fleet', 'data-id': row.id,
        'data-state': this.fleetState(row), 'aria-selected': String(row.custom)},
        this.el('div', {class: 'dm-row-name'}, this.el('strong', {text: row.name}), summary));
      const inputs = {};
      for (const seatClass of SEAT_CLASSES) {
        inputs[seatClass.id] = this.number(`dm-fleet-${row.id}-${seatClass.id}`, row.mix[seatClass.id],
          {min: 0, max: row.gates, step: '1', oninput: value => this.setMix(row.id, seatClass.id, value)});
        inputs[seatClass.id].setAttribute('aria-label', `${row.name} ${seatClass.seats}인승 배치 대수`);
        item.append(inputs[seatClass.id]);
      }
      this.fleetInputs.set(row.id, {item, summary, inputs});
      return item;
    });
    const totals = fleetTotals(fleetRows(this.scopeRecords(), fleet));
    this.fleetFigure = this.el('strong', {id: 'demand-fleet-total', text: `${totals.aircraft}대, ${count(totals.seats)}석`});
    return [
      this.el('div', {class: 'dm-inline'}, this.field('채우기', fill), this.field('버티포트당 대수', per), this.field('일괄 기종', seat)),
      ...(fleet.fill==='all'?[this.el('p',{class:'dm-note',text:'빈 주기장이 없는 구간의 편성 제외 가능'})]:[]),
      this.tools(Object.assign(this.button('demand-fleet-apply', '일괄 적용 (개별 수정 초기화)', () => setFleet({overrides: {}})), {title: FLEET_HINT})),
      this.el('div', {class: 'dm-figure'}, this.el('span', {text: '배치 합계'}), this.fleetFigure),
      this.table('demand-fleet-table', [head, ...rows], '버티포트 미선택'),
    ];
  }
  fleetLine(row) {return `주기장 ${row.gates}곳, 기체 ${row.aircraft}대, ${count(row.seats)}석`;}
  fleetState(row) {return row.gates && row.aircraft >= row.gates ? 'full' : row.aircraft ? 'on' : 'off';}
  // Editing one size makes that deck's whole mix its own, so the bulk choice no
  // longer writes over it. The other sizes give way when the gates run out, and
  // the row is corrected on screen so the operator sees the trade rather than
  // being quietly refused.
  setMix(id, seatClass, value) {
    const current = fleetRows(this.scopeRecords(), this.state.fleet).find(item => item.id === id);
    if (!current) return;
    const overrides = {...this.state.fleet.overrides, [id]: fitMix(current.mix, seatClass, value, current.gates)};
    this.state = {...this.state, fleet: {...this.state.fleet, overrides}};
    this.paintFleetRow(id);
    this.paintFigures();
  }
  paintFleetRow(id) {
    const held = this.fleetInputs?.get(id);
    const row = held && fleetRows(this.scopeRecords(), this.state.fleet).find(item => item.id === id);
    if (!row) return;
    for (const [seatClass, input] of Object.entries(held.inputs)) {
      const next = String(row.mix[seatClass]);
      if (input.value !== next) input.value = next;
    }
    held.summary.textContent = this.fleetLine(row);
    held.item.setAttribute('data-state', this.fleetState(row));
    held.item.setAttribute('aria-selected', String(row.custom));
  }
  // Only the derived readouts, so typing a number does not rebuild the form
  // under the cursor.
  paintFigures() {
    if(this.viewMode==='custom' && this.readiness) {
      if(this.error)this.error.textContent='';
      const updated=this.readinessSection();
      this.readiness.replaceWith?.(updated);
      this.readiness=updated;
    }
    this.paintDemand();
    const output=this.root?.querySelector('#demand-capacity-result');
    if(output){
      const info=this.estimate();
      const label=this.root.querySelector('#dm-demand-label');
      if(label)label.textContent=info?'목표 인원':'목표 비율';
      output.textContent=info?`${count(info.reference_passengers)}명, ${count(info.reference_flights)}편`:'계산 전';
    }
    if (this.weightFigure) this.weightFigure.textContent = describeWeights(this.weightRows());
    if (this.hoursFigure) this.hoursFigure.textContent = describeHours(this.state.operating);
    if (this.fleetFigure) {
      const totals = fleetTotals(fleetRows(this.scopeRecords(), this.state.fleet));
      this.fleetFigure.textContent = `${totals.aircraft}대, ${count(totals.seats)}석`;
    }
    for (const [id, node] of this.summaryNodes ?? []) node.textContent = this.summaries[id]();
  }

  // ---- what comes of it --------------------------------------------------
  say(message, {error = false} = {}) {
    this.result = error ? '' : message;
    if (this.error) this.error.textContent = error ? message : '';
    if (this.status) this.status.textContent = error ? '' : message;
  }
  // A folded progress dialog leaves the editor usable. Repeated clicks
  // still belong to the same request until its review has been handed off.
  generate() {
    if(this.pendingGeneration)return this.pendingGeneration;
    this.pendingGeneration=this.generateOnce().finally(()=>{
      this.pendingGeneration=null;
      this.syncScheduleButton();
    });
    this.syncScheduleButton();
    return this.pendingGeneration;
  }
  async generateOnce() {
    const guided=this.viewMode==='custom';
    const revision=this.loadRevision;
    const setup=guided?initialStateDocument(this.state,this.records,{generatedAt:this.now().toISOString()}):null;
    const {request,errors}=setup?{request:setup.request,errors:setup.incomplete}:buildRequest(this.state,this.records);
    if(errors){
      if(guided){
        const step=this.incompleteStep??(this.state.seed?.mode==='fixed'&&resolveSeed(this.state.seed)===null?'seed':'planning');
        if(this.open!==step)this.showStep(step);
      }
      this.say(guided?errors[0]:errors.join(', '),{error:true});
      return null;
    }
    if (typeof this.api?.generate !== 'function') {
      this.say('생성기 미연결, 내려받기로 설정 저장 가능');
      return request;
    }
    this.say('시간표를 만들고 있습니다.');
    const asked = Date.now();
    try {
      const answer = await this.api.generate(request);
      if(answer?.review_id) {
        // A completed timetable belongs to the submitted inputs, even if
        // the user edited another setup while the progress window was folded.
        if(setup){
          const {capacity,seed}=answer.summary??{};
          if(Number.isSafeInteger(seed)){
            const fixed={mode:'fixed',value:seed};
            if(this.root && revision===this.loadRevision && !this.catalogChanged()
              && JSON.stringify(request)===JSON.stringify(buildRequest(this.state,this.records).request)){
              this.state={...this.state,seed:fixed};
              if(Number.isSafeInteger(capacity?.reference_passengers))
                this.probe={capacity,key:this.capacityKey()};
            }
            setup.request={...request,seed:fixed};
          }
        }
        this.reviewSetup=setup;
        this.reviewId = answer.review_id;
        this.appliedReviewId = null;
        const flights=answer.summary?.flights;
        this.say(Number.isFinite(flights)?`시간표 완성, ${count(flights)}편`:'시간표를 만들었습니다.');
        try {this.reviewStorage?.setItem('aerodt.uam.schedule_review_id',this.reviewId);} catch {}
        this.repaint();
        await this.onReviewReady(reveal=>{
          if (this.canReview() && this.reviewId===answer.review_id) return this.showReview({madeSince:asked,reveal});
        });
        return answer;
      }
      if(answer?.applied)await this.adoptPlan(answer.applied);
      const flights = answer?.flights ?? answer?.count;
      const inWindow = Number(answer?.summary?.operating_window_demand_passengers
        ?? answer?.summary?.demand_passengers ?? request.demand.daily_trips);
      const schedulable = Number(answer?.summary?.network_schedulable_demand_passengers
        ?? answer?.summary?.demand_passengers ?? inWindow);
      const redistributed = Number(answer?.summary?.redistributed_demand_passengers ?? 0);
      const lost = Number(answer?.summary?.network_lost_demand_passengers ?? 0);
      const outside = Number(answer?.summary?.out_of_window_demand_passengers ?? 0);
      const short = Number(answer?.summary?.unserved_passengers)>0;
      const blocked = Number(answer?.summary?.blocked_pairs ?? 0);
      const delayed = Number(answer?.summary?.capacity_delayed_flights ?? 0);
      const maxDelay = Number(answer?.summary?.capacity_delay_seconds_max ?? 0);
      const recovery = Number(answer?.summary?.turnaround_recovery_seconds ?? 0);
      const routeNote = blocked > 0 ? `, 항로 미연결 ${count(blocked)}개 방향 (직항 대체 없음)` : '';
      const capacityNote = delayed > 0
        ? `, 계획 슬롯 조정 ${count(delayed)}편${maxDelay > 0 ? ` (최대 ${Math.ceil(maxDelay / 60)}분)` : ''}` : '';
      const recoveryNote = recovery > 0 ? `, 회항 회복여유 ${Math.round(recovery / 60)}분` : '';
      const demandNote = `, 운항시간 수요 ${count(inWindow)}명, 항로 반영 ${count(schedulable)}명`
        + (redistributed > 0 ? `, 대체 분산 ${count(redistributed)}명` : '')
        + (lost > 0 ? `, 수요 이탈 ${count(lost)}명` : '')
        + (outside > 0 ? `, 시간 외 ${count(outside)}명` : '');
      this.say(`생성 완료: 비행 ${count(flights ?? 0)}편${demandNote}${routeNote}${capacityNote}${recoveryNote}${short ? ', 미배정 '+count(answer.summary.unserved_passengers)+'명' : ''}`);
      this.notify(blocked || lost ? 'warn' : 'ok', blocked || lost
        ? `미연결 수요 중 ${count(redistributed)}명 분산, ${count(lost)}명 이탈 처리`
        : '다수 비행 시간표 완성');
      return answer;
    } catch (error) {
      // The generator is being written elsewhere; until it answers, the setup
      // is still worth keeping, so this says so instead of losing it.
      const missing = error?.status === 404 || error?.status === 501;
      this.say(missing ? '생성기 미연결, 내려받기로 설정 저장 가능'
        : (error?.message ?? '생성 요청 실패'), {error: !missing});
      return null;
    }
  }
  // `madeSince`: when the schedule now shown was asked for, or null for one looked at again.
  async showReview({madeSince = null, reveal} = {}) {
    const id=this.reviewId;
    if (!id || !this.api?.review) return;
    try {
      const review=await this.api.review(id);
      if (id!==this.reviewId || !this.canReview() || (reveal && !reveal())) return;
      this.say(`생성 시간표 ${count(review.flights.length)}편`);
      // A schedule just made is heard finished once, as its window comes up (shell/sound; one
      // made in under 3 s is only acknowledged). Said first, so the window's opening adds nothing.
      if (madeSince !== null) soundCue('ntf.done',{elapsedMs:Date.now()-madeSince},this.document);
      const setup=this.reviewSetup;
      this.reviewWindow.open(review,{
        setup,saveSetup:setup?()=>this.save(setup):null,
        records:this.records,fileUrl:this.api.reviewFile?.(id),applied:Boolean(review.applied)||this.appliedReviewId===id,
        controlOpen:()=>Boolean(this.controlOpen()),
        onEdit:row=>{
          const previous=this.open;
          const editor=this.onReviewEdit?.()??this;
          const reason=(row?.reasons??[]).join(' ');
          const jump=()=>{
            if(!editor.root)return;
            // Only a specific shortfall should redirect the operator. The
            // general edit action returns to the step they were working in.
            if(!row && editor.viewMode==='custom'){
              editor.showStep(previous??'scope');
              return;
            }
            editor.open=/기체|배터리|잔량|충전|좌석|주기장|공급/.test(reason)?'fleet':/시간|종료|슬롯/.test(reason)?'hours':editor.viewMode==='custom'?'links':'demand';
            const target=editor.records.find(r=>r.id===(/도착 주기장/.test(reason)?row?.to:row?.from));
            if(target)editor.focused=target.id;
            editor.repaint();
            if(target)editor.onFocus(target);
            const field=editor.open==='fleet'?Object.values(editor.fleetInputs.get(target?.id)?.inputs??{})[0]
              :editor.open==='hours'?editor.root.querySelector('#demand-end'):null;
            (field??editor.root.querySelector('#dm-head-'+editor.open))?.focus?.();
          };
          if(editor.listState==='loading')void editor.ready.then(jump);else jump();
        },
        onOpenControl:async()=>{
          if (review.applied && this.plan?.scenario_id!==review.applied.scenario_id)
            this.plan=review.applied;
          return this.openControlPanel();
        },
        // Answers whether the operation console opened on the applied day.
        onApply:markApplied=>this.withFlightView(async()=>{
          const current=await this.plans?.status?.();
          const blocked=this.applyBlocked();
          if(blocked)throw new Error(blocked);
          if(this.controlOpen()||current?.control_open||['playing','paused'].includes(current?.state))
            throw new Error('기존 운항이 진행 중입니다. 운항 종료 후 다시 적용해 주세요.');
          if(this.reviewId!==id||!this.canReview()||!this.reviewWindow.root)throw new Error('시간표를 다시 확인해 주세요.');
          let plan;
          try {plan=await this.api.applyReview(id);}
          catch(error) {
            // A lost reply can follow a completed publish. Read before retrying.
            const saved=await this.api.review(id).catch(()=>null);
            if(!saved?.applied)throw error;
            plan=saved.applied;
          }
          if(!plan?.scenario_id)throw new Error('시간표 적용 실패');
          markApplied();
          this.appliedReviewId=id;
          await this.adoptPlan(plan);
          this.say('시간표 적용 완료, 시뮬레이션 준비됨');
          if(this.reviewId!==id||!this.canReview()||!this.reviewWindow.root)return false;
          return Boolean(await this.enterControlPanel());
        }),
      });
    } catch(error) {
      if (!this.canReview() || id!==this.reviewId) return;
      let message=error?.message??'생성 시간표를 불러오지 못했습니다.';
      if (error?.status===404 && id===this.reviewId) {
        this.reviewId=null;
        try {this.reviewStorage?.removeItem('aerodt.uam.schedule_review_id');} catch {}
        this.repaint();
        message='이 시간표의 검토 기간이 끝났습니다. 생성 조건을 확인하고 다시 생성해 주세요.';
      }
      this.say(message,{error:true});
      // The schedule asked for cannot be shown: heard as a request refused.
      soundCue('ntf.error',{},this.document);
      if (!this.root) this.notify('error',message);
    }
  }
  // What the summary window is given: everything it needs to draw, worked out
  // here so the window itself decides nothing.
  summaryView() {
    const {request, errors} = buildRequest(this.state, this.records);
    const rows = this.weightRows();
    const scope = this.scopeRecords();
    const fleet = fleetRows(scope, this.state.fleet);
    const input=this.state.demand, capacity=this.estimate(), windowOnly=input.mode==='window';
    const trips = windowOnly?input.window_trips:input.mode==='capacity'?capacity?.target_passengers??0:dailyTrips(input);
    const operating = windowOnly||input.mode==='capacity'?trips:operatingTrips(trips, this.state.operating, this.state.hourly_departure_pct);
    const pairs = livePairs(this.state.scope, this.state).map(pair => ({from: pair.from, to: pair.to}));
    const od = odDemandPlan(rows, pairs, operating, this.state.od_redistribution_rate ?? 0.85);
    return {
      request: request ?? null, errors: errors ?? (capacity?.reference_passengers===0?
        ['배정 가능한 기체와 운항 구간을 확인하세요.']:null),
      range:this.state.range,
      trips, operating_trips: operating, out_of_window_trips: Math.max(0, trips - operating),capacity,
      scope_trips:pairs.length ? od.schedulable_trips : 0, planning_defaults:this.planningDefaults,
      od,
      demand: describeDemand(this.state.demand),
      hours: describeHours(this.state.operating),
      seed: this.seedSummary(),
      scope: {count: scope.length, pairs: livePairs(this.state.scope, this.state).length,
        total_pairs: allPairs(this.state.scope, this.state).length},
      weights: rows,
      fleet: {rows: fleet, totals: fleetTotals(fleet),capacity:capacity?.reference_passengers??null},
      pairs,
      source: this.weightSource ?? '',
      document: initialStateDocument(this.state, this.records, {generatedAt: this.now().toISOString()}),
    };
  }
  openSummary({changed = false} = {}) {
    const view = this.summaryView();
    if (changed) view.changed = true;
    if (typeof this.onSummary !== 'function') {
      // Without the window there is still an answer to give.
      this.say(view.errors ? view.errors.join(', ') : '설정 확인 완료', {error: Boolean(view.errors)});
      return view;
    }
    // The settings remain editable beside the snapshot. Never submit inputs
    // different from those shown, even when the editor has been redrawn.
    const snapshot = JSON.stringify(view.request);
    const reviewThen = action => () => {
      const current = buildRequest(this.state, this.records);
      if (this.catalogChanged() || JSON.stringify(current.request ?? null) !== snapshot) {
        this.reviewSettings({changed:true});
        return null;
      }
      return action();
    };
    this.onSummary(view, {origin:this.root?.querySelector('#demand-summary'),
      generate:reviewThen(() => this.generate()), download:reviewThen(() => this.save())});
    return view;
  }
  reset() {
    const {weight_defaults, hourly_departure_pct, od_redistribution_rate, distances} = this.state;
    this.probe=null;
    this.state = {...this.defaults(), weight_defaults, hourly_departure_pct, od_redistribution_rate, distances,
      schedule_planning: structuredClone(this.planningDefaults ?? null)};
    this.missingScope=[];
    this.focused = null; this.result = null; this.open = 'scope';this.lastBasic='scope';this.advancedOpen=false;this.scopeQuery='';this.scopePicked=false;
    this.setScrapping(false,false);
    this.repaint();
    this.say('설정 초기화 완료');
  }
  save(document_ = initialStateDocument(this.state, this.records, {generatedAt:this.now().toISOString()})) {
    const stamp = document_.generated_at.slice(0, 19).replace(/[-:T]/g, '');
    const saved = this.download(`aerodt_multi_setup_${stamp}.json`, JSON.stringify(document_, null, 2));
    this.say(saved === false ? '파일 저장 실패' : '초기 상태 내려받기 완료', {error: saved === false});
    return document_;
  }
}
