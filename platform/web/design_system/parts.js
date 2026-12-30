// The parts every page is built of (DESIGN.md v3, looks in parts.css). Each maker returns its node and small handles;
// what a press does belongs to the page. One maker for one thing: a page draws no menu, panel or strip of its own.
import {buildElement, updateReadout} from '../dom_builder.js';
import {iconNode} from '../shell/icons.js';
import {pageWidth} from './screen_edges.js';

export const PHONE = '(max-width: 640px), (max-height: 500px) and (pointer: coarse)';
const isPhone = document => Boolean(document.defaultView?.matchMedia?.(PHONE)?.matches);
const put = (node, name, value) => {
  if (value === null || value === undefined || value === false) node.removeAttribute(name);
  else if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value === true ? '' : String(value));
};

// A button. kind: main (the one blue action), soft, bare, or none for the ordinary one. A button that cannot be pressed
// now says why (`reason`) and keeps its place: it is aria-disabled, so its reason can still be read.
export function button(document, {label = '', icon = null, kind = '', size = '', title = null, press = () => {}, id = null, iconOnly = false} = {}) {
  const node = buildElement(document, 'button', {type: 'button', id, class: ['adt-btn', kind === 'main' ? 'adt-btn--primary' : kind === 'bare' ? 'adt-btn--quiet' : kind === 'soft' ? 'adt-btn--soft' : '',
    size && 'adt-btn--' + size, iconOnly && 'adt-icon-btn'].filter(Boolean).join(' '), title: title ?? (iconOnly ? label : null), 'aria-label': iconOnly ? label : null});
  if (icon) node.append(iconNode(document, icon, {size: 18, className: 'adt-icon'}));
  if (!iconOnly) node.append(buildElement(document, 'span', {class: 'adt-btn__label', text: label}));
  node.onclick = event => { if (node.getAttribute('aria-disabled') !== 'true' && node.dataset.busy === undefined) press(event); };
  return node;
}
export function enable(node, on, reason = null) {
  put(node, 'aria-disabled', on ? null : 'true');
  if (reason && !on) { node.dataset.own ??= node.title; node.title = reason; } else if (node.dataset.own !== undefined) { node.title = node.dataset.own; delete node.dataset.own; }
}
// Work on its way shows inside the button that began it; its width stays.
export function busy(node, on) { put(node, 'data-busy', on ? '' : null); put(node, 'aria-busy', on ? 'true' : null); }

// One of a few. items: [{id, label, icon, disabled, reason}]. steps: the choices are stages in order and carry numbers.
export function segmented(document, {items = [], value = null, label = '', onChange = () => {}, steps = false, full = false, size = ''} = {}) {
  const root = buildElement(document, 'div', {class: ['adt-seg', full && 'adt-seg--full', size && 'adt-seg--' + size].filter(Boolean).join(' '), role: 'group', 'aria-label': label});
  const nodes = new Map();
  const part = {root, value, get items() { return [...nodes.keys()]; },
    set(next) { part.value = next; for (const [id, node] of nodes) put(node, 'aria-pressed', String(id === next)); },
    enable(id, on, reason) { const node = nodes.get(id); if (node) enable(node, on, reason); },
    fill(list) {
      nodes.clear();
      root.replaceChildren(...list.map((item, index) => {
        const node = buildElement(document, 'button', {type: 'button', 'data-id': item.id}, steps ? buildElement(document, 'i', {text: String(index + 1)}) : item.icon ? iconNode(document, item.icon, {size: 16, className: 'adt-icon'}) : null,
          buildElement(document, 'span', {text: item.label}));
        node.onclick = () => { if (node.getAttribute('aria-disabled') === 'true' || part.value === item.id) return; if (onChange(item.id) !== false) part.set(item.id); };
        nodes.set(item.id, node); if (item.disabled) enable(node, false, item.reason);
        return node;
      }));
      part.set(part.value);
    }};
  root.addEventListener?.('keydown', event => {
    const step = {ArrowRight: 1, ArrowLeft: -1}[event.key]; if (!step) return;
    const all = [...nodes.values()], at = all.indexOf(document.activeElement); if (at < 0) return;
    event.preventDefault(); event.stopPropagation(); all[(at + step + all.length) % all.length].focus();
  });
  part.fill(items);
  return part;
}

