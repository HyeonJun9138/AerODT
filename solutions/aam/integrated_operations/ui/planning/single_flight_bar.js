// What one flight stands in the map's bar (shell/app_topbar.js setFlight, 2026-12-17), so the bar reads as a flight
// room's does: the way back to the page the flight was opened from, the aircraft and the view beside the title. The
// views and their keys are the ones of every flight (/visualization/flight_views.js), and the map has one more at
// their end: the map itself, not following. It owns no flight and no camera: every button asks the page through
// `actions`, and what is pressed now is read back from the page each time it is painted.
import {iconNode} from '../../../../../platform/web/shell/icons.js';
const {CHASE_WAYS, FLIGHT_VIEWS, viewChoices}=await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/flight_views.js' : '/visualization/flight_views.js');

export const MAP_VIEW = Object.freeze({id: 'map', key: '', icon: 'map', ko: '지도로', en: 'Map'});
const PAINT_MS = 500;

export class SingleFlightBar {
  // actions: {back(), view(id), currentView() -> id, chase(way), chaseWay() -> id, views() -> [ids this flight has],
  // find() (the aircraft in the middle of the picture; the many aircraft of a day only),
  // photo(), film() (begins or ends a recording), filmed() -> its length so far or '' (a single flight; the day has
  // both in its console)}
  constructor({document = globalThis.document, window = globalThis.window, topbar, actions = {}, english = () => false}) {
    Object.assign(this, {document, window, topbar, actions, english});
    this.key = null; this.timer = null; this.menuOpen = false;
    this.away = event => {
      if (!this.menuOpen) return;
      const node = event.composedPath?.()[0] ?? event.target;
      if (!this.menu.contains(node) && !this.viewButton.contains(node)) this.openMenu(false);
    };
    this.keys = event => {
      if (!this.menuOpen || event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      this.openMenu(false, true);
    };
  }
  get shown() {return this.key !== null;}
  word(ko, en) {return this.english() ? en : ko;}
  el(tag, props = {}, ...children) {
    const node = this.document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (name === 'class') node.className = value; else if (name === 'text') node.textContent = value;
      else if (name.startsWith('on')) node[name] = value; else node.setAttribute(name, value === true ? '' : String(value));
    }
    node.append(...children.filter(Boolean));
    return node;
  }
  icon(name, size = 16) {return iconNode(this.document, name, {size, className: 'adt-icon'});}

