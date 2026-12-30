// 설정, the one settings window of the program (docs/adr/20261230_gui_v3.md). Five tabs: 화면, 그래픽, 소리, 조종, 정보.
//
// What every page has (the theme, the language, the size of names, the motion, the picture's quality, the buildings, the
// sound, the version) stands here once and is the same wherever the window is opened, home included. A page adds only
// what is its own (offerViewSettings): the rows of 조종 on a page that is flown, the sources of the map on the map. A
// tab with nothing to set on the page in sight is not shown. What the air is doing is no setting: it is chosen behind
// the weather card (scene_look_settings.js).
//
// The system decides the rest and nobody is asked: the sky is always drawn as it is (표현), distant edges are always
// smoothed (원거리 윤곽 보정).
import {buildElement} from './dom_builder.js';
import {button, dialogWindow, line, segmented, slider, toggle} from './design_system/parts.js';
import {MOTION_CHOICES, installMotion} from './design_system/motion.js';
import {chooseTheme, themeChoice} from './design_system/theme.js';
import {LANGUAGE_EVENT, readHomeLanguage, setLanguage} from './shell/home_language.js';
import {attachStyle} from './shell/attach_style.js';
import {fullScreenOf} from './shell/full_screen.js';
import {iconNode} from './shell/icons.js';
import {SoundPanel} from './shell/sound/sound_panel.js';
import {soundSettingsOf} from './shell/sound/sound_settings.js';
import {updateList, updatesOf} from './shell/update_list.js';
import {SCALE_RANGE} from './label_size.js';
import {BUILDING_OPACITY, viewSettingsOf} from './view_settings.js';
import {sliderSetting} from './slider_setting.js';

const STYLE = new URL('./shell/windows.css', import.meta.url).href;
// [id, icon, Korean, English], in the order they stand in.
export const SETTINGS_TABS = Object.freeze([
  Object.freeze(['screen', 'monitor', '화면', 'Display']),
  Object.freeze(['graphics', 'image', '그래픽', 'Graphics']),
  Object.freeze(['sound', 'sound', '소리', 'Sound']),
  Object.freeze(['control', 'yoke', '조종', 'Controls']),
  Object.freeze(['about', 'info', '정보', 'About']),
]);
// The names pages asked for before there were tabs.
const FORMER = {environment: 'graphics', details: 'screen'};
const QUALITIES = [['auto', '자동', 'Auto'], ['high', '고화질', 'High'], ['medium', '균형', 'Balanced'], ['low', '경량', 'Light']];
const MOTIONS = {full: ['재생', 'On'], reduced: ['줄임', 'Reduced'], system: ['기기 설정', 'Device']};
const list = value => (Array.isArray(value) ? value : [value]).filter(Boolean);
const languageOf = () => readHomeLanguage() === 'en' ? 'en' : 'ko';

export class ViewSettingsWindow {
  constructor(document = globalThis.document) {
    this.document = document; this.pages = []; this.window = null; this.tab = 'screen'; this.told = null;
    this.view = viewSettingsOf(document);
    document?.addEventListener?.(LANGUAGE_EVENT, () => { if (this.window) this.build(true); });
  }
  get dialog() { return this.window?.root ?? null; }
  get isOpen() { return Boolean(this.dialog?.open); }
  // The page in sight: the last one that said it is.
  get page() { return this.pages.at(-1) ?? null; }
  say(ko, en) { return languageOf() === 'en' ? en : ko; }
  el(tag, props, ...children) { return buildElement(this.document, tag, props, ...children); }

