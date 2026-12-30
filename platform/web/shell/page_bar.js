// What a page puts into the bar over it, the same on every page (DESIGN.md "위 막대"): the document's name where a page has
// several, its views or its steps, a state, at most four tools, ⋯, and one primary action at the far right end.
// The frame gives every page one (`host.studioFrame.bar`), and the map's bar has one for the page on the map (`topbar.page`).
import {buildElement, updateReadout} from '../dom_builder.js';
import {busy, button, enable, openMenu, segmented} from '../design_system/parts.js';
import {iconNode} from './icons.js';
import {readHomeLanguage} from './home_language.js';
import {interiorLanguageState} from './interior_language.js';
import {moreRows} from './stage_tools.js';

const down = document => iconNode(document, 'down', {size: 14, className: 'adt-icon adt-btn__down'});
// What the main button shows at the narrowest steps, and how many tools wait at a step: some, or all but the panel's.
const MAIN = {5: 'word', 6: 'short', 7: 'icon'}, LAST = 7;
const waits = level => level < 3 ? 0 : level < 5 ? 1 : 2, SECOND_WAITS = 1;
const isNode = value => typeof value?.nodeType === 'number';

export class PageBar {
  // views: the slot beside the title. tools: the slot at the right end.
  constructor({document = globalThis.document, views, tools}) {
    Object.assign(this, {document, views, tools});
    this.level = 0;
    this.parts = {doc: null, views: null, state: null, tools: [], menu: null, second: null, primary: null}; this.made = new Map();
    const box = name => buildElement(document, 'div', {class: 'adt-bar__' + name});
    this.docBox = box('doc'); this.viewBox = box('views'); this.stateBox = box('state'); this.toolBox = box('tools'); this.endBox = box('end');
    views.append(this.docBox, this.viewBox); tools.append(this.stateBox, this.toolBox, this.endBox);
  }
  // Any of doc, views, state, tools, menu, second, primary. What is left out stays as it is, null takes it away.
  //   doc:     {label, title, open(button)}: the name with an arrow, opens the list of what can be opened and the file menu
  //   views:   {kind: 'tabs' | 'steps', label, items: [{id, label, icon, disabled, reason}], value, onChange(id)} or a node
  //   state:   {text, tone: ok | caution | danger | info | idle} or a node
  //   tools:   [{id, icon, label, value, text, menu, press(button), pressed, disabled, reason, hidden}], in the order 시점, 날씨, 표시, 촬영
  //            (folds: this one waits in ⋯ on a narrow bar, wherever it stands; text: the word stands beside the picture; value: what is chosen now; menu: rows or () => rows)
  //   menu:    rows of ⋯, or () => rows
  //   primary: {label, short, icon, press(button), busy, disabled, reason}   (short: its word on a phone's bar)
  //   second:  {label, icon, press(), busy, disabled, reason}   a quiet button beside the blue one: where the page leads to while another step comes first; in ⋯ on a narrow bar
  set(next) {
    for (const [key, value] of Object.entries(next)) { this.parts[key] = value; this['paint_' + key]?.(value); }
    this.onChange?.();
    return this;
  }
  // Whether a page uses this bar, and nothing of its own stands beside it in the two slots.
  get owns() {
    const {doc, views, state, tools, menu, primary} = this.parts, own = new Set([this.docBox, this.viewBox, this.stateBox, this.toolBox, this.endBox]);
    return Boolean(doc || views || state || tools?.length || menu || primary) && [this.views, this.tools].every(slot => [...slot.children].every(node => own.has(node) || node.hidden || !node.childNodes.length));
  }
  // How far the bar has given way: 1 the words of the tools, 2 the views stand in one button with a list, 3 the tools
  // but the first and the last in ⋯ and the state as its dot, 4 the document and the views say the page without its title,
  // 5 every tool but the panel's in ⋯ and the document cut short, 6 the main button in its short word without its picture,
  // 7 its picture alone.
  fold(level) {
    if (level === this.level) return;
    const before = this.level; this.level = level;
    const main = MAIN[level];
    for (const slot of [this.views, this.tools]) { slot.dataset.fold = String(level); if (main) slot.dataset.main = main; else delete slot.dataset.main; }
    if ((before >= 2) !== (level >= 2)) this.paint_views(this.parts.views);
    if (waits(before) !== waits(level)) { this.paint_tools(this.parts.tools); this.paint_menu(this.parts.menu); this.paint_state(this.parts.state); }
    if ((before === 6) !== (level === 6)) this.paint_primary(this.parts.primary);
    if ((before >= SECOND_WAITS) !== (level >= SECOND_WAITS)) { this.paint_second(this.parts.second); this.paint_menu(this.parts.menu); }
  }
  // The tools that wait in ⋯ while the bar is at its narrowest.
  get waiting() { const shown = (this.parts.tools ?? []).filter(tool => tool && !tool.hidden); return this.level < 3 ? [] : this.level > 4 ? shown.filter(tool => tool.id !== 'panel') : shown.filter((tool, at) => tool.folds || shown.length > 2 && at > 0 && at < shown.length - 1); }
  menuRows() {
    let rows = typeof this.parts.menu === 'function' ? this.parts.menu() : this.parts.menu ?? [];
    // Every ⋯ ends with the same rows, whether or not the page has thought of them.
    if (!rows.some(row => row?.id === 'settings')) rows = moreRows({say: (ko, en) => readHomeLanguage() === 'en' ? en : ko, rows, document: this.document});
    const second = this.level >= SECOND_WAITS ? this.parts.second : null;
    const waiting = this.waiting.map(tool => ({icon: tool.icon, label: tool.value ? tool.label + ', ' + tool.value : tool.label, checked: tool.pressed ?? undefined, disabled: tool.disabled, reason: tool.reason,
      press: () => { if (tool.menu) openMenu(this.more, tool.menu, {label: tool.label, align: 'end'}); else tool.press?.(this.more); }}));
    if (second) waiting.push({icon: second.icon, label: second.label, disabled: second.disabled, reason: second.reason, press: () => second.press()});
    return waiting.length && rows.length ? [...waiting, 'rule', ...rows] : [...waiting, ...rows];
  }
  paint_doc(doc) {
    this.docBox.replaceChildren();
    if (!doc) return;
    const node = button(this.document, {label: doc.label, title: doc.title ?? null, press: () => this.parts.doc.open(node)});
    node.classList.add('adt-bar__name'); node.append(down(this.document)); node.setAttribute('aria-haspopup', 'menu'); this.docBox.append(node);
  }
  paint_views(views) {
    if (!views || isNode(views)) { this.choice = null; this.viewBox.replaceChildren(...(views ? [views] : [])); return; }
    if (this.level >= 2) {
      // Several views in one button: the one in sight by name.
      const now = views.items.find(item => item.id === views.value) ?? views.items[0], at = views.items.indexOf(now) + 1;
      const node = button(this.document, {label: views.kind === 'steps' ? at + ' ' + now.label : now.label, press: () => openMenu(node, this.parts.views.items.map((item, index) => ({icon: item.icon, label: this.parts.views.kind === 'steps' ? index + 1 + ' ' + item.label : item.label,
        checked: item.id === this.parts.views.value, disabled: item.disabled, reason: item.reason, press: () => this.parts.views.onChange(item.id)})), {label: views.label ?? ''})});
      node.classList.add('adt-bar__choice'); node.append(down(this.document)); node.setAttribute('aria-haspopup', 'menu');
      this.choice = null; this.viewBox.replaceChildren(node); return;
    }
    const key = JSON.stringify([views.kind, views.items.map(({id, label, icon, disabled, reason}) => [id, label, icon, disabled, reason])]);
    if (!this.choice || this.choice.key !== key) {
      this.choice = segmented(this.document, {items: views.items, value: views.value, label: views.label ?? '', steps: views.kind === 'steps', onChange: id => this.parts.views.onChange(id)});
      this.choice.key = key; this.viewBox.replaceChildren(this.choice.root);
    } else this.choice.set(views.value);
  }
  paint_state(state) {
    if (!state || isNode(state)) { this.chip = null; this.stateBox.replaceChildren(...(state ? [state] : [])); return; }
    if (!this.chip) { this.chip = buildElement(this.document, 'span', {class: 'adt-chip'}); this.stateBox.replaceChildren(this.chip); }
    updateReadout(this.chip, state.text); this.chip.dataset.tone = state.tone ?? 'idle';
    this.chip.title = this.level >= 3 ? state.text : '';
  }
  paint_tools(list) {
    const kept = new Map();
    const nodes = (list ?? []).filter(tool => tool && !tool.hidden && !this.waiting.includes(tool)).map(tool => {
      let made = this.made.get(tool.id);
      if (!made || made.text !== Boolean(tool.text)) {
        const node = button(this.document, {label: tool.label, icon: tool.icon, kind: tool.text ? '' : 'bare', iconOnly: !tool.text, press: () => this.press(tool.id)});
        const value = tool.text ? buildElement(this.document, 'span', {class: 'adt-bar__value'}) : null;
        if (value) node.append(value);
        if (tool.menu && tool.text) node.append(down(this.document));
        node.dataset.tool = tool.id; made = {node, value, text: Boolean(tool.text), icon: tool.icon};
      }
      const {node, value} = made;
      if (made.icon !== tool.icon) { node.querySelector('.adt-icon')?.replaceWith(iconNode(this.document, tool.icon, {size: 18, className: 'adt-icon'})); made.icon = tool.icon; }
      if (tool.text) updateReadout(node.querySelector('.adt-btn__label'), tool.label);
      if (value) { updateReadout(value, tool.value ?? ''); node.setAttribute('aria-label', tool.value ? tool.label + ', ' + tool.value : tool.label); }
      else { node.title = tool.value ? tool.label + ', ' + tool.value : tool.label; node.setAttribute('aria-label', node.title); }
      if (tool.pressed === undefined || tool.pressed === null) node.removeAttribute('aria-pressed'); else node.setAttribute('aria-pressed', String(Boolean(tool.pressed)));
      if (tool.menu) node.setAttribute('aria-haspopup', 'menu');
      enable(node, !tool.disabled, tool.reason);
      kept.set(tool.id, made);
      return node;
    });
    this.made = kept;
    if (nodes.length !== this.toolBox.children.length || nodes.some((node, index) => this.toolBox.children[index] !== node)) this.toolBox.replaceChildren(...nodes);
  }
  tool(id) { return this.made.get(id)?.node ?? null; }
  press(id) {
    const tool = this.parts.tools.find(item => item?.id === id), node = this.tool(id);
    if (tool?.menu) openMenu(node, tool.menu, {label: tool.label, align: 'end'}); else tool?.press?.(node);
  }
  paint_menu(menu) {
    if (!menu && !this.waiting.length && !(this.parts.second && this.level >= SECOND_WAITS)) { this.more?.remove(); this.more = null; return; }
    if (this.more) return;
    const label = readHomeLanguage() === 'en' ? 'More' : '더보기';
    this.more = button(this.document, {label, icon: 'more', kind: 'bare', iconOnly: true, press: () => openMenu(this.more, () => this.menuRows(), {label, align: 'end'})});
    this.more.setAttribute('aria-haspopup', 'menu'); this.endBox.prepend(this.more);
  }
  paint_second(second) {
    if (!second || this.level >= SECOND_WAITS) { this.aside?.remove(); this.aside = null; return; }
    const key = second.label + '/' + (second.icon ?? '');
    if (this.aside?.dataset.key !== key) {
      const node = button(this.document, {label: second.label, icon: second.icon, press: () => this.parts.second.press(node)});
      node.dataset.key = key;
      if (this.aside) this.aside.replaceWith(node); else if (this.main) this.main.before(node); else this.endBox.append(node);
      this.aside = node;
    }
    busy(this.aside, Boolean(second.busy)); enable(this.aside, !second.disabled, second.reason);
  }
  paint_primary(primary) {
    if (!primary) { this.main?.remove(); this.main = null; return; }
    const key = primary.label + '/' + (primary.icon ?? '');
    if (!this.main || this.main.dataset.key !== key) {
      const node = button(this.document, {label: primary.label, icon: primary.icon, kind: 'main', press: () => this.parts.primary.press(node)});
      node.dataset.key = key; node.classList.add('adt-bar__primary');
      if (this.main) this.main.replaceWith(node); else this.endBox.append(node);
      this.main = node;
    }
    const short = this.level === 6 && primary.short;
    updateReadout(this.main.querySelector('.adt-btn__label'), short ? primary.short : primary.label);
    if (short) this.main.setAttribute('aria-label', primary.label); else this.main.removeAttribute('aria-label');
    busy(this.main, Boolean(primary.busy)); enable(this.main, !primary.disabled, primary.reason);
  }
  destroy() { for (const box of [this.docBox, this.viewBox, this.stateBox, this.toolBox, this.endBox]) box.remove(); this.made.clear(); }
}

