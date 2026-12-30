// VehicleTwin's flight simulation: first how to fly (by hand, or a flight test flown by itself), then the model
// configuration both share, then the flight or the test and its results.
//
//   자유 비행: 모드 → 모델 구성 → 비행 (잠실 버티포트에서 직접 조종)
//   동시 접속 비행: 자유 비행과 같은 단계, 비행 화면에서 같은 서버의 다른 조종사와 함께 (drone/together_link.js)
//   조건별 시험: 모드 → 모델 구성 → 시험 설정 → 실행 → 결과 (잠실에서 시험별 도착지까지)
//
// One frame (DESIGN.md "한 틀"): the steps stand beside the page's name, the one main action at the bar's end.
import {Kit, API, request, duration} from './ui_kit.js';
import {VdtModelStudio, aircraftOptions} from './model_studio.js';
import {ControllerPanel} from './controller_panel.js';
import {TestSetup} from './test_setup.js';
import {TestResults, caseOutcome} from './test_results.js';
import {profileSketch, pilotSketch} from './profile_diagram.js';
import {prefersTouch} from '../../../../../platform/web/shell/touch_sticks.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {SimulationDisplay} from '../../../../../platform/web/shell/simulation_display.js';
import {moreRows} from '../../../../../platform/web/shell/stage_tools.js';
import {openDesign} from '../../../../../platform/web/shell/flight_lab_link.js';

const STYLE = new URL('./flight_sim.css', import.meta.url).href;
const STEPS = {
  manual: [['mode', '모드'], ['model', '기체 설정'], ['flight', '비행']],
  together: [['mode', '모드'], ['model', '기체 설정'], ['flight', '비행']],
  auto: [['mode', '모드'], ['model', '기체 설정'], ['test', '시험 조건'], ['run', '실행'], ['results', '결과']],
};
const testFilters=[['all','전체 결과'],['passed','모두 통과'],['failed','실패 포함'],['running','진행 중'],['stopped','중단']];
function matchesTest(test,filter){
  if(filter==='failed')return Number(test.failed)>0;
  if(filter==='passed')return test.status==='done'&&Number(test.cases)>0&&Number(test.passed)===Number(test.cases)&&!Number(test.failed);
  if(filter==='running')return ['pending','running'].includes(test.status);
  if(filter==='stopped')return ['stopped','interrupted'].includes(test.status);
  return true;
}
const testTerm=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/[\s_\-‑–]/gu,'');
const clone = value => JSON.parse(JSON.stringify(value));
// The controller chosen for an aircraft, kept on this computer: 설계 chooses it, the flight room flies with it.
const CHOSEN = 'aerodt.vehicletwin.kp2.controller.v1/';

// The names of the ways to fly, as the AAM simulation panel says them (2026-12-17).
export const MODE_NAMES = {manual: '자유 비행', together: '동시 접속 비행', auto: '조건별 시험'};
const NICKNAME_MAX = 20;

export class FlightSimStudio {
  // `openFlight(host, prepared, onConfigure)` opens the flight display; `loading` is the app's full-screen loading
  // ({show(text, options), say(text, share), hide()}), absent in a bare host.
  // `onView(view)` hears which page of the desk stands, when the list of tests is new and when the set-up is changed, kept
  // or opened: 설계 shows them in its own bar.
  constructor({document, window, host, openFlight, loading = null, onView = () => {}}) {
    Object.assign(this, {document, window, host, openFlight, loading, onView});
    this.kit = new Kit(document);
    this.mode = null; this.view = 'mode';
    this.controllers = new Map();   // model id -> the stored controller chosen for it, or null for the package's own
    this.flight = null; this.testId = null;
    this.visibility = () => {
      if (!this.active || this.view !== 'run') return;
      if (this.document.hidden) this.stopPolling(); else if(!this.pollProblem)this.poll();
    };
  }

  async start() {
    if (![...this.document.head.children].some(node => node.href === STYLE)) {
      const sheet = this.kit.el('link'); sheet.rel = 'stylesheet'; sheet.href = STYLE; this.document.head.append(sheet);
    }
    const kit = this.kit, frame = this.frame = this.host.studioFrame ?? null;
    this.root = kit.el('section', 'fs-root');
    this.root.setAttribute('aria-label', kit.english ? 'Flight simulation' : '비행 시뮬레이션');
    this.pane = kit.el('div', 'fs-pane');
    this.modelHost = kit.el('div', 'fs-model');
    this.status = kit.el('p', 'fs-status'); this.status.setAttribute('role', 'status');
    this.root.append(this.pane, this.modelHost, this.status);
    this.host.append(this.root);
    frame?.scene?.();
    this.steps = kit.el('nav', 'fs-steps'); this.steps.setAttribute('aria-label', '진행 단계');
    this.actions = kit.el('div', 'fs-actions');
    if (frame?.bar?.set) this.watchBar(frame.bar);
    else if (frame?.views && frame?.tools) {frame.views.append(this.steps); frame.tools.append(this.actions);}
    else {const bar = kit.el('header', 'fs-bar'); bar.append(this.steps, this.actions); this.root.prepend(bar);}
    this.controllerPanel = new ControllerPanel({kit, window: this.window, studio: this});
    this.models = new VdtModelStudio({document: this.document, window: this.window, host: this.modelHost,
      extras: [this.controllerPanel.section()], onBusy: busy => {
        this.busy = this.pane.inert = this.steps.inert = busy;
        if (busy && this.view === 'test') this.note();
        this.paintActions();
      },
      onError: message => this.note(message, true),
      onChange: () => this.modelChanged(), onKept: () => this.onView(this.view)});
    this.active = true;
    this.document.addEventListener?.('visibilitychange', this.visibility);
    this.show('mode');
    await this.models.start();
    if (this.active && !this.catalog) this.paintMode();
    return this;
  }