// The one menu. rows: {icon, label, hint, checked, disabled, reason, danger, press, keep} | {title} | 'rule' | {node}.
// It grows from the button that opened it, holds the arrow keys, and closes on Escape, on a press outside and on a
// choice (`keep` leaves it open). On a phone it is a sheet at the bottom.
let opened = null;
export const closeMenu = (focus = false) => opened?.close(focus);
export function openMenu(anchor, rows, {label = '', align = 'start', side = 'below', className = '', onClose = () => {}} = {}) {
  const document = anchor.ownerDocument, view = document.defaultView, again = opened?.anchor === anchor;
  opened?.close(false);
  if (again) return null;
  const root = buildElement(document, 'div', {class: ('adt-menu ' + className).trim(), role: 'menu', popover: 'manual', 'aria-label': label || anchor.getAttribute('aria-label') || anchor.textContent.trim()});
  const close = (focus = true) => {
    if (opened !== menu) return;
    opened = null; put(anchor, 'aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key, true); view?.removeEventListener('resize', place);
    if (focus) anchor.focus?.({preventScroll: true});
    root.dataset.leaving = ''; view?.setTimeout(() => root.remove(), 130);
    onClose();
  };
  const outside = event => { if (!root.contains(event.target) && !anchor.contains(event.target)) close(false); };
  const items = () => [...root.querySelectorAll('button,input,select,[tabindex="0"]')].filter(node => node.getClientRects().length);
  const key = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); return close(); }
    if (event.key === 'Tab') return close(false);
    const step = {ArrowDown: 1, ArrowUp: -1}[event.key], ends = {Home: 0, End: -1}[event.key];
    if ((step === undefined && ends === undefined) || event.target?.matches?.('input,select,textarea')) return;
    const all = items(); if (!all.length) return;
    event.preventDefault(); event.stopPropagation();
    const now = all.indexOf(document.activeElement);
    all.at(ends ?? (now < 0 ? (step > 0 ? 0 : -1) : (now + step) % all.length))?.focus();
  };
  const menu = {root, anchor, close, fill(list) {
    // A rule parts two groups: none at an end, or beside another, where a group is empty.
    root.replaceChildren(...list.filter(Boolean).filter((row, at, all) => row !== 'rule' || at > 0 && all[at - 1] !== 'rule' && all.slice(at).some(next => next !== 'rule')).map(row => {
      if (row === 'rule') return buildElement(document, 'hr', {});
      if (row.node) return row.node;
      if (row.title) return buildElement(document, 'div', {class: 'adt-menu__title', text: row.title});
      const node = buildElement(document, 'button', {type: 'button', class: 'adt-menu__row', role: row.checked === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': row.checked === undefined ? null : String(Boolean(row.checked)),
        'data-danger': row.danger ? '' : null, title: row.reason ?? null, 'aria-disabled': row.disabled ? 'true' : null},
        row.icon ? iconNode(document, row.icon, {size: 18, className: 'adt-icon'}) : null, buildElement(document, 'span', {text: row.label}),
        row.hint ? buildElement(document, 'kbd', {text: row.hint}) : null, row.checked ? iconNode(document, 'check', {size: 16, className: 'adt-icon adt-menu__check'}) : null);
      node.onclick = () => {
        if (row.disabled) return;
        if (!row.keep) { close(); row.press?.(); return; }
        // A row that stays open says at once what it is now: the list is read again, where the hand and the eye are.
        const at = [...root.children].indexOf(node), top = root.scrollTop;
        row.press?.();
        if (typeof rows === 'function' && opened === menu) { menu.fill(rows()); root.scrollTop = top; root.children[at]?.focus?.({preventScroll: true}); }
      };
      return node;
    }));
  }};
  menu.fill(typeof rows === 'function' ? rows() : rows);
  const place = () => {
    if (isPhone(document)) { root.dataset.sheet = ''; root.style.cssText = ''; return; }
    delete root.dataset.sheet;
    root.style.maxHeight = '';
    const at = anchor.getBoundingClientRect(), wide = root.offsetWidth, natural = root.offsetHeight, innerWidth = pageWidth(view), {innerHeight} = view;
    const moreBelow = at.top < innerHeight - at.bottom;
    const below = side === 'below' ? at.bottom + 6 + natural <= innerHeight - 8 || moreBelow : at.top - 6 - natural < 8 && moreBelow;
    // Pin the near edge. Weather rows can unfold or disappear after the menu opens.
    root.style.maxHeight = (below ? innerHeight - at.bottom - 14 : at.top - 14) + 'px';
    const left = Math.max(8, Math.min(align === 'end' ? at.right - wide : at.left, innerWidth - wide - 8));
    root.style.left = left + 'px';
    root.style.top = below ? at.bottom + 6 + 'px' : 'auto';
    root.style.bottom = below ? 'auto' : innerHeight - at.top + 6 + 'px';
    root.style.transformOrigin = `${Math.round(at.left + at.width / 2 - left)}px ${below ? '0' : '100%'}`;
  };
  // Inside an open modal dialog the menu lives there, or the dialog would hold its presses back.
  (anchor.closest?.('dialog[open]') ?? document.body).append(root);
  root.showPopover?.(); opened = menu; put(anchor, 'aria-expanded', 'true'); put(anchor, 'aria-haspopup', 'menu'); place();
  document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key, true); view?.addEventListener('resize', place);
  (root.querySelector('[aria-checked="true"]') ?? items()[0])?.focus?.({preventScroll: true});
  return menu;
}

