// 다중 운용, one page from the settings of a day to what it came to: 1 설정, 2 시간표, 3 운항, 4 결과. And 운항 결과, the same
// results for any recorded day. The page holds the bar, one panel and what lies over the map; the day itself is the
// server's (day_plan.js asks for it, scenario_control.js drives it).
import {ask, button, openMenu, sidePanel} from '../../../../../platform/web/design_system/parts.js';
import {displayRows} from '../../../../../platform/web/map_marks.js';
import {moreRows, stageTools} from '../../../../../platform/web/shell/stage_tools.js';
import {go} from '../../../../../platform/web/shell/route.js';
import {interiorText} from '../../../../../platform/web/shell/interior_language.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {DaySetup} from '../planning/day_setup.js';
import {DayTimetable} from '../planning/day_timetable.js';
import {progressCover} from '../planning/scheduling_progress.js';
import {DayResults} from '../analysis/day_results.js';
import {MONITORED, flightsCsv} from '../analysis/monitored_day.js';
import {roomForPanel} from '../integrated_operations/watch_side.js';
import {dayState} from './scenario_control.js';
import {RunningPanel} from './running_panel.js';
// The server gives this file by its own address, a test reads it beside this one.
const {viewRows, mapRows, viewLabel} = await import(import.meta.url.startsWith('file:') ? '../../../../../visualization/web/flight_views.js' : '/visualization/flight_views.js');

const say = ko => ko;
const STEPS = [{id: 'setup', label: '설정'}, {id: 'timetable', label: '시간표'}, {id: 'run', label: '운항'}, {id: 'result', label: '결과'}];

// So many pairs of vertiports are drawn as lines on the map of the settings: five that are all joined.
const FEW_PAIRS = 10;