  get model() {return this.models.model;}
  get modelName() {return this.models.aircraft?.name ?? '';}
  controllerFor(model = this.model) {
    // Read each time: 설계 and the flight room are two desks that stay open, and the last choice holds on both.
    try {this.controllers.set(model, this.window.localStorage.getItem(CHOSEN + model) || null);} catch { /* no storage: the choice of this visit */ }
    return this.controllers.get(model) ?? null;
  }
  useController(model, id) {
    this.controllers.set(model, id);
    try {
      if (id) this.window.localStorage?.setItem(CHOSEN + model, id);
      else this.window.localStorage?.removeItem(CHOSEN + model);
    } catch { /* no storage: kept for this visit */ }
  }
  // The page a flight goes back to: its conditions, the aircraft it was started with, or the model configuration.
  get before() {return this.mode === 'auto' ? 'test' : this.direct ? 'ready' : 'model';}
  note(message = '', error = false) {this.status.textContent = message; this.status.dataset.error = String(error);}
  modelChanged() {
    if (!this.catalog) {
      this.catalog = this.models.catalog;
      if (this.view === 'mode') this.paintMode();
      void this.loadRecent();
      if(this.pendingFlight){
        const choice=this.pendingFlight;
        this.pendingFlight=null;
        this.configureFlight(choice);
      }
    }
    this.testSetup?.modelChanged();
  }

  // --- the bar ---------------------------------------------------------------------------------------------
  // The page's steps and its actions, said in the studio's one bar: the steps as steps, the main action as the bar's own.
  watchBar(bar) {
    this.bar = bar;
    const Observer = this.window.MutationObserver;
    if (!Observer) return;
    this.barWatch = new Observer(() => this.paintBar());
    for (const node of [this.steps, this.actions]) this.barWatch.observe(node, {childList: true, subtree: true, attributes: true, characterData: true});
  }
  paintBar() {
    // A flight in sight has the bar to itself.
    if (!this.bar || !this.active || this.stage || this.view === 'flight') return;
    const steps = [...this.steps.querySelectorAll('.fs-step')], buttons = [...this.actions.querySelectorAll('button')];
    const main = buttons.find(node => node.classList.contains('adt-btn--primary')), icons = {'시험 목록': 'list', '다시 조회': 'link', '결과 보기': 'forward', '중단': 'stop', '새 시험': 'plus'};
    const names = steps.map(node => node.querySelector('.fs-step__word').textContent), meta = this.view === 'test' ? this.testMeta?.textContent : '';
    this.bar.set({
      doc: null,
      views: steps.length ? {kind: 'steps', label: '진행 단계', value: String(steps.findIndex(node => node.getAttribute('aria-current') === 'step')),
        items: names.map((label, index) => ({id: String(index), label, disabled: steps[index].disabled && steps[index].getAttribute('aria-current') !== 'step'})),
        onChange: id => steps[Number(id)].onclick?.()} : null,
      state: meta ? {text: meta, tone: 'idle'} : null,
      tools: buttons.filter(node => node !== main).map(node => ({id: node.textContent, icon: icons[node.textContent] ?? 'forward', label: node.textContent, text: true, disabled: node.disabled, press: () => node.click()})),
      menu: () => moreRows({document: this.document}),
      primary: main ? {label: main.textContent, icon: this.view === 'test' ? 'start' : 'forward', disabled: main.disabled, press: () => main.click()} : null,
    });
  }
  paintSteps() {
    const kit = this.kit;
    this.steps.replaceChildren();
    if (this.direct || this.view === 'flight' || (!this.mode && this.view === 'mode')) return;
    const steps = STEPS[this.mode ?? 'manual'];
    const at = steps.findIndex(([id]) => id === this.view);
    const destinations=[];
    steps.forEach(([id, word], index) => {
      if (index) this.steps.append(kit.el('span', 'fs-steps__gap'));
      const step = kit.el('button', 'fs-step');
      step.type = 'button';
      const label = index === 0 && this.mode ? MODE_NAMES[this.mode] : word;
      step.setAttribute('aria-label', (index + 1) + ' ' + label); step.title = label;
      step.append(kit.el('span', 'fs-step__n', String(index + 1)), kit.el('span', 'fs-step__word', label));
      if (index === at) step.setAttribute('aria-current', 'step');
      step.dataset.done = String(index < at);
      const hasTest = this.mode === 'auto' && Boolean(this.testId);
      const reachable = hasTest || index < at || (id === 'model' && this.mode && this.view === 'mode');
      step.disabled = index === at || !reachable || (this.view === 'run' && !this.reviewingRun);
      step.onclick = () => this.show(id, {reviewRun: id === 'run'});
      this.steps.append(step);
      destinations.push({id,name:label,step});
    });
    const jump = kit.select(destinations,this.view,id=>{
      const target=destinations.find(item=>item.id===id)?.step;
      if(target && !target.disabled)target.onclick();
      jump.value=this.view;
    },{label:'진행 단계'});
    jump.className+=' fs-jump';
    destinations.forEach(({step},i)=>{jump.children[i].disabled=i!==at && step.disabled;});
    this.steps.append(jump);
  }

