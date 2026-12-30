// The strip of every flight (DESIGN.md "띠"): a room, a planned flight by hand or by itself, and a replay. What is read, the
// one next step in blue, up to two further steps, pause, speed and the end stand at the same places on every page.
// Each setter may be called with every report of the flight: only what changed is written.
import {buildElement, updateAttribute, updateReadout} from '../dom_builder.js';
import {bottomStrip, button, enable, openMenu, reading} from '../design_system/parts.js';
import {iconNode} from './icons.js';

export const STRIP_SPEEDS = Object.freeze([1, 2, 4, 8]);
const clock = seconds => {
  const whole = Math.max(0, Math.floor(seconds || 0)), hours = Math.floor(whole / 3600);
  return (hours ? hours + ':' : '') + String(Math.floor(whole / 60) % 60).padStart(2, '0') + ':' + String(whole % 60).padStart(2, '0');
};
// The time a flight took, as the list of records writes it: to the nearest second.
export const flownClock = seconds => clock(Math.round(seconds || 0)).replace(/^0(?=\d:)/, '');
const show = (node, on) => { if (node.hidden === on) node.hidden = !on; };

export class FlightStrip {
  constructor(document, stage, {say = ko => ko, id = null} = {}) {
    installStyle(document);
    Object.assign(this, {document, say, tiles: new Map(), buttons: new Map(), shown: {}});
    const el = (name, tag = 'div') => buildElement(document, tag, {class: 'flight-strip__' + name});
    this.strip = bottomStrip(document, stage, {label: say('비행 띠', 'Flight strip'), id});
    this.root = this.strip.root; this.root.classList.add('flight-strip3');
    this.wordNode = el('word'); this.wordNode.setAttribute('role', 'status'); this.wordNode.hidden = true;
    this.wordText = el('said', 'span'); this.wordNode.append(this.wordText);
    this.time = el('time'); this.time.hidden = true;
    this.row = el('row');
    this.readBox = el('reads'); this.stepBox = el('steps'); this.playBox = el('play'); this.endBox = el('end');
    this.row.append(this.readBox, this.stepBox, this.playBox, this.endBox);
    this.root.append(this.wordNode, this.time, this.row);
    for (const box of [this.stepBox, this.playBox, this.endBox]) box.hidden = true;
    // The room it has: the stage without the panel beside it. Where that is too little it is small.
    const view = document.defaultView, fit = () => {
      const side = stage.dataset?.panel === 'open' && stage.clientWidth > 740 ? stage.querySelector('.adt-panel')?.offsetWidth ?? 0 : 0;
      this.room = stage.clientWidth - side; this.fit();
    };
    if (view?.ResizeObserver) { this.sizes = new view.ResizeObserver(fit); this.sizes.observe(stage); }
    if (view?.MutationObserver) { this.sides = new view.MutationObserver(fit); this.sides.observe(stage, {attributes: true, attributeFilter: ['data-panel']}); }
  }
  // What is read, in order: [{id, label, unit}]. The numbers come with set().
  readings(list) {
    const key = JSON.stringify(list);
    if (this.shown.readings === key) return this;
    this.shown.readings = key; this.tiles.clear();
    this.readBox.replaceChildren(...list.map(({id, label, unit = ''}) => {
      const tile = reading(this.document, label, unit); tile.root.dataset.reading = id; this.tiles.set(id, tile); return tile.root;
    }));
    return this;
  }
  // level: 'caution' or 'critical' colours the number.
  set(id, text, {unit, label, level = null} = {}) {
    const tile = this.tiles.get(id); if (!tile) return;
    tile.set(text, unit);
    if (label !== undefined) updateReadout(tile.root.firstChild, label);
    updateAttribute(tile.root, 'data-level', level ?? 'none');
  }
  // What the pilot must know now, over the strip: a few words, or null. tone: info, caution, danger. share: 0 to 1.
  // action: {label, icon, press}, the one thing that can be done about it.
  word(text, {tone = 'info', share = null, action = null} = {}) {
    show(this.wordNode, Boolean(text));
    if (!text) return;
    updateReadout(this.wordText, text); updateAttribute(this.wordNode, 'data-tone', tone);
    if (this.wordAction !== action) {
      this.wordAction = action; updateAttribute(this.wordNode, 'data-action', action ? 'yes' : 'no');
      this.wordNode.replaceChildren(this.wordText, ...(action ? [button(this.document, {label: action.label, icon: action.icon, kind: 'soft', press: action.press})] : []));
    }
    updateAttribute(this.wordNode, 'data-share', share === null ? 'no' : 'yes');
    if (share !== null) this.wordNode.style.setProperty('--share', (100 * Math.min(1, Math.max(0, share))).toFixed(0) + '%');
  }
  // The one blue next step: {id, label, icon, key, press, disabled, reason, sound}, or null.
  next(step) { this.place('next', step, 'main'); }
  // Further steps, at most two: the same records, and `pressed` for one that stays on.
  steps(list = []) { [0, 1].forEach(index => this.place('step' + index, list[index] ?? null, '')); }
  place(slot, step, kind) {
    let held = this.buttons.get(slot);
    if (!step) { if (held) show(held.node, false); this.tidy(); return; }
    if (!held) {
      const node = button(this.document, {label: step.label, kind, press: event => { held.step.press?.(event); }});
      node.dataset.slot = slot; held = {node}; this.buttons.set(slot, held);
      const order = ['next', 'step0', 'step1'];
      this.stepBox.append(...order.map(id => this.buttons.get(id)?.node).filter(Boolean));
    }
    const {node} = held, icon = step.icon ?? '';
    held.step = step;
    if (held.icon !== icon) {
      held.icon = icon; node.querySelector('.adt-icon')?.remove();
      if (icon) node.prepend(iconNode(this.document, icon, {size: 18, className: 'adt-icon'}));
    }
    updateReadout(node.querySelector('.adt-btn__label'), step.label);
    const title = step.key ? step.label + ' (' + step.key + ')' : step.label;
    if (held.title !== title) { held.title = title; enable(node, true); node.title = title; held.off = null; }
    const off = step.disabled ? step.reason ?? '' : null;
    if (held.off !== off) { enable(node, true); node.title = title; if (off !== null) enable(node, false, off || null); held.off = off; }
    if (step.pressed === undefined) node.removeAttribute('aria-pressed'); else updateAttribute(node, 'aria-pressed', Boolean(step.pressed));
    if (step.code) updateAttribute(node, 'aria-keyshortcuts', step.code);
    if (step.id) node.dataset.step = step.id;
    if (step.sound) node.dataset.sound = step.sound; else delete node.dataset.sound;
    show(node, true); this.tidy();
  }
  // {paused, press, disabled} or null.
  play(state) {
    if (!state) { if (this.playNode) show(this.playNode, false); this.tidy(); return; }
    if (!this.playNode) {
      this.playNode = button(this.document, {label: '', icon: 'pause', kind: 'bare', iconOnly: true, press: event => this.playState.press(event)});
      this.playNode.dataset.sound = 'none'; this.playNode.setAttribute('aria-keyshortcuts', 'P'); this.playBox.prepend(this.playNode);
    }
    this.playState = state;
    const icon = state.paused ? 'start' : 'pause', label = state.paused ? this.say('재생', 'Play') : this.say('일시정지', 'Pause');
    if (this.playIcon !== icon) {
      this.playIcon = icon; this.playNode.querySelector('.adt-icon')?.replaceWith(iconNode(this.document, icon, {size: 18, className: 'adt-icon'}));
      this.playNode.title = label + ' (P)'; this.playNode.setAttribute('aria-label', label); this.playNode.dataset.paused = String(state.paused);
    }
    enable(this.playNode, !state.disabled); show(this.playNode, true); this.tidy();
  }
  // {value, values, onChange, actual}: actual is the speed really reached while it falls short of the one asked for.
  speed(state) {
    if (!state) { if (this.speedNode) show(this.speedNode, false); this.tidy(); return; }
    if (!this.speedNode) {
      const words = value => ({label: '×' + value, checked: value === this.speedState.value, press: () => this.speedState.onChange(value)});
      this.speedNode = button(this.document, {label: '×1', press: () => openMenu(this.speedNode, (this.speedState.values ?? STRIP_SPEEDS).map(words),
        {label: this.say('배속', 'Speed'), side: 'above', className: 'flight-strip__speeds'})});
      this.speedNode.append(iconNode(this.document, 'down', {size: 14, className: 'adt-icon adt-btn__down'}));
      this.speedNode.classList.add('flight-strip__speed'); this.speedNode.setAttribute('aria-haspopup', 'menu'); this.playBox.append(this.speedNode);
    }
    this.speedState = state;
    updateReadout(this.speedNode.querySelector('.adt-btn__label'), '×' + state.value);
    const title = this.say('배속', 'Speed') + ' ×' + state.value + (state.actual ? ', ' + this.say('실제', 'actual') + ' ×' + state.actual : '');
    if (this.speedNode.title !== title) { this.speedNode.title = title; this.speedNode.setAttribute('aria-label', title); }
    show(this.speedNode, true); this.tidy();
  }
  // {label, press} or null.
  end(state) {
    if (!state) { show(this.endBox, false); return; }
    const label = state.label ?? this.say('비행 종료', 'End flight');
    if (!this.endNode) {
      this.endNode = button(this.document, {label, icon: 'stop', kind: 'bare', press: event => this.endState.press(event)});
      this.endNode.dataset.sound = 'ntf.end'; this.endBox.append(this.endNode);
    }
    this.endState = state;
    updateReadout(this.endNode.querySelector('.adt-btn__label'), label); this.endNode.title = label; this.endNode.setAttribute('aria-label', label);
    show(this.endBox, true);
  }
  // A flight whose end is known: {duration, phases: [{at, label}], at, onSeek}, or null. Without onSeek it only shows how far.
  timeline(state) {
    show(this.time, Boolean(state)); updateAttribute(this.root, 'data-time', state ? 'yes' : 'no');
    if (!state) { this.line = null; return; }
    if (!this.line) {
      const el = (name, tag = 'span', props = {}) => buildElement(this.document, tag, {class: 'flight-strip__' + name, ...props});
      const range = el('seek', 'input', {type: 'range', min: '0', step: 'any', 'aria-label': this.say('비행 시각', 'Flight time')});
      const tip = el('tip'); tip.hidden = true;
      this.line = {now: el('now', 'time'), all: el('all', 'time'), fill: el('fill'), marks: el('marks'), track: el('track'), range, tip};
      this.line.track.append(this.line.fill, this.line.marks, range, tip);
      this.time.replaceChildren(this.line.now, this.line.track, this.line.all);
      range.oninput = () => this.lineState.onSeek?.(Number(range.value), false);
      range.onchange = () => this.lineState.onSeek?.(Number(range.value), true);
      range.onpointermove = event => {
        const box = range.getBoundingClientRect(), share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), at = share * this.lineState.duration;
        const phase = this.lineState.phases?.filter(item => item.at <= at).at(-1);
        tip.hidden = false; tip.style.left = share * 100 + '%'; tip.textContent = clock(at) + (phase?.label ? ' ' + phase.label : '');
      };
      range.onpointerleave = () => { tip.hidden = true; };
    }
    this.lineState = state;
    const {duration, phases = []} = state, key = JSON.stringify([duration, phases]);
    if (this.line.key !== key) {
      this.line.key = key; this.line.range.max = String(duration); updateReadout(this.line.all, clock(Math.round(duration)));
      this.line.marks.replaceChildren(...phases.filter(item => item.at > 0 && item.at < duration).map(item => {
        const mark = buildElement(this.document, 'i', {title: item.label}); mark.style.left = 100 * item.at / duration + '%'; return mark;
      }));
    }
    this.line.range.disabled = !state.onSeek;
    if (state.at !== undefined) this.at(state.at);
  }
  // Where the flight is on that line: cheap enough for every picture.
  at(seconds) {
    if (!this.line) return;
    const share = Math.min(1, Math.max(0, seconds / Math.max(1e-6, this.lineState.duration))), tenth = Math.round(share * 1000) / 10;
    updateReadout(this.line.now, clock(seconds));
    if (this.line.share !== tenth) { this.line.share = tenth; this.line.fill.style.width = tenth + '%'; }
    if (this.document.activeElement !== this.line.range || !this.line.range.matches(':active')) this.line.range.value = String(seconds);
  }
  // Smaller, for the cockpit and beside the touch circles.
  compact(on) { this.small = Boolean(on); this.fit(); }
  fit() { updateAttribute(this.root, 'data-compact', this.small || this.room < (this.playNode ? 1000 : 860) ? 'yes' : 'no'); }
  hidden(on) { show(this.root, !on); }
  tidy() {
    show(this.stepBox, [...this.buttons.values()].some(({node}) => !node.hidden));
    show(this.playBox, Boolean((this.playNode && !this.playNode.hidden) || (this.speedNode && !this.speedNode.hidden)));
  }
  button(slot) { return this.buttons.get(slot)?.node ?? null; }
  destroy() { this.sizes?.disconnect(); this.sides?.disconnect(); this.strip.destroy(); }
}
export {clock as flightClock};

function installStyle(document) {
  if (document.head?.querySelector?.('link[data-flight-strip]') || !document.head) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = new URL('./flight_strip.css', import.meta.url).href; link.dataset.flightStrip = '';
  document.head.append(link);
}