export class DayPage {
  // frame(name): the bar and the stage of the map ('day' or 'results'). plan: the DayPlan. control: the ScenarioControl.
  // strip: the ScenarioStrip (the day as a whole, who is where). progress: the job that makes a timetable.
  // globe(): the map. views, map: how it is looked at (as in operations_watch.js). weather: {text(), open(button)}.
  // speeds: the profile of the pilots. results: {get}. running: what the panel 운항 reads and does (running_panel.js).
  // recording(id): which day the results show; the map shows its aircraft only for the running one.
  constructor(options) {
    Object.assign(this, options); this.mode = null; this.step = 'setup';
    this.notify = (status, message) => {options.notify?.(status, message); this.told(status, message);};
  }
  // What went wrong stands over the stage for a moment, whichever step is open.
  told(status, message) {
    if (!this.mode || !message || !['error', 'warning'].includes(status)) return;
    clearTimeout(this.telling); this.word?.remove();
    this.word = this.document.createElement('p'); this.word.className = 'day-told'; this.word.setAttribute('role', 'status'); this.word.dataset.tone = status; this.word.textContent = message; this.stage.append(this.word);
    this.telling = setTimeout(() => {this.word?.remove(); this.word = null;}, 5000); this.telling.unref?.();
  }
  get isOpen() {return this.mode !== null;}
  get hasFlights() {return Boolean(this.plan.review?.flights?.length);}
  get flying() {return Boolean(this.control.isOpen);}
  open(mode) {
    if (this.mode === mode) {this.paint(); return;}
    this.close(); this.mode = mode;
    const {document} = this, frame = this.bar = this.frame(mode === 'day' ? 'day' : 'results');
    this.stage = frame.stage; this.session = new AbortController();
    frame.back(null); frame.note(null); frame.title(mode === 'day' ? '다중 운용' : '운항 결과');
    frame.bar.set({doc: null, views: null, state: null, tools: [], primary: null, menu: () => this.menu()});
    this.results = new DayResults({document, host: this.stage, get: this.readResult, onRecord: () => this.paintBar(),
      onAircraft: id => {if (this.mode === 'day') this.go('run'); else void go('#/uam/design_analysis/operations/multi'); this.panel?.openAircraft(id);},
      emptyAction: mode === 'results' ? {label: '다중 운용', icon: 'network', press: () => void go('#/uam/design_analysis/operations/multi')} : null});
    if (mode === 'day') this.openDay(); else void this.openResults();
    document.addEventListener('keydown', event => this.escape(event), {signal: this.session.signal});
  }
  openDay() {
    const {document, stage, plan} = this, wide = roomForPanel(this.window);
    const settle = on => {this.paintBar(); if (on) this.paint();};
    this.setupPanel = sidePanel(document, stage, {id: 'day-setup-panel', title: '운항 설정', open: wide, onToggle: settle});
    this.setupPanel.root.setAttribute('data-map-cover', '');
    this.undo = button(document, {label: '기본값으로', kind: 'bare', size: 's', press: () => void this.askReset()}); this.setupPanel.actions.append(this.undo);
    this.tablePanel = sidePanel(document, stage, {id: 'day-table-panel', title: '시간표 요약', open: false, onToggle: settle});
    this.tablePanel.root.setAttribute('data-map-cover', '');
    this.setup = new DaySetup({document, plan, body: this.setupPanel.body, weather: this.weather, rules: {text: () => '기본', open: () => void go('#/uam/design_analysis/psu')}, network: this.network && {text: this.network.text, open: () => this.editNetwork()}, onArea: on => this.area(on), areaOn: () => Boolean(this.scrap), speeds: this.speeds, notify: this.notify,
      onRegion: () => this.showScope(), onLook: () => {if (this.pinned) this.pins(true);}});
    this.table = new DayTimetable({document, window: this.window, plan, host: stage, body: this.tablePanel.body, network: () => plan.api.network?.(), onEdit: () => this.go('setup'), ...this.tableOptions});
    this.making = null;
    this.panel = new RunningPanel({document, window: this.window, stage, globe: this.globe, onOpen: () => this.paintBar(), notify: this.notify, rules: () => void go('#/uam/design_analysis/psu'), ...this.running});
    this.panel.setWhole(this.strip.whole); if (this.strip.decks) this.panel.setDecks(this.strip.decks, this.environment());
    if (this.flying) {this.panel.setStatus(this.control.status); this.step = 'run';} else if (this.step === 'run') this.step = plan.review ? 'timetable' : 'setup';
    void plan.load(); if (plan.reviewId && !plan.review) void plan.readReview();
    this.go(this.step, true);
  }
  async openResults() {
    this.results.mount(); this.paintBar();
    const {results} = this, records = await results.readRecords();
    if (this.results !== results || !this.isOpen) return;
    results.choose(this.wanted ?? (this.flying ? 'simulation' : records[0]?.id ?? (results.received ? 'physical' : MONITORED))); this.wanted = null; this.paintBar();
  }
  close() {
    if (!this.mode) return;
    this.word?.remove(); this.word = null; if (this.mode === 'day') this.rest(false); this.keepStrip(false); this.editor?.close(); this.session.abort(); this.pins(false); this.results?.unmount(); this.table?.unmount(); this.panel?.destroy(); this.setupPanel?.destroy(); this.tablePanel?.destroy();
    if (this.stage) delete this.stage.dataset.day;
    this.bar.bar.set({doc: null, views: null, state: null, tools: [], primary: null, menu: null}); this.bar.release?.();
    this.mode = this.results = this.table = this.panel = this.setup = this.setupPanel = this.tablePanel = this.barStamp = null; this.recording('current'); this.mark(this.control.status);
    if (this.shownRegion) {this.globe()?.setOverview?.('seoul'); this.shownRegion = null;}
  }