  paintActions() {
    const kit = this.kit, busy = Boolean(this.busy);
    const actions = [];
    if (this.view === 'ready' || (this.view === 'model' && (this.mode === 'manual' || this.mode === 'together'))) {
      actions.push(kit.button('비행 화면 열기', () => this.startManual(), {icon: 'forward', kind: 'primary', small: false}));
    } else if (this.view === 'model' && this.mode === 'auto') {
      actions.push(kit.button('시험 조건', () => this.show('test'), {icon: 'forward', kind: 'primary', small: false}));
    } else if (this.view === 'test') {
      this.testMeta = kit.el('span', 'adt-bar-meta fs-test-meta');
      this.startButton = kit.button('시험 시작', () => this.startTest(), {icon: 'play', kind: 'primary', small: false});
      actions.push(this.testMeta, this.startButton);
      this.testSetup?.paintCount();
    } else if (this.view === 'run') {
      if(this.pollProblem){
        actions.push(kit.button('시험 목록',()=>this.show('mode',{history:true}),{icon:'list',small:false}));
        if(this.pollProblem==='retry')actions.push(kit.button('다시 조회',()=>this.poll(),{icon:'link',small:false}));
      }else actions.push(this.reviewingRun ? kit.button('결과 보기', () => this.show('results'), {icon: 'forward', small: false})
        : kit.button('중단', () => this.stopTest(), {icon: 'stop', small: false}));
    } else if (this.view === 'results') {
      actions.push(kit.button('새 시험', () => this.show('test'), {icon: 'plus', small: false}));
    }
    for (const node of actions) if (node.tagName === 'BUTTON' && busy) node.disabled = true;
    this.actions.replaceChildren(...actions);
  }

  // --- views -----------------------------------------------------------------------------------------------
  openHistory() {
    if(!this.active||this.busy||(this.view==='run'&&!this.reviewingRun))return;
    this.mode=null;
    this.testId=null;
    this.pendingFlight=null;
    this.show('mode',{history:true});
  }

  // Behind a test that is gone: the others, or the conditions of a new one.
  showList() {
    if (!this.tests?.length) {this.newTest(); return;}
    this.openHistory();
    if (this.frame?.key === 'flight_design') this.mode = 'auto';
  }

  show(view, {reviewRun = false, history = false} = {}) {
    if (!this.active) return;
    if (this.view === 'model' && view === 'test' && !this.models.validate()) return;
    if (this.view === 'results' && view !== 'results') this.results?.leave();
    const finishing = view === 'results' && this.flight?.state?.time_s > 0
      ? this.flight.test?.cases[this.flight.caseIndex]?.index : undefined;
    if (view !== 'flight') this.leaveFlight();
    this.stopPolling();
    this.pollProblem=null;
    if ((view === 'results' || view === 'run') && !this.testId) view = 'test';
    this.reviewingRun = view === 'run' && reviewRun;
    this.view = view;
    this.history=history;
    this.note();
    const model = view === 'model';
    this.modelHost.hidden = !model;
    this.pane.hidden = model || view === 'flight';
    this.root.dataset.view = view;
    if (model && this.models.data && !this.models.panel) this.models.render();
    if (view !== 'flight') this.pane.scrollTop = 0;
    if (view === 'mode') this.paintMode();
    else if (view === 'ready') this.paintReady();
    else if (view === 'test') this.paintTest();
    else if (view === 'run') {
      this.runView = null;
      this.pane.replaceChildren(this.kit.el('p', 'adt-empty', '실행 현황 불러오는 중'));
      if (this.reviewingRun) this.poll();
    }
    else if (view === 'results') this.paintResults(finishing);
    this.paintSteps();
    this.paintActions();
    this.onView(view);
  }