  // `graphics` and `details`: what a page has besides the common rows, folded under 고급. `control`: rows for the tab 조종.
  // `sound`: which levels it has to turn (all of them, unless it says). `opened` and `closed` are told when its settings
  // are. Returns the page's hold on the window: a page only put aside lets the one behind have it (rest) and takes it
  // back (raise). `groups.environment` is where the rows of the weather wait while no weather window shows them.
  offer({environment = [], graphics = [], details = [], control = [], sound, opened, closed} = {}) {
    const {document} = this, own = node => node.dataset?.settingsOwn === undefined && node.getAttribute?.('data-scene-part') !== 'graphics';
    const page = {opened, closed, more: [...list(graphics), ...list(details)].filter(own), control: list(control), levels: sound,
      groups: {environment: this.el('div', {hidden: true}, ...list(environment))}};
    page.sound = new SoundPanel({document, settings: soundSettingsOf(document), language: languageOf(), ...(sound ? {items: sound} : {})});
    const raise = () => {
      if (page === this.page) return;
      this.close();
      const at = this.pages.indexOf(page);
      if (at >= 0) this.pages.splice(at, 1);
      this.pages.push(page);
      if (this.window) this.build(true);
    };
    const rest = () => {
      const at = this.pages.indexOf(page);
      if (at < 0) return;
      // What stood open belonged to the page that goes.
      if (page === this.page) this.close();
      this.pages.splice(at, 1);
      if (this.window) this.build(true);
    };
    raise();
    return {groups: page.groups, sound: page.sound, raise, rest,
      // The rows of 조종 change with what is flown.
      control: rows => { page.control = list(rows); if (page === this.page && this.window) this.build(true); },
      release() { rest(); page.sound.destroy(); }};
  }

  // Built when it is first opened, and anew when the language or the page changes: every row reads what stands.
  build(again = false) {
    const {document} = this, title = this.say('설정', 'Settings');
    if (!this.window) {
      void attachStyle(document, STYLE);
      this.window = dialogWindow(document, {title, id: 'view-settings', width: '720px', className: 'set-window', onClose: () => { const told = this.told; this.told = null; told?.closed?.(); }});
    } else if (!again) return;
    this.stop?.(); this.stop = null;
    this.window.title(title);
    this.tabs = this.el('nav', {class: 'set-tabs', role: 'tablist', 'aria-label': title, 'aria-orientation': 'vertical'});
    this.pane = this.el('div', {class: 'set-pane', role: 'tabpanel', tabindex: '-1'});
    this.window.body.replaceChildren(this.tabs, this.pane);
    this.tabs.addEventListener('keydown', event => {
      const step = {ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1}[event.key]; if (!step) return;
      const all = [...this.tabs.children], at = all.indexOf(document.activeElement); if (at < 0) return;
      event.preventDefault(); const next = all[(at + step + all.length) % all.length]; this.show(next.dataset.tab); next.focus();
    });
    for (const [id, icon, ko, en] of SETTINGS_TABS) {
      if (id === 'control' && !this.page?.control.length) continue;
      this.tabs.append(this.el('button', {type: 'button', role: 'tab', class: 'set-tab', 'data-tab': id, onclick: () => this.show(id)}, iconNode(document, icon, {size: 18, className: 'adt-icon'}), this.el('span', {text: this.say(ko, en)})));
    }
    this.show(this.tab);
  }
  show(asked) {
    const wanted = FORMER[asked] ?? asked, tabs = [...this.tabs.children], id = tabs.some(node => node.dataset.tab === wanted) ? wanted : 'screen';
    this.tab = id;
    for (const node of tabs) { const on = node.dataset.tab === id; node.setAttribute('aria-selected', String(on)); node.tabIndex = on ? 0 : -1; }
    this.stop?.(); this.stop = null;
    this.pane.setAttribute('aria-label', tabs.find(node => node.dataset.tab === id)?.textContent ?? '');
    this.pane.dataset.tab = id;
    this.pane.replaceChildren(this.el('div', {class: 'set-rows'}, ...this[id]().filter(Boolean)));
    this.pane.scrollTop = 0;
  }
  // The rows of a tab follow what is chosen elsewhere while they are in sight.
  follow(...stops) { const before = this.stop; this.stop = () => { before?.(); for (const stop of stops) stop?.(); }; }

