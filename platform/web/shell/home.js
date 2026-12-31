// Home: the three solutions, side by side, one press each (2026-12-30, docs/adr/20261230_gui_v3.md). Until then home was a
// ring of cards with arrows, dots and a button, then three cards of AAM, then a list of tasks: four presses before a
// first page. Now a card opens the first page of its solution, and the sidebar of that page leads everywhere else.
//
// The dialog's own content is built here; index.html holds only the empty dialog and the arrival screen a change of
// solution paints before anything has loaded (home_transitions.js). What a card opens is the program's (app.js `open`):
// it is handed the card grown over the whole screen, holds it while the page is made ready, and home goes with it.
import {buildElement} from '../dom_builder.js';
import {ask, button} from '../design_system/parts.js';
import {iconNode} from './icons.js';
import {LANGUAGE_EVENT, homeWords, readHomeLanguage} from './home_language.js';
import {homeDomainOf} from './home_domain.js';
import {accountName, openAccountMenu} from './account_menu.js';
import {arrivalStage, morph, rememberArrival} from './home_transitions.js';
import {assetRotorView, playRotorView} from './branding/rotor_views.js';
import {dialogEscape} from './dialog_escape.js';

const picture = name => new URL(`./branding/domains/${name}.webp`, import.meta.url).href;
// `scene`: the look of its loading screen (loading.css). `parts`: the fields of the catalogue a solution is made of (home_domain.js). One of them open, and it can be entered.
export const SOLUTIONS = Object.freeze([
  Object.freeze({id: 'aam', scene: 'uam', label: 'AAM', tone: '#0b84cc', art: picture('uam'), alive: 'kp2a', parts: Object.freeze(['flight_design', 'drone', 'uam']),
    line: Object.freeze({ko: '설계, 비행 시뮬레이션, 운용', en: 'Design, flight simulation, operations'})}),
  Object.freeze({id: 'satellite', scene: 'satellite', label: 'Satellite', tone: '#6a62d8', art: picture('satellite'), parts: Object.freeze(['satellite']),
    line: Object.freeze({ko: '위성 궤도 모니터링 및 시뮬레이션', en: 'Satellite orbit monitoring and simulation'})}),
  Object.freeze({id: 'cinema', scene: 'cinema', label: 'Cinema', tone: '#d88031', art: picture('cinema'), parts: Object.freeze(['cinema']),
    line: Object.freeze({ko: '3D 모델 촬영 및 비행 영상 제작', en: '3D model capture and flight video production'})}),
]);
// The solution a field of the catalogue belongs to: 'uam', 'drone', 'flight_design' and 'flight_lab' are all AAM.
export const solutionOf = part => part === 'satellite' || part === 'cinema' ? part : part ? 'aam' : null;

const OPENS = new Set(['ready', 'needs_link']);
export function solutionState(catalog, id) {
  const parts = SOLUTIONS.find(item => item.id === id)?.parts ?? [];
  return (catalog?.solutions ?? []).some(solution => parts.includes(homeDomainOf(solution)) && solution.entry !== 'planned' && OPENS.has(solution.state)) ? 'ready' : 'planned';
}

const STYLE = new URL('./home.css', import.meta.url).href;
// Asked for before home is built, so that no card is seen bare.
export function loadHomeStyle(document) {
  const present = document.head.querySelector('link[data-home-style]');
  if (present) return present.ready ?? Promise.resolve();
  const link = buildElement(document, 'link', {rel: 'stylesheet', href: STYLE, 'data-home-style': ''});
  link.ready = new Promise(resolve => { link.onload = link.onerror = () => resolve(); });
  document.head.append(link);
  return link.ready;
}
const sessionStore = window => { try { return window?.sessionStorage ?? null; } catch { return null; } };

export class Home {
  constructor({root, document = root.ownerDocument, window = document.defaultView, loadCatalog, onRetry = () => {}, open = async () => {},
    running = () => null, resume = () => {}, leaving = () => null, reopen = () => null, leave = () => {}, storage, transition = morph, now = () => Date.now()}) {
    Object.assign(this, {root, document, window, loadCatalog, onRetry, open, running, resume, leaving, reopen, leave, storage, transition, now});
    this.catalog = null; this.language = readHomeLanguage(storage); this.busy = false; this.disposed = false; this.failure = null;
    this.ready = loadHomeStyle(document);
    this.build();
    this.speak = () => { this.language = readHomeLanguage(storage); this.paint(); };
    // Escape goes back to the work behind, where there is any; home itself has nothing to be closed to.
    this.cancel = event => { event.preventDefault(); if (!this.busy && this.running()) this.back(); };
    this.key = event => this.press(event);
    document.addEventListener(LANGUAGE_EVENT, this.speak);
    root.addEventListener('cancel', this.cancel); root.addEventListener('keydown', this.key);
    this.paint();
  }
  get words() { return homeWords[this.language] ?? homeWords.ko; }
  get isOpen() { return this.root.open; }
  say(ko, en) { return this.language === 'en' ? en : ko; }
  el(tag, props, ...children) { return buildElement(this.document, tag, props, ...children); }