  // The map has already asked for the mode. Verify against the desk's live
  // catalogue and keep existing model drafts. This only opens configuration.
  // `nickname` is what a 동시 접속 비행 pilot is called on the others' screens (any text, one line).
  // `start` goes straight into the flight room (비행 시뮬레이션 has chosen everything); without it the model configuration
  // opens first.
  configureFlight({id, exterior, mode, nickname, start = false}) {
    if(!this.active||this.busy||!['manual', 'together', 'auto'].includes(mode))return false;
    if(!this.catalog){
      this.pendingFlight={id,exterior,mode,nickname,start};
      return false;
    }
    if(this.view==='run'&&!this.reviewingRun)return false;
    const valid=aircraftOptions(this.catalog).some(row=>row.id===id&&row.look.exterior===exterior);
    if(!valid){
      this.direct=false;this.show('mode');
      this.note('기체 목록 변경됨, 다시 선택 필요',true);
      return false;
    }
    this.models.selectAircraft(id,exterior);
    if(this.model!==id||this.models.aircraft?.exterior!==exterior)return false;
    this.testId=null;
    this.nickname=mode==='together'?String(nickname??'').replace(/\s+/gu,' ').trim().slice(0,NICKNAME_MAX):'';
    this.direct=Boolean(start)&&mode!=='auto';
    if(!this.direct){this.choose(mode);return true;}
    this.mode=mode;
    this.show('ready');
    void this.startManual();
    return true;
  }

  // The aircraft about to be flown, seen when the room could not be opened or was left: one press opens it again.
  paintReady() {
    const kit = this.kit, wrap = kit.el('div', 'fs-ready'), art = kit.el('div', 'fs-ready__art');
    void this.models.preparePortrait()?.then?.(canvas => {
      if (!art.isConnected) return;
      if (canvas) {art.append(canvas); return;}
      const photo = kit.el('img'); photo.src = this.models.aircraft?.preview_url ?? ''; photo.alt = ''; art.append(photo);
    });
    wrap.append(art, kit.el('h2', 'fs-modes__title', this.modelName));
    this.pane.replaceChildren(wrap);
  }

  choose(mode) {
    this.direct = false;
    this.mode = mode;
    this.show('model');
  }

  // 설계 has the aircraft in the steps before: a new test begins with its conditions there.
  newTest() {
    if (this.frame?.key !== 'flight_design') {this.choose('auto'); return;}
    this.mode = 'auto'; this.show('test');
  }

  paintMode() {
    const kit = this.kit;
    const wrap = kit.el('div', 'fs-modes');
    if(this.history&&this.catalog){
      this.recent=kit.el('section','fs-recent fs-history');
      wrap.append(this.recent);this.pane.replaceChildren(wrap);
      this.paintRecent();
      return;
    }
    const title=kit.el('header','fs-modes__heading');
    title.append(kit.el('h2','fs-modes__title','비행 방식 선택'));
    const cards = kit.el('div', 'fs-modes__cards');
    const card = (mode, name, line, sketch, next, press) => {
      const node = kit.el('button', 'fs-mode');
      node.type = 'button'; node.dataset.mode = mode;
      // A card chosen is heard as the home's cards are.
      node.dataset.sound = 'ui.tick';
      node.disabled = !this.catalog;
      node.onpointerenter = node.onfocus = () => this.models.preparePortrait();
      const art = kit.el('div', 'fs-mode__art'); art.append(sketch);
      const go=kit.el('span','fs-mode__go');
      go.append(kit.el('span',null,next),kit.icon('forward',16)??'');
      node.append(kit.el('strong', null, name), kit.el('span', 'fs-mode__line', line), go, art);
      node.onclick = press;
      return node;
    };
    const touch = prefersTouch(this.document.defaultView);
    cards.append(
      card('manual', MODE_NAMES.manual, touch ? '화면 스틱 조종 및 실시간 비행 데이터 확인' :
        '키보드 또는 화면 스틱 조종 및 실시간 비행 데이터 확인', pilotSketch(this.document, touch), '기체 선택', () => this.choose('manual')),
      // The tests have one place, step 4 of 설계.
      card('auto', MODE_NAMES.auto, '항로 및 바람 조건별 자동 비행 결과 비교', profileSketch(this.document), '설계, 검증 비행',
        () => openDesign(this.window, 'test', this.models.aircraft?.exterior === 'skid' ? 'KP2A-SKID' : 'KP2A')));
    wrap.append(title, cards);
    this.recent = null;
    this.pane.replaceChildren(wrap);
    if (!this.catalog && this.models?.status?.dataset.error === 'true') {
      this.note(this.models.status.textContent, true);
      wrap.append(kit.button('다시 불러오기', async event => {
        event.currentTarget.disabled = true;
        this.note();
        await this.models.load();
        if (!this.catalog && this.active) this.paintMode();
      }, {icon:'undo'}));
    }
  }

