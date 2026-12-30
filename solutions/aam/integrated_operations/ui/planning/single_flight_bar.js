// The page of one flight on the map: a planned flight that flies itself, one flown by hand, the replay of a record, and
// an aircraft of the running day that somebody flies. Its bar is the bar of every page (shell/app_topbar.js frame), its
// strip the player's (flight_control_bar.js) or the pilot's (cockpit/manual_flight_panel.js), its panel 비행 정보
// (flight_info.js). It owns no flight and no camera: every press asks the page through `actions`, and what is chosen now
// is read back from the page.
import {buildElement, updateReadout} from '../../../../../platform/web/dom_builder.js';
import {ask, button} from '../../../../../platform/web/design_system/parts.js';
import {displayRows} from '../../../../../platform/web/map_marks.js';
import {helpWindow} from '../../../../../platform/web/shell/flight_help.js';
import {moreRows, stageTools} from '../../../../../platform/web/shell/stage_tools.js';
import {FlightInfo} from './flight_info.js';
const {FLIGHT_KEYS, FLIGHT_VIEWS, MAP_VIEW, viewRows} = await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/flight_views.js' : '/visualization/flight_views.js');

const say = ko => ko, PAINT_MS = 500;
// What is drawn on the map under one flight. The flight itself is not a mark: it is what the page is about.
const MARKS = ['labels', 'paths', 'ports', 'portLabels', 'lights', 'passengers', 'routes', 'routeLabels', 'places', 'airspace', 'buildings'];
const PAGES = {plan: ['계획 비행', '임무 생성'], replay: ['다시 보기', '비행 기록'], day: ['직접 조종', '다중 운용']};
const FLOWN = new Set(['power', 'yaw', 'yaw_near', 'move', 'height', 'cruise', 'fine']);
const CAPS = {Space: 'Space', Home: 'Home', Esc: 'Esc'};

export class SingleFlightBar {
  // actions: {back(), view(id), currentView() -> id, chase(way), chaseWay() -> id, views() -> [ids this flight has],
  // adjust (what can be set in the view in sight: the page object of viewRows), photo(), film() (begins or ends a
  // recording), filmed() -> its length so far or '', camera() -> opens the picture of the aircraft's own camera or null,
  // flown() -> true while a hand flies it, touch() -> a touch screen,
  // map: {fit, top, north, flat, isFlat}, how the map lies while nothing is followed,
  // flight() -> what the panel shows (flight_info.js), weather() -> opens 날씨와 시간,
  // guard() -> what is asked before the page is left, or null (a flight by hand in the air)}
  constructor({document = globalThis.document, window = globalThis.window, topbar, actions}) {
    Object.assign(this, {document, window, topbar, actions});
    this.key = null; this.frame = null; this.info = null; this.timer = null; this.painted = null;
  }
  get shown() {return this.key !== null;}