  choice(label, items, value, onChange) {
    const part = segmented(this.document, {label, items: items.map(([id, text]) => ({id, label: text})), value, onChange});
    return {part, row: line(this.document, label, part.root)};
  }
  screen() {
    const {document, view} = this, window = document.defaultView, motion = installMotion({window, document}), full = fullScreenOf(document);
    const theme = this.choice(this.say('밝기', 'Theme'), [['light', this.say('밝게', 'Light')], ['dark', this.say('어둡게', 'Dark')], ['system', this.say('기기 설정', 'Device')]],
      themeChoice(), id => { chooseTheme(id, {document}); });
    const language = this.choice(this.say('언어', 'Language'), [['ko', '한국어'], ['en', 'English']], languageOf(), id => { setLanguage(id, {document}); });
    language.part.root.setAttribute('data-language', 'keep');
    const moves = this.choice(this.say('움직임', 'Motion'), Object.keys(MOTION_CHOICES).sort((a, b) => ['full', 'reduced', 'system'].indexOf(a) - ['full', 'reduced', 'system'].indexOf(b))
      .map(id => [id, this.say(...MOTIONS[id])]), motion.value, id => motion.set(id));
    const chosen = () => view.value.names.percent;
    const names = slider(document, {label: this.say('지도 글자 크기', 'Map text size'), min: SCALE_RANGE.min, max: SCALE_RANGE.max, step: SCALE_RANGE.step, value: chosen() ?? SCALE_RANGE.default, unit: '%', id: 'label-scale',
      onInput: percent => view.set({names: {percent}})});
    const repaint = () => theme.part.set(themeChoice());
    document.addEventListener('aerodt-theme', repaint);
    this.follow(() => document.removeEventListener('aerodt-theme', repaint), view.watch((_value, changed) => { if (changed.includes('names') && chosen() !== null && names.value !== chosen()) names.set(chosen()); }));
    // An Android browser's tab gives the whole screen only when it is asked (full_screen.js).
    const whole = full?.available ? toggle(document, {label: this.say('전체 화면', 'Full screen'), value: full.active, onChange: () => { void full.toggle().then(on => whole.set(on)); return false; }}) : null;
    return [theme.row, language.row, names.root, moves.row, whole?.root];
  }
  graphics() {
    const {document, view, page} = this, look = () => view.value.look.quality ?? 'auto';
    const quality = this.choice(this.say('화질', 'Quality'), QUALITIES.map(([id, ko, en]) => [id, this.say(ko, en)]), look(), id => { view.set({look: {quality: id}}); });
    const {min, max, step} = BUILDING_OPACITY, percent = value => Math.round(value * 100);
    const city = toggle(document, {label: this.say('3D 건물', '3D buildings'), onChange: shown => { view.set({buildings: {shown}}); }});
    const strength = slider(document, {label: this.say('건물 진하기', 'Building strength'), min: percent(min), max: percent(max), step: percent(step), unit: '%', onInput: value => view.set({buildings: {opacity: value / 100}})});
    const paint = () => { const {shown, opacity} = view.value.buildings; quality.part.set(look()); city.set(shown); strength.set(percent(opacity)); strength.enable(shown); };
    paint(); this.follow(view.watch(paint));
    const more = page?.more.filter(node => !node.hidden && !(node.classList?.contains('performance-note') && !node.textContent) &&
      // A source with nothing to choose between is no setting.
      ![...node.querySelectorAll?.('select') ?? []].some(select => select.options.length < 2)) ?? [];
    return [quality.row, city.root, strength.root,
      more.length ? this.el('details', {class: 'set-fold'}, this.el('summary', {text: this.say('고급', 'Advanced')}), this.el('div', {class: 'set-rows'}, ...more)) : null];
  }
  sound() {
    const page = this.page, panel = page?.sound ?? (this.ownSound ??= new SoundPanel({document: this.document, settings: soundSettingsOf(this.document), language: languageOf()}));
    panel.setLanguage(languageOf());
    return [panel.node];
  }
  control() { return this.page?.control ?? []; }
  about() {
    const {document} = this, known = updatesOf(document), version = this.el('b', {'data-server-version': '', text: known.version ? 'v' + known.version : ''});
    const updates = this.el('div', {class: 'set-updates'});
    const paint = () => { const {version: now, updates: entries} = updatesOf(document); if (now) version.textContent = 'v' + now; updates.replaceChildren(...updateList(document, entries, languageOf())); };
    paint(); document.addEventListener('aerodt-updates', paint);
    this.follow(() => document.removeEventListener('aerodt-updates', paint));
    return [line(document, this.say('버전', 'Version'), version), this.el('h3', {class: 'set-head', text: this.say('업데이트 내역', 'Updates')}), updates];
  }