  async loadRecent() {
    const {signal} = this.models.abort;
    this.recentError=false;
    if(this.history)this.paintRecent();
    try {
      const data = await request(this.window, '/tests', {signal});
      if (signal.aborted) return;
      this.tests = data.tests;
      this.onView(this.view);
    } catch (error) {
      if(signal.aborted)return;
      this.recentError=true;
      if(!this.history&&this.view==='mode')this.note(error.message,true);
    }
    if (this.view === 'mode') this.paintRecent();
  }

  paintRecent() {
    const kit=this.kit,tests=this.tests??[];
    if(!this.recent)return;
    this.recent.replaceChildren();
    if(this.history&&this.recentError){
      this.recent.append(kit.el('p','adt-empty','시험 목록 열기 실패'),
        kit.button('다시 불러오기',()=>this.loadRecent(),{icon:'undo'}));
      return;
    }
    if(!tests.length){
      if(!this.history)return;
      if(!this.tests){this.recent.append(kit.el('p','adt-empty','시험 기록 불러오는 중…'));return;}
      const empty=kit.el('div','fs-history__empty'),copy=kit.el('div');
      copy.append(kit.el('h2','fs-modes__title','저장된 시험 없음'),
        kit.button('새 시험',()=>this.newTest(),{icon:'plus',kind:'primary',small:false}));
      const art=kit.el('div','fs-mode__art');art.setAttribute('aria-hidden','true');
      art.append(profileSketch(this.document));empty.append(copy,art);this.recent.append(empty);
      return;
    }
    const header=kit.el('div','fs-recent__header');
    const count=kit.el('span','fs-recent__count');count.setAttribute('role','status');
    const search=kit.el('input','adt-input adt-input--s');
    search.type='search';search.value=this.recentQuery??'';search.placeholder='시험명, 기체, AeroDB 검색';
    search.setAttribute('aria-label',search.placeholder);
    const select=kit.select(testFilters,this.recentFilter??'all',value=>{
      this.recentFilter=value;this.recentLimit=8;render();
    },{label:'시험 결과 필터'});
    header.append(kit.el('h3',null,'시험 목록'),count,search,select,kit.button('새 시험',()=>this.newTest(),{icon:'plus'}));
    const list=kit.el('div','fs-recent__list');
    const more=kit.button('더 보기',()=>{
      const first=this.recentLimit??8;this.recentLimit=first+8;render();
      list.children[first]?.focus?.();
    });
    more.className+=' fs-recent__more';
    const aircraftOf=test=>this.catalog.models.find(item=>item.id===test.model)?.name??test.model;
    const index=tests.map(test=>({test,term:testTerm([test.name,aircraftOf(test),test.model,test.aero_name,test.id].join(' '))}));
    const render=()=>{
      const term=testTerm(this.recentQuery),limit=this.recentLimit??8;
      const matches=index.filter(row=>row.term.includes(term)&&matchesTest(row.test,this.recentFilter));
      count.textContent=matches.length+' / '+tests.length;
      more.hidden=matches.length<=limit;
      list.replaceChildren(...matches.slice(0,limit).map(row=>makeRow(row.test)));
      if(!matches.length)list.append(kit.el('p','adt-empty','조건에 맞는 시험 없음'));
    };
    search.oninput=()=>{this.recentQuery=search.value;this.recentLimit=8;render();};
    const dates = new Intl.DateTimeFormat(this.document.documentElement?.lang === 'en' ? 'en-US' : 'ko-KR',
      {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
    const makeRow=test=>{
      const row = kit.el('button', 'fs-recent__row');
      row.type = 'button';
      const when = new Date(test.created_at);
      const counts = kit.el('span', 'fs-recent__counts');
      counts.append(kit.chip('통과 ' + test.passed, test.passed ? 'ok' : 'idle'));
      if (test.failed) counts.append(kit.chip('실패 ' + test.failed, 'danger'));
      if (test.status !== 'done') counts.append(kit.chip({running: '계산 중', pending: '대기', stopped: '중단', interrupted: '중단'}[test.status] ?? test.status, 'caution'));
      const aircraft=aircraftOf(test);
      row.append(kit.el('strong', null, test.name), kit.el('span', 'fs-recent__meta', '기체 ' + aircraft + ', AeroDB ' + test.aero_name + ', ' + test.cases + '건'),
        kit.el('time', 'fs-recent__meta', Number.isFinite(when.getTime()) ? dates.format(when) : '—'), counts);
      row.onclick = () => {this.mode = 'auto'; this.testId = test.id; this.show(test.status === 'running' ? 'run' : 'results'); if (test.status === 'running') this.poll();};
      return row;
    };
    this.recent.append(header,list,more);
    render();
  }

  paintTest() {
    this.testSetup ??= new TestSetup({kit: this.kit, window: this.window, studio: this});
    this.pane.replaceChildren(this.testSetup.render());
  }

  paintResults(finishing) {
    this.results ??= new TestResults({kit: this.kit, window: this.window, studio: this});
    this.pane.replaceChildren(this.results.render(this.testId, finishing));
  }

  // --- flying ----------------------------------------------------------------------------------------------
  flightCover(current,visual=false) {
    const expected=visual?'test':this.before;
    const attempt={submitted:false};
    const cancel=()=>{
      if(!current()||this.view!==expected||!this.models.busy)return;
      // Invalidate the preview, creation callback and scene as one operation.
      // No world or flight has started while the stage is covered.
      this.models.deactivate();
      this.leaveFlight();
      this.models.activate();
      this.busy=this.pane.inert=this.steps.inert=false;
      this.paintActions();
      this.loading?.hide();
      this.note(attempt.submitted?'비행 화면 열기 취소, 시험 목록에 저장됨':'');
      this.actions.querySelector('button')?.focus?.();
    };
    this.loading?.show('비행 시뮬레이션 준비 중…',{model:this.modelName,modelUrl:this.models.aircraft?.model_url,
      portrait:this.models.preparePortrait(),visual,cancel});
    return attempt;
  }

  startManual() {
    return this.models.task('비행 구성 확인 중…', async current => {
      const setup = clone(this.models.setup);
      this.flightCover(current);
      let receipt;
      try {
        // A controller chosen earlier may be gone by now.
        if (this.direct && this.controllerFor()) await this.controllerPanel.load();
        receipt = await this.models.preview(setup);
      }
      catch (error) {
        if (current()) this.loading?.hide();
        throw error;
      }
      // A 동시 접속 flight is the free flight with its seat in the room, taken when the flight room opens.
      const together = this.mode === 'together' ? {together: {nickname: this.nickname ?? ''}} : {};
      // The room's row 설정 changes between the kept configurations without leaving it.
      const kept = this.direct ? {setups: this.models.setups(), setupName: this.models.savedName ?? '',
        preview: setup => this.models.preview(setup)} : {};
      if (current()) await this.enterFlight({setup, receipt, controller: this.controllerFor(), ...kept, ...together}, current);
    });
  }

  // Keep both kinds of flight behind the cover until their first scene is
  // ready. A hidden stage is laid out for Cesium but cannot receive input.
  async enterFlight(prepared, current = () => this.active) {
    const kit = this.kit, frame = this.frame;
    const label = '비행 시뮬레이션 준비 중…';
    this.note(this.loading ? '' : label);
    const stage = this.stage = kit.el('div', 'vdt-flight-host');
    stage.inert = true;
    this.bar?.set({doc: null, views: null, state: null, tools: [], menu: null, primary: null});
    if (frame?.views && frame?.tools) {
      stage.studioFrame = {...frame, views: kit.el('div', 'studio-shell__slot'), tools: kit.el('div', 'studio-shell__slot')};
    }
    this.host.append(stage);
    try {
      const catalog = prepared.site ? {...this.catalog, site: prepared.site,
        models: this.catalog.models.map(model => ({...model, heading_deg: prepared.site.heading_deg}))} : this.catalog;
      const exterior = this.models.aircraft?.exterior;
      const configure = selectedExterior => {
        if (!this.active || this.stage !== stage || this.view !== 'flight') return;
        this.show(prepared.test ? 'test' : this.before);
        // A gear change in the flight view is still the same physical draft.
        if (!prepared.test && selectedExterior && selectedExterior !== this.models.aircraft?.exterior) {
          this.models.selectAircraft(this.model, selectedExterior);
          return;
        }
        this.steps.tabIndex = -1;
        this.steps.focus({preventScroll:true});
      };
      const flight = await this.openFlight(stage, {...prepared, catalog, ...(exterior ? {exterior} : {}), flightUrl: API + '/flight'}, this.direct ? null : configure);
      if (!current()) {flight.destroy(); stage.remove(); return false;}
      this.flight = flight;
      const live=()=>current() && this.stage===stage;
      flight.onApplied=()=>{if(live())this.models.markApplied(prepared.setup);};
      await flight.prepare((share, ready) => {
        if (!live()) return;
        const text = label + ' ' + Math.min(99,Math.round(share * 100)) + '%';
        if (this.loading) this.loading.say(text,share,ready); else this.note(text);
      });
      if (!live())return false;
      this.view = 'flight';
      this.root.hidden = true;
      stage.inert = false;stage.dataset.ready = '';
      soundCue('trn.enter', {}, this.document);
      this.paintSteps();this.paintActions();
      this.steps.inert=false;
      if (stage.studioFrame && !(frame.bar?.set && !stage.studioFrame.views.children.length && !stage.studioFrame.tools.children.length)) {frame.views.append(stage.studioFrame.views); frame.tools.prepend(stage.studioFrame.tools);}
      // In the frame the flight's own menu has the full screen.
      this.display=frame?.bar?.set?null:new SimulationDisplay(this.document,frame?.displayHost??frame?.tools??stage);
      this.note();
      this.loading?.hide();
      stage.dataset.pad='ready';
      flight.beginTest?.();
      return true;
    } catch (error) {
      if (!current()||this.stage!==stage)return false;
      if(this.view==='flight')this.show(prepared.test?'test':this.before);
      else this.leaveFlight();
      this.loading?.hide();
      throw error;
    }
  }

  leaveFlight() {
    if (!this.stage && !this.flight) return;
    this.display?.destroy(); this.display=null;
    this.flight?.destroy(); this.flight = null;
    this.stage?.studioFrame?.views.remove(); this.stage?.studioFrame?.tools.remove();
    this.stage?.remove(); this.stage = null;
    this.root.hidden = false;
  }

  // --- flight tests ----------------------------------------------------------------------------------------
  startTest() {
    if (!this.testSetup?.canStart()) return;
    return this.models.task('시험 구성 확인 중…', async current => {
      const setup = clone(this.models.setup);
      const conditions=this.testSetup.request();
      const visual=conditions.mode==='visual';
      const cover=visual?this.flightCover(current,true):null;
      let receipt,test;
      try{
        receipt=await this.models.preview(setup);
        if(!current())return;
        const body={model:this.model,setup,controller:this.controllerFor(),...conditions};
        if(cover)cover.submitted=true;
        test=await request(this.window,'/tests',{method:'POST',body});
      }catch(error){
        if(visual&&current())this.loading?.hide();
        throw error;
      }
      if (!current()) return;
      this.testId = test.id;
      this.models.markApplied(setup);
      if (test.mode === 'visual') {
        if(!visual)this.flightCover(current,true).submitted=true;
        const entered = await this.enterFlight({setup, receipt, site: test.site, controller: this.controllerFor(),
          test: {id: test.id, cases: test.cases.map(item => ({index: item.index, label: item.label, plan: item.plan, wind: item.wind})),
            finished: () => {if (this.view === 'flight') this.show('results');},
            compute: () => this.computeRest()}}, current);
        if (!entered) return;
      } else {
        if(visual)this.loading?.hide();
        this.show('run');
        this.poll();
      }
    });
  }

  // Leave the screen flights and have what is left of the test computed for its data.
  async computeRest() {
    if (!this.testId || !this.active || this.computing===this.testId) return;
    const id=this.computing=this.testId;
    this.show('run');
    const current=()=>this.active && this.view==='run' && this.testId===id;
    try {await request(this.window, `/tests/${id}/run`, {method: 'POST'});}
    catch (error) {if(current())this.note(error.message, true);}
    finally {if(this.computing===id)this.computing=null;}
    if(current())this.poll();
  }

  async stopTest() {
    if (!this.testId || this.reviewingRun) return;
    try {await request(this.window, `/tests/${this.testId}/stop`, {method: 'POST'});} catch (error) {this.note(error.message, true);}
  }

  stopPolling() {
    this.pollRequest?.abort();
    this.pollRequest = null;
    if (this.pollTimer) this.window.clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.pollGeneration = (this.pollGeneration ?? 0) + 1;
  }

  // The run screen: how far the test has got and about how long is left, until its last flight has landed.
  poll() {
    this.stopPolling();
    if (this.document.hidden || !this.active || this.view !== 'run') return;
    if(this.pollProblem){this.pollProblem=null;this.note();this.paintActions();}
    this.pollRequest = new AbortController();
    const {signal} = this.pollRequest;
    const generation = this.pollGeneration, id = this.testId;
    const current = () => this.active && this.view === 'run' && generation === this.pollGeneration &&
      !this.document.hidden && this.testId===id;
    // How long the server says the run has been going, once it has been seen running: its end is heard by
    // whoever watched it, and a run found already over says nothing.
    let ranS = null, failures=0;
    const tick = async () => {
      if (!current()) return;
      let test;
      try {
        test = await request(this.window, `/tests/${id}`, {signal});
        if(!test || test.id!==id || !Array.isArray(test.cases))throw Error('시험 응답 확인 실패');
      }
      catch (error) {
        if(!current()||signal.aborted)return;
        if(!failures&&!this.reviewingRun)soundCue('ntf.error', {}, this.document);
        const missing=error.status===404;
        const terminal=error.status>=400 && error.status<500 && ![408,429].includes(error.status);
        const last=this.lastSeen?.id===id?', 마지막 확인 '+this.lastSeen.at:'';
        if(terminal||failures>=4){
          this.pollProblem=terminal?'terminal':'retry';
          const denied=[401,403].includes(error.status);
          this.note(id+' / '+(missing?'시험 없음':denied?'조회 권한 없음':terminal?error.message:'진행 상태 미확인')+last,true);
          this.paintActions();
        }else{
          const seconds=2**failures++;
          this.note(`${id} / 진행 상태 미확인${last}, ${seconds}초 후 다시 조회`,true);
          this.pollTimer=this.window.setTimeout(tick,seconds*1000);
        }
        return;
      }
      if (!current()) return;
      this.lastSeen={id,at:new Date().toLocaleTimeString('ko-KR',{hour12:false})};
      if(failures){this.note();failures=0;}
      if (this.reviewingRun) this.paintRun(test);
      else if (test.status === 'running') {
        ranS = Number(test.progress?.elapsed_s ?? NaN);
        this.paintRun(test);
        this.pollTimer = this.window.setTimeout(tick, 700);
      } else {
        // Done, it is the finished job's sound (a short one after a short run); stopped by the viewer, nothing
        // more; ended any other way, an error.
        if (ranS !== null && test.status !== 'stopped') {
          soundCue(test.status === 'done' ? 'ntf.done' : 'ntf.error', {elapsedMs: ranS * 1000}, this.document);
        }
        void this.loadRecent();
        this.show('results');
      }
    };
    void tick();
  }

  paintRun(test) {
    const kit = this.kit, total = test.cases.length;
    const done = test.cases.filter(item => item.status === 'done' || item.status === 'error').length;
    const progress = test.progress ?? {share: total ? done / total : 0, done, total};
    const stages = Object.fromEntries((this.catalog.test.record.stages ?? []).map(item => [item.id, item.name]));
    if (!this.runView || this.runView.id !== test.id) {
      const wrap = kit.el('div', 'fs-run');
      const loader = kit.el('div', 'adt-loader fs-run__loader');
      const mark = kit.el('span', 'adt-loader__mark'); mark.append(kit.icon('plane', 48) ?? '');
      if (this.reviewingRun) mark.hidden = true;
      const label = kit.el('p', 'adt-loader__label'), meter = kit.el('div', 'fs-meter'), fill = kit.el('i');
      const eta = kit.el('p', 'fs-run__eta');
      meter.append(fill); meter.setAttribute('role', 'progressbar'); meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', '100');
      loader.append(mark, label, meter, eta);
      const list = kit.el('ol', 'fs-run__cases');
      wrap.append(loader, list);
      this.pane.replaceChildren(wrap);
      this.runView = {id: test.id, label, meter, fill, eta, list, rows: new Map()};
    }
    const view = this.runView, percent = Math.round(progress.share * 100);
    view.label.textContent = `${test.name}, ${progress.done} / ${progress.total}건 완료`;
    view.fill.style.width = percent + '%'; view.meter.setAttribute('aria-valuenow', String(percent));
    const details = [];
    if (this.reviewingRun) details.push({done: '완료', stopped: '중단', interrupted: '중단', pending: '대기', running: '계산 중'}[test.status] ?? test.status);
    else {
      if (progress.running != null && progress.queued != null) details.push(`계산 중 ${progress.running}건, 대기 ${progress.queued}건`);
      // A wait of some seconds is over before it is read.
      if (progress.eta_s >= 10) details.push(`남은 시간 약 ${duration(progress.eta_s)}`);
    }
    view.eta.textContent = details.join(' / ');
    for (const item of test.cases) {
      let row = view.rows.get(item.index);
      if (!row) {
        row = kit.el('li', 'fs-run__case');
        row.append(kit.el('span', 'fs-run__n', String(item.index + 1)), kit.el('span', 'fs-run__label', item.label), kit.el('span', 'fs-run__state'));
        view.rows.set(item.index, row); view.list.append(row);
      }
      const state = row.children[2];
      const stateName=caseOutcome(item,test.status);
      const words = test.status==='running'&&item.status==='pending' ? '대기'
        : stateName==='진행 중' ? (stages[progress.stages?.[item.index]] ?? stateName)
        : stateName==='실패' ? '실패 '+(item.failure_name ?? item.failure ?? '') : stateName;
      if (state.textContent !== words) state.textContent = words;
      row.dataset.state = item.status === 'done' ? item.outcome : item.status;
    }
  }

  // --- the frame's life ------------------------------------------------------------------------------------
  activate() {
    if (this.active) return;
    this.active = true;
    this.document.addEventListener?.('visibilitychange', this.visibility);
    this.models.activate();
    this.root.hidden = false;
    this.paintSteps(); this.paintActions();
    if (!this.catalog) void this.models.load().then(() => {if (this.active && !this.catalog && this.view === 'mode') this.paintMode();});
    else if (this.view === 'mode') void this.loadRecent();
    else if (this.view === 'test' && !this.testSetup.controllerSelect.firstElementChild) void this.testSetup.paintControllers();
    if (this.view === 'run') this.poll();
    if (this.view === 'results') this.paintResults();
  }

  deactivate() {
    this.pendingFlight=null;
    if (!this.active) return;
    if (this.view === 'flight') this.show(this.before);
    else this.leaveFlight();
    this.active = false;
    this.document.removeEventListener?.('visibilitychange', this.visibility);
    this.busy = this.pane.inert = this.steps.inert = false;
    this.stopPolling();
    this.results?.leave();
    this.controllerPanel.stop();
    this.models.deactivate();
    this.loading?.hide();
  }

  destroy() {
    this.deactivate();
    this.results?.destroy();
    this.testSetup?.destroy();
    this.models.destroy();
    this.barWatch?.disconnect(); this.bar = null;
    this.steps.remove(); this.actions.remove();
    this.root.remove();
  }
}
