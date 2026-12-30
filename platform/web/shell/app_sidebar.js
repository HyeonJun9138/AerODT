// The one sidebar of the program: where one can go. The same on every page of AAM, Cinema and Satellite, however the page
// was opened (2026-12-30, docs/adr/20261230_gui_v3.md): the mark and the fold button, the solution with its switch, the
// search, the pages under small headings with the open one marked by a ground that slides from row to row, and at the foot
// the account with the menu for the whole program. Folded, icons stay and their names are tips. Cinema puts its models
// into the middle (fill).
//
// On a phone it is a drawer over a scrim: a button in the first place of the bar opens it; a choice, Escape or a press
// outside closes it. On a map it carries the map's bar (app_topbar.js), and everywhere the credits (credits_panel.js).
//
// A row is an address: pressing one is go(address) (route.js), so a sidebar needs nothing of the program around it.
import {buildElement} from '../dom_builder.js';
import {PHONE, openMenu} from '../design_system/parts.js';
import {iconNode} from './icons.js';
import {CreditsPanel} from './credits_panel.js';
import {AppTopbar} from './app_topbar.js';
import {pageBack, sidebarPlace, sidebarSections, workspaceLabel} from '../domains/workspace_tasks.js';
import {LANGUAGE_EVENT, readHomeLanguage} from './home_language.js';
import {isAam, partOf} from './home_domain.js';
import {leavePage} from './leave_guard.js';
import {installStageOnly} from './stage_only.js';
import {researchKnown} from './research_access.js';
import {go} from './route.js';

export const SIDEBAR_KEY = 'aerodt.sidebar.v1';
// Folding from anywhere: Ctrl+\ (Cmd+\ on a Mac). No page and no map shortcut uses it.
export const FOLD_SHORTCUT = 'Ctrl+\\';
export const isFoldKey = event => Boolean(event && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.code === 'Backslash' || event.key === '\\'));
const FOLD_MS = 240;
const picture = name => new URL(`./branding/domains/${name}.webp`, import.meta.url).href;
// The three solutions of the switch, by the picture they have at home.
export const SWITCH = Object.freeze([
  {id: 'aam', label: 'AAM', art: 'uam', address: '#/uam/flight_map/plan'},
  {id: 'satellite', label: 'Satellite', art: 'satellite', address: '#/satellite'},
  {id: 'cinema', label: 'Cinema', art: 'cinema', address: '#/library/cinema/viewer'},
]);
// The solution a page belongs to: the parts of AAM are one place.
export const solutionOf = (solution, item = null) => {
  const part = partOf(solution, item);
  return isAam(part) ? 'aam' : SWITCH.some(entry => entry.id === part) ? part : null;
};

export function readCollapsed(storage, width = 1440) {
  try { const stored = storage?.getItem(SIDEBAR_KEY); if (stored === 'collapsed') return true; if (stored === 'expanded') return false; } catch { /* No storage: the width decides. */ }
  return width <= 1280;
}