  // ---- the four steps -----------------------------------------------------------
  reach(step) {
    const {plan} = this;
    if (step === 'timetable') return plan.review || plan.making ? '' : '시간표 생성 뒤 표시';
    if (step === 'run') return this.flying || this.resume ? '' : '운항 시작 뒤 표시';
    if (step === 'result') return this.flying || this.ended ? '' : '운항 뒤 표시';
    return '';
  }
  get resume() {return this.control.recovery?.id === 'resume' ? this.control.recovery : null;}
  go(step, first = false) {
    if (this.mode !== 'day' || !first && this.step === step) return true;
    this.editor?.close();
    if (step === 'run' && !this.flying) {if (this.resume) void this.resume.press(); return false;}
    const phone = !roomForPanel(this.window); this.step = step; this.stage.dataset.day = step;
    for (const [panel, name] of [[this.setupPanel, 'setup'], [this.tablePanel, 'timetable'], [this.panel.panel, 'run']]) if (step !== name) panel.close();
    if (step !== 'timetable') this.table.unmount(); if (step !== 'result') this.results.unmount();
    if (step === 'setup') {if (!phone) this.setupPanel.open();}
    if (step === 'timetable') {this.table.mount(); if (this.plan.making || !this.hasFlights) this.tablePanel.close(); else if (!phone) this.tablePanel.open();}
    if (step === 'run' && !phone) this.panel.panel.open();
    // One of them closing says so on the stage, also when another already stood open.
    if ([this.setupPanel, this.tablePanel, this.panel.panel].some(panel => panel.isOpen)) this.stage.dataset.panel = 'open';
    if (step === 'result') {this.results.mount(); this.results.choose(this.flying ? 'simulation' : this.ended ?? 'current'); void this.results.readRecords().then(() => this.isOpen && this.paintBar());} else this.recording('current');
    this.pins(step === 'setup'); this.rest(step === 'timetable' || step === 'result'); this.paint();
    return true;
  }
  // The timetable and the results cover the map wholly: nothing is drawn behind them.
  rest(on) {this.globe()?.setResting?.(on || Boolean(this.rested()));}
  async askReset() {if (await ask(this.document, {title: '운항 설정 기본값', detail: '버티포트, 운항 시간, 수요, 기체 구성 변경', action: '기본값으로'})) this.plan.reset();}
  // The routes and the vertiports in use, edited in the panel of the settings.
  editNetwork() {
    const {setupPanel, document} = this, host = document.createElement('div'), editor = this.network.open(host); host.className = 'day-network';
    this.pins(false); this.editor = {close: () => {editor.close?.(); editor.destroy?.(); back.remove(); this.editor = null; this.undo.hidden = false; setupPanel.title('운항 설정'); this.setup.shown = null; void this.plan.reload(); this.pinStamp = null; this.paint();}};
    const back = button(document, {label: '운항 설정으로', icon: 'back', kind: 'bare', size: 's', iconOnly: true, press: () => this.editor.close()});
    setupPanel.head.prepend(back); setupPanel.title('항로망'); this.undo.hidden = true; setupPanel.body.replaceChildren(host); editor.render(host); editor.activate?.(); setupPanel.open();
  }
  async generate() {
    const {plan} = this;
    if (plan.problem) {plan.say(plan.problem); if (this.step !== 'setup') this.go('setup'); this.setupPanel.open(); return;}
    const done = plan.generate(); this.go('timetable'); this.table.update(); this.paint();
    if (!await done && this.isOpen && this.step === 'timetable') this.go('setup');
    if (this.table?.root) {this.table.drawnFor = null; this.table.update(); if (this.hasFlights && roomForPanel(this.window)) this.tablePanel.open();}
  }
  async start() {
    this.table?.time?.pause(); this.rest(false);
    const status = await this.plan.start();
    if (status && this.isOpen) {this.go('run'); void this.control.play();}
  }
  async restart() {if (await ask(this.document, {title: '처음부터 운항', detail: '첫 비행편부터 다시 운항', action: '처음부터'})) await this.control.restart();}
  async finish() {
    const {control} = this, {status} = control, id = status?.recording?.scenario_id ?? status?.scenario_id ?? null;
    const closed = await control.close();
    if (!closed) return;
    this.ended = id; this.plan.flown = true; if (this.mode !== 'day') return;
    this.step = 'run'; this.go('result');
  }