  build() {
    const {document} = this, logo = (theme, file) => this.el('img', {class: 'home__logo home__logo--' + theme, src: `/static/branding/${file}.webp`, alt: '', width: '132', height: '44'});
    this.menu = this.el('button', {type: 'button', class: 'home__me adt-btn adt-btn--quiet', 'data-home-menu': '', 'aria-haspopup': 'menu', onclick: () => openAccountMenu(this.menu, {document, align: 'end'})},
      this.initial = this.el('span', {class: 'adt-initial', 'data-language': 'keep', hidden: true}), this.name = this.el('span', {class: 'home__name', 'data-language': 'keep', hidden: true}), iconNode(document, 'gear', {size: 20, className: 'adt-icon'}));
    this.title = this.el('h1', {id: 'home-title', class: 'home__title'});
    this.cards = new Map();
    const list = this.el('div', {class: 'home__cards', role: 'group', 'aria-labelledby': 'home-title'});
    for (const item of SOLUTIONS) {
      const image = this.el('img', {src: item.art, alt: '', draggable: 'false', decoding: 'async'}), moving = this.el('img', {class: 'home-card__alive', alt: '', draggable: 'false', hidden: true});
      const art = this.el('span', {class: 'home-card__art'}, image, moving), line = this.el('span', {class: 'home-card__line'}), state = this.el('span', {class: 'home-card__state', hidden: true});
      const node = this.el('button', {type: 'button', class: 'home-card', 'data-solution': item.id, onclick: () => void this.choose(item.id)},
        art, this.el('span', {class: 'home-card__words'}, this.el('span', {class: 'home-card__name', text: item.label}), line), state);
      node.style.setProperty('--tone', item.tone);
      // Its rotors turn while it is pointed at: the moving picture is asked for on the first time only.
      if (item.alive) this.enliven(node, moving, assetRotorView(item.alive));
      this.cards.set(item.id, {item, node, line, state});
      list.append(node);
    }
    this.status = this.el('p', {class: 'home__status', role: 'status', 'data-home-status': ''});
    this.retry = button(document, {label: ' ', kind: 'main', press: () => void this.again()}); this.retry.hidden = true;
    this.root.className = 'home'; this.root.setAttribute('aria-labelledby', 'home-title');
    this.root.replaceChildren(this.el('header', {class: 'home__top'}, logo('light', 'aerodt-1520'), logo('dark', 'aerodt-on-dark-1520'), this.menu),
      this.el('main', {class: 'home__main'}, this.title, list, this.el('div', {class: 'home__note'}, this.status, this.retry)));
    void accountName({window: this.window}).then(account => {
      if (!account || this.disposed) return;
      this.initial.textContent = account.initial; this.name.textContent = account.name; this.initial.hidden = this.name.hidden = false;
    });
  }
  enliven(node, moving, url) {
    let stop = null;
    const start = () => { stop ??= playRotorView(this.document, url, image => { moving.hidden = !image; if (image) moving.src = image.src ?? url; node.dataset.alive = String(Boolean(image)); }); };
    const rest = () => { stop?.(); stop = null; moving.hidden = true; node.dataset.alive = 'false'; };
    node.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') start(); });
    node.addEventListener('focus', () => { if (node.matches(':focus-visible')) start(); });
    node.addEventListener('pointerleave', () => { if (this.document.activeElement !== node) rest(); });
    node.addEventListener('blur', rest);
  }

