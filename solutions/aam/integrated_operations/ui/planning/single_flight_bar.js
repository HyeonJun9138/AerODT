// What one single flight stands in the map's bar (shell/app_topbar.js setFlight, 2026-12-17), so the bar reads as a
// flight room's does: the way back to the single flight's setup, the aircraft and the viewpoint beside the title,
// and that flight's own controls first in the one 컨트롤 menu. It owns no flight and no camera: every button asks
// the page through `actions`, and what is pressed now is read back from the page each time it is painted.
import {iconNode} from '../../../../../platform/web/shell/icons.js';

// The viewpoints, named as the flight room names them (domains/drone/drone_studio.js).
export const FLIGHT_VIEWS = Object.freeze([
  ['free', '자유 시점', 'Free view', 'eye'],
  ['heading', '진행 방향 고정', 'Held to heading', 'forward'],
  ['cockpit', '조종석', 'Cockpit', 'yoke'],
  ['map', '추적 해제', 'Not following', 'map'],
]);
const PAINT_MS = 500;

export class SingleFlightBar {
  // actions: {back(), view(id), currentView() -> id, replay(), pilot(), data(), routesShown() -> bool, toggleRoutes()}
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

  // `name`: the aircraft as its list calls it. `manual`: flown by hand from its cockpit rather than replayed.
  show({name = '', manual = false, fleet = false} = {}) {
    const key = `${fleet ? 'fleet' : manual ? 'manual' : 'replay'}/${name}/${this.english() ? 'en' : 'ko'}`;
    if (key === this.key) {this.paint(); return;}
    this.hide({keepBar: true});
    this.key = key; this.manual = manual;
    const el = this.el.bind(this);
    const tag = el('span', {class: 'app-topbar__flight-tag'}, this.icon('plane'),
      el('span', {text: this.word('기체', 'Aircraft')}), el('strong', {class: 'app-topbar__flight-name', text: name}));
    const views = fleet && !name ? [] : [tag];
    // A flight flown by hand is seen from its cockpit, which has its own way out (the cockpit's toolbar).
    if (!manual && views.length) {
      this.viewName = el('strong', {class: 'app-topbar__flight-name'});
      this.viewButton = el('button', {type: 'button', class: 'adt-btn adt-btn--quiet adt-btn--s', 'aria-expanded': 'false',
        'aria-controls': 'single-flight-views', 'aria-label': this.word('시점', 'View'),
        title: this.word('시점', 'View'), onclick: () => this.openMenu(!this.menuOpen)},
        this.icon('eye'), el('span', {text: this.word('시점', 'View')}), this.viewName, this.icon('down', 14));
      this.menu = el('div', {id: 'single-flight-views', class: 'app-topbar__flight-menu', role: 'group', popover: 'manual',
        'aria-label': this.word('시점', 'View'), hidden: true});
      this.viewItems = new Map();
      const options = fleet ? [['focus', '기체 위치로', 'Locate aircraft', 'eye'], ...FLIGHT_VIEWS] : FLIGHT_VIEWS;
      for (const [id, ko, en, icon] of options) {
        const item = el('button', {type: 'button', class: 'adt-btn adt-btn--quiet adt-btn--s', 'data-view': id, 'aria-pressed': 'false',
          onclick: () => {this.openMenu(false, true); this.actions.view?.(id); this.paint();}},
          this.icon(icon), el('span', {text: this.word(ko, en)}));
        this.viewItems.set(id, item); this.menu.append(item);
      }
      this.document.body.append(this.menu);
      views.push(this.viewButton);
      this.document.addEventListener('pointerdown', this.away, true);
      this.document.addEventListener('keydown', this.keys, true);
    }
    const control = (id, icon, ko, en, press, pressed = null) => {
      const node = el('button', {type: 'button', class: 'adt-btn adt-btn--quiet adt-btn--s', 'data-flight-control': id,
        'aria-pressed': pressed === null ? null : String(pressed), onclick: () => press(node)},
        this.icon(icon, 18), el('span', {text: this.word(ko, en)}));
      return node;
    };
    const close = () => this.topbar.showToolList(false, true);
    this.routes = control('routes', 'route', '항로 표시', 'Routes', () => {this.actions.toggleRoutes?.(); this.paint();},
      Boolean(this.actions.routesShown?.()));
    const controls = fleet ? [] : [
      manual ? control('pilot', 'yoke', '조종', 'Flight controls', () => {close(); this.actions.pilot?.();})
        : control('replay', 'play', '재생', 'Playback', () => {close(); this.actions.replay?.();}),
      control('data', 'chart', '데이터', 'Data', () => {close(); this.actions.data?.();}),
      this.routes,
    ];
    this.topbar.setFlight({
      fleet,
      back: fleet ? null : {label: this.word('단일 비행', 'Single flight'),
        title: this.word('비행을 닫고 단일 비행 설정으로', 'Close the flight and return to its setup'), go: () => this.actions.back?.()},
      views, controls,
    });
    this.paint();
    this.timer = this.window.setInterval(() => this.paint(), PAINT_MS);
  }
  hide({keepBar = false} = {}) {
    if (this.key === null) return;
    this.key = null;
    if (this.timer !== null) this.window.clearInterval(this.timer);
    this.timer = null;
    this.openMenu(false);
    this.document.removeEventListener('pointerdown', this.away, true);
    this.document.removeEventListener('keydown', this.keys, true);
    this.menu?.remove(); this.menu = this.viewButton = this.viewName = this.viewItems = this.routes = null;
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
  // Read back from the page: which viewpoint is in use and whether the routes are drawn.
  paint() {
    if (this.key === null) return;
    if (this.viewItems) {
      const current = this.actions.currentView?.() ?? 'map';
      const [, ko, en] = FLIGHT_VIEWS.find(([id]) => id === current) ?? FLIGHT_VIEWS[0];
      const name = this.word(ko, en);
      if (this.viewName.textContent !== name) this.viewName.textContent = name;
      for (const [id, item] of this.viewItems) {
        const pressed = String(id === current);
        if (item.getAttribute('aria-pressed') !== pressed) item.setAttribute('aria-pressed', pressed);
      }
    }
    if (this.routes) {
      const pressed = String(Boolean(this.actions.routesShown?.()));
      if (this.routes.getAttribute('aria-pressed') !== pressed) this.routes.setAttribute('aria-pressed', pressed);
    }
  }
  destroy() {this.hide();}
}