  // ---- what changed ---------------------------------------------------------------
  changed(what) {
    if (this.mode !== 'day') return;
    if (what === 'timetable' && this.step === 'timetable') this.table.update();
    this.paint();
  }
  progressed() {
    if (this.mode !== 'day') return;
    const wanted = this.step === 'timetable' && this.plan.making && this.progress.state !== 'idle';
    if (wanted && !this.making && this.table.root) {this.making = progressCover(this.document, '시간표 생성'); this.table.root.append(this.making.root);}
    else if (!wanted) {this.making?.leave(); this.making = null;}
    this.making?.paint(this.progress);
    this.table.root?.toggleAttribute('data-making', Boolean(wanted));
  }
  opened() {if (this.mode === 'day') {this.panel.setWhole(this.strip.whole); this.panel.setStatus(this.control.status); this.go('run');}}
  closed() {this.mark(null); if (this.mode === 'day' && this.step === 'run') this.go(this.plan.review ? 'timetable' : 'setup'); else this.paint();}
  // The row of the side bar says how the day stands while another page is open.
  mark(status) {
    // Not while the day itself is seen; a design page over the resting map leaves this one open behind it.
    const day = this.flying && (this.mode !== 'day' || this.rested()) ? status : null, done = day?.flights ? Math.round(100 * (day.flights_completed ?? 0) / day.flights) : 0;
    this.badge?.(day ? day.pilot_failures ? {text: '비행 오류', tone: 'danger'} : day.state === 'finished' ? {text: '완료', tone: 'ok'} : day.state === 'paused' ? {text: '일시정지', tone: 'caution'} : {text: `${done} %`, tone: 'info'} : null);
  }
  painted(status) {this.mark(status); if (this.mode !== 'day') return; this.panel.setStatus(status); this.sit(); this.paintBar();}
  // In the cockpit the instruments have the whole stage; the card is back when the pilot's seat is left.
  sit() {
    const inside = Boolean(this.globe()?.cockpit?.active), panel = this.panel.panel;
    if (inside === Boolean(this.seat)) return;
    if (inside) {this.seat = {open: panel.isOpen}; if (panel.isOpen) panel.close();}
    else {const {open} = this.seat; this.seat = null; if (open && this.step === 'run') panel.open();}
  }
  decks(answer) {if (this.mode === 'day') this.panel.setDecks(answer, this.environment());}
  whole(day) {if (this.mode === 'day') this.panel.setWhole(day);}
  // The map says what was chosen on it: an aircraft of the day, or a vertiport.
  select(entity) {if (this.mode !== 'day' || this.step !== 'run') return false; this.panel.select(entity?.entity_id ?? null); this.paintBar(); return true;}
  openPort(id) {if (this.mode !== 'day' || this.step !== 'run') return false; void this.panel.openPort(id, {pressed: true}); return true;}
  escape(event) {
    if (this.step === 'setup' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.target?.closest?.('input,textarea,select')) {if (this.plan.undo()) event.preventDefault(); return;}
    if (event.key !== 'Escape' || event.defaultPrevented || this.rested() || this.document.querySelector('dialog[open],.adt-menu:not([data-leaving])') || this.globe()?.cockpit?.active) return;
    if (this.editor) {event.preventDefault(); this.editor.close();}
    else if (this.scrap) {event.preventDefault(); this.area(false);}
    else if (this.results?.side?.isOpen) {event.preventDefault(); this.results.side.close();}
    else if (this.step === 'run' && this.panel?.chosen) {event.preventDefault(); this.panel.leave(); this.globe()?.select(null);}
  }