// The one panel at the right side of a stage: what is changed. host: the positioned element it lies in (the stage).
// tabs: [{id, label}]. A page has one; what it shows follows what is chosen on the stage. On a phone it is a sheet.
export function sidePanel(document, host, {id, title = '', tabs = null, value = null, width = null, onTab = () => {}, onToggle = () => {}, closable = true, open = true} = {}) {
  const name = buildElement(document, 'h2', {class: 'adt-panel__title', text: title}), actions = buildElement(document, 'div', {class: 'adt-panel__actions'});
  const body = buildElement(document, 'div', {class: 'adt-panel__body'}), foot = buildElement(document, 'div', {class: 'adt-panel__foot'});
  const head = buildElement(document, 'header', {class: 'adt-panel__head'}, name, actions);
  const choice = tabs ? segmented(document, {items: tabs, value: value ?? tabs[0]?.id, label: title, full: true, onChange: next => onTab(next)}) : null;
  const root = buildElement(document, 'section', {id, class: 'adt-panel', 'aria-label': title}, head, choice ? buildElement(document, 'div', {class: 'adt-panel__tabs'}, choice.root) : null, body, foot);
  if (width) root.style.setProperty('--adt-panel-width', width);
  const panel = {root, head, body, foot, actions, tabs: choice, get isOpen() { return !root.hidden && root.dataset.leaving === undefined; },
    title(text) { updateReadout(name, text); put(root, 'aria-label', text); },
    set(on) {
      if (panel.isOpen === on) return;
      view?.clearTimeout(panel.timer); delete root.dataset.leaving;
      if (on) root.hidden = false; else if (view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || !view) root.hidden = true;
      else { root.dataset.leaving = ''; panel.timer = view.setTimeout(() => { root.hidden = true; delete root.dataset.leaving; }, 160); }
      put(host, 'data-panel', on ? 'open' : null); onToggle(on);
    },
    open() { panel.set(true); }, close() { panel.set(false); }, toggle() { panel.set(!panel.isOpen); }, destroy() { view?.clearTimeout(panel.timer); root.remove(); put(host, 'data-panel', null); }};
  const view = document.defaultView;
  if (closable) head.append(button(document, {label: '닫기', icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: () => panel.close()}));
  root.hidden = !open; put(host, 'data-panel', open ? 'open' : null); host.append(root);
  return panel;
}

// The one strip at the bottom of a stage: everything with time (flying, playing, recording).
export function bottomStrip(document, host, {label = '', id = null} = {}) {
  const root = buildElement(document, 'div', {id, class: 'adt-strip', role: 'toolbar', 'aria-label': label});
  host.append(root);
  // On a phone the panel's sheet hides the strip, unless the strip is needed all the time (a flight by hand): then the
  // sheet ends above it, by the height the strip has at that moment.
  const Watch = document.defaultView?.ResizeObserver;
  const size = Watch ? new Watch(() => host.style.setProperty('--adt-strip-room', `${root.offsetHeight + 16}px`)) : null;
  return {root, add(...nodes) { root.append(...nodes.filter(Boolean)); return nodes[0]; }, rule() { root.append(buildElement(document, 'hr', {})); },
    keep(on) { put(host, 'data-strip', on ? 'kept' : null); if (on) size?.observe(root); else size?.disconnect(); },
    destroy() { size?.disconnect(); put(host, 'data-strip', null); root.remove(); }};
}
// A number with its name and unit; set() writes only what changed.
export function reading(document, label, unit = '') {
  const value = buildElement(document, 'span', {class: 'adt-num__value', text: '–'}), name = buildElement(document, 'span', {class: 'adt-num__label', text: label}), mark = buildElement(document, 'small', {text: unit});
  const root = buildElement(document, 'div', {class: 'adt-num'}, name, buildElement(document, 'b', {}, value, mark));
  return {root, set(text, nextUnit) { updateReadout(value, text); if (nextUnit !== undefined) updateReadout(mark, nextUnit); }};
}
// A name at the left, what is chosen at the right.
export const line = (document, label, ...nodes) => buildElement(document, 'div', {class: 'adt-line'}, buildElement(document, 'span', {text: label}), ...nodes);