  // kind: 'plan', 'replay' or 'day'. `name`: the aircraft as its list calls it. `from`, `to`: the two vertiports.
  show({kind = 'plan', name = '', from = '', to = ''} = {}) {
    const key = [kind, name, from, to].join('/');
    if (key === this.key) {this.paint(); return;}
    const fresh = this.key === null || this.kind !== kind;
    this.key = key; this.kind = kind;
    const [title, back] = PAGES[kind];
    const frame = this.frame = this.topbar.frame('flight');
    frame.title(title); frame.back(back, () => this.leave());
    // On a phone held upright the bar has room for the aircraft only.
    const narrow = this.window?.matchMedia?.('(max-width:640px)').matches;
    frame.note([name, !narrow && from && to ? `${from} → ${to}` : ''].filter(Boolean).join(', '));
    frame.clock?.(kind === 'day');
    if (fresh) {
      this.info?.destroy();
      this.info = new FlightInfo({document: this.document, host: frame.stage, read: () => this.actions.flight?.(), onToggle: () => this.paint()});
      this.sign ??= this.filmSign();
      frame.bar.set({doc: null, views: null, primary: null, state: this.sign,
        menu: () => moreRows({say, document: this.document, help: () => this.help(),
          // F lowers an aircraft flown by hand.
          rows: [{icon: 'sun', label: '날씨와 시간', press: () => this.actions.weather?.()}]}).map(row => row.hint === 'F' && this.actions.flown?.() ? {...row, hint: undefined} : row)});
      frame.guard?.(() => this.actions.guard?.() ?? null);
      // North, straight down and 2D are rows of 시점 here too: the corner keeps the zoom and 전체 보기 (flight_control_bar.css).
      this.document.body?.setAttribute('data-one-flight', '');
    }
    this.painted = null; this.paint();
    if (this.timer === null) this.timer = this.window.setInterval(() => this.paint(), PAINT_MS);
  }
  hide() {
    if (this.key === null) return;
    this.key = null; this.kind = null; this.painted = null;
    // A flight that is gone takes its recording with it: what there is of it is saved.
    if (this.actions.filmed?.()) this.actions.film?.();
    if (this.timer !== null) this.window.clearInterval(this.timer);
    this.timer = null; this.info?.destroy(); this.info = null;
    this.document.body?.removeAttribute('data-one-flight');
    this.frame?.guard?.(null); this.frame?.release(); this.frame = null;
  }
  // Until the frame asks by itself (frame.guard), the way back of this page does.
  async leave() {
    const question = this.frame?.guard ? null : this.actions.guard?.();
    if (question && !await ask(this.document, question)) {question.stay?.(); return;}
    this.actions.back();
  }
  // While it records the bar says so, and a press there ends it.
  filmSign() {
    const node = button(this.document, {label: '녹화 중', icon: 'stop', kind: 'soft', title: '녹화 종료 (V)', press: () => {this.actions.film?.(); this.paint();}});
    this.filmTime = buildElement(this.document, 'strong', {class: 'flight-film__time'}); node.append(this.filmTime); node.hidden = true;
    return node;
  }
  paint() {
    if (this.key === null) return;
    const view = this.actions.currentView?.() ?? 'map', open = Boolean(this.info?.isOpen), film = this.actions.filmed?.() || '';
    this.info.observe();
    if (this.sign.hidden !== !film) this.sign.hidden = !film;
    updateReadout(this.filmTime, film);
    const painted = `${view}/${open}`;
    if (painted === this.painted) return;
    this.painted = painted;
    const {ko} = FLIGHT_VIEWS.find(row => row.id === view) ?? MAP_VIEW;
    this.frame.bar.set({tools: stageTools({say, view: {value: ko, menu: () => this.viewList()}, display: {menu: () => this.displayList()},
      capture: {menu: () => this.captureList()}, panel: {label: '비행 정보', pressed: open, press: () => this.info.toggle()}})});
  }
  viewList() {
    const {actions} = this, current = actions.currentView?.() ?? 'map';
    return viewRows(this.document, say, {current, map: current === 'map' ? actions.map : null, available: actions.views?.(), way: actions.chaseWay?.(), adjust: actions.adjust, free: true,
      onView: id => {actions.view?.(id); this.paint();}, onWay: id => actions.chase?.(id)});
  }
  // The aircraft's own camera as a small picture beside whatever view is on (shell/picture_window.js).
  displayList() {
    const camera = this.actions.camera?.();
    return displayRows({document: this.document, say, has: MARKS, rows: camera ? [{label: '카메라 창', checked: camera.shown, keep: true, press: camera.press}] : []});
  }
  captureList() {
    const {actions} = this, filming = Boolean(actions.filmed?.());
    return [{icon: 'camera', label: '사진', hint: 'C', press: () => actions.photo?.()},
      {icon: filming ? 'stop' : 'record', label: filming ? '녹화 종료' : '녹화', hint: 'V', press: () => {actions.film?.(); this.paint();}}];
  }
  help() {
    this.helpNode?.dialog.remove();
    const help = this.helpNode = helpWindow(this.document, {say}), flown = Boolean(this.actions.flown?.()), there = this.actions.views?.() ?? [];
    for (const {id, keys, vertical} of FLIGHT_KEYS) {
      if (id === 'start' || (!flown && FLOWN.has(id))) continue;
      const views = id === 'views' ? FLIGHT_VIEWS.filter(view => !there.length || there.includes(view.id)) : null;
      help.add(views ? views.map(view => view.key).join(' ') : CAPS[keys[0]] ?? keys.join(' '), (views ?? vertical).map(({ko}) => ko).join(', '));
    }
    help.hand(Boolean(this.actions.touch?.()));
    help.open();
  }
  destroy() {this.hide(); this.helpNode?.dialog.remove();}
}
