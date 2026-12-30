// The keys of a first flight by hand, at the lower left of the picture: a cap each, with the drawing the touch circles
// have for the same push. A cap steps back once its key has been used; with the last one, or with ×, they go for good.
import {buildElement, buildSvg} from '../../../../platform/web/dom_builder.js';
import {button} from '../../../../platform/web/design_system/parts.js';
import {stickMark} from '../../../../platform/web/shell/touch_sticks.js';

const KEPT = 'aerodt.keys.known', SIDES = ['up', 'down', 'left', 'right'];
// Where the drawing of a side stands on the circle's field of 100 by 100.
const WINDOW = {up: '38 3 24 24', down: '38 73 24 24', left: '0 38 24 24', right: '76 38 24 24'};
const HANDS = [[['KeyW', 'W'], ['KeyS', 'S'], ['KeyA', 'A'], ['KeyD', 'D']], [['ArrowUp', '↑'], ['ArrowDown', '↓'], ['ArrowLeft', '←'], ['ArrowRight', '→']]];

export class KeyHints {
  constructor(document, stage, {say, storage = null}) {
    Object.assign(this, {document, storage, caps: new Map()});
    try { this.known = Boolean(storage?.getItem(KEPT)); } catch { this.known = false; }
    if (this.known) return;
    const el = (name, ...children) => buildElement(document, 'div', {class: 'key-hints__' + name}, ...children);
    this.hands = HANDS.map(keys => el('hand', ...keys.map(([code, cap], index) => {
      const drawing = buildSvg(document, 'svg', {class: 'key-hints__mark', viewBox: WINDOW[SIDES[index]], 'aria-hidden': 'true'}, buildSvg(document, 'path', {}));
      const node = buildElement(document, 'span', {class: 'key-hints__cap', 'data-side': SIDES[index]}, buildElement(document, 'kbd', {text: cap}), drawing);
      this.caps.set(code, {node, path: drawing.firstChild ?? drawing.children[0]});
      return node;
    })));
    const close = button(document, {label: say('닫기', 'Close'), icon: 'close', kind: 'bare', size: 's', iconOnly: true, press: () => this.forget()});
    this.root = buildElement(document, 'div', {class: 'key-hints', role: 'group', 'aria-label': say('조종 키', 'Flight keys'), hidden: true}, ...this.hands, close);
    stage.append(this.root);
  }
  // marks: what the four sides of each hand do now, as the touch circles are told (TouchSticks.mark).
  show(on, marks) {
    if (!this.root) return;
    if (this.root.hidden === on) this.root.hidden = !on;
    if (!on || this.marks === marks) return;
    this.marks = marks;
    HANDS.forEach((keys, hand) => keys.forEach(([code], index) => {
      const drawn = stickMark(SIDES[index], marks[hand][index]), {path} = this.caps.get(code);
      path.setAttribute('d', drawn?.d ?? ''); path.setAttribute('transform', drawn?.transform ?? '');
    }));
  }
  used(code) {
    const cap = this.caps.get(code);
    if (!cap || !this.root || this.root.hidden || cap.used) return;
    cap.used = true; cap.node.dataset.used = '';
    if ([...this.caps.values()].every(item => item.used)) this.forget();
  }
  forget() {
    try { this.storage?.setItem(KEPT, '1'); } catch { /* shown again next time */ }
    this.destroy();
  }
  destroy() { this.root?.remove(); this.root = null; }
}