// A question before work is lost. Resolves to true only on the action.
export function ask(document, {title, detail = '', action, cancel = '취소', danger = false}) {
  return new Promise(resolve => {
    const box = buildElement(document, 'dialog', {class: 'adt-ask', 'aria-label': title});
    const done = answer => { box.close(); box.remove(); resolve(answer); };
    const go = button(document, {label: action, kind: 'main', press: () => done(true)}); if (danger) go.dataset.danger = '';
    const stay = button(document, {label: cancel, press: () => done(false)});
    box.append(buildElement(document, 'h2', {text: title}), ...(detail ? [buildElement(document, 'p', {text: detail})] : []),
      buildElement(document, 'div', {class: 'adt-ask__foot'}, stay, go));
    box.addEventListener('cancel', event => { event.preventDefault(); done(false); });
    box.addEventListener('pointerdown', event => { if (event.target === box) done(false); });
    document.body.append(box); box.showModal(); (danger ? stay : go).focus(); // Enter must not lose work by itself
  });
}

// ---- What a panel is filled with. Every row: its name at the left, its control at the right, one height. ----------
// A quantity: the name, a filled track, the value with its unit. `edit` lets the value be typed as well.
// onInput while the hand moves, onChange once it lets go. set() writes without telling.
export function slider(document, {label, min = 0, max = 100, step = 1, value = min, unit = '', format = String, edit = false, title = null, id = null, onInput = () => {}, onChange = () => {}} = {}) {
  const input = buildElement(document, 'input', {type: 'range', id, class: 'adt-range', min: String(min), max: String(max), step: String(step), 'aria-label': label});
  const shown = edit ? buildElement(document, 'input', {type: 'number', class: 'adt-slide__edit', min: String(min), max: String(max), step: String(step), 'aria-label': label}) : buildElement(document, 'b', {});
  const root = buildElement(document, 'div', {class: 'adt-slide', title}, buildElement(document, 'span', {text: label}), input,
    buildElement(document, 'span', {class: 'adt-slide__value'}, shown, unit ? buildElement(document, 'small', {text: unit}) : null));
  const part = {root, input, get value() { return Number(input.value); },
    set(next) { input.value = String(next); paint(); },
    enable(on, reason = null) { input.disabled = !on; if (edit) shown.disabled = !on; put(root, 'data-off', on ? null : ''); put(root, 'title', on ? title : reason ?? title); }};
  const paint = () => { if (!edit) updateReadout(shown, format(Number(input.value))); else if (document.activeElement !== shown) shown.value = input.value; };
  input.oninput = () => { paint(); onInput(part.value); };
  input.onchange = () => onChange(part.value);
  if (edit) shown.onchange = () => { if (shown.value !== '' && Number.isFinite(Number(shown.value))) { input.value = shown.value; onInput(part.value); onChange(part.value); } shown.value = input.value; };
  part.set(value);
  return part;
}
// A number that is typed, its unit inside the box.
export function number(document, {label, value = '', min = null, max = null, step = null, unit = '', id = null, onChange = () => {}} = {}) {
  const input = buildElement(document, 'input', {type: 'number', id, min, max, step, inputmode: 'decimal', 'aria-label': label});
  const root = line(document, label, buildElement(document, 'span', {class: 'adt-number'}, input, unit ? buildElement(document, 'em', {text: unit}) : null));
  input.value = String(value);
  input.onchange = () => { if (input.value !== '') onChange(Number(input.value)); };
  return {root, input, get value() { return Number(input.value); }, set(next) { if (document.activeElement !== input) input.value = String(next); }};
}
// One of several names. options: [{value, label, disabled}]. Aircraft, vertiports and places are chosen by picture (tiles).
export function picker(document, {label, options = [], value = null, id = null, onChange = () => {}} = {}) {
  const input = buildElement(document, 'select', {id, class: 'adt-select', 'aria-label': label}), root = line(document, label, input);
  const part = {root, input, get value() { return input.value; }, set(next) { input.value = String(next); },
    fill(list, next = input.value) { input.replaceChildren(...list.map(item => { const node = buildElement(document, 'option', {value: String(item.value), text: item.label}); node.disabled = Boolean(item.disabled); return node; })); if (next !== null) input.value = String(next); }};
  input.onchange = () => onChange(input.value);
  part.fill(options, value);
  return part;
}
// On or off, at once. The whole row is the switch.
export function toggle(document, {label, value = false, id = null, onChange = () => {}} = {}) {
  const root = buildElement(document, 'button', {type: 'button', id, class: 'adt-switch', role: 'switch'}, buildElement(document, 'span', {text: label}), buildElement(document, 'i', {}));
  const part = {root, get value() { return root.getAttribute('aria-checked') === 'true'; }, set(on) { put(root, 'aria-checked', String(Boolean(on))); }, enable(on, reason) { enable(root, on, reason); }};
  root.onclick = () => { if (root.getAttribute('aria-disabled') === 'true') return; const next = !part.value; if (onChange(next) !== false) part.set(next); };
  part.set(value);
  return part;
}
// A search field: the glass, the words, × once something is written. Escape empties it first.
export function searchField(document, {label = '검색', onInput = () => {}} = {}) {
  const input = buildElement(document, 'input', {type: 'search', placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false'});
  const clear = button(document, {label: '검색어 지우기', icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: () => { part.set(''); onInput(''); input.focus(); }});
  const root = buildElement(document, 'div', {class: 'adt-search'}, iconNode(document, 'search', {size: 18, className: 'adt-icon'}), input, clear);
  const part = {root, input, get value() { return input.value; }, set(text) { input.value = text; clear.hidden = !text; }};
  input.oninput = () => { clear.hidden = !input.value; onInput(input.value); };
  input.onkeydown = event => { if (event.key === 'Escape' && input.value) { event.preventDefault(); event.stopPropagation(); part.set(''); onInput(''); } };
  part.set('');
  return part;
}
// A choice by picture and name. items: [{id, label, image, note, disabled, reason}]. note: one short fact under the name.
export function tiles(document, {items = [], value = null, label = '', onChange = () => {}} = {}) {
  const root = buildElement(document, 'div', {class: 'adt-tiles', role: 'group', 'aria-label': label}), nodes = new Map();
  const part = {root, value, set(next) { part.value = next; for (const [id, node] of nodes) put(node, 'aria-pressed', String(id === next)); },
    enable(id, on, reason) { const node = nodes.get(id); if (node) enable(node, on, reason); },
    fill(list) {
      nodes.clear();
      root.replaceChildren(...list.map(item => {
        const node = buildElement(document, 'button', {type: 'button', class: 'adt-tile', 'data-id': item.id},
          item.image ? buildElement(document, 'img', {src: item.image, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false'}) : null,
          buildElement(document, 'span', {class: 'adt-tile__name', text: item.label}), item.note ? buildElement(document, 'small', {text: item.note}) : null);
        node.onclick = () => { if (node.getAttribute('aria-disabled') === 'true') return; if (onChange(item.id) !== false) part.set(item.id); };
        nodes.set(item.id, node); if (item.disabled) enable(node, false, item.reason);
        return node;
      }));
      part.set(part.value);
    }};
  part.fill(items);
  return part;
}
// Nothing here yet: one short noun phrase and the one action that fills it.
export function empty(document, label, action = null) {
  return buildElement(document, 'div', {class: 'adt-empty'}, buildElement(document, 'p', {text: label}), action ? button(document, {kind: 'soft', ...action}) : null);
}
// The one window over a page (settings, install guide, a report): a head with its name and ×, a body that scrolls, a foot.
// Escape and a press beside it close it. The page fills body and foot.
export function dialogWindow(document, {title, id = null, width = null, className = '', onClose = () => {}} = {}) {
  const name = buildElement(document, 'h2', {class: 'adt-dialog__title', text: title}), body = buildElement(document, 'div', {class: 'adt-dialog__body'}), foot = buildElement(document, 'div', {class: 'adt-dialog__foot'});
  const root = buildElement(document, 'dialog', {id, class: ('adt-dialog ' + className).trim(), 'aria-label': title},
    buildElement(document, 'header', {class: 'adt-dialog__head'}, name, button(document, {label: '닫기', icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: () => root.close()})), body, foot);
  if (width) root.style.setProperty('--adt-dialog-width', width);
  root.addEventListener('pointerdown', event => { if (event.target === root) root.close(); });
  root.addEventListener('close', () => onClose());
  // What is pressed inside a window is not a key or a press of the page behind it.
  root.addEventListener('keydown', event => event.stopPropagation());
  return {root, body, foot, title(text) { updateReadout(name, text); put(root, 'aria-label', text); },
    open() { if (!root.isConnected) document.body.append(root); if (!root.open) root.showModal(); }, close() { if (root.open) root.close(); }};
}