  // `name`: the aircraft as its list calls it. `replay`: a record is played again. `fleet`: one aircraft of a day.
  show({name = '', replay = false, fleet = false} = {}) {
    const key = `${fleet ? 'fleet' : replay ? 'replay' : 'flight'}/${name}/${this.english() ? 'en' : 'ko'}`;
    if (key === this.key) {this.paint(); return;}
    this.hide({keepBar: true});
    this.key = key;
    const el = this.el.bind(this), views = [];
    const chosen = run => {this.openMenu(false, true); run(); this.paint();};
    const press = (id, icon, ko, en, run) => el('button', {type: 'button', class: 'adt-btn adt-btn--quiet adt-btn--s',
      'data-view': id, 'aria-pressed': 'false', onclick: () => chosen(run)}, this.icon(icon), el('span', {text: this.word(ko, en)}));
    if (!fleet || name) {
      views.push(el('span', {class: 'app-topbar__flight-tag'}, this.icon('plane'),
        el('span', {text: this.word('기체', 'Aircraft')}), el('strong', {class: 'app-topbar__flight-name', text: name, title: name})));
      this.viewName = el('strong', {class: 'app-topbar__flight-name'});
      this.viewButton = el('button', {type: 'button', class: 'adt-btn adt-btn--quiet adt-btn--s', 'aria-expanded': 'false',
        'aria-controls': 'single-flight-views', 'aria-label': this.word('시점', 'View'),
        title: this.word('시점', 'View'), onclick: () => this.openMenu(!this.menuOpen)},
        this.icon('eye'), el('span', {text: this.word('시점', 'View')}), this.viewName, this.icon('down', 14));
      this.menu = el('div', {id: 'single-flight-views', class: 'app-topbar__flight-menu', role: 'group', popover: 'manual',
        'aria-label': this.word('시점', 'View'), hidden: true});
      if (fleet) this.menu.append(press('focus', 'focus', '기체 찾기', 'Find aircraft', () => this.actions.find?.()));
      const {views: list, ways, nodes} = viewChoices(this.document, (ko, en) => this.word(ko, en),
        {onView: id => chosen(() => this.actions.view?.(id)), onWay: id => chosen(() => this.actions.chase?.(id))});
      const map = press(MAP_VIEW.id, MAP_VIEW.icon, MAP_VIEW.ko, MAP_VIEW.en, () => this.actions.view?.(MAP_VIEW.id));
      nodes[0].append(map);
      this.ways = ways; this.viewItems = new Map([...list, [MAP_VIEW.id, map]]);
      this.menu.append(...nodes);
      this.document.body.append(this.menu);
      views.push(this.viewButton);
      this.document.addEventListener('pointerdown', this.away, true);
      this.document.addEventListener('keydown', this.keys, true);
    }
    const controls = [];
    if (!fleet) {
      const shot = (id, icon, name, key, run) => el('button', {type: 'button', class: 'adt-btn adt-btn--s', id: 'flight-' + id,
        'aria-keyshortcuts': key, onclick: () => {this.topbar.showToolList?.(false); run(); this.paint();}},
        this.icon(icon, 18), name, el('kbd', {class: 'app-topbar__flight-key', text: key}));
      this.filmName = el('span', {text: this.word('녹화', 'Record')});
      controls.push(shot('photo', 'camera', el('span', {text: this.word('사진', 'Photo')}), 'C', () => this.actions.photo?.()),
        shot('film', 'record', this.filmName, 'V', () => this.actions.film?.()));
      // Recorded, the bar says so for as long as it lasts, and a press there ends it.
      this.filmSign = el('button', {type: 'button', class: 'adt-btn adt-btn--quiet adt-btn--s app-topbar__flight-film', hidden: true,
        title: this.word('녹화 종료 (V)', 'Stop recording (V)'), onclick: () => {this.actions.film?.(); this.paint();}},
        this.icon('stop'), el('span', {text: this.word('녹화 중', 'Recording')}), this.filmTime = el('strong'));
      views.push(this.filmSign);
    }
    const to = replay ? this.word('비행 기록', 'Flight records') : this.word('비행 시뮬레이션', 'Flight simulation');
    this.topbar.setFlight({
      fleet, title: replay ? this.word('다시 보기', 'Replay') : null,
      back: fleet ? null : {label: to, title: this.english() ? 'Back to ' + to : to + '으로 돌아가기', go: () => this.actions.back?.()},
      views, controls,
    });
    this.paint();
    this.timer = this.window.setInterval(() => this.paint(), PAINT_MS);
  }
  hide({keepBar = false} = {}) {
    if (this.key === null) return;
    this.key = null;
    // A flight that is gone takes its recording with it: what there is of it is saved.
    if (!keepBar && this.filmSign && this.actions.filmed?.()) this.actions.film?.();
    this.filmSign = this.filmTime = this.filmName = null;
    if (this.timer !== null) this.window.clearInterval(this.timer);
    this.timer = null;
    this.openMenu(false);
    this.document.removeEventListener('pointerdown', this.away, true);
    this.document.removeEventListener('keydown', this.keys, true);
    this.menu?.remove(); this.menu = this.viewButton = this.viewName = this.viewItems = this.ways = null;
    if (!keepBar) this.topbar.setFlight(null);
  }
  openMenu(open, restore = false) {
    if (!this.menu) return;
    this.menuOpen = Boolean(open);
    this.viewButton.setAttribute('aria-expanded', String(this.menuOpen));
    if (this.menuOpen) {
      this.menu.hidden = false;
      this.menu.showPopover?.();
      const box = this.viewButton.getBoundingClientRect?.();
      if (box) {
        const right = (this.window.innerWidth ?? Infinity) - (this.menu.offsetWidth ?? 0) - 10;
        this.menu.style.left = Math.max(10, Math.min(box.left, right)) + 'px';
        this.menu.style.top = box.bottom + 9 + 'px';
      }
      (this.viewItems.get(this.actions.currentView?.()) ?? this.menu.firstElementChild)?.focus?.({preventScroll: true});
    } else {
      this.menu.hidePopover?.();
      this.menu.hidden = true;
      if (restore) this.viewButton.focus?.({preventScroll: true});
    }
  }
  // Read back from the page: the view in use, the way behind the aircraft and the views this flight has now. A view it
  // does not have is out of the list; the others keep their numbers.
  paint() {
    if (this.key === null || !this.viewItems) return;
    const current = this.actions.currentView?.() ?? 'map', way = this.actions.chaseWay?.() ?? CHASE_WAYS[0].id;
    const has = this.actions.views?.() ?? FLIGHT_VIEWS.map(view => view.id);
    const {ko, en} = FLIGHT_VIEWS.find(view => view.id === current) ?? MAP_VIEW;
    const name = this.word(ko, en), press = (node, on) => {
      if (node.getAttribute('aria-pressed') !== String(on)) node.setAttribute('aria-pressed', String(on));
    };
    if (this.viewName.textContent !== name) this.viewName.textContent = name;
    for (const [id, item] of this.viewItems) {
      press(item, id === current);
      const out = id !== 'map' && !has.includes(id);
      if (item.hidden !== out) item.hidden = out;
    }
    for (const [id, button] of this.ways) press(button, id === way);
    if (!this.filmSign) return;
    const time = this.actions.filmed?.() || '', film = time ? this.word('녹화 종료', 'Stop recording') : this.word('녹화', 'Record');
    if (this.filmSign.hidden !== !time) this.filmSign.hidden = !time;
    if (this.filmTime.textContent !== time) this.filmTime.textContent = time;
    if (this.filmName.textContent !== film) this.filmName.textContent = film;
  }
  destroy() {this.hide();}
}