  open(tab = 'screen') {
    if (tab) this.tab = FORMER[tab] ?? tab;
    this.build(!this.isOpen);
    if (this.isOpen) this.show(this.tab);
    else {
      this.told = this.page; this.told?.opened?.();
      this.window.open();
      // The window itself takes focus: a ring on its first choice reads as a mark.
      this.window.root.tabIndex = -1; this.window.root.focus?.({preventScroll: true});
    }
    return this.window.root;
  }
  close() { this.window?.close(); }
}

// The two rows of the city under a flight, for a page that shows them outside the settings window: whether the 3D
// buildings stand and how strongly they are drawn. Both are the one choice of view_settings.js; `preview` is told a
// strength while it is dragged. In the window the same two are its own.
export function buildingRows({document, view = viewSettingsOf(document), language = languageOf(), ids = {}, preview = () => {}} = {}) {
  const en = language === 'en', word = en ? '3D buildings' : '3D 건물';
  const shown = buildElement(document, 'button', {...(ids.shown ? {id: ids.shown} : {}), class: 'map-background-toggle', type: 'button', 'data-settings-own': '', 'aria-label': en ? 'Show 3D buildings' : '3D 건물 표시',
    onclick: () => view.set({buildings: {shown: !view.value.buildings.shown}})},
    buildElement(document, 'span', {text: word}), buildElement(document, 'i', {'aria-hidden': 'true'}));
  const {min, max, step, start} = BUILDING_OPACITY;
  const opacity = sliderSetting({document, id: ids.opacity, label: en ? 'Building strength' : '건물 진하기',
    description: en ? 'Lower shows more of the ground through the buildings' : '낮출수록 건물 뒤 지도가 더 비침', min, max, step, fallback: start, ready: true,
    format: value => Math.round(value * 100) + '%',
    apply: (value, {live}) => { if (live) preview(value); else view.set({buildings: {opacity: value}}); return true; }});
  opacity.row.setAttribute('data-settings-own', '');
  const paint = () => {
    const {buildings} = view.value;
    shown.setAttribute('aria-pressed', String(buildings.shown));
    opacity.setValue(buildings.opacity);
    // Nothing to weaken while no building stands.
    opacity.input.disabled = !buildings.shown;
    opacity.row.setAttribute('data-idle', String(!buildings.shown));
  };
  paint();
  const release = view.watch((_value, changed) => { if (changed.includes('buildings')) paint(); });
  return {rows: [shown, opacity.row], shown, opacity, release};
}

// The window of a document, whoever asks.
const windows = new WeakMap();
export function viewSettingsWindow(document = globalThis.document) {
  let view = windows.get(document);
  if (!view) windows.set(document, view = new ViewSettingsWindow(document));
  return view;
}
// A page says what it has to set. It holds the window until it lets go (release), and comes back to it with raise.
export const offerViewSettings = (document, rows) => viewSettingsWindow(document).offer(rows);
// Opens the settings at a tab: 'screen' | 'graphics' | 'sound' | 'control' | 'about'.
export const openViewSettings = (tab, {document = globalThis.document} = {}) => viewSettingsWindow(document).open(tab);