  // The vertiports on the map take part or not with a press, and their connections stand between them.
  // The map shows the vertiports of the day; 전체 보기 comes back to them.
  frameScope() {
    const ports = this.plan.scopeRecords().map(record => ({lon: Number(record.longitude), lat: Number(record.latitude)})).filter(port => Number.isFinite(port.lon) && Number.isFinite(port.lat));
    const region = ports.length && ports.every(port => port.lat < 36.5) ? 'ulsan' : 'seoul', moved = region !== (this.shownRegion ?? 'seoul');
    this.shownRegion = region; this.globe()?.setOverview?.(region, ports.length > 1 ? ports : null);
    return moved;
  }
  showScope() {this.frameScope(); this.globe()?.reset(Boolean(this.window.matchMedia?.('(prefers-reduced-motion: reduce)').matches));}
  // An area drawn on the map: every vertiport in it joins the choice, a single press joins or leaves.
  area(on) {
    const globe = this.globe(), {plan} = this;
    if (!globe || Boolean(this.scrap) === Boolean(on)) return;
    if (!on) {this.scrap = null; globe.cancelScrap?.(); this.pinned = false; this.pinStamp = null; this.paint(); return;}
    globe.setFlightPortPicker(null);
    this.scrap = {records: () => plan.records, selected: () => plan.state.scope, finish: () => this.area(false),
      onScrap: ids => plan.setScope([...plan.state.scope, ...ids]), onToggle: id => plan.toggle(id)};
    globe.beginScrap(this.scrap); this.paint();
  }
  pins(on) {
    const globe = this.globe(), {plan} = this;
    if (!globe || globe.viewer?.isDestroyed?.()) return;
    if (!on && this.scrap) this.area(false);
    if (!on) {if (this.pinned) {this.pinned = this.pinStamp = null; globe.setFlightPortPicker(null); globe.vertiportLayer?.highlightScope?.([]); globe.showDemandPairs?.([]); globe.setDemandFocus?.(false); globe.viewer.scene.requestRender();} return;}
    if (!this.pinned) {this.pinned = true; globe.setFlightPortPicker({records: () => globe.vertiportLayer.records.values(), onToggle: id => {this.setup.own = true; plan.toggle(id);}});}
    const live = (plan.pairs?.() ?? []).filter(pair => pair.kept), {looked} = this.setup, stamp = JSON.stringify([plan.state.scope, plan.state.broken, plan.state.excluded, plan.state.range, looked]);
    if (stamp === this.pinStamp) return;
    // A day kept in another region is shown where it is.
    if (plan.listState === 'ready' && this.frameScope() && !this.scrap && !this.setup.own) this.showScope();
    this.pinStamp = stamp; globe.vertiportLayer?.highlightScope?.(plan.state.scope);
    // The straight lines of a few pairs say who is joined to whom. Those of a whole region would lie over its routes: there only
    // the connections of the vertiport that is looked at.
    const drawn = live.length <= FEW_PAIRS ? live : looked ? live.filter(pair => pair.from === looked || pair.to === looked) : [];
    globe.setDemandFocus?.(drawn.length > 0); globe.showDemandPairs?.(drawn, {}); globe.viewer.scene.requestRender();
  }