export class AppSidebar {
  // catalog(): the solutions as the server lists them. onHome: to the home screen. labOpen(): whether the code of 연구실
  // was given. accountMenu(anchor), account(): the menu at the foot and who is signed in. search(): the search window.
  // live(): whether the day of 실시간 모니터링 is running.
  constructor({document = globalThis.document, window = globalThis.window, storage = globalThis.localStorage, catalog = () => null, rail = null,
    onHome = () => go('#/home'), onLeave = () => {}, accountMenu = defaultMenu, account = defaultAccount, search = defaultSearch} = {}) {
    Object.assign(this, {document, window, storage, catalog, rail, onHome, onLeave, accountMenu, account, search});
    this.language = readHomeLanguage(storage); this.context = null; this.root = null; this.frame = null; this.filled = null; this.rows = new Map(); this.signature = null;
    this.narrow = window?.matchMedia?.('(max-width: 1024px)'); this.phone = window?.matchMedia?.(PHONE);
    this.collapsed = Boolean(this.narrow?.matches) || readCollapsed(storage, window?.innerWidth ?? 1440);
    this.topbar = new AppTopbar({document, window, rail, english: () => this.language === 'en', sidebar: {fill: node => this.fill(node), badge: (page, mark) => this.badge(page, mark)}});
    this.badges = new Map();
  }
  say(ko, en) { return this.language === 'en' ? en : ko; }
  icon(name, size = 18) { return iconNode(this.document, name, {size, className: 'adt-nav__icon'}); }
  mount() {
    if (this.root) return this;
    const d = this.document, h = (...rest) => buildElement(d, ...rest);
    const logo = (kind, file) => h('img', {class: `adt-nav__logo adt-nav__logo--${kind}`, src: `/static/branding/${file}`, alt: 'AerODT'});
    this.brand = h('button', {type: 'button', class: 'adt-nav__brand', onclick: () => this.leave(this.onHome)}, logo('light', 'aerodt-1520.webp'), logo('dark', 'aerodt-on-dark-1520.webp'));
    this.foldButton = h('button', {type: 'button', class: 'adt-nav__fold', 'aria-keyshortcuts': 'Control+\\', onclick: () => this.toggle()}, this.icon('sidebar'));
    this.switchButton = h('button', {type: 'button', class: 'adt-nav__switch', 'aria-haspopup': 'menu', onclick: () => this.openSwitch()});
    this.searchLabel = h('span', {class: 'adt-nav__label'});
    this.searchButton = h('button', {type: 'button', class: 'adt-nav__search', 'aria-keyshortcuts': 'Control+K', onclick: () => { this.closeDrawer(); this.search(); }},
      this.icon('search'), this.searchLabel, h('kbd', {text: 'Ctrl K'}));
    this.list = h('div', {class: 'adt-nav__list'});
    this.face = h('span', {class: 'adt-nav__face', 'data-language': 'keep', 'aria-hidden': 'true'}); this.name = h('span', {class: 'adt-nav__label', 'data-language': 'keep'});
    this.footButton = h('button', {type: 'button', class: 'adt-nav__foot', 'aria-haspopup': 'menu', onclick: () => this.accountMenu(this.footButton, {credits: () => this.credits.open(true, this.footButton)})},
      this.face, this.name, this.icon('gear'));
    this.root = h('nav', {id: 'app-sidebar', class: 'adt-nav'}, h('div', {class: 'adt-nav__in'}, h('div', {class: 'adt-nav__top'}, this.brand, this.foldButton), this.switchButton, this.searchButton, this.list, this.footButton));
    this.root.hidden = true;
    this.menuButton = h('button', {type: 'button', class: 'adt-nav-open', onclick: () => this.toggle(false, false)}, this.icon('sidebar', 20)); this.menuButton.hidden = true;
    d.body.append(this.root, this.menuButton);
    this.credits = new CreditsPanel({document: d, window: this.window, say: (ko, en) => this.say(ko, en)});
    void Promise.resolve(this.account()).then(who => { this.who = who; this.paintFoot(); }).catch(() => {});
    this.listen(); this.paintWords(); this.paintFold();
    return this;
  }
  listen() {
    const d = this.document, on = (target, name, run, capture) => { target?.addEventListener?.(name, run, capture); (this.undo ??= []).push(() => target?.removeEventListener?.(name, run, capture)); };
    on(d, LANGUAGE_EVENT, event => this.setLanguage(event.detail?.language));
    on(this.root, 'keydown', event => this.walk(event));
    on(d, 'keydown', event => { if (isFoldKey(event) && !event.repeat && this.shown && !this.covered()) { event.preventDefault?.(); this.toggle(); } }, true);
    // Open over the page on a narrow screen, it closes on Escape and on a press beside it.
    on(d, 'keydown', event => {
      if (event.key !== 'Escape' || !this.over || d.querySelector?.('.adt-menu:popover-open') || !this.credits.root.hidden) return;
      event.preventDefault(); event.stopPropagation(); this.toggle(true, false); (this.phone?.matches ? this.menuButton : this.foldButton).focus?.({preventScroll: true});
    }, true);
    on(d, 'pointerdown', event => { if (this.over && !this.root.contains(event.target) && !event.target?.closest?.('.adt-menu,.app-credits')) this.toggle(true, false); }, true);
    on(this.narrow, 'change', () => this.toggle(this.narrow.matches || readCollapsed(this.storage, this.window.innerWidth), false));
    if (d.defaultView && d.body?.isConnected) this.undo.push(installStageOnly(d, {available: () => this.shown && !this.covered()}));
    // While pages of the map still press the old rail's buttons, the map's bar follows the rail's marks.
    if (this.rail && this.window?.MutationObserver) {
      this.observer = new this.window.MutationObserver(() => this.schedule());
      this.observer.observe(this.rail, {subtree: true, childList: true, attributes: true, attributeFilter: ['aria-expanded', 'aria-pressed', 'aria-label', 'data-work-active', 'data-state', 'disabled', 'hidden', 'title']});
      this.undo.push(() => this.observer.disconnect());
    }
  }
  get shown() { return Boolean(this.root && !this.root.hidden); }
  // Unfolded over the page (a narrow window, a phone), not beside it.
  get over() { return this.shown && !this.collapsed && Boolean(this.narrow?.matches || this.phone?.matches); }
  get onMap() { return Boolean(this.shown && this.context?.surface === 'map'); }
  closeDrawer() { if (this.over) this.toggle(true, false); }
  leave(run) { this.closeDrawer(); void leavePage(() => { this.onLeave(); run(); }); }