// A bar that runs out of line gives way step by step (PageBar.fold) and takes its room back as soon as it is there.
// page(): the PageBar in sight. watch: the slots whose content decides how much is needed.
export class BarFit {
  // onOwn(): the page in sight has filled its bar, so that whatever stood in for it gives the line back.
  constructor({bar, watch = [], page, onOwn = null}) {
    Object.assign(this, {bar, page, onOwn}); this.view = bar?.ownerDocument?.defaultView; this.frame = null;
    if (!this.view?.ResizeObserver) return;
    this.observer = new this.view.ResizeObserver(() => this.fit());
    for (const node of [bar, ...watch]) this.observer.observe(node);
  }
  get owns() { const page = this.page(); return Boolean((page?.guest ?? page)?.owns); }
  fit() {
    if (this.frame !== null && this.frame !== undefined || !this.view?.requestAnimationFrame) return;
    this.frame = this.view.requestAnimationFrame(() => { this.frame = null; this.measure(); });
  }
  measure() {
    const home = this.page(), page = home?.guest ?? home;
    if (!page || !(this.bar.clientWidth > 0)) return;
    page.onChange = home.onChange = () => this.fit();
    if (!page.owns) return page.fold(0);
    this.onOwn?.();
    const tight = level => {
      if (this.bar.scrollWidth > this.bar.clientWidth + 1) return true;
      const cut = node => node && node.scrollWidth > node.clientWidth + 1;
      return level < LAST && (level < 4 && [this.bar.querySelector('h1'), this.bar.querySelector('.adt-bar__note>span')].some(cut) || [page.docBox, page.viewBox, page.stateBox, page.toolBox, page.endBox, page.views, page.tools, page.views?.parentElement, page.tools?.parentElement].some(cut));
    };
    let level = 0;
    // Without a document or views the title is all that names the page: it stays, cut short.
    this.bar.toggleAttribute?.('data-title-gives', Boolean(page.parts.doc || page.parts.views));
    // The words are measured in the language they are read in.
    for (; level <= LAST; level++) { page.fold(level); interiorLanguageState()?.turn?.(this.bar); if (!tight(level)) break; }
    if (this.seen !== page) {
      const boxes = of => [of?.docBox, of?.viewBox, of?.endBox].filter(Boolean);
      for (const node of boxes(this.seen)) this.observer?.unobserve(node);
      for (const node of boxes(page)) this.observer?.observe(node);
      this.seen = page;
    }
  }
  destroy() { this.observer?.disconnect(); if (this.frame) this.view.cancelAnimationFrame(this.frame); this.frame = null; }
}