  // ---- the bar ----------------------------------------------------------------------
  paint() {
    if (!this.mode) return;
    this.keepStrip(this.mode === 'day' && this.step === 'run');
    if (this.mode === 'day') {
      const {plan} = this;
      if (this.step === 'setup' && !this.editor) {this.setup.paint(); this.pins(true);}
      this.undo.hidden = Boolean(this.editor) || plan.untouched && plan.region === '수도권';
      this.paintError(); this.progressed();
    }
    this.paintBar();
  }
  // On a phone the open panel ends above the strip of a running day.
  keepStrip(on) {const {strip} = this.control.view ?? {}; if (strip && this.kept !== on) {this.kept = on; strip.keep(on);} else if (!strip) this.kept = null;}
  paintError() {
    const {plan} = this, words = (plan.listState === 'error' ? '' : plan.error) || (this.control.recovery?.id === 'unload' ? '지난 운항 정리 필요' : '');
    for (const panel of [this.setupPanel, this.tablePanel]) {
      let node = panel.foot.querySelector('.day-error');
      if (!words) {node?.remove(); continue;}
      if (!node) {node = this.document.createElement('p'); node.className = 'day-error'; node.setAttribute('role', 'alert'); panel.foot.append(node);}
      if (node.textContent !== words) node.textContent = words;
    }
  }
  paintBar() {
    if (!this.mode) return;
    const {bar} = this.bar;
    if (this.mode === 'results') {
      bar.set({doc: {label: this.results.recording === null ? '운항 기록' : this.results.name, title: '운항 기록 선택', open: node => this.openRecords(node)}, tools: this.compareTool(), primary: null});
      this.recording(!this.results.recording || this.results.recording === MONITORED ? 'current' : this.results.recording);
      return;
    }
    const {step, plan, control} = this, status = control.status, stamp = plan.changedSince;
    bar.set({views: {kind: 'steps', label: '운항 단계', value: step, onChange: id => {if (this.reach(id)) return false; const kept = this.go(id); return kept;}, items: STEPS.map(item => {const reason = this.reach(item.id); return {...item, disabled: Boolean(reason), reason};})},
      state: step === 'run' ? control.recording ? {text: `녹화 중 ${control.filmed}`, tone: 'danger'} : dayState(status, control.stale) : plan.changedSince && step !== 'result' ? {text: '설정 변경됨', tone: 'caution'} : null, primary: this.primary(), tools: this.tools()});
    this.bar.bar.viewBox.toggleAttribute('data-stale', stamp);
  }
  primary() {
    const {plan, step} = this, busy = Boolean(plan.making || plan.starting);
    if (step === 'run' || step === 'result') return null;
    // The page was loaded again, or this is a second one: the day still runs at the server.
    if (this.resume) return {label: this.resume.label, short: '이어 보기', icon: 'start', press: () => void this.resume.press()};
    if (step === 'setup' || !plan.review || plan.stale) return {label: plan.stale ? '시간표 다시 생성' : '시간표 생성', short: plan.stale ? '다시 생성' : readHomeLanguage() === 'en' ? 'Make' : null, icon: 'calendar', busy, disabled: Boolean(plan.problem) && plan.listState !== 'loading', reason: plan.problem, press: () => void this.generate()};
    const blocked = this.flying ? '운항 중' : !this.hasFlights ? '편성된 비행편 없음' : plan.applyBlocked();
    return {label: readHomeLanguage() === 'en' ? 'Start day' : '운항 시작', icon: 'start', busy, disabled: Boolean(blocked), reason: blocked, press: () => void this.start()};
  }
  tools() {
    const {views, step} = this, panel = step === 'setup' ? this.setupPanel : step === 'timetable' ? this.tablePanel : step === 'run' ? this.panel.panel : null, label = {setup: '운항 설정', timetable: '시간표 요약', run: '운항 현황'}[step];
    const shown = panel && {label, pressed: panel.isOpen, press: () => panel.toggle()};
    if (step === 'result') return this.compareTool();
    if (step === 'timetable') return this.plan.making || !this.hasFlights ? [] : stageTools({say, panel: shown});
    const map = {fit: () => this.globe()?.reset(true), ...this.map}, own = step === 'run' && Boolean(this.panel.chosen?.aircraft) && views.views().length > 0, at = own ? views.currentView() : 'map';
    const after = act => id => {act(id); this.paintBar();};
    return stageTools({say, view: {value: at === 'map' ? '' : viewLabel(at, 'ko'), menu: () => own ? viewRows(this.document, say, {current: views.currentView(), available: views.views(), way: views.chaseWay(), onView: after(views.view), onWay: after(views.chase), adjust: views.adjust, free: true, map}) : mapRows(say, map)},
      display: {menu: () => displayRows({document: this.document, say})},
      capture: step === 'run' ? {menu: () => {const filming = Boolean(views.filmed()); return [{icon: 'camera', label: '사진', hint: 'C', press: () => views.photo()}, {icon: filming ? 'stop' : 'record', label: filming ? '녹화 종료' : '녹화', hint: 'V', press: () => views.film()}];}} : null, panel: shown});
  }
  menu() {
    const {plan, mode, step} = this, rows = [];
    if (mode === 'day' && (step === 'setup' || step === 'timetable')) {
      rows.push({icon: 'upload', label: '운항 설정 불러오기', press: () => this.load()}, {icon: 'save', label: '운항 설정 저장', press: () => plan.save(step === 'timetable' ? plan.reviewSetup : null)});
      if (step === 'setup') rows.unshift({icon: 'undo', label: '되돌리기', hint: 'Ctrl Z', disabled: !plan.canUndo, reason: '되돌릴 변경 없음', press: () => plan.undo()});
      if (this.control.recovery?.id === 'unload') rows.push({icon: 'trash', label: '지난 운항 정리', press: () => void this.control.recovery.press()});
    }
    if (mode === 'day' && step === 'run' && this.flying) rows.push({icon: 'to_start', label: '처음부터', press: () => void this.restart()});
    if (this.results?.available && (mode === 'results' || step === 'result')) {
      const {listing} = this.results;
      rows.push({icon: 'download', label: '비행편 표 CSV', hint: listing ? listing.rows.length < listing.total ? `${listing.rows.length.toLocaleString('ko-KR')} / ${listing.total.toLocaleString('ko-KR')}편` : `${listing.total.toLocaleString('ko-KR')}편` : null, disabled: !listing, reason: '비행편 표를 연 뒤 저장 가능', press: () => this.saveFlights(listing)});
    }
    return moreRows({say, rows, document: this.document});
  }
  // The flights of the table in sight as a file, made here of the rows the page holds.
  saveFlights({rows, name, portName}) {
    const url = URL.createObjectURL(new Blob([flightsCsv(rows, portName, interiorText)], {type: 'text/csv'})), link = this.document.createElement('a');
    link.href = url; link.download = `${interiorText('비행편')}_${interiorText(name)}.csv`.replace(/[\\/:*?"<>|]/g, '').replace(/[\s,]+/g, '_'); this.document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  load() {
    const input = this.document.createElement('input'); input.type = 'file'; input.accept = 'application/json,.json';
    input.onchange = async () => {
      const [file] = input.files ?? []; if (!file) return;
      try {this.plan.read_file(await file.text()); this.go('setup');} catch {this.plan.say('운항 설정 파일이 아님');}
    };
    input.click();
  }
  compareTool() {
    const {results} = this, others = results?.records.filter(record => record.id !== results.recording) ?? [], live = results?.recording !== MONITORED;
    if (!results?.available) return [];
    return [{id: 'compare', icon: 'compare', label: '비교', text: true, value: results.otherName, disabled: !others.length && !live, reason: '비교할 기록 없음',
      menu: () => [{label: '비교 안 함', checked: !results.otherId, press: () => void results.compare(null)}, ...(live ? [{icon: 'antenna', label: '실시간 운항', checked: results.otherId === MONITORED, press: () => void results.compare(MONITORED)}] : []), ...(others.length ? [{title: '운항 기록'}] : []), ...others.slice(0, 60).map(record => ({label: results.label(record), checked: results.otherId === record.id, press: () => void results.compare(record.id)}))]}];
  }
  openRecords(node) {
    const {results} = this;
    const rows = () => [...(this.flying ? [{icon: 'plane', label: '운항 중인 시간표', checked: results.recording === 'simulation', press: () => results.choose('simulation')}] : []), {icon: 'antenna', label: '실시간 운항', checked: results.recording === MONITORED, press: () => results.choose(MONITORED)},
      ...(results.received ? [{icon: 'antenna', label: '수신한 운항', checked: results.recording === 'physical', press: () => results.choose('physical')}] : []), ...(results.records.length ? [{title: '운항 기록'}] : []), ...results.records.slice(0, 60).map(record => ({label: results.label(record), checked: results.recording === record.id, press: () => results.choose(record.id)}))];
    openMenu(node, rows, {label: '운항 기록'}); void results.readRecords();
  }
}