  // Where the operator is. surface: 'studio' or 'map'. as: the item whose row stands for a screen that has none.
  show({surface, solution, item = null, panel = null, as = null}) {
    if (!this.root) this.mount();
    const place = solutionOf(solution, item);
    if (!place) { this.hide(); return false; }
    this.closeDrawer();
    this.context = {surface, solution, item, panel, as, place};
    const body = this.document.body;
    body.dataset.appSidebar = this.collapsed ? 'collapsed' : 'expanded'; body.dataset.appSurface = surface;
    this.root.hidden = this.menuButton.hidden = false;
    this.render(); this.paintSurface();
    return true;
  }
  hide() {
    if (!this.root) return;
    this.credits.open(false, null, false);
    this.root.hidden = this.menuButton.hidden = true; this.context = null; this.document.title = 'AerODT';
    delete this.document.body.dataset.appSidebar; delete this.document.body.dataset.appSurface;
    this.paintSurface();
  }
  // On the map its bar stands and its credits are in the list; anywhere else both go back where they were.
  paintSurface() {
    if (this.onMap) {
      const {solution, item, panel} = this.context;
      this.topbar.show({solution, item, name: workspaceLabel(this.language, solution, item, panel), back: pageBack(this.language, solution, item)});
    } else this.topbar.hide();
    if (this.context?.surface === 'map') this.credits.lendMap(); else this.credits.returnMap();
  }
  // The map's credits may have grown since the page came up.
  schedule() {
    if (this.frame !== null || !this.window?.requestAnimationFrame) return;
    this.frame = this.window.requestAnimationFrame(() => { this.frame = null; if (this.topbar.shown) this.topbar.sync(); });
  }