  paint() {
    const {root, words} = this, running = this.running(), label = this.say('메뉴', 'Menu');
    root.lang = this.language;
    this.title.textContent = this.say('솔루션', 'Solutions');
    this.menu.setAttribute('aria-label', label); this.menu.title = label;
    for (const {item, node, line, state} of this.cards.values()) {
      const open = solutionState(this.catalog, item.id) === 'ready', here = running?.id === item.id;
      line.textContent = item.line[this.language] ?? item.line.ko;
      node.dataset.running = String(here);
      const text = here ? this.say([running.text, '이어서 하기'].filter(Boolean).join(' '), ['Continue', running.text].filter(Boolean).join(' ')) : open || !this.catalog ? '' : words.planned;
      state.textContent = text; state.hidden = !text;
      if (open && !this.busy) node.removeAttribute('aria-disabled'); else node.setAttribute('aria-disabled', 'true');
      node.setAttribute('aria-label', [item.label, line.textContent, text].filter(Boolean).join(', '));
    }
    this.status.textContent = this.failure ? this.reason(words[this.failure.key]) : '';
    this.retry.hidden = this.failure?.key !== 'catalogError';
    this.retry.querySelector('.adt-btn__label').textContent = words.retry;
  }
  // The keys of the cards: arrows move, Home and End to the ends, Enter opens (the button's own).
  press(event) {
    // Keys pressed on home never reach the page behind it; Ctrl K does: search is home's as well.
    if (!((event.ctrlKey || event.metaKey) && ['k', 'K', ',', 'ㅏ'].includes(event.key))) event.stopPropagation();
    if (event.key === 'Escape') return dialogEscape(event);
    const step = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
    if (!step && event.key !== 'Home' && event.key !== 'End' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const nodes = [...this.cards.values()].map(card => card.node), at = nodes.indexOf(this.document.activeElement);
    if (at < 0 && this.document.activeElement?.closest?.('.home__top')) return;
    event.preventDefault();
    nodes[event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : at < 0 ? 0 : (at + step + nodes.length) % nodes.length].focus();
  }

  reason(words) { return typeof words === 'function' ? words(this.failure.detail) : words ?? this.failure.detail; }
  async load(retry = false) {
    try {
      const catalog = await this.loadCatalog(retry);
      if (this.disposed) return null;
      this.catalog = catalog; this.failure = null;
    } catch (error) {
      if (this.disposed) return null;
      this.catalog = null; this.failure = {key: 'catalogError', detail: error.message};
    }
    this.paint();
    return this.catalog;
  }
  async again() {
    if (this.retry.disabled) return;
    this.retry.disabled = true;
    const catalog = await this.load(true);
    this.retry.disabled = false;
    if (catalog && !this.disposed) this.onRetry();
  }
  // A solution of the catalogue by the field it runs in and its id, as its address names it.
  find(domain, id) { return (this.catalog?.solutions ?? []).find(solution => solution.domain === domain && solution.id === id) ?? null; }

  show() {
    if (this.disposed) return;
    this.busy = false; this.paint();
    delete this.root.dataset.leaving;
    if (!this.root.open) this.root.showModal();
    // No ring on a card before a key was pressed: the window has the focus, the arrows find the first card.
    this.root.tabIndex = -1; this.root.focus({preventScroll: true});
  }
  close() { if (this.root.open) this.root.close(); this.stage?.remove(); this.stage = null; this.busy = false; delete this.root.dataset.leaving; }
  back() { this.transition(this.document, 'arriving', () => { this.close(); this.resume(); }); }
  fail(detail, key = 'openError') {
    this.stage?.remove(); this.stage = null; this.busy = false; delete this.root.dataset.leaving;
    const failure = this.failure = detail ? {key, detail} : null; this.show();
    if (failure) void this.askServer(failure);
  }
  // A server that is being updated and a sign-in that is gone have a window of their own (shell/server_notice.js): the
  // reason of the page that failed is not said beside it.
  async askServer(failure) {
    const said = await this.window?.aerodtServer?.check();
    if (!said || this.failure !== failure || this.disposed) return;
    this.failure = said === 'lost' ? {...failure, detail: this.words.serverError} : null; this.paint();
  }

  async choose(id) {
    const card = this.cards.get(id);
    if (!card || this.busy || this.disposed || solutionState(this.catalog, id) !== 'ready') return false;
    if (this.running()?.id === id) { this.back(); return true; }
    const question = this.leaving(id);
    if (question && !await ask(this.document, question)) return false;
    if (this.disposed || this.busy) return false;
    this.busy = true; this.failure = null; this.paint();
    const {item, node} = card, since = this.now(), cover = {domain: item.scene, label: item.label, art: item.art, tone: item.tone};
    const stage = this.stage = arrivalStage(this.document, cover);
    // The card opens over the whole screen: its picture and name are the same ones on the arrival (home_transitions.css).
    node.dataset.chosen = '';
    const grown = this.transition(this.document, 'departing', () => { this.root.dataset.leaving = ''; this.root.append(stage); delete node.dataset.chosen; }).finished;
    // Work of another solution is open: the program is loaded anew at this one's address, under the same cover.
    const address = this.reopen(id);
    if (address) {
      rememberArrival(sessionStore(this.window), cover, since);
      await grown;
      this.leave(address); return true;
    }
    try {
      await this.open(id, {stage, since, expanded: grown});
      await grown;
      if (this.stage !== stage || this.disposed) return false;
      // The page stands behind: the cover fades from it.
      await this.transition(this.document, 'arriving', () => this.close()).finished;
      return true;
    } catch (error) {
      if (this.stage === stage && !this.disposed) this.fail(error?.message ?? String(error));
      return false;
    }
  }
  destroy() {
    this.disposed = true;
    this.document.removeEventListener(LANGUAGE_EVENT, this.speak);
    this.root.removeEventListener('cancel', this.cancel); this.root.removeEventListener('keydown', this.key);
    this.close();
  }
}