  // Folding moves the sidebar over the page and changes the page's place once, at its end: a map or a 3D scene is laid out
  // a single time and never stretched on the way. The bar's content goes along.
  toggle(force, persist = true) {
    const next = typeof force === 'boolean' ? force : !this.collapsed;
    if (persist && !this.narrow?.matches) try { this.storage?.setItem(SIDEBAR_KEY, next ? 'collapsed' : 'expanded'); } catch { /* It holds for this visit. */ }
    if (next === this.collapsed) return this.paintFold();
    this.collapsed = next; this.paintFold();
    if (!this.shown) return;
    const body = this.document.body, settle = () => {
      body.dataset.appSidebar = this.collapsed ? 'collapsed' : 'expanded';
      this.window?.dispatchEvent?.(new this.window.Event('resize'));
    };
    if (this.narrow?.matches || this.phone?.matches) { settle(); return; }
    this.window?.clearTimeout?.(this.settling);
    const calm = this.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches, bar = this.document.querySelector?.('#studio-shell:not([hidden]) .studio-shell__bar') ?? (this.topbar.shown ? this.topbar.root : null);
    const slide = (from, to, fill) => { this.moving?.cancel?.(); this.moving = bar?.animate?.([{paddingLeft: from + 'px'}, {paddingLeft: to + 'px'}], {duration: FOLD_MS, easing: 'cubic-bezier(.2,.7,.2,1)', fill}); };
    const wide = 248 - 60, own = bar && this.window?.getComputedStyle ? parseFloat(this.window.getComputedStyle(bar).paddingLeft) || 0 : 0;
    if (next || calm || !this.window?.setTimeout) { settle(); if (next && !calm) slide(own + wide, own, 'none'); return; }
    slide(own, own + wide, 'forwards');
    this.settling = this.window.setTimeout(() => { settle(); this.moving?.cancel?.(); }, FOLD_MS);
  }
  paintFold() {
    if (!this.root) return;
    this.root.dataset.collapsed = String(this.collapsed);
    const label = this.collapsed ? this.say('사이드바 펼치기', 'Expand sidebar') : this.say('사이드바 접기', 'Collapse sidebar');
    this.foldButton.title = `${label} (${FOLD_SHORTCUT})`; this.foldButton.setAttribute('aria-label', label);
    this.foldButton.setAttribute('aria-expanded', String(!this.collapsed)); this.menuButton.setAttribute('aria-expanded', String(!this.collapsed));
    this.paintTips();
  }
  // Folded, a name is a tip; unfolded it stands there and needs none.
  paintTips() {
    for (const {button, label} of this.rows.values()) if (this.collapsed) button.title = label; else button.removeAttribute('title');
    this.searchButton.title = this.collapsed ? this.say('검색', 'Search') + ' (Ctrl K)' : ''; this.switchButton.title = this.collapsed ? this.switchButton.getAttribute('aria-label') ?? '' : '';
    this.footButton.title = this.collapsed ? this.footButton.getAttribute('aria-label') ?? '' : '';
  }
  setLanguage(language) {
    language = language === 'en' ? 'en' : 'ko'; if (language === this.language) return;
    this.language = language; this.signature = null; this.place = null;
    this.paintWords(); this.credits.words(); if (this.shown) { this.render(); this.paintSurface(); }
    this.paintFold();
  }
  paintWords() {
    if (!this.root) return;
    this.root.lang = this.language; this.root.setAttribute('aria-label', this.say('화면 이동', 'Pages'));
    this.brand.title = this.say('홈', 'Home'); this.brand.setAttribute('aria-label', this.brand.title);
    this.searchLabel.textContent = this.say('검색', 'Search'); this.searchButton.setAttribute('aria-label', this.searchLabel.textContent);
    const menu = this.say('사이드바 열기', 'Open sidebar'); this.menuButton.title = menu; this.menuButton.setAttribute('aria-label', menu);
    this.paintFoot();
  }
  // Who is signed in; a program on its own computer has no account, and the row is the settings alone.
  paintFoot() {
    const settings = this.say('설정', 'Settings'), name = this.who?.name;
    this.face.hidden = !name; this.face.textContent = this.who?.initial ?? '';
    this.name.textContent = name ?? settings; this.footButton.dataset.account = String(Boolean(name));
    this.footButton.setAttribute('aria-label', name ? `${name}, ${settings}` : settings);
  }
  render() {
    const {place} = this.context;
    if (this.place !== place) {
      this.place = place;
      const {label, art} = SWITCH.find(entry => entry.id === place);
      this.switchButton.replaceChildren(buildElement(this.document, 'img', {src: picture(art), alt: ''}), buildElement(this.document, 'span', {class: 'adt-nav__label', text: label}), this.icon('switch', 16));
      this.switchButton.setAttribute('aria-label', `${label}, ${this.say('솔루션 바꾸기', 'Switch solution')}`);
    }
    if (this.filled) { this.root.dataset.filled = ''; if (this.list.firstChild !== this.filled) { this.list.replaceChildren(this.filled); this.signature = null; } return; }
    delete this.root.dataset.filled;
    const sections = sidebarSections(this.catalog(), place, this.language, {...this.context, lab: researchKnown(this.storage)}), signature = JSON.stringify([place, this.language, sections.map(({title, rows}) => [title, rows.map(({key, label, icon}) => [key, label, icon])])]);
    // Rows are made again only when the list changes, so a row stays the same element while it is pointed at or pressed.
    if (signature !== this.signature) { this.signature = signature; this.build(sections); }
    const here = sidebarPlace(sections.flatMap(section => section.rows), this.context);
    for (const [key, {button}] of this.rows) if (key === here) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    this.paintBadges(); this.paintTips();
  }
  build(sections) {
    const d = this.document; this.rows = new Map();
    this.list.replaceChildren(...sections.map(({id, title, rows}) => buildElement(d, 'section', {class: 'adt-nav__group', 'data-section': id}, buildElement(d, 'h2', {class: 'adt-nav__title'}, buildElement(d, 'span', {text: title})),
      buildElement(d, 'ul', {}, ...rows.map(row => {
        const button = buildElement(d, 'button', {type: 'button', class: 'adt-nav__row', 'data-key': row.key, 'data-kind': row.kind ?? null, 'aria-label': row.label, onclick: () => {
          // The row of the section that is open leads to its first page, unless that is the page in sight.
          if (button.getAttribute('aria-current') === 'page' && this.window?.location?.hash?.split('?')[0] === row.address) return this.closeDrawer();
          this.closeDrawer(); this.onLeave(); void go(row.address);
        }}, this.icon(row.icon), buildElement(d, 'span', {class: 'adt-nav__label', text: row.label}), row.kind === 'live' ? buildElement(d, 'i', {class: 'adt-nav__live'}) : null);
        this.rows.set(row.key, {button, label: row.label});
        return buildElement(d, 'li', {}, button);
      })))));
  }
  // The middle in the hand of a page (Cinema's models); null gives it back to the rows.
  // A short word beside a row: the state of what goes on behind another page. page: the row's address, or its last part
  // ('multi'). mark: {text, tone: ok | caution | danger | info} or null.
  badge(page, mark) {
    if (mark?.text) this.badges.set(page, mark); else this.badges.delete(page);
    this.paintBadges();
  }
  paintBadges() {
    for (const [key, {button, label}] of this.rows) {
      const mark = this.badges.get(key) ?? this.badges.get(key.split('/').at(-1)), old = button.querySelector?.('.adt-nav__badge');
      if (!mark) { old?.remove(); button.setAttribute('aria-label', label); continue; }
      const node = old ?? buildElement(this.document, 'span', {class: 'adt-nav__badge'});
      if (!old) button.append(node);
      if (node.textContent !== mark.text) node.textContent = mark.text;
      node.dataset.tone = mark.tone ?? 'info'; button.setAttribute('aria-label', label + ', ' + mark.text);
    }
  }
  fill(node) { this.filled = node ?? null; this.signature = null; if (!node) this.list.replaceChildren(); if (this.context) this.render(); }
  openSwitch() {
    const d = this.document, now = this.context?.place;
    const row = (label, art, checked, press) => ({node: buildElement(d, 'button', {type: 'button', class: 'adt-menu__row adt-nav__choice', role: 'menuitemradio', 'aria-checked': String(checked), onclick: () => { menu?.close(false); press(); }},
      buildElement(d, 'img', {src: picture(art), alt: ''}), buildElement(d, 'span', {text: label}), checked ? iconNode(d, 'check', {size: 16, className: 'adt-icon adt-menu__check'}) : null)});
    const menu = openMenu(this.switchButton, [...SWITCH.map(({id, label, art, address}) => row(label, art, id === now, () => { if (id !== now) this.leave(() => go(address)); else this.closeDrawer(); })),
      'rule', {icon: 'home', label: this.say('홈', 'Home'), press: () => this.leave(this.onHome)}], {label: this.say('솔루션 바꾸기', 'Switch solution')});
  }
  // ArrowDown and ArrowUp move between everything that can be pressed here, Home and End to its ends.
  walk(event) {
    const step = {ArrowDown: 1, ArrowUp: -1}[event.key], end = {Home: 0, End: -1}[event.key];
    if ((step === undefined && end === undefined) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || this.filled?.contains?.(event.target)) return;
    const all = [this.brand, this.foldButton, this.switchButton, this.searchButton, ...[...this.rows.values()].map(row => row.button), this.footButton].filter(node => !node.hidden && (node.getClientRects?.().length ?? 1) > 0);
    const at = all.indexOf(this.document.activeElement); if (at < 0) return;
    event.preventDefault?.(); all.at(end ?? Math.max(0, Math.min(all.length - 1, at + step)))?.focus?.();
  }
  // A dialog over everything (home, a loading screen) covers the sidebar: its keys are not ours then.
  covered() { try { return [...(this.document.querySelectorAll?.('dialog[open]') ?? [])].some(dialog => dialog.matches?.(':modal')); } catch { return false; } }
  openCredits(on) { this.credits.open(on, this.footButton); }
  destroy() {
    if (this.frame !== null) this.window?.cancelAnimationFrame?.(this.frame);
    this.window?.clearTimeout?.(this.settling); this.frame = null;
    for (const undo of this.undo ?? []) undo();
    this.undo = []; if (this.root) this.hide();
    this.topbar.destroy(); this.credits?.destroy(); this.root?.remove(); this.menuButton?.remove(); this.root = null;
  }
}

// The menu of the foot, who is signed in and the search are loaded when they are asked for (account_menu.js, command_palette.js).
async function defaultMenu(anchor, options) { (await import('./account_menu.js')).openAccountMenu(anchor, options); }
async function defaultAccount() { return (await import('./account_menu.js')).accountName(); }
async function defaultSearch() { (await import('./command_palette.js')).openSearch(); }
